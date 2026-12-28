// Opens the built app like a double click, in a home folder of its own, and uses it. macOS only.
// Run: node test/app.mjs [screenshot folder]   Two parts at the same time, each with its own home folder.
// Real: LaunchServices, app, server, page, terminal owner, shell. Stand-in: the user's shell files and the answers to dialogs.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { trialHome } from "../../scripts/real-tests/trial-home.cjs";

const part = process.env.PART;
if (!part) {
    const codes = await Promise.all(["sessions","server"].map(PART => new Promise(done =>
        spawn(process.execPath,process.argv.slice(1),{env:{...process.env,PART},stdio:"inherit"}).once("exit",done))));
    process.exit(codes.some(code => code !== 0) ? 1 : 0);
}
const bundle = join(dirname(import.meta.dirname),"out/CCC-darwin-" + process.arch + "/CCC.app"), shots = process.argv[2];
// The path of a local socket must stay short.
const home = realpathSync(mkdtempSync("/tmp/cccd-")), project = join(home,"shop"), tools = join(home,"my tools");
mkdirSync(project);
mkdirSync(tools);
writeFileSync(join(home,".zshrc"),`echo noise from a shell file\nexport PATH="${tools}:$PATH" FROM_SHELL="두 단어"\n`);
writeFileSync(join(home,".bash_profile"),readFileSync(join(home,".zshrc")));
const json = path => { try { return JSON.parse(readFileSync(path,"utf8")); } catch { return undefined; } };
const server = () => json(join(home,".ccc/server/state/server.json"));
const owner = () => json(join(home,".ccc/server/pty/owner.json"))?.identity.pid;
const alive = pid => { try { process.kill(pid,0); return true; } catch { return false; } };
async function until(what, look, limit = 30000) {
    for (const end = Date.now() + limit; Date.now() < end; await pause(100)) { const found = await look(); if (found) return found; }
    throw new Error("Not within " + limit / 1000 + " s: " + what);
}
const freePort = () => new Promise(done => { const s = createServer().listen(0,"127.0.0.1",() => { const {port} = s.address(); s.close(() => done(port)); }); });
const step = text => console.log(part + ": " + text);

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
/** One run of the app. `answers`: the button for each dialog that comes. */
async function open(answers = []) {
    const pagePort = await freePort(), mainPort = await freePort(), from = Date.now();
    execFileSync("open",["-n","-g",...Object.entries(trialHome(home)).flatMap(([name,value]) => ["--env",name + "=" + value]),"--env","ZDOTDIR=" + home,"--env","CCC_DESKTOP_UNSEEN=1",bundle,"--args","--user-data-dir=" + join(home,"app"),"--remote-debugging-port=" + pagePort,"--inspect=127.0.0.1:" + mainPort]);
    const targets = port => fetch("http://127.0.0.1:" + port + "/json/list").then(r => r.json(),() => []);
    const main = await debug((await until("main process",async () => (await targets(mainPort))[0])).webSocketDebuggerUrl);
    await main.run(`globalThis.electron = process.getBuiltinModule("module").createRequire("/")("electron"); globalThis.asked = []; globalThis.answers = ${JSON.stringify(answers)};
        globalThis.answer = o => { asked.push(o); return answers.length ? answers.shift() : o.cancelId ?? 0; }; 0`);
    const pid = await main.run("process.pid");
    pids.add(pid);
    const target = () => until("page of CCC",async () => (await targets(pagePort)).find(t => t.type === "page" && /^http:\/\/127/.test(t.url)),60000);
    const app = {main,pid,page:undefined,targets:() => targets(pagePort),asked:() => main.run("asked"),
        /** The page that is shown now. A new window and a loaded page need it again. */
        async attach() {
            app.page?.close();
            app.page = await debug((await target()).webSocketDebuggerUrl);
            await until("first view",() => app.page.run(`document.querySelector("main>header") !== null && document.body.innerText.length > 20`).catch(() => false));
        },
        api:(action,params = {}) => app.page.run(`fetch(location.pathname + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(${JSON.stringify({...params,action})})}).then(r => r.json())`),
        async shot(name) { if (shots) writeFileSync(join(shots,name + ".png"),Buffer.from((await app.page.send("Page.captureScreenshot",{format:"png"})).data,"base64")); },
        async quit(ends = true) {
            await main.run("setTimeout(() => electron.app.quit(),50); 0");
            // An app that is being watched waits for the end of that before it ends.
            if (ends) { await pause(300); main.close(); }
            if (ends) await until("end of the app",() => !alive(pid));
        }};
    await app.attach();
    step("page after " + ((Date.now() - from) / 1000).toFixed(1) + " s");
    return app;
}
/** What lies under the window buttons, whose room is 80 x 44 points. */
const covered = `(() => {
    const hit = r => r.width > 0 && r.height > 0 && r.left < 80 && r.top < 44 && r.right > 0 && r.bottom > 0, found = [];
    for (const e of document.querySelectorAll("button,a,input,svg")) if (e.checkVisibility() && hit(e.getBoundingClientRect())) found.push(e.dataset?.tip || e.outerHTML.slice(0,60));
    const texts = document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    for (let n; n = texts.nextNode();) if (n.data.trim() && n.parentElement.checkVisibility()) { const r = document.createRange(); r.selectNodeContents(n); if ([...r.getClientRects()].some(hit)) found.push(n.data); }
    return found; })()`;

