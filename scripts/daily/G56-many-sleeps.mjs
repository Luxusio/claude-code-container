// G56: a computer that sleeps, wakes hours later and ends suddenly, again and again, in the middle of talks, terminals, commits and automations.
//   MANY_MINUTES  how long it goes on (default 6). On Windows it needs the rights to set the clock.
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { alive, delay, task, windows } from "./kit.mjs";

const { chromium } = createRequire(join(process.env.DAILY_TOOLS,"package.json"))("playwright-core");
const minutes = Number(process.env.MANY_MINUTES) || 6, minute = 60_000, hour = 60 * minute;
/** Time that no clock of a computer can move. */
const now = () => performance.now();
const realStart = Date.now() - now(), real = () => realStart + now();
async function until(check, what, timeout = 30000) {
    for (const end = now() + timeout; ; await delay(100)) { const value = await check(); if (value) return value; if (now() > end) throw new Error("Nothing after " + timeout / 1000 + " s: " + what); }
}
/** Every question that Claude Code asked its model: what the user had said in that conversation so far. */
const turns = [], bare = text => text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g,"").trim();
function claude({request}) {
    if (!request.tools?.length) return undefined;
    turns.push(request.messages.filter(m => m.role === "user").flatMap(m => typeof m.content === "string" ? [m.content] : m.content.filter(b => b.type === "text").map(b => b.text)).map(bare).filter(Boolean));
    return undefined;
}
/** The same of Codex. */
const codexTurns = [];
function codex({request}) { if (!JSON.stringify(request.input.at(-1)).includes("task title")) codexTurns.push(request.input.filter(i => i.role === "user").map(i => bare((i.content ?? []).map(c => c.text ?? "").join("\n")))); return undefined; }

