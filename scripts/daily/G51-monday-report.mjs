// G51: a team leader without code wants the report of the team made by itself every Monday at nine: made in words, set to Monday, shown before it goes out,
// answered, worded anew, stopped over the holidays, started again. Then a colleague renames the folder, and the computer is off on a Monday morning.
import { strict as assert } from "node:assert";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until, windows } from "./kit.mjs";

const day = 86400000;

await task("G51","월요일마다 저절로 나오는 팀 보고서",async t => {
    t.env.CCC_AUTOMATION = "1";
    t.without("docker");
    // The clock of the computer, as the server sees it. See G28.
    const offset = join(t.home,"offset"), clock = join(t.home,"clock.cjs"), set = by => writeFileSync(offset,String(by));
    set(0);
    writeFileSync(clock,`const { readFileSync } = require("node:fs"), Real = Date;
let read = 0, by = 0;
const now = () => { const at = Real.now(); if (Math.abs(at - read) > 200) { read = at; by = Number(readFileSync(${JSON.stringify(offset)},"utf8")) || 0; } return at + by; };
globalThis.Date = class Date extends Real { constructor(...a) { if (a.length) super(...a); else super(now()); } static now() { return now(); } };\n`);
    t.env.NODE_OPTIONS = "--require=" + JSON.stringify(clock);
    // Nine o'clock in Seoul is midnight in UTC.
    let monday = Math.ceil((Date.now() + day) / day) * day;
    while (new Date(monday).getUTCDay() !== 1) monday += day;
    /** So many weeks after the first Monday, some minutes past nine. */
    const week = (weeks, minutes = 1) => set(monday + weeks * 7 * day + minutes * 60000 - Date.now());

    let folder = t.folder("주간 보고",{files:{"김민수.txt":"이번 주: 고객 방문 3건\n","이서연.txt":"이번 주: 견적서 5건 발송\n"}});
    t.settleClaude(folder);
    let server = await t.serve(folder);
    // Windows gives no folder another name while a terminal stands in it. From now on CCC is started elsewhere.
    if (windows) { await server.stop(); server = await t.serve(); }
    const browser = await t.browser();
    let page = await browser.open(server.url);
    const press = (name, where = page) => where.getByRole("button",{name,exact:true}).first().click(), home = () => page.getByText("홈",{exact:true}).first().click();
    const plan = () => page.locator("[data-part=plan]"), notices = () => page.locator("[data-part=notices]"), block = name => page.locator(".auto-main").getByText(name,{exact:true});
    /** Only to look. */
    const look = (action, params = {}) => page.evaluate(async body => (await fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)})).json(),{...params,action});
    const runs = async () => (await look("automationRuns")).runs.sort((a,b) => a.createdAt - b.createdAt), rule = async () => (await look("automationList")).rules[0];
    /** As many runs as this, and the newest waits for the answer of the user. */
    const asks = (count, timeout) => until(async () => { const all = await runs(); return all.length === count && all.at(-1).status === "answer"; },`report ${count} waits for the answer`,timeout);
    async function answer() {
        await home();
        await notices().getByText("이대로 보내도 될까요?").waitFor();
        await press("실행 보기",notices());
        await page.locator(".auto-main").getByLabel("답변",{exact:true}).click();
        await page.keyboard.type("네");
        await press("답변 보내기");
        await until(async () => (await runs()).at(-1).status === "done","the report is done",10000);
    }
    const reported = () => t.said.claude.filter(s => s.text.includes("주간 보고서를 써")).map(s => s.text);

    await t.step("without Docker the page says what to choose, and keeps the sentence meanwhile",async () => {
        const words = "매주 월요일 아침 9시에 팀원들이 폴더에 넣은 파일로 보고서를 만들어 줘";
        await home();
        await plan().hover();
        await press("새 자동화",plan());
        await page.locator(".auto-main textarea, textarea:visible").first().click();
        await page.keyboard.type(words);
        await press("만들기");
        await press("허용하고 계속");
        await press("실행 환경 열기");
        await page.getByText("Docker 컨테이너",{exact:true}).first().click();
        await page.getByRole("option",{name:/^이 컴퓨터/}).first().click();
        await page.getByText("컨테이너 없이 내 계정 권한으로").first().waitFor();
        await home();
        await plan().hover();
        await press("새 자동화",plan());
        assert.equal(await page.locator("textarea:visible").first().inputValue(),words);
        await press("만들기");
        await page.locator(".auto-main").getByText("매일 09:00").waitFor();
    });
    await t.step("it is set to Monday, gets its text, and asks before it goes on",async () => {
        await block("매일 09:00").click();
        for (const name of ["일","화","수","목","금","토"]) await page.getByRole("checkbox",{name,exact:true}).click();
        await press("확인");
        await block("매주 월요일 09:00").waitFor();
        await block("변경 요약하기").click();
        await page.getByLabel("할 일",{exact:true}).fill("이 폴더의 파일을 읽고 주간 보고서를 써 주세요.");
        await press("확인");
        await press("블록 추가");
        await page.getByText("다른 블록…").click();
        await page.locator("dialog[open]").getByText("나에게 답 받기").click();
        await page.getByLabel(/^질문/).first().click();
        await page.keyboard.type("이대로 보내도 될까요?");
        await press("확인");
        await press("변경 적용");
        await until(async () => { const r = await rule(); return !r.changed && r.next === monday; },"the next run is Monday at nine");
        await t.picture(page,"made");
    });
    await t.step("on Monday it runs by itself and shows the report first",async () => {
        week(0);
        await asks(1);
        await answer();
        assert.equal(reported().length,1);
    });
    await t.step("a new text counts from the next Monday",async () => {
        await home();
        await plan().getByText("매일 변경 요약").click();
        await block("변경 요약하기").click();
        await page.getByLabel("할 일",{exact:true}).fill("이 폴더의 파일을 읽고 주간 보고서를 써 주세요. 이제부터는 표로.");
        await press("확인");
        await press("변경 적용");
        await until(async () => !(await rule()).changed,"applied");
        week(1);
        await asks(2);
        assert.match(reported().at(-1),/이제부터는 표로/);
        await answer();
    });
    await t.step("stopped over the holidays nothing runs, and nothing is made up for afterwards",async () => {
        await home();
        const on = plan().locator("input[type=checkbox], [role=switch]").first();
        await on.click({force:true});
        await until(async () => !(await rule()).enabled,"off");
        week(2); await page.waitForTimeout(2500);
        week(3); await page.waitForTimeout(2500);
        week(3,3 * 24 * 60);
        await on.click({force:true});
        await until(async () => (await rule()).next === monday + 4 * 7 * day,"the next one is the Monday after");
        await page.waitForTimeout(2500);
        assert.equal((await runs()).length,2);
    });
    await t.step("the folder was renamed: it says so, and the open list of folders offers the new place by itself",async () => {
        // The list is open from before, as it stays open for whoever looked at it once.
        await page.locator(".project").getByText("주간 보고",{exact:true}).first().click();
        await page.getByRole("button",{name:"더보기",exact:true}).last().click();
        await page.getByText("저장소",{exact:true}).last().click();
        await page.getByText("Git 없는 폴더").waitFor();
        // Nor does it while a program still works in the folder, and the Claude of the last reports is one.
        if (windows) {
            const {id:project} = (await look("projectList")).projects.find(p => p.name === "주간 보고");
            for (const {id} of (await look("sessionList",{project})).sessions.filter(s => s.state === "running")) { const own = {project,id,client:crypto.randomUUID()}; await look("sessionClaim",own); await look("sessionStop",own); }
            await delay(2000);
        }
        renameSync(folder,folder += " 1월");
        // The page looks at all projects every ten seconds.
        await page.getByRole("button",{name:"새 위치 연결",exact:true}).first().waitFor({timeout:15000});
        week(4);
        await until(async () => (await runs()).length === 3,"the run of this Monday");
        await home();
        await notices().getByText(/연결된 폴더를 찾을 수 없습니다/).waitFor();
        await t.picture(page,"renamed");
        await page.locator(".project").getByText("주간 보고",{exact:true}).first().click();
        await press("새 위치 연결");
        await page.getByLabel("새 위치",{exact:true}).click();
        await page.keyboard.type(folder);
        await press("연결");
        await page.getByText("새 위치로 연결했습니다.").waitFor();
    });
    await t.step("Claude asks about the new folder, and the first key counts",async () => {
        week(4,30);
        await home();
        await page.locator("[data-part=work], main").getByText("Claude · 주간 보고 · 답변 필요").first().click();
        await t.sees(page,"Trust this folder?");
        await page.locator('[data-panel="session"] .xterm-screen:visible').first().click();
        await page.keyboard.press("ArrowDown");
        await t.sees(page,/[❯>] Yes, I trust/,undefined,5000);
        await page.keyboard.press("Enter");
        await asks(3);
        await answer();
    });
    await t.step("the computer was off on Monday at nine: the report comes once when it is on again",async () => {
        await server.stop();
        await page.close();
        week(5,120);
        server = await t.serve(folder);
        page = await browser.open(server.url);
        await asks(4);
        await answer();
        assert.equal((await rule()).next,monday + 6 * 7 * day);
    });
    await server.stop();
});
