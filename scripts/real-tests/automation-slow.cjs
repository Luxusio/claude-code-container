// The automation panel inside the real page of a built server, in a temporary HOME: answers that fail or come late, and documents
// and code that are wrong. Every part runs, also after another one failed.
// Env: PW (playwright-core), BIN (Chromium), SHOTS (folder for pictures).
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");

const step = (id, type, input = {}, more = {}) => ({id,type,input,...more});
const manual = {type:"manual",settings:{}};
sandbox(async t => {
    const server = await t.serve(t.folder("app"));
    const project = (await server.api("projectList")).projects[0].id;
    const make = (name, steps) => server.api("automationCreate",{requestId:crypto.randomUUID(),name,project,draft:{trigger:manual,steps,limit:3}});
    const read = ({id}) => server.api("automationRead",{rule:id});
    async function run(rule) {
        let {revision,unread} = await read(rule);
        if (unread.length) ({revision} = await server.api("automationReview",{rule:rule.id,hashes:unread.map(u => u.hash)}));
        await server.api("automationActivate",{rule:rule.id,revision});
        await server.api("automationStart",{rule:rule.id,requestId:crypto.randomUUID()});
        await t.until(async () => (await server.api("automationRuns",{rule:rule.id})).runs.some(r => r.endedAt || r.status === "failed"),"run of " + rule.id);
    }
    const first = await make("첫째",[step("note","transform",{text:"안녕"})]), second = await make("둘째",[step("note","transform",{text:"안녕"})]);
    const throwing = await make("던지기",[step("code","code",{},{code:"export default async function () { throw new Error('boom 42'); }",grants:[]})]);
    await run(first);
    await run(throwing);

    const {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1280,height:860}});
    const page = await t.page(context,server.url);
    const main = page.locator(".auto-main"), body = page.locator(".auto-body"), runs = page.locator(".auto-runs button");
    const limit = page.getByLabel("동시 실행 수"), dialog = page.locator("dialog");
    const press = name => page.getByRole("button",{name,exact:true}).click();
    const tab = name => page.getByRole("tab",{name,exact:true}).click();
    const shot = name => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,"slow-" + name + ".png")}) : undefined;
    const defects = async () => assert.equal(await page.locator(".ui-notice.defect").count(),0,"no error of CCC");
    async function rule(name) {
        await page.locator(".auto-rule",{hasText:name}).click();
        await t.until(async () => await page.getByLabel("자동화 이름").inputValue().catch(() => "") === name,"rule " + name);
        await limit.waitFor();
    }
    /** Answers the next request of this kind late or not at all. */
    async function next(action, handle) {
        let used = false;
        await page.route("**/api",route => {
            if (used || route.request().postDataJSON()?.action !== action) return route.fallback();
            used = true;
            return handle(route);
        });
    }
    const late = time => async route => { await t.delay(time); await route.fallback(); };
    const cut = route => route.abort("connectionreset");
    const parts = {
        "a run that could not be loaded says so and leads back": async () => {
            await rule("첫째");
            await tab("실행 기록");
            await next("automationRun",cut);
            await runs.first().click();
            await body.locator(".ui-notice").waitFor();
            await shot("failed-run");
            await tab("실행 기록");
            await runs.first().waitFor();
            await next("automationRun",cut);
            await runs.first().click();
            await body.locator(".ui-notice").waitFor();
            await press("← 목록");
            await runs.first().waitFor();
        },
        "the list comes back although a run is still being read": async () => {
            await rule("첫째");
            await tab("실행 기록");
            await runs.first().waitFor();
            await next("automationRun",late(1000));
            await runs.first().click();
            await t.delay(200);
            await tab("실행 기록");
            await runs.first().waitFor();
            await t.delay(1200);
            assert.equal(await runs.count(),1,"the late run does not replace the list");
        },
        "the tab of the runs leads from a run to the list": async () => {
            await rule("첫째");
            await tab("실행 기록");
            await runs.first().click();
            await main.getByText("이벤트 내용과 ID").waitFor();
            await tab("실행 기록");
            await runs.first().waitFor();
        },
        "an import works while a rule is still opening": async () => {
            await next("automationChoices",late(1000));
            await page.locator(".auto-rule",{hasText:"둘째"}).click();
            await t.delay(400);
            await press("가져오기");
            await t.delay(1200);
            await page.getByLabel("가져올 내용").click();
            await main.getByRole("heading",{name:"자동화 가져오기"}).waitFor();
        },
        "an import without the days of its schedule can be corrected in the form": async () => {
            const days = {type:"schedule",settings:{time:"09:00",zone:"Asia/Seoul",missed:"once"}};
            await press("가져오기");
            const open = async value => { await page.getByLabel("가져올 내용").fill(JSON.stringify(value)); await press("열기"); };
            await open({trigger:manual,when:{},steps:[],limit:3});
            await main.getByText("자동화 문서가 아닙니다.",{exact:false}).waitFor();
            await open({trigger:days,steps:[],limit:3});
            await page.getByLabel("월",{exact:true}).check();
            await defects();
            await shot("days");
        },
        "a program that throws is not called a mistake in the form": async () => {
            await rule("던지기");
            await tab("실행 기록");
            await runs.first().click();
            await main.getByText("TypeScript 코드가 오류로 끝났습니다.",{exact:false}).waitFor();
            await main.locator("pre").getByText("boom 42",{exact:true}).first().waitFor();
            await shot("thrown");
        },
        "what is typed during a save is not lost": async () => {
            await rule("첫째");
            await limit.fill("4");
            await next("automationSave",late(1000));
            await press("저장");
            await t.delay(200);
            await limit.fill("7");
            await main.getByText("적용 전 변경 있음",{exact:false}).waitFor();
            assert.deepEqual([(await read(first)).definition.limit,await limit.inputValue()],[4,"7"]);
            await page.locator(".auto-rule",{hasText:"둘째"}).click();
            await dialog.getByText("저장하지 않은 변경을 버릴까요?").waitFor();
            await dialog.getByRole("button",{name:"취소"}).click();
            await dialog.waitFor({state:"detached"});
            await press("저장");
            await t.until(async () => (await read(first)).definition.limit === 7,"the second save");
        },
        "what is typed while a rule is applied is not lost": async () => {
            await rule("둘째");
            await limit.fill("4");
            await next("automationActivate",late(1000));
            await press("적용하고 켜기");
            await t.until(async () => (await read(second)).definition.limit === 4,"the save");
            await t.delay(300);
            await limit.fill("7");
            await main.getByText("적용한 버전 1").waitFor();
            assert.deepEqual([(await read(second)).definition.limit,await limit.inputValue()],[4,"7"]);
            await press("저장");
            await t.until(async () => (await read(second)).definition.limit === 7,"the save after it was applied");
        },
        "a rule that is applied does not take the place of another one": async () => {
            await rule("둘째");
            await limit.fill("5");
            await press("저장");
            await t.until(async () => (await read(second)).definition.limit === 5,"the save");
            await t.delay(300);
            await next("automationActivate",late(1000));
            await press("적용하고 켜기");
            await t.delay(200);
            await rule("첫째");
            await t.until(async () => (await read(second)).active === 2,"the second version");
            await t.delay(500);
            assert.equal(await page.getByLabel("자동화 이름").inputValue(),"첫째");
        },
        "the number of permissions follows the boxes": async () => {
            await press("새 자동화");
            await page.getByLabel("단계 추가").selectOption("code");
            const allowed = page.locator("summary",{hasText:"허용한 작업"});
            await allowed.click();
            const box = page.locator(".auto-grants input").first();
            await box.check();
            assert.equal(await allowed.textContent(),"허용한 작업 1개");
            await box.uncheck();
            assert.equal(await allowed.textContent(),"허용한 작업 0개");
        },
    };
    const failed = [];
    for (const [name,part] of Object.entries(parts)) {
        // A new page, so that what one part left behind does not decide about the next one.
        await page.unrouteAll({behavior:"ignoreErrors"});
        await page.goto("about:blank");
        await page.goto(server.url);
        await page.locator('[data-key="v:automation"]').click();
        await page.locator(".auto-rule").first().waitFor();
        try { await part(); console.log("ok   " + name); }
        catch (error) { failed.push(name); console.log("FAIL " + name + ": " + error.message.split("\n")[0]); }
    }
    assert.deepEqual(failed,[]);
    console.log("PASS automation with late answers and wrong documents");
});
