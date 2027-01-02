// What the everyday tasks share: a new user on this computer, with CCC installed the way npm installs it, a real terminal, the real
// Claude Code and Codex, and a real Chromium. Works on Linux, macOS and Windows. Only the models behind the CLIs are stand-ins.
//   DAILY_TOOLS  folder where tools/package.json was installed: playwright-core, @anthropic-ai/claude-code, @openai/codex and what a team uses for its hooks
//   DAILY_CCC    prefix into which CCC was installed (see run.mjs)
//   DAILY_OUT    folder for results and pictures
//   DAILY_WEB    firefox or webkit (the engine of Safari) instead of Chromium. Its Playwright build has to be installed, PLAYWRIGHT_BROWSERS_PATH says where
//   DAILY_APP    1: with the packed app instead of a server in a terminal and a browser, see packed-app.mjs
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { release, tmpdir } from "node:os";
import { delimiter, dirname, join, parse } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { probeDeviceRuntimeProcessLiveness } from "@ccc/device-lab/device-lab-process-identity.js";
import { windowsSystemModulesOnly } from "@ccc/device-lab/providers/domain/process-identity.mjs";
import * as claude from "../real-tests/fixtures/claude-model.mjs";
import * as codex from "../real-tests/fixtures/codex-model.mjs";
import { trialHome } from "../real-tests/trial-home.cjs";

const require = createRequire(import.meta.url), windows = process.platform === "win32";
// npm unpacks this program of node-pty without the right to run it. CCC sees to that itself, for its own copy.
if (process.platform === "darwin") chmodSync(join(dirname(require.resolve("node-pty/package.json")),"prebuilds/darwin-" + process.arch,"spawn-helper"),0o755);
const pty = require("node-pty"), { Terminal } = require("@xterm/headless");
const tools = process.env.DAILY_TOOLS, prefix = process.env.DAILY_CCC, out = process.env.DAILY_OUT;
if (!tools || !prefix || !out) throw new Error("Start the tasks with scripts/daily/run.mjs.");
const engines = createRequire(join(tools,"package.json"))("playwright-core");

export { delay, windows };
/** The browser of this run. */
export const web = process.env.DAILY_WEB || "chromium";
/** Whether the Playwright build of this browser is on this computer. */
export const installed = name => name === "chromium" && !!process.env.DAILY_BROWSER || existsSync(engines[name].executablePath());
/** The key for copying, pasting and saving: Cmd on a Mac. */
export const mod = process.platform === "darwin" ? "Meta" : "Control";
/** 0 would ask about the own group of processes. */
export const alive = pid => !!pid && probeDeviceRuntimeProcessLiveness(pid) !== "exited";
export async function until(check, what, timeout = 30000) {
    for (const end = Date.now() + timeout; ; await delay(50)) {
        const value = await check();
        if (value) return value;
        if (Date.now() > end) throw new Error("Nothing after " + timeout / 1000 + " s: " + what);
    }
}
/** The address opens the computer to whoever has it, so it is in no log. */
const hide = text => String(text).replace(/(http:\/\/127\.0\.0\.1:\d+\/)[a-f0-9]{48}/g,"$1…");

/** Ends a program and everything that it started. */
export function kill(pid) {
    if (windows) return void spawnSync("taskkill",["/F","/T","/PID",String(pid)],{windowsHide:true});
    const rows = execFileSync("ps",["-axo","pid=,ppid="],{encoding:"utf8"}).trim().split("\n").map(l => l.trim().split(/\s+/).map(Number)), all = [pid];
    for (const id of all) all.push(...rows.filter(([,parent]) => parent === id).map(([child]) => child));
    for (const id of all) try { process.kill(id,"SIGKILL"); } catch { /* ended meanwhile */ }
}

/** Programs of this computer whose command line names one of these: a folder, or a port that only this run uses. */
export function running(...folders) {
    const lines = windows
        ? execFileSync("powershell.exe",["-NoProfile","-Command",windowsSystemModulesOnly + "; [Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }"],{encoding:"utf8",windowsHide:true,maxBuffer:32 * 1024 * 1024})
        : execFileSync("ps",["-axwwo","pid=,args="],{encoding:"utf8",maxBuffer:32 * 1024 * 1024});
    return lines.split(/\r?\n/).map(l => /^\s*(\d+) (.*)$/.exec(l)).filter(m => m && Number(m[1]) !== process.pid && folders.some(f => m[2].includes(f))).map(m => ({pid:Number(m[1]),command:m[2]}));
}

