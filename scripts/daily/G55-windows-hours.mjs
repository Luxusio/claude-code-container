// G55: terminals and talks in use for hours. Several sessions stay open all the time, others open and end in every way there is, the server is
// restarted in order every 20 minutes while something works, and there are long times in which nobody does anything. After every round: every word
// is there once and in order, every ended program is gone with its console, and nothing gets slower or larger.
//   DAILY_MINUTES  how long run.mjs lets it run; it stops 6 minutes before that
//   G55_RESTART, G55_IDLE  minutes between two restarts of the server, and of a time without anybody. G55_MANY  shells that are opened and ended in a round
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { alive, delay, kill, task, until, windows } from "./kit.mjs";

const {show,sessions} = createRequire(import.meta.url)("../real-tests/page-moves.cjs");
const began = Date.now(), end = began + ((Number(process.env.DAILY_MINUTES) || 15) - 6) * 60_000, restartEvery = Number(process.env.G55_RESTART || 20) * 60_000, idleFor = Number(process.env.G55_IDLE || 12) * 60_000;
const clock = () => new Date().toISOString().slice(11,19) + " +" + Math.round((Date.now() - began) / 6000) / 10 + "m";
const middle = list => [...list].sort((a,b) => a - b)[Math.floor(list.length / 2)];

/** Every program of this computer. */
function programs() {
    if (windows) {
        const text = execFileSync("powershell.exe",["-NoProfile","-Command","[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.HandleCount)`t$($_.ThreadCount)`t$([math]::Round($_.PrivatePageCount/1MB,1))`t$($_.Name)`t$($_.CommandLine -replace '[\\r\\n\\t]',' ')\" }"],{encoding:"utf8",windowsHide:true,maxBuffer:32 * 1024 * 1024});
        return text.split(/\r?\n/).filter(Boolean).map(l => l.split("\t")).map(([pid,parent,handles,threads,mb,name,command]) => ({pid:+pid,parent:+parent,handles:+handles,threads:+threads,mb:+mb,name,command:command ?? ""}));
    }
    return execFileSync("ps",["-axwwo","pid=,ppid=,nlwp=,rss=,comm=,args="],{encoding:"utf8",maxBuffer:32 * 1024 * 1024}).trim().split("\n").map(l => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l)).filter(Boolean)
        .map(([,pid,parent,threads,kb,name,command]) => { let handles = 0; try { handles = readdirSync(`/proc/${pid}/fd`).length; } catch { /* of somebody else */ } return {pid:+pid,parent:+parent,handles,threads:+threads,mb:Math.round(kb / 102.4) / 10,name,command}; });
}
function size(folder) {
    let bytes = 0, files = 0;
    for (const e of readdirSync(folder,{withFileTypes:true,recursive:true})) if (e.isFile()) try { bytes += statSync(join(e.parentPath,e.name)).size; files++; } catch { /* gone meanwhile */ }
    return files + " files " + (bytes / 2 ** 20).toFixed(1) + " MB";
}

