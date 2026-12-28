// The server section of the settings page in a real Chromium: update notice, restart, a held update.
//   PW=<playwright-core> BIN=<chromium> [SHOTS=<folder>] node scripts/real-tests/system-panel.mjs
// Runs a copy of the built dist in a temporary HOME. The start-at-login switch is only read here,
// because it would reach the real launchd. src/__tests__/system-login.test.ts covers it with a stand-in.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { rebuildPage } from "./system-page-build.mjs";

const {small,section} = createRequire(import.meta.url)("./web-support.cjs");

const root = realpathSync(mkdtempSync("/tmp/ccc-y-")), home = join(root,"h"), app = join(root,"app"), project = join(root,"project"), bin = join(root,"bin");
for (const folder of [home,app,project,bin]) mkdirSync(folder);
symlinkSync(process.execPath,join(bin,"node"));
cpSync("dist",join(app,"dist"),{recursive:true});
for (const link of ["agent-hooks","claude-link","codex-link"]) cpSync("scripts/" + link,join(app,"scripts",link),{recursive:true});
symlinkSync(join(process.cwd(),"node_modules"),join(app,"node_modules"));
// CCC_PROFILE keeps the usage display away from the login of this Mac.
const env = {HOME:home,CCC_PROGRAM_FOLDERS:"given",PATH:bin + ":/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",CCC_DEVICE_BROKER_AUTO_START:"0",CCC_PROFILE:"default",DOCKER_HOST:"unix:///nonexistent"};
const json = path => { try { return JSON.parse(readFileSync(path,"utf8")); } catch { return undefined; } };
const owner = () => json(join(home,".ccc/server/pty/owner.json"))?.identity.pid;
const alive = pid => { try { process.kill(pid,0); return true; } catch { return false; } };
async function until(check, what, timeout = 20000) {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(50)) { const value = await check(); if (value) return value; }
    throw new Error("Timed out: " + what);
}
/** Stands in for an installation: the same files with another version, put in place at once. */
let current = json("package.json").version;
function install(version, ...changes) {
    const replace = (path,edit) => { const file = join(app,path); writeFileSync(file + ".new",edit(readFileSync(file,"utf8"))); renameSync(file + ".new",file); };
    replace("dist/utils.js",text => text.replace('"' + current + '"','"' + version + '"'));
    for (const change of changes) replace(...change);
    const assets = join(app,"dist/web/assets");
    cpSync(assets,assets + ".new",{recursive:true});
    rebuildPage(assets + ".new",version);
    rmSync(assets,{recursive:true});
    renameSync(assets + ".new",assets);
    writeFileSync(join(app,"package.json"),JSON.stringify({...json("package.json"),version}));
    current = version;
}
install("9.0.1");

