// What the everyday tasks share: a new user on this computer, with CCC installed the way npm installs it, a real terminal, the real
// Claude Code and Codex, and a real Chromium. Works on Linux, macOS and Windows. Only the models behind the CLIs are stand-ins.
//   DAILY_TOOLS  folder whose node_modules holds playwright-core, @anthropic-ai/claude-code and @openai/codex
//   DAILY_CCC    prefix into which CCC was installed (see run.mjs)
//   DAILY_OUT    folder for results and pictures
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as claude from "../real-tests/fixtures/claude-model.mjs";
import * as codex from "../real-tests/fixtures/codex-model.mjs";

const require = createRequire(import.meta.url), windows = process.platform === "win32";
const pty = require("node-pty"), { Terminal } = require("@xterm/headless");
const tools = process.env.DAILY_TOOLS, prefix = process.env.DAILY_CCC, out = process.env.DAILY_OUT;
if (!tools || !prefix || !out) throw new Error("Start the tasks with scripts/daily/run.mjs.");
const { chromium } = createRequire(join(tools,"package.json"))("playwright-core");

export { delay, windows };
export const alive = pid => { try { process.kill(pid,0); return true; } catch (error) { return error.code === "EPERM"; } };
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

function chmodAll(path, writable) {
    // The mark "read only" of a folder means nothing on Windows.
    if (windows) return void execFileSync("icacls",[path,...(writable ? ["/remove:d",process.env.USERNAME] : ["/deny",process.env.USERNAME + ":(OI)(CI)(WD,AD,WA,WEA,DC,DE)"]),"/Q"],{stdio:"ignore",windowsHide:true});
    const isFolder = lstatSync(path).isDirectory();
    if (writable) chmodSync(path,isFolder ? 0o755 : 0o644);
    if (isFolder) for (const name of readdirSync(path)) chmodAll(join(path,name),writable);
    if (!writable) chmodSync(path,isFolder ? 0o555 : 0o444);
}

/** Command lines of this computer that name one of the folders. */
function running(...folders) {
    const lines = windows
        ? execFileSync("powershell.exe",["-NoProfile","-Command","[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }"],{encoding:"utf8",windowsHide:true,maxBuffer:32 * 1024 * 1024})
        : execFileSync("ps",["-axwwo","pid=,args="],{encoding:"utf8",maxBuffer:32 * 1024 * 1024});
    return lines.split(/\r?\n/).map(l => /^\s*(\d+) (.*)$/.exec(l)).filter(m => m && Number(m[1]) !== process.pid && folders.some(f => m[2].includes(f))).map(m => ({pid:Number(m[1]),command:m[2]}));
}

/**
 * Runs one task of the list. `run` gets the day `t` and does the steps with `t.step`. The first step that fails ends the task,
 * unless it is started with `t.also`. `t.skip` says what this computer cannot do.
 * @param {string} id  number in the list, for example "B2"
 * @param {{home?: string, on?: string}} options  `home`: name of the home folder, `on`: folder on another disk that holds it
 */