async function sessions() {
    step("first start, without a server");
    let app = await open();
    const first = server();
    pids.add(first.identity.pid);
    await app.shot("empty");
    const command = execFileSync("ps",["-o","command=","-p",String(first.identity.pid)],{encoding:"utf8"});
    assert(command.startsWith(join(bundle,"Contents/Resources/runtime/bin/node")),"the Node.js of the app runs the server: " + command);
    assert.deepEqual(await app.asked(),[]);

    step("a shell with the PATH of the user's shell files");
    const {id:shop} = await app.api("projectOpen",{path:project}), client = crypto.randomUUID();
    const session = await app.api("sessionStart",{project:shop,environment:"local",runtime:"shell",client,requestId:crypto.randomUUID(),cols:100,rows:30});
    assert(session.id,JSON.stringify(session));
    const at = {project:shop,id:session.id,client};
    await app.api("sessionInput",{...at,data:`printf '%s|%s|%s\\n' "$PATH" "$FROM_SHELL" "$ELECTRON_RUN_AS_NODE" > seen; echo $$ > pid\r`});
    const seen = await until("answer of the shell",() => existsSync(join(project,"pid")) && readFileSync(join(project,"seen"),"utf8"));
    assert(seen.includes(tools) && seen.includes("|두 단어|\n"),seen);
    const shell = Number(readFileSync(join(project,"pid"),"utf8"));
    pids.add(owner());

    step("closing the window ends nothing, and a new one shows the same session");
    await app.main.run("electron.BrowserWindow.getAllWindows()[0].close()");
    await until("closed window",async () => await app.main.run("electron.BrowserWindow.getAllWindows().length") === 0);
    await pause(1000);
    assert(alive(app.pid) && alive(shell) && server().id === first.id);
    await app.main.run("electron.app.emit('activate'); 0");
    await app.attach();
    await until("page again",() => app.page.run(`document.body.innerText.includes("shop")`));

    step("nothing lies under the window buttons, and the top row moves the window");
    const size = width => app.main.run(`electron.BrowserWindow.getAllWindows()[0].setSize(${width},800); 0`);
    const region = selector => app.page.run(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).getPropertyValue("app-region") || getComputedStyle(document.querySelector(${JSON.stringify(selector)})).webkitAppRegion`);
    for (const [name,width,setup] of [["wide",1200,"document.body.classList.remove('compact','menu')"],["compact",1200,"document.body.classList.add('compact')"],
        ["narrow",700,"document.body.classList.remove('compact','menu')"],["drawer",700,"document.body.classList.add('menu')"]]) {
        await size(width);
        await app.page.run(setup + "; 0");
        await until("width",() => app.page.run(`innerWidth === ${width}`));
        await pause(400);
        assert.deepEqual(await app.page.run(covered),[],name);
        await app.shot(name);
    }
    await app.page.run("document.body.classList.remove('menu')");
    assert.equal(await region("main>header"),"drag");
    assert.equal(await region("main>header button"),"no-drag");
    await size(1200);

    step("only CCC loads in the window");
    await app.page.run(`location.href = "file:///etc/hosts"; window.open("file:///etc/hosts"); 0`);
    await pause(500);
    assert.equal((await app.targets()).filter(t => t.type === "page").length,1);
    assert.equal(await app.page.run("location.origin"),new URL(first.url).origin);
    assert.equal(await app.page.run("typeof require + typeof process"),"undefinedundefined");

    step("quitting with a session asks: cancel, then keep it");
    await app.main.run("answers.push(1,0); 0");
    await app.quit(false);
    await until("question",async () => (await app.asked()).length === 1);
    await pause(500);
    assert(alive(app.pid));
    const [question] = await app.asked();
    assert.match(question.message,/세션이 1개/);
    assert.match(question.detail,/shop/);
    await app.quit();
    assert(alive(shell) && alive(first.identity.pid));

    step("the next start connects to the server that still runs");
    app = await open([2]);
    assert.equal(server().id,first.id);
    const kept = await app.api("systemState");
    assert.equal(kept.sessions[0].id,session.id);

    step("quitting and ending the sessions leaves no process");
    await app.quit();
    assert(!alive(shell));
    await until("end of the server",() => !alive(first.identity.pid) && !server());

}
async function serverLife() {
    let app;
    step("a server that ended while the app is open is started again");
    app = await open([0]);
    const second = server();
    await app.api("systemStop");
    await until("other server",() => server() && server().id !== second.id);
    assert.match((await app.asked())[0].message,/꺼졌습니다/);
    await until("connected page",() => app.page.run(`fetch("/probe",{method:"POST"}).then(() => true,() => false)`));
    assert.equal(new URL(server().url).origin,new URL(second.url).origin);

    step("restarting the server from its page asks nothing");
    const third = server();
    await until("answer of the page",() => app.page.run("location.pathname").then(path => third.url.endsWith(path)));
    await app.api("systemRestart",{requestId:crypto.randomUUID()});
    await until("successor",() => server() && server().id !== third.id);
    await pause(4000);
    assert.deepEqual((await app.asked()).slice(1),[]);
    const last = server().identity.pid;
    await app.quit();
    await until("end of the server",() => !alive(last));

    step("a server that the user started in a terminal is used and left alone");
    const runtime = join(bundle,"Contents/Resources/runtime");
    const other = spawnSync("/bin/sh",["-c",`"${runtime}/bin/node" "${runtime}/ccc/dist/index.js" agent serve >/dev/null 2>&1 & echo $!`],{cwd:project,env:{...trialHome(home),PATH:"/usr/bin:/bin",SHELL:"/bin/sh"},encoding:"utf8"});
    pids.add(Number(other.stdout));
    const typed = await until("server of the terminal",server);
    app = await open();
    assert.equal(server().id,typed.id);
    await app.quit();
    await pause(500);
    assert(alive(typed.identity.pid) && server().id === typed.id);
}

try {
    await (part === "server" ? serverLife : sessions)();
    step("passed");
} catch (error) {
    console.error(error);
    process.exitCode = 1;
} finally {
    // An app that failed before it told its number is found by its folder.
    for (const pid of spawnSync("pgrep",["-f","user-data-dir=" + join(home,"app")],{encoding:"utf8"}).stdout.split("\n")) if (pid) try { process.kill(Number(pid),"SIGKILL"); } catch { /* ended */ }
    for (const pid of [...pids,owner(),server()?.identity.pid]) if (pid) try { process.kill(pid,"SIGTERM"); } catch { /* ended */ }
    await pause(1500);
    if (process.env.KEEP) console.log(home); else rmSync(home,{recursive:true,force:true,maxRetries:10,retryDelay:300});
}
process.exit();
