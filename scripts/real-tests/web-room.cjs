// A full session history: an automation that starts an agent waits, leaves nothing in the lists however often it
// looks, and starts once the user removed an archived session. Takes three minutes, because it looks once a minute.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-room.cjs
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { sandbox } = require("./web-support.cjs");

sandbox(async t => {
    t.program("codex","setInterval(() => {},1000);");
    const server = await t.serve(t.folder("one")), project = (await server.api("projectList")).projects[0].id, client = randomUUID();
    const list = async () => (await server.api("sessionList",{project})).sessions;
    for (let i = 0; i < 16; i++) {
        const {id} = await server.api("sessionStart",{project,environment:"local",runtime:"shell",client,requestId:randomUUID(),cols:80,rows:24});
        const {lease} = await server.api("sessionClaim",{project,id,client});
        await server.api("sessionInput",{project,id,client,lease,sequence:1,data:"exit\r"});
        await t.until(async () => (await list()).find(s => s.id === id)?.state === "exited","an ended shell");
        await server.api("sessionComplete",{project,id,completed:true});
    }
    await server.api("projectTrust",{project,trusted:true});
    let rule = await server.api("automationCreate",{requestId:randomUUID(),name:"start",project,draft:{trigger:{type:"manual",settings:{}},limit:1,steps:[{id:"a",type:"session.start",input:{runtime:"codex",environment:"local"}}]}});
    assert.deepEqual(rule.problems,[]);
    if (rule.unread.length) rule = await server.api("automationReview",{rule:rule.id,hashes:rule.unread.map(u => u.hash)});
    await server.api("automationActivate",{rule:rule.id,revision:rule.revision});
    const {run} = await server.api("automationStart",{rule:rule.id,requestId:randomUUID()});
    const waits = async () => (await server.api("automationRuns",{rule:rule.id})).runs.find(r => r.id === run)?.status;
    await t.until(async () => await waits() === "limit","the run waits for room");
    const {browser} = await t.browser();
    const page = await browser.newPage();
    await page.goto(server.url);
    await t.search(page,"one");
    const shown = () => page.locator(".tree .session").count();
    await t.until(async () => await shown() === 16,"the ended shells in the search");
    // Two more looks.
    await t.delay(130000);
    assert.equal(await waits(),"limit");
    const kept = await list();
    assert.deepEqual([kept.length,kept.filter(s => s.source !== "ccc").length],[16,0]);
    assert.equal(await shown(),16);
    console.log("PASS waiting for room leaves nothing in the lists");
    const {lease} = await server.api("sessionClaim",{project,id:kept[0].id,client});
    await server.api("sessionStop",{project,id:kept[0].id,client,lease});
    await server.api("sessionForget",{project,id:kept[0].id});
    await t.until(async () => await waits() === "done","the run after there is room",70000);
    const now = await list();
    assert.deepEqual([now.length,now.filter(s => s.refs.runtime === "codex").map(s => [s.source,s.state])],[16,[["ccc","running"]]]);
    console.log("PASS the run starts exactly one agent after a session was removed");
});