export async function task(id, title, run, options = {}) {
    const began = Date.now(), steps = [], notes = [], shots = join(out,"pictures");
    mkdirSync(shots,{recursive:true});
    // A Unix socket path is limited to about 100 bytes. Windows users have a Korean name and a space in it often enough.
    const base = realpathSync.native(mkdtempSync(join(options.on ?? (windows ? tmpdir() : "/tmp"),"ccc-d-"))), home = join(base,options.home ?? (windows ? "홍 길동" : "u"));
    mkdirSync(home,{recursive:true});
    const models = {claude:await claude.model(),codex:await codex.model()};
    const env = clean(home);
    Object.assign(env,claude.environment(models.claude.port));
    mkdirSync(join(home,".codex"));
    writeFileSync(join(home,".codex/config.toml"),codex.settings(models.codex.port,"/nowhere"));
    const terminals = new Set(), browsers = new Set(), pages = new Set();
    let count = 0;
    const picture = async (page, name) => { const file = join(shots,`${id}-${process.platform}-${name}.png`); await page.screenshot({path:file}).catch(() => undefined); return file; };
    const failed = async (name, error) => {
        const text = hide(error.stack ?? error);
        steps.push({name,ok:false,text});
        console.log("FAIL " + name + "\n" + text);
        for (const page of pages) if (!page.isClosed()) await picture(page,"failed-" + ++count);
        for (const terminal of terminals) if (terminal.screen().trim()) console.log("terminal:\n" + hide(terminal.screen()));
        const log = join(home,".ccc/server/server.log");
        if (existsSync(log)) console.log("server log:\n" + hide(readFileSync(log,"utf8").slice(-3000)));
    };
    const attempt = async (name, body) => {
        const from = Date.now(), value = await body(), ms = Date.now() - from;
        steps.push({name,ok:true,ms});
        console.log("ok   " + name + " (" + (ms / 1000).toFixed(1) + " s)");
        return value;
    };

    const t = {
        home, env, windows, models, pages,
        said: {claude:claude.seen,codex:codex.seen},
        step: attempt,
        /** A step whose failure does not end the task. */
        async also(name, body) { try { return await attempt(name,body); } catch (error) { await failed(name,error); } },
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
        /** Nobody can write in this folder until `unlock`. */
        lock: path => chmodAll(path,false), unlock: path => chmodAll(path,true),
        git: (cwd, ...args) => execFileSync("git",args,{cwd,env,encoding:"utf8",windowsHide:true}).trimEnd(),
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
            const screen = new Terminal({cols,rows,allowProposedApi:true,scrollback:20000});
            const child = pty.spawn(shell,windows ? ["-NoLogo","-NoProfile","-ExecutionPolicy","Bypass"] : shell.endsWith("zsh") ? ["-f"] : ["--norc","--noprofile"],{cwd,env:{...env,...more},cols,rows,name:"xterm-256color"});
            let ended = false, raw = "";
            child.onData(data => { raw += data; screen.write(data); });
            // Programs ask their terminal where the cursor is, and some wait for the answer.
            screen.onData(data => { if (!ended) child.write(data); });
            child.onExit(() => { ended = true; });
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
                resize(cols, rows) { child.resize(cols,rows); screen.resize(cols,rows); },
                sees: (text, timeout) => until(() => { const s = own.screen(); return text instanceof RegExp ? text.exec(s) : s.includes(text); },"terminal shows " + text,timeout),
                /** Runs a command and gives what it printed and its exit code. */
                async run(command, timeout = 60000) {
                    const mark = "end" + Math.random().toString(36).slice(2,8);
                    // The mark is put together by the shell, so the typed line itself does not hold it.
                    own.enter(windows ? `${command}; "${mark.slice(0,4)}" + "${mark.slice(4)} $LASTEXITCODE $?"` : `${command}; echo "${mark.slice(0,4)}""${mark.slice(4)} $?"`);
                    const [,code] = await own.sees(new RegExp(mark + " (\\S+)"),timeout), text = own.screen();
                    // The typed line is there twice if the shell was still starting: what the command printed comes after the last one.
                    const from = text.lastIndexOf(mark.slice(4) + (windows ? " $LASTEXITCODE" : " $?")), at = text.indexOf("\n",from);
                    return {text:text.slice(at + 1,text.lastIndexOf(mark)).trim(),code:Number(code) || 0};
                },
                close() { terminals.delete(own); if (!ended) { kill(child.pid); try { child.kill(); } catch { /* ended */ } } },
            };
            terminals.add(own);
            return own;
        },
        /** `ccc agent serve` in a terminal, as the guide says. Gives the terminal and the printed address. */
        async serve(cwd = home, more) {
            const terminal = t.terminal(cwd,{cols:220,...more});
            terminal.enter("ccc agent serve");
            const [url] = await terminal.sees(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/,60000);
            return {terminal,url,async stop() { const {identity,pid} = t.server(); terminal.interrupt(); await until(() => !alive(identity?.pid ?? pid),"the server ends"); terminal.close(); }};
        },
        server: () => json(join(home,".ccc/server/state/server.json")),
        owner: () => json(join(home,".ccc/server/pty/owner.json")),
        /** A browser of the user, with a new profile. What goes wrong inside the page fails the task at its end. */
        async browser({width = 1360,height = 900,phone = false} = {}) {
            const browser = await chromium.launch({headless:true,...process.env.DAILY_BROWSER ? {executablePath:process.env.DAILY_BROWSER} : {}});
            browsers.add(browser);
            const context = await browser.newContext({viewport:{width,height},locale:"ko-KR",...phone ? {isMobile:true,hasTouch:true,deviceScaleFactor:2} : {},permissions:["clipboard-read","clipboard-write"]});
            context.setDefaultTimeout(20000);
            return {browser,context,async open(url) {
                const page = await context.newPage();
                pages.add(page);
                page.on("pageerror",error => t.problems.push(hide(error.stack)));
                page.on("console",m => { if (m.type() === "error" && !/ERR_CONNECTION|ERR_EMPTY|ERR_SOCKET|ERR_INCOMPLETE|Failed to fetch|status of (?:400|409|502|504)/.test(m.text())) t.problems.push(hide(m.text())); });
                await page.goto(url);
                return page;
            }};
        },
        problems: [],
        /** How the checks of the page get around in it. */
        moves:require("../real-tests/page-moves.cjs"),
        picture: (page, name) => picture(page,name),
        /** A new-session dialog, filled in with the mouse. `tool`: claude, codex, agy or shell. Runs on this computer. */
        async session(page, project, tool, environment = "local") {
            const {newSession} = require("../real-tests/page-moves.cjs"), {choose} = supportOf();
            await newSession(page,project);
            await choose(page,{runtime:tool,environment});
            await page.locator("dialog[open] button[type=submit]").click();
            await page.locator("dialog[open]").waitFor({state:"detached"});
        },
        /** What the shown terminal of the page has on its screen. */
        screen: (page, where = '[data-panel="session"]') => page.evaluate(selector => [...document.querySelectorAll(selector + " .term-screen:not([hidden]) .xterm-rows > div")].map(r => r.textContent.replaceAll("\u00a0"," ").trimEnd()).join("\n"),where),
        sees: (page, text, where, timeout) => until(async () => (await t.screen(page,where)).includes(text),"page shows " + text,timeout),
        /** The Claude of this home has been used before: it asks for no theme, login or trust, but for commands. */
        settleClaude(...folders) { writeFileSync(join(home,".claude.json"),JSON.stringify({...claude.settled(folders[0]),projects:Object.assign({},...folders.map(f => claude.settled(f).projects))}));
            // Newer versions of Claude Code start in a mode that allows most commands by itself.
            mkdirSync(join(home,".claude"),{recursive:true});
            writeFileSync(join(home,".claude/settings.json"),JSON.stringify({permissions:{defaultMode:"default"}})); },
        settleCodex(...folders) {
            const text = codex.settings(models.codex.port,"/nowhere").split("\n[projects.")[0] + "\n";
            writeFileSync(join(home,".codex/config.toml"),text + folders.map(f => `[projects.${JSON.stringify(f)}]\ntrust_level = "trusted"\n`).join(""));
        },
        /** The power goes off: everything of CCC ends at once, in no order. */
        async crash() { for (const {pid} of running(home,prefix)) kill(pid); for (const terminal of [...terminals]) terminal.close(); await until(() => !running(home).length,"everything ended"); },
        running:() => running(home,prefix),
    };
    try {
        await run(t);
        if (t.problems.length) await failed("no errors inside the page",new Error([...new Set(t.problems)].join("\n")));
    } catch (error) { await failed(steps.length ? "after: " + steps.at(-1).name : "start",error); }
    for (const browser of browsers) await browser.close().catch(() => undefined);
    for (const terminal of [...terminals]) terminal.close();
    for (const pid of [t.server()?.identity?.pid ?? t.server()?.pid,t.owner()?.identity?.pid]) if (pid && alive(pid)) kill(pid);
    for (const {pid} of running(home)) kill(pid);
    for (const model of Object.values(models)) model.close();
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
    for (const [name,value] of Object.entries(process.env)) if (!/^(ANTHROPIC|CLAUDE|CCR|CODEX|OPENAI|GEMINI|GOOGLE|GITHUB|GH|ACTIONS|RUNNER|CCC|DAILY|AI_AGENT|npm|NODE_OPTIONS|INIT_CWD|XDG|CI$|TERM$|SUDO|SSH|HTTPS?_PROXY|NO_PROXY|NODE_EXTRA|SSL_CERT)/i.test(name)) env[name] = value;
    const path = Object.keys(env).find(n => n.toUpperCase() === "PATH") ?? "PATH";
    env[path] = [windows ? prefix : join(prefix,"bin"),join(tools,"node_modules/.bin"),dirname(process.execPath),env[path]].join(delimiter);
    Object.assign(env,{HOME:home,GIT_CONFIG_GLOBAL:join(home,".gitconfig"),LANG:"ko_KR.UTF-8",TZ:"Asia/Seoul",USER:process.env.USER ?? process.env.USERNAME ?? "day"});
    if (windows) {
        Object.assign(env,{USERPROFILE:home,APPDATA:join(home,"AppData","Roaming"),LOCALAPPDATA:join(home,"AppData","Local")});
        for (const folder of [env.APPDATA,env.LOCALAPPDATA]) mkdirSync(folder,{recursive:true});
    }
    writeFileSync(join(home,".gitconfig"),"[user]\n\tname = 김하루\n\temail = day@example.com\n");
    return env;
}
