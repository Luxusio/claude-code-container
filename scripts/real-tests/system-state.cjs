// Saved data that this version cannot read, and what the page says about it: agent links, config.json, a webhook that is too large.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/system-state.cjs
const { valueOf } = require("./pick.cjs");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { readFileSync, readdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, section } = require("./web-support.cjs");
const { trialHome } = require("./trial-home.cjs");

const shots = process.env.CCC_WEB_TEST_ARTIFACTS;
/** Whether the settings take the focus or a click, by default those that the server keeps. Fails if they are only partly blocked. */
const usable = async (general, which = ".controls :is(input,.ui-select:not([name=theme]))") => {
    // The rare ones are folded away.
    await general.evaluate(root => { for (const more of root.querySelectorAll("details")) more.open = true; });
    const found = await general.evaluate((root, selector) => [...root.querySelectorAll(selector)].map(control => {
        control.scrollIntoView({block:"center"});
        const {x,y,width,height} = control.getBoundingClientRect(), hit = document.elementFromPoint(x + width / 2,y + height / 2);
        control.focus();
        return [document.activeElement === control,!!hit && (control.contains(hit) || !!hit.closest("label")?.contains(control))];
    }).flat(),which);
    assert(found.length >= (which.includes("input") ? 10 : 2) && new Set(found).size === 1,"all settings alike: " + found);
    return found[0];
};

void sandbox(async t => {
    const root = t.folder("app"), state = join(t.home,".ccc/server/state"), config = join(t.home,".ccc/config.json");
    let server = await t.serve(root);
    const project = (await server.api("projectList")).projects[0].id, file = join(state,"coordinator-" + project + ".json");
    const json = path => JSON.parse(readFileSync(path,"utf8")), notices = async () => (await server.api("inboxList")).notices.filter(n => n.state === "open");
    const start = runtime => server.api("sessionStart",{project,environment:"local",runtime,client:randomUUID(),cols:80,rows:24,requestId:randomUUID()});
    const ready = () => JSON.parse(execFileSync(process.execPath,[join(process.cwd(),"dist/system/composition/server-process.js"),"check"],
        {encoding:"utf8",env:{...trialHome(t.home),PATH:"/usr/bin:/bin",SHELL:"/bin/sh"}}).trim().split("\n").pop()).state;
    const {port,version} = json(file);
    assert(version >= 1);
    assert.equal(ready(),"readable");
    await server.end("SIGTERM");

    const newer = JSON.stringify({...json(file),version:version + 1,sessions:[{phase:"scheduled"}]});
    writeFileSync(file,newer);
    assert.equal(ready(),"newer");
    server = await t.serve(root);
    assert.equal(readFileSync(file,"utf8"),newer);
    await start("shell");
    t.program("claude","setInterval(() => {},1000);");
    await assert.rejects(start("claude"),{code:"state-newer"});
    assert.equal(readFileSync(file,"utf8"),newer);
    assert.deepEqual((await notices()).map(n => n.title),["app: 에이전트 연결 정보를 읽지 못했습니다"]);
    console.log("PASS links of a newer version stay, agents are refused and shells work");

    const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1280,height:800}});
    let page = await t.page(context,server.url);
    const inbox = async text => {
        await page.evaluate(() => { location.hash = "#v/inbox"; });
        await page.getByText(text).first().waitFor();
    };
    await inbox("더 새로운 CCC가 저장한 정보입니다.");
    if (shots) await page.screenshot({path:join(shots,"links.png")});
    await page.close();
    await server.end("SIGTERM");

    writeFileSync(file,newer.slice(0,newer.length - 20));
    server = await t.serve(root);
    assert.equal(json(file).port,port);
    assert.equal(readdirSync(state).filter(name => name.endsWith(".unreadable")).length,1);
    await start("claude");
    console.log("PASS damaged links are kept aside and the port stays");

    const {id,revision} = await server.api("automationCreate",{requestId:randomUUID(),name:"외부 알림",project,
        draft:{trigger:{type:"webhook",settings:{}},limit:3,steps:[{id:"note",type:"transform",input:{text:"x"}}]}});
    await server.api("automationActivate",{rule:id,revision});
    await server.api("automationWebhook",{rule:id});
    const address = (await server.api("automationRead",{rule:id})).webhook.url;
    for (let i = 0; i < 2; i++) assert.equal((await fetch(address,{method:"POST",body:"x".repeat(300000)}).catch(() => ({status:413}))).status,413);
    // Without a declared length the server finds out while it reads.
    const endless = new ReadableStream({start(c) { for (let i = 0; i < 5; i++) c.enqueue(new Uint8Array(65536)); c.close(); }});
    await fetch(address,{method:"POST",body:endless,duplex:"half"}).catch(() => undefined);
    const large = (await notices()).filter(n => n.text?.includes("256KB"));
    assert.equal(large.length,1);

    writeFileSync(config,'{"defaultTool":"cod');
    page = await t.page(context,server.url);
    await inbox("누가 보냈는지는 확인하지 못했습니다");
    await page.locator("#settings").click();
    const general = page.locator(".general");
    await general.getByText("저장된 설정을 읽을 수 없어 기본값을 보여 줍니다.").waitFor();
    // The theme belongs to this browser and can still be changed.
    const tool = general.locator(".ui-select:not([name=theme])").first();
    assert.equal(await usable(general),false,"nothing that the server keeps can be changed, neither with the pointer nor with the keyboard");
    assert.equal(await usable(general,".controls [name=theme]"),true,"the theme can still be changed");
    if (shots) await page.screenshot({path:join(shots,"settings.png")});
    writeFileSync(config,'{"defaultTool":"codex"}');
    await page.evaluate(() => { location.hash = "#v/inbox"; });
    await page.locator("#settings").click();
    await t.until(() => usable(general),"settings can be changed again");
    assert.equal(await valueOf(tool),"codex");
    assert.equal(await general.getByText("저장된 설정을 읽을 수 없어").count(),0);

    // Readable, but one value is not allowed. The page names it, keeps the saved tool and exports no defaults.
    writeFileSync(config,'{"defaultTool":"codex","inbox":{"refreshSeconds":1}}');
    await page.evaluate(() => { location.hash = "#v/inbox"; });
    await page.locator("#settings").click();
    await general.getByText("기본값을 보여 줍니다: inbox.refreshSeconds. ~/.ccc/config.json").waitFor();
    assert.equal(await valueOf(tool),"codex");
    if (shots) await page.screenshot({path:join(shots,"wrong-value.png")});
    await section(page,"settings-file");
    await page.getByRole("button",{name:"파일로 내보내기"}).click();
    await page.getByText("저장된 설정을 읽을 수 없어 내보내지 않았습니다. ~/.ccc/config.json").first().waitFor();
    if (shots) await page.screenshot({path:join(shots,"export.png")});
    assert.equal((await server.api("pageOptions")).defaultTool,"codex");
    console.log("PASS the page names a webhook that was too large and settings that cannot be read");
});
