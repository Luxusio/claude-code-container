// G57: CCC in use for hours, with one trouble after the other: sleep with and without a clock that goes on, connections that are cut, the server started
// again in order while something works, and killed programs. After every round everything that was said stands once and in order, and what CCC needs stays.
//   DAILY_LONG  minutes of the rounds. DAILY_CLOCK=1: sets the clock of this computer forward in the last quarter (only on a machine of GitHub).
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { alive, delay, task, until } from "./kit.mjs";
import { answers, reports } from "./delegating.mjs";

const kit = createRequire(import.meta.url), { pickFrom } = kit("../real-tests/pick.cjs"), pty = kit("node-pty"), {sessions,show} = kit("../real-tests/page-moves.cjs");
const mac = process.platform === "darwin", minutes = Number(process.env.DAILY_LONG ?? 3), shim = process.env.DAILY_CLOCK === "server", clock = shim || process.env.DAILY_CLOCK === "1" && mac;
const wall = Date.now(), steady = () => performance.now(), right = () => wall + steady() - started, started = steady();
const secs = () => Math.round((steady() - started) / 1000), log = text => console.log(`[${secs()} s] ${text}`);
const rowsOf = () => execFileSync("ps",["-axo","pid=,ppid=,rss=,time=,command="],{encoding:"utf8",maxBuffer:32 * 2 ** 20}).trim().split("\n").map(l => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l)).filter(Boolean).map(m => ({pid:+m[1],ppid:+m[2],mb:+m[3] / 1024,cpu:m[4].split(/[:-]/).reduce((n,x) => n * 60 + Number(x),0),command:m[5]}));
const below = (rows, roots) => { const all = [...roots]; for (const id of all) all.push(...rows.filter(r => r.ppid === id && !all.includes(r.pid)).map(r => r.pid)); return all; };
const files = path => { let n = 0, size = 0; for (const e of readdirSync(path,{recursive:true,withFileTypes:true})) if (e.isFile()) { n++; try { size += statSync(join(e.parentPath,e.name)).size; } catch { /* gone */ } } return [n,Math.round(size / 1024)]; };
const handles = pid => { try { return mac ? execFileSync("lsof",["-nP","-p",String(pid)],{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim().split("\n").length : readdirSync(`/proc/${pid}/fd`).length; } catch { return -1; } };
/** Forward by so many hours, and back to what is right with 0. */
let ahead = 0, offset = "";
function setClock(hours) {
    ahead = hours && ahead + hours;
    if (shim) { writeFileSync(offset,String(ahead * 3600000)); return log("the clock of CCC is " + ahead + " h ahead"); }
    const d = new Date(right() + ahead * 3600000), two = n => String(n).padStart(2,"0");
    execFileSync("sudo",["-n","date","-u",two(d.getUTCMonth() + 1) + two(d.getUTCDate()) + two(d.getUTCHours()) + two(d.getUTCMinutes()) + d.getUTCFullYear() + "." + two(d.getUTCSeconds())],{stdio:"ignore"});
    log("the clock says " + new Date().toISOString() + ", " + ahead + " h ahead");
}

await task("G57","몇 시간을 문제 속에서 쓰기",async t => {
    t.env.CCC_AUTOMATION = "1";
    if (!mac) t.env.LANG = "C.UTF-8"; const zsh = [t.env.SHELL,"/usr/bin/zsh"].find(s => s?.endsWith("zsh") && existsSync(s)); if (zsh) t.env.SHELL = zsh;
    // As a Mac hands on names that a person made in the Finder of an older system: syllables apart.
    const apart = "그림 폴더".normalize("NFD"), shop = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), art = t.folder(apart,{git:true,files:{["사과 그림.md".normalize("NFD")]:"# 그림\n"}});
    const names = {shop:"가게 shop",art:apart};
    writeFileSync(join(shop,".git/info/exclude"),"typed.txt\nbare.txt\nkept.txt\n");
    t.settleClaude(shop,art,art.normalize("NFC")); t.settleCodex(shop,art,...art === art.normalize("NFC") ? [] : [art.normalize("NFC")]);
    if (shim) { offset = join(t.home,"offset"); writeFileSync(offset,"0"); writeFileSync(join(t.home,"clock.cjs"),`const { readFileSync } = require("node:fs"), Real = Date; let read = 0, by = 0;
const now = () => { const at = Real.now(); if (Math.abs(at - read) > 200) { read = at; by = Number(readFileSync(${JSON.stringify(offset)},"utf8")) || 0; } return at + by; };
globalThis.Date = class Date extends Real { constructor(...a) { if (a.length) super(...a); else super(now()); } static now() { return now(); } };`); t.env.NODE_OPTIONS = "--require=" + join(t.home,"clock.cjs"); }
    let server = await t.serve(shop);
    const {open,context} = await t.browser();
    let page = await open(server.url), tools = await context.newCDPSession(page);
    const inputs = [];
    page.on("response",async r => { if (r.url().endsWith("/api")) { const sent = r.request().postData() ?? ""; if (/"action":"(sessionInput|sessionClaim|sessionStart)"/.test(sent)) { const at = steady(), {action,data,lease,sequence} = JSON.parse(sent); inputs.push({at,action,data,lease,sequence,status:r.status(),said:(await r.text().catch(String)).slice(0,120)}); } } });
    const ask = async (action, more = {}) => page.evaluate(async ([action,more]) => (await fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...more})})).json(),[action,more]);
    await ask("projectOpen",{path:art});
    await page.locator(".tree .project").nth(1).waitFor();
    names.art = (await page.locator(".tree .project").allInnerTexts()).find(s => !s.includes("shop")).split("\n")[0].trim(); log("projects: " + (await page.locator(".tree .project").allInnerTexts()).map(s => JSON.stringify(s.trim())).join(", "));
    // `said`: {words, cut?, again?}. The ledger of each talk, in order.
    const talks = {codexA:{tool:"codex",of:"shop",said:[]},codexB:{tool:"codex",of:"art",said:[]},claudeA:{tool:"claude",of:"shop",said:[]},claudeB:{tool:"claude",of:"art",said:[]}};
    const main = {said:[]}, commits = [], delegated = []; let round = 0, count = 0, waits = [], lost = [], opened = 0;
    const project = of => page.locator(".tree .project").filter({hasText:names[of]}).first();
    const logOf = () => page.getByRole("log",{name:"대화"}).filter({visible:true}).last(), field = () => page.getByLabel("세션에 할 말").filter({visible:true}).last();
    const side = () => page.getByRole("complementary",{name:"스레드"});
    const plain = s => s.normalize("NFC").trim();
    async function bubbles() { return (await logOf().evaluate(e => [...e.querySelectorAll(".talk-bubble,.talk-answer")].map(b => [b.classList.contains("talk-bubble") ? "U" : "A",b.innerText]))).map(([k,s]) => [k,plain(s)]); }
    async function find(talk) {
        await project(talk.of).click();
        const back = side().getByRole("button",{name:"스레드 목록"}), narrow = page.locator("[data-action=threads]").filter({visible:true}), row = side().locator(".thread-list").getByText(new RegExp("^\\s*(" + [talk.said[0].words,plain(talk.said[0].words)].join("|") + ")\\s*$")).first();
        await until(async () => await back.isVisible() || await row.isVisible() || await narrow.isVisible(),"the threads of the project",15000);
        if (await narrow.isVisible() && !await row.isVisible()) await narrow.click();
        await until(async () => await back.isVisible() || await row.isVisible(),"the list of threads",15000);
        if (await back.isVisible()) await back.click();
        await row.click(); await field().waitFor();
    }
    const put = async words => { await field().click(); await page.keyboard.insertText(words); await page.keyboard.press("Enter"); };
    /** Says something and waits for the answer. */
    async function say(talk, text = `${++count}번째 말, 라운드 ${round}`, isOpen = false) {
        if (!isOpen) await find(talk);
        const words = text, from = steady(); talk.said.push({words}); await put(words);
        const again = logOf().getByRole("button",{name:"다시 보내기"}), mine = logOf().locator(".talk-answer").getByText("답: " + words.slice(0,57),{exact:true});
        await until(async () => await mine.isVisible() || await again.isVisible(),"an answer to " + words + " in " + talk.tool,45000);
        if (await again.isVisible()) { log(`not taken ${Math.round(steady() - from)} ms after it was said`); t.note("round " + round + ", " + talk.tool + ": " + (await logOf().innerText()).split("\n").slice(-4).join(" / ")); await delay(3000); if (await again.isVisible()) await again.click(); }
        await mine.waitFor({timeout:30000}); const ms = Math.round(steady() - from); waits.push(ms); return ms;
    }
    const given = (tool, words) => t.said[tool].filter(s => plain((tool === "claude" ? s.raw.at(-1) : s) ?? "").split("\n").at(-1) === plain(words)).length;
    /** Everything that was said stands there once and in order, and reached the model once. */
    async function whole(name) {
        const talk = talks[name]; await find(talk); const wanted = talk.said.map(s => plain(s.words));
        let shown;
        await until(async () => { shown = await bubbles(); return shown.some(([k,s]) => k === "U" && s === wanted.at(-1)); },name + " shows its last words",15000);
        await delay(700); shown = await bubbles();
        const users = shown.filter(([k]) => k === "U").map(([,s]) => s), tail = wanted.slice(-users.length);
        if (users.length < wanted.length) t.note(`${name} shows ${users.length} of ${wanted.length} words, the rest is folded away: ${/더 앞의 대화/.test(await logOf().innerText())}`);
        assert.deepEqual(users,tail,name + ": the words in order");
        for (const s of talk.said.slice(-users.length)) if (!s.cut) assert.equal(shown.filter(([k,x]) => k === "A" && x === "답: " + plain(s.words).slice(0,57)).length,1,name + ": one answer to " + s.words);
        for (const s of talk.said) { const n = given(talk.tool,s.words); assert(s.again ? n >= 1 : s.cut ? n <= 1 : n === 1,`${name}: the model got ${n} times: ${s.words}`); }
        const end = (await logOf().innerText()).split("\n").slice(-5).join(" / "); if (/보내는 중|보내지 못했|전달되지|확인하지 못/.test(end)) throw new Error(name + " ends with: " + end);
    }
    const stage = () => page.locator('[data-panel="session"] .term-screen:not([hidden])').filter({visible:true});
    /** A new shell, and a line that is typed so long after it is there. Tells how it went. */
    async function freshShell(wait, how = "keys") {
        inputs.length = 0; const n = ++opened, file = join(shop,"typed.txt"), from = steady();
        const was = page.url(); await t.session(page,names.shop,"shell"); await until(() => page.url() !== was,"the page of the new shell"); await stage().waitFor(); const there = steady(); await stage().click(); await delay(wait);
        const at = steady(); await page.keyboard.type(`echo n${n} >> typed.txt`,{delay:how === "slow" ? 40 : 0}); await page.keyboard.press("Enter"); const typed = steady();
        const has = () => existsSync(file) && readFileSync(file,"utf8").split("\n").filter(l => l === "n" + n).length;
        const fine = await until(has,"typed",6000).catch(() => false);
        if (!fine || fine > 1) {
            lost.push({n,wait,fine}); const id = new URL(page.url()).hash.split("/")[2];
            log(`TYPED ${fine ? "TWICE" : "LOST"}: shell ${n}, wait ${wait} ms, ${how}; screen after ${Math.round(there - from)} ms, typed from ${Math.round(at - from)} to ${Math.round(typed - from)} ms`);
            log("  requests: " + JSON.stringify(inputs.map(i => ({...i,at:Math.round(i.at - from)}))));
            log("  screen: " + JSON.stringify(await t.screen(page)));
            const project = (await ask("projectList")).projects[0].id, raw = await ask("sessionRead",{project,id,client:crypto.randomUUID(),after:0}).catch(String);
            log("  output: " + JSON.stringify(raw).slice(0,2500)); await t.picture(page,"failed-typed-" + n);
        }
        if (!fine) { await stage().click(); await page.keyboard.type(`echo n${n} >> typed.txt`); await page.keyboard.press("Enter"); log("  typed again: " + await until(has,"typed",6000).catch(String)); }
        await page.keyboard.type("exit"); await page.keyboard.press("Enter");
        return fine;
    }
    /** The same with the bare shell of this computer: what the system itself does. */
    async function bareShell(wait, args) {
        const file = join(shop,"bare.txt"), n = "b" + ++opened, child = pty.spawn(zsh,args,{cwd:shop,env:t.env,cols:120,rows:30,name:"xterm-256color"}); let out = "";
        child.onData(d => { out += d; }); await delay(wait); child.write(`echo ${n} >> bare.txt`); await delay(5); child.write("\r");
        const fine = await until(() => existsSync(file) && readFileSync(file,"utf8").includes(n + "\n"),"bare",6000).catch(() => false);
        if (!fine) log(`BARE LOST: ${args}, ${wait} ms: ${JSON.stringify(out.slice(0,1500))}`); try { child.kill("SIGKILL"); } catch { /* ended */ } return !!fine;
    }
    /** One shell that stays open all the time, and gets a line in each round, with Korean as a keyboard composes it. */
    let kept, keptLines = [];
    async function keptShell() {
        const list = await sessions(page), it = list.find(s => s.id === kept);
        if (it?.state !== "running") {
            if (kept) { log("the kept shell is now: " + JSON.stringify({state:it?.state,restored:it?.restored,closed:it?.closed})); }
            await t.session(page,names.shop,"shell"); await t.sees(page,/[$%] *$/m); kept = new URL(page.url()).hash.split("/")[2];
        } else await show(page,kept);
        await stage().waitFor(); await stage().click(); const from = steady(), line = `r${round} 안녕`; keptLines.push(line);
        await page.keyboard.type(`echo r${round} `); for (const parts of [["ㅇ","아","안"],["ㄴ","녀","녕"]]) { for (const text of parts) { await tools.send("Input.imeSetComposition",{text,selectionStart:1,selectionEnd:1}); await delay(30); } await tools.send("Input.insertText",{text:parts.at(-1)}); await delay(30); }
        await page.keyboard.type(" >> kept.txt"); await page.keyboard.press("Enter"); const file = join(shop,"kept.txt");
        await until(() => existsSync(file) && readFileSync(file,"utf8").split("\n").includes(line),"the kept shell runs " + line,8000); log(`the kept shell took its line in ${Math.round(steady() - from)} ms`);
        assert.deepEqual(readFileSync(file,"utf8").trim().split("\n"),keptLines,"each line of the kept shell once");
    }
    const pidOf = found => found?.identity?.pid ?? found?.pid;
    const everything = withBrowser => { const rows = rowsOf(), own = below(rows,[process.pid,...[pidOf(t.owner()),pidOf(t.server())].filter(Boolean),...t.running().map(r => r.pid)]), chrome = r => /chrom/i.test(r.command) && /user-data-dir|playwright|--type=/.test(r.command); return rows.filter(r => own.includes(r.pid) && r.pid !== process.pid && !/^(\S*\/)?ps /.test(r.command) && (withBrowser || !chrome(r))); };
    /** Lets everything sleep. `then`: what happens meanwhile outside. */
    async function sleep(ms, {browser = true,then} = {}) {
        // The shell in which the server was started must not see that its program stands still: it would take the terminal back, which no sleep does.
        const held = everything(browser).sort((a,b) => (b.pid === server.terminal.pid) - (a.pid === server.terminal.pid)).map(r => r.pid);
        for (const pid of held) try { process.kill(pid,"SIGSTOP"); } catch { /* ended */ }
        try { await then?.(); await delay(ms); } finally { for (const pid of held.reverse()) try { process.kill(pid,"SIGCONT"); } catch { /* ended */ } }
        log(`${held.length} programs slept for ${Math.round(ms / 1000)} s`); return steady();
    }
    const back = async () => { await page.getByText(/연결 끊김|다시 연결하는 중/).first().waitFor({state:"hidden",timeout:30000}); };
    const press = (where, name) => where.getByRole("button",{name,exact:true}).first().click();
    const rules = [["매분 점검",1],["매시 점검",60],["세 시간 점검",180]];
    const runsOf = async name => (await ask("automationRuns",{})).runs.filter(r => r.name === name);
    async function bring(name, every) {
        const auto = page.locator(".auto-main"), list = async () => { await page.getByText("홈",{exact:true}).first().click(); await page.locator("[data-part=plan]").hover(); await press(page,"모두 보기"); };
        await list(); if (!(await ask("automationList")).rules.length) { await press(page,"빈 자동화로 직접 만들기"); await press(page,"← 자동화 목록"); }
        await press(page,"가져오기"); await page.getByLabel("가져올 내용").fill(JSON.stringify({trigger:{type:"schedule",settings:{zone:"Asia/Seoul",every,missed:"once"}},limit:3,steps:[{id:"a",type:"transform",title:"적기",input:{x:1}}]}));
        await press(page,"열기"); await auto.getByLabel("자동화 이름").fill(name);
        const crew = auto.locator("[data-block=crew]");
        if (await crew.getByText("프로젝트를 고르세요").count()) { await crew.locator(".auto-face").click(); await pickFrom(crew.getByLabel("프로젝트",{exact:true}),(await ask("projectList")).projects[0].id); await press(auto,"확인"); }
        await press(auto,"켜기"); const agree = page.locator("dialog[open]").last().getByRole("button",{name:"허용하고 계속"});
        await until(async () => await agree.isVisible() ? (await agree.click(),false) : (await ask("automationList")).rules.find(r => r.name === name)?.enabled,name + " is on");
    }
    const mainBox = () => page.getByLabel("메인 대화",{exact:true}).first();
    async function delegate(title) {
        await project("shop").click(); const box = mainBox(), words = "맡겨: " + title; await box.getByRole("textbox").first().click(); await page.keyboard.insertText(words); await page.keyboard.press("Enter"); main.said.push(words); delegated.push(title);
        const here = page.getByRole("button",{name:"이 컴퓨터에서 실행"}); if (delegated.length === 1) await here.click({timeout:15000}).catch(() => t.note("nobody asked where to run"));
    }
    const reported = async () => {
        try { await until(() => reports.length >= delegated.length,"the report of the thread",60000); } catch (error) { log("main says: " + (await mainBox().innerText().catch(String)).split("\n").slice(-8).join(" / ")); delegated.length = reports.length; throw error; }
        // A project takes eight running sessions, so the user closes what is done.
        const title = delegated.at(-1); await delay(1500);
        for (const s of (await sessions(page)).filter(s => s.state === "running" && s.title === title)) { const it = {project:s.project,id:s.id,client:crypto.randomUUID()}; await ask("sessionClaim",it); await ask("sessionStop",it); }
    };
    async function commit() {
        const name = `${round}.md`, words = "커밋 " + round; writeFileSync(join(shop,name),"# " + round + "\n"); await project("shop").click();
        const panel = page.locator('[data-panel="git"]'); if (!await panel.isVisible()) await page.getByRole("button",{name:"변경"}).first().click();
        await panel.getByRole("button",{name:"Git 전체 보기"}).click(); await panel.getByText(/^작업 중인 변경/).first().click(); await panel.getByText(name,{exact:true}).first().waitFor();
        await panel.getByRole("button",{name:"모두 스테이징"}).click(); await panel.getByPlaceholder("커밋 메시지").fill(words); await panel.getByRole("button",{name:/파일 \d+개 커밋/}).click();
        await until(() => t.git(shop,"log","-1","--format=%s") === words,"the commit",20000); commits.unshift(words);
        await panel.getByRole("button",{name:"간단히"}).click(); const close = page.getByRole("button",{name:"변경 닫기"}); if (await close.isVisible()) await close.click();
    }
    async function restart(how) {
        const from = steady(); await how(); server = await t.serve(shop); const up = steady();
        const now = new URL(page.url()); if (!server.url.startsWith(now.origin)) { t.note("another address after the start"); await page.goto(server.url); }
        await back(); log(`CCC is back: address after ${Math.round(up - from)} ms, page after ${Math.round(steady() - up)} ms more`);
    }
    const long = () => `오래 걸리는 ${++count}번째 일`;
    /** Work that is under way when the trouble comes. */
    async function working(talk, how = {}) { const words = long(); await find(talk); talk.said.push({words,...how}); await put(words); await until(() => given(talk.tool,words) >= 1,"the model gets " + words,20000); return words; }
    const ended = async (talk, words) => { await find(talk); await logOf().locator(".talk-answer").getByText("답: " + words,{exact:true}).waitFor({timeout:60000}); };
    const answer = async (talk, words) => { const from = steady(); await ended(talk,words); log(`answered ${Math.round(steady() - from)} ms after`); };
    const {claudeA,claudeB,codexA,codexB} = talks;
    const troubles = {
        "short sleep":async () => { const a = await working(claudeA), b = await working(codexB); await sleep(15000); await back(); await answer(codexB,b); await answer(claudeA,a); },
        "sleep, typed after waking at once":async () => { await find(codexA); await sleep(60000); log("codex, first answer after waking: " + await say(codexA,undefined,true) + " ms"); await find(claudeB); await sleep(60000); log("claude, first answer after waking: " + await say(claudeB,undefined,true) + " ms"); await find(codexB); await sleep(20000); log("codex, first answer after waking: " + await say(codexB,undefined,true) + " ms"); },
        "restart while both work and a thread works":async () => { await delegate("오래 걸리는 정리 " + round); await until(() => t.said.claude.some(s => s.text.includes("할 일: 오래 걸리는 정리 " + round)),"the thread has its work",30000); const a = await working(claudeB), b = await working(codexA); await restart(() => server.stop()); await answer(claudeB,a); await answer(codexA,b); await reported(); },
        "sleep with connections cut":async () => {
            const a = await working(claudeB,{again:true}), b = await working(codexA,{again:true}); await context.setOffline(true); t.models.claude.offline(true); t.models.codex.away(true);
            await sleep(minutes > 20 ? 120000 : 20000); await delay(3000); t.models.claude.offline(false); t.models.codex.away(false); await context.setOffline(false); await back(); await answer(claudeB,a); await answer(codexA,b); },
        "server killed":async () => { const a = await working(claudeA), b = await working(codexB); await restart(async () => { process.kill(pidOf(t.server()),"SIGKILL"); await until(() => !alive(pidOf(t.server())),"it is gone"); await delay(1500); server.terminal.close(); }); await answer(claudeA,a); await answer(codexB,b); },
        "typed while only CCC sleeps":async () => { await find(claudeB); const words = `${++count}번째 말, 자는 동안`; claudeB.said.push({words}); await sleep(25000,{browser:false,then:() => put(words)}); await answer(claudeB,words); },
        "one CLI of each tool killed":async () => {
            for (const [talk,mark] of [[claudeA,/--plugin-dir/],[codexB,/codex/]]) { const words = await working(talk,{cut:true}); const mine = everything(false).filter(r => mark.test(r.command) && !/ccc-p-|agent serve/.test(r.command.split(" ")[0]));
                // The one that works now was the last to write.
                const pid = mine.sort((a,b) => b.cpu - a.cpu)[0]?.pid; log("killed: " + mine.map(m => m.pid + " " + m.command.slice(0,60)).join(" | ").slice(0,400)); if (talk === claudeA) for (const m of mine) process.kill(m.pid,"SIGKILL"); else for (const m of mine) try { process.kill(m.pid,"SIGKILL"); } catch { /* with the first */ } void pid;
                for (const other of Object.values(talks)) if (other.tool === talk.tool && other !== talk) other.touched = true;
                await delay(3000); await t.picture(page,"cli-killed-" + talk.tool); log(`after the end of ${talk.tool}: ` + (await logOf().innerText()).split("\n").slice(-6).join(" / ") + " | " + words); } },
        "terminal owner killed":async () => { const words = await working(claudeA,{cut:true}); process.kill(pidOf(t.owner()),"SIGKILL"); await delay(5000); await t.picture(page,"owner-killed"); log("after the end of the owner: " + (await logOf().innerText().catch(String)).split("\n").slice(-6).join(" / ") + " | " + words); },
        "all at once":async () => { await working(claudeB,{cut:true}); await working(codexA,{cut:true}); await restart(async () => { await t.crash(); await delay(1000); }); },
        "long idle":async () => { await find(claudeA); const cpu = () => everything(false).filter(r => [pidOf(t.owner()),pidOf(t.server())].includes(r.pid)).map(r => r.cpu); const a = cpu(), ms = minutes > 20 ? 420000 : 20000; await delay(ms); const b = cpu(); log(`idle for ${ms / 1000} s: server and owner used ${b.map((x,i) => (x - a[i]).toFixed(1)).join(" and ")} s of processor`); const wait = await say(claudeA,undefined,true); log("answer after the idle time: " + wait + " ms"); },
    };
    const jump = hours => async () => {
        const a = await working(claudeB), b = await working(codexA), counts = {}; for (const [name] of rules) counts[name] = (await runsOf(name)).length;
        const last = steady(); void last; await sleep(20000,{then:() => { setClock(hours); }}); const woke = steady(); await delay(45000);
        for (const [name,every] of rules) { const n = (await runsOf(name)).length - counts[name]; log(`${hours} h later: ${name} ran ${n} times`); assert(n <= (every === 1 ? 4 : 2),`${name} ran ${n} times after ${hours} h`); assert(every > hours * 60 || n >= 1,name + " was not made up for"); }
        await back(); await answer(claudeB,a); await answer(codexA,b); log(`all there ${Math.round((steady() - woke) / 1000)} s after waking`); };
    const jumps = clock ? {"clock 1 h on":jump(1),"clock 3 h on":jump(3),"clock 9 h on":jump(9),"clock 30 h on":jump(30)} : {};
    async function measure() {
        await tools.send("HeapProfiler.collectGarbage"); const {usedSize} = await tools.send("Runtime.getHeapUsage"), {nodes} = await tools.send("Memory.getDOMCounters");
        const all = everything(false), of = pid => all.find(r => r.pid === pid), s = pidOf(t.server()), o = pidOf(t.owner()), from = steady(); await ask("projectList"); await ask("eventList",{after:0}); const [n,kb] = files(join(t.home,".ccc"));
        const kinds = {}; for (const r of all) { const k = /--plugin-dir|claude/.test(r.command) ? "claude" : /codex/.test(r.command) ? "codex" : /(^|\/|-)(zsh|bash)\b/.test(r.command) ? "shell" : /<defunct>/.test(r.command) ? "dead" : "other"; kinds[k] = (kinds[k] ?? 0) + 1; }
        log(`MEASURE round ${round}: server ${Math.round(of(s)?.mb ?? 0)} MB ${handles(s)} handles cpu ${of(s)?.cpu}; owner ${Math.round(of(o)?.mb ?? 0)} MB ${handles(o)} handles cpu ${of(o)?.cpu}; page ${(usedSize / 2 ** 20).toFixed(1)} MB ${nodes} nodes; programs ${all.length} ${JSON.stringify(kinds)} ${Math.round(all.reduce((n,r) => n + r.mb,0))} MB; .ccc ${n} files ${kb} KB; api ${Math.round(steady() - from)} ms; answers ${[...waits].sort((a,b) => a - b)[waits.length >> 1]} ms (longest ${Math.max(...waits)}); said ${Object.values(talks).reduce((n,x) => n + x.said.length,0)}`); waits = [];
    }
    const troubled = () => { for (const p of new Set(t.problems.splice(0))) { log("PAGE PROBLEM " + p.slice(0,600)); seen.add(p.split("\n")[0]); } }, seen = new Set();

    if (minutes) await t.step("four talks begin",async () => {
        for (const [name,talk] of Object.entries(talks)) { await project(talk.of).waitFor(); await t.session(page,names[talk.of],talk.tool); await field().waitFor(); await say(talk,"첫 말 " + name + (talk.of === "art" ? " 사과".normalize("NFD") : ""),true); }
        for (const [name,talk] of Object.entries(talks)) { if (talk.of === "art") log("words with syllables apart reach the model as " + (t.said[talk.tool].some(s => (s.text ?? s).includes(" 사과".normalize("NFD"))) ? "they are" : "whole ones") + ": " + name); }
        await t.picture(page,"1-talks"); });
    if (minutes) await t.also("three automations are on",async () => { for (const [name,every] of rules) await bring(name,every); await t.picture(page,"2-automations"); });
    if (minutes) await t.also("a thread does work",async () => { await delegate("장바구니 고치기"); await reported(); });
    if (mac) log("zsh: " + spawnSync("sh",["-c","zsh --version; ls -d /usr/share/zsh/*/scripts/* /usr/share/zsh/*/functions/zsh-newuser* /etc/z*; sw_vers -productVersion; sysctl -n hw.ncpu hw.memsize"],{encoding:"utf8"}).stdout.replaceAll("\n"," "));
    const shells = Number(process.env.DAILY_SHELLS ?? (minutes > 20 ? 5 : 1));
    await t.also("new shells take what is typed",async () => {
        const table = {}; const tell = (k, ok) => { const [a,b] = table[k] ?? [0,0]; table[k] = [a + (ok ? 1 : 0),b + 1]; };
        for (const rc of shells > 1 ? [false,true] : [false]) {
            if (rc) for (const f of [".zshrc",".bashrc"]) writeFileSync(join(t.home,f),"# mine\n");
            for (let i = 0; i < shells; i++) for (const wait of [0,100,300,700,2000]) {
                tell(`page ${rc ? "with" : "without"} rc, ${wait} ms`,await freshShell(wait));
                if (zsh) tell(`bare -i ${rc ? "with" : "without"} rc, ${wait} ms`,await bareShell(wait,["-i"]));
            }
        }
        log("SHELLS " + JSON.stringify(table)); assert.equal(lost.length,0,"lost: " + JSON.stringify(lost)); });
    troubled(); await measure(); log("programs: " + everything(false).map(r => r.pid + "<" + r.ppid + " " + r.command.replace(/--append-system-prompt .*/,"").slice(0,110)).join("\n  "));

    if (clock && !shim) spawnSync("sudo",["-n","systemsetup","-setusingnetworktime","off"]);
    const order = Object.entries(troubles), late = Object.entries(jumps), end = minutes * 60, lateFrom = end - late.length * 210; let next = 0, nextLate = 0, failures = 0;
    try {
        while (secs() < end) {
            round++;
            const isLate = secs() > lateFrom && nextLate < late.length, [name,trouble] = isLate ? late[nextLate++] : order[next++ % order.length];
            log(`=== round ${round}: ${name}`);
            const ok = await t.also(`round ${round}: ${name}`,async () => { await trouble(); return true; });
            if (!ok) { failures++; await page.goto(server.url).catch(() => undefined); await page.reload(); await delay(1500); }
            await t.also(`round ${round}: the talks go on`,async () => { for (const talk of Object.values(talks)) await say(talk); });
            await t.also(`round ${round}: main conversation, commit, a new shell, both views`,async () => {
                if (round % 3 === 0) { await delegate("일 " + round); await reported(); }
                await commit(); for (const wait of [0,400]) await freshShell(wait);
                const it = (await sessions(page)).findLast(s => s.state === "running" && JSON.stringify(s).includes(claudeA.said[0].words)); assert(it,"the session of claudeA runs"); await show(page,it.id); await page.getByRole("button",{name:"터미널로 보기"}).filter({visible:true}).last().click(); await delay(800); await page.getByRole("button",{name:"대화로 보기"}).filter({visible:true}).last().click(); await field().waitFor(); });
            if (await page.locator("dialog[open]").count()) { log("a question was left open: " + (await page.locator("dialog[open]").last().innerText()).replaceAll("\n"," / ")); await page.reload(); await delay(1500); }
            await t.also(`round ${round}: the shell that stays`,keptShell);
            for (const talk of Object.keys(talks)) await t.also(`round ${round}: ${talk} is whole`,() => whole(talk));
            await t.also(`round ${round}: reports, commits, automations`,async () => {
                assert.equal(reports.length,delegated.length,"every thread reports once"); assert.deepEqual(t.git(shop,"log","--format=%s").split("\n"),[...commits,"처음"]); assert.equal(existsSync(join(shop,".git/index.lock")),false);
                const typed = readFileSync(join(shop,"typed.txt"),"utf8").trim().split("\n"); assert.equal(new Set(typed).size,typed.length,"no line of a shell ran twice");
                log("runs: " + (await Promise.all(rules.map(async ([n]) => n + " " + (await runsOf(n)).length))).join(", ")); });
            troubled(); await measure().catch(e => log("no measure: " + e.message)); if (round <= 2 || round % 6 === 0) await t.picture(page,"round-" + round);
            if (failures > 8) throw new Error("too many failed rounds");
        }
    } finally { if (clock && !shim) { setClock(0); spawnSync("sudo",["-n","systemsetup","-setusingnetworktime","on"]); } }
    log(`lost lines of new shells: ${lost.length} of ${opened}: ${JSON.stringify(lost)}`); if (seen.size) t.note("problems of the page: " + [...seen].join(" | ").slice(0,1500));
    await t.step("the server ends with Ctrl+C",() => server.stop());
},{claude:answers});
