// Opens the built app on Windows in a home folder of its own, without showing a window, and uses it. Windows only.
// Run: node test/windows.mjs [screenshot folder]
// Real: CCC.exe, server, page, terminal owner, cmd.exe through ConPTY. Stand-in: the answers to dialogs.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { debug, freePort, until } from "./control.mjs";
import { trialHome } from "../../scripts/real-tests/trial-home.cjs";

const built = join(dirname(import.meta.dirname),"out/CCC-win32-" + process.arch), shots = process.argv[2];
const home = realpathSync.native(mkdtempSync(join(tmpdir(),"cccd-"))), project = join(home,"가게 shop"), roaming = join(home,"AppData","Roaming"), local = join(home,"AppData","Local");
for (const folder of [project,roaming,local,...(shots ? [shots] : [])]) mkdirSync(folder,{recursive:true});
// A copy, because this test moves the folder of the app like a user does.
let program = join(home,"Downloads","CCC","CCC.exe");
cpSync(built,dirname(program),{recursive:true});
const json = path => { try { return JSON.parse(readFileSync(path,"utf8")); } catch { return undefined; } };
const server = () => json(join(home,".ccc/server/state/server.json"));
const owner = () => json(join(home,".ccc/server/pty/owner.json"))?.identity.pid;
const alive = pid => { try { process.kill(pid,0); return true; } catch (error) { return error.code === "EPERM"; } };
const step = text => console.log(text);
const pids = new Set();
async function open(answers = []) {
    const pagePort = await freePort(), mainPort = await freePort(), from = Date.now();
    const child = spawn(program,["--remote-debugging-port=" + pagePort,"--inspect=127.0.0.1:" + mainPort],{stdio:"ignore",
        env:{...process.env,...trialHome(home),CCC_DESKTOP_UNSEEN:"1"}});
    pids.add(child.pid);
    const targets = port => fetch("http://127.0.0.1:" + port + "/json/list").then(r => r.json(),() => []);
    const main = await debug((await until("main process",async () => (await targets(mainPort))[0])).webSocketDebuggerUrl);
    // The debugger answers a moment before Electron has made its own module known.
    await until("Electron",() => main.run(`globalThis.electron = process.getBuiltinModule("module").createRequire(process.execPath)("electron"); true`).catch(() => false));
    await main.run(`globalThis.asked = []; globalThis.answers = ${JSON.stringify(answers)};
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
    await app.api("sessionInput",{...at,data:"chcp | findstr /e \"949 65001\" > nul || chcp 65001 > nul\recho 한글 입력 가나다> 결과.txt\r"});
    const file = join(project,"결과.txt");
    await until("answer of the shell",() => existsSync(file) && readFileSync(file).length > 0);
    // cmd.exe writes in the code page of the system: 949 on a Korean one, 65001 with the setting for UTF-8. Others have no Korean letters.
    const written = readFileSync(file);
    assert(["utf-8","euc-kr"].some(name => new TextDecoder(name).decode(written).trim() === "한글 입력 가나다"),written.toString("hex"));
    await pause(1000);
    await app.shot("2-shell");

    step("copy, interrupt and paste");
    // The clipboard belongs to the user of this computer, so the test only counts what would reach it.
    await app.page.run(`globalThis.seen = []; for (const type of ["copy","paste"]) addEventListener(type,e => { seen.push(type); e.stopImmediatePropagation(); if (type === "paste") e.preventDefault(); },true);
        const send = fetch; globalThis.fetch = (url,options) => { try { const {action,data} = JSON.parse(options.body); if (action === "sessionInput" && !/^\\x1b\\[[IO]$/.test(data)) seen.push(data); } catch { } return send(url,options); }; 0`);
    await app.api("sessionInput",{...at,data:"echo select-me\r"});
    // The list on the left names projects. The sessions stand on the page of theirs.
    const inTree = `document.querySelector('.tree [data-key="p:${shop}"]')`, inProject = `document.querySelector('.thread-main-button[data-thread="${session.id}"]')`;
    await until("the project in the list",() => app.page.run(inTree + " !== null"));
    await app.page.run(inTree + ".click(); 0");
    await until("the session in the project",() => app.page.run(inProject + " !== null"));
    await app.page.run(inProject + ".click(); 0");
    await until("the terminal",() => app.page.run(`document.querySelector(".xterm-screen") !== null`));
    await pause(1500);
    if (await app.page.run(`!!document.querySelector("[data-action=claim]")`)) await app.page.run(`document.querySelector("[data-action=claim]").click(); 0`);
    await until("the input right",() => app.page.run(`document.querySelector(".stage").dataset.owner === "true"`));
    const key = async (letter,shift = 0) => {
        const params = {modifiers:2 + shift,key:letter,code:"Key" + letter.toUpperCase(),windowsVirtualKeyCode:letter.toUpperCase().charCodeAt(0)};
        await app.page.send("Input.dispatchKeyEvent",{type:"rawKeyDown",...params});
        await app.page.send("Input.dispatchKeyEvent",{type:"keyUp",...params});
        await pause(500);
        return app.page.run("globalThis.seen.splice(0)");
    };
    await app.page.run(`document.querySelector(".xterm-helper-textarea").focus(); 0`);
    await pause(1000);
    await app.page.run("seen.length = 0");
    assert.deepEqual(await key("c"),["\x03"],"Ctrl+C without a selection");
    assert.deepEqual(await key("v"),["paste"],"Ctrl+V");
    const spot = await app.page.run(`(() => { const r = document.querySelector(".xterm-screen").getBoundingClientRect(); return {x:r.left + 12,y:r.top + 9}; })()`);
    for (const type of ["mousePressed","mouseReleased"]) for (const clickCount of [1]) await app.page.send("Input.dispatchMouseEvent",{type,...spot,button:"left",clickCount});
    for (const type of ["mousePressed","mouseReleased"]) await app.page.send("Input.dispatchMouseEvent",{type,...spot,button:"left",clickCount:3});
    await pause(300);
    assert.deepEqual(await key("c"),["copy"],"Ctrl+C with a selection");
    await app.shot("3-selected");
    await app.page.send("Input.dispatchKeyEvent",{type:"rawKeyDown",modifiers:10,key:"P",code:"KeyP",windowsVirtualKeyCode:80});
    await until("the list of commands from a terminal",() => app.page.run(`document.querySelector("dialog[open]") !== null`));
    await app.page.send("Input.dispatchKeyEvent",{type:"rawKeyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});

    step("quit and keep the session");
    await app.main.run("answers.push(0); 0");
    await app.quit();
    assert(alive(owner()) && alive(first.identity.pid),"the session and the server go on");
    // The user puts the folder somewhere else, as with every update from a zip.
    const moved = join(home,"Programme","CCC");
    mkdirSync(dirname(moved));
    // Windows and its virus scanner let go of the folder a moment after the last program in it has ended.
    await until("a folder that can be moved",() => { try { renameSync(dirname(program),moved); return true; } catch (error) { if (error.code !== "EPERM" && error.code !== "EBUSY") throw error; return false; } });
    program = join(moved,"CCC.exe");
    app = await open();
    assert.equal(server().id,first.id);
    // The window that typed had the input right.
    await app.api("sessionClaim",at);
    await app.api("sessionInput",{...at,data:"echo again> again.txt\r"});
    await until("the same shell",() => existsSync(join(project,"again.txt")));
    const second = await app.api("sessionStart",{project:shop,environment:"local",runtime:"shell",client,requestId:crypto.randomUUID(),cols:100,rows:30});
    assert(second.id,JSON.stringify(second));
    await app.api("sessionInput",{project:shop,id:second.id,client,data:"echo new> new.txt\r"});
    await until("a new session after the move",() => existsSync(join(project,"new.txt")));
    assert.equal(readdirSync(join(local,"CCC","runtime")).length,1);
    await app.shot("4-reopened");

    step("the size of the page");
    const size = () => app.page.run("devicePixelRatio"), usual = await size();
    // The keys go through the window, as from a keyboard.
    const press = key => app.main.run(`{ const page = electron.BrowserWindow.getAllWindows()[0].webContents; for (const type of ["keyDown","keyUp"]) page.sendInputEvent({type,keyCode:"${key}",modifiers:["control"]}); } 0`);
    await press("=");
    await until("a larger page",async () => await size() > usual);
    await app.shot("5-larger");
    await press("0");
    await until("the usual size",async () => await size() === usual);

    step("another build of the same version takes over without a question, and the session goes on");
    await app.main.run("answers.push(0); 0");
    await app.quit();
    const before = server(), mark = join(dirname(program),"resources","runtime","build");
    const build = async ({port,key}) => (await (await fetch("http://127.0.0.1:" + port + "/control",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer " + key},body:'{"action":"hello"}'})).json()).build;
    assert.equal(await build(before),readFileSync(mark,"utf8").trim());
    writeFileSync(mark,"another-build");
    app = await open();
    await until("the server of this build",() => server() && server().id !== before.id && !alive(before.identity.pid));
    assert.equal(await build(server()),"another-build");
    assert.deepEqual(await app.asked(),[]);
    pids.add(server().identity.pid);
    const same = server();
    await app.api("sessionClaim",at);

    step("a later version takes over");
    await app.main.run("answers.push(0); 0");
    await app.quit();
    const newer = join(home,"Neu","CCC"), resources = join(newer,"resources"), version = json(join(resources.replace(newer,dirname(program)),"runtime","ccc","package.json")).version;
    const next = version.replace(/\d$/,digit => String((Number(digit) + 1) % 10 || 1)).replace(/^\d+/,first => String((Number(first) + 1) % 10));
    cpSync(dirname(program),newer,{recursive:true});
    // Of the same length, so that the archive stays readable.
    const archive = readFileSync(join(resources,"app.asar"),"latin1");
    assert(archive.includes('"version": "' + version + '"') || archive.includes('"version":"' + version + '"'));
    writeFileSync(join(resources,"app.asar"),archive.replaceAll('"' + version + '"','"' + next + '"'),"latin1");
    writeFileSync(join(resources,"runtime","build"),next + "-test");
    program = join(newer,"CCC.exe");
    app = await open([2]);
    await until("another server",() => server() && server().id !== same.id && !alive(same.identity.pid));
    const last = server();
    await app.api("sessionClaim",at);
    await app.api("sessionInput",{...at,data:"echo later> later.txt\r"});
    await until("the shell of the earlier version",() => existsSync(join(project,"later.txt")));
    await app.shot("6-later");

    step("quit and end the session");
    const asked = await app.quit();
    assert.deepEqual(asked?.map(o => o.message),["실행 중인 세션이 2개 있습니다"]);
    await until("end of the server",() => !alive(last.identity.pid));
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
