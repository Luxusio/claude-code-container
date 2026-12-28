// The app on Windows with its installer, as a user has them on the desktop. For tasks that go from one version to another.
import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { basename, join } from "node:path";
import { alive, delay, kill, until } from "./kit.mjs";

export function windowsApp(t, id) {
    const {chromium} = createRequire(join(process.env.DAILY_TOOLS,"package.json"))("playwright-core");
    const root = join(t.env.LOCALAPPDATA,"CCC"), program = join(root,"app","CCC.exe"), mark = join(root,"app","earlier.txt"), started = [];
    mkdirSync(join(t.env.APPDATA,"Microsoft/Windows/Start Menu/Programs"),{recursive:true});
    let count = 0, browser;
    const hands = (...args) => spawnSync("powershell.exe",["-NoProfile","-STA","-ExecutionPolicy","Bypass","-File",join(import.meta.dirname,"hands.ps1"),...args.map(String)],{encoding:"utf8",windowsHide:true,timeout:300000});
    const look = name => { const {stdout,stderr} = hands("look",join(process.env.DAILY_OUT,"pictures",`${id}-win32-app-${String(++count).padStart(2,"0")}-${name}.png`)); console.log("-- " + name + "\n" + stdout.trim() + stderr.trim()); return stdout; };
    const pressed = (window, button, seconds) => { const r = hands("press",window,button,seconds); console.log("   " + r.stdout.trim()); return r.status === 0; };
    const press = (window, button, seconds = 60) => assert(pressed(window,button,seconds),`"${button}" in "${window}"`);
    const start = (file, ...args) => { const child = spawn(file,args,{env:t.env,cwd:t.home,detached:true,stdio:"ignore"}); child.unref(); started.push(child.pid); };
    const begin = setup => { start(setup); const from = Date.now(), r = hands("front",basename(setup,".exe"),"",180); if (r.status !== 0) { look("no-setup"); console.log(spawnSync("powershell.exe",["-NoProfile","-Command","Get-Process | Sort-Object CPU -Descending | Select-Object -First 25 Id,ProcessName,CPU,MainWindowTitle | Format-Table -AutoSize | Out-String -Width 200"],{encoding:"utf8",windowsHide:true}).stdout); } assert.equal(r.status,0,r.stdout + r.stderr); console.log(`   the setup shows after ${Math.round((Date.now() - from) / 1000)} s`); press("CCC","설치|Install",90); };
    const opened = () => until(() => t.server() && alive(t.server().identity.pid),"the server",90000);
    const gone = () => until(() => !t.running().some(({command}) => /app\\CCC\.exe/i.test(command)),"the app ends",60000);
    /** What is asked when a window with words or changes in it closes. */
    const unsaved = name => { if (/저장하지 않은 변경/.test(look(name + "-closing"))) press("저장하지 않은 변경","저장하지 않고 닫기",10); };
    async function quit(name) {
        const r = hands("close","CCC"); assert.equal(r.status,0,r.stdout + r.stderr);
        await delay(2000);
        unsaved(name);
        if (t.owner() && alive(t.owner().identity.pid)) press("실행 중인 세션이","계속 실행하고 종료",20);
        await gone();
    }
    // A setup that waits for an answer keeps every later one from starting. The entry of installed programs is not in the home folder.
    process.once("exit",() => {
        for (const pid of started) if (alive(pid)) kill(pid);
        // The real installer is tried only on machines that are thrown away.
        for (const name of ["com.github.luxusio.ccc.test",...process.env.GITHUB_ACTIONS ? ["com.github.luxusio.ccc"] : []]) spawnSync("reg",["delete","HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\" + name,"/f"],{stdio:"ignore",windowsHide:true});
    });
    return {
        /** Installs on a computer without CCC, opens CCC from the last page of the installer and closes it again. */
        async first(setup) {
            // The terminal of a machine of GitHub covers what is opened from there. A user starts the setup with a double click.
            hands("away","WindowsTerminal");
            begin(setup);
            await until(() => existsSync(program),"the installed app",240000);
            press("CCC","마침|Finish",240);
            await opened(); await delay(4000);
            look("first");
            await quit("first");
        },
        /** Opens the app so that its page can be used. `name`: after which change, for its pictures. */
        async open(name) {
            const port = await new Promise(done => { const s = createServer().listen(0,"127.0.0.1",() => { const {port} = s.address(); s.close(() => done(port)); }); });
            start(program,"--remote-debugging-port=" + port);
            browser = await until(() => chromium.connectOverCDP("http://127.0.0.1:" + port).catch(() => undefined),"the debugger of the app",90000);
            const page = await until(() => browser.contexts()[0].pages().find(p => p.url().startsWith("http://127")),"the page in the app",120000);
            t.pages.add(page);
            await page.locator("#settings").waitFor();
            await delay(3000);
            if (name) look(name + "-opened");
            pressed("으로 계속합니다","확인",3);
            return page;
        },
        /** Another version over the open app, whose sessions go on. Leaves the app closed. */
        async over(setup, name) {
            await browser.close();
            writeFileSync(mark,"a file of the version before");
            const from = Date.now(), before = t.server().identity.pid;
            begin(setup);
            await delay(5000);
            look(name + "-question");
            press("실행 중인 세션이","계속 실행하고 종료",120);
            await delay(2000);
            unsaved(name);
            await until(() => existsSync(program) && !existsSync(mark),"the new files",180000);
            press("CCC","마침|Finish",240);
            await opened();
            await until(() => t.server()?.identity.pid !== before && alive(t.server()?.identity.pid),"another server",60000).catch(() => t.note(name + ": the server stays the same"));
            await opened(); await delay(5000);
            t.note(`${name}: ${Math.round((Date.now() - from) / 1000)} s from the setup to the page`);
            look(name + "-after");
            pressed("으로 계속합니다","확인",3);
            await quit(name + "-quit");
        },
    };
}