let browser, child;
try {
    child = spawn(process.execPath,[join(app,"dist/index.js"),"agent","serve"],{cwd:project,env,stdio:["ignore","pipe","inherit"]});
    let text = "";
    child.stdout.on("data",chunk => { text += chunk; });
    const url = await until(() => /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(text)?.[0],"server");
    const api = async (action, params = {}) => {
        const response = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(url).origin},body:JSON.stringify({action,...params})});
        const value = await response.json();
        assert(response.ok,JSON.stringify(value));
        return value;
    };
    const id = (await api("projectList")).projects[0].id;
    const session = await api("sessionStart",{project:id,environment:"local",runtime:"shell",client:randomUUID(),cols:80,rows:24,requestId:randomUUID()});

    browser = await createRequire(import.meta.url)(process.env.PW).chromium.launch({executablePath:process.env.BIN,headless:true});
    const page = await browser.newPage({viewport:{width:1200,height:860}});
    page.setDefaultTimeout(30000);
    const errors = [], calls = [];
    page.on("pageerror",error => errors.push(error.message));
    page.on("request",r => { if (r.method() === "POST") try { calls.push(r.postDataJSON()?.action); } catch { /* not JSON */ } });
    const shot = async name => { if (process.env.SHOTS) await page.screenshot({path:join(process.env.SHOTS,"system-" + name + ".png")}); };
    await page.goto(url);
    await page.locator("#settings").click();
    await section(page,"system");
    const panel = page.locator(".sys-panel"), shows = value => panel.getByText(value).first().waitFor({timeout:20000});
    await shows("9.0.1");
    await shows("1개");
    assert.equal(await panel.locator("input[type=checkbox]").isChecked(),false);
    await shot("plain");
    /** What every element of this panel looks like. All panels share one page and stay in it after a visit. */
    const looks = () => panel.evaluate(root => [root,...root.querySelectorAll("*")].map(e => {
        const style = getComputedStyle(e);
        return e.tagName + "." + e.className + " " + [...style].map(name => name + ":" + style.getPropertyValue(name)).join(";");
    }));
    /** The panel that was opened shows what it has. */
    const loaded = () => page.waitForFunction(() => {
        const seen = selector => [...document.querySelectorAll(selector)].some(e => e.checkVisibility());
        return seen(".panel-body") && !seen(".ui-loading");
    });
    async function visitAll() {
        await page.evaluate(to => { location.hash = to; },"#p/" + id + "/" + session.id);
        for (const tool of await page.locator("[data-tool]").evaluateAll(all => all.map(b => b.dataset.tool))) {
            const button = page.locator(`[data-tool="${tool}"]`);
            // This folder has no repository, so the changes go away as soon as the page knows it.
            if (tool === "git") { await button.waitFor({state:"hidden"}); continue; }
            // The menu with the tool before takes a moment to go.
            await page.waitForFunction(() => ![...document.querySelectorAll("[popover]")].some(e => e.checkVisibility()));
            if (!await button.isVisible()) await page.locator(".tools > [data-action=more]").click();
            await button.click();
            await loaded();
        }
        for (const name of ["home","inbox","dashboard","automation"]) { await page.evaluate(to => { location.hash = to; },"#v/" + name); await loaded(); }
        await page.locator("#settings").click();
        for (const name of await page.locator("[data-section]").evaluateAll(all => all.map(e => e.dataset.section))) { await section(page,name); await loaded(); }
        await section(page,"system");
        await loaded();
    }
    const alone = await looks();
    await visitAll();
    assert.deepEqual(await looks(),alone,"no other panel changes how this one looks");
    await shot("visited");
    const asked = calls.filter(c => c === "systemState").length;
    await delay(1500);
    assert.equal(calls.filter(c => c === "systemState").length,asked,"an open panel does not poll");

    // The switch is answered here, because the real answer would reach launchd.
    let login = "off";
    await page.route("**/api",async route => {
        const {action,on} = route.request().postDataJSON();
        if (action === "systemLogin") { login = on ? "on" : "off"; return route.fulfill({json:{login}}); }
        if (action !== "systemState") return route.continue();
        const response = await route.fetch();
        return route.fulfill({response,json:{...await response.json(),login}});
    });
    const focused = () => page.evaluate(() => document.activeElement === window.kept && document.activeElement !== document.body);
    const keep = locator => locator.evaluate(e => { e.focus(); window.kept = e; });
    await keep(panel.locator("input[type=checkbox]"));
    await page.keyboard.press("Space");
    await shows("다음 로그인부터 CCC 서버가 자동으로 시작됩니다.");
    assert(await focused(),"the switch keeps the keyboard focus");
    // The write and the reading after it fail for one reason, which is said once and goes when the server answers again.
    const free = () => panel.locator("button[aria-disabled=true]").first().waitFor({state:"detached"});
    await free();
    const nobody = route => route.abort("connectionrefused");
    await page.route("**/api",nobody);
    await page.route("**/probe",nobody);
    // The open request for events ends with the next one, and the page notices that nobody answers.
    await api("projectRename",{project:id,name:"renamed"});
    await page.getByText("서버 연결 끊김").waitFor({timeout:40000});
    await panel.locator("input[type=checkbox]").focus();
    await page.keyboard.press("Space");
    await shows("CCC 서버와 연결이 끊겨 요청을 보내지 못했습니다");
    await free();
    assert.equal(await panel.locator(".ui-notice").count(),1);
    assert.equal(await panel.locator("input[type=checkbox]").isChecked(),true,"the switch shows what is saved");
    await page.unroute("**/api",nobody);
    await page.unroute("**/probe",nobody);
    await page.getByText("서버 연결 끊김").waitFor({state:"hidden"});
    // Nobody presses anything. The same server is back, so the panel reads again.
    await panel.locator(".ui-notice").waitFor({state:"detached"});
    const line = await panel.locator(".sys-status").elementHandle();
    await keep(panel.getByRole("button",{name:"서버 끄기"}));
    const other = await api("sessionStart",{project:id,environment:"local",runtime:"shell",client:randomUUID(),cols:80,rows:24,requestId:randomUUID()});
    await shows("2개");
    assert(await focused(),"a session event leaves the focus alone");
    await api("sessionClaim",{project:id,id:other.id,client:other.id});
    await api("sessionStop",{project:id,id:other.id,client:other.id});
    await panel.getByText("1개",{exact:true}).waitFor();
    assert(await line.evaluate(e => e.isConnected),"results are announced in one lasting place");

    install("9.0.2");
    await shows("CCC 9.0.2 설치됨");
    await shot("update");
    await panel.getByText("다시 시작해서 적용").click();
    await page.locator("dialog").getByText("실행 중인 세션 1개는 계속됩니다.").waitFor();
    await shot("confirm");
    await page.locator("dialog button",{hasText:"다시 시작"}).click();
    await shows("서버를 다시 시작했습니다.");
    assert(await line.evaluate(e => e.isConnected && e.textContent.includes("다시 시작했습니다")));
    await panel.getByText("9.0.2",{exact:true}).waitFor();
    // Every server has a new private path. Only the open page learns it, over the kept port.
    const next = page.url().split("#")[0];
    assert(next !== url && new URL(next).origin === new URL(url).origin,"the open page finds the next server");
    assert.equal(await page.evaluate(async address => (await fetch(address + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"projectList"})})).status,next),200);
    assert(alive(session.pid));
    assert.equal(await panel.locator(".sys-news:visible").count(),0);
    await shot("restarted");
    // The open page still belongs to the earlier version. The page shell offers to load the new one.
    await Promise.all([page.waitForEvent("load"),page.getByText("새 버전으로 새로고침").click()]);
    await page.locator("#settings").click();
    await section(page,"system");
    await panel.getByText("9.0.2",{exact:true}).waitFor();

    install("9.0.3",["dist/terminal/adapters/state.js",source => source.replace("export const protocol = 1;","export const protocol = 2;")],
        ["dist/system/domain/helpers.js",source => source.replace("environment: 1","environment: 2")]);
    await shows("CCC 9.0.3 설치됨");
    await panel.getByText("다시 시작해서 적용").click();
    await page.locator("dialog button",{hasText:"다시 시작"}).click();
    await shows("새 버전은 실행 중인 세션에 다시 연결할 수 없습니다.");
    await shot("held");
    assert.deepEqual(await small(panel),[]);
    await section(page,"environments");
    await page.locator(".section-panel:visible").getByText("서버를 다시 시작한 뒤 시도하세요").first().waitFor();
    await shot("environment");
    await section(page,"system");
    await page.setViewportSize({width:390,height:800});
    await delay(300);
    await shot("narrow");
    assert(await panel.evaluate(e => e.scrollWidth <= e.clientWidth),"nothing is cut off on a narrow screen");
    await page.setViewportSize({width:1200,height:860});
    await panel.locator(".sys-sessions button:visible").last().click();
    await page.locator('[data-panel="session"] .term-screen:not([hidden])').waitFor();
    assert(alive(session.pid) && alive(owner()));
    await page.locator("#settings").click();
    await section(page,"system");
    await panel.getByText("서버 끄기").click();
    const gone = once(child,"exit");
    await page.locator("dialog button",{hasText:"서버 끄기"}).click();
    await gone;
    assert(alive(session.pid),"turning the server off keeps the shell");
    await shows("서버를 껐습니다.");
    await shot("off");
    assert.deepEqual(errors,[]);
    console.log("PASS system-panel");
} catch (error) {
    const page = browser?.contexts()[0]?.pages()[0];
    if (process.env.SHOTS) await page?.screenshot({path:join(process.env.SHOTS,"system-failed.png")});
    throw error;
} finally {
    await browser?.close();
    if (child?.exitCode === null) { child.kill("SIGTERM"); await Promise.race([once(child,"exit"),delay(6000)]); }
    const pid = owner();
    if (pid && alive(pid)) { process.kill(pid,"SIGTERM"); await until(() => !alive(pid),"owner end").catch(() => undefined); }
    rmSync(root,{recursive:true,force:true,maxRetries:5});
}
