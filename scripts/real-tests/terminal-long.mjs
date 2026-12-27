// What stays of a terminal after far more output than is kept, and what it costs. Each picture is compared with the one that
// a page had which followed everything. Then memory and CPU of all processes with many full terminals.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/terminal-long.mjs [picture | cost]
// Real: server, terminal owner, PTYs, Chromium. The programs in the terminals are stand-ins that print fixed text.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { idle, processText, usage } from "../acceptance/7-measure.mjs";

const {sandbox,center} = createRequire(import.meta.url)("./web-support.cjs"), only = process.argv[2];
/** A program with a full screen, which draws each cell once and later only what changes, as editors and agents do. */
const full = `const out=s=>process.stdout.write(s),cols=process.stdout.columns;
process.stdin.setRawMode(true);out("\\x1b[?1049h\\x1b[?2004h\\x1b[?1h\\x1b[2J\\x1b[H\\x1b[44;97m TITLE of the program \\x1b[0m\\x1b[3;1Hleft part\\x1b[4;5H\\x1b[31mred word\\x1b[0m\\x1b[6;1H한글과 😀 글자");
let n=0;const step=()=>{for(let i=0;i<200;i++)out("\\x1b[8;1H\\x1b[32mcounter "+String(++n).padStart(6)+"\\x1b[0m"+" ".repeat(20)+"\\x1b[9;1H"+"=".repeat(n%60).padEnd(60));
if(n<9000)setTimeout(step,5);else out("\\x1b[12;1Hready");};step();
process.stdin.on("data",d=>{if(String(d)==="q"){out("\\x1b[?1049l\\x1b[?2004l\\x1b[?1l");process.exit()}out("\\x1b[14;1Hgot "+JSON.stringify(String(d))+"\\x1b[K")});`;
/** Prints below the prompt and draws its last lines anew each time, as agents without a full screen do. */
const below = `const out=s=>process.stdout.write(s);process.stdin.setRawMode(true);out("\\x1b[?2004h\\x1b[?25l");
let n=0;const box=()=>"\\x1b[36m╭ box "+n+"\\x1b[0m\\r\\n│ working on step "+n+"\\r\\n╰ end";
out(box());const step=()=>{for(let i=0;i<50;i++){n++;out("\\x1b[2A\\r\\x1b[J"+(n%5?"":"\\x1b[33mline "+n+"\\x1b[0m of the history with some more text\\r\\n")+box());}
if(n<8000)setTimeout(step,5);else out("\\r\\nready");};step();process.stdin.on("data",d=>{if(String(d)==="q")process.exit();out("\\r\\ngot "+JSON.stringify(String(d)))});`;

await sandbox(async t => {
    const root = t.folder("one");
    for (const [name,text] of [["full.js",full],["below.js",below]]) writeFileSync(join(root,name),text);
    const server = await t.serve(root), {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1360,height:860}});
    const run = async (page, name) => {
        await t.start(page,"one");
        await t.line(page,`"${process.execPath}" ${name}`);
        await t.until(async () => /ready/.test(await t.screen(page)),name + " has printed all");
        await t.delay(500);
    };
    const failed = [];
    async function picture(name, change) {
        const page = await t.page(context,server.url,{search:"one"});
        await run(page,name);
        const before = await t.screen(page);
        await page.reload();
        await page.locator(center + " .stage[data-owner]").waitFor();
        await t.sees(page,"ready");
        await t.delay(800);
        const after = await t.screen(page), same = after === before;
        await t.owns(page,center);
        await page.locator(center + " .term-screen:not([hidden]) textarea").focus();
        await page.evaluate(() => { const data = new DataTransfer(); data.setData("text/plain","one"); document.activeElement.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true})); });
        await t.sees(page,"got ");
        const pasted = /got (.*)/.exec(await t.screen(page))[1].trim(), whole = pasted.includes("200~");
        if (change) await change(page);
        console.log(`${same && whole ? "PASS" : "FAIL"} ${name} after a reload: picture ${same ? "the same" : "differs"}, paste ${whole ? "still marked" : "no longer marked: " + pasted}`);
        if (!same) console.log("before:\n" + before.trimEnd() + "\nafter:\n" + after.trimEnd());
        if (!same || !whole) failed.push(name);
        await page.keyboard.type("q");
        await page.close();
    }
    if (only !== "cost") {
        await picture("full.js");
        // The rows above the screen are fewer than a terminal keeps, because part of the output is gone. The first one says so.
        await picture("below.js",async page => { await t.toTop(page,center); await t.sees(page,"보관 한도를 넘어 빠졌습니다"); });
    }

    if (only !== "picture") {
        // A project has room for eight shells, and those of the pictures still run.
        const [{id:project}] = (await server.api("projectList")).projects, running = async () => (await server.api("sessionList",{project})).sessions.filter(s => s.state === "running");
        for (const {id} of await running()) {
            const client = randomUUID();
            await server.api("sessionClaim",{project,id,client});
            await server.api("sessionStop",{project,id,client});
        }
        await t.until(async () => !(await running()).length,"room for the shells");
        const page = await t.page(context,server.url,{search:"one"}), owner = () => t.ownerPid();
        const pid = Number(execFileSync("/usr/bin/pgrep",["-P",String(process.pid),"-f","agent serve"],{encoding:"utf8"}).trim());
        const renderer = async () => {
            const session = await browser.newBrowserCDPSession(), {processInfo} = await session.send("SystemInfo.getProcessInfo");
            await session.detach();
            return processInfo.filter(p => p.type === "renderer").map(p => p.id);
        };
        const names = ["server","owner"], report = async (what, seconds = 12) => {
            const pids = [pid,owner(),...await renderer()], seen = await idle(page,page.calls,pids,seconds);
            console.log(`${what}: ${processText([...names,...pids.slice(2).map(() => "page")],seen)}; ${seen.perMinute} requests/min; heap of the page ${(await t.heap(page)).toFixed(1)} MiB`);
        };
        await t.start(page,"one");
        await report("1 quiet shell");
        for (let n = 1; n < 8; n++) await t.start(page,"one");
        await report("8 quiet shells");
        // Wide lines, more than any terminal keeps.
        writeFileSync(join(root,"lines.js"),`let s="";for(let i=0;i<20000;i++)s+="\\x1b[3"+i%8+"m"+String(i).padStart(6)+" "+"abcdefgh ".repeat(11)+"\\x1b[0m\\n";process.stdout.write(s+"done\\n");`);
        const rows = page.locator(".tree .session [data-key^='s:'], .tree .session[data-key^='s:']"), count = await rows.count();
        const pids = [pid,owner(),...await renderer()], before = usage(pids), from = performance.now();
        for (let n = 0; n < count; n++) {
            await rows.nth(n).click();
            await t.owns(page,center);
            await page.locator(center + " .term-screen:not([hidden]) textarea").focus();
            await t.line(page,`clear; "${process.execPath}" lines.js`);
            await t.sees(page,"done");
        }
        const after = usage(pids);
        console.log(`${count} times 2.2 MB of output in ${((performance.now() - from) / 1000).toFixed(1)} s: ` + after.map((a,i) => `${[...names,"page"][i] ?? "page"} ${(a.cpu - before[i].cpu).toFixed(2)} s CPU`).join(", "));
        await report("8 full shells, looked at",20);
        await t.hidden(page,true);
        await report("the same, window hidden");
    }
    assert.deepEqual(failed,[],"a terminal is broken after much output");
});
