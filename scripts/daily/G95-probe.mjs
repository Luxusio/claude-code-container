// G39: somebody who is no developer gives long work away, closes the browser and comes back after lunch and the next morning, in another browser. At first
// sight it is clear what is done, what waits for them, what failed and why, and where the made file is. The computer sleeps meanwhile.
import { strict as assert } from "node:assert";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until, windows } from "./kit.mjs";

const ccc = "mcp__ccc_agent__", hour = 3600000, report = "3분기 보고서.md", news = [];
let project, limited = true;
const taskIn = text => [...text.matchAll(/"id\\*":\\*"([0-9a-f-]{36})\\*"[^{}]*?revision\\*":(\d+)/g)].at(-1);
/** What Claude does in a thread: it makes the report, asks how many slides there should be, or works for long. */
function inThread({text,results,all,use}) {
    const known = results.join("\n"), own = (name, input) => [use(ccc + name,input)], [,title] = /할 일: ([^"\\\n]+)/.exec(text) ?? [];
    if (title === "분기 보고서") return [...text.matchAll(/^- ((?:\/|[A-Za-z]:[\\/]).*)$/gm)].map(([,file_path],i) => use("Read",{file_path},i));
    if (title === "발표 자료") return [use("AskUserQuestion",{questions:[{question:"발표 자료를 몇 장으로 만들까요?",header:"분량",multiSelect:false,options:[{label:"5장",description:"짧게"},{label:"10장",description:"자세히"}]}]})];
    if (title === "주문 요약") return {status:429,type:"rate_limit_error",message:"This request would exceed your account's rate limit.",headers:{"x-should-retry":"false"}};
    if (title) return "답: " + title;
    if (text === "제목을 바꿔 줘") return [use("Edit",{file_path:join(project,report),old_string:"# 3분기 보고서",new_string:"# 3분기 매출 보고서"})];
    if (all.includes("할 일: 분기 보고서") && results.length && !all.includes("제목을 바꿔 줘")) {
        if (known.includes('"state":"done"')) return "보고서를 만들었습니다. `" + report + "` 파일입니다.";
        if (known.includes('"state":"shown"')) return own("task_add",{title:"분기 보고서",steps:["쓰기"]});
        if (taskIn(known)) return own("task_update",{id:taskIn(known)[1],revision:Number(taskIn(known)[2]),finished_steps:["s1"],state:"done",result:"3분기 보고서를 만들었습니다: " + report});
        if (/created successfully/.test(known)) return own("file_show",{files:[join(project,report)],caption:"3분기 보고서"});
        return [use("Write",{file_path:join(project,report),content:"# 3분기 보고서\n\n매출은 120만 원입니다.\n"})];
    }
    if (/10장|5장/.test(known)) return "발표 자료를 " + /10장|5장/.exec(known)[0] + "으로 만들었습니다.";
    return results.length ? "고쳤습니다." : undefined;
}
function claude({text,results,request,use}) {
    const all = JSON.stringify(request.messages), known = results.join("\n");
    if (all.includes("From the main conversation of this project")) return inThread({text,results,all,use});
    const [,many] = /맡겨 줘: ([^\n]+)/.exec(text) ?? [], files = [...text.matchAll(/^- ((?:\/|[A-Za-z]:[\\/]).*)$/gm)].map(m => m[1]);
    if (many) return many.split(", ").map((title,i) => use(ccc + "thread_start",{title,tool:/의견|주소록/.test(title) ? "codex" : "claude",task:"할 일: " + title,...(files.length ? {files} : {}),request_id:crypto.randomUUID()},i));
    if (text.includes("어디까지 됐어")) return [use(ccc + "thread_list",{})];
    if (known.includes('"last_active"')) return JSON.parse(known).threads.map(one => "- " + one.title + ": " + one.state + (one.failed ? " " + one.failed : "")).join("\n");
    if (known.includes('"thread"')) return "맡겼습니다.";
    if (known) return "안 됐습니다: " + known.slice(0,300);
    if (text.includes("CCC")) { news.push(JSON.stringify(request.messages.slice(request.messages.findLastIndex(m => m.role === "assistant") + 1)).replaceAll("\\","")); return "소식을 들었습니다."; }
    return undefined;
}
function codex({text}) { return limited && text.includes("고객 의견") ? {refused:429,error:{type:"usage_limit_reached",message:"The usage limit has been reached",plan_type:"plus",resets_in_seconds:7200}} : undefined; }

process.env.STAND_IN_LONG = "60000";
await task("G95","일을 맡기고 자리를 비우기",async t => {
    t.env.DOCKER_HOST = "tcp://127.0.0.1:9"; t.env.CCC_CODEX_LINK_LOG = join(t.home,"link.log");
    // The clock of the server and of the browser. The AI tools keep the real one, because they read no clock from here.
    const offset = join(t.home,"offset"), clock = join(t.home,"clock.cjs"); let by = 0;
    const shift = ms => writeFileSync(offset,String(by += ms)); shift(0);
    writeFileSync(clock,`const { readFileSync } = require("node:fs"), Real = Date;
let read = 0, by = 0;
const now = () => { const at = Real.now(); if (Math.abs(at - read) > 200) { read = at; by = Number(readFileSync(${JSON.stringify(offset)},"utf8")) || 0; } return at + by; };
globalThis.Date = class Date extends Real { constructor(...a) { if (a.length) super(...a); else super(now()); } static now() { return now(); } };\n`);
    t.env.NODE_OPTIONS = "--require=" + JSON.stringify(clock);
    const given = {"매출.csv":"달,매출\n7,40\n8,40\n9,40\n","회의록.txt":"3분기는 좋았다\n","고객 의견.txt":"배송이 빨라요\n"}, name = "3분기 정리";
    project = t.folder(name); const desk = t.folder("바탕 화면",{files:given});
    t.settleClaude(project); t.settleCodex(project);
    writeFileSync(join(t.home,".claude/settings.json"),JSON.stringify({permissions:{defaultMode:"default",allow:["Read","Write","Edit"]}}));
    const server = await t.serve(project); let page, browser, shots = 0;
    const main = () => page.getByLabel("메인 대화",{exact:true}).first(), log = () => main().getByRole("log",{name:"대화"}), side = () => page.getByLabel("스레드",{exact:true}).first(), list = () => side().locator(".thread-list").first(), beside = () => side().locator(".thread-open");
    const row = title => list().locator(".thread-row").filter({hasText:title}).first(), shot = async what => { await delay(500); await t.picture(page,String(++shots).padStart(2,"0") + "-" + what); };
    const type = async (where, words) => { await where.getByLabel("세션에 할 말").click(); await page.keyboard.insertText(words); await page.keyboard.press("Enter"); };
    const back = async () => { if (await beside().isVisible()) await beside().locator('[data-action="thread-list"]').click(); await list().waitFor(); };
    /** Another browser each time: nothing is kept in it. */
    async function open() {
        browser = await t.browser(); const now = by;
        await browser.context.addInitScript(ms => { const Real = Date; globalThis.Date = class Date extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + ms); } static now() { return Real.now() + ms; } }; },now);
        page = await browser.open(server.url); await page.locator(".tree .project").filter({hasText:name}).first().click(); await list().locator(".thread-row").first().waitFor({timeout:10000}).catch(() => undefined);
    }
    const leave = async () => { await page.close({runBeforeUnload:false}); await browser.browser.close(); };
    /** The computer sleeps for so long. Its programs notice only that the clock has moved. */
    async function sleep(ms) {
        // The shell around the server goes first and comes last, or it would see a stopped job.
        const pids = windows ? [] : [...new Set([...t.programs(),...t.running()].map(p => p.pid))], shell = windows ? [] : [server.terminal.pid], tell = (all, signal) => { for (const pid of all) try { process.kill(pid,signal); } catch { /* ended */ } };
        tell(shell,"SIGSTOP"); await delay(500); tell(pids,"SIGSTOP"); shift(ms); await delay(3000); tell(pids,"SIGCONT"); await delay(500); tell(shell,"SIGCONT");
    }
    const card = title => log().locator(".thread-card").filter({hasText:title}).last().innerText();
    /** The heading above a thread in the list, and what its line says. */
    const stands = title => list().evaluate((all,title) => { let head = ""; for (const e of all.children) { if (!e.matches(".thread-row")) head = e.textContent; else if (e.querySelector("b").textContent === title) return head + " | " + e.innerText.replace(/\s*\n\s*/g," | "); } return ""; },title);
    const says = (title, wanted, ms = 10000) => until(async () => wanted.test(await stands(title)),title + " stands as " + wanted,ms).catch(async error => { throw new Error(error.message + "; it is: " + await stands(title)); });

    await t.also("probe",async () => {
        await open(); let first = true;
        for (const [title,ms] of [["오래 주소록 하나",0],["오래 주소록 둘",0],["오래 주소록 셋",400],["오래 주소록 넷",2500]]) {
            await type(main(),"맡겨 줘: " + title); if (first) { await page.getByRole("button",{name:"이 컴퓨터에서 실행"}).first().click(); first = false; } await row(title).locator(".thread-main-button").click(); const b = beside().getByRole("button",{name:"멈추기"}); await b.waitFor({timeout:40000}); await delay(ms); await b.click(); await delay(7000);
            t.note(title + " " + ms + ": " + (await beside().innerText()).replace(/\n+/g," / ")); await shot("p");
            const fs = await import("node:fs"), sessions = join(t.home,".codex/sessions"); const files = existsSync(sessions) ? fs.readdirSync(sessions,{recursive:true,encoding:"utf8"}).filter(f => f.endsWith(".jsonl")) : [];
            for (const f of files) { const text = fs.readFileSync(join(sessions,f),"utf8"); if (text.includes(title) || files.length < 3) t.note("file " + f.slice(-45) + " " + text.length + " " + [...text.matchAll(/"type":"([a-z_]+)"/g)].map(m => m[1]).join(",").slice(0,300)); }
            if (existsSync(join(t.home,"link.log"))) { t.note("link " + fs.readFileSync(join(t.home,"link.log"),"utf8").split("\n").filter(l => /turn|status|thread\/started/.test(l)).map(l => l.slice(0,170)).join(" ## ").slice(-2500)); fs.rmSync(join(t.home,"link.log"),{force:true}); }
            await back();
        }
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
},{claude,codex});
