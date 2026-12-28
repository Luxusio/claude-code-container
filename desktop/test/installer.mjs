// Installs, updates and removes CCC with the built installer, for this user of Windows, and shows no window. Windows only.
// Run: node test/installer.mjs, after build/build.mjs --test-installer. That installer has an ID of its own, so a CCC of the user can be installed and open.
// Real: installer, registry, CCC.exe, server, cmd.exe. Files and shortcut go to a temporary home folder, because Windows finds
// the folders of a user through USERPROFILE. Only the entry of installed programs is in the usual place.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { debug, freePort, until } from "./control.mjs";
import { trialHome } from "../../scripts/real-tests/trial-home.cjs";

const out = join(dirname(import.meta.dirname),"out"), setup = readdirSync(out).filter(name => name.startsWith("CCC-Test-Setup-") && name.endsWith("-" + process.arch + ".exe")).map(name => join(out,name));
assert.equal(setup.length,1,"one installer in " + out);
const entry = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\com.github.luxusio.ccc.test";
const registered = () => spawnSync("reg",["query",entry],{windowsHide:true}).status === 0;
assert(!registered(),"an earlier test left its entry");

const home = realpathSync.native(mkdtempSync(join(tmpdir(),"cccs-"))), project = join(home,"가게 shop"), roaming = join(home,"AppData","Roaming"), local = join(home,"AppData","Local");
// The folder of the `ccc` command. Windows does not tell it from "CCC".
const command = join(local,"Programs","ccc","ccc.cmd");
const start = join(roaming,"Microsoft","Windows","Start Menu","Programs");
for (const folder of [project,start,dirname(command)]) mkdirSync(folder,{recursive:true});
writeFileSync(command,"rem");
const root = join(local,"CCC"), app = join(root,"app"), program = join(app,"CCC.exe"), link = join(start,"CCC.lnk");
const env = {...process.env,...trialHome(home),CCC_DESKTOP_UNSEEN:"1"};
const json = path => { try { return JSON.parse(readFileSync(path,"utf8")); } catch { return undefined; } };
const server = () => json(join(home,".ccc/server/state/server.json")), owner = () => json(join(home,".ccc/server/pty/owner.json"))?.identity.pid;
const alive = pid => { try { process.kill(pid,0); return true; } catch (error) { return error.code === "EPERM"; } };
const step = text => console.log(text), pids = new Set();
const run = (file,...args) => new Promise((done,fail) => {
    const from = Date.now(), child = spawn(file,args,{env,stdio:"ignore",windowsVerbatimArguments:true});
    child.on("error",fail).on("exit",code => { step(`  ${args.join(" ") || "start"}: ${code} after ${((Date.now() - from) / 1000).toFixed(1)} s`); done(code); });
});
const uninstaller = join(app,"uninstall.exe");
/** Without `_?=` it runs from a copy, so that it can delete itself, and nobody hears its result. */
const uninstall = () => run(uninstaller,"/S","_?=" + app);
async function launch(args,answers) {
    const mainPort = await freePort(), child = spawn(program,[...args,"--inspect=127.0.0.1:" + mainPort],{stdio:"ignore",env}), ended = new Promise(done => child.on("exit",done));
    pids.add(child.pid);
    const found = await until("main process",async () => (await fetch("http://127.0.0.1:" + mainPort + "/json/list").then(r => r.json(),() => []))[0]);
    /** Closed after each use: an app with an open debugger does not end. */
    async function tell(expression) { const main = await debug(found.webSocketDebuggerUrl); try { return await main.run(expression); } finally { main.close(); } }
    await tell(`globalThis.asked = []; globalThis.answers = ${JSON.stringify(answers)}; globalThis.answer = o => { asked.push(o); return answers.length ? answers.shift() : o.cancelId ?? 0; }; 0`);
    return {ended,pid:child.pid,asked:() => tell("asked.length"),answer:which => tell("answers.push(" + which + ")")};
}
async function api(action,params = {}) {
    const {url} = server(), response = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(url).origin},body:JSON.stringify({...params,action})});
    return response.json();
}
const client = crypto.randomUUID();
async function open(answers = []) {
    const from = Date.now(), last = await launch([],answers);
    let answer;
    // Longer than the app itself waits: before that it copies its programs, and a virus scanner reads each of them.
    await until("the server",async () => server() && alive(server().identity.pid) && (answer = await api("systemState").catch(String)).sessions,240000)
        .catch(async error => { throw new Error(JSON.stringify({answer,asked:await last.asked().catch(String),runtime:existsSync(join(root,"runtime")) && readdirSync(join(root,"runtime"))}),{cause:error}); });
    step("  server after " + ((Date.now() - from) / 1000).toFixed(1) + " s");
    return last;
}
try {
    step("install");
    assert.equal(await run(setup[0],"/S"),0);
    for (const file of [program,uninstaller,join(app,"resources/runtime/node.exe"),link]) assert(existsSync(file),file);
    // The programs beside the app are in their place already, so that the first start does not wait for them.
    assert.deepEqual(readdirSync(root).sort(),["app","runtime"]);
    const values = execFileSync("reg",["query",entry],{encoding:"utf8",windowsHide:true});
    for (const name of ["DisplayName","DisplayVersion","UninstallString","EstimatedSize"]) assert(values.includes(name),name);
    const id = `(New-Object -ComObject Shell.Application).NameSpace('${dirname(link)}').ParseName('CCC.lnk')`;
    assert.equal(execFileSync("powershell",["-NoProfile","-Command",`${id}.ExtendedProperty('System.AppUserModel.ID'); ${id}.GetLink.Path`],{encoding:"utf8",windowsHide:true}).trim().replace(/\r?\n/g,"|"),"com.github.luxusio.ccc.test|" + program);

    step("a session");
    let ccc = await open();
    const {id:shop} = await api("projectOpen",{path:project}), {id:shell} = await api("sessionStart",{project:shop,environment:"local",runtime:"shell",client,requestId:crypto.randomUUID(),cols:100,rows:30});
    assert(shell);
    const first = server(), terminals = owner();
    for (const pid of [first.identity.pid,terminals]) pids.add(pid);

    step("an update that the user does not want now");
    writeFileSync(join(app,"earlier.txt"),"a file of the version before");
    await ccc.answer(1);
    assert.equal(await run(setup[0],"/S"),2);
    assert.equal(await ccc.asked(),1);
    assert(alive(ccc.pid) && existsSync(join(app,"earlier.txt")),"nothing changed");
    assert.deepEqual(readdirSync(root).sort(),["app","runtime"]);

    step("an update while CCC is open, the session goes on");
    await ccc.answer(0);
    assert.equal(await run(setup[0],"/S"),0);
    assert(!alive(ccc.pid),"the app ended");
    assert(alive(first.identity.pid) && alive(terminals),"server and session go on");
    assert(existsSync(program) && !existsSync(join(app,"earlier.txt")),"nothing of the earlier version is left");
    ccc = await open();
    assert.equal(server().id,first.id);
    await api("sessionClaim",{project:shop,id:shell,client});
    await api("sessionInput",{project:shop,id:shell,client,data:"echo again> again.txt\r"});
    await until("the same shell",() => existsSync(join(project,"again.txt")));

    step("no removal while a session runs and nobody can be asked");
    await ccc.answer(0);
    assert.equal(await uninstall(),2);
    assert(alive(terminals) && existsSync(program) && existsSync(link) && registered());

    step("the question of the removal");
    let asked = await launch(["--remove"],[1]);
    assert.equal(await asked.ended,2);
    assert(alive(terminals));
    asked = await launch(["--remove"],[0]);
    assert.equal(await asked.ended,0);
    await until("the end of server and session",() => !alive(terminals) && !alive(first.identity.pid),1000);

    step("removal while CCC is open without a session");
    ccc = await open();
    pids.add(server().identity.pid);
    // As the program for devices, which a session starts and which goes on without it.
    const copy = join(root,"runtime",readdirSync(join(root,"runtime"))[0],"node.exe"), wait = ["-e","setInterval(() => {},1000)"];
    const [left,other] = [copy,process.execPath].map(file => spawn(file,wait,{detached:true,stdio:"ignore",windowsHide:true}));
    for (const {pid} of [left,other]) pids.add(pid);
    execFileSync(uninstaller,["/S"],{env,stdio:"ignore"});
    await until("the end of all files",() => !existsSync(root) && !existsSync(link) && !registered(),60000);
    assert(!alive(ccc.pid));
    assert(!alive(left.pid),"what a session left behind has ended");
    assert(alive(other.pid),"another Node.js goes on");
    assert(existsSync(join(home,".ccc","server")),"the data of the user stays");
    assert(existsSync(command),"the ccc command stays");
    assert(!existsSync(join(roaming,"CCC")),"window position and cache are gone");
    step("done");
} catch (error) {
    console.error(error);
    const log = join(roaming,"CCC","server.log");
    if (existsSync(log)) console.error("server.log:\n" + readFileSync(log,"utf8").slice(-3000));
    process.exitCode = 1;
} finally {
    if (owner()) pids.add(owner());
    for (const pid of pids) if (pid && alive(pid)) spawnSync("taskkill",["/PID",String(pid),"/T","/F"],{stdio:"ignore",windowsHide:true});
    await pause(1000);
    spawnSync("reg",["delete",entry,"/f"],{stdio:"ignore",windowsHide:true});
    try { rmSync(home,{recursive:true,force:true,maxRetries:10,retryDelay:300}); } catch (error) { console.error("left behind: " + home + " " + error.message); }
}
