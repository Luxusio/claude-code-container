// Shared by the web checks: a real server, terminal owner and shells of a built checkout in a temporary
// HOME, and a real Chromium. PW points to playwright-core, BIN to Chromium. No user files, logins or CLIs.
const { pickFrom, valueOf } = require("./pick.cjs");
const { chromium } = require(process.env.PW || "playwright-core");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { follow } = require("./theme-look.cjs");
const moves = require("./page-moves.cjs");
const { trialHome } = require("./trial-home.cjs");

const alive = pid => { try { process.kill(pid,0); return true; } catch { return false; } };
/** A loaded computer is slow, and that is not what these checks look for. */
const patience = Number(process.env.CCC_WEB_TEST_PATIENCE) || 60000;
async function until(check, what, timeout = patience) {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(30)) { const value = await check(); if (value) return value; }
    throw new Error("Timed out: " + what);
}
const hide = text => String(text).replace(/http:\/\/127\.0\.0\.1:\d+\/\w+/g,"[page]");

/** Smallest text and target of DESIGN__work-first section 7. Returns what is smaller. */
const small = panel => panel.evaluate(root => [...root.querySelectorAll("*")].filter(e => e.checkVisibility()).flatMap(e => {
    const {width,height} = e.getBoundingClientRect(), text = [...e.childNodes].some(n => n.nodeType === 3 && n.data.trim());
    // A box inside its label is as large as the label.
    const target = e.matches("button,label:has(input),input:not([type=checkbox])") && (width < 28 || height < 28);
    return (text && parseFloat(getComputedStyle(e).fontSize) < 12) || target ? [e.tagName + "." + e.className + " " + e.textContent.slice(0,40)] : [];
}));

/** A form whose change is on its way: neither its button nor Escape closes it, and it says why. */
async function staysOpen(page) {
    const dialog = page.locator("dialog"), cancel = dialog.getByRole("button",{name:"취소"}), why = "처리가 끝날 때까지 닫을 수 없습니다.";
    await dialog.locator("button[type=submit][aria-busy=true]").waitFor();
    assert.deepEqual([await cancel.getAttribute("aria-disabled"),await cancel.getAttribute("aria-description")],["true",why]);
    // Playwright does not press a blocked button by itself. The user can.
    await cancel.click({force:true});
    await page.locator(".ui-tip:popover-open").getByText(why,{exact:true}).waitFor();
    // Chromium closes most dialogs at the second Escape, whatever the page does with the first.
    for (let i = 0; i < 2; i++) await page.keyboard.press("Escape");
    assert.equal(await dialog.evaluate(d => d.open),true,"the form stays open");
}

/** Chooses in the new-session dialog. Only the tool is in sight, the rest is folded away. A value is chosen the way a user does it. */
async function choose(page, {runtime,...rest}) {
    const dialog = page.locator("dialog[open]");
    if (runtime) await dialog.locator("label:has(input[name=runtime][value=" + JSON.stringify(runtime) + "])").click();
    if (!Object.keys(rest).length) return;
    await unfold(page);
    for (const [name,value] of Object.entries(rest)) await pickFrom(dialog.locator(".ui-select[name=" + name + "]"),value);
}
/** What is chosen there now. */
const chosen = (page, name) => valueOf(page.locator(name === "runtime" ? "dialog[open] input[name=runtime]:checked" : "dialog[open] .ui-select[name=" + name + "]"));
async function unfold(page) {
    const more = page.locator("dialog[open] .further");
    await more.waitFor();
    if (!await more.evaluate(e => e.open)) await more.locator("summary").click();
}
/** Opens a section of the settings. The rare ones are folded away. */
async function section(page, id) {
    const entry = page.locator(`.sections [data-section="${id}"]`);
    await entry.waitFor({state:"attached"});
    if (await entry.evaluate(e => !!e.closest("details:not([open])"))) await page.locator(".sections summary").click();
    await entry.click();
}

/** Source of a stand-in for Claude or Codex that takes a task of an automation: it waits as `before` says, reports with the tool of CCC and ends. */
const reporter = (before = "") => `(async()=>{const task=process.argv.at(-1).split("\\n\\n")[0];process.stdout.write("working on "+task+"\\r\\n");${before}
const r=await fetch(process.env.CCC_AGENT_URL+"/mcp",{method:"POST",headers:{Authorization:"Bearer "+process.env.CCC_AGENT_KEY,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
 body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"finish_task",arguments:{result:"답: "+task}}})});
if((await r.json()).result?.isError!==undefined&&!r.ok)process.exit(1);process.exit(0)})();`;

