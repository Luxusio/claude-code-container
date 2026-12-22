// An agent whose session cannot be stored is not started, the page says why, and the same button works once there is room again.
// A removed link is gone at once, and the page says that it is not stored yet. A new one is refused.
// A real server and Chromium, a stand-in for the CLI. Build first, then: PW=<playwright-core> BIN=<chromium> node scripts/real-tests/messages-unsaved.cjs
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { existsSync, mkdirSync, readFileSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center } = require("./web-support.cjs");

void sandbox(async t => {
    t.program("claude",`require("node:fs").appendFileSync(process.env.HOME + "/started","x"); console.log("stand-in ready"); setInterval(() => {},1000);`);
    const {url,api} = await t.serve(t.folder("alpha"));
    const {browser} = await t.browser();
    const page = await t.page(await browser.newContext(),url);
    const {projects} = await api("projectList");
    const file = join(t.home,".ccc/server/state","coordinator-" + projects[0].id + ".json");
    await t.until(() => existsSync(file),"state of the coordinator");
    // A folder in its place refuses every save, like a full disk.
    const block = () => { rmSync(file); mkdirSync(join(file,"in-the-way"),{recursive:true}); };
    block();

    await page.locator(".project").filter({hasText:"alpha"}).getByLabel("alpha에 새 세션").click();
    await page.locator("dialog select[name=runtime]").selectOption("claude");
    await page.locator("dialog select[name=environment]").selectOption("local");
    await page.locator("dialog button[type=submit]").click();
    await page.locator("dialog").getByText("상태를 저장하지 못해 시작하지 않았습니다").waitFor();
    assert.equal((await api("sessionList",{project:projects[0].id})).sessions.length,0);
    assert.equal(t.content("started"),undefined);

    rmSync(file,{recursive:true});
    await page.locator("dialog button[type=submit]").click();
    await page.locator("dialog").waitFor({state:"detached"});
    await t.until(async () => /stand-in ready/.test(await t.screen(page,center)),"the CLI on screen");
    assert.equal((await api("sessionList",{project:projects[0].id})).sessions.length,1);
    assert.equal(t.content("started"),"x");
    console.log("An agent that cannot be stored is not started, and the page says so.");

    const project = projects[0].id, [first] = (await api("sessionList",{project})).sessions;
    const other = await api("sessionStart",{project,environment:"local",runtime:"claude",client:randomUUID(),requestId:randomUUID(),cols:80,rows:24});
    await api("messageLink",{project,session:first.id,other:other.id,enabled:true});
    const tool = page.locator('[data-tool="messages"]');
    if (!await tool.isVisible()) await page.locator(".tools > button").last().click();
    await tool.click();
    await page.locator(".msgs").waitFor();
    await page.evaluate(() => { for (const part of document.querySelectorAll(".msgs details")) part.open = true; });
    const panel = page.locator(".msgs"), remove = panel.getByRole("button",{name:"해제",exact:true});
    await remove.waitFor();
    const linked = async () => (await api("messageList",{project,session:first.id})).others[0].linked;
    const stored = () => JSON.parse(readFileSync(file,"utf8")).sessions.find(s => s.id === first.id).peers;
    assert.deepEqual(stored(),[other.id]);
    block();
    await remove.click();
    await page.getByText("해제한 연결과 줄인 권한은 지금부터 적용되지만 아직 저장하지 못했습니다.").first().waitFor();
    await remove.waitFor({state:"detached"});
    assert.equal(await linked(),false);
    await panel.getByLabel("연결할 세션").selectOption(other.id);
    await panel.getByRole("button",{name:"연결",exact:true}).click();
    await page.getByText("저장하지 못해 실행하지 않았습니다.").first().waitFor();
    assert.equal(await linked(),false);
    if (process.argv[2]) await page.screenshot({path:join(process.argv[2],"not-saved.png")});

    rmSync(file,{recursive:true});
    await t.until(() => existsSync(file),"another attempt to store");
    assert.deepEqual(stored(),[]);
    await panel.getByRole("button",{name:"연결",exact:true}).click();
    await remove.waitFor();
    assert.deepEqual(stored(),[other.id]);
    console.log("A removed link is gone at once and says that it is not stored yet. A new one is refused until it can be stored.");
});
