// Two CCC servers on this system without a browser: `ccc agent allow`, the network, the page and a terminal through the door, a page that only the
// other one reaches, and staying awake. With CCC_REAL_LOGIN=1 also what starts CCC at login, in the real home of the user: only for a computer that is thrown away.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { homedir, platform, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const {trialHome} = createRequire(import.meta.url)("./trial-home.cjs"), run = promisify(execFile);
const entry = join(process.cwd(),"dist","index.js"), system = platform(), isWindows = system === "win32";
async function until(check, what, limit = 40000) {
    for (const end = Date.now() + limit; Date.now() < end; await delay(200)) { const value = await check(); if (value) return value; }
    throw new Error("Timed out: " + what);
}
const ccc = (args, options = {}) => run(process.execPath,[entry,...args],{timeout:60000,windowsHide:true,...options});

/** Browsers know the names below `localhost` by themselves. Not every system does. */
async function visit(url, {method = "GET",headers = {},body} = {}) {
    const {host,port,pathname} = new URL(url);
    const answer = await new Promise((done,fail) => { request({host:"127.0.0.1",port,path:pathname,method,headers:{Host:host,...headers},agent:false},done).on("error",fail).end(body); });
    return {ok:answer.statusCode === 200,text:Buffer.concat(await answer.toArray()).toString()};
}
async function computer(name) {
    const home = realpathSync(mkdtempSync(join(isWindows ? tmpdir() : "/tmp","ccc-c-"))), folder = join(home,name), env = {...process.env,...trialHome(home),CCC_AUTOMATION:"0",CCC_PROFILE:"default"};
    mkdirSync(folder);
    const child = spawn(process.execPath,[entry,"agent","serve"],{cwd:folder,env,stdio:["ignore","pipe","pipe"],windowsHide:true});
    let text = "";
    for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk => { text += chunk; });
    const url = await until(() => { assert.equal(child.exitCode,null,text); return /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(text)?.[0]; },name + " starts");
    async function api(action, params = {}, at = url) {
        const answer = await visit(at + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(at).origin,Connection:"close"},body:JSON.stringify({action,...params})}), value = JSON.parse(answer.text);
        if (!answer.ok) throw Object.assign(new Error(action + " " + value.code + " " + value.message),{code:value.code});
        return value;
    }
    return {name,home,folder,env,api,async end() {
        const owner = join(home,".ccc/server/pty/owner.json"), pid = existsSync(owner) ? JSON.parse(readFileSync(owner,"utf8")).identity.pid : undefined;
        child.kill();
        for (const one of [child.pid,pid]) if (one) await until(() => { try { process.kill(one); return false; } catch { return true; } },"end").catch(() => undefined);
        try { rmSync(home,{recursive:true,force:true,maxRetries:10,retryDelay:300}); } catch (error) { console.log("left behind: " + error.code); }
    }};
}
/** Whether the system says that a program keeps it awake. Undefined: it cannot be asked here. */
function awake() {
    try {
        if (isWindows) return /powershell/i.test(execFileSync("powercfg",["/requests"],{encoding:"utf8"}));
        if (system === "darwin") return /caffeinate/.test(execFileSync("pmset",["-g","assertions"],{encoding:"utf8"}));
        return /CCC/.test(execFileSync("systemd-inhibit",["--list","--no-pager"],{encoding:"utf8",stdio:["ignore","pipe","ignore"]}));
    } catch { return undefined; }
}

