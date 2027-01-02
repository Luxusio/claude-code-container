// G58: a day on an old, slow laptop with little memory: the page gets a sixth of the processor, the server and its programs share one core with everything else.
// Ten projects, sixty conversations, one of them with 3,000 entries, and five live terminals. Letters come at once, nothing grows without end, and nothing is done again and again while nothing changes.
// Other programs may keep this computer busy. So times are judged by their quicker quarter, and rest by what was asked and done, not by how long it took.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until, windows } from "./kit.mjs";
import { claudeLines, claudeName, place, text } from "./long-used-home.mjs";

const sorted = all => [...all].sort((a,b) => a - b), middle = all => sorted(all)[Math.floor(all.length / 2)], quick = all => sorted(all)[Math.floor(all.length / 4)], linux = process.platform === "linux";
const ms = n => Math.round(n) + " ms", told = all => `quicker quarter ${ms(quick(all))}, usually ${ms(middle(all))}, longest ${ms(Math.max(...all))}`;
const names = ["가게","책방","사진첩","메뉴판","예약","정산","재고","배송","쿠폰","회원"], long = "아주 긴 이야기";

await task("G58","오래되고 느린 노트북",async t => {
    if (windows) return t.skip("all","the conversations of this home are named as on Linux and macOS");
    const now = Date.now(), talks = [], folders = new Map(names.map(name => [name,t.folder(join("일",name),{git:true,files:{"읽어보기.md":"# " + name + "\n"}})]));
    for (let i = 0; i < 60; i++) {
        const cwd = folders.get(names[i % 10]), id = randomUUID(), at = now - (i + 1) * 7200_000, turns = i ? 6 : 1500, title = i ? `${i}번 일` : long;
        const all = Array.from({length:turns},(_,n) => [n ? `${n}째 부탁: 화면의 글자를 고쳐 줘` : title,`${i}번 ${n}째 답: 고쳤습니다. `.padEnd(200,"확인한 파일은 `web/page.ts`입니다. ") + (n % 5 ? "" : "\n\n```ts\nconst a = 1;\n```\n\n- 하나\n- 둘")]);
        place(join(t.home,".claude/projects",claudeName(cwd),id + ".jsonl"),text(claudeLines({id,cwd,at,turns:all})),at);
        talks.push({id,name:names[i % 10],title,last:`${i}번 ${turns - 1}째 답`});
    }
    t.settleClaude(...folders.values());
    let server, page, tools;
    const api = async (action, params = {}) => { const r = await fetch(server.url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(server.url).origin},body:JSON.stringify({action,...params})}), value = await r.json(); assert(r.ok,action + ": " + value.message); return value; };
    /** Clicks to the first frame in which `selector` shows the words, by the clock of the page. */
    async function shown(click, selector, words) {
        await page.evaluate(([selector,words]) => { globalThis.shown = new Promise((done,failed) => addEventListener("pointerdown",({timeStamp}) => { const look = () => {
            const took = performance.now() - timeStamp;
            if ([...document.querySelectorAll(selector)].some(e => e.checkVisibility() && e.textContent.replaceAll("\u00a0"," ").includes(words))) done(took); else if (took > 10000) failed(new Error("Not on screen after 10 s: " + words)); else requestAnimationFrame(look);
        }; requestAnimationFrame(look); },{capture:true,once:true})); globalThis.shown.catch(() => undefined); },[selector,words]);
        await click();
        return page.evaluate(() => globalThis.shown);
    }
    /** The same in an empty page with one field: what this computer needs for a letter just now, without CCC. */
    async function bare() {
        const mine = page, own = tools; page = await mine.context().newPage(); tools = await page.context().newCDPSession(page); await slow();
        await page.setContent("<textarea></textarea>"); await page.locator("textarea").focus(); const times = await letters("textarea"); await page.close(); page = mine; tools = own; await page.bringToFront(); return times;
    }
    /** From each key to the frame that shows its letter in what is chosen. */
    async function letters(selector) {
        const times = [], written = "abcdefghijklmnopqrstuvwxyz";
        for (let i = 1; i <= written.length; i++) {
            await page.evaluate(([selector,wanted]) => { globalThis.shown = new Promise(done => addEventListener("keydown",({timeStamp}) => { const look = () => {
                const has = [...document.querySelectorAll(selector)].some(e => e.checkVisibility() && ("value" in e ? e.value : e.textContent).includes(wanted));
                if (has || performance.now() - timeStamp > 10000) requestAnimationFrame(() => done(performance.now() - timeStamp)); else requestAnimationFrame(look);
            }; requestAnimationFrame(look); },{capture:true,once:true})); },[selector,written.slice(0,i)]);
            await page.keyboard.press(written[i - 1]);
            times.push(await page.evaluate(() => globalThis.shown));
        }
        return times;
    }
    const project = name => page.locator(".tree .project").filter({has:page.getByText(name,{exact:true})}).first(), list = () => page.locator(".thread-list:visible");
    const into = async name => { const took = await shown(() => project(name).locator("button").first().click(),"header",name); const back = page.locator(".thread-open:visible [data-action=thread-list]"); if (await back.count()) await back.click(); await list().locator(".thread-row").first().waitFor(); return took; };
    const row = one => list().locator(".thread-row").filter({has:page.getByText(one.title,{exact:true})}).locator(".thread-main-button");
    const read = one => shown(() => row(one).click(),".talk-log",one.last);
    const pidOf = () => t.server().identity?.pid ?? t.server().pid;
    let debug, calls = 0; const answers = new Map();
    /** Asks the engine of the server, as its developer tools do. */
    async function inside(method, params = {}) {
        if (!debug) {
            process.kill(pidOf(),"SIGUSR1");
            const [url] = await server.terminal.sees(/ws:\/\/127\.0\.0\.1:\d+\/[-a-f0-9]+/,10000); debug = new WebSocket(url);
            debug.onmessage = ({data}) => { const {id,result} = JSON.parse(data); answers.get(id)?.(result); answers.delete(id); };
            await new Promise((done,failed) => { debug.onopen = done; debug.onerror = failed; });
        }
        return new Promise(done => { answers.set(++calls,done); debug.send(JSON.stringify({id:calls,method,params})); });
    }
    /** What server and page hold after both have thrown away what nobody needs. */
    async function held() {
        await tools.send("HeapProfiler.collectGarbage"); await inside("HeapProfiler.collectGarbage"); const {metrics} = await tools.send("Performance.getMetrics"), of = name => metrics.find(m => m.name === name).value;
        return {server:linux ? Math.round(Number(/^RssAnon:\s+(\d+)/m.exec(readFileSync(`/proc/${pidOf()}/status`,"utf8"))[1]) / 1024) : Math.round(Number(execFileSync("ps",["-o","rss=","-p",String(pidOf())],{encoding:"utf8"})) / 1024),
            heap:Math.round((await inside("Runtime.getHeapUsage")).usedSize / 2 ** 20),page:Math.round(of("JSHeapUsedSize") / 2 ** 20),nodes:of("Nodes"),listeners:of("JSEventListeners")};
    }
    /** Seconds of the processor that the server has used, with the programs that it started and that have ended. */
    const used = () => { const all = readFileSync(`/proc/${pidOf()}/stat`,"utf8").split(") ").at(-1).split(" "); return all.slice(11,15).reduce((sum,n) => sum + Number(n),0) / 100; };
    const asked = []; let changed;
    /** What is asked, done and drawn in this time while nobody does anything. */
    async function rest(what, seconds) {
        await delay(3000);
        await page.evaluate(() => { globalThis.drawn = {}; globalThis.watching?.disconnect(); globalThis.watching = new MutationObserver(all => { for (const m of all) { const e = m.target.nodeType === 1 ? m.target : m.target.parentElement, name = e?.closest("[class]")?.className || e?.tagName; globalThis.drawn[name] = (globalThis.drawn[name] ?? 0) + 1; } }); globalThis.watching.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true}); });
        const from = asked.length, cpu = linux ? used() : 0, task = async () => (await tools.send("Performance.getMetrics")).metrics.find(m => m.name === "TaskDuration").value, busy = await task();
        await delay(seconds * 1000);
        const of = {}; for (const a of asked.slice(from)) of[a] = (of[a] ?? 0) + 1;
        const drawn = await page.evaluate(() => { globalThis.watching.disconnect(); return globalThis.drawn; }), result = {requests:(asked.length - from) * 60 / seconds,of,drawn,server:linux ? (used() - cpu) * 60 / seconds : 0,page:(await task() - busy) * 60 / seconds};
        t.note(`${what}, in a minute: ${result.requests} requests ${JSON.stringify(of)}, server ${result.server.toFixed(1)} s of a processor, page ${result.page.toFixed(1)} s, drawn ${JSON.stringify(drawn)}`);
        return result;
    }
    const slow = async () => { await tools.send("Emulation.setCPUThrottlingRate",{rate:6}); await tools.send("Performance.enable"); };

    server = await t.step("CCC starts on one core that it shares",async () => {
        const terminal = t.terminal; t.terminal = (...all) => { const one = terminal(...all); if (linux) execFileSync("taskset",["-cp","0",String(one.pid)]); execFileSync("renice",["-n","5","-p",String(one.pid)]); return one; };
        const from = Date.now(), its = await t.serve(folders.get("가게"),{env:{NODE_OPTIONS:"--inspect-port=0"}}); t.terminal = terminal; t.note("the address after " + ms(Date.now() - from)); return its;
    });
    await t.step("the ten projects are there",async () => { for (const path of folders.values()) await api("projectOpen",{path}); });
    await t.step("the page can be used within ten seconds",async () => {
        const {context} = await t.browser(); page = await context.newPage(); t.watch(page); tools = await context.newCDPSession(page); await slow();
        page.on("request",r => { if (r.method() === "POST") asked.push(r.url().endsWith("/api") ? JSON.parse(r.postData() ?? "{}").action : new URL(r.url()).pathname.split("/").at(-1)); });
        const took = []; for (let i = 0; i < 3; i++) { const from = Date.now(); await page.goto(server.url); await project("회원").waitFor({timeout:10000}); took.push(Date.now() - from); }
        t.note("the projects are on screen: " + took.map(ms).join(", ")); await t.picture(page,"01-start");
    });
    const live = [];
    await t.step("five terminals and a talk",async () => {
        for (const name of names.slice(0,5)) {
            await t.session(page,name,"shell"); await page.locator("[data-panel=session] .stage[data-owner=true]").waitFor(); await page.locator("[data-panel=session] .term-screen:not([hidden])").click();
            await page.keyboard.insertText("echo i-am-" + name); await page.keyboard.press("Enter"); await t.sees(page,"\ni-am-" + name); live.push({name,hash:await page.evaluate(() => location.hash)});
        }
    });
    await t.also("a letter comes at once: terminal, talk and search",async () => {
        const terminal = await letters("[data-panel=session] .term-screen:not([hidden]) .xterm-rows"); await page.keyboard.press("Control+c"); t.note("terminal: " + told(terminal));
        await into("가게"); t.note("3,000 entries on screen after " + ms(await read(talks[0]))); await t.picture(page,"02-long");
        const field = page.locator(".thread-open:visible textarea").last(); await field.click();
        const talk = await letters(".thread-open textarea"); await field.fill(""); t.note("talk of 3,000 entries: " + told(talk));
        await page.locator(".filter input").click(); const search = await letters(".filter input"); await page.locator(".filter input").fill(""); t.note("search: " + told(search));
        const none = await bare(); t.note("a page with nothing but a field: " + told(none));
        for (const [what,times] of Object.entries({terminal,talk,search})) assert(quick(times) - quick(none) < 200,what + ": " + told(times));
    });
    await t.also("the long talk goes on, and letters come while its answer is written",async () => {
        const field = page.locator(".thread-open:visible textarea").last(); await field.click(); await page.keyboard.insertText("천천히 길게 말해 줘"); await page.keyboard.press("Enter");
        // The page shows an answer once it is complete. Until then it says that the agent thinks.
        const stop = page.locator(".thread-open:visible").getByRole("button",{name:"멈추기"}), from = Date.now(), changes = []; let before = "", at = from;
        // Claude Code itself starts slowly here. The page says meanwhile how far it is, and soon that the agent thinks and can be stopped.
        while (!await stop.isVisible()) {
            const now = (await page.locator(".thread-open:visible").innerText()).split("\n").filter(l => l.trim()), text = [...now.slice(0,3),"…",...now.slice(-3)].join(" / ");
            if (text !== before) { before = text; at = Date.now(); changes.push(ms(at - from) + " " + text.slice(-120)); }
            assert(Date.now() - at < 10000,"nothing changes for 10 s: " + changes.join("\n")); await delay(100);
        }
        t.note("the agent thinks after " + ms(Date.now() - from) + ": " + changes.join(" | "));
        const times = await letters(".thread-open textarea"); assert(await stop.isVisible(),"the answer is still written"); await t.picture(page,"04-answer"); t.note("talk while an answer is written: " + told(times)); await field.fill("");
        await page.locator(".thread-open:visible .talk-log").getByText("줄 60 ").last().waitFor({timeout:60000});
        const none = await bare(); assert(quick(times) - quick(none) < 200,told(times) + ", bare: " + told(none));
    });
    await t.also("the long talk scrolls",async () => {
        const result = await page.evaluate(async () => {
            const log = [...document.querySelectorAll(".talk-log")].filter(e => e.checkVisibility()).sort((a,b) => b.childElementCount - a.childElementCount)[0]; let box = log; while (box && !(box.scrollHeight > box.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
            const frames = [], high = box.scrollHeight; let last = performance.now(); for (let i = 0; i < 60; i++) { box.scrollTop -= 400; await new Promise(requestAnimationFrame); const at = performance.now(); frames.push(at - last); last = at; }
            return {frames,high,nodes:log.querySelectorAll("*").length};
        });
        t.note(`scrolling: ${told(result.frames)}, height ${result.high}, ${result.nodes} elements`); await t.picture(page,"03-scrolled"); assert(quick(result.frames) < 200);
    });
    await t.also("switching between projects and conversations, as often as in an hour",async () => {
        const projects = [], opened = [], terminals = [], sizes = [await held()], chosen = talks.slice(0,20);
        for (let round = 0; round < 4; round++) {
            for (const one of chosen) { projects.push(await into(one.name)); opened.push(await read(one)); }
            for (const one of live) { await page.evaluate(hash => { location.hash = hash; },one.hash); const from = Date.now(); await t.sees(page,"\ni-am-" + one.name,undefined,10000); terminals.push(Date.now() - from); }
            sizes.push(await held());
        }
        if (linux) t.note("memory of its programs, in MB: " + t.programs().map(({pid,command}) => { try { return Math.round(Number(/^RssAnon:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`,"utf8"))[1]) / 1024) + " " + command.split(" ").slice(0,3).map(w => w.split("/").at(-1)).join(" "); } catch { return ""; } }).join(", "));
        t.note("projects: " + told(projects)); t.note("conversations: " + told(opened)); t.note("terminals: " + told(terminals)); for (const size of sizes) t.note(JSON.stringify(size));
        const [,first,,,last] = sizes; assert(last.heap < first.heap + 10 && last.page < first.page + 8 && last.nodes < first.nodes + 5000 && last.listeners < first.listeners + 1000,"it grows");
    });
    await t.also("nobody does anything",async () => {
        // Once in ten seconds the page looks for what other programs did. It asks once for all projects, not once for each.
        const seconds = 60, calm = r => { assert(r.requests <= 60,"requests in a minute: " + r.requests); assert((r.of.sessionList ?? 0) <= 10,"each project is read again: " + r.of.sessionList); assert(r.server < 6 && r.page < 12,`server ${r.server} s, page ${r.page} s of a minute`); };
        await into("가게"); calm(await rest("list of threads",seconds)); await read(talks[0]); calm(await rest("a conversation",seconds));
        await page.evaluate(hash => { location.hash = hash; },live[0].hash); await t.sees(page,"\ni-am-" + live[0].name); calm(await rest("a terminal",seconds));
        await page.locator(".tools [data-tool=git]").click(); await page.locator("[data-panel=git]:visible").waitFor(); const git = await rest("the changes",seconds); assert(git.requests <= 80 && git.server < 12 && git.page < 20,JSON.stringify(git));
        await page.evaluate(() => { location.hash = "#v/home"; }); calm(await rest("home",seconds));
        const cover = value => page.evaluate(v => { Object.defineProperty(document,"hidden",{configurable:true,get:() => v}); Object.defineProperty(document,"visibilityState",{configurable:true,get:() => v ? "hidden" : "visible"}); document.dispatchEvent(new Event("visibilitychange")); },value);
        
        // One hidden tab goes on listening while an agent runs that could want the user.
        await cover(true); const r = await rest("in the background",seconds); await cover(false); assert(r.requests <= 4 && r.server < 3,"a page that nobody sees asks " + JSON.stringify(r.of));
    });
    await t.step("the server ends with Ctrl+C",async () => { debug?.close(); await server.stop(); });
},{claude:({text}) => text.includes("천천히 길게") ? [{type:"text",slow:true,text:Array.from({length:60},(_,i) => `- 줄 ${i + 1} 입니다. 확인한 파일은 \`web/page.ts\`입니다.\n`).join("")}] : undefined});
