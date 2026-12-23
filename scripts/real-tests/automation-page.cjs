// The automation panel inside the real page of a built server, in a temporary HOME: looks, a changed webhook address, hidden state.
// Env: PW (playwright-core), BIN (Chromium), SHOTS (folder for pictures).
const assert = require("node:assert/strict");
const { createServer } = require("node:net");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { once } = require("node:events");
const { reporter, sandbox } = require("./web-support.cjs");
const { turnOn, writeKit } = require("./plugin-kit.cjs");

const step = (id, type, input = {}, more = {}) => ({id,type,input,...more});
sandbox(async t => {
    const root = t.folder("app");
    // Stand-in for the CLI that takes the job. It answers as soon as the file exists.
    t.program("codex",reporter('while(!require("node:fs").existsSync(process.env.HOME+"/go"))await new Promise(r=>setTimeout(r,50));'));
    let server = await t.serve(root);
    const project = (await server.api("projectList")).projects[0].id;
    await server.api("projectTrust",{project,trusted:true});
    const make = async (name, draft) => { const {id,revision} = await server.api("automationCreate",{requestId:crypto.randomUUID(),name,project,draft}); return {id,revision}; };
    const ask = {trigger:{type:"manual",settings:{}},limit:1,steps:[step("ask","ask",{question:"배포할까요?",choices:[{id:"yes",label:"예"},{id:"no",label:"아니요"}]}),step("shell","session.start",{runtime:"shell",environment:"local"},{when:[{value:"{{steps.ask.choice}}",is:"exists"}]})]};
    const asking = await make("배포 확인",ask);
    await server.api("automationActivate",{rule:asking.id,revision:asking.revision});
    await server.api("automationStart",{rule:asking.id,requestId:crypto.randomUUID()});
    await server.api("automationStart",{rule:asking.id,requestId:crypto.randomUUID()});
    const timed = await make("시간 제한",{trigger:{type:"manual",settings:{}},limit:1,steps:[step("job","session.delegate",{runtime:"codex",environment:"local",prompt:"오래 걸리는 일",minutes:1})]});
    const hook = await make("외부 알림",{trigger:{type:"webhook",settings:{}},limit:3,steps:[step("note","transform",{text:"{{text}}"})]});
    await server.api("automationActivate",{rule:hook.id,revision:hook.revision});
    const {url:old,secret} = await server.api("automationWebhook",{rule:hook.id});
    const send = (url, id) => fetch(url,{method:"POST",headers:{Authorization:"Bearer " + secret,"X-CCC-Delivery":id},body:'{"text":"안녕"}'}).then(r => r.status);
    assert.equal(await send(old,"1"),202);

    // A restart keeps the address.
    await server.end("SIGTERM");
    server = await t.serve(root);
    assert.deepEqual((await server.api("automationRead",{rule:hook.id})).webhook,{url:old,ready:true});
    assert.equal(await send(old,"2"),202);
    // Another program takes the port while CCC is off.
    await server.end("SIGTERM");
    const other = createServer(socket => socket.destroy()).unref().listen(Number(new URL(old).port),"127.0.0.1");
    await once(other,"listening");
    server = await t.serve(root);
    const {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1280,height:860}});
    const page = await t.page(context,server.url);
    const shot = name => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,"page-" + name + ".png")}) : undefined;
    const main = page.locator(".auto-main"), rule = async name => {
        // Beside a rule in blocks there is no list.
        const back = page.getByRole("button",{name:"← 자동화 목록"}), found = page.locator(".auto-rule",{hasText:name});
        await found.or(back).filter({visible:true}).first().waitFor();
        if (!await found.isVisible()) await back.click();
        await found.click();
        await page.locator(".auto-flow").waitFor();
        await t.until(async () => await page.getByLabel("자동화 이름").inputValue().catch(() => "") === name,"rule " + name);
        await advanced();
    };
    /** The form, the code and the preview stand behind one button. */
    const advanced = async () => {
        // Every rule opens in blocks, also one that was open in the form.
        await page.locator(".auto-flow").waitFor();
        const more = page.getByRole("button",{name:"고급",exact:true});
        await more.click();
    };
    const tab = name => page.getByRole("tab",{name,exact:true}).click();
    /** The answer that agrees stands last in every dialog. */
    const accept = () => page.locator("dialog .ui-actions button").last().click();
    /** Nothing sticks out of the panel or is squeezed out of its button, everything is large enough to read and to hit, and at most
     *  one button is the main one. */
    const fits = async what => assert.deepEqual(await page.evaluate(() => {
        const all = [...document.querySelectorAll(".auto *")].filter(e => e.checkVisibility()), name = e => e.outerHTML.slice(0,120);
        const isSmall = e => { const {width,height} = (e.closest("label") ?? e).getBoundingClientRect(); return width < 28 || height < 28; };
        const hasText = e => [...e.childNodes].some(n => n.nodeType === 3 && n.data.trim());
        const isOut = e => {
            if (e.closest(".ui-tabs,.cm-editor,.ui-toggle,[popover]")) return false;
            const r = e.getBoundingClientRect(), box = (e.closest(".auto-card") ?? e.closest(".auto")).getBoundingClientRect();
            return r.right > box.right + 1 || r.left < box.left - 1 || e.tagName === "BUTTON" && !e.closest(".ui-row") && e.scrollWidth > e.clientWidth + 1;
        };
        const controls = all.filter(e => e.matches("button,input,select,textarea,summary") && !e.closest(".cm-editor"));
        const mains = all.filter(e => e.matches(".ui-button.main"));
        return {
            out:controls.concat(all.filter(e => e.matches("h2,h3,small,p"))).filter(isOut).map(name),
            small:controls.filter(isSmall).map(name),
            tiny:all.filter(e => !e.closest(".cm-editor") && hasText(e) && parseFloat(getComputedStyle(e).fontSize) < 12).map(name),
            mains:mains.length > 1 ? mains.map(name) : [],
        };
    }),{out:[],small:[],tiny:[],mains:[]},what);

    // Stand-in for connected accounts, which need a login. Everything else comes from the server.
    const account = crypto.randomUUID();
    await page.route("**/api",route => route.request().postDataJSON()?.action !== "accountList" ? route.fallback()
        : route.fulfill({json:{accounts:[{id:account,runtime:"codex",alias:"회사",state:"ready"}],profiles:[{name:"work",accounts:[account]}]}}));
    await page.evaluate(() => { location.hash = "#v/automation"; });
    await page.locator(".auto-rule").first().waitFor();
    await shot("list"); await fits("list");
    await rule("외부 알림");
    await main.getByText("주소가 바뀌었습니다",{exact:false}).waitFor();
    await main.getByText("이전 주소: " + old).waitFor();
    const {webhook:{url:next}} = await server.api("automationRead",{rule:hook.id});
    assert.notEqual(next,old);
    await main.locator("pre").getByText(next,{exact:true}).waitFor();
    const told = async () => (await server.api("inboxList")).notices.filter(n => n.text?.includes(next)).length;
    assert.equal(await told(),1);
    await shot("webhook"); await fits("webhook");
    assert.equal(await send(next,"3"),202);
    const moved = page.getByRole("button",{name:"새 주소로 바꿨음"}), former = main.getByText("이전 주소: " + old);
    await moved.click();
    await former.waitFor({state:"detached"});
    assert.equal(await told(),0);
    // The port is taken once more. A new secret says the same as the button, and stays in view.
    await server.end("SIGTERM");
    const second = createServer(socket => socket.destroy()).unref().listen(Number(new URL(next).port),"127.0.0.1");
    await once(second,"listening");
    server = await t.serve(root);
    await page.goto(server.url);
    await page.evaluate(() => { location.hash = "#v/automation"; });
    await rule("외부 알림");
    await main.getByText("이전 주소: " + next).waitFor();
    await page.getByRole("button",{name:"비밀 값 다시 만들기"}).click();
    await accept();
    await main.getByText("Authorization: Bearer").waitFor();
    await main.getByText("이전 주소:",{exact:false}).waitFor({state:"detached"});
    assert.deepEqual([await moved.count(),await main.getByText("주소가 바뀌었습니다",{exact:false}).count()],[0,0]);
    assert.equal((await server.api("inboxList")).notices.filter(n => n.text?.includes("Webhook")).length,0);
    await shot("secret"); await fits("secret");
    other.close(); second.close();

    await rule("배포 확인");
    await page.getByLabel("동시 실행").waitFor();
    await shot("editor"); await fits("editor");
    await tab("미리보기"); await page.getByRole("button",{name:"미리보기",exact:true}).click();
    await page.getByText("답변이나 시간을 기다림").waitFor();
    await shot("preview"); await fits("preview");
    await tab("실행 기록");
    await page.locator(".auto-runs button").nth(1).waitFor();
    await shot("runs"); await fits("runs");
    await page.locator(".auto-runs button",{hasText:"답변 대기"}).click();
    await page.getByRole("button",{name:"예",exact:true}).waitFor();
    await shot("run"); await fits("run");
    await page.getByRole("button",{name:"예",exact:true}).click();
    await page.locator(".auto-bar .ui-badge[data-state=done]").waitFor();
    await tab("전체 코드"); await page.locator(".auto-code .cm-content").waitFor();
    await shot("code"); await fits("code");

    // The code to review is readable before it is allowed.
    await page.getByRole("button",{name:"새 자동화"}).click(); await page.getByRole("button",{name:"빈 자동화로 직접 만들기"}).click(); await advanced();
    await page.getByLabel("단계 추가").selectOption("code");
    await page.locator(".auto-code .cm-content").click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.insertText("export default async function (ccc: any) {\n    return {n: 1};\n}");
    await page.getByRole("button",{name:"적용하고 켜기"}).click();
    await page.locator("dialog").waitFor();
    await shot("review");
    assert.match(await page.locator("dialog").evaluate(e => e.innerText),/\{\n {4}return \{n: 1\};\n\}/);
    await accept();
    await main.getByText("적용한 버전 1").waitFor();

    // A job for an agent: the form says how it differs from a terminal, both views edit the same document, and the run leads to its session.
    await page.getByRole("button",{name:"새 자동화",exact:true}).click(); await page.getByRole("button",{name:"빈 자동화로 직접 만들기"}).click(); await advanced();
    await main.getByText("적용한 버전",{exact:false}).waitFor({state:"detached"});
    await page.getByLabel("자동화 이름").fill("작업 맡기기");
    await main.getByLabel("프로젝트",{exact:true}).selectOption({index:1});
    await page.getByLabel("단계 추가").selectOption("session.start");
    await main.getByText("에이전트의 답변은 다음 단계로 넘어가지 않습니다",{exact:false}).waitFor();
    await page.getByRole("button",{name:"session-start 삭제"}).click();
    await page.getByLabel("단계 추가").selectOption("session.delegate");
    await main.getByText("도중에 그 세션을 열어 보고 직접 이어서 지시할 수 있습니다",{exact:false}).waitFor();
    await page.getByLabel("도구 *",{exact:true}).selectOption("codex");
    await page.getByLabel("실행 환경 *",{exact:true}).selectOption("local");
    await page.getByLabel("맡길 작업 *",{exact:true}).fill("정리해 주세요 <img src=x onerror=alert(1)>");
    await page.getByLabel("최대 시간(분)",{exact:true}).fill("20");
    assert.deepEqual(await page.getByLabel("계정",{exact:true}).locator("option").allTextContents(),["기본값","회사 · Codex · work"]);
    await page.getByLabel("단계 추가").selectOption("transform");
    await page.getByLabel("새 값 이름").fill("said"); await page.getByRole("button",{name:"값 추가"}).click();
    assert((await page.getByLabel("said 연결").locator("option").allTextContents()).some(o => o.includes("답변 (에이전트가 쓴 글, 확인되지 않음)")));
    await page.getByLabel("said 연결").selectOption("steps.session-delegate.answer");
    await shot("job-form"); await fits("job form");
    await tab("전체 코드"); await page.locator(".auto-code .cm-content").getByText("session.delegate",{exact:false}).waitFor();
    const written = JSON.parse((await page.locator(".auto-code .cm-line").allTextContents()).join("\n"));
    assert.deepEqual(written.steps[0],{id:"session-delegate",type:"session.delegate",input:{runtime:"codex",environment:"local",prompt:"정리해 주세요 <img src=x onerror=alert(1)>",minutes:20}});
    await tab("화면 편집");
    assert.equal(await page.getByLabel("최대 시간(분)",{exact:true}).inputValue(),"20");
    await page.getByRole("button",{name:"적용하고 켜기"}).click();
    await main.getByText("적용한 버전 1").waitFor();
    await page.getByRole("button",{name:"직접 시작"}).click();
    await accept();
    await page.locator(".auto-bar .ui-badge",{hasText:"맡긴 작업 대기"}).waitFor();
    await main.getByText("맡긴 작업이 끝나기를 기다립니다.").waitFor();
    await shot("job-waits"); await fits("waiting job");
    await page.getByRole("button",{name:"세션 열기"}).click();
    await page.locator('[data-panel="session"]').waitFor();
    await page.waitForTimeout(500);
    await shot("job-session");
    writeFileSync(join(t.home,"go"),"");
    await page.evaluate(() => { location.hash = "#v/automation"; });
    await page.locator(".auto-bar .ui-badge[data-state=done]").waitFor();
    await main.getByText("CCC가 확인하지 않은 글입니다",{exact:false}).waitFor();
    await main.locator("pre",{hasText:/^답: 정리해 주세요 <img/}).first().waitFor();
    assert.equal(await main.locator("img").count(),0);
    await shot("job-done"); await fits("finished job");

    // The panel says that the time limit ended the job.
    await server.api("automationActivate",{rule:timed.id,revision:timed.revision});
    require("node:fs").rmSync(join(t.home,"go"));
    await server.api("automationStart",{rule:timed.id,requestId:crypto.randomUUID()});
    await rule("시간 제한");
    await tab("실행 기록");
    await page.locator(".auto-runs button").first().click();
    await main.getByText("맡긴 작업이 끝나기를 기다립니다.").waitFor();
    await main.getByText("최대 시간 1분이 지나 맡긴 작업을 끝냈습니다.",{exact:false}).first().waitFor({timeout:80000});
    await shot("job-late"); await fits("job over its time");

    // A rule about issues before the connection exists: the list, the rule and the Inbox say it, and all three follow the new connection.
    const {jira} = await import("./integration-standins.mjs"), tracker = await jira("tok-1",[{key:"AB-1",versions:["1"],cycle:"정기"}]);
    try {
        const assigned = await make("이슈 받기",{trigger:{type:"issue.assigned",settings:{query:"x",everySeconds:86400}},limit:3,steps:[step("note","transform",{key:"{{issue.key}}"})]});
        await server.api("automationActivate",{rule:assigned.id,revision:assigned.revision});
        const marked = page.locator(".auto-rule",{hasText:"이슈 받기"}).getByText("시작하지 못함"), reason = main.getByText("연동 설정에서 먼저 연결하세요",{exact:false});
        await rule("이슈 받기");
        await reason.waitFor();
        await marked.waitFor();
        await shot("trouble"); await fits("trouble");
        const notice = async () => (await server.api("inboxList")).notices.filter(n => n.state === "open" && n.text?.includes("먼저 연결하세요")).length;
        assert.equal(await notice(),1);
        const {id:connection} = await server.api("integrationConnectionSave",{kind:"jira-server",name:"Jira",baseUrl:tracker.url});
        await server.api("integrationTokenSet",{id:connection,token:"tok-1",baseUrl:tracker.url});
        await reason.waitFor({state:"hidden"});
        await marked.waitFor({state:"detached"});
        await t.until(async () => (await server.api("automationRuns",{rule:assigned.id})).runs.length === 1,"a run for the assigned issue");
        assert.equal(await notice(),0);
        await tab("전체 코드"); await page.locator(".auto-code .cm-content").waitFor();
        await shot("trouble-over");
    } finally { tracker.close(); }

    // Values that go to a plugin together with its secret: confirmed before the rule is on, and again after the settings changed.
    const forge = t.folder("forge");
    const site = {key:"site",title:"사이트",type:"text"};
    writeKit(forge,{name:"test.forge",title:"Forge",provides:["triggers"],settings:[site,{key:"token",title:"토큰",type:"secret"}],main:`export function activate(context) {
    context.register("triggers",{id:"items",title:"Forge 항목",settings:[${JSON.stringify(site)}],output:{type:"object"},watch() {}});
}`});
    await turnOn(server.api,forge);
    const configure = site => server.api("pluginSettings",{plugin:"test.forge",values:{site},secrets:{token:"SECRET-1"}});
    await configure("mine");
    const sending = await make("Forge 규칙",{trigger:{type:"test.forge/items",settings:{site:"evil"}},limit:1,steps:[step("note","transform")]});
    const enabled = async () => (await server.api("automationRead",{rule:sending.id})).enabled, dialog = page.locator("dialog");
    await rule("Forge 규칙");
    const apply = page.getByRole("button",{name:"적용하고 켜기"});
    await apply.click();
    await dialog.getByText("사이트: evil (플러그인 설정: mine)",{exact:false}).waitFor();
    await shot("sent");
    await dialog.getByRole("button",{name:"취소"}).click();
    await dialog.waitFor({state:"detached"});
    assert.equal(await enabled(),false);
    await apply.click();
    await accept();
    await main.getByText("적용한 버전 1").waitFor();
    assert.equal(await enabled(),true);
    // The form stays open while the settings change.
    await configure("next");
    const differs = main.getByText("규칙의 값이 플러그인 설정과 다릅니다",{exact:false});
    await differs.waitFor();
    await shot("sent-again"); await fits("sent again");
    await apply.click();
    await dialog.getByText("사이트: evil (플러그인 설정: next)",{exact:false}).waitFor();
    await accept();
    await differs.waitFor({state:"hidden"});

    // Where there is no room for both, the list gives way to what was opened, and comes back.
    const toList = page.getByRole("button",{name:"← 자동화 목록"});
    for (const width of [1440,700,390]) {
        await page.setViewportSize({width,height:860});
        await page.waitForTimeout(200);
        if (await toList.isVisible()) { await toList.click(); await shot("list-" + width); await fits("list at " + width); }
        await rule("배포 확인");
        await page.getByLabel("동시 실행").waitFor();
        await shot("editor-" + width); await fits("editor at " + width);
        await tab("실행 기록"); await page.locator(".auto-runs button").first().waitFor();
        await shot("runs-" + width); await fits("runs at " + width);
        await page.locator(".auto-runs button").last().click();
        await page.getByText("이벤트 내용과 실행 ID").waitFor();
        await shot("run-" + width); await fits("run at " + width);
    }
    assert(await toList.isVisible());

    // A number that no rule can have is told as a mistake of the user, at the field and by the server.
    await page.setViewportSize({width:1280,height:860});
    await rule("배포 확인");
    await page.getByLabel("동시 실행 수").fill("0");
    await main.getByText("1부터 20까지 정수로 쓰세요.",{exact:true}).waitFor();
    await page.getByRole("button",{name:"저장",exact:true}).click();
    const refused = page.locator(".ui-toast .ui-notice.input");
    await refused.getByText("동시 실행 수는 1부터 20까지").waitFor();
    assert.equal(await page.locator(".ui-notice.defect").count(),0);
    await shot("refused");
    await refused.locator("xpath=..").getByRole("button",{name:"메시지 닫기"}).click();
    await page.getByLabel("동시 실행 수").fill("2");
    // The switch says what is true, and the keyboard stays on it.
    const on = page.getByRole("switch",{name:"켜짐"});
    await on.press("Space");
    await t.until(async () => !(await server.api("automationRead",{rule:asking.id})).enabled,"rule is off");
    await t.until(async () => await on.evaluate(e => e === document.activeElement && !e.checked),"the switch is off and has the focus");
    assert.equal(await page.getByLabel("동시 실행 수").inputValue(),"2","the form is not lost");
    await on.press("Space");
    await t.until(async () => (await server.api("automationRead",{rule:asking.id})).enabled,"rule is on");
    await page.getByRole("button",{name:"저장",exact:true}).click();
    await main.getByText("적용 전 변경 있음",{exact:false}).waitFor();

    // An answer that is written but not sent survives an update of the run.
    await server.api("automationStart",{rule:asking.id,requestId:crypto.randomUUID()});
    await tab("실행 기록");
    await page.locator(".auto-runs button",{hasText:"답변 대기"}).first().click();
    const answer = page.getByLabel("답변",{exact:true}), sendAnswer = page.getByRole("button",{name:"답변 보내기"});
    assert.equal(await sendAnswer.getAttribute("aria-disabled"),"true");
    await answer.fill("아직 생각 중");
    await page.getByRole("button",{name:"일시정지"}).click();
    await page.getByRole("button",{name:"계속",exact:true}).waitFor();
    assert.equal(await answer.inputValue(),"아직 생각 중");
    await fits("a paused question");
    await page.getByRole("button",{name:"계속",exact:true}).click();
    await page.getByRole("button",{name:"일시정지"}).waitFor();
    await sendAnswer.click();
    await page.locator(".auto-bar .ui-badge[data-state=done]").waitFor();

    // Deleting is in the menu, away from the main button.
    await page.getByRole("button",{name:"자동화 메뉴"}).click();
    await page.getByRole("menuitem",{name:"삭제"}).click();
    await page.locator("dialog").getByRole("button",{name:"취소"}).click();
    assert.equal((await server.api("automationList")).rules.some(r => r.id === asking.id),true);
    await page.setViewportSize({width:1280,height:860});
    // Left alone, the panel asks for nothing, whatever happens in the runs.
    await page.evaluate(() => { location.hash = "#v/inbox"; });
    const asked = () => page.calls.filter(c => c.startsWith("automation")).length, before = asked();
    await server.api("automationStart",{rule:asking.id,requestId:crypto.randomUUID()});
    await page.waitForTimeout(1500);
    assert.equal(asked(),before);
    await page.evaluate(() => { location.hash = "#v/automation"; });
    await page.waitForTimeout(800);
    assert(asked() > before);
    console.log("PASS automation in the page");
});
