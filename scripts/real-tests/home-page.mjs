// 홈: what waits for the user, what goes on and what comes next, on one page, with the ways to the older pages.
// Real server, page and terminal owner of a built checkout. The Claude CLI is a stand-in and never asks a provider.
// PW=/path/to/playwright-core BIN=/path/to/chromium node scripts/real-tests/home-page.mjs [picture folder]
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
const { sandbox } = createRequire(import.meta.url)("./web-support.cjs");
const pictures = process.argv[2];

sandbox(async t => {
    const server = await t.serve(t.folder("shop-api")), [project] = (await server.api("projectList")).projects;
    const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1360,height:900},deviceScaleFactor:Number(process.env.SCALE ?? 1),
        colorScheme:process.env.THEME ?? "light"});
    const page = await t.page(context,server.url + "#v/home"), l = s => page.locator(s), part = id => l(`.home-part[data-part=${id}]`);
    const picture = async name => { if (pictures) await page.screenshot({path:join(pictures,name + ".png")}); };
    const home = () => l('[data-key="v:home"]').click();
    const rule = async (name, draft) => {
        let made = await server.api("automationCreate",{requestId:randomUUID(),name,project:project.id,draft});
        assert.deepEqual(made.problems.filter(p => !p.warning),[]);
        if (made.unread.length) made = await server.api("automationReview",{rule:made.id,hashes:made.unread.map(u => u.hash)});
        await server.api("automationActivate",{rule:made.id,revision:made.revision});
        return made.id;
    };

    await part("notices").waitFor({state:"hidden"});
    await part("work").getByText("진행 중인 일이 없습니다.").waitFor();
    await part("plan").getByText("아직 자동화가 없습니다.").waitFor();
    assert.equal(await l("aside [data-key^='v:']").evaluateAll(all => all.map(e => e.dataset.key).join()),"v:home,v:settings");
    await picture("1-빈 홈");
    console.log("PASS an empty home says what is not there, and the sidebar names one page");

    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone, clock = time => ({type:"schedule",settings:{time,days:[0,1,2,3,4,5,6],zone,missed:"skip"}});
    const step = (id,type,input) => ({id,type,input});
    const ask = await rule("배포 확인",{trigger:{type:"manual",settings:{}},limit:1,steps:[step("ask","ask",{question:"스테이징에 배포할까요?",choices:[{id:"yes",label:"예"},{id:"no",label:"아니요"}]})]});
    const wait = await rule("밤새 회귀 테스트",{trigger:{type:"manual",settings:{}},limit:1,steps:[step("wait","delay",{minutes:600})]});
    const morning = await rule("아침 이슈 정리",{trigger:clock("08:30"),limit:1,steps:[step("note","transform",{text:"x"})]});
    await rule("주간 의존성 점검",{trigger:clock("18:00"),limit:1,steps:[step("note","transform",{text:"x"})]});
    const off = await rule("꺼 둔 자동화",{trigger:clock("07:00"),limit:1,steps:[step("note","transform",{text:"x"})]});
    await server.api("automationEnable",{rule:off,enabled:false});
    await rule("웹훅 알림",{trigger:{type:"webhook",settings:{}},limit:1,steps:[step("note","transform",{text:"x"})]});
    for (const id of [ask,wait]) await server.api("automationStart",{rule:id,requestId:randomUUID()});
    const start = async (title, more = {}) => {
        const {id} = await server.api("sessionStart",{project:project.id,environment:"local",runtime:"shell",client:randomUUID(),requestId:randomUUID(),cols:80,rows:24,...more});
        await server.api("sessionRename",{project:project.id,session:id,title});
        return id;
    };
    const work = await start("결제 API 정리"), ended = await start("끝낼 세션");
    await part("work").locator(`[data-job="${work}"]`).waitFor();
    await part("work").locator(`[data-job="${ended}"]`).waitFor();
    await t.endNow(server,project.id,ended);
    await part("work").locator(`[data-job="${ended}"]`).waitFor({state:"detached"});
    await part("work").getByText("밤새 회귀 테스트").waitFor();
    assert.deepEqual(await part("plan").locator(".ui-row .ui-row-text > .ui-clip:first-child").allTextContents().then(all => all.sort()),["꺼 둔 자동화","밤새 회귀 테스트","배포 확인","아침 이슈 정리","웹훅 알림","주간 의존성 점검"]);
    assert.equal(await part("plan").locator(".ui-row",{hasText:"웹훅 알림"}).getByRole("button",{name:"실행",exact:true}).count(),0,"an event cannot be started by hand");
    const card = part("notices").locator(".inbox-card").filter({hasText:"스테이징에 배포할까요?"});
    await card.waitFor();
    await t.until(async () => await l('[data-key="v:home"] .count').textContent() === "1","the number in the sidebar");
    assert.equal(await part("notices").locator(".home-count").textContent(),"1");
    await picture("2-홈");
    console.log("PASS questions, running work and planned rules stand on one page, without what ended or is switched off");

    await card.getByRole("button",{name:"예",exact:true}).click();
    await card.waitFor({state:"detached"});
    await part("work").getByText("배포 확인").waitFor({state:"detached"});
    assert.equal(await part("notices").locator(".home-count").textContent(),"");
    console.log("PASS a question is answered on the page, and its run goes on");

    await part("plan").locator(`[data-rule="${morning}"]`).click();
    await l(".auto-main input").first().waitFor();
    await t.until(() => l(".auto-main input").evaluateAll(all => all.some(e => e.value === "아침 이슈 정리")),"the editor of the rule");
    assert.equal(await l('[data-key="v:home"]').getAttribute("aria-current"),"page");
    await picture("3-자동화를 연 화면");
    await home();
    await part("work").getByText("밤새 회귀 테스트").click();
    await l(".auto-main:visible").getByText("시간 대기").first().waitFor();
    await home();
    const enabled = async () => (await server.api("automationList")).rules.find(r => r.id === morning).enabled, onOff = part("plan").getByLabel("아침 이슈 정리 켜기");
    await onOff.click();
    await t.until(async () => !await enabled(),"switched off");
    await onOff.click();
    await t.until(enabled,"switched on again");
    const runs = async () => (await server.api("automationRuns",{rule:ask})).runs.length;
    await part("plan").locator(".ui-row",{hasText:"배포 확인"}).getByRole("button",{name:"실행",exact:true}).click();
    assert.equal(await runs(),1,"nothing starts before the user agrees");
    await l("dialog[open]").getByRole("button",{name:"실행",exact:true}).click();
    await t.until(async () => await runs() === 2,"one more run");
    await part("plan").getByRole("button",{name:"새 자동화"}).click();
    await l(".auto-main").getByRole("button",{name:"빈 자동화로 직접 만들기"}).click();
    await t.until(() => l(".auto-main input").evaluateAll(all => all.some(e => e.value === "새 자동화")),"a new rule");
    await home();
    await part("plan").getByRole("button",{name:"모두 보기"}).click();
    await l(".auto-list:visible").getByText("꺼 둔 자동화").waitFor();
    await home();
    await l(".home footer").getByRole("button",{name:"지난 알림"}).click();
    await l(".inbox-bar:visible").waitFor();
    await home();
    await part("work").locator(`[data-job="${work}"]`).click();
    await t.until(() => page.url().includes(work),"the session is open");
    await home();
    console.log("PASS every row leads to its own place, and home leads back");

    // The page itself becomes the editor. Nothing is kept before the user says so.
    const homes = async item => { await l(".home-switch > button").first().click(); await l(".ui-menu:popover-open").locator(item).click(); };
    const edit = () => homes('[data-action="edit-home"]'), bar = l(".home-bar");
    const stored = async () => (await server.api("dashboardList",{kind:"dashboard"})).items.filter(i => !i.builtin);
    await edit();
    await bar.waitFor();
    assert.equal(await part("board").locator(".dash-widget").count(),0,"the standard widgets are not repeated");
    await l('[data-hide="plan"]').click();
    await part("plan").waitFor({state:"hidden"});
    await bar.getByRole("button",{name:"취소",exact:true}).click();
    await bar.waitFor({state:"detached"});
    await part("plan").waitFor();
    assert.deepEqual(await stored(),[],"cancelling keeps nothing");
    await edit();
    await l('[data-hide="plan"]').click();
    await bar.getByRole("button",{name:"완료",exact:true}).click();
    await bar.waitFor({state:"detached"});
    await part("plan").waitFor({state:"hidden"});
    assert.deepEqual((await stored()).map(i => i.doc.home.hidden),[["plan"]]);
    await edit();
    await l('[data-action="add"]').click();
    await l(".ui-menu:popover-open").getByRole("menuitem").first().click();
    await bar.getByRole("button",{name:"완료",exact:true}).click();
    await bar.waitFor({state:"detached"});
    await part("plan").waitFor();
    console.log("PASS the page is arranged in place, kept with 완료 and left alone with 취소");
    const doc = {schemaVersion:1,id:"mine",title:"내 홈",columns:12,widgets:[{id:"usage",type:"ccc.changedRepositories",rect:[0,0,12,2]}]};
    await server.api("dashboardSave",{kind:"dashboard",id:"mine",base:0,doc});
    await server.api("dashboardSelect",{kind:"dashboard",id:"mine"});
    await homes('[data-home="mine"]');
    await part("board").locator('.dash-widget[data-id="usage"]').getByText(/저장소|작업 사본/).first().waitFor();
    await picture("4-내 위젯");
    await page.setViewportSize({width:390,height:800});
    await page.waitForTimeout(300);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await picture("5-좁은 화면");
    console.log("PASS widgets that the user saved follow below, also in a narrow window");
});
