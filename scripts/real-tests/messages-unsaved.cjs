// An agent whose session cannot be stored is not started, the page says why, and the same button works once there is room again.
// A real server and Chromium, a stand-in for the CLI. Build first, then: PW=<playwright-core> BIN=<chromium> node scripts/real-tests/messages-unsaved.cjs
const assert = require("node:assert/strict");
const { existsSync, mkdirSync, rmSync } = require("node:fs");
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
    rmSync(file);
    mkdirSync(join(file,"in-the-way"),{recursive:true});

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
});
