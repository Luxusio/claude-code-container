// Opens the built app on Windows in a home folder of its own, without showing a window, and uses it. Windows only.
// Run: node test/windows.mjs [screenshot folder]
// Real: CCC.exe, server, page, terminal owner, cmd.exe through ConPTY. Stand-in: the answers to dialogs.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

const program = join(dirname(import.meta.dirname),"out/CCC-win32-" + process.arch,"CCC.exe"), shots = process.argv[2];
const home = realpathSync.native(mkdtempSync(join(tmpdir(),"cccd-"))), project = join(home,"가게 shop"), roaming = join(home,"AppData","Roaming"), local = join(home,"AppData","Local");
for (const folder of [project,roaming,local,...(shots ? [shots] : [])]) mkdirSync(folder,{recursive:true});
const json = path => { try { return JSON.parse(readFileSync(path,"utf8")); } catch { return undefined; } };
const server = () => json(join(home,".ccc/server/state/server.json"));
const owner = () => json(join(home,".ccc/server/pty/owner.json"))?.identity.pid;
const alive = pid => { try { process.kill(pid,0); return true; } catch (error) { return error.code === "EPERM"; } };
async function until(what, look, limit = 30000) {
    for (const end = Date.now() + limit; Date.now() < end; await pause(100)) { const found = await look(); if (found) return found; }
    throw new Error("Not within " + limit / 1000 + " s: " + what);
}
const freePort = () => new Promise(done => { const s = createServer().listen(0,"127.0.0.1",() => { const {port} = s.address(); s.close(() => done(port)); }); });
const step = text => console.log(text);
async function debug(url) {
    const socket = new WebSocket(url), waiting = new Map();
    let last = 0;
    await new Promise((done,fail) => { socket.onopen = done; socket.onerror = () => fail(new Error("no debugger")); });
    socket.onmessage = ({data}) => { const {id,result,error} = JSON.parse(data); waiting.get(id)?.(error ? {error} : {result}); };
    socket.onclose = () => { for (const done of waiting.values()) done({error:{message:"closed"}}); };
    const send = async (method,params = {}) => {
        const {result,error} = await new Promise(done => { setTimeout(done,20000,{error:{message:"no answer"}}).unref(); waiting.set(++last,done); socket.send(JSON.stringify({id:last,method,params})); });
        if (error) throw new Error(method + ": " + error.message);
        return result;
    };
    return {send,close:() => socket.close(),async run(expression) {
        const {result,exceptionDetails} = await send("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        return result.value;
    }};
}
const pids = new Set();
async function open(answers = []) {
    const pagePort = await freePort(), mainPort = await freePort(), from = Date.now();
    const child = spawn(program,["--remote-debugging-port=" + pagePort,"--inspect=127.0.0.1:" + mainPort],{stdio:"ignore",
        env:{...process.env,HOME:home,USERPROFILE:home,APPDATA:roaming,LOCALAPPDATA:local,CCC_DESKTOP_UNSEEN:"1"}});
    pids.add(child.pid);
    const targets = port => fetch("http://127.0.0.1:" + port + "/json/list").then(r => r.json(),() => []);
    const main = await debug((await until("main process",async () => (await targets(mainPort))[0])).webSocketDebuggerUrl);
    await main.run(`globalThis.electron = process.getBuiltinModule("module").createRequire(process.execPath)("electron"); globalThis.asked = []; globalThis.answers = ${JSON.stringify(answers)};
        globalThis.answer = o => { asked.push(o); return answers.length ? answers.shift() : o.cancelId ?? 0; }; 0`);
    const target = () => until("page of CCC",async () => (await targets(pagePort)).find(t => t.type === "page" && /^http:\/\/127/.test(t.url)),60000);
    const page = await debug((await target()).webSocketDebuggerUrl);
    await until("first view",() => page.run(`document.querySelector("main>header") !== null && document.body.innerText.length > 20`).catch(() => false));
    step("page after " + ((Date.now() - from) / 1000).toFixed(1) + " s");
    return {main,page,pid:child.pid,asked:() => main.run("asked"),
        api:(action,params = {}) => page.run(`fetch(location.pathname + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(${JSON.stringify({...params,action})})}).then(r => r.json())`),
        async shot(name) { if (shots) writeFileSync(join(shots,name + ".png"),Buffer.from((await page.send("Page.captureScreenshot",{format:"png"})).data,"base64")); },
        async quit() {
            await main.run("setTimeout(() => electron.app.quit(),50); 0");
            await pause(500);
            const asked = await main.run("asked").catch(() => undefined);
            page.close();
            main.close();
            await until("end of the app",() => !alive(child.pid));
            return asked;
        }};
}
/** What lies under the buttons that Windows draws at the right of the top row. */
const covered = `(() => {
    const area = navigator.windowControlsOverlay?.getTitlebarAreaRect(), from = area?.width ? area.right : innerWidth - 138;
    const hit = r => r.width > 0 && r.height > 0 && r.right > from && r.top < 44 && r.bottom > 0, found = [];
    for (const e of document.querySelectorAll("button,a,input,svg")) if (e.checkVisibility() && hit(e.getBoundingClientRect())) found.push(e.title || e.outerHTML.slice(0,80));
    return found; })()`;
try {
    step("first start, without a server");
    let app = await open();
    const first = server();
    pids.add(first.identity.pid);
    assert.deepEqual(await app.asked(),[]);
    await app.shot("1-first");
    for (const width of [1200,700]) {
        await app.main.run(`electron.BrowserWindow.getAllWindows()[0].setSize(${width},800); 0`);
        await pause(700);
        assert.deepEqual(await app.page.run(covered),[],"under the window buttons at " + width);
    }
    await app.main.run("electron.BrowserWindow.getAllWindows()[0].setSize(1200,800); 0");

    step("a shell that takes Korean");
    const {id:shop,...rest} = await app.api("projectOpen",{path:project}), client = crypto.randomUUID();
    assert(shop,JSON.stringify(rest));
    const session = await app.api("sessionStart",{project:shop,environment:"local",runtime:"shell",client,requestId:crypto.randomUUID(),cols:100,rows:30});
    assert(session.id,JSON.stringify(session));
    const at = {project:shop,id:session.id,client};
    pids.add(owner());
    await app.api("sessionInput",{...at,data:"echo 한글 입력 가나다> 결과.txt\r"});
    const file = join(project,"결과.txt");
    await until("answer of the shell",() => existsSync(file) && readFileSync(file).length > 0);
    // cmd.exe writes in the code page of the system: 949 on a Korean one, 65001 with the setting for UTF-8.
    const written = readFileSync(file);
    assert(["utf-8","euc-kr"].some(name => new TextDecoder(name).decode(written).trim() === "한글 입력 가나다"),written.toString("hex"));
    await pause(1000);
    await app.shot("2-shell");

    step("quit and keep the session");
    await app.main.run("answers.push(0); 0");
    await app.quit();
    assert(alive(owner()) && alive(first.identity.pid),"the session and the server go on");
    app = await open([2]);
    assert.equal(server().id,first.id);
    await app.api("sessionInput",{...at,data:"echo again> again.txt\r"});
    await until("the same shell",() => existsSync(join(project,"again.txt")));
    await app.shot("3-reopened");

    step("quit and end the session");
    const asked = await app.quit();
    assert.deepEqual(asked?.map(o => o.message),["실행 중인 세션이 1개 있습니다"]);
    await until("end of the server",() => !alive(first.identity.pid));
    step("done");
} catch (error) {
    console.error(error);
    const log = join(roaming,"CCC","server.log");
    if (existsSync(log)) console.error("server.log:\n" + readFileSync(log,"utf8").slice(-3000));
    process.exitCode = 1;
} finally {
    const kept = owner();
    if (kept) pids.add(kept);
    for (const pid of pids) if (pid && alive(pid)) spawnSync("taskkill",["/PID",String(pid),"/T","/F"],{stdio:"ignore",windowsHide:true});
    await pause(1000);
    try { rmSync(home,{recursive:true,force:true,maxRetries:10,retryDelay:300}); } catch (error) { console.error("left behind: " + home + " " + error.message); }
}
