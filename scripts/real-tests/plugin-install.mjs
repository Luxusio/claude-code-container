// From adding a plugin to removing it, in the real page of a real server with real plugin processes and Chromium.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/plugin-install.mjs
// Views themselves are checked in plugin-page.mjs, focus and failures of the cards in plugin-cards.mjs.
import { pickFrom, valueOf } from "./pick.cjs";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { viewIn, writeKit } from "./plugin-kit.cjs";

const {sandbox,alive} = createRequire(import.meta.url)("./web-support.cjs");
/** Processes below the one of the server that belong to plugins. */
const below = (server, pattern) => spawnSync("/usr/bin/pgrep",["-P",String(server),"-f",pattern],{encoding:"utf8"}).stdout.split("\n").filter(Boolean).map(Number);

await sandbox(async t => {
    const one = t.folder("one"), sample = t.folder("sample"), secret = "browser-secret";
    cpSync(join(process.cwd(),"packages/plugin-sdk/example"),sample,{recursive:true});
    const file = join(sample,"plugin.json"), edit = change => { const value = JSON.parse(readFileSync(file,"utf8")); change(value,value.extensions["io.github.luxusio.ccc"]); writeFileSync(file,JSON.stringify(value)); };
    edit((_,own) => own.settings.push({key:"token",title:"토큰",type:"secret"}));
    let server = await t.serve(one), pid = (await server.api("systemState")).pid;
    const mains = () => below(pid,"plugin/composition/host-process"), servers = () => below(pid,"server/main.mjs");
    const [{id:project,checkouts:[{id:checkout}]}] = (await server.api("projectList")).projects, installed = async id => (await server.api("pluginList")).plugins.find(e => e.id === id);
    const {browser} = await t.browser(), page = await t.page(await browser.newContext({viewport:{width:1280,height:1000}}),server.url + "#v/plugins");
    const dialog = page.locator("dialog"), card = name => page.locator(".plugin-card").filter({has:page.locator("header h3",{hasText:name})});
    const shot = async name => { if (process.env.CCC_WEB_TEST_ARTIFACTS) await page.screenshot({path:join(process.env.CCC_WEB_TEST_ARTIFACTS,name + ".png"),fullPage:true}); };
    const connect = async folder => {
        await page.getByRole("button",{name:"플러그인 추가"}).click();
        await dialog.getByRole("tab",{name:"폴더"}).click();
        await dialog.locator("[name=path]").fill(folder);
        await dialog.getByRole("button",{name:"추가",exact:true}).click();
        await dialog.waitFor({state:"detached"});
    };
    const agree = async name => {
        await card(name).getByRole("button",{name:"확인하고 켜기"}).waitFor();
        const all = card(name).getByRole("checkbox",{name:"모든 프로젝트"});
        if (await all.count()) await all.check();
        await card(name).getByRole("button",{name:"확인하고 켜기"}).click();
        await card(name).getByText("사용 중",{exact:true}).first().waitFor();
    };

    // --- review and settings
    await connect(sample);
    const notes = card("메모");
    for (const text of ["생김: 스킬: notes","생김: 화면: 메모 (세션 옆, 대시보드)","실행하는 명령: node ${PLUGIN_ROOT}/server/main.mjs"]) await notes.getByText(text).waitFor();
    assert.deepEqual([mains(),servers()],[[],[]],"nothing runs before the review");
    const start = notes.getByRole("button",{name:"확인하고 켜기"});
    assert.equal(await start.getAttribute("aria-disabled"),"true","it has to be on somewhere");
    await shot("plugin-review");
    await notes.getByRole("checkbox",{name:"one",exact:true}).check();
    await start.click();
    await notes.getByText("사용 중",{exact:true}).first().waitFor();
    assert.deepEqual((await installed("notes")).projects,[project]);
    assert.equal(mains().length,1);
    const field = name => notes.locator(`[name="notes/${name}"]`);
    await field("prefix").fill("적음");
    await field("token").fill(secret);
    // Drawing the list again keeps what was typed and the place of the cursor, and waits for the end of a syllable.
    await field("prefix").evaluate(e => { e.focus(); e.setSelectionRange(1,1); });
    edit(value => { value.description = "새 설명 하나"; });
    await notes.getByText("새 설명 하나").waitFor();
    assert.deepEqual(await page.evaluate(() => [document.activeElement.name,document.activeElement.selectionStart]),["notes/prefix",1]);
    await field("prefix").evaluate(e => { window.composed = e; e.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true})); });
    edit(value => { value.description = "새 설명 둘"; });
    await t.until(async () => (await installed("notes")).description === "새 설명 둘","the next version");
    await t.delay(1000);
    assert.equal(await page.evaluate(() => window.composed.isConnected),true,"the field that is being typed in stays");
    await field("prefix").evaluate(e => e.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true})));
    await notes.getByText("새 설명 둘").waitFor();
    assert.equal(await valueOf(field("token")),secret);
    await notes.getByRole("button",{name:"설정 저장"}).click();
    await notes.getByPlaceholder("저장됨. 바꾸려면 새 값을 입력하세요").waitFor();
    assert(!JSON.stringify(await server.api("pluginList")).includes(secret));
    console.log("PASS connect, review, projects and settings through the page");

    // --- updates while a session runs
    const client = randomUUID(), size = {cols:80,rows:24};
    const open = more => server.api("sessionStart",{project,environment:"local",runtime:"shell",client,requestId:randomUUID(),...size,...more});
    const stop = async id => { const {lease} = await server.api("sessionClaim",{project,id,client}); await server.api("sessionStop",{project,id,client,lease}); };
    const version = async () => { const e = await installed("notes"); return e.versions.find(v => v.revision === e.active).version; };
    await t.until(() => mains().length === 1,"one version runs");
    const [before] = mains(), shell = await open();
    edit(value => { value.version = "1.1.0"; });
    await t.until(async () => await version() === "1.1.0","the update");
    assert(alive(before) && mains().length === 2,"the session keeps its version");
    await stop(shell.id);
    await t.until(() => !alive(before),"the earlier version ends with the session");
    const module = readFileSync(join(sample,"main.mjs"),"utf8");
    writeFileSync(join(sample,"main.mjs"),"broken(");
    await notes.getByText("새 버전을 불러오지 못해 이전 버전을 계속 사용합니다").waitFor();
    await shot("plugin-failed");
    writeFileSync(join(sample,"main.mjs"),module);
    await notes.getByText("새 버전을 불러오지 못해 이전 버전을 계속 사용합니다").waitFor({state:"detached"});
    console.log("PASS update by itself, a session keeps its version, a broken version changes nothing");

    // --- a view that never ends its work
    await connect(writeKit(t.folder("loop"),{name:"loop",title:"Loop",views:[{id:"wild",title:"Loop 화면",html:"<!doctype html><button onclick='setTimeout(() => { for(;;); },100)'>돌기</button>"}]}));
    await agree("Loop");
    await page.locator(".project").first().click();
    if (!await page.locator(".tools").count()) await t.start(page,"one");
    await t.tool(page,"plugin:loop/wild");
    await viewIn(page,'[data-panel="plugin:loop/wild"]').getByRole("button",{name:"돌기"}).click();
    await t.delay(500);
    const answered = await Promise.race([page.evaluate(() => new Promise(done => setTimeout(() => done(true),0))),t.delay(5000).then(() => false)]);
    assert(answered,"the page goes on beside an endless loop in a view");
    await page.locator('.dv-default-tab[data-tab="plugin:loop/wild"]').getByRole("button").click();
    await page.locator('[data-panel="plugin:loop/wild"]').waitFor({state:"detached"});
    await server.api("pluginRemove",{plugin:"loop"});
    console.log("PASS the page goes on beside an endless loop in a view");

    // --- runtime, environment and Git action of a plugin
    await page.evaluate(() => { location.hash = "#v/plugins"; });
    await connect(writeKit(t.folder("tools"),{name:"tools",title:"Tools",provides:["runtimes","environments","gitActions"],permissions:["session.provide"],main:`export function activate(c) {
        c.register("runtimes",{id:"hello",title:"Hello",command:async place => ({argv:["/bin/sh","-c","printf 'hello:%s:%s' \\"$WORD\\" \\"$1\\"; sleep 60","sh",place.path],env:{WORD:"말"}})});
        c.register("environments",{id:"wrap",title:"Wrapped",command:async (place,inner) => ({argv:["/usr/bin/env","INSIDE=wrap",...inner.argv],env:inner.env})});
        c.register("gitActions",{id:"path",title:"Show",target:"checkout",effect:"read",run:async t => ({text:t.path})}); }`}));
    await agree("Tools");
    assert.equal((await server.api("pluginContributed",{kinds:["runtimes","environments"]})).contributions.runtimes[0].id,"tools/hello");
    const output = async id => (await server.api("sessionRead",{project,id,client,after:0})).data;
    const hello = await open({environment:"tools/wrap",runtime:"tools/hello"}), inside = await open({environment:"tools/wrap"});
    assert.match(hello.title,/^Hello \d+$/);
    await t.until(async () => (await output(hello.id)).includes("hello:말:" + one),"output");
    const {lease} = await server.api("sessionClaim",{project,id:inside.id,client});
    await server.api("sessionInput",{project,id:inside.id,client,lease,data:"echo in-$INSIDE\n"});
    await t.until(async () => (await output(inside.id)).includes("in-wrap"),"environment");
    for (const [more,code] of [[{environment:"tools/wrap",runtime:"claude"},"unsupported"],[{environment:"docker",runtime:"tools/hello"},"unsupported"],[{runtime:"tools/none"},"plugin-missing"]])
        await assert.rejects(open(more),error => error.code === code);
    assert.equal((await server.api("pluginGitAction",{project,checkout,name:"tools/path",commits:[],requestId:randomUUID()})).text,one);
    console.log("PASS runtime, environment and Git action of a plugin");

    // --- the next version declares the same keys differently, and the user returns and then takes the newest one
    const changing = t.folder("changing"), declare = (version, token, choices, permissions = []) => writeKit(changing,{name:"changing",title:"Changing",version,permissions,main:"export function activate() {}",
        settings:[{key:"token",title:"Token",type:token},{key:"mode",title:"Mode",type:"choice",choices}]});
    declare("1.0.0","secret",["fast","slow"]);
    await connect(changing);
    await agree("Changing");
    const changed = card("Changing"), value = key => changed.locator(`[name="changing/${key}"]`);
    await value("token").fill("panel-secret");
    await pickFrom(value("mode"),"slow");
    await changed.getByRole("button",{name:"설정 저장"}).click();
    await changed.getByPlaceholder("저장됨. 바꾸려면 새 값을 입력하세요").waitFor();
    declare("2.0.0","text",["fast","safe"]);
    await changed.locator("header").getByText("2.0.0").waitFor();
    assert.deepEqual([await valueOf(value("token")),await valueOf(value("mode"))],["",""],"neither the secret nor a choice that is not in effect is shown");
    declare("3.0.0","text",["fast","safe"],["session.read"]);
    await changed.getByRole("button",{name:"업데이트 적용"}).waitFor();
    await changed.getByText(/^버전 \d+개$/).click();
    await changed.getByRole("button",{name:"되돌리기"}).last().click();
    await changed.getByText("되돌린 버전을 사용 중입니다").waitFor();
    await changed.getByRole("button",{name:"업데이트 적용"}).click();
    await changed.locator("header").getByText("3.0.0").waitFor();
    assert.equal(await changed.getByText("되돌린 버전을 사용 중입니다").count(),0);
    await changed.getByRole("button",{name:"제거"}).click();
    await dialog.getByRole("button",{name:"제거"}).click();
    await changed.waitFor({state:"detached"});
    console.log("PASS changed settings, return and newest version");

    // --- a killed server
    const former = [...mains(),...servers()];
    await server.end("SIGKILL");
    await t.until(() => former.every(p => !alive(p)),"plugins end with a killed server");
    server = await t.serve(one);
    pid = (await server.api("systemState")).pid;
    await t.until(async () => { const {plugins} = await server.api("pluginList"); return plugins.length === 2 && plugins.every(e => e.state === "running") && mains().length === 2; },"recovery");
    assert.equal((await installed("tools")).inUse,2,"running sessions still hold their version");
    await page.goto(server.url + "#v/plugins");
    await notes.getByText(/^버전 \d+개$/).click();
    const download = page.waitForEvent("download");
    await notes.getByRole("button",{name:"파일로 저장"}).first().click();
    await dialog.getByRole("button",{name:"이 내용으로 저장"}).click();
    const packed = join(t.home,"notes.cccplugin");
    await (await download).saveAs(packed);
    await notes.getByRole("button",{name:"끄기"}).click();
    await notes.getByText("꺼짐").waitFor();
    assert.equal(mains().length,1);
    await notes.getByRole("button",{name:"제거"}).click();
    await dialog.getByRole("button",{name:"제거"}).click();
    await notes.waitFor({state:"detached"});
    await page.getByRole("button",{name:"플러그인 추가"}).click();
    await dialog.getByRole("tab",{name:"파일"}).click();
    await dialog.locator("[name=file]").setInputFiles(packed);
    await dialog.getByRole("button",{name:"추가",exact:true}).click();
    await agree("메모");
    await shot("plugin-list");
    console.log("PASS a killed server, saving as a file, off, removal and adding from the file");
    for (const {id} of [hello,inside]) await stop(id);
    const last = [...mains(),...servers()];
    await server.end();
    await t.until(() => last.every(p => !alive(p)),"plugins end with the server");
});