/** Nobody can write in this folder any more, or everybody again. The mark "read only" of a folder means nothing on Windows. */
function chmodAll(path, writable) {
    if (windows) return void execFileSync("icacls",[path,...(writable ? ["/remove:d",process.env.USERNAME] : ["/deny",process.env.USERNAME + ":(OI)(CI)(WD,AD,WA,WEA,DC,DE)"]),"/Q"],{stdio:"ignore",windowsHide:true});
    const isFolder = lstatSync(path).isDirectory();
    if (writable) chmodSync(path,isFolder ? 0o755 : 0o644);
    if (isFolder) for (const name of readdirSync(path)) chmodAll(join(path,name),writable);
    if (!writable) chmodSync(path,isFolder ? 0o555 : 0o444);
}

/** What a server printed that is no answer to a full disk. */
const faults = text => text.replace(/^.*Background work: Error ENOSPC\n(?: {4}.*\n)*/gm,"");
/** Programs of one user: they name the home, or have it in their environment. Several users of one computer can share an installed CCC. */
function ownedBy(home, ...folders) {
    // Windows shows no environment of others. There every run has its own prefix.
    if (windows) return running(home,...folders);
    const named = running(home), has = text => new RegExp("(^|[\\s\\0])HOME=" + RegExp.escape(home) + "($|[\\s\\0])").test(text);
    const others = process.platform === "linux"
        ? readdirSync("/proc").filter(name => /^\d+$/.test(name)).filter(pid => { try { return has(readFileSync(`/proc/${pid}/environ`,"utf8")); } catch { return false; } }).flatMap(pid => { try { return [{pid:Number(pid),command:readFileSync(`/proc/${pid}/cmdline`,"utf8").replaceAll("\0"," ").trim()}]; } catch { return []; } })
        : execFileSync("ps",["-axEwwo","pid=,command="],{encoding:"utf8",maxBuffer:32 * 1024 * 1024}).split("\n").filter(has).map(line => ({pid:parseInt(line),command:line}));
    return [...named,...others.filter(o => o.pid !== process.pid && !named.some(n => n.pid === o.pid))];
}

/**
 * Runs one task of the list. `run` gets the day `t` and does the steps with `t.step`. The first step that fails ends the task,
 * unless it is started with `t.also`. `t.skip` says what this computer cannot do.
 * @param {string} id  number in the list, for example "B2"
 * @param {{home?: string, on?: string, claude?: Function}} options  `home`: name of the home folder. `on`: folder on another disk that holds it. `claude`: what the model behind Claude Code answers, see fixtures/claude-model.mjs
 */
