// Plugins, several folders and panel scopes in the real page.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-plugins.cjs
const { pickFrom } = require("./pick.cjs");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { rmSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center, choose, unfold, section } = require("./web-support.cjs");
const { turnOn, viewIn, writeKit } = require("./plugin-kit.cjs");
const { trialHome } = require("./trial-home.cjs");

sandbox(async t => {
    const one = t.folder("one"), more = t.folder("more"), kit = t.folder("kit");
    t.program("codex","require('node:fs').writeFileSync(process.env.HOME+'/argv',JSON.stringify(process.argv.slice(2)));process.stdout.write('codex ready\\n');setInterval(()=>{},1000)");
    writeKit(kit,{name:"kit",title:"Kit",provides:["runtimes","environments"],permissions:["session.provide"],views:[{id:"board",title:"Kit 화면",html:"<!doctype html><p>kit board</p>"}],main:`export function activate(c) {
        c.register("runtimes",{id:"hello",title:"Hello 도구",command:async () => ({argv:["/bin/sh","-c","echo kit-hello; exec cat"]})});
        c.register("environments",{id:"wrap",title:"감싼 환경",command:async (_place,inner) => ({argv:["/usr/bin/env","KIT=1",...inner.argv]})});
    }`});
    for (const cwd of [one,more]) execFileSync("/usr/bin/git",["init","-q"],{cwd,env:{...trialHome(t.home),GIT_CONFIG_NOSYSTEM:"1"}});
    const server = await t.serve(one);
    const [project] = (await server.api("projectList")).projects;
    await server.api("checkoutConnect",{project:project.id,path:more});
    const second = (await server.api("projectList")).projects[0].checkouts.find(c => c.path === more).id;
    const {browser} = await t.browser();
    const page = await t.page(await browser.newContext({viewport:{width:1360,height:860}}),server.url,{search:"one"});
    const l = s => page.locator(s), dialog = l("dialog"), select = name => l(`dialog .ui-select[name=${name}]`);
    const offered = value => page.evaluate(v => !!document.querySelector("dialog .ui-select[name=environment]").offered.find(o => o.value === v).blocked,value);
    const agents = async () => (await server.api("sessionList",{project:project.id})).sessions;

    // An agent on this computer may use several folders of the project. A shell is not asked.
    const open = async () => { await t.newSession(page,"one"); await dialog.waitFor(); };
    await open();
    await choose(page,{runtime:"shell"});
    assert.equal(await l("dialog fieldset").isVisible(),false);
    await choose(page,{runtime:"codex"});
    await choose(page,{environment:"docker"});
    assert.equal(await l("dialog fieldset").isVisible(),false);
    await choose(page,{environment:"local"});
    await unfold(page);
    await page.getByRole("checkbox",{name:more}).check();
    await dialog.getByRole("button",{name:"시작"}).click();
    await t.sees(page,"codex ready");
    assert.deepEqual((await agents())[0].refs.checkouts,[project.checkouts[0].id,second]);
    assert(t.content("argv").includes(more));
    await l("main>header small").getByText("외 1개 폴더").waitFor();

    // Installed while the page is open: its panel, tool and environment appear without a reload.
    assert.equal(await l("#more [data-plugin]").count(),0);
    await turnOn(server.api,kit);
    await l("#more [data-plugin]").first().waitFor({state:"attached"});
    await t.tool(page,"plugin:kit/board");
    const frame = viewIn(page,'[data-panel="plugin:kit/board"]');
    await frame.getByText("kit board").waitFor();
    await open();
    await choose(page,{runtime:"kit/hello"});
    await choose(page,{environment:"kit/wrap"});
    assert.equal(await offered("docker"),true);
    await dialog.getByRole("button",{name:"시작"}).click();
    await t.sees(page,"kit-hello");
    // Its session has an icon in the tree, and the graph calls it by its title.
    await l(".tree .session").last().locator(".logo.plugin path").first().waitFor();
    await l(".tree .session").last().click();
    await t.tool(page,"graph");
    const nodes = l('[data-panel="graph"] .node.session');
    await nodes.filter({hasText:"Hello 도구"}).waitFor();
    assert.doesNotMatch((await nodes.allTextContents()).join(" "),/kit\//);
    await l('.dv-default-tab[data-tab="graph"]').getByRole("button").click();
    await l("main>header small").getByText("kit/wrap").waitFor();
    assert.equal(await l("#usage").isVisible(),false);
    // The program is there while the dialog opens, and gone when it is started.
    t.program("claude","");
    await open();
    await choose(page,{runtime:"claude"});
    await choose(page,{environment:"local"});
    assert.equal(await offered("kit/wrap"),true);
    // Refusals of the core are shown in Korean.
    rmSync(join(t.home,"bin/claude"));
    await dialog.getByRole("button",{name:"시작"}).click();
    await dialog.getByText("필요한 도구가 없습니다").waitFor();
    await page.keyboard.press("Escape");

    // The arrangement with the plugin survives a reload, and its panel goes away with the plugin.
    await t.until(async () => JSON.stringify((await server.api("dashboardList",{kind:"layout"})).items).includes("plugin:kit/board"),"the server keeps the arrangement");
    await page.reload();
    // It lies behind the session, where it was, and is read only when it is shown.
    await l('.dv-default-tab[data-tab="plugin:kit/board"]').click();
    await frame.getByText("kit board").waitFor();
    await server.api("pluginEnable",{plugin:"kit",enabled:false});
    await l('[data-panel="plugin:kit/board"]').waitFor({state:"detached"});
    await page.reload();
    await l(center + " .stage").waitFor();
    assert.equal(await l('.dv-default-tab[data-tab="session"]').count(),1);
    assert.equal(await l(".dv-tab").count(),1);

    // A panel opened for one folder gets that folder, stays in the session, and follows a later choice.
    const [session] = await agents();
    await t.show(page,session.id);
    await t.tool(page,"repositories");
    await l('[data-panel="repositories"]').getByText("more",{exact:false}).first().waitFor();
    const asked = page.waitForRequest(r => /^git/.test(r.postDataJSON()?.action) && r.postDataJSON().checkout === second);
    await l('[data-panel="repositories"]').getByRole("button",{name:"Git"}).last().click();
    await asked;
    assert.equal(await page.evaluate(() => document.querySelector(".tree [aria-current]").dataset.key),"s:" + session.id);
    // Choosing another session ends the special folder of that panel.
    const back = page.waitForRequest(r => /^git/.test(r.postDataJSON()?.action) && r.postDataJSON().checkout === project.checkouts[0].id);
    await t.show(page,(await agents())[1].id);
    await back;
    await t.show(page,session.id);
    await l('[data-tool="files"]').click();
    await pickFrom(l('[data-panel="files"] .ui-select'),second);
    await t.until(async () => page.calls.filter(c => c === "fileList").length >= 2,"files of the other folder");
    // Settings sections have an address of their own.
    await l("#settings").click();
    await section(page,"integrations");
    assert.match(page.url(),/#v\/integrations$/);
    await page.reload();
    await l('[data-section="integrations"][aria-pressed=true]').waitFor();
    console.log("PASS several folders, plugin panel, runtime and environment, scopes and settings sections");
});
