// An agent block of an automation in the real page and server: an ordinary session opens with the message, the agent asks in the middle of its work,
// the user picks an answer in the Inbox, and the run goes on with the result. The CLI is a stand-in that runs the real hook and tools of CCC.
// Env: PW (playwright-core), BIN (Chromium), SHOTS (folder for pictures).
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");

const standIn = `
const {execFile} = require("node:child_process"), args = process.argv.slice(2), settings = JSON.parse(args[args.indexOf("--settings") + 1]);
const call = (name,input) => fetch(process.env.CCC_AGENT_URL + "/mcp",{method:"POST",headers:{Authorization:"Bearer " + process.env.CCC_AGENT_KEY,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
    body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:input}})});
const fire = event => Promise.all(settings.hooks[event].flatMap(g => g.hooks).map(h => new Promise(done => {
    const c = execFile("/bin/sh",["-c",h.command],(e,out) => done(out)); c.stdin.end(JSON.stringify({hook_event_name:event,session_id:"0b0b0b0b-1111-4111-8111-111111111111",prompt:args.at(-1)}));
})));
process.stdout.write("took: " + args.at(-1).split("\\n")[0] + "\\r\\n");
setInterval(() => {},1000);
(async () => {
    await fire("UserPromptSubmit");
    await call("ask_user",{question:"세션 정보를 어디에 저장할까요?",choices:["파일에 저장","데이터베이스에 저장"],recommended:1,why:"서버를 여러 대로 늘릴 계획이 있습니다."});
    process.stdout.write("asked\\r\\n");
    const reason = (await fire("Stop")).filter(Boolean).map(t => JSON.parse(t).reason).join();
    process.stdout.write("goes on\\r\\n");
    await call("finish_task",{result:"골라 주신 방법: " + (/"text":"([^"]*)"/.exec(reason) || [])[1]});
    await fire("Stop");
})();`;
sandbox(async t => {
    t.program("claude",standIn);
    const server = await t.serve(t.folder("shop-api")), {browser} = await t.browser();
    const page = await t.page(await browser.newContext({viewport:{width:1280,height:800}}),server.url,{search:"shop"});
    const shot = name => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,"ask-" + name + ".png")}) : undefined;
    const project = (await server.api("projectList")).projects[0].id;
    await server.api("projectTrust",{project,trusted:true});
    const {id,revision} = await server.api("automationCreate",{requestId:crypto.randomUUID(),name:"이슈 개발",project,draft:{trigger:{type:"manual",settings:{}},limit:3,steps:[
        {id:"work",type:"session.delegate",input:{runtime:"claude",environment:"local",prompt:"로그인 세션 저장을 구현해 줘. 구조를 정하는 결정은 나에게 물어봐."}},
        {id:"note",type:"transform",input:{said:"{{steps.work.answer}}"}}]}});
    await server.api("automationActivate",{rule:id,revision});
    const {run} = await server.api("automationStart",{rule:id,requestId:crypto.randomUUID()});

    // While it works and waits it is an ordinary row on the left.
    const row = page.locator(".tree .session").filter({hasText:"이슈 개발"});
    await row.waitFor();
    await row.click();
    await t.sees(page,"took: 로그인 세션 저장을 구현해 줘.");
    await t.sees(page,"asked");
    await shot("session");
    await page.evaluate(() => { location.hash = "#v/inbox"; });
    const choice = page.getByRole("button",{name:"데이터베이스에 저장",exact:true});
    await choice.waitFor();
    await page.getByText("세션 정보를 어디에 저장할까요?",{exact:false}).first().waitFor();
    await shot("question");
    await choice.click();
    const done = await t.until(async () => { const r = await server.api("automationRun",{run}); return r.status === "done" && r; },"the run goes on");
    assert.equal(done.steps[1].activity.output.said,"골라 주신 방법: 데이터베이스에 저장");
    console.log("PASS an agent asks in the middle, the answer from the Inbox reaches the same session, and the run goes on with its result");

    // The finished session leaves the list, and the run still leads to it.
    await row.waitFor({state:"detached"});
    await t.until(async () => (await server.api("sessionList",{project})).sessions.every(s => s.state === "exited"),"the terminal ends");
    assert.equal((await server.api("sessionList",{project})).sessions.length,1);
    await shot("after");
    console.log("PASS the finished session is folded away");
});