export async function task(id, title, run, options = {}) {
    const began = Date.now(), steps = [], notes = [], shots = join(out,"pictures");
    mkdirSync(shots,{recursive:true});
    // A Unix socket path is limited to about 100 bytes. Windows users have a Korean name and a space in it often enough.
    const base = realpathSync.native(mkdtempSync(join(options.on ?? (windows ? tmpdir() : "/tmp"),"ccc-d-"))), home = join(base,options.home ?? (windows ? "홍 길동" : "u"));
    mkdirSync(home,{recursive:true});
    const models = {claude:await claude.model(options.claude),codex:await codex.model(options.codex)};
    const env = clean(home);
    Object.assign(env,claude.environment(models.claude.port));
    mkdirSync(join(home,".codex"));
    writeFileSync(join(home,".codex/config.toml"),codex.settings(models.codex.port,"/nowhere"));
    const closing = [], terminals = new Set(), browsers = new Set(), pages = new Set();
    /** `own`: where else programs of CCC run from. */
    let count = 0, at, own = [];
    const picture = async (page, name) => { const file = join(shots,`${id}-${process.platform}-${name}.png`); await page.screenshot({path:file}).catch(() => undefined); return file; };
    const failed = async (name, error) => {
        const text = hide(error.stack ?? error);
        steps.push({name,ok:false,text});
        console.log("FAIL " + name + "\n" + text);
        for (const page of pages) if (!page.isClosed()) {
            await picture(page,"failed-" + ++count);
            console.log("page:\n" + hide(await page.evaluate(() => document.body.innerText.replace(/\n{2,}/g,"\n").slice(0,1500)).catch(String)));
        }
        for (const terminal of terminals) if (terminal.screen().trim()) console.log("terminal:\n" + hide(terminal.screen()));
        for (const name of ["server.log","pty/owner.log"]) {
            const file = join(home,".ccc/server",name);
            if (existsSync(file)) console.log(name + ":\n" + hide(readFileSync(file,"utf8").slice(-3000)));
        }
    };
    const cleaning = [];
    const attempt = async (name, body) => {
        const from = Date.now(), value = await Promise.resolve().then(body).catch(error => { at = name; throw error; }), ms = Date.now() - from;
        steps.push({name,ok:true,ms});
        console.log("ok   " + name + " (" + (ms / 1000).toFixed(1) + " s)");
        return value;
    };

    const t = {
        home, env, windows, mod, models, pages,
        said: {claude:claude.seen,codex:codex.seen},
        /** The pictures that reached each model. */
        pictures: {claude:claude.pictures,codex:codex.pictures},
        /** The same with the key of the account that it came with. */
        asked: {claude:claude.asked,codex:codex.asked},
        step: attempt,
        /** A step whose failure does not end the task. */
        async also(name, body) { try { return await attempt(name,body); } catch (error) { at = undefined; await failed(name,error); } },
        /** Something a person would stumble over although the task goes on. */
        note(text) { notes.push(text); console.log("note " + text); },
        skip(name, why) { steps.push({name,ok:null,text:why}); console.log("skip " + name + ": " + why); },
        /** Folder of the user. Without `git` an ordinary one. */
        folder(name, {git = false,files = {}} = {}) {
            const path = join(home,name);
            mkdirSync(path,{recursive:true});
            for (const [file,text] of Object.entries(files)) { mkdirSync(dirname(join(path,file)),{recursive:true}); writeFileSync(join(path,file),text); }
            if (git) { t.git(path,"init","-q","-b","main"); t.git(path,"add","-A"); t.git(path,"commit","-q","--allow-empty","-m","처음"); }
            return path;
        },
        // On Windows Git warns about the line ends of every file.
        git: (cwd, ...args) => execFileSync("git",args,{cwd,env,encoding:"utf8",windowsHide:true,maxBuffer:64 * 1024 * 1024}).trimEnd(),
        /** A computer on which these programs were never installed: nothing that starts later finds them on its PATH. */
        without(...names) {
            // Otherwise CCC finds on Windows what is installed for everybody, whatever PATH says.
            env.CCC_PROGRAM_FOLDERS = "given";
            const path = Object.keys(env).find(n => n.toUpperCase() === "PATH"), files = names.flatMap(n => windows ? [n + ".exe",n + ".cmd",n + ".ps1",n] : [n]);
            env[path] = env[path].split(delimiter).filter(Boolean).flatMap((folder, i) => {
                if (!files.some(f => existsSync(join(folder,f)))) return [folder];
                if (windows && /^[a-z]:\\windows\\system32\\?$/i.test(folder)) throw new Error("Remove " + files.filter(f => existsSync(join(folder,f))) + " from " + folder + " before this task. Nothing works without that folder.");
                // The folder has the programs of the system in it as well, so they stay. Windows gives each program a folder.
                const rest = join(base,"path-" + names.join("-") + i);
                mkdirSync(rest);
                for (const name of readdirSync(folder)) if (!files.includes(name.toLowerCase())) {
                    if (!windows) symlinkSync(join(folder,name),join(rest,name));
                    else if (folder.includes("node_modules")) writeFileSync(join(rest,name),readFileSync(join(folder,name),"utf8").replaceAll("%dp0%",folder).replaceAll("$basedir",folder));
                }
                return [rest];
            }).join(delimiter);
        },
        /** A terminal window with the shell of this system. */
        terminal(cwd = home, {cols = 160,rows = 40,shell = windows ? "powershell.exe" : process.platform === "darwin" ? "/bin/zsh" : "/bin/bash",env:more = {}} = {}) {
            const screen = new Terminal({cols,rows,allowProposedApi:true,scrollback:20000,...windows ? {windowsPty:{backend:"conpty",buildNumber:Number(release().split(".")[2])}} : {}});
            const child = pty.spawn(shell,windows ? ["-NoLogo","-NoProfile","-ExecutionPolicy","Bypass"] : shell.endsWith("zsh") ? ["-f"] : ["--norc","--noprofile"],{cwd,env:{...env,...more},cols,rows,name:"xterm-256color"});
            let ended = false, raw = "";
            child.onData(data => { raw += data; screen.write(data); });
            // Programs ask their terminal where the cursor is, and some wait for the answer.
            screen.onData(data => { if (!ended) child.write(data); });
            closing.push(new Promise(done => child.onExit(() => { ended = true; done(); })));
            const own = {
                pid:child.pid, raw:() => raw,
                /** Everything that can be scrolled to. A line that the window broke is one line. */
                screen() {
                    const buffer = screen.buffer.active, lines = [];
                    for (let y = 0; y < buffer.length; y++) { const line = buffer.getLine(y), text = line.translateToString(!buffer.getLine(y + 1)?.isWrapped); if (line.isWrapped && lines.length) lines[lines.length - 1] += text; else lines.push(text); }
                    return lines.join("\n").trimEnd();
                },
                type(text) { child.write(text); },
                enter(text = "") { child.write(text + "\r"); },
                interrupt() { child.write("\x03"); },
                /** The shell has its prompt again after Ctrl+C. Windows PowerShell throws away what was typed between Ctrl+C and its prompt, whatever program it waits for:
                 *  it does so with a server of ten lines in place of CCC. cmd.exe and bash keep it. */
                async back() {
                    if (!windows) return;
                    const end = () => own.screen().split("\n").at(-1), prompt = /^(?:PS )?[A-Z]:\\.*>$/, asks = /\(Y\/N\)\?\s*$/;
                    // Windows asks that after Ctrl+C in a command that is a .cmd file, as CCC's own installer makes one.
                    await until(() => prompt.test(end()) || asks.test(end()),"the shell is back",10000);
                    if (asks.test(end())) {
                        t.note("Ctrl+C: Windows asks whether to end the batch job"); own.enter("Y"); await until(() => prompt.test(end()),"the shell is back",10000);
                    }
                },
                /** The user closes the window: the system tells the programs in it, and nobody kills them. */
                hangUp() { terminals.delete(own); if (ended) return; if (!windows) return child.destroy();
                    // node-pty would kill every program that uses this console.
                    child._agent._getConsoleProcessList = () => Promise.resolve([]); child.kill(); },
                resize(cols, rows) { child.resize(cols,rows); screen.resize(cols,rows); },
                sees: (text, timeout) => until(() => { const s = own.screen(); return text instanceof RegExp ? text.exec(s) : s.includes(text); },"terminal shows " + text,timeout),
                /** Runs a command and gives what it printed and its exit code. */
                async run(command, timeout = 60000) {
                    const mark = "end" + Math.random().toString(36).slice(2,8);
                    // The mark is put together by the shell, so the typed line itself does not hold it.
                    own.enter(windows ? `$LASTEXITCODE = 0; ${command}; "${mark.slice(0,4)}" + "${mark.slice(4)} $LASTEXITCODE $?"` : `${command}; echo "${mark.slice(0,4)}""${mark.slice(4)} $?"`);
                    const [,code,fine] = await own.sees(new RegExp(mark + " (\\d+)" + (windows ? " (True|False)" : "")),timeout), text = own.screen();
                    // The typed line is there twice if the shell was still starting: what the command printed comes after the last one.
                    const from = text.lastIndexOf(mark.slice(4) + (windows ? " $LASTEXITCODE" : " $?")), at = text.indexOf("\n",from);
                    return {text:text.slice(at + 1,text.lastIndexOf(mark)).trim(),code:Number(code) || (fine === "False" ? 1 : 0)}; // PowerShell has no exit code for a command that it does not know.
                },
                close() { terminals.delete(own); if (ended) return;
                    kill(child.pid);
                    // Windows closes the window when its shell has ended. Closing it once more can hold this program for ever.
                    if (!windows) try { child.kill(); } catch { /* ended */ }
                },
            };
            terminals.add(own);
            return own;
        },
        /** `ccc agent serve` in a terminal, as the guide says. Gives the terminal and the printed address. */
        async serve(cwd = home, more) {
            if (process.env.DAILY_APP === "1") {
                const app = await import("./packed-app.mjs");
                own = [app.inside()];
                return app.openApp(t,cwd);
            }
            const terminal = t.terminal(cwd,{cols:220,...more});
            terminal.enter("ccc agent serve");
            const [url] = await terminal.sees(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/,60000);
            return {terminal,url,async stop() {
                // The file is gone before the program is, and what still belongs to it would end with its window.
                const {identity,pid:known} = json(join(more?.env?.HOME ?? home,".ccc/server/state/server.json")) ?? {}, pid = identity?.pid ?? known, from = Date.now(); terminal.interrupt(); await until(() => !alive(pid),"the server ends");
                // The program around the server ends a moment later. Until the shell is back, closing the window would end the sessions with it.
                await terminal.back(); await terminal.run("echo back",10000);
                console.log("     the server ended in " + (Date.now() - from) / 1000 + " s");
                if (/^\s+(?:at )?\S+ \S+\.js:\d+|Background work/m.test(faults(terminal.screen()))) t.problems.push("The end of the server prints faults:\n" + hide(terminal.screen())); terminal.close(); }};
        },
        server: () => json(join(home,".ccc/server/state/server.json")),
        owner: () => json(join(home,".ccc/server/pty/owner.json")),
        /** A browser of the user, with a new profile. What goes wrong inside the page fails the task at its end. */
        /** `visible`: a real window, which has the clipboard of this computer. On Linux it needs a display (xvfb-run). */
        /** `args`: more words for its command line, which the packed app does not take. */
        /** `engine`: chromium, firefox or webkit. `proxy`: what stands between it and every address, as Playwright takes it. */
        async browser({width = 1360,height = 900,phone = false,visible = false,other = false,args = [],engine = web,proxy = undefined} = {}) {
            // The first one is the window of the app. `other`: a browser beside it.
            if (t.app && !other) return {context:t.app.context,open:async () => {
                // The screen of a computer on GitHub is so small that the list of threads closes.
                await t.app.page.setViewportSize({width,height});
                return t.app.page;
            }};
            const its = engine === "chromium", browser = await engines[engine].launch({headless:!visible,args,proxy,...its && process.env.DAILY_BROWSER ? {executablePath:process.env.DAILY_BROWSER} : {}});
            browsers.add(browser);
            const context = await browser.newContext({viewport:{width,height},locale:"ko-KR",timezoneId:"Asia/Seoul",...phone ? {...engine === "firefox" ? {} : {isMobile:true},hasTouch:true,deviceScaleFactor:2} : {},
                // Only Chromium asks for the right to write, and Firefox knows neither.
                permissions:its ? ["clipboard-read","clipboard-write"] : engine === "webkit" ? ["clipboard-read"] : []});
            context.setDefaultTimeout(20000);
            return {browser,context,async open(url) {
                const page = await context.newPage();
                t.watch(page);
                await page.goto(url);
                return page;
            }};
        },
        problems: [],
        /** What goes wrong inside this page fails the task at its end. */
        watch(page) {
            pages.add(page);
            page.on("pageerror",error => t.problems.push(hide(error.stack)));
            // Firefox asks for an icon by itself, which no page can see, and writes down that the rules of the page refuse it. Each browser has its own words
            // for a server that went away, and Safari has some for a file that is gone before it was read.
            page.on("console",m => { if (m.type() === "error" && !/ERR_CONNECTION|ERR_INTERNET|ERR_EMPTY|ERR_SOCKET|ERR_INCOMPLETE|Failed to fetch|status of (?:400|409|502|504)|img-src.*\/favicon\.ico|^Failed to load resource: (?:The network connection was lost|Could not connect to|Connection terminated unexpectedly|WebKit encountered an internal error|The Internet connection appears to be offline|.*WebKitBlobResource error 1)|Cross-Origin Request Blocked.*\(null\)|NetworkError when attempting/.test(m.text())) t.problems.push(hide(m.text())); });
        },
        /** How the checks of the page get around in it. */
        moves:require("../real-tests/page-moves.cjs"),
        picture: (page, name) => picture(page,name),
        /** A new-session dialog, filled in with the mouse. `tool`: claude, codex, agy or shell. Runs on this computer. `folder`: another work copy than the first. */
        async session(page, project, tool, environment = "local", folder = undefined) {
            const {newSession} = require("../real-tests/page-moves.cjs"), {choose} = supportOf();
            await newSession(page,project);
            await choose(page,{runtime:tool,environment,...(folder ? {checkout:{label:folder}} : {})});
            await page.locator("dialog[open] button[type=submit]").click();
            await page.locator("dialog[open]").waitFor({state:"detached"});
        },
        /** Opens a section of 계정 및 설정. The rare ones are folded away. */
        async settings(page, id) {
            if (!await page.locator(".sections").isVisible()) await page.locator("#settings").click();
            const entry = page.locator(`.sections [data-section="${id}"]`);
            await entry.waitFor({state:"attached"});
            if (await entry.evaluate(e => !!e.closest("details:not([open])"))) await page.locator(".sections summary").click();
            await entry.click();
            await page.locator(".section-panel:visible h2").waitFor();
        },
        /** What the shown terminal of the page has on its screen. */
        screen: (page, where = '[data-panel="session"]') => page.evaluate(selector => [...document.querySelectorAll(selector + " .term-screen:not([hidden]) .xterm-rows > div")].map(r => r.textContent.replaceAll("\u00a0"," ").trimEnd()).join("\n"),where),
        sees: (page, text, where, timeout) => until(async () => { const s = await t.screen(page,where); return text instanceof RegExp ? text.test(s) : s.includes(text); },"page shows " + text,timeout),
        /** The Claude of this home has been used before: it asks for no theme, login or trust, but for commands. */
        settleClaude(...folders) { writeFileSync(join(home,".claude.json"),JSON.stringify({...claude.settled(folders[0]),projects:Object.assign({},...folders.map(f => claude.settled(f).projects))}));
            // Newer versions of Claude Code start in a mode that allows most commands by itself.
            mkdirSync(join(home,".claude"),{recursive:true});
            writeFileSync(join(home,".claude/settings.json"),JSON.stringify({permissions:{defaultMode:"default"}})); },
        /** On Windows the first start asked which sandbox Codex should use. Without one it asks before every change of a file. */
        settleCodex(...folders) {
            const text = codex.settings(models.codex.port,"/nowhere").split("\n[projects.")[0] + "\n" + (windows && folders.length ? '[windows]\nsandbox = "unelevated"\n' : "");
            writeFileSync(join(home,".codex/config.toml"),text + folders.map(f => `[projects.${JSON.stringify(f)}]\ntrust_level = "trusted"\n`).join(""));
        },
        /** Nobody can write in this folder until `unlock`. */
        lock: path => chmodAll(path,false), unlock: path => chmodAll(path,true),
        /** The power goes off: everything of CCC ends at once, in no order. */
        async crash() {
            const all = ownedBy(home,prefix,...own);
            // None of them may see the end of another one and write it down.
            if (!windows) for (const {pid} of all) try { process.kill(pid,"SIGSTOP"); } catch { /* ended */ }
            for (const {pid} of all) kill(pid);
            for (const terminal of [...terminals]) terminal.close(); await until(() => !ownedBy(home,prefix,...own).length,"everything ended");
        },
        /** What runs of CCC and of its sessions. The terminals of the task itself are the user's. */
        running() { const mine = new Set([...terminals].map(terminal => terminal.pid)); return ownedBy(home,prefix,...own).filter(({pid}) => !mine.has(pid)); },
        /** Those of the AI tools too, which are not named after this home. Other tasks on this computer use the same tools, and theirs are not among them. */
        programs:() => ownedBy(home,tools),
        /** Removes what the task made outside its home, once the terminals and pages of a failure were shown. */
        after(work) { cleaning.push(work); },
    };
    try {
        await run(t);
        if (t.problems.length) await failed("no errors inside the page",new Error([...new Set(t.problems)].join("\n")));
    } catch (error) { await failed(at ?? (steps.length ? "after: " + steps.at(-1).name : "start"),error); }
    for (const work of cleaning) await work();
    for (const browser of browsers) await browser.close().catch(() => undefined);
    for (const terminal of [...terminals]) terminal.close();
    for (const pid of [t.server()?.identity?.pid ?? t.server()?.pid,t.owner()?.identity?.pid]) if (pid && alive(pid)) kill(pid);
    // The device broker names no home, but has it in its environment. One that stays keeps a port from every later run.
    for (const {pid} of ownedBy(home,...own)) kill(pid);
    for (const model of Object.values(models)) model.close();
    // node-pty reads the last output of a window for a second.
    if (windows) await Promise.race([Promise.all(closing).then(() => delay(1500)),delay(10000)]);
    for (let i = 0; i < 20; i++) try { rmSync(base,{recursive:true,force:true}); break; } catch { await delay(250); }
    const bad = steps.some(s => s.ok === false), done = steps.some(s => s.ok);
    const result = {id,title,system:process.platform,arch:process.arch,result:bad ? "failed" : done ? "passed" : "not tried",seconds:Math.round((Date.now() - began) / 1000),steps,notes};
    writeFileSync(join(out,`${id}-${process.platform}.json`),JSON.stringify(result,null,1));
    console.log(result.result.toUpperCase() + " " + id + " " + title);
    // Windows can wait for ever for the end of a terminal that was closed. The result is written.
    if (windows) { await delay(500); process.kill(process.pid,"SIGKILL"); }
    process.exit(bad ? 1 : 0);
}

