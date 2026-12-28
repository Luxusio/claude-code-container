// `ccc` in a terminal of the user beside the page: both show the same session and both can type. The window is a real terminal, and so are
// the server, the page and the process that holds the session, all in a temporary HOME. What `ccc` runs inside is a stand-in: no Docker, no CLI.
// Env: PW (playwright-core), BIN (Chromium), SHOTS (folder for pictures).
const assert = require("node:assert/strict");
const { existsSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const pty = require("node-pty");
const { sandbox, center } = require("./web-support.cjs");
const { trialHome } = require("./trial-home.cjs");

sandbox(async t => {
    const folder = t.folder("shop-api"), entry = join(process.cwd(),"dist/index.js");
    // Takes the place of the command only where CCC holds the terminal.
    const inside = join(t.home,"inside.mjs");
    writeFileSync(inside,`import { writeFileSync } from "node:fs";
if (process.env.CCC_HELD && process.argv[1]?.endsWith("index.js")) {
    const words = process.argv.slice(2);
    console.log("inside " + words[0] + " last=" + words.at(-1) + " link=" + !!process.env.CCC_AGENT_KEY + " mark=" + process.env.MARK);
    process.stdin.setRawMode(true);
    process.stdout.on("resize",() => console.log("size " + process.stdout.columns));
    process.on("SIGHUP",() => { writeFileSync(${JSON.stringify(join(t.home,"hangup"))},""); process.exit(1); });
    let line = "";
    process.stdin.setEncoding("utf8").on("data",text => {
        for (const c of text) {
            if (c !== "\\r") { line += c; continue; }
            console.log("heard <" + line + ">");
            if (line === "end") process.exit(7);
            line = "";
        }
    });
    await new Promise(() => {});
}`);
    /** A window of the user with `ccc` in it. */
    function open(words, more = {}) {
        const env = {...trialHome(t.home),PATH:"/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",TERM:"xterm-256color",CCC_DEVICE_BROKER_AUTO_START:"0",
            NODE_OPTIONS:"--import=" + pathToFileURL(inside).href,MARK:"mine",...more};
        const began = Date.now(), child = pty.spawn(process.execPath,[entry,...words],{cwd:folder,env,cols:100,rows:30,name:"xterm-256color"});
        let text = "", code;
        child.onData(d => { text += d; });
        child.onExit(e => { code = e.exitCode; });
        return {child,text:() => text,code:() => code,began,sees:what => t.until(() => {
            if (code !== undefined && !text.includes(what)) throw new Error("The window ended with " + code + ": " + text);
            return text.includes(what);
        },"window shows " + what),ends:() => t.until(() => code !== undefined,"end of the window")};
    }

    // Without a server: as before, and nothing stays behind a window that was closed.
    const alone = open(["shell"]);
    await alone.sees("inside shell last=shell link=false mark=mine");
    console.log("first output without a server after " + (Date.now() - alone.began) + " ms");
    alone.child.write("한글\r");
    await alone.sees("heard <한글>");
    alone.child.resize(90,30);
    await alone.sees("size 90");
    alone.child.write("end\r");
    await alone.ends();
    assert.equal(alone.code(),7,"the exit code of the program");
    const closed = open(["shell"]);
    await closed.sees("inside shell");
    closed.child.kill("SIGHUP");
    await closed.ends();
    await t.until(() => existsSync(join(t.home,"hangup")),"the end of a session that nobody can see");
    console.log("PASS without a server the command feels as before");

    // A server that starts later lists what already runs.
    const early = open(["shell"]);
    await early.sees("inside shell");
    const server = await t.serve(folder), {browser} = await t.browser(), page = await t.page(await browser.newContext({viewport:{width:1280,height:800}}),server.url);
    const shot = name => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,"terminal-" + name + ".png")}) : undefined;
    const [project] = (await server.api("projectList")).projects, list = async () => (await server.api("sessionList",{project:project.id})).sessions;
    assert.equal((await list()).filter(s => s.state === "running" && s.refs.runtime === "shell").length,1);
    early.child.write("end\r");
    await early.ends();

    // With a server: the page shows it at once, with the link of an agent.
    const mine = open(["codex","--model","m"]);
    await mine.sees("inside codex last=m link=true mark=mine");
    console.log("first output with a server after " + (Date.now() - mine.began) + " ms");
    const session = await t.until(async () => (await list()).find(s => s.state === "running"),"the session in the list");
    assert.deepEqual([session.refs.runtime,session.refs.environment,session.origin,session.source],["codex","docker","user","ccc"]);
    await t.show(page,session.id);
    await t.sees(page,"inside codex");
    mine.child.write("from the window\r");
    await t.sees(page,"heard <from the window>");
    await shot("shared");

    // The page takes the input, and one key in the window takes it back.
    await t.claim(page,center);
    await page.locator(center + " .term-screen:not([hidden])").click();
    await t.line(page,"from the page");
    await mine.sees("heard <from the page>");
    mine.child.write("\x1b[I");
    await t.delay(300);
    assert.equal(await page.locator(center + " .stage[data-owner=true]").count(),1,"a report of the terminal takes nothing");
    mine.child.write("again\r");
    await t.sees(page,"heard <again>");
    await page.locator(center + " [data-action=claim]").waitFor();

    // The window goes, the work stays.
    mine.child.kill("SIGHUP");
    await mine.ends();
    assert.equal((await list()).find(s => s.id === session.id).state,"running");
    await t.claim(page,center);
    await page.locator(center + " .term-screen:not([hidden])").click();
    await t.line(page,"still here");
    await t.sees(page,"heard <still here>");

    // Ended in the page: the window says so and its terminal is usable.
    const other = open(["claude"]);
    await other.sees("inside claude");
    const second = await t.until(async () => (await list()).find(s => s.state === "running" && s.refs.runtime === "claude"),"the second session");
    await t.endNow(server,project.id,second.id);
    await other.ends();
    assert.equal(other.code(),1);
    assert(other.text().includes("This session was ended in CCC Web."));
    await t.endNow(server,project.id,session.id);
    console.log("PASS a session of a terminal and of the page is one session");
});
