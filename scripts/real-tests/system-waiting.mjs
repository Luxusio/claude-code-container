// What cannot be done while an update waits for the restart, and happens after it: issues of a watch and a return to an earlier plugin.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/system-waiting.mjs
// Runs a copy of the built dist in a temporary HOME. Server, owner, page and plugin are real. Jira and claude are stand-ins.
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { jira } from "./integration-standins.mjs";
import { turnOn, writeKit } from "./plugin-kit.cjs";
import { trialHome } from "./trial-home.cjs";

const {section} = createRequire(import.meta.url)("./web-support.cjs");

const root = realpathSync(mkdtempSync("/tmp/ccc-v-")), at = name => join(root,name);
const home = at("h"), app = at("app"), project = at("project"), bin = at("bin"), plugin = at("plugin"), temporary = at("t");
for (const folder of [home,app,project,bin,plugin,temporary]) mkdirSync(folder);
symlinkSync(process.execPath,join(bin,"node"));
writeFileSync(join(bin,"claude"),"#!/bin/sh\nexec /bin/cat\n",{mode:0o755});
cpSync("dist",join(app,"dist"),{recursive:true});
for (const link of ["agent-hooks","claude-link","codex-link","opencode-link"]) cpSync("scripts/" + link,join(app,"scripts",link),{recursive:true});
cpSync("package.json",join(app,"package.json"));
symlinkSync(join(process.cwd(),"node_modules"),join(app,"node_modules"));
// CCC_PROFILE keeps the usage display away from the login of this Mac.
const env = {...trialHome(home),CCC_PROGRAM_FOLDERS:"given",CCC_AUTOMATION:"1",TMPDIR:temporary,PATH:bin + ":/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",CCC_DEVICE_BROKER_AUTO_START:"0",CCC_PROFILE:"default",DOCKER_HOST:"unix:///nonexistent",
    GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1",GIT_AUTHOR_NAME:"T",GIT_AUTHOR_EMAIL:"t@example.invalid",GIT_COMMITTER_NAME:"T",GIT_COMMITTER_EMAIL:"t@example.invalid"};
execFileSync("git",["init","-q","-b","main"],{cwd:project,env});
execFileSync("git",["commit","-q","--allow-empty","-m","main"],{cwd:project,env});

const json = path => { try { return JSON.parse(readFileSync(path,"utf8")); } catch { return undefined; } };
const server = () => json(join(home,".ccc/server/state/server.json")), owner = () => json(join(home,".ccc/server/pty/owner.json"))?.identity.pid;
const alive = pid => { try { process.kill(pid,0); return true; } catch { return false; } };
const step = text => console.log("ok  " + text);
async function until(check, what, timeout = 20000) {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(100)) { const value = await check(); if (value) return value; }
    throw new Error("Timed out: " + what);
}
async function ask(action, params = {}) {
    const {url} = server();
    const r = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(url).origin},body:JSON.stringify({action,...params})});
    return {status:r.status,value:await r.json()};
}
async function need(action, params) { const {status,value} = await ask(action,params); assert.equal(status,200,action + ": " + JSON.stringify(value)); return value; }
async function restart() {
    const before = server().id;
    await need("systemRestart",{requestId:randomUUID()});
    await until(() => server() && server().id !== before,"next server");
}