const json = path => { try { return JSON.parse(readFileSync(path,"utf8")); } catch { return undefined; } };
/** web-support loads its browser when it is read. */
function supportOf() { process.env.PW ||= join(tools,"node_modules/playwright-core"); return require("../real-tests/web-support.cjs"); }
/** Programs of this computer, but nothing of the account that runs the tasks. */
function clean(home) {
    const env = {};
    for (const [name,value] of Object.entries(process.env)) if (!/^(ANTHROPIC|AWS|AZURE|CLAUDE|CCR|CODEX|OPENAI|GEMINI|GOOGLE|GITHUB|GH|ACTIONS|RUNNER|CCC|DAILY|AI_AGENT|npm|NODE_OPTIONS|INIT_CWD|XDG|CI$|TERM$|SUDO|SSH|HTTPS?_PROXY|NO_PROXY|NODE_EXTRA|SSL_CERT)/i.test(name)) env[name] = value;
    const path = Object.keys(env).find(n => n.toUpperCase() === "PATH") ?? "PATH";
    // Git for Windows gives users its `cmd` folder only. The Unix programs beside it are there on machines of GitHub and in Git Bash.
    const others = env[path].split(delimiter).filter(f => !windows || !/\\Git\\(?:usr|mingw64)\\/i.test(f + "\\"));
    env[path] = [windows ? prefix : join(prefix,"bin"),join(tools,"node_modules/.bin"),dirname(process.execPath),...others].join(delimiter);
    Object.assign(env,trialHome(home),{GIT_CONFIG_GLOBAL:join(home,".gitconfig"),LANG:"ko_KR.UTF-8",TZ:"Asia/Seoul",USER:process.env.USER ?? process.env.USERNAME ?? "day"});
    if (windows) {
        // Windows has no HOME and no SHELL, only Git Bash has. The many modules of GitHub's machines would make every first PowerShell slow.
        for (const name of Object.keys(env)) if (/^(?:HOME|SHELL|MSYS.*|MINGW.*|EXEPATH|PSModulePath)$/i.test(name)) delete env[name];
        const drive = parse(home).root.slice(0,2);
        // Codex asks Windows itself for the folder of the user, which is still that of this account.
        env.CODEX_HOME = join(home,".codex");
        Object.assign(env,{HOMEDRIVE:drive,HOMEPATH:home.slice(2)});
        // Codex asks Windows itself for the folder of the user, whatever USERPROFILE says.
        env.CODEX_HOME = join(home,".codex");
    }
    if (process.platform === "darwin") env.SHELL = "/bin/zsh"; // The machines of GitHub have an older one.
    writeFileSync(join(home,".gitconfig"),"[user]\n\tname = 김하루\n\temail = day@example.com\n");
    return env;
}
