// A new automation from the words of one sentence alone, without an agent, in the real page of a built server with a temporary HOME: the first question, the blocks,
// trying it while it is off, and turning it on. The agent is a stand-in that answers at once.
// Env: PW (playwright-core), BIN (Chromium), SHOTS (folder for pictures).
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { reporter, sandbox } = require("./web-support.cjs");

sandbox(async t => {
    t.program("codex",reporter());
    const server = await t.serve(t.folder("app")), {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1280,height:800}}), page = await t.page(context,server.url);
    const shot = name => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,"start-" + name + ".png")}) : undefined;
    const main = page.locator(".auto-main"), press = name => main.getByRole("button",{name,exact:true}).click();
    const line = part => main.locator({when:"[data-block=when]",what:"[data-block=session-delegate]",after:"[data-block=crew]"}[part]), rules = async () => (await server.api("automationList")).rules;
    const fits = async what => {
        for (const width of [390,1280]) {
            await page.setViewportSize({width,height:800});
            // The page follows the new width a moment later.
            await t.until(async () => await main.evaluate(e => [...e.querySelectorAll("*")].filter(x => x.checkVisibility() && x.getBoundingClientRect().right > innerWidth + 1).length) === 0,what + " fits at " + width,10000);
            if (width === 390) await shot(what + "-narrow");
        }
    };
    // No container is made here, so the agent of a new rule works on this computer.
    await server.api("environmentChoose",{choice:{environment:"local",profile:"default"}});
    await page.evaluate(() => { location.hash = "#v/automation"; });

    /** Whoever does not allow an agent here still gets a first version. */
    const withoutAgent = async () => {
        await page.locator("dialog[open]").getByRole("button",{name:"취소"}).click();
        await press("AI 없이 만들기");
    };

    // Without any rule the page starts with the question, and an example without its connection says so.
    const ask = main.getByLabel("무엇을 자동으로 할까요?");
    await ask.waitFor();
    assert.equal(await page.locator(".auto-list").isVisible(),false);
    await main.getByText("연결 필요").first().waitFor();
    await shot("ask"); await fits("ask");
    await press("만들기");
    assert.equal((await rules()).length,0,"an empty sentence makes nothing");

    // One sentence makes a rule that is off, also on the server.
    await ask.fill("매주 월요일 오후 2시에 Codex로 의존성을 점검해 줘");
    await ask.press("Enter");
    await withoutAgent();
    await line("when").getByText("매주 월요일 14:00").waitFor();
    await line("what").getByText("의존성을 점검해 줘").waitFor();
    await line("after").getByText("Codex · app · 이 컴퓨터에서 실행, 내 권한 전체 · 끝나면 알림").waitFor();
    await main.getByText("“매주 월요일 오후 2시에 Codex로 의존성을 점검해 줘”로 만들었습니다. 확인하고 켜세요.").waitFor();
    const [made] = await t.until(async () => { const all = await rules(); return all.length && all; },"the rule");
    assert.deepEqual([made.enabled,made.active,(await rules()).length],[false,undefined,1]);
    assert.equal(await main.getByRole("tab").count(),0);
    assert.equal(await main.getByRole("button",{name:"실행 기록"}).count(),0,"no history before the first run");
    await shot("made"); await fits("made");

    // A block opens in its place, and closing it saves the draft.
    await line("what").locator(".auto-face").click();
    await line("what").getByLabel("할 일").fill("의존성을 점검하고 표로 정리해 줘");
    await shot("what"); await fits("what");
    await line("what").getByRole("button",{name:"확인"}).click();
    await line("what").getByText("의존성을 점검하고 표로 정리해 줘").waitFor();
    await line("when").locator(".auto-face").click();
    await line("when").getByLabel("시각").fill("08:30");
    await shot("when"); await fits("when");
    await line("when").getByRole("button",{name:"확인"}).click();
    await line("when").getByText("매주 월요일 08:30").waitFor();
    const draft = async () => (await server.api("automationRead",{rule:made.id})).draft;
    await t.until(async () => { const d = await draft(); return d?.trigger.settings.time === "08:30" && d.steps[0].input.prompt.includes("표로"); },"the saved draft");

    // Trying it runs once and leaves it off.
    await press("한 번 실행해 보기");
    await page.locator("dialog[open]").getByRole("button",{name:"실행",exact:true}).click();
    await page.locator("dialog[open]").getByRole("button",{name:"허용하고 계속"}).click();
    await page.locator(".auto-bar .ui-badge[data-state=done]").waitFor();
    assert.equal((await rules())[0].enabled,false);
    await shot("tried");
    await page.getByRole("tab",{name:"블록",exact:true}).click();
    await main.getByRole("button",{name:"실행 기록"}).waitFor();

    // On, then a change that waits until it is applied.
    await press("켜기");
    await t.until(async () => (await rules())[0].enabled,"on");
    await main.getByRole("switch",{name:"켜짐"}).waitFor();
    assert.equal(await main.getByRole("button",{name:"켜기",exact:true}).count(),0);
    await shot("on");
    await line("after").locator(".auto-face").click();
    await line("after").getByRole("switch").click();
    await line("after").getByRole("button",{name:"확인"}).click();
    await press("변경 적용");
    await t.until(async () => { const r = await server.api("automationRead",{rule:made.id}); return r.active === 2 && !r.draft && !r.definition.notify; },"the second version");

    // Everything else is one click away, and the way back is there.
    await press("고급");
    await page.getByLabel("단계 추가").waitFor();
    await shot("advanced");
    await page.getByRole("tab",{name:"블록",exact:true}).click();
    await line("when").waitFor();

    // A sentence without a start says so instead of guessing.
    await press("← 자동화 목록");
    await page.locator(".auto-list").getByRole("button",{name:"새 자동화"}).click();
    await ask.fill("코드를 정리해 줘");
    await press("만들기");
    // The project is allowed by now. The sentence names no tool, and the usual one is not installed here.
    // The reason and the way on stand where the user looks.
    await main.locator(".ui-notice").getByText("CCC가 Claude Code를 쓰려면",{exact:false}).waitFor();
    await main.getByRole("button",{name:"다시 시도"}).waitFor();
    await press("AI 없이 만들기");
    await line("when").getByText("시작할 때를 문장에서 찾지 못했습니다",{exact:false}).waitFor();
    await press("← 자동화 목록");
    await page.locator(".auto-list").getByRole("button",{name:"새 자동화"}).click();
    await press("빈 자동화로 직접 만들기");
    await main.getByText("직접 시작할 때").waitFor();
    assert.equal(await main.getByRole("button",{name:"켜기",exact:true}).getAttribute("aria-disabled"),"true","nothing to turn on yet");
    await press("← 자동화 목록");
    // An example takes no typing at all.
    await page.locator(".auto-list").getByRole("button",{name:"새 자동화"}).click();
    await main.getByRole("button",{name:"매일 아침 저장소 변경 요약"}).click();
    await line("when").getByText("매일 09:00").waitFor();
    await t.until(async () => (await rules()).length === 3,"three rules");
    assert((await rules()).slice(1).every(r => !r.enabled));
    assert.deepEqual(page.problems ?? [],[]);
    console.log("PASS a new automation from one sentence");
});