await task("G56","절전과 갑작스러운 끝을 되풀이하기",async t => {
    t.env.CCC_AUTOMATION = "1";
    const project = t.folder("가게 shop",{git:true,files:{"메뉴.md":"커피 3000\n"}}), offset = join(t.home,"offset");
    if (!windows) {
        // Nobody may move the clock of this computer, so CCC sees another one. The page and Claude Code see the right one.
        const clock = join(t.home,"clock.cjs"); writeFileSync(offset,"0");
        writeFileSync(clock,`const { readFileSync } = require("node:fs"), Real = Date; let read = 0, by = 0;
const now = () => { const at = Real.now(); if (Math.abs(at - read) > 200) { read = at; try { by = Number(readFileSync(${JSON.stringify(offset)},"utf8")) || 0; } catch { by = 0; } } return at + by; };
globalThis.Date = class Date extends Real { constructor(...a) { if (a.length) super(...a); else super(now()); } static now() { return now(); } };\n`);
        t.env.NODE_OPTIONS = "--require=" + clock;
    }
    t.settleClaude(project); t.settleCodex(project);
    writeFileSync(join(project,".git/hooks/pre-commit"),"#!/bin/sh\nif [ -f slow ]; then sleep $(cat slow); fi\n",{mode:0o755});
    writeFileSync(join(project,".git/info/exclude"),"slow\ntyped.txt\nmade-by-*\n");

    // ---- hands
    let helper, answers = [];
    if (windows) {
        helper = spawn("powershell.exe",["-NoProfile","-ExecutionPolicy","Bypass","-File",join(import.meta.dirname,"G56-hands.ps1")],{windowsHide:true,stdio:["pipe","pipe","inherit"]});
        createInterface({input:helper.stdout}).on("line",line => answers.shift()?.(line));
        t.after(async () => { await clock(0); helper.kill(); });
    }
    const order = async words => { const line = await new Promise((yes,no) => { answers.push(yes); setTimeout(() => no(new Error("no answer to " + words)),60000).unref(); helper.stdin.write(words + "\n"); }); if (!line.startsWith("OK ")) throw new Error(words.slice(0,80) + ": " + line); return line.slice(3); };
    const table = async () => windows ? JSON.parse(await order("table")).map(r => ({...r,command:r.command || r.name}))
        : execFileSync("ps",["-axwwo","pid=,ppid=,rss=,comm=,args="],{encoding:"utf8",maxBuffer:32 * 1024 * 1024}).trim().split("\n").map(l => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l)).filter(Boolean).map(m => ({pid:+m[1],parent:+m[2],memory:Math.round(m[3] / 1024),handles:0,name:m[4],command:m[5]}));
    const ours = /^(?:node|claude|codex|powershell|pwsh|cmd|openconsole|conhost|winpty-agent|bash|sh|git.*|sleep|chrome.*|chromium|headless_shell.*|chrome-headless-shell|ccc.*|crashpad.*|mainthread|codex-.*)(?:\.exe)?$/i;
    /** Everything of this trial: CCC, its sessions and the browser, but not this program and the shells in its windows. */
    async function all() {
        const rows = await table(), mine = new Set(), above = new Set(); let id = process.pid;
        while (id && !above.has(id)) { above.add(id); id = rows.find(r => r.pid === id)?.parent; }
        const {identity,pid} = t.server() ?? {}, prefix = process.env.DAILY_CCC;
        const roots = [identity?.pid ?? pid,t.owner()?.identity?.pid,helper?.pid], shell = r => shells.has(r.pid) || r.pid === helper?.pid || above.has(r.pid);
        for (const r of rows) if (!shell(r) && (roots.includes(r.pid) || r.command.includes(t.home) || r.command.includes(prefix))) mine.add(r.pid);
        for (let size = -1; size !== mine.size;) { size = mine.size; for (const r of rows) if (mine.has(r.parent) && !shell(r) && ours.test(r.name)) mine.add(r.pid); }
        return rows.filter(r => mine.has(r.pid)).map(r => ({...r,kind:kindOf(r)}));
    }
    const kindOf = r => { const c = r.command; return /type=(?:renderer|gpu|utility)|user-data-dir|crashpad/i.test(c) ? "browser" : r.pid === (t.server()?.identity?.pid ?? t.server()?.pid) ? "server" : r.pid === t.owner()?.identity?.pid ? "owner"
        : /OpenConsole|conhost/i.test(r.name) ? "console" : /^claude/i.test(r.name) ? "claude" : /codex/i.test(r.name) ? "codex" : "other"; };
    const shells = new Set(), say1 = text => console.log("     " + text);
    const hold = async (pids, on) => { if (!pids.length) return; if (windows) return void await order((on ? "hold " : "free ") + pids.join(",")); for (const pid of pids) try { process.kill(pid,on ? "SIGSTOP" : "SIGCONT"); } catch { /* ended */ } };
    const end = async pids => { if (!pids.length) return; if (windows) return void say1("ended " + await order("end " + pids.join(",")) + " of " + pids.length); await hold(pids,true); for (const pid of pids) try { process.kill(pid,"SIGKILL"); } catch { /* ended */ } };
    /** The clock of the computer, so many hours from the right time. */
    async function clock(hours) { if (!windows) writeFileSync(offset,String(hours * hour)); else { say1("clock: " + await order("clock " + Math.round(real() + hours * hour))); } }

    // ---- the user
    let server, context, page, second, shots = 0, printed = 0;
    // What stands in the terminal if CCC does not start.
    let last; const opens = t.terminal; t.terminal = (...given) => last = opens(...given);
    const serve = async () => { const from = now(); server = await t.serve(project).catch(async error => { console.log("CCC DOES NOT START. The terminal shows:\n" + last?.screen()); say1("run: " + (await all().catch(() => [])).map(r => r.kind + " " + r.pid).join(", ")); for (const name of ["server/state/server.json","server/pty/owner.json"]) { const file = join(t.home,".ccc",name); say1(name + ": " + (existsSync(file) ? readFileSync(file,"utf8").replace(/[a-f0-9]{32,}/g,"…").slice(0,600) : "none")); } throw error; }); shells.add(server.terminal.pid); return now() - from; };
    async function browse() {
        context = await chromium.launchPersistentContext(join(t.home,"browser"),{headless:true,viewport:{width:1360,height:860},locale:"ko-KR",timezoneId:"Asia/Seoul",...process.env.DAILY_BROWSER ? {executablePath:process.env.DAILY_BROWSER} : {}});
        context.setDefaultTimeout(15000);
        page = context.pages()[0] ?? await context.newPage(); second = await context.newPage(); await page.bringToFront();
        for (const p of [page,second]) t.watch(p);
    }
    const look = async (name, {of = page,print = false} = {}) => {
        name = String(++shots).padStart(3,"0") + "-" + name; await t.picture(of,name);
        if (print && windows && printed++ < 26) console.log("JPEG " + name + "\n" + (await of.screenshot({type:"jpeg",quality:38,scale:"css"})).toString("base64").replace(/.{4000}/g,"$&\n") + "\nEND");
    };
    const side = () => page.getByRole("complementary",{name:"스레드"}), field = () => side().getByLabel("세션에 할 말"), button = name => side().getByRole("button",{name,exact:true});
    const goTo = async () => { await page.goto(server.url); await page.locator(".tree .project",{hasText:"가게 shop"}).click(); await side().waitFor(); };
    /** What this project's page says beside the talk. */
    const signs = () => page.evaluate(() => [...document.querySelectorAll("[role=alert],[role=status],.notice,.ui-notice,.toast,dialog[open],.inbox-card")].filter(e => e.checkVisibility()).map(e => e.innerText.replace(/\s+/g," ").trim()).filter(Boolean)).then(all => [...new Set(all)].join(" | ").slice(0,500)).catch(e => String(e).slice(0,100));
    const ledger = {"메뉴판":[],"가격표":[],"사진첩":[]}, names = Object.keys(ledger), tool = name => name === "사진첩" ? "codex" : "claude";
    /** How often the user pressed what. */
    const pressed = {}, press = async (name, title) => { pressed[name] = (pressed[name] ?? 0) + 1; say1(`${title}: pressed ${name}`); await side().locator(".talk-own").getByRole("button",{name,exact:true}).first().click(); };
    async function open(name) {
        if (!page.url().startsWith("http") || !await side().isVisible()) { await page.locator(".tree .project",{hasText:"가게 shop"}).click(); await side().waitFor(); }
        const close = page.getByRole("button",{name:"변경 닫기"}); if (await close.isVisible()) await close.click();
        const back = side().getByRole("button",{name:"스레드 목록"}); if (await back.isVisible()) await back.click();
        await side().locator(".thread-list").getByText(name,{exact:true}).first().click();
        await side().locator(".talk-entry").first().waitFor();
    }
    /** Says words in the open talk. `cut`: nobody knows whether an answer comes. */
    async function say(name, text) { ledger[name].push(text); await field().click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); }
    const entries = () => side().locator(".talk-entry").allInnerTexts().then(all => all.map(e => e.trim()));
    const isWaiting = /보내는 중|지금 하는 일이 끝나면|보내지 못했습니다|전달됐는지|전달되지 않았습니다|끊겨 보내지|시작하면 전달|먼저 답하면|답하기 전에 프로그램이/;
    const reached = (name, text) => (tool(name) === "codex" ? codexTurns : turns).some(all => all.some(w => w === text));
    /** A person looks at a talk after trouble, does what the page offers, and goes on. Everything said stands once and in order. */
    async function goOn(name, tag) {
        const from = now(); let left = 6, tail = "";
        await open(name); await delay(700);
        const first = (await entries()).slice(-3).map(e => e.replace(/\s+/g," ").slice(0,110)).join(" // ");
        for (const until2 = now() + 60000; ; await delay(300)) {
            const now1 = await entries(), pending = now1.filter(e => isWaiting.test(e)), busy = await button("멈추기").isVisible();
            tail = now1.slice(-4).join(" // ");
            if (!pending.length && !busy && await field().isVisible() && !await button("허락").isVisible()) break;
            const yes = button("허락"); if (await yes.isVisible()) { say1(name + ": pressed 허락"); pressed["허락"] = (pressed["허락"] ?? 0) + 1; await yes.click(); await delay(1500); continue; }
            const again = side().getByRole("button",{name:/이어가기$/}).filter({visible:true}).first();
            if (!busy && await again.isVisible() && left-- > 0) { pressed["이어가기"] = (pressed["이어가기"] ?? 0) + 1; say1(name + ": pressed 이어가기"); await again.click(); await delay(2500); continue; }
            const unsure = pending.find(e => /전달됐는지/.test(e));
            if (unsure && left > 0) { const text = unsure.split("\n")[0]; if (reached(name,text)) { t.note(`${tag} ${name}: "${text}" reached the model, but the page is not sure`); left--; await press("지우기",name); await delay(800); continue; } }
            for (const words of ["보내기","다시 보내기"]) if (left > 0 && await side().locator(".talk-own").getByRole("button",{name:words,exact:true}).first().isVisible()) { left--; await press(words,name); await delay(1500); break; }
            if (now() > until2) { await look("stuck-" + name,{print:true}); const from = page.getByRole("button",{name:"터미널로 보기"}); if (await from.isVisible()) { await from.click(); await delay(1000); console.log(await t.screen(page)); } throw new Error(`${tag} ${name} does not get on after 60 s: ${tail}`); }
        }
        const text = `${name} 다시 ${tag.split(" ")[0]}`; await say(name,text);
        await until(async () => { const yes = button("허락"); if (await yes.isVisible()) { say1(name + ": a question came only after the new words"); pressed["허락"] = (pressed["허락"] ?? 0) + 1; await yes.click().catch(() => undefined); } return (await entries()).includes("답: " + text); },`${tag} ${name}: an answer to new words`,40000).catch(async error => { await look("no-answer-" + name,{print:true}); throw new Error(error.message + "\n" + (await entries()).slice(-5).join("\n")); });
        say1(`${name}: as found "${first}"; goes on after ${((now() - from) / 1000).toFixed(1)} s`);
        await agrees(name,tag);
    }
    /** The page and the model know the same words, once and in order. */
    async function agrees(name, tag) {
        const said = ledger[name], wrong = [], read = async () => (await entries()).map(e => e.split("\n")[0]), twice = whole => { const all = whole.slice(Math.max(0,whole.lastIndexOf(said[0]))); return all.some((e,i) => (said.includes(e) || e.startsWith("답: ")) && all.indexOf(e) !== i); };
        let shown = await read(); if (twice(shown)) { const from = now(); say1(`${name}: something stands there twice: ${shown.slice(-4).join(" // ")}`); while (twice(shown) && now() - from < 4000) { await delay(100); shown = await read(); } say1(`twice for ${Math.round(now() - from)} ms`); }
        const since = shown.lastIndexOf(said[0]); if (since > 0) shown = shown.slice(since);
        const visible = shown.filter(e => said.includes(e)), more = await side().getByText("더 앞의 대화는 터미널에 있습니다").count();
        const expected = more ? said.slice(-visible.length) : said;
        if (visible.join("\n") !== expected.join("\n")) wrong.push("the page shows\n  " + visible.slice(-12).join("\n  ") + "\nbut said was\n  " + expected.slice(-12).join("\n  "));
        const many = shown.filter((e,i) => e.startsWith("답: ") && shown.indexOf(e) !== i); if (many.length) wrong.push("answers stand there twice: " + many.join(", "));
        const last = (tool(name) === "codex" ? codexTurns : turns).findLast(all => all.includes(said.at(-1))) ?? [], got = last.slice(Math.max(0,last.lastIndexOf(said[0]))).filter(w => said.includes(w));
        if (got.join("\n") !== said.join("\n")) wrong.push("the model knows\n  " + got.slice(-12).join("\n  ") + "\nbut said was\n  " + said.slice(-12).join("\n  "));
        const odd = shown.filter(e => /No response requested|Error|undefined|\[object/.test(e)); if (odd.length) wrong.push("odd words: " + odd.slice(-3).join(" / "));
        if (wrong.length) { await look("ledger-" + name,{print:true}); ledger[name] = [said.at(-1)]; throw new Error(`${tag} ${name}: ` + wrong.join("\n")); }
    }

    // ---- the terminal and Git, in a second tab
    const panel = () => second.locator('[data-panel="git"]'), screen = () => second.locator('[data-panel="session"] .term-screen:not([hidden])');
    let typed = 0, commits = 0, shellUrl;
    async function shell() {
        await second.goto(server.url); await t.session(second,"가게 shop","shell");
        await until(async () => /[$#%>]\s*$/.test((await t.screen(second)).trimEnd()),"a prompt",20000);
        if (!await panel().isVisible()) await second.locator('[data-tool="git"]').click();
        await panel().locator(".git-graph .changes").or(second.getByRole("button",{name:"내용 보기…"})).or(panel().getByText(/^작업 중인 변경/)).first().waitFor();
        shellUrl = new URL(second.url()).hash;
    }
    /** The tab with the shell, opened again with the link of now. */
    const toShell = async () => { await second.goto(server.url + shellUrl); await second.reload(); };
    const line = async () => { const text = "echo n" + ++typed + " >> typed.txt"; await screen().click(); await second.keyboard.type(text); await second.keyboard.press("Enter"); };
    const lines = () => existsSync(join(project,"typed.txt")) ? readFileSync(join(project,"typed.txt"),"utf8").split(/\r?\n/).map(l => l.trim()).filter(Boolean) : [];
    /** Every typed line ran once and in order, and the shell takes another. */
    async function shellGoesOn(tag, lost = false) {
        if (!await screen().isVisible().catch(() => false)) { await toShell(); await delay(2500); }
        const text = (await second.locator('[data-panel="session"]').innerText().catch(() => "")).replace(/\s+/g," ").slice(0,160), ended = !await screen().isVisible() || /종료됨|끝났|끝난|유실|이어가기|다시 열기/.test(text);
        if (ended) { say1("the shell is over, the page says: " + text); say1("asked for " + shellUrl.slice(-36) + ", listed: " + JSON.stringify((await api("sessionList",{project:(await api("projectList")).projects[0].id})).sessions.filter(s => s.refs.runtime === "shell").map(s => [s.id,s.title,s.state,s.restored,s.closed])).slice(0,900)); await look("shell-over",{of:second,print:true}); await shell(); }
        // The last line may stand there without its Enter. The page has to say so, and a person presses it once more.
        await delay(1000); const shownNow = (await t.screen(second)).trimEnd().split("\n").at(-1) ?? "", says = (await second.locator('[data-panel="session"]').innerText()).match(/[^\n]*(?:전달되|입력을 보내지|입력하세요)[^\n]*/)?.[0];
        if (says) say1("the shell's page says: " + says);
        if (/echo n?\d*|[$>] ?[a-z >0-9.]+$/.test(shownNow) && !/[$>]\s*$/.test(shownNow)) { say1("the line stands there: " + shownNow); if (!says) { await look("line-stands",{of:second,print:true}); t.note(tag + ": a typed line stands in the shell without its end, and the page does not say so"); } await screen().click(); await second.keyboard.press("Control+c"); await delay(500); if (!lines().includes("n" + typed)) lost = true; }
        const other = second.getByRole("button",{name:"여기서 입력하기"});
        if (await other.isVisible()) { const from = now(), focus = await second.evaluate(() => document.hasFocus()); await until(async () => !await other.isVisible(),"",70000).then(() => say1(`the shell belonged to another window for ${((now() - from) / 1000).toFixed(1)} s more`),async () => { t.note(`${tag}: the shell says for more than 70 s that another window types, focus ${focus}`); await look("not-mine",{of:second,print:true}); await other.click(); await delay(500); }); }
        const before = typed; await line();
        await until(() => lines().at(-1) === "n" + typed,tag + ": the shell runs a new line",15000).catch(async error => { await look("shell-stuck",{of:second,print:true}); throw new Error(error.message + "\n" + await t.screen(second)); });
        shellUrl = new URL(second.url()).hash || shellUrl;
        const got = lines(), want = Array.from({length:typed},(_,i) => "n" + (i + 1)), missing = want.filter(w => !got.includes(w));
        // A sudden end may come before the shell has read a line. Then it is not there, but never twice.
        writeFileSync(join(project,"typed.txt"),want.join("\n") + "\n");
        if (got.filter(g => !missing.includes(g)).join() !== want.filter(w => !missing.includes(w)).join() || missing.length && !lost) throw new Error(`${tag}: the shell ran ${got.slice(-6)} instead of ${want.slice(-6)}`);
        if (missing.length) say1("the shell did not run line " + missing + " of " + before);
    }
    const message = () => panel().getByPlaceholder(/무엇을 바꿨는지|커밋 메시지/);
    async function commit(words) {
        if (!await panel().isVisible()) { await second.locator('[data-tool="git"]').click(); await delay(2500); } const ask = panel().getByRole("button",{name:"내용 보기…"}); if (await ask.isVisible()) { await ask.click(); await second.locator("dialog[open]").getByRole("button",{name:"허용",exact:true}).click(); await second.locator("dialog[open]").waitFor({state:"detached"}); await delay(1000); }
        if (!await message().isVisible()) await panel().getByText(/^작업 중인 변경/).first().click();
        await message().fill(words); await panel().getByRole("button",{name:/^(커밋|변경 저장|저장)/}).filter({visible:true}).last().click();
    }
    const subjects = () => t.git(project,"log","--format=%s").split("\n");
    let waitingCommit;
    async function beginCommit(seconds) {
        waitingCommit = "값 " + ++commits; writeFileSync(join(project,"slow"),String(seconds)); writeFileSync(join(project,"메뉴.md"),"커피 " + (3000 + commits) + "\n"); t.git(project,"add","메뉴.md"); await delay(2500);
        await commit(waitingCommit); await delay(1500);
    }
    /** The commit stands there once, made by itself or once more by the user. */
    async function commitGoesOn(tag, wait) {
        const words = waitingCommit; if (!words) return; waitingCommit = undefined;
        await until(() => subjects().includes(words),"",wait).catch(() => undefined);
        const alone = subjects().includes(words); say1("the commit was " + (alone ? "made by itself" : "cut off") + "; the panel says: " + (await panel().isVisible() ? await panel().innerText() : "(closed) " + await second.evaluate(() => document.querySelector("[role=alert],.toast,.ui-notice")?.innerText ?? "")).replace(/\s+/g," ").slice(0,260));
        rmSync(join(project,"slow"),{force:true});
        if (!alone) { await commit(words); await until(() => subjects().includes(words),tag + ": the commit, once more",20000).catch(async error => { await look("commit",{of:second,print:true}); throw new Error(error.message + "\n" + (await panel().innerText()).slice(0,900)); }); }
        assert.equal(subjects().filter(s => s === words).length,1); assert.equal(t.git(project,"status","--porcelain"),""); assert(!existsSync(join(project,".git/index.lock")),"no lock of Git");
    }

    // ---- automations
    const api = (action, more = {}) => page.evaluate(async ([action,more]) => (await fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...more})})).json(),[action,more]);
    const runs = async () => (await api("automationRuns",{})).runs ?? [], known = new Set();
    const newRuns = async () => { const all = (await runs()).filter(r => !known.has(r.id)), count = {}; for (const r of all) { known.add(r.id); count[r.name] = (count[r.name] ?? 0) + 1; } return count; };
    const rules = ["매분 적기","날마다 적기","날마다 적기 (놓치면 건너뜀)","시간마다 맡기기"];

    // ---- a round
    const lines2 = [], problems = [];
    let round = 0, off = 0;
    const measure = async () => {
        const rows = await all(), sum = kind => { const of = rows.filter(r => r.kind === kind); return `${of.length}/${of.reduce((n,r) => n + r.memory,0)}MB/${of.reduce((n,r) => n + r.handles,0)}h`; };
        const heap = await page.evaluate(() => Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1048576)).catch(() => "?"), from = now(); await api("projectList").catch(() => undefined);
        return `answer ${Math.round(now() - from)}ms heap ${heap}MB ` + ["server","owner","console","claude","codex","other","browser"].map(k => k + " " + sum(k)).join(" ");
    };
    const each = async (what, body) => { try { await body(); } catch (error) { problems.push(what); throw error; } };
    /** In the middle of everything: a long answer, words that wait, a line in the shell, a commit. */
    async function middle(k, withCommit) {
        if (withCommit) await beginCommit(withCommit);
        await open("사진첩"); await say("사진첩","오래 걸리는 사진 " + k); await delay(300);
        await open("가격표"); await say("가격표",round % 2 ? "가격 " + k : "명령 하나 실행해 줘 " + k); await delay(400);
        await line();
        await open("메뉴판"); await say("메뉴판","오래 걸리는 메뉴 " + k); await until(() => reached("메뉴판","오래 걸리는 메뉴 " + k),"the work reaches Claude",20000); await say("메뉴판","기다리는 말 " + k); if (round % 2 === 0) await say("메뉴판","또 기다리는 말 " + k);
        // The server has them by then. In the other rounds the end comes right after the words.
        await delay(round % 2 ? 400 : 3000);
    }
    async function after(tag, {wait = 15000, lost = false} = {}) {
        for (const name of names) await t.also(`${tag}: ${name} goes on, everything once`,async () => { try { await goOn(name,tag); stuck[name] = 0; } catch (error) {
            // A person begins anew at the second time.
            if (/does not get on|an answer to/.test(error.message) && (stuck[name] = (stuck[name] ?? 0) + 1) > 1) { stuck[name] = 0; t.note(`${tag}: ${name} is given up for a new talk`); await anew(name); } throw error; } });
        await t.also(tag + ": the shell goes on",() => shellGoesOn(tag,lost));
        await t.also(tag + ": the commit",() => commitGoesOn(tag,wait));
        const row = `ROUND ${tag} at ${Math.round(now() / minute)} min: ${await measure()}`; console.log(row); lines2.push(row);
    }
    const connected = async from => { const sign = page.getByText(/연결 끊김|다시 연결하는 중|서버를 찾을 수 없|CCC 서버가 꺼/).first(); const seen = await sign.isVisible(); if (seen) say1("the page says: " + (await sign.innerText()).replace(/\s+/g," ").slice(0,160));
        await until(async () => !await sign.isVisible() && (await page.evaluate(() => fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:'{"action":"projectList"}'}).then(r => r.ok,() => false))),"the page is connected",45000); say1(`connected ${((now() - from) / 1000).toFixed(1)} s after it`); };

    /** A page can keep the old time for up to a minute after the clock was set. `hasty`: the user goes on in that minute. */
    async function settledClock(hasty) {
        if (!windows) return;
        const of = async () => Math.round((await page.evaluate(() => Date.now()) - real()) / 1000), from = now(), first = await of();
        if (hasty) return say1(`the time in the page is ${first} s off, and the user goes on`);
        await until(async () => Math.abs(await of()) < 2,"the time of the page is right",90000); say1(`the time in the page was ${first} s off, right after ${Math.round((now() - from) / 1000)} s`);
    }
    const stuck = {};
    /** The old talk keeps its place in the list under another name. */
    async function anew(name) {
        await open(name); const more = side().getByRole("button",{name:/메뉴|더보기/}).last(); say1("the talk's own menu: " + await more.isVisible());
        for (const s of (await api("sessionList",{project:(await api("projectList")).projects[0].id})).sessions.filter(s => s.title === name)) await api("sessionRename",{project:s.project,session:s.id,title:name + " (전)"}).then(a => say1(JSON.stringify(a).slice(0,200)));
        await goTo(); await t.session(page,"가게 shop",tool(name)); const words = page.locator(".term").getByLabel("세션에 할 말"); await words.waitFor(); ledger[name] = [name]; await words.click(); await page.keyboard.insertText(name); await page.keyboard.press("Enter"); await page.getByRole("log",{name:"대화"}).getByText("답: " + name,{exact:true}).waitFor(); await goTo();
    }
    /** `first`: who wakes first. */
    async function sleep(seconds, hours, {first = "together", hasty = false, typing = false, cut = true, commit: withCommit = 0, gap = 4000} = {}) {
        const tag = `r${++round} sleep ${seconds}s +${hours}h ${first} first${cut ? ", cut" : ""}`; console.log("\n--- " + tag);
        await t.also(tag + ": work begins",() => middle("r" + round,withCommit));
        await newRuns().catch(String); const port = Number(new URL(server.url).port), rows = await all(), of = kinds => rows.filter(r => kinds.includes(r.kind)).map(r => r.pid), everything = [...rows.map(r => r.pid),...windows ? [] : [server.terminal.pid]];
        await hold(everything,true);
        try {
            await delay(1000);
            if (cut) { if (windows) say1("connections: " + await order("cut " + port)); t.models.claude.offline(true); t.models.codex.away(true); }
            await delay(seconds * 1000 / 2); if (hours) { await clock(hours); off = hours; } await delay(seconds * 1000 / 2);
            t.models.claude.offline(false); t.models.codex.away(false);
            const early = {page:["browser"],server:["server"],owner:["owner","console"],cli:["claude","codex"],together:[]}[first];
            if (first === "server last") { await hold(rows.filter(r => r.kind !== "server").map(r => r.pid),false); await delay(gap); }
            else if (early.length) { await hold(of(early),false); if (typing) { await delay(1500); await say("메뉴판","자는 동안 한 말 r" + round); await line(); await delay(1500); await look("typed-asleep",{print:printed < 8}); say1("typed while the rest sleeps: " + (await entries()).slice(-2).join(" // ").replace(/\s+/g," ")); } await delay(gap); }
        } finally { await hold(first === "server last" ? of(["server"]) : first === "together" ? everything : rows.filter(r => !({page:["browser"],server:["server"],owner:["owner","console"],cli:["claude","codex"]}[first]).includes(r.kind)).map(r => r.pid),false); if (!windows) await hold([server.terminal.pid],false); }
        const woke = now(); await delay(1500); say1("on waking: " + await signs()); await look("woke",{print:round < 5});
        await t.also(tag + ": the page is connected again",() => connected(woke));
        await delay(Math.max(0,20000 - (now() - woke)));
        await t.also(tag + ": automations do not come all at once",async () => { const count = await newRuns(); say1("started within 20 s of waking: " + JSON.stringify(count)); assert(Object.values(count).every(n => n <= 2),JSON.stringify(count)); });
        await after(tag);
        if (off) { console.log("--- the clock is right again"); await clock(0); off = 0; const from = now(); await delay(3000); await settledClock(hasty); await t.also(tag + ": connected after the clock is right again",() => connected(from)); await newRuns(); }
    }
    /** Nothing keeps the files of CCC and of its state. */
    async function filesFree(tag) {
        await t.also(tag + ": nothing stays and no file is held",async () => {
            await delay(3000); const left = (await all()).filter(r => r.kind !== "browser" || !context); if (left.length) say1("left: " + left.map(r => r.kind + " " + r.name + " " + r.command.slice(0,120)).join("\n       "));
            if (windows) for (const path of [join(process.env.DAILY_CCC,"node_modules/claude-code-container"),join(t.home,".ccc")]) if (existsSync(path)) { renameSync(path,path + "-x"); renameSync(path + "-x",path); } else say1("no " + path);
            assert.equal(left.length,0,left.length + " programs stay");
        });
    }
    async function sudden(what, {withCommit = 0} = {}) {
        const tag = `r${++round} end of ${what}`; console.log("\n--- " + tag);
        await t.also(tag + ": work begins",() => middle("r" + round,withCommit));
        const rows = await all(), of = (...kinds) => rows.filter(r => kinds.includes(r.kind)).map(r => r.pid), lost = true, from = now();
        const again = async () => { const took = await serve(); say1("CCC starts again in " + (took / 1000).toFixed(1) + " s"); };
        if (what === "server") { await end(of("server")); await delay(3000); await look("server-gone",{print:round < 12}); say1("without a server: " + await signs()); server.terminal.close(); await t.step(tag + ": CCC starts again",again); }
        else if (what === "owner") { await end(of("owner")); await delay(6000); await look("owner-gone",{print:round < 12}); say1("without the terminals: " + await signs()); const left = (await all()).filter(r => rows.some(o => o.pid === r.pid) && ["claude","codex","console"].includes(r.kind)); say1("of the old sessions still run: " + (left.map(r => r.kind + " " + r.pid).join(", ") || "none")); }
        else if (what === "cli") { const one = rows.filter(r => r.kind === "claude"); await end(one.map(r => r.pid)); await delay(3000); await look("cli-gone",{print:round < 12}); say1("all " + one.length + " Claudes ended: " + await signs()); }
        else if (what === "console") { const one = rows.filter(r => /openconsole/i.test(r.name) || r.kind === "console"); say1(one.length + " consoles"); if (one.length) await end([one[Math.floor(one.length / 2)].pid]); await delay(4000); await look("console-gone",{print:round < 12}); say1("one console ended: " + await signs()); }
        else if (what === "browser") { await end(of("browser")); await context.close().catch(() => undefined); context = undefined; await delay(1500); await browse(); await goTo(); await toShell(); }
        else {
            if (what === "windows closed") { server.terminal.hangUp(); await context.close().catch(() => undefined); context = undefined; await delay(5000); const left = await all(); say1("5 s after the windows closed run: " + left.map(r => r.kind).join(" ")); await end(left.map(r => r.pid)); }
            else { await end(rows.map(r => r.pid)); await context.close().catch(() => undefined); context = undefined; server.terminal.close(); }
            await filesFree(tag);
            if (what === "everything thrice") for (const wait of [2500,6000]) { const took = await serve(); await browse(); await goTo().catch(e => say1("not open yet: " + e.message.split("\n")[0])); await delay(wait); const now2 = await all(); say1(`up for ${wait} ms after ${Math.round(took)} ms: ` + now2.map(r => r.kind).join(" ")); await end(now2.map(r => r.pid)); await context.close().catch(() => undefined); context = undefined; server.terminal.close(); await filesFree(tag); }
            if (round % 3 === 0) { await clock(5); off = 5; }
            await t.step(tag + ": CCC starts again",again); await browse(); await goTo(); await toShell(); await delay(2500); await look("again",{print:round < 16}); say1("after the start: " + await signs());
        }
        await t.also(tag + ": the page is connected",() => connected(from));
        await delay(3000);
        await after(tag,{wait:["server","browser","cli","owner","console"].includes(what) ? 32000 : 500,lost});
        const count = await newRuns(); say1("automations since: " + JSON.stringify(count));
        const twins = (await all()).filter(r => r.kind === "claude").length; say1("Claude runs " + twins + " times");
        if (off) { await clock(0); off = 0; await delay(3000); }
    }

    await t.step("CCC, a browser, three talks and a shell",async () => {
        await serve(); await browse(); await page.goto(server.url);
        for (const name of names) { await t.session(page,"가게 shop",tool(name)); const words = page.locator(".term").getByLabel("세션에 할 말"); await words.waitFor(); ledger[name].push(name); await words.click(); await page.keyboard.insertText(name); await page.keyboard.press("Enter"); await page.getByRole("log",{name:"대화"}).getByText("답: " + name).waitFor(); }
        await goTo(); for (const name of names) { await open(name); await agrees(name,"start"); } await shell(); await line(); await look("shell",{of:second,print:true});
    });
    await t.step("automations are on",async () => {
        const zone = "Asia/Seoul", id = (await api("projectList")).projects[0].id, note = [{id:"a",type:"transform",title:"적기",input:{x:1}}], days = [0,1,2,3,4,5,6];
        // In three hours, so that every longer sleep misses it.
        const time = new Date(Date.now() + 3 * hour).toLocaleTimeString("en-GB",{timeZone:zone,hour:"2-digit",minute:"2-digit"});
        for (const [name,settings,steps] of [[rules[0],{zone,every:1,missed:"once"},note],[rules[1],{zone,time,days,missed:"once"},note],[rules[2],{zone,time,days,missed:"skip"},note],
            [rules[3],{zone,every:60,missed:"once"},[{id:"s",type:"session.delegate",title:"맡기기",input:{runtime:"claude",environment:"local",prompt:"창고를 봐 줘"}}]]]) {
            const made = await api("automationCreate",{requestId:crypto.randomUUID(),name,project:id,draft:{trigger:{type:"schedule",settings},limit:1,steps}});
            const rule = made.rule ?? made, revision = rule.revision; await api("projectTrust",{project:id,trusted:true}); let on = await api("automationActivate",{rule:rule.id,revision});
            if (on.error?.steps ?? on.steps) { await api("automationReview",{rule:rule.id,hashes:(on.error?.steps ?? on.steps).map(s => s.hash)}); on = await api("automationActivate",{rule:rule.id,revision}); } else if (JSON.stringify(on).includes("hash") && !JSON.stringify(on).includes('"enabled":true')) say1(JSON.stringify(on).slice(0,600));
            if (on.error || on.code) t.note(name + " is not on: " + JSON.stringify(on).slice(0,700));
        }
        say1(JSON.stringify((await api("automationList")).rules.map(r => [r.name,r.enabled])));
    });
    console.log(lines2[0] = "ROUND 0: " + await measure());
    const plan = [
        () => sleep(20,8,{first:"page",commit:9}), () => sudden("server",{withCommit:30}), () => sleep(45,3,{first:"server"}), () => sudden("everything",{withCommit:30}), () => sleep(90,30,{first:"owner",cut:false}), () => sudden("owner"),
        () => sleep(8,0,{first:"cli",commit:9}), () => sudden("cli"), () => sleep(150,9,{first:"together"}), () => sudden("console"), () => sleep(200,25,{first:"owner"}), () => sleep(30,5,{first:"server last",gap:12000}), () => sudden("windows closed",{withCommit:30}),
        () => sleep(60,72,{first:"page",gap:15000,typing:true,commit:9}), () => sudden("everything thrice",{withCommit:30}), () => sleep(420,12,{first:"cli",hasty:true}), () => sudden("owner"), () => sleep(20,2,{first:"page",gap:9000,typing:true}), () => sudden("browser",{withCommit:30}), () => sleep(5,1), () => sudden("everything"),
    ];
    /** The page keeps the time of before the clock was set back, as Chromium does on Windows for up to a minute. */
    const late = async () => { await page.evaluate(by => { const real = Date.now; Date.now = () => real() + by; setTimeout(() => { Date.now = real; },50_000); },9 * hour); await sudden("owner"); };
    const chosen = process.env.MANY_ONLY ? process.env.MANY_ONLY.split(",").map(n => ({late,hasty:() => sleep(30,9,{hasty:true}),owner:() => sudden("owner"),console:() => sudden("console"),cli:() => sudden("cli"),server:() => sudden("server")})[n] ?? plan[n]) : plan;
    for (let i = 0, longest = 0; now() < minutes * minute - longest && (process.env.MANY_ONLY ? i < chosen.length : true); i++) {
        const from = now();
        try { await chosen[i % chosen.length](); } catch (error) {
            console.log("ROUND BROKE " + round + ": " + error.stack); t.problems.push("round " + round + " broke: " + error.message);
            // A person who does not get on starts the computer again.
            await hold((await all()).map(r => r.pid),false); await clock(0); off = 0; t.models.claude.offline(false); t.models.codex.away(false);
            await look("broke",{print:true}).catch(() => undefined);
            for (let left = 3; ; ) try { await context?.close().catch(() => undefined); await t.crash(); await delay(1000); await serve(); await browse(); await goTo(); await shell(); break; } catch (error) { if (!--left) throw error; say1("starting again failed: " + error.message.split("\n")[0]); }
            waitingCommit = undefined; rmSync(join(project,"slow"),{force:true}); rmSync(join(project,".git/index.lock"),{force:true}); t.git(project,"commit","-q","--allow-empty","-am","정리");
        }
        longest = Math.max(longest,now() - from);
    }
    await clock(0);
    await t.step("the server ends with Ctrl+C, and nothing of the sessions is lost",async () => { await server.stop(); say1("after the end run: " + (await all()).map(r => r.kind).join(" ")); });
    await context.close(); context = undefined;
    await end((await all()).map(r => r.pid)); await filesFree("at the end");
    console.log("\nOverview\n" + lines2.join("\n") + "\npressed " + JSON.stringify(pressed) + "\nsaid " + JSON.stringify(Object.fromEntries(names.map(n => [n,ledger[n].length]))) + ", lines " + typed + ", commits " + commits);
    const log = join(t.home,".ccc/server/server.log"); for (const file of [log,join(t.home,".ccc/server/pty/owner.log")]) if (existsSync(file)) console.log(dirname(file).split(/[\\/]/).at(-1) + " log:\n" + readFileSync(file,"utf8").slice(-6000).replace(/(127\.0\.0\.1:\d+\/)[a-f0-9]{48}/g,"$1…"));
},{claude,codex});
