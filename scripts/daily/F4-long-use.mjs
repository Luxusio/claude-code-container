// F4: a long day. Ten Claude sessions, one of them with many turns, and commands with a lot of output. Nothing may freeze, get slower or grow without end.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { task } from "./kit.mjs";

const {show} = (await import("node:module")).createRequire(import.meta.url)("../real-tests/page-moves.cjs");
const turns = Number(process.env.DAILY_TURNS ?? 60);
/** What a process holds in memory, in MB. */
function memory(pid) {
    if (process.platform === "win32") return Number(execFileSync("powershell.exe",["-NoProfile","-Command",`(Get-Process -Id ${pid}).PrivateMemorySize64`],{encoding:"utf8",windowsHide:true})) / 2 ** 20;
    if (process.platform === "linux") return Number(/^RssAnon:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`,"utf8"))[1]) / 1024;
    return Number(execFileSync("ps",["-o","rss=","-p",String(pid)],{encoding:"utf8"})) / 1024;
}
const middle = list => [...list].sort((a,b) => a - b)[Math.floor(list.length / 2)];

await task("F4","오래 쓰기",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    // One project takes eight running sessions at most.
    const other = t.folder("책방 books",{git:true,files:{"읽어보기.md":"# 책방\n"}});
    t.settleClaude(project,other);
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open,context} = await t.browser(), page = await open(server.url), field = page.locator(".term").getByLabel("세션에 할 말");
    const log = page.getByRole("log",{name:"대화"}), tools = await context.newCDPSession(page);
    const pidOf = found => found?.identity?.pid ?? found?.pid;
    async function held() {
        await tools.send("HeapProfiler.collectGarbage");
        const {usedSize} = await tools.send("Runtime.getHeapUsage"), {nodes} = await tools.send("Memory.getDOMCounters");
        return {server:memory(pidOf(t.server())),terminals:memory(pidOf(t.owner())),page:usedSize / 2 ** 20,elements:nodes};
    }
    const told = m => Object.entries(m).map(([name,n]) => name + " " + Math.round(n) + (name === "elements" ? "" : " MB")).join(", ");
    /** Longest time in which the page showed nothing new and took no key while `run` ran. */
    async function frozen(run) {
        await page.evaluate(() => { let last = performance.now(); const w = window; w.longest = 0; w.watching = true;
            const next = () => { const now = performance.now(); w.longest = Math.max(w.longest,now - last); last = now; if (w.watching) requestAnimationFrame(next); }; requestAnimationFrame(next); });
        await run();
        return Math.round(await page.evaluate(() => { window.watching = false; return window.longest; }));
    }
    /** How long the user waits for the answer. */
    async function turn(text) {
        const from = Date.now();
        await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter");
        await log.getByText("답: " + text,{exact:true}).waitFor();
        return Date.now() - from;
    }
    const ids = [];
    // How a project is added with the mouse is tried elsewhere.
    await page.evaluate(path => fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"projectOpen",path})}),other);
    await page.locator(".tree .project").filter({hasText:"책방 books"}).waitFor();
    await t.step("ten Claude sessions answer",async () => {
        for (let n = 1; n <= 10; n++) {
            await t.session(page,n % 2 ? "가게 shop" : "책방 books","claude");
            await field.waitFor();
            await turn("세션 " + n);
            ids.push(new URL(page.url()).hash.split("/")[2]);
        }
        assert.equal(new Set(ids).size,10);
        await t.picture(page,"ten");
    });
    await t.step("going from one to another shows its conversation at once",async () => {
        const waits = [];
        for (const [i,id] of ids.entries()) {
            const from = Date.now();
            await show(page,id);
            await log.getByText("답: 세션 " + (i + 1),{exact:true}).waitFor();
            waits.push(Date.now() - from);
        }
        t.note("switching: usually " + middle(waits) + " ms, longest " + Math.max(...waits) + " ms");
        assert(Math.max(...waits) < 2000,"longest wait " + Math.max(...waits) + " ms");
    });
    const before = await held();
    t.note("with ten sessions: " + told(before));
    const claudes = t.running().filter(p => p.command.includes("--plugin-dir")).map(p => memory(p.pid));
    if (claudes.length) t.note(claudes.length + " Claude programs, usually " + Math.round(middle(claudes)) + " MB each, the largest " + Math.round(Math.max(...claudes)) + " MB");
    await t.step("a day of talking gets no slower",async () => {
        const waits = [];
        const longest = await frozen(async () => { for (let n = 1; n <= turns; n++) waits.push(await turn("오늘의 말 " + n + " " + "가나다라마바사 ".repeat(5).trim())); });
        const first = middle(waits.slice(0,10)), last = middle(waits.slice(-10));
        t.note(turns + " turns: " + first + " ms at first, " + last + " ms at the end, longest " + Math.max(...waits) + " ms, page still for at most " + longest + " ms");
        await t.picture(page,"many-turns");
        assert(last < first * 2 + 500,`${first} ms became ${last} ms`);
        assert(longest < 1000,"the page stood still for " + longest + " ms");
    });
    await t.step("a command with 200,000 lines does not freeze the page",async () => {
        await t.session(page,"가게 shop","shell");
        const rows = page.locator(".term-screen:visible");
        await rows.click();
        const run = async n => { await page.keyboard.type(process.platform === "win32" ? `node -e "for(let n=1;n<=200000;n++)console.log('줄 '+n)" & echo fin^ished${n}` : `seq -f '줄 %.0f' 200000; echo fin''ished${n}`); await page.keyboard.press("Enter"); await t.sees(page,"finished" + n,undefined,120000); };
        const from = Date.now(), longest = await frozen(() => run(1));
        t.note("200,000 lines in " + (Date.now() - from) + " ms, page still for at most " + longest + " ms");
        await t.picture(page,"much-output");
        // What is needed for such output is taken at the first few. After that it has to stay.
        for (let n = 2; n <= 5; n++) await run(n);
        await delay(3000);
        const once = await held();
        for (let n = 6; n <= 15; n++) await run(n);
        await delay(3000);
        const often = await held();
        t.note("after five of them: " + told(once) + "; after fifteen: " + told(often));
        assert(longest < 1000,"the page stood still for " + longest + " ms");
        for (const name of ["server","terminals","page"]) assert(often[name] < once[name] + 60,`${name} grew from ${Math.round(once[name])} to ${Math.round(often[name])} MB`);
    });
    await t.step("the ten sessions are still there and answer",async () => {
        await show(page,ids[0]);
        await turn("아직 있니");
        const after = await held();
        t.note("at the end: " + told(after));
        await page.reload();
        await log.getByText("답: 아직 있니",{exact:true}).waitFor();
    });
    await t.step("a full project says how many run and which rest",async () => {
        const refusal = page.locator("dialog[open]").getByText(/더 열 수 없습니다/);
        // Shells, because they cost little.
        for (let n = 0; n < 60 && !await refusal.isVisible(); n++) {
            const opened = t.session(page,"가게 shop","shell").catch(() => undefined);
            await Promise.race([opened,refusal.waitFor().catch(() => undefined)]);
        }
        assert.match(await refusal.textContent(),/\d+개가 실행 중이라.*종료하세요.*쉬고 있는 세션: ‘/);
        await t.picture(page,"full");
        await page.keyboard.press("Escape");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
