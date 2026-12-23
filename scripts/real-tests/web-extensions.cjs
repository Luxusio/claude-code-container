// Extensions, several folders and panel scopes in the real page.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-extensions.cjs
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { writeFileSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center } = require("./web-support.cjs");

sandbox(async t => {
    const one = t.folder("one"), more = t.folder("more"), kit = t.folder("kit");
    t.program("codex","require('node:fs').writeFileSync(process.env.HOME+'/argv',JSON.stringify(process.argv.slice(2)));process.stdout.write('codex ready\\n');setInterval(()=>{},1000)");
    writeFileSync(join(kit,"ccc-extension.json"),JSON.stringify({manifest:1,id:"test.kit",name:"Kit",version:"1.0.0",sdk:"1.0",main:"main.mjs",capabilities:["runtimes","environments","panels"],permissions:["session.provide"]}));
    writeFileSync(join(kit,"main.mjs"),`export function activate(c) {
        c.register("runtimes",{id:"hello",title:"Hello 도구",command:async () => ({argv:["/bin/sh","-c","echo kit-hello; exec cat"]})});
        c.register("environments",{id:"wrap",title:"감싼 환경",command:async (_place,inner) => ({argv:["/usr/bin/env","KIT=1",...inner.argv]})});
        c.register("panels",{id:"board",title:"Kit 화면",place:"right",page:"board.html"});
    }`);
    writeFileSync(join(kit,"board.html"),"<!doctype html><p id=out>-</p><script>ccc.onRefresh(()=>{out.textContent='project '+(ccc.scope.project||'none')})</script>");
    for (const cwd of [one,more]) execFileSync("/usr/bin/git",["init","-q"],{cwd,env:{HOME:t.home,GIT_CONFIG_NOSYSTEM:"1"}});
    const server = await t.serve(one);
    const [project] = (await server.api("projectList")).projects;
    await server.api("checkoutConnect",{project:project.id,path:more});
    const second = (await server.api("projectList")).projects[0].checkouts.find(c => c.path === more).id;
    const approve = async () => {
        const {extensions:[e]} = await server.api("extensionList");
        await server.api("extensionApprove",{extension:e.id,revision:e.waiting.revision,permissions:e.waiting.permissions});
        await t.until(async () => (await server.api("extensionContributed",{kinds:["panels"]})).contributions.panels.some(p => p.id === "test.kit/board"),"extension runs");
    };
    const {browser} = await t.browser();
    const page = await t.page(await browser.newContext({viewport:{width:1360,height:860}}),server.url);
    const l = s => page.locator(s), dialog = l("dialog"), select = name => l(`dialog select[name=${name}]`);
    const offered = value => page.evaluate(v => [...document.querySelector("dialog select[name=environment]").options].find(o => o.value === v).disabled,value);
    const agents = async () => (await server.api("sessionList",{project:project.id})).sessions;

    // An agent on this computer may use several folders of the project. A shell is not asked.
    const open = async () => { await page.getByLabel("one에 새 세션").click(); await dialog.waitFor(); };
    await open();
    await select("runtime").selectOption("shell");
    assert.equal(await l("dialog fieldset").isVisible(),false);
    await select("runtime").selectOption("codex");
    await select("environment").selectOption("docker");
    assert.equal(await l("dialog fieldset").isVisible(),false);
    await select("environment").selectOption("local");
    await l("dialog .further summary").click();
    await page.getByRole("checkbox",{name:more}).check();
    await dialog.getByRole("button",{name:"시작"}).click();
    await t.sees(page,"codex ready");
    assert.deepEqual((await agents())[0].refs.checkouts,[project.checkouts[0].id,second]);
    assert(t.content("argv").includes(more));
    await l(center + " .bar").getByText("외 1개 폴더").waitFor();

    // Installed while the page is open: its panel, tool and environment appear without a reload.
    assert.equal(await l("#more [data-extension]").count(),0);
    await server.api("extensionConnect",{path:kit});
    await approve();
    await l("#more [data-extension]").first().waitFor({state:"attached"});
    await t.tool(page,"test.kit/board");
    const frame = page.frameLocator('[data-panel="test.kit/board"] iframe');
    await frame.getByText("project " + project.id).waitFor();
    await open();
    await select("runtime").selectOption("test.kit/hello");
    await select("environment").selectOption("test.kit/wrap");
    assert.equal(await offered("docker"),true);
    await dialog.getByRole("button",{name:"시작"}).click();
    await t.sees(page,"kit-hello");
    // Its session has an icon in the tree, and the graph calls it by its title.
    assert.notEqual(await l(".tree .session .logo").last().evaluate(e => getComputedStyle(e,"::after").content),"none");
    await l(".tree .session").last().click();
    await l('.tree [data-key^="r:"]').click();
    const nodes = l('[data-panel="graph"] .node.session');
    await nodes.filter({hasText:"Hello 도구"}).waitFor();
    assert.doesNotMatch((await nodes.allTextContents()).join(" "),/test\.kit/);
    await l('.dv-default-tab[data-tab="graph"]').getByRole("button").click();
    await l(center + " .ui-badge").getByText("test.kit/wrap").waitFor();
    assert.equal(await l("#usage").isVisible(),false);
    // The program is there while the dialog opens, and gone when it is started.
    t.program("claude","");
    await open();
    await select("runtime").selectOption("claude");
    await select("environment").selectOption("local");
    assert.equal(await offered("test.kit/wrap"),true);
    // Refusals of the core are shown in Korean.
    rmSync(join(t.home,"bin/claude"));
    await dialog.getByRole("button",{name:"시작"}).click();
    await dialog.getByText(/이 컴퓨터에 설치되어 있지 않습니다/).waitFor();
    await page.keyboard.press("Escape");

    // The arrangement with the extension survives a reload, and its panel goes away with the extension.
    await t.until(async () => JSON.stringify((await server.api("dashboardList",{kind:"layout"})).items).includes("test.kit/board"),"the server keeps the arrangement");
    await page.reload();
    await frame.getByText("project " + project.id).waitFor();
    await server.api("extensionEnable",{extension:"test.kit",enabled:false});
    await l('[data-panel="test.kit/board"]').waitFor({state:"detached"});
    await page.reload();
    await l(center + " .bar").waitFor();
    assert.equal(await l('.dv-default-tab[data-tab="session"]').count(),1);
    assert.equal(await l(".dv-tab").count(),1);

    // A panel opened for one folder gets that folder, stays in the session, and follows a later choice.
    const [session] = await agents();
    await l(`.tree [data-key="s:${session.id}"]`).click();
    await t.tool(page,"repositories");
    await l('[data-panel="repositories"]').getByText("more",{exact:false}).first().waitFor();
    const asked = page.waitForRequest(r => /^git/.test(r.postDataJSON()?.action) && r.postDataJSON().checkout === second);
    await l('[data-panel="repositories"]').getByRole("button",{name:"Git"}).last().click();
    await asked;
    assert.equal(await page.evaluate(() => document.querySelector(".tree [aria-current]").dataset.key),"s:" + session.id);
    // Choosing another session ends the special folder of that panel.
    const back = page.waitForRequest(r => /^git/.test(r.postDataJSON()?.action) && r.postDataJSON().checkout === project.checkouts[0].id);
    await l(`.tree [data-key="s:${(await agents())[1].id}"]`).click();
    await back;
    await l(`.tree [data-key="s:${session.id}"]`).click();
    await l('[data-tool="files"]').click();
    await l('[data-panel="files"] select').selectOption(second);
    await t.until(async () => page.calls.filter(c => c === "fileList").length >= 2,"files of the other folder");
    // Settings sections have an address of their own.
    await l("#settings").click();
    await l('[data-section="integrations"]').click();
    assert.match(page.url(),/#v\/integrations$/);
    await page.reload();
    await l('[data-section="integrations"][aria-pressed=true]').waitFor();
    console.log("PASS several folders, extension panel, runtime and environment, scopes and settings sections");
});
