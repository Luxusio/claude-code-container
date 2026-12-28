// E7: an automation out of blocks: tried, on, started by the clock, changed, off, missed while the computer was off, failed, deleted. And one that an AI makes.
import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { delay, task, until } from "./kit.mjs";
import { replies } from "../real-tests/fixtures/claude-model.mjs";

const { pickFrom } = createRequire(import.meta.url)("../real-tests/pick.cjs");
const zone = "Asia/Seoul", clock = at => new Date(at).toLocaleTimeString("en-GB",{timeZone:zone,hour:"2-digit",minute:"2-digit"});
/** The next whole minute that is at least so many seconds away. */
const soon = seconds => Math.ceil((Date.now() + seconds * 1000) / 60000) * 60000;

/** What the model does next. The real Claude Code looks a tool of CCC up before it can call it. */
let plan = [], broken = false, offered = "";
const jobs = [];
replies.push(({text,results,use}) => {
    const wish = /The user wrote:\n(.*)/.exec(text)?.[1], work = /^(.*)\n\n\(This task comes from an automation/s.exec(text)?.[1];
    if (work && broken) return {status:400,message:"Your credit balance is too low to access the Anthropic API."};
    if (wish) plan = [["automation_guide",{}],["automation_save",{words:wish,name:"창고 점검",definition:{trigger:{type:"schedule",settings:{zone,time:offered,days:[0,1,2,3,4,5,6],missed:"once"}},limit:1,
        steps:[{id:"look",type:"session.delegate",title:"창고 점검",input:{runtime:"claude",environment:"local",prompt:"창고를 점검해 줘"}}]}}],["finish_task",{result:"매일 " + offered + "에 창고를 점검합니다."}]];
    else if (work) { jobs.push(work); plan = [["finish_task",{result:"다 했습니다: " + work}]]; }
    else if (!results.length || !plan.length) return undefined;
    const names = plan.map(([name]) => "mcp__ccc_agent__" + name);
    if (wish || work) return [use("ToolSearch",{query:"select:" + names.join(","),max_results:names.length})];
    return [use(names[0],plan.shift()[1])];
});

await task("E7","자동화 만들고 쓰기",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), name = "아침마다 가게 문을 열고 어제 들어온 주문을 정리해서 알려 주기", job = "가게 문을 열고 어제 주문을 정리해 줘";
    t.settleClaude(project);
    const {open} = await t.browser(), main = () => page.locator(".auto-main"), dialog = () => page.locator("dialog[open]"), block = id => main().locator(`[data-block=${id}]`);
    let server, page;
    const press = (label, where = main()) => where.getByRole("button",{name:label,exact:true}).click();
    const home = () => page.getByText("홈",{exact:true}).first().click();
    const api = (action, more = {}) => page.evaluate(async ([action,more]) => (await fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...more})})).json(),[action,more]);
    const rule = async title => (await api("automationList")).rules.find(r => r.name === title), runs = async title => (await api("automationRuns",{rule:(await rule(title)).id})).runs;
    const start = async env => { server = await t.serve(project,env ? {env} : undefined); page = await open(server.url); };
    const list = async () => { await home(); await page.locator("[data-part=plan]").hover(); await press("모두 보기",page); };
    const openRule = async title => { await list(); await page.locator(".auto-rule",{hasText:title}).click(); await block("when").waitFor(); };
    /** What a person reads is Korean sentences and no documents. */
    const plain = async where => { const text = await where.innerText(); assert(!/[{}]|undefined|\[object|Error:/.test(text),text); return text; };
    const trial = async () => { await press("한 번 실행해 보기"); await dialog().getByText("실제로 실행합니다",{exact:false}).waitFor(); await plain(dialog()); };

    await t.step("without CCC_AUTOMATION=1 nothing of it is offered",async () => {
        await start();
        await home();
        await page.getByText("무엇을 도와드릴까요?").waitFor();
        assert(!(await page.locator("body").innerText()).includes("자동화"));
        await t.picture(page,"01-default");
        await server.stop();
    });
    await t.step("home leads to a new automation, and new work runs on this computer",async () => {
        await start({CCC_AUTOMATION:"1"});
        await page.getByText("계정 및 설정").click();
        const areas = page.getByRole("navigation",{name:"설정 구역"});
        await areas.getByText("고급",{exact:true}).click();
        await areas.getByText("실행 환경",{exact:true}).click();
        await pickFrom(page.getByLabel("모든 프로젝트"),"local");
        await home();
        await t.picture(page,"02-home");
        await page.locator("[data-part=plan]").hover();
        await press("새 자동화",page);
        await main().getByLabel("무엇을 자동으로 할까요?").waitFor();
    });
    let due;
    await t.step("an automation out of blocks",async () => {
        await press("빈 자동화로 직접 만들기");
        await main().getByLabel("자동화 이름").fill(name);
        await block("when").locator(".auto-face").click();
        await pickFrom(main().getByLabel("시작 조건"),"schedule");
        due = soon(150);
        await main().getByLabel("시각").fill(clock(due));
        for (const day of ["일","토"]) await main().getByLabel(day,{exact:true}).check();
        await t.picture(page,"03-when");
        await press("확인");
        await block("when").getByText("매일 " + clock(due)).waitFor();
        await main().locator("[data-key=add-steps]").click();
        await page.getByRole("menuitem",{name:"AI에게 맡기기",exact:true}).click();
        await main().getByLabel("할 일").fill(job);
        await press("확인");
        await block("crew").locator(".auto-face").click();
        await main().getByRole("switch",{name:"끝나면 알리기"}).check();
        await t.picture(page,"04-crew");
        await press("확인");
    });
    await t.step("a trial right away, first refused, runs once and shows its result, and the automation stays off",async () => {
        await trial();
        await t.picture(page,"05-trial");
        await press("취소",dialog());
        await trial();
        await press("실행",dialog());
        await press("허용하고 계속",dialog());
        await main().getByText("다 했습니다: " + job,{exact:true}).waitFor({timeout:60000});
        await main().locator(".auto-bar .ui-badge[data-state=done]").waitFor();
        await t.picture(page,"06-result");
        assert.deepEqual([jobs.length,(await runs(name)).length,(await rule(name)).enabled],[1,1,false]);
    });
    await t.step("turned on with a double click, it is on once",async () => {
        await page.getByRole("tab",{name:"블록",exact:true}).click();
        await main().getByRole("button",{name:"켜기",exact:true}).dblclick();
        await until(async () => (await rule(name)).enabled,"it is on");
        await main().getByRole("switch",{name:"켜짐"}).waitFor();
        assert(Date.now() < due,"the computer was too slow for this check");
        await home();
        await page.locator("[data-part=plan]").getByText(name).waitFor();
        await t.picture(page,"07-home-on");
    });
    await t.step("at its time it starts by itself, once, and the result can be read",async () => {
        await delay(due - Date.now());
        await until(async () => (await runs(name)).length === 2,"a start at its time",10000);
        await until(async () => (await runs(name)).every(r => r.status === "done"),"its end",60000);
        await delay(8000);
        assert.deepEqual([jobs.length,(await runs(name)).length],[2,2]);
        await openRule(name);
        await press("실행 기록");
        await main().locator(".auto-runs button").nth(1).waitFor();
        await t.picture(page,"08-runs");
        await main().locator(".auto-runs button").first().click();
        await main().getByText("다 했습니다: " + job,{exact:true}).waitFor();
    });
    await t.step("the notice of the end leads to the automation",async () => {
        await list();
        await home();
        await page.locator(".home-switch button").first().click();
        await page.getByRole("menuitem",{name:"지난 알림"}).click();
        await pickFrom(page.getByLabel("표시할 알림"),"all");
        await page.getByText("다 했습니다: " + job).filter({visible:true}).first().waitFor();
        await t.picture(page,"09-notices");
        await page.getByRole("button",{name:"실행 보기"}).filter({visible:true}).first().click();
        // The run of the notice, not the page as it was left.
        await main().getByText("다 했습니다: " + job,{exact:true}).waitFor();
        await t.picture(page,"10-from-notice");
    });
    await t.step("an AI makes one out of a sentence, and it can be turned off at once",async () => {
        await list();
        await page.locator(".auto-list").getByRole("button",{name:"새 자동화"}).click();
        // The time comes while the computer is off. See below.
        due = soon(150);
        offered = clock(due);
        await main().getByLabel("무엇을 자동으로 할까요?").fill("매일 " + offered + "에 창고를 점검해 줘");
        await press("만들기");
        await main().getByText("AI가 자동화를 만들고",{exact:false}).waitFor();
        await t.picture(page,"11-ai-works");
        await main().getByText("라는 말로 AI가 만들었습니다",{exact:false}).waitFor({timeout:60000});
        await t.picture(page,"12-ai-made");
        await block("when").getByText("매일 " + offered).waitFor();
        await press("끄기");
        await until(async () => !(await rule("창고 점검")).enabled,"it is off");
    });
    await t.step("changed while it is on, it goes on with the change after it is applied",async () => {
        await openRule(name);
        await block("when").locator(".auto-face").click();
        await main().getByLabel("시각").fill(clock(due));
        await press("확인");
        await t.picture(page,"13-changed");
        await press("변경 적용");
        await until(async () => { const r = await rule(name); return r.enabled && r.active === 2 && !r.changed; },"the change is applied");
    });
    await t.step("what the computer missed while it was off runs once afterwards, and what is turned off does not",async () => {
        await server.stop();
        await page.close();
        assert(Date.now() < due,"the computer was too slow for this check");
        await delay(due + 5000 - Date.now());
        await start({CCC_AUTOMATION:"1"});
        await until(async () => { const all = await runs(name); return all.length === 3 && all.every(r => r.status === "done"); },"the missed run",60000);
        await delay(8000);
        assert.deepEqual([(await runs(name)).length,(await runs("창고 점검")).length,jobs.length],[3,0,3]);
    });
    await t.step("a failure of the AI is told on 홈 with a way on",async () => {
        broken = true;
        await openRule(name);
        await trial();
        await press("실행",dialog());
        await home();
        const notice = page.locator("[data-part=notices]");
        await notice.getByText("오류",{exact:false}).waitFor({timeout:60000});
        await t.picture(page,"14-failed");
        await plain(notice);
        const cut = await notice.locator(".inbox-card").first().getByRole("button").evaluateAll(all => all.filter(b => b.getBoundingClientRect().bottom > b.closest(".tile-body").getBoundingClientRect().bottom + .5).map(b => b.textContent));
        assert.deepEqual(cut,[],"no button is cut off");
        await notice.getByRole("button",{name:"세션 열기"}).click();
        await page.locator('[data-panel="session"]').waitFor();
        await delay(1500);
        await t.picture(page,"15-failed-session");
    });
    await t.step("deleted after a question, both are gone",async () => {
        for (const title of [name,"창고 점검"]) {
            await openRule(title);
            await page.getByRole("button",{name:"자동화 메뉴"}).click();
            await page.getByRole("menuitem",{name:"삭제"}).click();
            await t.picture(page,"16-delete");
            await press("삭제",dialog());
            await until(async () => !await rule(title),"it is gone");
        }
        await t.picture(page,"17-empty");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