const token = "t-" + randomUUID(), tracker = await jira(token,[]);
let child, browser;
try {
    child = spawn(process.execPath,[join(app,"dist/index.js"),"agent","serve"],{cwd:project,env,detached:true,stdio:["ignore","ignore","inherit"]});
    await until(server,"server");
    browser = await createRequire(import.meta.url)(process.env.PW).chromium.launch({executablePath:process.env.BIN,headless:true});
    const page = await browser.newPage({viewport:{width:1200,height:860}}), errors = [];
    page.setDefaultTimeout(30000);
    page.on("pageerror",error => errors.push(error.message));
    const shot = async name => { if (process.env.SHOTS) await page.screenshot({path:join(process.env.SHOTS,"system-waiting-" + name + ".png")}); };
    const settings = async name => {
        await page.goto(server().url);
        await page.locator("#settings").click();
        await section(page,name);
    };

    // Two versions of a plugin in a folder that CCC follows.
    const write = version => {
        // CCC follows the folder and must never see half of a version, so all that differs is in one file, exchanged in one step.
        const next = at("next");
        writeKit(next,{name:"test.one",title:"One",version,main:`import { readFileSync, writeFileSync } from "node:fs";
export function activate() { writeFileSync("version",JSON.parse(readFileSync(new URL("plugin.json",import.meta.url),"utf8")).version); }`});
        copyFileSync(join(next,"main.mjs"),join(plugin,"main.mjs"));
        renameSync(join(next,"plugin.json"),join(plugin,"plugin.json"));
    };
    const answer = () => readFileSync(join(home,".ccc/server/plugins/main/test.one/version"),"utf8");
    write("1.0.0");
    await turnOn(need,plugin);
    write("2.0.0");
    await until(() => answer() === "2.0.0","second version");
    const helpers = join(app,"dist/system/domain/helpers.js"), text = readFileSync(helpers,"utf8");
    assert(text.includes("plugin: 1"));
    writeFileSync(helpers + ".new",text.replace("plugin: 1","plugin: 2"));
    renameSync(helpers + ".new",helpers);
    await settings("plugins");
    const card = page.locator(".plugin-card").filter({hasText:"One"});
    await card.locator("summary").filter({hasText:"버전"}).click();
    await card.getByRole("button",{name:"되돌리기"}).click();
    await card.getByText("고른 버전을 불러오지 못해 지금 버전을 계속 사용합니다").waitFor();
    assert.equal(await card.getByText("되돌린 버전을 사용 중입니다").count(),0);
    assert.equal(answer(),"2.0.0");
    await shot("return-refused");

    // The server and new shells do not need the temporary folder that the server was started with. Neither does the restart.
    rmSync(temporary,{recursive:true});
    await restart();
    const second = at("second");
    mkdirSync(second);
    execFileSync("git",["init","-q","-b","main"],{cwd:second,env});
    execFileSync("git",["commit","-q","--allow-empty","-m","main"],{cwd:second,env});
    const {id:other} = await need("projectOpen",{path:second}), {repositories:[{id:copied}]} = await need("integrationRepositories",{project:other});
    await need("repositoryFork",{project:other,repository:copied,branch:"job",requestId:randomUUID()});
    await need("projectArchive",{project:other,archived:true});
    mkdirSync(temporary,{recursive:true});
    step("a restart works although the temporary folder of the server is gone, and the next server can make working copies");
    await until(() => answer() === "1.0.0","return to the first version");
    await delay(5000);
    assert.equal(answer(),"1.0.0");
    await settings("plugins");
    await card.getByText("되돌린 버전을 사용 중입니다").waitFor();
    assert.equal(await card.locator(".plugin-problem").count(),0);
    step("a return that waited for the restart is carried out after it and stays");
    renameSync(plugin,at("moved"));
    await card.getByRole("button",{name:"다시 불러오기"}).click();
    await card.getByText("문제가 있었습니다").waitFor();
    await card.getByText("되돌린 버전을 사용 중입니다").waitFor();
    renameSync(at("moved"),plugin);
    step("a source that cannot be read says nothing about the chosen version");

    const {id:connection} = await need("integrationConnectionSave",{kind:"jira-server",name:"Jira",baseUrl:tracker.url});
    await need("integrationTokenSet",{id:connection,token,baseUrl:tracker.url});
    const [{id}] = (await need("projectList")).projects, {repositories:[{id:repository}]} = await need("integrationRepositories",{project:id});
    // Work starts by itself only in a project that the user trusts.
    await need("projectTrust",{project:id,trusted:true});
    await need("integrationMappingSave",{revision:0,mapping:{solutionField:"fixVersions",cycleField:"Release Cycle",runtime:"claude",profile:"default",environment:"local",prompt:"{{issue.key}}",
        solutions:[{id:randomUUID(),name:"P",match:["P"],project:id,repositories:[{repository,mode:"shared",bases:[{branch:"main"}]}]}]}});
    const records = async () => (await need("integrationState")).records.map(r => [r.key,r.state,r.reason]).sort();
    if (owner()) process.kill(owner(),"SIGTERM");
    await until(() => !owner(),"no terminal owner");
    tracker.issues = ["AB-1","AB-2"].map(key => ({key,title:key,versions:["P"]}));
    renameSync(join(app,"dist"),at("aside"));
    await need("integrationWatchSave",{connection,query:"assignee = currentUser()",everySeconds:30,enabled:true,autoStart:true});
    const seen = await until(async () => { const r = await records(); return r.length === 2 && r.every(([,state]) => state !== "starting") && r; },"first round",40000);
    assert.deepEqual(seen,[["AB-1","waiting","environment"],["AB-2","waiting","environment"]]);
    await settings("integrations");
    await page.getByText("설정의 서버에서 서버를 다시 시작하세요").filter({visible:true}).first().waitFor();
    await shot("issues");
    renameSync(at("aside"),join(app,"dist"));
    await restart();
    await until(async () => (await records()).every(([,state]) => state === "started"),"start after the restart",100000);
    assert.equal((await need("sessionList",{project:id})).sessions.length,2,"the refused starts left no session");
    step("issues of a watch wait while the installed files are missing and start after the restart");
    assert.deepEqual(errors,[]);
    console.log("PASS system-waiting");
} finally {
    await browser?.close();
    tracker.close();
    const {pid} = server()?.identity ?? {};
    for (const process_ of [pid,child?.pid,owner()]) if (process_ && alive(process_)) process.kill(process_,"SIGTERM");
    await until(() => !owner() || !alive(owner()),"owner end",8000).catch(() => process.kill(owner(),"SIGKILL"));
    rmSync(root,{recursive:true,force:true,maxRetries:5});
}
