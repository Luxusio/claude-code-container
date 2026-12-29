// G28: automations, connections, an issue list and a plugin after weeks of use: the clock is set back, an event comes several times, a rule goes off or
// away while it runs, its connection is gone, the service has many issues, is slow or broken, and the plugin of a step is updated and removed at work.
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { github, jira } from "../real-tests/integration-standins.mjs";
import { delay, task, until } from "./kit.mjs";

const kit = createRequire(import.meta.url), { pickFrom } = kit("../real-tests/pick.cjs"), { writeKit } = kit("../real-tests/plugin-kit.cjs");
const token = "right-token", hour = 3600000;

await task("G28","자동화와 연동을 몇 주 쓰기",async t => {
    t.env.CCC_AUTOMATION = "1";
    // The clock of the computer, as the server sees it.
    const offset = join(t.home,"offset"), clock = join(t.home,"clock.cjs"), set = by => writeFileSync(offset,String(by));
    set(0);
    writeFileSync(clock,`const { readFileSync } = require("node:fs"), Real = Date;
let read = 0, by = 0;
const now = () => { const at = Real.now(); if (Math.abs(at - read) > 200) { read = at; by = Number(readFileSync(${JSON.stringify(offset)},"utf8")) || 0; } return at + by; };
globalThis.Date = class Date extends Real { constructor(...a) { if (a.length) super(...a); else super(now()); } static now() { return now(); } };\n`);
    // The home of a Windows user has spaces in its name, and Node parts these words at them.
    t.env.NODE_OPTIONS = "--require=" + JSON.stringify(clock);
    const hub = await github(token), tracker = await jira(token,Array.from({length:510},(_,n) => ({key:"SHOP-" + (n + 1),title:"주문 화면 고치기 " + (n + 1)})));
    hub.issues.push({number:1,title:"지난 이슈",repository:"team/app",created_at:"2026-01-01T00:00:00Z"});
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project);
    const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url);
    const main = page.locator(".auto-main"), box = page.locator("dialog[open]").last(), notices = page.locator("[data-part=notices]"), panel = page.locator(".ccc-integrations section:not([hidden])");
    const press = (where, name) => where.getByRole("button",{name,exact:true}).first().click(), home = () => page.getByText("홈",{exact:true}).first().click();
    /** Only to look. */
    const look = (action, more = {}) => page.evaluate(async ([action,more]) => (await fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...more})})).json(),[action,more]);
    const rule = async name => (await look("automationList")).rules.find(r => r.name === name);
    const runs = async name => (await look("automationRuns",{})).runs.filter(r => r.name === name);
    const list = async () => { await home(); await page.locator("[data-part=plan]").hover(); await press(page,"모두 보기"); };
    const openRule = async name => { await list(); await page.locator(".auto-rule",{hasText:name}).click(); await main.locator("[data-block=when]").waitFor(); };
    /** Takes in what a colleague sent, and turns it on. */
    async function bring(name, draft) {
        await list();
        // Before the first automation the page asks what it should do, and the list with the import is behind an empty one.
        if (!(await look("automationList")).rules.length) { await press(page,"빈 자동화로 직접 만들기"); await press(page,"← 자동화 목록"); }
        await press(page,"가져오기");
        await page.getByLabel("가져올 내용").fill(JSON.stringify(draft));
        await press(page,"열기");
        await main.getByLabel("자동화 이름").fill(name);
        const crew = main.locator("[data-block=crew]");
        if (await crew.getByText("프로젝트를 고르세요").count()) {
            await crew.locator(".auto-face").click();
            await pickFrom(crew.getByLabel("프로젝트",{exact:true}),(await look("projectList")).projects[0].id);
            await press(main,"확인");
        }
        await main.getByRole("button",{name:"켜기",exact:true}).click();
        const agree = box.getByRole("button",{name:"허용하고 계속"});
        await until(async () => await agree.isVisible() ? (await agree.click(),false) : (await rule(name))?.enabled,name + " is on");
    }
    async function section(name) { await page.locator("#settings").click(); await page.locator(".sections").getByText(name,{exact:true}).click(); }
    async function connections() { await section("연동"); await page.getByRole("tab",{name:"연결",exact:true}).click(); }
    const claude = words => t.said.claude.filter(s => s.text.includes(words)).length;

    await t.step("two services are connected",async () => {
        await connections();
        for (const [kind,name,url] of [["github","회사 GitHub",hub.url],["jira-server","회사 Jira",tracker.url]]) {
            await press(panel,"연결 추가");
            await pickFrom(panel.getByLabel(/^서비스/),kind);
            for (const [label,value] of [["이름",name],["주소",url],["토큰",token]]) await panel.getByLabel(new RegExp("^" + label)).fill(value);
            await press(panel,"저장");
            await panel.locator(".ig-item").filter({hasText:name}).getByText("토큰 저장됨").waitFor();
        }
    });
    await t.also("made while the clock was nine hours ahead, it still starts after the clock is right again",async () => {
        set(9 * hour);
        await delay(500);
        await bring("매분 점검",{trigger:{type:"schedule",settings:{zone:"Asia/Seoul",every:1,missed:"once"}},limit:3,steps:[{id:"a",type:"transform",title:"적기",input:{x:1}}]});
        await until(async () => (await runs("매분 점검")).length,"a start while it is ahead",75000);
        set(0);
        await delay(1000);
        const before = (await runs("매분 점검")).length;
        await until(async () => (await runs("매분 점검")).length > before,"a start after it was set back",75000);
        await home();
        await t.picture(page,"01-clock");
        await page.locator("[data-part=plan] .ui-row",{hasText:"매분 점검"}).getByRole("switch").click();
        await until(async () => !(await rule("매분 점검")).enabled,"it is off");
    });
    await t.also("the same event three times at once is one run, and off or deleted, what runs still ends once",async () => {
        const draft = {trigger:{type:"webhook",settings:{}},limit:2,notify:true,steps:[{id:"work",type:"session.delegate",title:"주문 보기",input:{runtime:"claude",environment:"local",prompt:"주문을 봐 줘 {{event.data.n}}"}}]};
        await bring("주문 알림",draft);
        await main.locator("[data-block=when] .auto-face").click();
        await main.getByRole("button",{name:/비밀 값.*만들기/}).click();
        await main.getByText("Authorization: Bearer ",{exact:false}).waitFor();
        const text = await main.innerText(), url = /http:\/\/127\.0\.0\.1:\d+\/\S+/.exec(text)[0], secret = /Bearer (\S+)/.exec(text)[1];
        const send = (id, n) => fetch(url,{method:"POST",headers:{Authorization:"Bearer " + secret,"X-CCC-Delivery":id,"Content-Type":"application/json"},body:JSON.stringify({n})}).then(r => r.status);
        assert((await Promise.all(["a","a","a"].map(id => send(id,"첫째")))).every(s => s < 300));
        await send("b","둘째");
        await until(async () => (await runs("주문 알림")).length === 2,"two runs");
        await openRule("주문 알림");
        await main.getByRole("switch",{name:"켜짐"}).click();
        await until(async () => !(await rule("주문 알림")).enabled,"it is off");
        assert.equal(await send("c","셋째"),409);
        await until(async () => (await runs("주문 알림")).every(r => r.status === "done"),"both end",60000);
        await main.getByRole("button",{name:"켜기",exact:true}).click();
        await until(async () => (await rule("주문 알림")).enabled,"it is on again");
        await send("a","첫째");
        await send("d","넷째");
        await until(async () => (await runs("주문 알림")).length === 3,"only the new one");
        await openRule("주문 알림");
        await page.getByRole("button",{name:"자동화 메뉴"}).click();
        await page.getByRole("menuitem",{name:"삭제"}).click();
        await press(box,"삭제");
        await until(async () => !await rule("주문 알림"),"it is gone");
        assert.equal(await send("e","다섯째"),401);
        await until(async () => (await runs("주문 알림")).every(r => r.status === "done"),"the last one ends",60000);
        assert.deepEqual(["첫째","둘째","셋째","넷째","다섯째"].map(n => claude("주문을 봐 줘 " + n)),[1,1,0,1,0]);
        await home();
        await t.picture(page,"02-events");
    });
    await t.also("its connection is deleted: the home says that it is gone and what to do, not that a name is missing",async () => {
        await bring("새 이슈 정리",{trigger:{type:"issue.assigned",settings:{connection:"회사 GitHub",query:"is:open assignee:@me",everySeconds:30}},limit:2,steps:[{id:"a",type:"transform",title:"적기",input:{key:"{{issue.key}}"}}]});
        await until(async () => (await runs("새 이슈 정리")).length === 1,"the issue that is there starts it");
        await connections();
        await press(panel.locator(".ig-item").filter({hasText:"회사 GitHub"}),"연결 삭제");
        await press(box,"삭제");
        await panel.getByText("회사 GitHub").first().waitFor({state:"detached"});
        await home();
        await notices.getByText("고른 연결이 없습니다. 지웠거나 이름을 바꿨을 수 있습니다. 다른 연결을 고르세요.",{exact:false}).waitFor({timeout:35000});
        await t.picture(page,"03-connection-gone");
        await press(notices,"자동화 열기");
        await main.getByText("고른 연결이 없습니다",{exact:false}).first().waitFor();
    });
    await t.also("a list of 510 issues from a service that is broken, then slow, then well",async () => {
        const issues = page.locator('.tile[data-part^="widget:issues"]'), options = issues.getByRole("button",{name:"목록 메뉴"});
        const again = async () => { await options.click(); await page.getByRole("menuitem",{name:"새로 읽기"}).click(); };
        await home();
        await press(page,"목록 만들기");
        await press(box,"만들기");
        const agree = box.getByRole("button",{name:"허용하고 계속"});
        await until(async () => await agree.isVisible() ? (await agree.click(),false) : issues.isVisible(),"the list");
        await issues.getByText("처음 20개만 표시합니다.").waitFor();
        // The list is drawn once more when the page has heard of the automation that was made with it.
        await delay(2000);
        tracker.faults.push({match:"/search",status:500});
        await again();
        await issues.getByText("회사 Jira에서 오류가 발생했습니다 (500). 잠시 뒤 다시 시도하세요.",{exact:false}).waitFor();
        tracker.faults.push({match:"/search",delay:20000});
        await again();
        // It takes longer than ten seconds, so the user has to see all the time that it works.
        await until(async () => await options.getAttribute("aria-busy") === "true","the list shows that it reads",1000);
        await t.picture(page,"04-slow");
        await delay(11000);
        assert.equal(await options.getAttribute("aria-busy"),"true","after eleven seconds too");
        await issues.getByText("회사 Jira의 응답이 늦어 중단했습니다. 잠시 뒤 다시 시도하세요.",{exact:false}).waitFor({timeout:10000});
        assert.equal(await options.getAttribute("aria-busy"),null);
        await t.picture(page,"05-late");
        await press(issues,"다시 시도");
        await issues.getByText("응답이 늦어 중단했습니다",{exact:false}).waitFor({state:"detached"});
        await issues.getByText("SHOP-1 · ",{exact:false}).first().waitFor();
    });
    const card = page.locator('.plugin-card[data-id="ship"]'), folder = join(t.home,"배송 도구"), done = join(t.home,"done"), slow = join(t.home,"slow"), lines = () => readFileSync(done,"utf8").split("\n").filter(Boolean);
    /** A step that writes one line, after some seconds if `slow` says so. */
    const write = version => writeKit(folder,{name:"ship",version,title:"배송",provides:["steps"],main:`import { appendFileSync, readFileSync } from "node:fs";
export function activate(context) {
    context.register("steps",{id:"send",title:"보내기",effect:"write",input:{type:"object",properties:{}},output:{type:"object",properties:{}},async execute() {
        await new Promise(next => setTimeout(next,Number(readFileSync(${JSON.stringify(slow)},"utf8"))));
        appendFileSync(${JSON.stringify(done)},"${version}\\n");
        return {output:{}};
    }});
}`});
    const run = async () => { await openRule("배송 접수"); await press(main,"한 번 실행해 보기"); await press(box,"실행"); await until(async () => (await runs("배송 접수"))[0]?.status === "running","it runs"); };
    await t.also("the plugin of a step has a new version while the step works: it ends once, and the next run is of the new one",async () => {
        write("1.0.0"); writeFileSync(done,""); writeFileSync(slow,"6000");
        await section("플러그인");
        await press(page,"플러그인 추가");
        await box.getByRole("tab",{name:"폴더"}).click();
        await box.getByLabel("폴더의 전체 경로").fill(folder);
        await press(box,"추가");
        await press(card,"확인하고 켜기");
        await card.getByText("사용 중",{exact:true}).waitFor();
        await bring("배송 접수",{trigger:{type:"manual",settings:{}},limit:3,steps:[{id:"s",type:"ship/send",title:"송장 보내기",input:{}}]});
        await run();
        write("1.1.0");
        await until(async () => (await runs("배송 접수"))[0].status === "done","its end",20000);
        assert.deepEqual(lines(),["1.0.0"]);
        writeFileSync(slow,"0");
        await openRule("배송 접수");
        await press(main,"한 번 실행해 보기");
        await press(box,"실행");
        await until(async () => lines().length === 2,"the next run",20000);
        assert.deepEqual(lines(),["1.0.0","1.1.0"]);
    });
    await t.also("the plugin is removed while the step works: the question names the step and the cause, and can be answered on the home",async () => {
        writeFileSync(slow,"8000");
        await run();
        await section("플러그인");
        await press(card,"제거");
        await press(box,"제거");
        await card.waitFor({state:"detached"});
        await home();
        await notices.getByText("실행됐는지 확인할 수 없습니다",{exact:false}).waitFor({timeout:20000});
        const asked = await notices.innerText();
        assert(asked.includes("송장 보내기. 단계를 제공하는 플러그인을 찾을 수 없습니다. 플러그인이 켜져 있는지 확인하세요"),asked);
        await t.picture(page,"06-plugin-gone");
        await press(notices,"실행 끝내기");
        await notices.getByText("실행됐는지 확인할 수 없습니다",{exact:false}).waitFor({state:"detached"});
        await until(async () => (await runs("배송 접수")).every(r => ["done","cancelled"].includes(r.status)),"it is over");
        await t.picture(page,"07-end");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
    hub.close(); tracker.close();
});
