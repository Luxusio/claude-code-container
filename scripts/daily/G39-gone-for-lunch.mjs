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
await task("G39","일을 맡기고 자리를 비우기",async t => {
    t.env.DOCKER_HOST = "tcp://127.0.0.1:9";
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

    await t.step("three files and three wishes go to the main conversation at once",async () => {
        await open(); const asked = page.waitForEvent("filechooser"); await main().getByRole("button",{name:"파일 첨부"}).click(); await (await asked).setFiles(Object.keys(given).map(f => join(desk,f)));
        await main().locator(".talk-files").getByText("매출.csv").waitFor(); await delay(1000); await type(main(),"이 자료로 맡겨 줘: 분기 보고서, 고객 의견, 발표 자료"); await shot("asks");
        await page.getByRole("button",{name:"이 컴퓨터에서 실행"}).click(); await log().getByText("맡겼습니다.").waitFor(); await shot("given");
    });
    await t.step("the browser is closed, and the work goes on without it",async () => { await leave(); await until(() => existsSync(join(project,report)),"the report",30000); await delay(15000); await sleep(4 * hour); await delay(5000); });
    await t.step("after lunch another browser tells at first sight what is done, what waits and what failed",async () => {
        await open(); await shot("lunch");
        await says("발표 자료",/답변 필요.*몇 장으로/); await says("고객 의견",/오류 발생.*사용량 한도/); await until(async () => /오류 발생/.test(await card("고객 의견")),"the card in the main conversation says the same",3000);
        assert.doesNotMatch(await list().innerText(),/Attached files|\.ccc/);
        await list().getByRole("button",{name:/^완료 1/}).click(); await says("분기 보고서",/완료.*3분기 보고서\.md/); await shot("lunch-done");
    });
    await t.also("the question that is hours old takes its answer",async () => {
        await main().getByRole("button",{name:/10장/}).click(); await main().getByRole("button",{name:"답하기",exact:true}).click();
        await says("발표 자료",/10장으로 만들었습니다/); await shot("answered");
    });
    await t.also("\"어디까지 됐어?\": the main conversation knows of each thread, also why one failed",async () => {
        await type(main(),"어디까지 됐어?"); await log().getByText(/- 고객 의견|고객 의견: /).first().waitFor().catch(() => undefined); await shot("how-far");
        const told = await log().innerText(); assert.match(told,/고객 의견: .*usage limit/); await until(() => /"고객 의견"[^\n]*usage limit/.test(news.join("\n")),"the main conversation hears of the limit",10000);
    });
    await t.also("the made file is opened from its thread, and a change is asked for there",async () => {
        await row("분기 보고서").locator(".thread-main-button").click(); await beside().getByRole("log").getByText(/보고서를 만들었습니다/).first().waitFor(); await shot("report-thread");
        await beside().getByRole("log").getByRole("button",{name:/3분기 보고서\.md/}).first().click(); await page.getByText("매출은 120만 원입니다.").filter({visible:true}).first().waitFor({timeout:10000}); await shot("report");
        await page.keyboard.press("Escape"); await type(beside(),"제목을 바꿔 줘"); await until(() => readFileSync(join(project,report),"utf8").startsWith("# 3분기 매출 보고서"),"the change",10000); await beside().getByText("고쳤습니다.").waitFor(); await shot("changed");
    });
    await t.also("the limit has ended: the thread goes on, and no longer counts as failed",async () => {
        limited = false; await back(); await row("고객 의견").locator(".thread-main-button").click(); await beside().getByText(/사용량 한도/).waitFor(); await shot("limit-thread");
        await type(beside(),"이어서 해 줘"); await beside().getByText("답: 이어서 해 줘").waitFor(); await back(); await says("고객 의견",/실행 중.*마지막 답/); await shot("limit-over");
    });
    const claudes = () => t.programs().filter(p => /(?:^|[/\\ ])claude(?:\.exe)?"?(?: |$)/.test(p.command)).map(p => p.pid); let translating = [];
    await t.also("more work, and one is stopped after a change of mind",async () => {
        const before = claudes(); await type(main(),"맡겨 줘: 오래 번역, 오래 주소록"); await says("오래 번역",/작업 중/,30000); await says("오래 주소록",/작업 중/,30000);
        translating = claudes().filter(pid => !before.includes(pid));
        await row("오래 주소록").locator(".thread-main-button").click(); await beside().getByRole("button",{name:"멈추기"}).click(); await beside().getByText("멈췄습니다").waitFor({timeout:10000}); await shot("stopped"); await back(); await shot("stopped-list");
        assert.doesNotMatch(await stands("오래 주소록"),/작업 중/);
    });
    await t.also("the next morning: the program of one ended and the connection of another was away, and both say so",async () => {
        await type(main(),"맡겨 줘: 배송 의견, 주문 요약"); await says("배송 의견",/마지막 답/,30000); await says("주문 요약",/오류 발생.*Claude의 사용량 한도/,30000);
        t.models.codex.away(true); await row("배송 의견").locator(".thread-main-button").click(); await type(beside(),"다시 정리해 줘"); await beside().getByRole("button",{name:"멈추기"}).waitFor(); await leave();
        assert.equal(translating.length,1); process.kill(translating[0],"SIGKILL");
        await delay(35000); await sleep(17 * hour); await delay(5000); t.models.codex.away(false);
        await open(); await shot("morning");
        await page.getByText("홈",{exact:true}).first().click(); await shot("morning-home"); await page.locator(".tree .project").filter({hasText:name}).first().click(); await list().waitFor();
        await says("배송 의견",/오류 발생.*연결이 끊겨/); await says("오래 번역",/끊겼습니다/); assert.match(news.join("\n"),/"주문 요약"[^\n]*usage limit[^\n]*429/); assert.match(news.join("\n"),/"오래 번역"/);
    });
    await t.also("what was looked at is marked as done",async () => {
        for (const title of ["발표 자료","고객 의견"]) { await row(title).click({button:"right"}); await page.locator('[data-action="done"]:visible').last().click(); await until(async () => /^$|완료/.test(await stands(title)),title + " is done",10000); }
        await shot("marked");
    });
    await t.also("yesterday's work is found by a word",async () => {
        await page.keyboard.press("ControlOrMeta+k"); const box = page.locator("dialog.commands"); await box.waitFor(); await page.keyboard.insertText("120만"); await delay(1500); await shot("found-content");
        await page.keyboard.press("ControlOrMeta+a"); await page.keyboard.insertText("발표"); await box.locator("li").filter({hasText:"발표 자료"}).first().waitFor({timeout:5000}); await shot("found"); await page.keyboard.press("Enter"); await page.getByText("발표 자료를 10장으로 만들었습니다.").filter({visible:true}).first().waitFor({timeout:10000}); await shot("found-open");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
},{claude,codex});