async function together() {
    const strong = await computer("strong"), weak = await computer("weak");
    try {
        const {stdout} = await ccc(["agent","allow"],{cwd:strong.folder,env:strong.env}), code = /^Code\s+(\S+)/m.exec(stdout)?.[1], address = /^Address\s+(\S+)$/m.exec(stdout)?.[1];
        assert.ok(code,stdout);
        const {port} = JSON.parse(readFileSync(join(strong.home,".ccc/server/computer/computers.json"),"utf8")).content;
        console.log("found on the network: " + (await weak.api("computerSearch")).found.length + ", own address: " + (address ? "known" : "none"));
        const {id} = await weak.api("computerConnect",{address:address ?? "127.0.0.1:" + port,code});
        await until(async () => (await weak.api("computerList")).computers[0].projects.some(p => p.name === "strong"),"the project of the strong one is listed");
        const {url} = await weak.api("computerOpen",{id}), page = (await visit(url)).text;
        assert.match(page,/data-within="http:\/\/127/);
        const far = (action, params) => strong.api(action,params,url), [{id:project}] = (await far("projectList")).projects, client = crypto.randomUUID();
        await assert.rejects(far("computerState"),{code:"only-there"});
        const session = await far("sessionStart",{project,environment:"local",runtime:"shell",client,cols:80,rows:24,requestId:crypto.randomUUID()});
        const at = {project,id:session.id,client}, claim = await far("sessionClaim",at);
        await far("sessionInput",{...at,...(claim.lease === undefined ? {} : {lease:claim.lease}),data:"echo hello > typed.txt\r"});
        await until(() => existsSync(join(strong.folder,"typed.txt")) && readFileSync(join(strong.folder,"typed.txt")).includes("h"),"what was typed on the weak one arrives");
        const app = createServer((_,res) => { res.end("made there"); });
        await new Promise(done => app.listen(0,"127.0.0.1",done));
        const local = await weak.api("computerPort",{id,url:"http://localhost:" + app.address().port + "/"});
        assert.equal((await visit(local.url)).text,"made there");
        const known = await lookup(new URL(local.url).hostname).then(() => true,() => false);
        console.log("the system knows the name of the programs there: " + known);
        if (system === "darwin") assert.equal(local.unknown === true,!known);
        app.closeAllConnections();
        app.close();
        const said = await until(() => awake() ?? "unknown","stays awake",15000).catch(() => false);
        console.log("stays awake while it is used: " + said);
        const [guest] = (await strong.api("computerState")).guests;
        await strong.api("computerDismiss",{id:guest.id});
        await until(async () => (await weak.api("computerList")).computers[0].state === "removed","the weak one hears that it was removed");
        if (said === true) await until(() => awake() === false,"may sleep again",15000);
        console.log(system + ": two servers were connected, used and separated.");
        if (process.env.CCC_REAL_LOGIN === "1") assert.notEqual(said,false);
    } finally { await weak.end(); await strong.end(); }
}
/** What the system would start at the next login is started now, the way the system does it. */
async function atLogin() {
    const {loginItem} = await import("../../dist/system/adapters/login-item.js"), item = loginItem(entry), folder = join(homedir(),".ccc","server","state");
    assert.ok(item,"this system can start it");
    assert.equal(existsSync(join(folder,"server.json")),false,"only for a computer without CCC");
    assert.equal(await item.state(),"off");
    await item.set(true);
    assert.equal(await item.state(),"on");
    if (isWindows) {
        const said = execFileSync("reg.exe",["query","HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run","/v","claude-code-container.server"],{encoding:"utf8"}), command = /REG_SZ\s+(.*?)\s*$/m.exec(said)[1];
        console.log("command of " + command.length + " characters");
        // Like the Explorer: without any input or output. With closed ones conhost starts nothing.
        const [,file,args] = /^"([^"]+)" (.*)$/.exec(command);
        await run("powershell.exe",["-NoProfile","-NonInteractive","-Command","Start-Process -FilePath $env:LOGIN_FILE -ArgumentList $env:LOGIN_ARGS"],{cwd:"C:\\Windows\\System32",env:{...process.env,LOGIN_FILE:file,LOGIN_ARGS:args}});
    } else if (system === "linux") {
        // A unit that systemd understands differently would start something else.
        console.log((await run("systemd-analyze",["verify","--user",join(homedir(),".config/systemd/user/ccc-server.service")]).catch(e => e)).stderr);
        await run("systemctl",["--user","start","ccc-server.service"]);
    } else await run("launchctl",["bootstrap","gui/" + userInfo().uid,join(homedir(),"Library/LaunchAgents/claude-code-container.server.plist")]);
    await until(() => existsSync(join(folder,"server.json")),"the server of the login runs");
    const {stdout} = await ccc(["agent","allow"],{cwd:homedir()});
    assert.match(stdout,/^Code\s+[A-Z2-9]{4}-[A-Z2-9]{4}/m);
    const projects = join(homedir(),".ccc/server/projects.json");
    assert.ok(!existsSync(projects) || !JSON.parse(readFileSync(projects,"utf8")).projects?.length,"no folder became a project");
    await item.set(false);
    assert.equal(await item.state(),"off");
    process.kill(JSON.parse(readFileSync(join(folder,"server.json"),"utf8")).identity.pid);
    console.log(system + ": started at login, without a project.");
}
await together();
if (process.env.CCC_REAL_LOGIN === "1") await atLogin();
