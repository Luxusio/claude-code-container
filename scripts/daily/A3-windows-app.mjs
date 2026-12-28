// A3: the app on Windows as a user meets it: the installer with its windows, the Start menu, the X of the window, an update over
// it while a session runs, the removal. Needs desktop/out/CCC-Test-Setup-*.exe (node desktop/build/build.mjs --test-installer).
import { strict as assert } from "node:assert";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join } from "node:path";
import { alive, delay, kill, task, until, windows } from "./kit.mjs";

const {chromium} = createRequire(join(process.env.DAILY_TOOLS,"package.json"))("playwright-core");
await task("A3","Windows 앱 설치",async t => {
    if (!windows) return t.skip("all","the installer is for Windows");
    const out = join(import.meta.dirname,"../../desktop/out"), setup = join(out,readdirSync(out).find(f => /^CCC-Test-Setup-.*\.exe$/.test(f)) ?? "no installer");
    const root = join(t.env.LOCALAPPDATA,"CCC"), program = join(root,"app","CCC.exe"), menu = join(t.env.APPDATA,"Microsoft/Windows/Start Menu/Programs"), link = join(menu,"CCC.lnk");
    const project = t.folder("가게 shop");
    mkdirSync(menu,{recursive:true});
    let count = 0;
    const started = [];
    const hands = (...args) => spawnSync("powershell.exe",["-NoProfile","-STA","-ExecutionPolicy","Bypass","-File",join(import.meta.dirname,"hands.ps1"),...args.map(String)],{encoding:"utf8",windowsHide:true,timeout:200000});
    const look = name => { const {stdout,stderr} = hands("look",join(process.env.DAILY_OUT,"pictures",`A3-win32-${String(++count).padStart(2,"0")}-${name}.png`)); console.log("-- " + name + "\n" + stdout.trim() + stderr.trim()); return stdout; };
    const press = (window, button, seconds = 60) => { const r = hands("press",window,button,seconds); assert.equal(r.status,0,r.stdout + r.stderr); console.log("   " + r.stdout.trim()); };
    /** The X of the window. */
    const close = () => { const r = hands("close","CCC"); assert.equal(r.status,0,r.stdout + r.stderr); };
    /** The console of the test machine lies in front of what a program opens. */
    const front = async (window = "CCC") => { const began = Date.now(); await until(() => hands("front",window).status === 0,"a window of " + window,60000).catch(error => { look("no-window"); console.log(t.running().map(p => p.pid + " " + p.command).join("\n")); throw error; }); console.log(`   ${window} in front after ${Date.now() - began} ms`); };
    /** As a double click: the program belongs to nobody and shows its window. */
    const start = (file, ...args) => { const child = spawn(file,args,{env:t.env,cwd:t.home,detached:true,stdio:"ignore"}); child.unref(); started.push(child.pid); return child; };
    const opened = () => until(() => t.server() && alive(t.server().identity.pid),"the server",60000);
    const gone = () => until(() => !t.running().some(({command}) => /app\\CCC\.exe/i.test(command)),"the app ends",30000);
    const app = async () => {
        const port = await new Promise(done => { const s = createServer().listen(0,"127.0.0.1",() => { const {port} = s.address(); s.close(() => done(port)); }); });
        start(program,"--remote-debugging-port=" + port);
        const browser = await until(() => chromium.connectOverCDP("http://127.0.0.1:" + port).catch(() => undefined),"the debugger of the app",60000);
        const page = await until(() => browser.contexts()[0].pages().find(p => p.url().startsWith("http://127")),"the page in the app",60000);
        t.pages.add(page);
        await page.locator("main>header").waitFor();
        return {page,leave:() => browser.close()};
    };
    // The buttons are Korean on a Korean Windows and English elsewhere.
    const install = () => press("CCC","설치|Install",60), finish = () => press("CCC","마침|Finish",240);

    const day = async () => {
        await t.step("the installer shows what it does and installs",async () => {
            start(setup);
            await delay(4000);
            look("setup");
            install();
            await delay(3000);
            look("installing");
            await until(() => existsSync(program) && existsSync(link),"the installed app",240000);
        });
        await t.step("its last page opens CCC",async () => {
            await delay(8000);
            look("installed");
            finish();
            await opened();
            await delay(4000);
            assert.match(look("first-start"),/\{CCC\}/);
        });
        await t.step("the X ends CCC without a question while nothing runs",async () => { close(); await gone(); await until(() => !t.server() || !alive(t.server().identity.pid),"the server ends"); });
        let shell;
        await t.step("a project and a shell with the mouse",async () => {
            const {page,leave} = await app();
            await page.getByRole("button",{name:"프로젝트 만들기"}).first().click();
            await page.locator("dialog[open] input").first().fill("새 가게");
            await page.locator("dialog[open]").getByRole("button",{name:"프로젝트 만들기"}).click();
            await page.locator("dialog[open]").waitFor({state:"detached"});
            await t.session(page,"새 가게","shell");
            await page.locator(".xterm-screen").first().click();
            await page.keyboard.type("echo $((40+2))px");
            await page.keyboard.press("Enter");
            await page.keyboard.type("set KEPT=same-shell");
            await page.keyboard.press("Enter");
            await delay(1500);
            await t.picture(page,"session");
            look("session");
            shell = t.owner().identity.pid;
            await leave();
        });
        await t.step("the X asks about the session, and it goes on",async () => {
            close();
            await delay(2000);
            look("question");
            press("실행 중인 세션이 1개","계속 실행하고 종료",20);
            await gone();
            assert(alive(shell));
        });
        const same = async word => {
            const {page,leave} = await app();
            // CCC opens where the user was, and the window takes the input because the one before is gone.
            await page.locator(".xterm-screen").first().waitFor();
            await front();
            await until(() => page.locator('[data-action="claim"]').isVisible().then(shown => !shown),"the window takes the input by itself",10000);
            await page.locator(".xterm-screen").first().click();
            await page.keyboard.type("echo %KEPT%-" + word);
            await page.keyboard.press("Enter");
            await t.sees(page,"same-shell-" + word);
            await t.picture(page,"again-" + word);
            await leave();
        };
        await t.step("the Start menu opens it with the same session",async () => {
            // The Start menu starts the shortcut.
            execFileSync("powershell.exe",["-NoProfile","-Command",`Start-Process -FilePath '${link.replaceAll("'","''")}'`],{env:t.env,windowsHide:true});
            const trace = async () => { for (let i = 0; i < 6; i++) { await delay(1500); console.log("   " + i + " " + JSON.stringify(t.running().filter(p => /CCC\.exe/i.test(p.command)).map(p => p.pid + " " + p.command.slice(-60)))); } };
            console.log("   link " + existsSync(link)); await trace();
            if (hands("front","CCC").status) { look("nothing-came"); execFileSync("powershell.exe",["-NoProfile","-Command",`Start-Process -FilePath '${link.replaceAll("'","''")}'`],{env:t.env,windowsHide:true}); await trace(); }
            await delay(4000);
            await front();
            await delay(5000);
            assert.match(look("start-menu"),/\{CCC\}/);
            close();
            press("실행 중인 세션이 1개","계속 실행하고 종료",20);
            await gone();
            await same("one");
        });
        await t.step("a new version over the open app, the session goes on",async () => {
            writeFileSync(join(root,"app","earlier.txt"),"a file of the version before");
            start(setup);
            await delay(4000);
            await front("^CCC (?:Setup|설치)");
            install();
            await delay(4000);
            look("update-question");
            press("실행 중인 세션이 1개","계속 실행하고 종료",120);
            await until(() => existsSync(program) && !existsSync(join(root,"app","earlier.txt")),"the new files",120000);
            await delay(6000);
            look("updated");
            finish();
            await opened();
            await delay(6000);
            look("after-update");
            assert(alive(shell));
            close();
            press("실행 중인 세션이 1개","계속 실행하고 종료",20);
            await gone();
            await same("two");
        });
        await t.step("the removal asks about the session, removes the app and leaves the data of the user",async () => {
            start(join(root,"app","uninstall.exe"));
            await delay(4000);
            await front("^CCC (?:Uninstall|제거)");
            look("removal");
            press("CCC","제거|Uninstall",30);
            await delay(4000);
            look("removal-question");
            // The app is open and closes first. Then the removal asks about the session itself.
            press("실행 중인 세션이 1개","계속 실행하고 종료",30);
            await delay(5000);
            look("removal-session");
            press("실행 중인 세션이 1개","세션을 끝내고 제거",60);
            await until(() => !existsSync(root) && !existsSync(link),"the app is gone",60000);
            look("removed");
            press("CCC","닫기|Close",30);
            assert(existsSync(join(t.home,".ccc/server")) && existsSync(project));
            await until(() => !t.running().length,"nothing of CCC runs");
        });
    };
    // A setup that waits for an answer keeps every later one from starting.
    try { await day(); } finally {
        for (const pid of started) if (alive(pid)) kill(pid);
        // The files go with the home folder, the entry of installed programs is in the usual place.
        spawnSync("reg",["delete","HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\com.github.luxusio.ccc.test","/f"],{stdio:"ignore",windowsHide:true});
    }
});
