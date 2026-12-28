// An automation out of blocks, in the real page of a built server with a temporary HOME: a start from Slack, blocks that are added, moved,
// set and taken away, a condition that an agent decides, and what follows a failure. Slack is a stand-in.
// Env: PW (playwright-core), BIN (Chromium), SHOTS (folder for pictures), SCALE.
const { pickFrom } = require("./pick.cjs");
const assert = require("node:assert/strict");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { turnOn, writeKit } = require("./plugin-kit.cjs");
const { connectSlack } = require("./slack-standin.cjs");
const { reporter, sandbox } = require("./web-support.cjs");

sandbox(async t => {
    t.program("claude",reporter());
    const server = await t.serve(t.folder("shop-api")), {browser} = await t.browser();
    const slack = await connectSlack(t,server.api);
    const kit = writeKit(t.folder("kit"),{name:"kit"}), skill = (name, head) => { mkdirSync(join(kit,"skills",name),{recursive:true}); writeFileSync(join(kit,"skills",name,"SKILL.md"),"---\n" + head + "\n---\nDo it."); };
    skill("review","description: 바뀐 코드를 검토하고 고칠 점을 적습니다"); skill("inner","description: 다른 스킬이 쓰는 규칙\nuser-invocable: false");
    await turnOn(server.api,kit);
    const {projects:[{id:project}]} = await server.api("projectList");
    await server.api("environmentChoose",{choice:{environment:"local",profile:"default"}});
    const context = await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:Number(process.env.SCALE ?? 1)}), page = await t.page(context,server.url);
    page.setDefaultTimeout(8000);
    const shot = name => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,"blocks-" + name + ".png")}) : undefined;
    const main = page.locator(".auto-main"), dialog = page.locator("dialog[open]"), menu = page.locator(".ui-menu:popover-open");
    const [rule] = [await server.api("automationCreate",{requestId:crypto.randomUUID(),name:"장애 알림 원인 찾기",project,
        draft:{trigger:{type:"slack/message",settings:{channel:"C0ALERTS1",from:"*"}},steps:[],limit:1,notify:true}})];
    const draft = async () => { const r = await server.api("automationRead",{rule:rule.id}); return r.draft ?? r.definition; };
    /** The order on the page, with what is under a condition in brackets. */
    const order = () => main.locator(".auto-flow > section").nth(1).evaluate(e => [...e.querySelectorAll("[data-block]")].map(b => (b.closest(".auto-group-of") ? ">" : "") + b.querySelector("strong").textContent));
    const block = title => main.locator("[data-block]").filter({has:page.locator("strong",{hasText:title})});
    const pick = async (adder,label) => { await adder.click(); await menu.getByRole("menuitem",{name:label,exact:true}).click(); };
    const add = main.locator("[data-key=add-steps]"), done = () => main.getByRole("button",{name:"확인",exact:true}).click();
    const saved = (check,what) => t.until(async () => check(await draft()),what);
    await page.evaluate(() => { location.hash = "#v/automation"; });
    await page.locator(".auto-list").getByRole("button",{name:"장애 알림 원인 찾기"}).click();

    await block("Slack 채널에 새 글이 올라오면").getByText("채널: #alerts",{exact:false}).waitFor();
    assert(!/C0ALERTS1/.test(await main.innerText()),"no ID is shown");
    await main.getByRole("button",{name:"켜기",exact:true}).waitFor();
    // A job knows already what came in, and nobody writes the name of a value.
    await add.click();
    assert.deepEqual(await menu.locator("strong").allTextContents(),["AI","보내기","Git","흐름"]);
    await shot("menu");
    await menu.getByRole("menuitem",{name:"AI에게 맡기기",exact:true}).click();
    const task = main.getByLabel("할 일");
    assert.match(await task.inputValue(),/받은 글[^]*〔글〕/);
    await task.press("ControlOrMeta+Home");
    await task.pressSequentially("알림의 원인 찾기");
    await main.getByRole("button",{name:"값 넣기"}).click();
    await menu.getByRole("menuitem",{name:"Slack 링크"}).click();
    assert.match(await task.inputValue(),/^알림의 원인 찾기〔Slack 링크〕/);
    await shot("task");
    await done();
    await saved(d => d.steps[0]?.input.prompt?.includes("원인 찾기{{link}}") && d.steps[0].input.prompt.includes("{{text}}"),"the task");
    // The answer goes to the thread of the message without a single value written.
    await pick(add,"Slack 스레드에 답글");
    await shot("reply");
    await done();
    await saved(d => d.steps[1]?.input.thread === "{{ts}}" && d.steps[1].input.channel === "{{channel}}" && /^\{\{steps\.session-delegate\.answer\}\}$/.test(d.steps[1].input.text),"the filled reply");

    // A condition in the words of the user, with its first block.
    await pick(add,"조건");
    await dialog.getByLabel("어떤 경우에 할까요?").fill("고칠 수 있으면");
    await shot("condition");
    await dialog.getByRole("button",{name:"확인"}).click();
    const group = main.getByRole("group",{name:"고칠 수 있으면"}), inside = group.getByRole("button",{name:"블록 추가"});
    await group.getByText("이때 할 블록을 추가하세요").waitFor();
    await pick(inside,"AI에게 맡기기");
    await task.press("ControlOrMeta+Home");
    await task.pressSequentially("고치고 테스트하기");
    await done();
    await pick(inside,"나에게 물어보기");
    await done();
    await saved(d => d.steps.length === 4 && d.steps[2].group?.title === "고칠 수 있으면" && JSON.stringify(d.steps[3].when) === JSON.stringify([{value:"{{steps.session-delegate.fields.check1}}",is:"equals",to:true}])
        && d.steps[0].input.fields?.[0].type === "boolean","the condition");
    const names = ["알림의 원인 찾기","Slack 스레드에 답글","고치고 테스트하기","나에게 물어보기"];
    assert.deepEqual(await order(),[names[0],names[1],">" + names[2],">" + names[3]]);

    // Moving by the menu: within the group, and out of it. Not above the block whose answer it uses.
    const act = async (title,label) => { await main.getByRole("button",{name:title + " 메뉴",exact:true}).click(); await menu.getByRole("menuitem",{name:label}).click(); };
    await act(names[3],"위로");
    assert.deepEqual((await order()).slice(2),[">" + names[3],">" + names[2]]);
    await act(names[3],"위로");
    assert.deepEqual((await order()).slice(2),[names[3],">" + names[2]]);
    await main.getByRole("button",{name:names[1] + " 메뉴",exact:true}).click();
    assert.equal(await menu.getByRole("menuitem",{name:"위로"}).getAttribute("aria-disabled"),"true");
    await page.keyboard.press("Escape");
    // Moving by hand puts it back into the group.
    await block(names[3]).dragTo(block(names[2]),{targetPosition:{x:200,y:55}});
    await t.until(async () => (await order())[3] === ">" + names[3],"the dropped block");
    await saved(d => d.steps[3].type === "approve" && d.steps[3].group,"the new order");

    // What is needed rarely is one press further.
    await pick(add,"다른 블록…");
    await dialog.getByRole("button",{name:"Slack 스레드 읽기"}).waitFor();
    await shot("others");
    await page.keyboard.press("Escape");

    // Taking away can be taken back, with everything that belongs to it.
    const old = await draft();
    await act(names[0],"지우기");
    await page.getByText("이 결과를 쓰고 있어 다시 채워야 합니다",{exact:false}).waitFor();
    await saved(d => d.steps.length === 3,"the block is gone");
    await t.until(async () => await main.getByText("값을 쓰고 있습니다. 눌러서 고치세요",{exact:false}).count() === 3,"the reply, the condition, and the job below it");
    assert(!/steps\.|\{\{/.test(await main.innerText()),"no name from inside is shown");
    await shot("removed");
    await page.getByRole("button",{name:"되돌리기"}).click();
    await saved(d => JSON.stringify(d) === JSON.stringify(old),"everything is back");
    await t.until(async () => !await main.locator(".auto-flow .ui-notice").count(),"no problem is left");

    // A skill out of the list of the plugins, called by its block. Only what may be called directly is offered.
    await pick(add,"스킬 실행하기");
    await dialog.getByText("/kit:review",{exact:true}).waitFor();
    assert.equal(await dialog.getByText("/kit:inner",{exact:false}).count(),0);
    await shot("skills");
    await dialog.getByRole("button",{name:/kit:review/}).click();
    await main.getByLabel("스킬에 함께 줄 내용").waitFor();
    await main.getByRole("switch",{name:"새 대화에서 시작"}).check();
    await shot("skill");
    await done();
    await saved(d => { const s = d.steps.at(-1); return JSON.stringify(s.input.skill) === '{"plugin":"kit","skill":"review"}' && s.input.fresh === true && s.input.prompt && !s.group; },"the skill");
    await block("/kit:review").getByText("바뀐 코드를 검토하고",{exact:false}).waitFor();

    // After a failure.
    const after = main.locator("[data-key=add-failed]");
    await after.click();
    assert.equal(await menu.getByRole("menuitem",{name:"나에게 물어보기"}).count(),0);
    await menu.getByRole("menuitem",{name:"Slack에 보내기",exact:true}).click();
    await main.getByRole("button",{name:/^받는 곳/}).click();
    await dialog.getByRole("searchbox").fill("민");
    await shot("names");
    await dialog.getByRole("button",{name:"민수 (DM)"}).click();
    await main.getByRole("button",{name:/^받는 곳.*민수/}).waitFor();
    await done();
    await saved(d => d.failed?.[0].input.to === "U0123456" && d.failed[0].input.text.includes("{{failure.message}}"),"the block after a failure");
    await main.getByText("〔실패한 이유〕",{exact:false}).waitFor();

    // A condition over values, for the start.
    await block("Slack 채널에 새 글이 올라오면").locator(".auto-face").click();
    await shot("start");
    await main.getByRole("button",{name:"조건 추가"}).click();
    await pickFrom(dialog.getByLabel("무엇이"),{label:"글"});
    await dialog.getByLabel("기준").fill("장애");
    await dialog.getByRole("button",{name:"확인"}).click();
    await done();
    await main.getByText("글에 ‘장애’가 있으면",{exact:false}).waitFor();
    await saved(d => d.when?.[0].to === "장애","the condition of the start");

    // One answer for the agent of all blocks.
    await main.locator("[data-block=crew] .auto-face").click();
    await main.locator("[data-block=crew]").getByRole("radio",{name:"Codex"}).check();
    await shot("crew");
    await done();
    await saved(d => d.steps.filter(s => s.type === "session.delegate").every(s => s.input.runtime === "codex"),"one agent");
    await page.locator("[data-block=crew]").getByText("Codex",{exact:false}).waitFor();
    await page.locator(".ui-toast").waitFor({state:"detached"}).catch(() => undefined);
    await page.mouse.move(5,5);
    await shot("whole");
    // Nothing leaves the page, also on a phone, and in the dark it can be read.
    for (const width of [390,1440]) {
        await page.setViewportSize({width,height:900});
        assert.equal(await main.evaluate(e => [...e.querySelectorAll("*")].filter(x => x.checkVisibility() && x.getBoundingClientRect().right > innerWidth + 1).length),0,"at " + width);
        if (width === 390) await shot("narrow");
    }
    await page.emulateMedia({colorScheme:"dark"});
    await shot("dark");
    await main.getByRole("button",{name:"고급"}).click();
    await page.getByRole("tab",{name:"블록",exact:true}).click();
    await block(names[1]).waitFor();
    assert.deepEqual(page.problems ?? [],[]);
    slack.close();
    console.log("PASS an automation out of blocks");
});
