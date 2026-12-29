// The packed app in the place of `ccc agent serve` and a browser, for the tasks that are started with DAILY_APP=1: the app in desktop/out.
// Also the hands of a person for what is not in its page: the X of the window and the questions of the app.
import { spawn, spawnSync } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { alive, delay, until, windows } from "./kit.mjs";

const {chromium} = createRequire(join(process.env.DAILY_TOOLS,"package.json"))("playwright-core"), mac = process.platform === "darwin";
/** The app that was opened last. */
let open;
export function program() {
    const out = join(import.meta.dirname,"../../desktop/out"), folder = join(out,readdirSync(out).find(f => f.startsWith("CCC-" + process.platform) && !f.endsWith(".zip")));
    return join(folder,mac ? "CCC.app/Contents/MacOS/CCC" : windows ? "CCC.exe" : "CCC");
}
/** The programs of CCC that the app has inside. On Windows it copies them to the user first. */
export const inside = () => windows ? join("AppData","Local","CCC","runtime") : join(dirname(program()),mac ? "../Resources/runtime" : "resources/runtime");
/** As a double click. A second one gets the same folder for its data, so it meets the first. */
export function start(t, ...args) {
    // The app asks the shell of the user for the tools.
    if (!windows) for (const file of [".zshrc",".bashrc",".bash_profile"]) writeFileSync(join(t.home,file),`export PATH=${JSON.stringify(t.env.PATH)}\n`);
    const child = spawn(program(),[...args,"--user-data-dir=" + join(t.home,"app"),...process.platform === "linux" ? ["--no-sandbox","--disable-gpu"] : []],
        {env:{...t.env,...mac ? {ZDOTDIR:t.home} : !windows ? {DISPLAY:process.env.DISPLAY} : {}},cwd:t.home,detached:true,stdio:"ignore"});
    child.unref();
    return child;
}
/** Opens the app and waits for its page. `project`: is opened as its dialog for folders would. */
export async function openApp(t, project) {
    const port = await new Promise(done => { const s = createServer().listen(0,"127.0.0.1",() => { const {port} = s.address(); s.close(() => done(port)); }); });
    const from = Date.now(), {pid} = start(t,"--remote-debugging-port=" + port);
    const browser = await until(() => chromium.connectOverCDP("http://127.0.0.1:" + port).catch(() => undefined),"the debugger of the app",60000);
    const context = browser.contexts()[0], page = await until(() => context.pages().find(p => p.url().startsWith("http://127")),"the page in the app",60000);
    page.setDefaultTimeout(20000);
    t.watch(page);
    await page.locator("main>header").waitFor();
    console.log("     the app was ready after " + (Date.now() - from) / 1000 + " s");
    if (project) await page.evaluate(path => fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"projectOpen",path})}),project);
    open = pid;
    return t.app = {pid,page,context,url:page.url(),
        gone:() => until(() => !alive(pid),"the app ends",30000),
        /** The user closes the window. What works goes on without it. */
        async stop({all = false} = {}) {
            const from = Date.now();
            leave();
            // Only a window with running sessions asks something, and the app needs a moment to know of them.
            for (const end = from + 45000; alive(pid); await delay(300)) {
                if (Date.now() > end) { look("the app stays"); throw new Error("The app does not end."); }
                await answer("실행 중인 세션이",all ? "세션도 끝내고 종료" : "계속 실행하고 종료",all ? ["Tab","Tab","Return"] : ["Return"],1).then(() => console.log("     asked about running sessions"),() => undefined);
            }
            console.log("     the app ended in " + (Date.now() - from) / 1000 + " s");
        }};
}

const run = (command, ...args) => spawnSync(command,args.map(String),{encoding:"utf8",timeout:90000,windowsHide:true});
const hands = (...args) => run("powershell.exe","-NoProfile","-STA","-ExecutionPolicy","Bypass","-File",join(import.meta.dirname,"hands.ps1"),...args);
const listed = () => run("wmctrl","-l").stdout.split("\n").filter(Boolean).map(line => ({id:line.split(" ")[0],title:line.split(/\s+/).slice(3).join(" ")}));
/** A picture of the whole screen, with the questions that are not in the page. */
export function look(name) {
    const file = join(process.env.DAILY_OUT,"pictures",name + ".png");
    if (windows) console.log(hands("look",file).stdout.trim());
    else if (mac) run("screencapture","-x",file);
    else { console.log("     windows: " + listed().map(w => w.title).join(" | ")); run("import","-window","root",file); }
}
/** Runs lines of AppleScript with `p`, the open app, in front. */
const script = (...lines) => run("osascript",...["tell application \"System Events\"","set p to first process whose unix id is " + open,"set frontmost of p to true","delay 0.3",...lines,"end tell"].flatMap(line => ["-e",line]));
/** The X of the window. On a Mac it only closes the window. */
export function pressX() {
    const r = mac ? script("click (first button of window 1 of p whose subrole is \"AXCloseButton\")") : windows ? hands("close","CCC") : run("wmctrl","-i","-c",listed().at(0)?.id ?? "0");
    if (r.status !== 0) throw new Error("The window cannot be closed: " + r.stdout + r.stderr);
}
/** The user is done with the app: Cmd+Q on a Mac, elsewhere the X. */
export function leave() {
    if (!mac) return pressX();
    const r = script("keystroke \"q\" using command down"); if (r.status !== 0) throw new Error("Cmd+Q does not work: " + r.stderr);
}
/** Brings the open app back as a click in the Dock does, and waits for its new page. */
export async function fromDock(t) {
    run("open",join(dirname(program()),"../.."));
    const page = await until(() => t.app.context.pages().find(p => !p.isClosed() && p.url().startsWith("http://127")),"the page in the app",20000);
    page.setDefaultTimeout(20000); t.watch(page); await page.locator("main>header").waitFor(); t.app.page = page;
}
/** Answers a question of the app. On Linux with the keys, because its windows tell nobody what is written on them: `keys` as xdotool names them. `seconds`: how long to wait for it. */
export async function answer(said, button, keys, seconds = 15) {
    if (mac) {
        // A question belongs to its window as a sheet, or stands alone when there is no window.
        const press = box => [`if (exists button ${JSON.stringify(button)} of ${box}) and (exists (first static text of ${box} whose value contains ${JSON.stringify(said)})) then`,`click button ${JSON.stringify(button)} of ${box}`,"return \"pressed\"","end if"];
        const seen = () => script("repeat with w in windows of p","repeat with s in sheets of w",...press("s"),"end repeat",...press("w"),"end repeat","return \"no question\"");
        let last; await until(() => { last = seen(); return last.stdout.trim() === "pressed"; },"the question",seconds * 1000).catch(error => { throw new Error(error.message + ": " + last.stdout + last.stderr + script("return entire contents of p").stdout.slice(0,3000)); });
        return;
    }
    if (windows) { const r = hands("press",said,button,seconds); if (r.status !== 0) throw new Error(r.stdout + r.stderr); return; }
    await until(() => listed().length > 1,"the question",seconds * 1000);
    await delay(700);
    run("xdotool","key","--delay",150,...keys);
}