const system = ["/usr/bin","/bin","/usr/sbin","/sbin"];
/** A folder with every program of this computer but the named ones. */
function others(home, names) {
    const folder = join(home,"programs");
    mkdirSync(folder);
    for (const from of system) for (const name of existsSync(from) ? readdirSync(from) : [])
        if (!names.includes(name) && !existsSync(join(folder,name))) try { symlinkSync(join(from,name),join(folder,name)); } catch { /* a broken link of the same name */ }
    return folder;
}
/** `without`: programs of this computer that the check must not find. */
async function sandbox(run, {without = [],...extra} = {}) {
    // A Unix socket path is limited to about 100 bytes.
    const home = realpathSync(mkdtempSync("/tmp/ccc-w-")), bin = join(home,"bin");
    mkdirSync(bin);
    // Without CCC_PROFILE the quota bar asks for the login of this Mac. That lookup ignores HOME, so it would
    // reach the user's keychain and the provider. The "default" profile lies in the temporary HOME and is empty.
    const env = {...trialHome(home),CCC_PROGRAM_FOLDERS:"given",CCC_PROFILE:"default",PATH:[bin,...without.length ? [others(home,without)] : system].join(":"),SHELL:"/bin/sh",LANG:"en_US.UTF-8",GIT_CONFIG_NOSYSTEM:"1",CCC_DEVICE_BROKER_AUTO_START:"0",
        // The checks cover automations too. With CCC_AUTOMATION=0 they run as released, without them.
        CCC_AUTOMATION:process.env.CCC_AUTOMATION ?? "1",...extra};
    const servers = new Set(), browsers = new Set();
    const problems = [], followed = new WeakSet(), watched = new WeakSet();
    const leveled = new WeakSet();
    let last;
    const t = {
        home, problems, until, delay, small, ...moves,
        folder(name) { const path = join(home,name); mkdirSync(path,{recursive:true}); return path; },
        /** CCC asks Codex first for its app server. A stand-in has none, and Codex starts as always then. */
        program(name, source) { writeFileSync(join(bin,name),"#!" + process.execPath + "\n" + (name === "codex" ? 'if (process.argv[2] === "app-server") process.exit(1);' : "") + source); chmodSync(join(bin,name),0o755); },
        ownerPid() { const file = join(home,".ccc/server/pty/owner.json"); return existsSync(file) ? JSON.parse(readFileSync(file,"utf8")).identity.pid : undefined; },
        async serve(cwd, more = {}, program) {
            const child = spawn(process.execPath,program ? [join(process.cwd(),program)] : [join(process.cwd(),"dist/index.js"),"agent","serve"],{cwd,env:{...env,...more},stdio:["ignore","pipe","pipe"]});
            servers.add(child);
            let text = "";
            for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk => { text += chunk; });
            const url = await until(() => { if (child.exitCode !== null) throw new Error("Server failed: " + text); return /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(text)?.[0]; },"server");
            const api = async (action, params = {}) => {
                // Every call has its own connection: a check that was held up would use one that the server has closed.
                const headers = {"Content-Type":"application/json",Origin:new URL(url).origin,Connection:"close"};
                const response = await fetch(url + "/api",{method:"POST",headers,body:JSON.stringify({action,...params})});
                const value = await response.json();
                if (!response.ok) throw Object.assign(new Error(action + " " + value.code + " " + value.message),{code:value.code});
                return value;
            };
            return {url,api,text:() => hide(text),
                /** What the first project asks about its settings and hooks, as if the user had read and allowed it. */
                async allowGit() {
                    const [{id:project}] = (await api("projectList")).projects, {untrusted} = await api("gitStatus",{project});
                    if (untrusted) await api("gitTrust",{project,id:untrusted.id});
                },
                async end(signal) {
                // Ended already, for example by a check that failed after it had killed the server.
                if (child.exitCode !== null || child.signalCode !== null) return;
                const closed = once(child,"exit");
                child.kill(signal);
                await closed;
            }};
        },
        async browser() {
            // launchServer gives the process, so the check can kill it like a crash.
            const server = await chromium.launchServer({executablePath:process.env.BIN,headless:true});
            browsers.add(server);
            const browser = await chromium.connect(server.wsEndpoint());
            return {browser,kill:() => server.kill()};
        },
        /** `search`: what the list on the left is searched for from the beginning. The name of a project brings up its sessions.
         *  The checks work with all of Git, unless they say `git:"simple"`, which is what a new user sees. */
        async page(context, url, {git = "full",motion = false,search} = {}) {
            if (git === "full" && !leveled.has(context)) {
                leveled.add(context);
                await context.addInitScript(() => { if (window.top === window && location.protocol === "http:" && !localStorage.getItem("ccc-git-level")) localStorage.setItem("ccc-git-level","full"); });
            }
            // Every check of the page can also say what is hard to see in one of the themes: THEME_LOOK=<file>.
            if (process.env.THEME_LOOK && !followed.has(context)) {
                followed.add(context);
                await follow(context,process.env.THEME_LOOK);
            }
            if (!watched.has(context)) {
                watched.add(context);
                await context.addInitScript(watchDialogs);
            }
            const page = last = await context.newPage();
            page.setDefaultTimeout(patience);
            // Something that leaves stays for a moment while it moves. Only a check of the motion itself wants that.
            if (!motion) await page.emulateMedia({reducedMotion:"reduce"});
            const calls = [];
            page.on("pageerror",error => problems.push(error.stack));
            page.on("console",m => { if (m.type() === "error"
                && !/ERR_CONNECTION|ERR_EMPTY|ERR_SOCKET|status of (?:400|409|502|504)|ERR_INCOMPLETE|Failed to fetch/.test(m.text())) problems.push(m.text()); });
            page.on("request",r => { if (r.method() === "POST") { let action = ""; try { action = r.postDataJSON()?.action; } catch { /* image */ } calls.push(action || new URL(r.url()).pathname.replace(/\/[a-f0-9]{48}/,"")); } });
            await page.goto(url);
            // The dots of sessions look the same, and in a narrow window they are hidden in the closed sidebar.
            await page.locator("footer .line[hidden]").waitFor({state:"attached"});
            if (search) {
                await moves.search(page,search);
                const reload = page.reload.bind(page);
                page.reload = async (...how) => { const answer = await reload(...how); await moves.search(page,search); return answer; };
            }
            return Object.assign(page,{calls,cdp:await context.newCDPSession(page)});
        },
        /** Chromium without a window cannot be covered by another one, so say it to the page. */
        hidden: (page, value) => page.evaluate(v => {
            Object.defineProperty(document,"hidden",{configurable:true,get:() => v});
            document.dispatchEvent(new Event("visibilitychange"));
        },value),
        async heap(page) { await page.cdp.send("HeapProfiler.collectGarbage"); return (await page.cdp.send("Runtime.getHeapUsage")).usedSize / 1048576; },
        transfer: page => page.evaluate(() => performance.getEntriesByType("navigation").concat(performance.getEntriesByType("resource").filter(e => /\.(js|css)$/.test(e.name))).reduce((n,e) => n + e.encodedBodySize,0)),
        /** The first screen, and what comes by itself soon after it (`web/app/acting.ts` with its parts). A busy computer can bring both before a check looks. */
        opening: page => page.evaluate(() => {
            const all = performance.getEntriesByType("resource").filter(e => /\.(js|css)$/.test(e.name)), late = all.find(e => /\/acting-/.test(e.name))?.startTime ?? Infinity;
            const size = list => list.reduce((n,e) => n + e.encodedBodySize,0);
            return {first:size([...performance.getEntriesByType("navigation"),...all.filter(e => e.startTime < late)]),later:size(all.filter(e => e.startTime >= late))};
        }),
        /** Chooses the only runtime these checks may start. */
        async create(page, project, runtime = "shell") {
            await moves.newSession(page,project);
            await choose(page,{runtime,environment:"local"});
            await page.locator("dialog button[type=submit]").click();
            await page.locator("dialog").waitFor({state:"detached"});
        },
        async start(page, project, runtime) {
            await t.create(page,project,runtime);
            await page.locator(center + " .stage[data-owner=true]").waitFor();
        },
        /** Opens a tool. The rarely used ones, panels of plugins and "layout" are behind one more button. */
        async tool(page, name) {
            const own = name === "layout" ? '[data-action="layout"]' : `:is([data-tool="${name}"],[data-plugin="${name}"])`, button = page.locator(".tools " + own);
            await button.waitFor({state:"attached"});
            // Asked in one step: the page may draw the buttons of plugins anew at any moment, and one that was replaced is in no menu.
            if (await page.locator("#more " + own).count()) await page.locator(".tools > button").last().click();
            await button.click();
        },
        /** Ends a program at once. Closing a session in the page gives the user half a minute to take it back. */
        async endNow(server, project, id) {
            const client = require("node:crypto").randomUUID();
            await server.api("sessionClaim",{project,id,client});
            await server.api("sessionStop",{project,id,client});
        },
        /** Unfolds the sessions that the user has done with. */
        async past(page) {
            const fold = page.locator(".tree .fold").filter({hasText:"지난 세션"}).first();
            await fold.waitFor();
            if (await fold.getAttribute("aria-expanded") === "false") await fold.click();
        },
        /** What the menu of the shown session offers: 포크, 보관, 닫기, 되살리기, 종료 or 제거. */
        inMenu(page, name) {
            const opener = page.locator(".tools > [data-action=more]"), entry = page.locator(`#more [data-action=${name}]`);
            return {
                entry, open:() => opener.click(),
                async click() { await opener.click(); await entry.click(); },
                async textContent() {
                    await opener.click();
                    // The menu is drawn when it opens, so one that opened too early never gets the entry.
                    const text = await entry.textContent({timeout:1500}).catch(() => undefined);
                    await page.keyboard.press("Escape");
                    return text;
                },
            };
        },
        /** Waits until this window may type. Right after a session is shown nobody knows yet who has the input. */
        async owns(page, where) {
            const owned = page.locator(where + " .stage[data-owner=true]"), claim = page.locator(where + " [data-action=claim]:visible");
            await owned.or(claim).first().waitFor();
            // The window also takes it by itself once whoever had it is gone, and then the button is gone too.
            await until(async () => await owned.count() || (await claim.click({timeout:1000}).catch(() => undefined),false),"this window has the input");
        },
        async claim(page, where) {
            await page.locator(where + " [data-action=claim]").click();
            await page.locator(where + " .stage[data-owner=true]").waitFor();
        },
        async compose(page, steps) {
            for (const text of steps) await page.cdp.send("Input.imeSetComposition",{text,selectionStart:text.length,selectionEnd:text.length});
        },
        commit: (page, text) => page.cdp.send("Input.insertText",{text}),
        async line(page, text) { await page.keyboard.insertText(text); await page.keyboard.press("Enter"); },
        /** Text on screen, without the padding of the terminal. */
        screen: (page, where = center) => page.evaluate(selector => [...document.querySelectorAll(selector + " .term-screen:not([hidden]) .xterm-rows > div")].map(r => r.textContent.replaceAll("\u00a0"," ").trimEnd()).join("\n"),where),
        content: name => { try { return readFileSync(join(home,name),"utf8"); } catch { return undefined; } },
    };
    /** Drags the scroll bar of a terminal to its first row. */
    t.toTop = async (page, where = "[data-panel=session]") => {
        const screen = page.locator(where + " .term-screen:not([hidden])");
        await screen.hover();
        const {x,y,width,height} = await screen.locator(".scrollbar.vertical .slider").boundingBox();
        await page.mouse.move(x + width / 2,y + height / 2);
        await page.mouse.down();
        await page.mouse.move(x + width / 2,0,{steps:5});
        await page.mouse.up();
    };
    t.sees = (page, text, where) => until(async () => (await t.screen(page,where)).includes(text),"screen shows " + text);
    try {
        await run(t);
        if (problems.length) throw new Error("Page problems:\n" + problems.join("\n"));
    } catch (error) {
        console.error(hide(error.stack),error.cause ? "Cause: " + hide(error.cause) : "",hide(problems.join("\n")));
        if (last && process.env.CCC_WEB_TEST_ARTIFACTS) await last.screenshot({path:join(process.env.CCC_WEB_TEST_ARTIFACTS,"failed.png")}).catch(() => undefined);
        process.exitCode = 1;
    } finally {
        for (const server of browsers) await server.kill().catch(() => undefined);
        for (const child of servers) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        const pid = t.ownerPid();
        if (pid && alive(pid)) { process.kill(pid,"SIGTERM"); await until(() => !alive(pid),"owner exit").catch(() => process.kill(pid,"SIGKILL")); }
        rmSync(home,{recursive:true,force:true});
    }
}
/** Runs in every page. A dialog that scrolls sideways, or shows a ring around itself, is a problem of whichever check opened it. */
function watchDialogs() {
    if (window.top !== window) return;
    const told = new Set(), tell = (box, what) => {
        const text = "A dialog " + what + " at " + innerWidth + " px: " + (box.querySelector("h2")?.textContent ?? box.className);
        if (!told.has(text)) { told.add(text); console.error(text); }
    };
    setInterval(() => {
        for (const box of document.querySelectorAll("dialog[open]")) {
            if (box.scrollWidth > box.clientWidth + 1) tell(box,"is wider than its window");
            // Would it fit a phone too? Asked and taken back before anything is drawn.
            if (box.dataset.asked !== String(box.textContent.length)) {
                const {width} = box.style, top = box.scrollTop;
                box.style.width = "296px";
                const wide = box.scrollWidth > box.clientWidth + 1;
                box.style.width = width; box.scrollTop = top;
                box.dataset.asked = String(box.textContent.length);
                if (wide) tell(box,"would not fit a phone");
            }
            if (box === document.activeElement && getComputedStyle(box).outlineStyle !== "none") tell(box,"has a ring");
        }
    },100);
}
/** The button of an open dialog that carries out what it asks. A question of the shared parts has no form around it. */
const accept = "dialog[open] button[type=submit], dialog[open] .ui-actions.end > button:last-child";
const center = '[data-panel="session"]', below = '[data-panel="terminal"]';
module.exports = {reporter,sandbox,choose,chosen,unfold,section,accept,center,below,alive,small,staysOpen};
