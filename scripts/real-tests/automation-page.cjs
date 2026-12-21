// The automation panel inside the real page of a built server, in a temporary HOME: looks, a changed webhook address, hidden state.
// Env: PW (playwright-core), BIN (Chromium), SHOTS (folder for pictures).
const assert = require("node:assert/strict");
const { createServer } = require("node:net");
const { join } = require("node:path");
const { once } = require("node:events");
const { sandbox } = require("./web-support.cjs");

const step = (id, type, input = {}, more = {}) => ({id,type,input,...more});
sandbox(async t => {
    const root = t.folder("app");
    let server = await t.serve(root);
    const project = (await server.api("projectList")).projects[0].id;
    const make = async (name, draft) => { const {id,revision} = await server.api("automationCreate",{requestId:crypto.randomUUID(),name,project,draft}); return {id,revision}; };
    const ask = {trigger:{type:"manual",settings:{}},limit:1,steps:[step("ask","ask",{question:"배포할까요?",choices:[{id:"yes",label:"예"},{id:"no",label:"아니요"}]}),step("shell","session.start",{runtime:"shell",environment:"local"},{when:[{value:"{{steps.ask.choice}}",is:"exists"}]})]};
    const asking = await make("배포 확인",ask);
    await server.api("automationActivate",{rule:asking.id,revision:asking.revision});
    await server.api("automationStart",{rule:asking.id,requestId:crypto.randomUUID()});
    await server.api("automationStart",{rule:asking.id,requestId:crypto.randomUUID()});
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
    const main = page.locator(".auto-main"), rule = name => page.locator(".auto-rule",{hasText:name}).click();
    const tab = name => page.getByRole("tab",{name,exact:true}).click();
    /** Nothing sticks out of the panel, and no text is squeezed out of its button. */
    const fits = async what => assert.deepEqual(await page.evaluate(() => {
        return [...document.querySelectorAll(".auto :is(button,input,select,.auto-head,strong,small)")].filter(e => e.offsetParent).filter(e => {
            const r = e.getBoundingClientRect(), box = (e.closest(".auto-card") ?? e.closest(".auto")).getBoundingClientRect();
            return r.right > box.right + 1 || r.left < box.left - 1 || e.tagName === "BUTTON" && !e.closest(".auto-runs") && e.scrollWidth > e.clientWidth + 1;
        }).map(e => e.outerHTML.slice(0,120));
    }),[],what);

    await page.locator('[data-key="v:automation"]').click();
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
    await page.locator('[data-key="v:automation"]').click();
    await rule("외부 알림");
    await main.getByText("이전 주소: " + next).waitFor();
    await page.getByRole("button",{name:"비밀 값 다시 만들기"}).click();
    await page.locator("dialog button[type=submit]").click();
    await main.getByText("Authorization: Bearer").waitFor();
    await main.getByText("이전 주소:",{exact:false}).waitFor({state:"detached"});
    assert.deepEqual([await moved.count(),await main.getByText("주소가 바뀌었습니다",{exact:false}).count()],[0,0]);
    assert.equal((await server.api("inboxList")).notices.filter(n => n.text?.includes("Webhook")).length,0);
    await shot("secret"); await fits("secret");
    other.close(); second.close();

    await rule("배포 확인");
    await page.getByLabel("동시 실행").waitFor();
    // Colours and borders of the page's own headers, buttons and titles do not reach into the panel.
    const look = selector => page.waitForFunction(q => { const e = document.querySelector(q), s = e && getComputedStyle(e); return s && [s.color,s.backgroundColor,s.borderBottomWidth,s.paddingLeft]; },selector).then(v => v.jsonValue());
    assert.deepEqual(await look(".auto-head"),["rgb(217, 217, 221)","rgba(0, 0, 0, 0)","0px","0px"]);
    assert.deepEqual((await look(".auto .auto-primary")).slice(0,2),["rgb(217, 217, 221)","rgb(44, 74, 124)"]);
    await shot("editor"); await fits("editor");
    await tab("미리보기"); await page.locator(".auto-main .auto-primary",{hasText:"미리보기"}).last().click();
    await page.getByText("답변이나 시간을 기다림").waitFor();
    await shot("preview"); await fits("preview");
    await tab("실행 기록");
    await page.locator(".auto-runs button").nth(1).waitFor();
    await shot("runs"); await fits("runs");
    await page.locator(".auto-runs button",{hasText:"답변 대기"}).click();
    await page.getByRole("button",{name:"예",exact:true}).waitFor();
    await shot("run"); await fits("run");
    await page.getByRole("button",{name:"예",exact:true}).click();
    await page.locator(".auto-bar .auto-state[data-state=done]").waitFor();
    await tab("전체 코드"); await page.locator(".auto-code .cm-content").waitFor();
    await shot("code"); await fits("code");

    // The code to review is readable before it is allowed.
    await page.getByRole("button",{name:"새 자동화"}).click();
    await page.getByLabel("단계 추가").selectOption("code");
    await page.locator(".auto-code .cm-content").click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.insertText("export default async function (ccc: any) {\n    return {n: 1};\n}");
    await page.getByRole("button",{name:"적용하고 켜기"}).click();
    await page.locator("dialog").waitFor();
    await shot("review");
    assert.match(await page.locator("dialog").evaluate(e => e.innerText),/\{\n {4}return \{n: 1\};\n\}/);
    await page.locator("dialog button[type=submit]").click();
    await main.getByText("적용한 버전 1").waitFor();

    for (const [name,width,height] of [["narrow",420,800],["middle",860,700]]) {
        await page.setViewportSize({width,height});
        await rule("배포 확인");
        await page.getByLabel("동시 실행").waitFor();
        await page.waitForTimeout(200);
        await shot(name); await fits(name);
    }
    await page.setViewportSize({width:1280,height:860});
    // Left alone, the panel asks for nothing, whatever happens in the runs.
    await page.locator('[data-key="v:inbox"]').click();
    const asked = () => page.calls.filter(c => c.startsWith("automation")).length, before = asked();
    await server.api("automationStart",{rule:asking.id,requestId:crypto.randomUUID()});
    await page.waitForTimeout(1500);
    assert.equal(asked(),before);
    await page.locator('[data-key="v:automation"]').click();
    await page.waitForTimeout(800);
    assert(asked() > before);
    console.log("PASS automation in the page");
});
