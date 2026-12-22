// How every kind of failure looks in the built page, with the notices as the example panel, at 1440 and 390 px.
//   PW=<playwright-core> BIN=<chromium> [SHOTS=<folder>] node scripts/real-tests/failure-page.mjs   (after a build)
import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { join } from "node:path";
const { sandbox } = createRequire(import.meta.url)("./web-support.cjs");

await sandbox(async t => {
    const app = t.folder("app"), server = await t.serve(app), {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1440,height:900}}), page = await t.page(context,server.url);
    const shot = name => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,name + ".png")}) : undefined;
    const notice = (n, more) => ({id:"00000000-0000-4000-8000-00000000000" + n,kind:"question",title:"알림 " + n,at:Date.UTC(2026,11,22,3,n),revision:1,
        read:false,state:"open",answerable:false,attention:true,feature:"agent",...more});
    const list = [notice(1,{title:"배포할까요?",text:"main 브랜치를 배포해도 되는지 확인해 주세요.",reply:true,answerable:true,choices:[{id:"y",label:"승인"},{id:"n",label:"거절"}]}),
        notice(2,{title:"작업이 실패했습니다",kind:"failed"}),notice(3,{title:"답변 확인 필요",state:"unconfirmed"})];
    /** Answers of the server that a check wants, by the name of the request. */
    const answers = new Map([["inboxList",{status:200,body:{notices:list,attention:3}}]]), asked = [];
    await context.route(/\/api$/,async route => {
        const {action} = route.request().postDataJSON(), answer = answers.get(action);
        asked.push(action);
        if (answer) await route.fulfill({status:answer.status,contentType:"application/json",body:JSON.stringify(answer.body)}); else await route.continue();
    });
    await page.reload();
    await page.locator('[data-key="v:inbox"]').click();
    const card = title => page.locator(".inbox-card",{hasText:title}), toasts = page.locator(".ui-toast");
    await card("배포할까요?").waitFor();

    // With the keyboard only: the answer is blocked until there is one, and what was written stays after a failure.
    const field = card("배포할까요?").getByRole("textbox"), send = card("배포할까요?").getByRole("button",{name:"답변 보내기"});
    assert.equal(await send.getAttribute("aria-disabled"),"true");
    await field.focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
    assert.ok(await send.evaluate(e => e === document.activeElement));
    await page.locator(".ui-tip:popover-open",{hasText:"답변을 먼저 입력하세요."}).waitFor();
    await page.keyboard.press("Enter");
    assert.ok(!asked.includes("inboxAnswer"));
    await shot("inbox-1440");
    await field.fill("네, 배포하세요.");

    const kinds = {
        input:{status:400,body:{code:"invalid",kind:"input",message:"답변은 8,192자까지 쓸 수 있습니다."}},
        state:{status:409,body:{code:"changed",kind:"state",message:"Changed."}},
        outside:{status:502,body:{code:"disk",kind:"outside",message:"No space."}},
        unsure:{status:504,body:{code:"unconfirmed",kind:"unsure",message:"Unknown."}},
        defect:{status:500,body:{code:"internal",kind:"defect",message:"CCC failed.",incident:"4821-0937",uncertain:true}},
    };
    for (const [kind,answer] of Object.entries(kinds)) {
        answers.set("inboxAnswer",answer);
        await send.focus(); await page.keyboard.press("Enter");
        const shown = page.locator(".ui-toast .ui-notice." + kind);
        await shown.waitFor();
        assert.equal(await field.inputValue(),"네, 배포하세요.");
        if (kind === "defect") { assert.match(await shown.textContent(),/CCC 내부 오류4821-0937.*적용됐을 수/); assert.equal(await shown.getAttribute("role"),"alert"); }
        assert.equal(await shown.getByRole("button",{name:"다시 시도"}).count(),0,"an answer is never sent again just like that");
    }
    await shot("failures-1440");
    const before = asked.filter(a => a === "inboxList").length;
    await page.locator(".ui-notice.unsure").getByRole("button",{name:"상태 확인"}).click();
    await t.until(async () => asked.filter(a => a === "inboxList").length > before,"the present state");
    while (await toasts.count()) await toasts.first().getByRole("button",{name:"메시지 닫기"}).click();
    console.log("PASS each kind looks like itself, keeps the answer and offers only what is safe");

    // An exception in the page itself, and one that nobody handles.
    await page.evaluate(() => { setTimeout(() => { throw new TypeError("private text"); }); });
    const broken = page.locator(".ui-notice.defect");
    await broken.waitFor();
    assert.match(await broken.textContent(),/P-\d{4}-\d{4}/);
    assert.ok(!(await broken.textContent()).includes("private text"));
    await broken.locator("..").getByRole("button",{name:"메시지 닫기"}).click();
    // A real refusal of the server about something the page built wrongly.
    answers.delete("inboxAnswer");
    answers.set("inboxList",{status:200,body:{notices:[{...list[0],id:"no-uuid"}],attention:1}});
    await page.reload();
    await card("배포할까요?").getByRole("button",{name:"승인"}).click();
    await broken.waitFor();
    assert.match(await broken.textContent(),/요청을 보냈습니다/);
    console.log("PASS an exception of the page and a request it built wrongly are errors of CCC, with a number");

    answers.set("inboxList",{status:200,body:{notices:list,attention:3}});
    await page.setViewportSize({width:390,height:844});
    await page.reload();
    await card("배포할까요?").waitFor();
    answers.set("inboxRead",kinds.outside);
    await card("작업이 실패했습니다").getByRole("button",{name:"확인"}).click();
    await page.locator(".ui-notice.outside").waitFor();
    await shot("failures-390");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),390);
    assert.ok(await page.evaluate(() => [...document.querySelectorAll(".inbox *,.ui-toast *")].every(e => {
        const b = e.getBoundingClientRect();
        return !b.width || (b.left >= 0 && b.right <= 390.5);
    })));
    // The first reading fails: it is said in the panel itself, where the list would be.
    answers.set("inboxList",kinds.defect);
    await page.reload();
    await page.locator(".inbox-list .ui-notice.defect").waitFor();
    await shot("inbox-failed-390");
    answers.set("inboxList",{status:200,body:{notices:[],attention:0}});
    await page.locator(".inbox-list").getByRole("button",{name:"상태 확인"}).click();
    await page.getByText("확인할 알림이 없습니다.").waitFor();
    console.log("PASS everything fits a phone, and a list that cannot be read says so in its place");
    // Wanted here. Anywhere else an answer with 500 is a problem.
    t.problems.splice(0,t.problems.length,...t.problems.filter(p => !/private text|status of 500/.test(p)));
});
