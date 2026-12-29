// G51: one server and one page that stay open for real hours. Talks in two projects, threads and an automation go on, with long pauses in which nobody
// touches anything and restarts in the middle of work. After every round everything stands once and in order, and nothing grows or gets slower.
//   DAILY_HOURS=2.4  how long. DAILY_PAUSE=0.05  makes the pauses shorter, to try the task itself.
import { strict as assert } from "node:assert";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { delay, task, until } from "./kit.mjs";

const { pickFrom } = createRequire(import.meta.url)("../real-tests/pick.cjs");
const hours = Number(process.env.DAILY_HOURS ?? 2.4), pauseOf = Number(process.env.DAILY_PAUSE ?? 1), linux = process.platform === "linux", every = Number(process.env.DAILY_EVERY ?? 7);
const ccc = "mcp__ccc_agent__", reports = [];
/** The work of a thread, as in B15: it adds a task, reports it as done and says so. */
function work({all,text,result,use}) {
    const given = all.lastIndexOf("할 일: "), isNew = given > all.lastIndexOf('"steps\\":') && given > all.lastIndexOf('"steps":'), [,title] = /할 일: ([^"\\\n]+)/.exec(all.slice(given)) ?? [];
    const task = [...(result || all).matchAll(/"id\\*":\\*"([0-9a-f-]{36})\\*"[^{}]*?revision\\*":(\d+)/g)].at(-1);
    if (/state\\*":\\*"done/.test(result)) return "끝: " + title;
    if (result) return task ? use("task_update",{id:task[1],revision:Number(task[2]),finished_steps:["s1"],state:"done",result:title + " 끝",evidence:["확인함"]}) : "이상한 결과: " + result.slice(0,200);
    return isNew ? use("task_add",{title,steps:["하기"]}) : undefined;
}
const threadOf = all => all.includes("From the main conversation of this project");
const shell = text => /^실행해 줘 (\S+)$/m.exec(text)?.[1];
function codex({text,request,use}) {
    const all = JSON.stringify(request.input), last = request.input.at(-1);
    if (threadOf(all)) return work({all,text,result:last.type === "function_call_output" ? JSON.stringify(last.output) : "",use:(name,input) => use(name,input,"mcp__ccc_agent")});
    if (last.type?.endsWith("_output")) return "결과를 받았습니다";
    return shell(text) ? use("exec_command",{cmd:"echo " + shell(text) + " >> ../ran.txt",sandbox_permissions:"require_escalated",justification:"적어 두기"}) : undefined;
}
function claude({text,results,request,use}) {
    if (text.includes("comes from an automation")) return undefined;
    const all = JSON.stringify(request.messages), known = results.join("\n");
    if (threadOf(all)) { const own = work({all,text,result:known,use:(name,input) => use(ccc + name,input)}); return typeof own === "string" || !own ? own : [own]; }
    const [,one] = /맡겨: (.+)/.exec(text) ?? [];
    if (one) { const [title,tool] = one.split(" = "); return [use(ccc + "thread_start",{title,tool,task:"할 일: " + title,request_id:crypto.randomUUID()})]; }
    if (known.includes('"thread"')) return "맡겼습니다.";
    const news = JSON.stringify(request.messages.slice(request.messages.findLastIndex(m => m.role === "assistant") + 1)).replaceAll("\\","").match(/The thread "[^"]+" \(id [^)]*\) [^"]*/g);
    if (news) { reports.push(...news); return "들었습니다 " + reports.length; }
    if (shell(text)) return [use("Bash",{command:"echo " + shell(text) + " >> ../ran.txt",description:"적어 두기"})];
    return undefined;
}
const middle = list => [...list].sort((a,b) => a - b)[Math.floor(list.length / 2)];

await task("G51","몇 시간 켜 둔 서버와 페이지",async t => {
    t.env.CCC_AUTOMATION = "1";
    const files = {"읽어보기.md":"# 가게\n"}, shop = t.folder("가게 shop",{git:true,files}), books = t.folder("책방 books",{git:true,files});
    t.settleClaude(shop,books); t.settleCodex(shop,books);
    const csv = join(t.home,"7월 주문 (최종).csv"); writeFileSync(csv,"날짜,금액\n7/1,1000\n");
    let server = await t.serve(shop), shots = 0, round = 0;
    const {open,context} = await t.browser(), page = await open(server.url), cdp = await context.newCDPSession(page);
    const log = page.locator('[data-panel="session"]').getByRole("log",{name:"대화"}), field = page.locator(".term").getByLabel("세션에 할 말"), stop = page.locator('[data-panel="session"]').getByRole("button",{name:"멈추기"});
    const main = page.getByLabel("메인 대화",{exact:true}).first(), mainField = main.getByRole("textbox").first();
    const api = (action, more = {}) => page.evaluate(async ([action,more]) => (await fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...more})})).json(),[action,more]);
    const shot = async name => { await delay(300); await t.picture(page,String(++shots).padStart(3,"0") + "-r" + round + "-" + name); };
    const time = () => new Date().toISOString().slice(11,19), line = text => console.log(time() + " " + text);
    let failures = 0; const told = new Set();
    /** Something is wrong: said once, and the day goes on. */
    const wrong = async (what, detail) => { if (told.has(what)) return; told.add(what); failures++; line("WRONG " + what + "\n" + detail); await shot("WRONG-" + failures); };
    const tries = async (name, body) => { const from = Date.now(); try { await body(); line("ok " + name + " " + ((Date.now() - from) / 1000).toFixed(1) + " s"); } catch (error) { await wrong("round " + round + ": " + name,String(error.stack).slice(0,900) + "\npage:\n" + (await page.evaluate(() => document.body.innerText.replace(/\n{2,}/g,"\n").slice(-1500)).catch(String))); await shot("failed"); } };

    // ---- the talks
    /** Every talk with what was said in it since it began anew: {text, answer}. */
    const talks = {}, waits = {}, note = (kind, ms) => (waits[kind] ??= []).push(ms);
    const given = (tool, text) => t.said[tool].filter(s => (tool === "claude" ? s.raw.at(-1) ?? "" : s).split("\n").some(l => l.trim() === text)).length;
    const at = () => new URL(page.url()).hash; // The address in front of it changes with the server.
    const newest = talk => talk.said.at(-1);
    const show = async name => {
        const talk = talks[name], from = Date.now(); if (at() === new URL(talk.url).hash) return;
        await page.evaluate(hash => { location.hash = hash; },new URL(talk.url).hash);
        await page.getByRole("button",{name:/^(?:터미널|대화)로 보기$/}).first().waitFor();
        const back = page.getByRole("button",{name:"대화로 보기"}); if (await back.isVisible()) await back.click();
        await field.waitFor(); if (newest(talk)) await log.locator(".talk-bubble").filter({hasText:newest(talk).text}).last().waitFor(); note("switch",Date.now() - from);
    };
    const type = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const say = async (name, text, more = {}) => { await type(more.whole ?? text); talks[name].said.push({text,answer:"answer" in more ? more.answer : "답: " + (more.whole ?? text).split("\n").at(-1).slice(0,60)}); };
    const quiet = () => stop.waitFor({state:"hidden",timeout:40000});
    const answered = async (name, timeout = 40000) => { const {answer} = newest(talks[name]); if (answer) await log.getByText(answer,{exact:true}).last().waitFor({timeout}); await quiet(); };
    const chat = async (name, text, more) => { const from = Date.now(); await say(name,text,more); await answered(name); note(name[0] === "C" ? "claude" : "codex",Date.now() - from); };
    let ran = 0; const mark = () => "r" + round + "n" + ++ran, lines = () => existsSync(join(t.home,"ran.txt")) ? readFileSync(join(t.home,"ran.txt"),"utf8").trim().split("\n") : [], allowed = [];
    const yes = log.getByRole("button",{name:"허락",exact:true}), no = log.getByRole("button",{name:"거절",exact:true});
    const asks = async name => { const m = mark(); await say(name,"실행해 줘 " + m,{answer:null}); await yes.waitFor(); return m; };
    const agrees = async m => { await yes.click(); allowed.push(m); await until(() => lines().includes(m),"the command " + m + " ran"); await yes.waitFor({state:"detached"}); await quiet(); };
    const toTerminal = async () => { await page.getByRole("button",{name:"터미널로 보기"}).click(); await page.locator(".term-screen:not([hidden])").waitFor(); await delay(800); const take = page.getByRole("button",{name:"여기서 입력하기"}); if (await take.isVisible()) await take.click(); await page.locator(".term-screen:not([hidden])").click(); };
    const toTalk = async () => { await page.getByRole("button",{name:"대화로 보기"}).click(); await field.waitFor(); };
    /** What stands on the page of a talk against what was said, and what the model got. */
    const verify = async name => {
        const {tool,said} = talks[name]; await show(name); await quiet().catch(() => undefined); await delay(700);
        const entries = (await log.locator(".talk-entry").allInnerTexts()).map(e => e.trim()), bubbles = (await log.locator(".talk-bubble").allInnerTexts()).map(b => b.trim().split("\n")[0]).filter(b => b !== "/clear"), want = said.map(s => s.text), seen = want.slice(-bubbles.length);
        if (JSON.stringify(bubbles) !== JSON.stringify(seen) || bubbles.length !== want.length) await wrong(name + " shows other words, round " + round,"expected " + JSON.stringify(want.slice(-14)) + "\nshown    " + JSON.stringify(bubbles.slice(-14)) + "\n" + want.length + " and " + bubbles.length);
        for (const {text,answer} of said) {
            const n = given(tool,text); if (n !== 1) await wrong(name + ": the model got " + n + " times: " + text,"round " + round);
            const shown = answer ? entries.filter(e => e.split("\n").includes(answer)).length : 1; if (shown !== 1) await wrong(name + ": answer stands " + shown + " times: " + answer,"round " + round + "\n" + entries.slice(-8).join("\n--\n"));
        }
        const order = said.filter(s => s.answer).map(s => entries.findIndex(e => e.split("\n").includes(s.answer))); if (order.some((n,i) => i && n < order[i - 1])) await wrong(name + ": answers out of order, round " + round,JSON.stringify(order));
        const odd = await log.getByText(/보내는 중|보내지 못했습니다|끝나면 전달/).allInnerTexts(); if (odd.length) await wrong(name + ": a false state, round " + round,odd.join("; "));
        if (await stop.isVisible()) await wrong(name + ": still said to work, round " + round,"");
        if (await yes.count()) await wrong(name + ": still asks, round " + round,"");
    };

    // ---- the main conversation and its threads
    const threads = {}, side = page.getByLabel("스레드",{exact:true}).first(), beside = side.locator(".thread-open"), words = beside.getByLabel("세션에 할 말"), its = beside.getByRole("log",{name:"대화"});
    const mainSaid = [], toProject = async () => { await page.locator(".tree .project",{hasText:"가게 shop"}).first().click(); await mainField.waitFor(); };
    const mainSays = async text => { await mainField.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); mainSaid.push(text); };
    const toldOf = title => reports.filter(r => r.includes('The thread "' + title + '"')).length;
    const gives = async (title, tool) => { await toProject(); await mainSays("맡겨: " + title + " = " + tool); threads[title] = {tool,said:["할 일: " + title]};
        const here = page.getByRole("button",{name:"이 컴퓨터에서 실행"}); await until(async () => { if (await here.isVisible()) await here.click(); return given(tool,"할 일: " + title) === 1; },title + " began",40000); };
    const showThread = async title => {
        await toProject(); if (await beside.isVisible()) await beside.locator('[data-action="thread-list"]').click();
        const row = side.locator("[data-thread]").filter({hasText:title}).first(), done = side.locator('[data-action="done-threads"][aria-expanded="false"]');
        await until(async () => await row.isVisible() || await done.isVisible() && (await done.click(),false),"the thread " + title); await row.click(); await words.waitFor();
    };
    const threadSays = async (title, text) => { await showThread(title); await words.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); threads[title].said.push(text); };
    const verifyMain = async () => {
        await toProject(); await delay(500);
        const bubbles = (await main.locator(".talk-bubble").allInnerTexts()).map(b => b.trim().split("\n")[0]).filter(b => /^(맡겨|메인)/.test(b)); if (JSON.stringify(bubbles) !== JSON.stringify(mainSaid)) await wrong("the main conversation shows other words, round " + round,JSON.stringify(mainSaid) + "\n" + JSON.stringify(bubbles));
        for (const text of mainSaid) if (given("claude",text) !== 1) await wrong("main: the model got " + given("claude",text) + " times: " + text,"round " + round);
        if (await main.getByText(/보내는 중|보내지 못했습니다|끝나면 전달/).count()) await wrong("main: a false state, round " + round,"");
        for (const [title,{tool,said}] of Object.entries(threads)) {
            await showThread(title); await delay(500);
            const shown = (await its.locator(".talk-bubble").allInnerTexts()).map(b => b.trim().split("\n")[0]); if (JSON.stringify(shown) !== JSON.stringify(said)) await wrong("thread " + title + " shows other words, round " + round,JSON.stringify(said) + "\n" + JSON.stringify(shown));
            for (const text of said) if (given(tool,text) !== 1) await wrong("thread " + title + ": the model got " + given(tool,text) + " times: " + text,"round " + round);
            if (toldOf(title) !== 1) await wrong("the end of " + title + " was told " + toldOf(title) + " times","round " + round + "\n" + reports.slice(-4).join("\n"));
        }
    };

    // ---- the automation
    const prompt = "재고를 봐 줘", jobs = () => t.said.claude.filter(s => s.text.includes(prompt) && s.text.includes("comes from an automation")).length, rule = async () => (await api("automationList")).rules.find(r => r.name === "재고 보기");
    let began;
    const automated = async () => {
        const {runs} = await api("automationRuns",{rule:(await rule()).id}), due = Math.floor(Date.now() / 60000 / every) - Math.floor(began / 60000 / every), states = {}; for (const r of runs) states[r.status] = (states[r.status] ?? 0) + 1;
        line("automation: due " + due + ", runs listed " + runs.length + " " + JSON.stringify(states) + ", asked of the model " + jobs());
        if (Math.abs(jobs() - due) > 1) await wrong("the automation started " + jobs() + " times instead of " + due,JSON.stringify(runs.slice(0,3)).slice(0,1500));
        if (runs.some(r => !/done|running|queued/.test(r.status))) await wrong("a run of the automation ended badly",JSON.stringify(runs.find(r => !/done|running|queued/.test(r.status))).slice(0,1500));
    };

    // ---- what it costs
    const pids = () => ({server:t.server()?.identity?.pid,owner:t.owner()?.identity?.pid}), read = path => { try { return readFileSync(path,"utf8"); } catch { return ""; } };
    const of = pid => { const status = read(`/proc/${pid}/status`), stat = read(`/proc/${pid}/stat`).split(") ")[1]?.split(" ") ?? []; let fds = 0; try { fds = readdirSync(`/proc/${pid}/fd`).length; } catch { /* another user or gone */ } return {mb:Math.round((/^RssAnon:\s+(\d+)/m.exec(status)?.[1] ?? 0) / 1024),fds,threads:Number(/^Threads:\s+(\d+)/m.exec(status)?.[1] ?? 0),cpu:(Number(stat[11]) + Number(stat[12])) / 100,written:Number(/^write_bytes: (\d+)/m.exec(read(`/proc/${pid}/io`))?.[1] ?? 0) / 2 ** 20}; };
    const disk = folder => { let files = 0, bytes = 0; const walk = path => { let entries = []; try { entries = readdirSync(path,{withFileTypes:true}); } catch { return; } for (const e of entries) { const f = join(path,e.name); if (e.isDirectory()) walk(f); else if (e.isFile()) { files++; try { bytes += statSync(f).size; } catch { /* gone */ } } } }; walk(folder); return files + " files " + (bytes / 2 ** 20).toFixed(1) + " MB"; };
    const measure = async name => {
        if (!linux) return;
        await cdp.send("HeapProfiler.collectGarbage"); const {usedSize} = await cdp.send("Runtime.getHeapUsage"), dom = await cdp.send("Memory.getDOMCounters"), {server:s,owner:o} = pids(), S = of(s), O = of(o), quick = [];
        for (let i = 0; i < 20; i++) quick.push(await page.evaluate(async () => { const from = performance.now(); await (await fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"projectList"})})).json(); return performance.now() - from; }));
        // What the page holds beyond its document was forgotten there.
        const shown = await page.evaluate(() => { let n = 0; const walk = document.createTreeWalker(document,NodeFilter.SHOW_ALL); while (walk.nextNode()) n++; return n; });
        const all = t.running(), sessions = (await Promise.all((await api("projectList")).projects.map(async p => (await api("sessionList",{project:p.id})).sessions ?? []))).flat();
        line(`COST ${name} round ${round} | server ${S.mb} MB ${S.fds} fds ${S.threads} thr | owner ${O.mb} MB ${O.fds} fds | page ${(usedSize / 2 ** 20).toFixed(1)} MB ${dom.nodes} nodes (${shown} in the document) ${dom.jsEventListeners} listeners ${dom.documents} docs | api ${middle(quick).toFixed(1)} ms | programs ${all.length}, sessions ${sessions.length} (${sessions.filter(s => s.running ?? s.state === "running").length} run) | .ccc ${disk(join(t.home,".ccc"))}`);
        const w = Object.entries(waits).map(([k,v]) => k + " " + middle(v) + "/" + Math.max(...v) + " (" + v.length + ")").join(", "); if (w) line("WAITS usual/longest ms: " + w); for (const k of Object.keys(waits)) delete waits[k];
    };
    /** Nobody touches anything. What the server, the owner and the page do meanwhile is measured. */
    const pause = async minutes => {
        const {server:s,owner:o} = pids(), before = [of(s),of(o)], from = Date.now(), m0 = (await cdp.send("Performance.getMetrics")).metrics, asked = [t.said.claude.length,t.said.codex.length]; await shot("before-pause");
        for (const end = from + minutes * 60000 * pauseOf; Date.now() < end;) await delay(Math.min(5000,Math.max(1,end - Date.now())));
        const after = [of(s),of(o)], sec = (Date.now() - from) / 1000, m1 = (await cdp.send("Performance.getMetrics")).metrics, m = (l,n) => l.find(x => x.name === n)?.value ?? 0;
        line(`IDLE ${(sec / 60).toFixed(1)} min: server ${((after[0].cpu - before[0].cpu) / sec * 100).toFixed(2)} % cpu, wrote ${(after[0].written - before[0].written).toFixed(1)} MB; owner ${((after[1].cpu - before[1].cpu) / sec * 100).toFixed(2)} % cpu; page ${((m(m1,"TaskDuration") - m(m0,"TaskDuration")) / sec * 100).toFixed(2)} % busy; asked meanwhile claude ${t.said.claude.length - asked[0]} codex ${t.said.codex.length - asked[1]}`);
        await shot("after-pause");
    };
    const restart = async () => { const from = Date.now(); await server.stop(); await shot("server-away"); await delay(1500); const url = server.url; server = await t.serve(shop); if (server.url !== url) line("the address changed"); await until(async () => (await api("projectList").catch(() => ({}))).projects,"the page talks with the server"); line("restarted in " + (Date.now() - from) / 1000 + " s"); };

    await cdp.send("Performance.enable");
    await t.step("two projects, a Claude and a Codex in each, and an automation",async () => {
        // Before any session: the main conversation takes the tool that was used last.
        await toProject(); await mainSays("메인에 한 첫 말"); const here = page.getByRole("button",{name:"이 컴퓨터에서 실행"}); await until(async () => { if (await here.isVisible()) await here.click(); return given("claude","메인에 한 첫 말") === 1; },"the main conversation answers",40000);
        await api("projectOpen",{path:books}); await page.locator(".tree .project").filter({hasText:"책방 books"}).waitFor();
        for (const [name,project,tool] of [["C1","가게 shop","claude"],["X1","가게 shop","codex"],["C2","책방 books","claude"],["X2","책방 books","codex"]]) {
            const before = page.url(); await t.session(page,project,tool); await until(() => page.url() !== before && page.url().split("/").length > 5,"its page"); await field.waitFor(); await log.getByText("아직 나눈 대화가 없습니다").waitFor(); talks[name] = {tool,url:page.url(),said:[]}; await chat(name,name + " 처음 인사");
        }
        await page.getByText("홈",{exact:true}).first().click(); await page.locator("[data-part=plan]").hover(); await page.locator("[data-part=plan]").getByRole("button",{name:"새 자동화"}).first().click();
        const auto = page.locator(".auto-main"); await auto.getByRole("button",{name:"빈 자동화로 직접 만들기"}).click(); await auto.getByRole("button",{name:"← 자동화 목록"}).or(page.getByRole("button",{name:"← 자동화 목록"})).first().click();
        await page.getByRole("button",{name:"가져오기",exact:true}).click(); await page.getByLabel("가져올 내용").fill(JSON.stringify({trigger:{type:"schedule",settings:{zone:"Asia/Seoul",every,missed:"once"}},limit:1,steps:[{id:"look",type:"session.delegate",title:"재고 보기",input:{runtime:"claude",environment:"local",prompt}}]}));
        await page.getByRole("button",{name:"열기",exact:true}).click(); await auto.getByLabel("자동화 이름").fill("재고 보기");
        const crew = auto.locator("[data-block=crew]"); if (await crew.getByText("프로젝트를 고르세요").count()) { await crew.locator(".auto-face").click(); await pickFrom(crew.getByLabel("프로젝트",{exact:true}),(await api("projectList")).projects.find(p => JSON.stringify(p).includes("books")).id); await auto.getByRole("button",{name:"확인",exact:true}).click(); }
        await shot("automation"); await auto.getByRole("button",{name:"켜기",exact:true}).click(); const agree = page.locator("dialog[open]").getByRole("button",{name:"허용하고 계속"});
        await until(async () => await agree.isVisible() ? (await agree.click(),false) : (await rule())?.enabled,"it is on"); began = Date.now();
    });
    await measure("start");

    const end = Date.now() + hours * 3600000, pauses = [12,10,15,20,10,13,18,11,10,15,12,10];
    while (Date.now() < end) {
        const n = ++round, R = "R" + n + " ", tool = n % 2 ? "claude" : "codex", title = "일감 " + String(n).padStart(2,"0"); // One name is no part of another.
        line("==== round " + n);
        for (const name of ["C1","X1","C2","X2"]) {
            await tries(name + ": the first word after the pause",async () => { await show(name); const from = Date.now(); await chat(name,R + name + " 다시 왔어요"); line(name + " answered after " + (Date.now() - from) + " ms"); });
            await tries(name + ": some short ones",async () => { for (let i = 1; i <= 4; i++) await chat(name,R + name + " 짧은 말 " + i); });
            await tries(name + ": a long one in Korean",async () => { const head = R + name + " 긴 글입니다", whole = head + "\n" + Array.from({length:50},(_,i) => i + 1 + ". 배송비는 주문마다 한 번만 더하고 할인은 그다음에 뺍니다 <b>&amp;</b>").join("\n") + "\n끝줄 " + R + name; await chat(name,head,{whole}); assert(t.said[talks[name].tool].some(s => (s.raw ? s.raw.join("\n") : s).includes(whole)),"the model got every line"); });
        }
        await tries("a file goes along",async () => { const name = n % 2 ? "C1" : "X1"; await show(name); const asked = page.waitForEvent("filechooser"); await page.locator('[data-panel="session"]').getByRole("button",{name:"파일 첨부"}).click(); await (await asked).setFiles([csv]); await until(async () => await page.locator('[data-panel="session"] .talk-files').getByText("7월 주문").count() && !await page.locator(".talk-files").getByText("전달하는 중").count(),"the file is there"); const text = R + name + " 이 표를 봐 줘"; await say(name,text,{answer:null}); await until(() => given(talks[name].tool,text),"the model got it"); await delay(500); await quiet(); await shot("file"); });
        await tries("a command is allowed, another one refused",async () => { for (const name of ["C1","X2"]) { await show(name); await agrees(await asks(name)); const m = await asks(name); await no.click(); await no.waitFor({state:"detached"}); await quiet(); assert(!lines().includes(m),"refused, but it ran"); } });
        await tries("work is stopped, and what waited comes next",async () => { for (const name of ["C2","X1"]) { await show(name); const long = R + name + " 오래 걸리는 일"; await say(name,long,{answer:null}); await until(() => given(talks[name].tool,long),"the work began"); await say(name,R + name + " 그다음 말"); await delay(500); await stop.click(); await answered(name); } });
        await tries("words typed in the terminal, and back",async () => { for (const name of ["C1","X1"]) { await show(name); await toTerminal(); const text = R + name + " 터미널에서 친 말"; await page.keyboard.type(text,{delay:20}); await t.sees(page,text); await delay(600); await page.keyboard.press("Enter"); talks[name].said.push({text,answer:"답: " + text}); await t.sees(page,"답: " + text); await toTalk(); await answered(name); } });
        await tries("the main conversation gives a thread to " + tool,async () => { await gives(title,tool); await until(() => toldOf(title),"its end is told",60000); if (n === 1) await mainSays("메인에 한 말 " + n); await threadSays(title,R + "스레드에 한 말"); await its.getByText("답: " + R + "스레드에 한 말",{exact:true}).waitFor(); if (n > 1) { const old = "일감 " + String(n - 1).padStart(2,"0"); await threadSays(old,R + "옛 스레드에 한 말"); await its.getByText("답: " + R + "옛 스레드에 한 말",{exact:true}).waitFor(); } });
        if (n % 2 === 0) await tries("/clear and /new: the talk begins anew",async () => { for (const [name,command] of [["C2","/clear"],["X2","/new"]]) { await show(name); await toTerminal(); await page.keyboard.type(command,{delay:30}); await delay(900); await page.keyboard.press("Enter"); await delay(1500); await toTalk(); const old = newest(talks[name]).text; await until(async () => !await log.locator(".talk-bubble").filter({hasText:old}).count(),"the old words are gone",10000); talks[name].said = []; if (name === "C2" || n % 4) await chat(name,R + name + " 새 대화"); } });
        if (n % 2 === 0) await tries("the server starts again while three work",async () => {
            const works = ["C1","X1","C2"]; for (const name of works) { await show(name); const text = R + name + " 오래 다시 시작 사이에"; await say(name,text); await until(() => given(talks[name].tool,text),"the work began"); if (name === "C1") await say(name,R + name + " 다시 시작 사이에 기다린 말"); }
            await field.click(); await page.keyboard.insertText("쓰다 만 말 " + n); await delay(600); await restart(); await shot("server-back");
            assert.equal(await field.inputValue(),"쓰다 만 말 " + n); await field.fill(""); for (const name of works.toReversed()) { await show(name); await answered(name); }
        });
        // What stands open while nobody is there.
        let left; const kind = n % 4;
        await tries("something is left open",async () => {
            if (kind === 1 || kind === 3) { const name = kind === 1 ? "C1" : "X1"; await show(name); left = {name,m:await asks(name)}; if (kind === 3) await toProject(); }
            if (kind === 2) { await show("C1"); await toTerminal(); }
            if (kind === 0) await toProject();
        });
        await measure("busy"); await pause(pauses[(n - 1) % pauses.length]);
        if (kind === 2) await tries("the terminal view after the pause",async () => { await t.sees(page,newest(talks.C1).text); await toTalk(); });
        if (left) await tries("a question that waited all the pause is answered",async () => { await show(left.name); assert(!lines().includes(left.m)); await agrees(left.m); });
        for (const name of Object.keys(talks)) await tries("everything of " + name,() => verify(name));
        await tries("everything of the main conversation and its threads",verifyMain); await tries("the automation",automated);
        const got = lines(); if (JSON.stringify(got) !== JSON.stringify(allowed)) await wrong("commands ran otherwise, round " + n,JSON.stringify([allowed.slice(-6),got.slice(-6)]));
        await measure("after"); await shot("round");
    }
    line(round + " rounds, " + failures + " things wrong, " + t.said.claude.length + " questions to Claude, " + t.said.codex.length + " to Codex");
    const text = server.terminal.screen(); line("server terminal, last lines:\n" + text.split("\n").slice(-8).join("\n").replace(/[a-f0-9]{48}/g,"…"));
    if (failures) throw new Error([...told].join("\n"));
    await server.stop();
},{claude,codex});