await task("G55","몇 시간 동안 터미널과 대화",async t => {
    if (process.platform === "linux") t.env.LANG = "C.UTF-8";
    const files = {"읽어보기.md":"# 가게\n",
        "long.js":"for (let i = 1; i <= 30000; i++) console.log(i + ' 가나다라 ' + 'x'.repeat(i % 150)); console.log('END ' + process.argv[2]);",
        "flood.js":"let i = 0; (function more() { let s = ''; for (let k = 0; k < 200; k++) s += (++i) + ' 가나다라마바사 flood\\n'; process.stdout.write(s,() => setImmediate(more)); })();",
        "size.js":"console.log('SIZE ' + process.argv[2] + ' ' + process.stdout.columns + 'x' + process.stdout.rows);",
        "wait.js":"process.on('SIGINT',() => { console.log('STOPPED ' + process.argv[2]); process.exit(); }); setInterval(() => {},1000); console.log('WAITING ' + process.argv[2]);",
        "tick.js":"const fs = require('fs'); let i = 0; setInterval(() => { fs.writeFileSync(process.argv[2],String(++i)); console.log('tick ' + i); },1000);",
        // Writes down every line that it hears.
        "ear.js":"const fs = require('fs'); console.log('EAR'); require('readline').createInterface({input:process.stdin}).on('line',l => { fs.appendFileSync('heard.txt',l + '\\n'); console.log('heard ' + l); });",
        "serve.js":"const fs = require('fs'); fs.writeFileSync(process.argv[2],String(process.pid)); console.log('SERVE ' + process.pid); setInterval(() => { if (process.argv[3]) console.log('noise ' + Date.now()); },300);"};
    const project = t.folder("가게 shop",{git:true,files}), other = t.folder("책방 books",{git:true,files});
    t.settleClaude(project,other); t.settleCodex(project,other);
    let server = await t.serve(project), restarted = Date.now(), restarts = 0, round = 0, idled = 0;
    const {open,context} = await t.browser();
    let page = await open(server.url), tools = await context.newCDPSession(page);
    const ime = {send:(...a) => tools.send(...a)};
    const faults = [], tally = {}, waits = {}, spoken = {claude:[],codex:[]}, ear = [], ids = {}, short = [], opened = {n:0}, sizes = {};
    const measure = (name, ms) => { (waits[name] ??= []).push(ms); };
    const stage = '[data-panel="session"] .term-screen:not([hidden])', field = () => page.locator(".term").getByLabel("세션에 할 말"), log = () => page.getByRole("log",{name:"대화"});
    const rows = async () => (await t.screen(page)).split("\n"), k = () => page.keyboard;
    /** One thing that a person does. What goes wrong is written down with what is on the screen, and the day goes on. */
    async function act(name, body) {
        tally[name] ??= [0,0];
        try { tally[name][0]++; return await body(); }
        catch (error) {
            tally[name][1]++; faults.push(`${clock()} round ${round} ${name}: ${String(error.message).split("\n")[0]}`);
            console.log("FAULT " + faults.at(-1));
            if (tally[name][1] <= 4) {
                console.log((error.stack ?? "").split("\n").slice(1,6).join("\n") + "\nurl " + page.url().split("#")[1] + "\n--- terminal\n" + (await t.screen(page).catch(String)).split("\n").filter(Boolean).slice(-25).join("\n") + "\n--- page\n" + await page.evaluate(() => document.querySelector("main, body").innerText.replace(/\n{2,}/g,"\n").slice(0,400)).catch(String) + "\n---");
                await t.picture(page,`failed-r${round}-${name.replace(/\W+/g,"-").slice(0,30)}-${tally[name][1]}`);
            }
            // In a terminal this key would change the meaning of the next one.
            if (await page.locator("dialog[open], [popover]:popover-open").count().catch(() => 0)) await k().press("Escape").catch(() => undefined);
        }
    }
    const line = (text, timeout = 15000) => until(async () => (await rows()).some(r => r.trim() === text),"the line " + text,timeout);
    const enter = async text => { await k().type(text); await k().press("Enter"); };
    const prompt = (timeout = 15000) => until(async () => /[$#%>]\s*$/.test((await rows()).findLast(r => r.trim()) ?? ""),"a prompt",timeout);
    async function takes() { const take = page.getByRole("button",{name:"여기서 입력하기"}); if (await take.isVisible()) { t.note(clock() + " had to press 여기서 입력하기"); await take.click(); } await page.locator(stage).click(); }
    const go = async name => { const from = Date.now(); await show(page,ids[name]); if (["claude","codex"].includes(name)) await field().waitFor(); else { await page.locator(stage).waitFor(); await takes(); } measure("switch",Date.now() - from); };
    const compose = async (...syllables) => { for (const parts of syllables) {
        for (const text of parts) { await ime.send("Input.imeSetComposition",{text,selectionStart:text.length,selectionEnd:text.length}); await delay(30); }
        await ime.send("Input.insertText",{text:parts.at(-1)}); await delay(20);
    } };
    const paste = async text => { await page.evaluate(text => navigator.clipboard.writeText(text),text); await k().press(windows || process.platform === "darwin" ? "ControlOrMeta+v" : "Control+Shift+v"); };
    const list = () => sessions(page);
    async function start(name, tool, where = "가게 shop") {
        const before = new Set((await list()).map(s => s.id)), from = Date.now();
        await t.session(page,where,tool); opened.n++;
        const id = (await until(async () => (await list()).find(s => !before.has(s.id)),"the new session")).id;
        await page.waitForFunction(id => location.hash.includes(id),id);
        if (name) ids[name] = id;
        if (tool === "shell") { await page.locator(stage).waitFor(); await prompt(20000); await takes(); } else await field().waitFor({timeout:40000});
        measure("open " + tool,Date.now() - from);
        return id;
    }
    const given = (tool, text) => t.said[tool].filter(s => (tool === "claude" ? s.text : s).includes(text)).length;
    async function say(tool, text, wait = true) {
        const last = text.split("\n").at(-1), from = Date.now();
        await field().click(); await page.evaluate(text => navigator.clipboard.writeText(text),text); await k().press("ControlOrMeta+v"); await k().press("Enter");
        spoken[tool].push(text);
        if (!wait) return;
        await log().getByText("답: " + last,{exact:true}).waitFor(); measure("answer " + tool,Date.now() - from);
    }
    /** The last words stand on the page once and in order, and the model got them once. */
    async function whole(tool, n = 12) {
        const all = spoken[tool].slice(-n);
        await until(async () => await log().getByText("답: " + all.at(-1).split("\n").at(-1),{exact:true}).count(),"the last answer");
        await delay(500);
        const text = await log().innerText(); let at = -1;
        for (const words of all) {
            assert.equal(given(tool,words),1,`${tool} got "${words}" ${given(tool,words)} times`);
            const last = words.split("\n").at(-1), answer = text.indexOf("답: " + last);
            // Older words may only come when somebody scrolls up.
            if (answer < 0 && at < 0) continue;
            assert.ok(answer > at,"in order: " + last); at = answer;
            assert.equal(text.split("답: " + last + "\n").length - 1 + (text.endsWith("답: " + last) ? 1 : 0),1,"once on the page: " + last);
        }
        assert.ok(at >= 0,"nothing of it is on the page");
        assert.ok(!/보내는 중|보내지 못했습니다/.test(text),"sent");
    }
    const heard = () => existsSync(join(project,"heard.txt")) ? readFileSync(join(project,"heard.txt"),"utf8").split("\n").slice(0,-1).map(l => l.replace(/\r$/,"")) : [];
    async function hears(...lines) { ear.push(...lines); await until(() => heard().length >= ear.length,"the program hears " + JSON.stringify(lines),10000).catch(e => { const got = heard(); ear.splice(0,ear.length,...got); throw new Error(e.message + ", it heard " + JSON.stringify(got.slice(-lines.length - 1))); }); const got = heard(); if (got.length !== ear.length || got.at(-1) !== ear.at(-1)) { const all = JSON.stringify(got.slice(-lines.length - 2)); ear.splice(0,ear.length,...got); throw new Error("heard other words than " + JSON.stringify(lines) + ": " + all); } }
    /** Whether the page and the program agree on the ticks. */
    async function ticks() { await go("tick"); await delay(1500); const real = Number(readFileSync(join(project,"tick.txt"),"utf8")), shown = (await rows()).flatMap(r => /^tick (\d+)$/.exec(r.trim())?.[1] ?? []).map(Number);
        assert.ok(shown.length > 5,"ticks are shown"); shown.reduce((a,b) => { assert.equal(b,a + 1,"tick after " + a); return b; }); assert.ok(Math.abs(shown.at(-1) - real) <= 2,`the page shows ${shown.at(-1)}, the program is at ${real}`); return real; }
    async function menu(name) { await page.getByRole("button",{name:"더보기",exact:true}).last().click(); await page.locator(".ui-menu:popover-open, [popover]:popover-open").getByText(name,{exact:true}).click(); const sure = page.getByRole("dialog").getByRole("button",{name}); await sure.click({timeout:1200}).catch(() => undefined); }
    const shellName = id => list().then(all => all.find(s => s.id === id));

    // How a project is added with the mouse is tried elsewhere.
    await page.evaluate(path => fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"projectOpen",path})}),other);
    await page.locator(".tree .project").filter({hasText:"책방 books"}).waitFor();
    // What stays open all the time
    await t.step("the sessions of the day are open",async () => {
        await start("tick","shell"); await enter("node tick.js tick.txt"); await until(async () => /tick 3/.test(await t.screen(page)),"ticks");
        await start("cmd","shell"); await enter(windows ? "echo first" : "PS1='$ '; clear");
        await start("ps","shell"); await enter(windows ? "powershell -NoLogo -NoProfile" : "bash --norc --noprofile"); await delay(windows ? 4000 : 500); await until(async () => windows ? /^PS .*> *$/m.test(await t.screen(page)) : true,"PowerShell",30000); await prompt();
        await start("ear","shell"); await enter("node ear.js"); await line("EAR");
        await start("idle","shell"); await enter("echo idle0"); await line("idle0");
        await start("claude","claude"); await say("claude","아침 인사 c0");
        await start("codex","codex"); await say("codex","아침 인사 x0");
        console.log("one session as the server lists it: " + JSON.stringify((await list()).at(-1)).slice(0,600));
    });
    const lasting = () => Object.values(ids);

    /** What a shell is used for in one round. */
    async function shell(name) {
        const tag = name + round, ends = windows && name === "ps" ? ";" : "&&";
        await go(name);
        await act(name + " types and composes",async () => { await k().type("echo "); await compose(["ㅎ","하","한"],["ㄱ","그","글"]); await enter(" " + tag);
            // PowerShell prints every word on a line of its own.
            await line(ends === ";" ? tag : "한글 " + tag); });
        await act(name + " key",async () => { await prompt(); const before = (await rows()).findLast(r => r.trim()).trim(); let text = ""; for (const c of "echo abcdefgh") { const from = Date.now(); text += c; await k().type(c); await until(async () => ((await rows()).findLast(r => r.trim()) ?? "").trim().endsWith(text.trim()),"the key " + c,5000); if (c !== " ") measure("key " + name,Date.now() - from); } await k().press("Enter"); await line("abcdefgh"); void before; });
        await act(name + " several pasted lines",async () => { const three = [1,2,3].map(n => `echo 줄${n}-${tag}`); await paste(three.join("\n") + "\n"); if (!windows) { await delay(400); await k().press("Enter"); } await line("줄3-" + tag); const got = (await rows()).map(r => r.trim()).filter(r => /^줄\d-/.test(r) && r.endsWith(tag)); assert.deepEqual(got,[1,2,3].map(n => `줄${n}-${tag}`)); });
        await act(name + " Ctrl+C in a program",async () => { await prompt(); await enter("node wait.js " + tag); await line("WAITING " + tag); await k().press("Control+c"); await until(async () => (await rows()).some(r => r.trim().endsWith("STOPPED " + tag) && !r.includes("node")),"it stops",8000); await prompt(); });
        await act(name + " Ctrl+C in a program of the system",async () => { await enter(windows ? "ping -t 127.0.0.1" : "ping 127.0.0.1 || sleep 100"); await delay(2500); await k().press("Control+c"); await prompt(8000); await enter("echo after" + tag); await line("after" + tag,8000); });
        await act(name + " much output",async () => { const from = Date.now(); await enter("node long.js " + tag); await line("END " + tag,90000); measure("30,000 lines " + name,Date.now() - from); const numbers = (await rows()).flatMap(r => /^(\d+) 가나다라/.exec(r)?.[1] ?? []).map(Number); numbers.reduce((a,b) => { assert.equal(b,a + 1); return b; }); assert.equal(numbers.at(-1),30000); await prompt(); });
        await act(name + " flood, sizes and Ctrl+C",async () => {
            await enter("node flood.js"); await until(async () => /flood/.test(await t.screen(page)),"the flood");
            for (const [width,height] of [[1000,700],[1360,900],[820,500],[1500,820],[1360,900]]) { await page.setViewportSize({width,height}); await delay(400); }
            const from = Date.now(); await k().press("Control+c"); await prompt(20000); await enter("echo dry" + tag); await line("dry" + tag); measure("Ctrl+C in a flood " + name,Date.now() - from);
        });
        for (const [width,height] of [[900,600],[1360,900]]) await act(name + " size",async () => {
            await page.setViewportSize({width,height}); await delay(1200); const mark = tag + "w" + width; await enter("node size.js " + mark);
            const [,cols,high] = await until(async () => new RegExp("SIZE " + mark + " (\\d+)x(\\d+)").exec(await t.screen(page)),"the size"); await line(`SIZE ${mark} ${cols}x${high}`,2000); const shown = await page.locator(stage + " .xterm-rows > div").count();
            assert.equal(Number(high),shown,"the program has " + high + " rows, the page " + shown); sizes[width] ??= cols; assert.equal(cols,sizes[width],"columns at a width of " + width);
        });
        await page.setViewportSize({width:1360,height:900});
        await act(name + " several commands in one line",async () => { await enter(`echo eins${tag} ${ends} echo zwei${tag}`); await line("zwei" + tag); });
    }
    async function talk(tool) {
        await go(tool); const tag = tool[0] + String(round).padStart(3,"0");
        await act(tool + " answers",async () => { await say(tool,"짧은 말 " + tag); await say(tool,`여러 줄 ${tag}\n\n\t둘째 줄 & <값>\n셋째 줄 ${tag}`); });
        await act(tool + " in its terminal",async () => {
            await page.getByRole("button",{name:"터미널로 보기"}).click(); await page.locator(stage).waitFor(); await takes(); await delay(700);
            const words = `터미널 첫 줄 ${tag}\n터미널 끝 줄 ${tag}`; await paste(words); await delay(900); await k().press("Enter"); spoken[tool].push(words);
            await t.sees(page,"답: 터미널 끝 줄 " + tag,undefined,20000);
            await page.setViewportSize({width:1000,height:640}); await delay(900); await compose(["ㅁ","마","말"]); await k().type(" typed " + tag); await delay(500); await k().press("Enter"); spoken[tool].push("말 typed " + tag); await t.sees(page,"답: 말 typed " + tag,undefined,20000); await page.setViewportSize({width:1360,height:900});
        });
        await page.setViewportSize({width:1360,height:900});
        await act(tool + " back to the conversation",async () => { await page.getByRole("button",{name:"대화로 보기"}).click({timeout:5000}); await field().waitFor(); });
        await act(tool + " is whole",() => whole(tool));
    }
    /** Sessions that end in every way. Their programs are looked for when the time to take a closed one back is over. */
    async function comeAndGo() {
        const made = [], mark = kind => join(t.home,`pid-${kind}-${round}.txt`), read = kind => existsSync(mark(kind)) ? Number(readFileSync(mark(kind),"utf8")) : undefined;
        const background = (kind, noisy) => windows ? `start "" /b node serve.js "${mark(kind)}"${noisy ? " 1" : ""}` : `node serve.js '${mark(kind)}'${noisy ? " 1" : ""} &`;
        const ends = async (id, what) => { const from = Date.now(); await until(async () => { const s = await shellName(id); return !s || s.state !== "running"; },"the page is told that the session has ended: " + what,15000); measure("told the end",Date.now() - from); };
        for (let i = 0; i < (Number(process.env.G55_MANY) || 3); i++) await act("exit",async () => { const id = await start(undefined,"shell","책방 books"); made.push(id); await enter("echo hello"); await line("hello"); await enter("exit"); await ends(id,"exit"); });
        await act("exit during output",async () => { const id = await start(undefined,"shell","책방 books"); made.push(id); await enter(`node long.js x${round} ${windows ? "&" : ";"} exit`); await ends(id,"exit after output"); await until(async () => (await t.screen(page)).includes("END x" + round),"the last line of an ended session",5000); });
        await act("closed while a program runs",async () => { const id = await start(undefined,"shell","책방 books"); made.push(id); await enter(`node serve.js "${mark("closed")}"`); await until(async () => /SERVE \d+/.test(await t.screen(page)),"it runs"); await menu("닫기"); });
        for (const [kind,noisy] of [["quiet",false],["noisy",true]]) await act("exit with a " + kind + " program left behind",async () => { const id = await start(undefined,"shell","책방 books"); made.push(id); await enter(background(kind,noisy)); await until(() => read(kind),"it runs"); await delay(500); await k().press("Enter"); await enter("exit"); await ends(id,"exit with a " + kind + " program"); });
        await act("a short talk",async () => { const tool = round % 2 ? "claude" : "codex", id = await start(undefined,tool,"책방 books"); made.push(id); const words = "잠깐 묻는 말 " + round; await field().click(); await k().insertText(words); await k().press("Enter"); await log().getByText("답: " + words,{exact:true}).waitFor(); await menu("닫기"); });
        short.push(...made);
        return ["closed","quiet","noisy"].map(kind => [kind,read(kind)]);
    }
    /** What runs, one line each round. */
    let first;
    async function ledger(left) {
        // A program that was sent to the background goes on, and on Windows its console with it. Both have to be gone together.
        for (const [kind,pid] of left) if (pid && kind !== "closed" && alive(pid)) { console.log(`  the ${kind} program left behind goes on`); kill(pid); }
        await delay(2500);
        const all = programs(), serverPid = t.server()?.identity?.pid ?? t.server()?.pid, ownerPid = t.owner()?.identity?.pid ?? t.owner()?.pid, by = new Map(all.map(p => [p.pid,p]));
        const consoles = all.filter(p => /^(openconsole|conhost)/i.test(p.name)), ours = consoles.filter(p => p.parent === ownerPid), kinds = {};
        for (const p of t.running().map(r => by.get(r.pid)).filter(Boolean).concat(consoles)) { const what = p.pid === serverPid ? "SERVER" : p.pid === ownerPid ? "OWNER" : p.name.replace(/\.exe$/i,""); const e = kinds[what] ??= {n:0,h:0,t:0,mb:0,seen:new Set()}; if (e.seen.has(p.pid)) continue; e.seen.add(p.pid); e.n++; e.h += p.handles; e.t += p.threads; e.mb += p.mb; }
        const under = pid => all.filter(p => p.parent === pid && pid).flatMap(p => [p,...under(p.pid)]);
        await tools.send("HeapProfiler.collectGarbage"); const {usedSize} = await tools.send("Runtime.getHeapUsage"), {nodes,jsEventListeners} = await tools.send("Memory.getDOMCounters");
        const running = (await list()).filter(s => s.state === "running").length;
        const now = {handles:by.get(ownerPid)?.handles,threads:by.get(ownerPid)?.threads,mb:by.get(ownerPid)?.mb,serverHandles:by.get(serverPid)?.handles,serverMb:by.get(serverPid)?.mb,consoles:ours.length,all:all.length,page:Math.round(usedSize / 2 ** 20),nodes};
        console.log(`ROUND ${round} ${clock()} restarts ${restarts} opened ${opened.n} running ${running} | consoles of the owner ${ours.length} (OpenConsole ${ours.filter(p => /open/i.test(p.name)).length}), of all ${consoles.length} | programs ${all.length} | page ${now.page} MB ${nodes} nodes ${jsEventListeners} listeners | .ccc ${size(join(t.home,".ccc"))}`);
        console.log("  " + Object.entries(kinds).map(([name,e]) => `${name} ${e.n}x ${e.h}h ${e.t}t ${e.mb.toFixed(0)}MB`).join(" | "));
        console.log("  " + Object.entries(waits).map(([name,list]) => `${name} ${middle(list)}/${Math.max(...list)}`).join(", ") + " ms (middle/longest)"); for (const name of Object.keys(waits)) delete waits[name];
        const orphans = all.filter(p => p.pid !== process.pid && !by.has(p.parent) && /^(openconsole|conhost|node|cmd|powershell|claude|codex|sh|bash)/i.test(p.name) && (p.command.includes(t.home) || /openconsole|conhost/i.test(p.name)));
        if (orphans.length) console.log("  without a parent: " + orphans.map(p => `${p.pid} ${p.name} ${p.command.slice(-90)}`).join(" ; ").slice(0,900));
        if (round <= 1 || round % 8 === 0) for (const p of [by.get(serverPid),by.get(ownerPid),...under(ownerPid)].filter(Boolean)) console.log(`    ${p.pid} < ${p.parent} ${p.name} ${p.handles}h ${p.threads}t ${p.mb}MB ${p.command.replaceAll(t.home,"~").slice(0,110)}`);
        for (const [kind,pid] of left) if (pid) { const is = alive(pid); console.log(`  left behind (${kind}): ${pid} ${is ? "STILL RUNS" : "gone"}`); if (is) await act("a closed session ends its program",() => assert.fail(pid + " still runs")); }
        first ??= now;
        await act("one console for each terminal",() => { if (windows) assert.equal(ours.length,running,`${ours.length} consoles for ${running} running sessions: ${ours.map(p => p.pid).join()}`); });
        return now;
    }
    async function restart() {
        restarts++; const slow = "오래 걸리는 일 r" + String(restarts).padStart(3,"0");
        await act("the talks work while the server goes",async () => { await go("claude"); await say("claude",slow,false); await until(() => given("claude",slow),"Claude has it"); });
        await go("cmd"); const before = (await t.screen(page)).trim(), url = server.url;
        await server.stop(); await delay(4000); server = await t.serve(project); restarted = Date.now();
        console.log("     the address is " + (server.url === url ? "the same" : "another one"));
        const from = Date.now(); await act("the page finds the server again",() => until(() => list().then(l => l.length,() => 0),"the sessions again",15000)); measure("page is back",Date.now() - from);
        // The new server doesn't know the address of the old one, and the browser reports that.
        for (let i; (i = t.problems.findIndex(p => p.includes("status of 404"))) >= 0;) t.problems.splice(i,1);
        await act("the terminal is the same after a restart",async () => { await until(async () => (await t.screen(page)).trim() === before,"the screen from before",20000); });
        await act("cmd goes on after a restart",async () => { await go("cmd"); await enter("echo back" + restarts); await line("back" + restarts); });
        await act("claude after a restart",async () => { await go("claude"); await log().getByText("답: " + slow,{exact:true}).waitFor({timeout:40000}); await whole("claude"); });
    }
    async function idle() {
        console.log(clock() + " nobody does anything for " + idleFor / 60000 + " minutes");
        await go("idle"); const page0 = idled++ % 2; if (page0) { await page.close(); }
        await delay(idleFor);
        if (page0) { page = await open(server.url); tools = await context.newCDPSession(page); }
        await act("a terminal takes keys at once after a long time",async () => { await go("idle"); const from = Date.now(); await enter("echo woke" + idled); await line("woke" + idled,10000); measure("after idle",Date.now() - from); });
        await act("claude after a long time",async () => { await go("claude"); await say("claude","오랜만 " + idled); });
        await act("codex after a long time",async () => { await go("codex"); await say("codex","오랜만 " + idled); });
    }
    let last;
    await t.also("round after round",async () => {
        for (let took = 0; Date.now() + took < end;) {
            const from = Date.now(); round++;
            await act("ear",async () => { await go("ear"); await enter("typed " + round); await compose(["ㄱ","가","값"],["ㅇ","으","을"]); await enter(" " + round); await paste(`하나 ${round}\n둘 ${round}\n셋 ${round}\n`); await k().type("abcdefghijklmnopqrstuvwxyz 0123456789 the quick brown fox " + round,{delay:2}); await k().press("Enter"); await hears("typed " + round,"값을 " + round,...["하나","둘","셋"].map(w => w + " " + round),"abcdefghijklmnopqrstuvwxyz 0123456789 the quick brown fox " + round); });
            for (const name of ["cmd","ps"]) await act(name,() => shell(name));
            for (const tool of ["claude","codex"]) await act(tool,() => talk(tool));
            const left = await act("sessions come and go",comeAndGo) ?? [];
            await act("ticks",ticks);
            // A closed session can be taken back for half a minute.
            await delay(36000);
            await act("the page read anew shows the same",async () => { await go("cmd"); await delay(500); const before = (await t.screen(page)).trim(); await page.reload(); await until(async () => (await t.screen(page)).trim() === before,"the same screen",15000).catch(async error => { console.log("--- before the page was read anew\n" + before.split("\n").slice(-12).join("\n") + "\n--- first row " + before.split("\n")[0] + " / now " + (await t.screen(page)).trim().split("\n")[0] + ", rows " + before.split("\n").length + " / " + (await t.screen(page)).trim().split("\n").length); throw error; }); });
            await act("ledger",async () => { last = await ledger(left); });
            if (Date.now() - restarted > restartEvery) await act("restart",restart);
            took = Date.now() - from;
            if (round % 6 === 3 && Date.now() + idleFor + 2 * took < end) await act("idle",idle);
            if ([1,5,15].includes(round)) { await go("ps"); await t.picture(page,"round-" + round); }
        }
    });
    await t.also("everything of the day is there",async () => {
        await go("idle"); assert.ok((await t.screen(page)).includes("idle0") || idled > 8,"the first line of the idle terminal"); await go("ear"); assert.deepEqual(heard(),ear);
        for (const tool of ["claude","codex"]) { await go(tool); await whole(tool,1000); assert.deepEqual(spoken[tool].filter(w => given(tool,w) !== 1),[]); }
        console.log(`ticks at the end ${await ticks()}`);
    });
    console.log(`TOTAL ${clock()} rounds ${round}, sessions ${opened.n}, restarts ${restarts}, idle ${idled}\n first ${JSON.stringify(first)}\n last  ${JSON.stringify(last)}\n` + Object.entries(tally).map(([name,[n,bad]]) => `  ${name}: ${n}${bad ? " , FAILED " + bad : ""}`).join("\n") + "\n" + faults.join("\n"));
    await t.also("the server ends with Ctrl+C",() => server.stop());
    await t.also("nothing went wrong in all the rounds",() => { assert.equal(faults.length,0,faults.length + " faults: " + faults.slice(0,6).join(" / ")); });
});
