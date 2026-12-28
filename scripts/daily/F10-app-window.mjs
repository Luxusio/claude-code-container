// F10: the window of the app closes, a second one is started, or the app is ended by force, while an AI works and half a sentence stands in the field.
import { strict as assert } from "node:assert";
import { alive, delay, kill, task, until } from "./kit.mjs";

await task("F10","일하는 중에 앱 창 닫기와 다시 열기",async t => {
    if (!process.env.DAILY_APP) return t.skip("only with DAILY_APP");
    const {answer, look, pressX, start} = await import("./app.mjs");
    const project = t.folder("가게 shop",{git:true,files:{"메뉴.md":"커피 3000\n"}});
    t.settleClaude(project);
    await t.serve(project);
    const field = () => t.app.page.locator(".term").getByLabel("세션에 할 말"), log = () => t.app.page.getByRole("log",{name:"대화"}), shown = name => t.picture(t.app.page,name);
    const type = async text => { await field().click(); await t.app.page.keyboard.insertText(text); }, say = async text => { await type(text); await t.app.page.keyboard.press("Enter"); };
    const said = text => log().getByText(text,{exact:true}).count(), question = "실행 중인 세션이";
    const others = () => t.running().filter(r => !r.command.includes("--user-data-dir") && !/CCC(?:\.exe)?"? --type=/.test(r.command));
    /** Opens the app again, as the user finds it. The conversation is one click away at most. */
    const again = async () => { await t.serve(null); await t.app.page.locator(".tree .project",{hasText:"가게 shop"}).waitFor(); await delay(1500); await shown("again " + ++count);
        if (!await field().isVisible()) await t.app.page.getByText("메뉴판 만들기",{exact:true}).filter({visible:true}).first().click(); await field().waitFor(); };
    let count = 0;
    /** Work that takes about 20 seconds, and words that are not sent yet. */
    const work = async draft => { await say("오래 걸리는 일"); await delay(2000); await type(draft); await delay(700); };
    const finished = async times => { await until(async () => await said("답: 오래 걸리는 일") === times,"the answer is there " + times + " times",45000); };
    const draftIs = async text => { assert.equal((await field().textContent() || await field().inputValue().catch(() => "")).trim(),text); };

    await t.step("a talk",async () => { await t.session(t.app.page,"가게 shop","claude"); await field().waitFor(); await say("메뉴판 만들기"); await log().getByText("답: 메뉴판 만들기").waitFor(); });
    await t.step("a second start only brings the window to the front",async () => {
        await work("쿠키도 넣어"); const first = t.app.pid, second = start(t); await until(() => !alive(second.pid),"the second one ends",15000);
        assert.ok(alive(first)); await delay(500); look("F10-second start"); await draftIs("쿠키도 넣어"); assert.equal(t.app.context.pages().length,1);
    });
    await t.step("the X asks while there is work, and cancelling changes nothing",async () => {
        pressX(); await delay(2500); look("F10-question"); await answer(question,"취소",["Escape"]); await delay(1000);
        assert.ok(alive(t.app.pid)); await draftIs("쿠키도 넣어"); look("F10-cancelled"); await finished(1);
    });
    await t.step("the work goes on without the window, and everything is there again",async () => {
        await field().press("ControlOrMeta+a"); await t.app.page.keyboard.press("Backspace"); await work("케이크도 넣어"); pressX(); await answer(question,"계속 실행하고 종료",["Return"]); await t.app.gone();
        assert.ok(others().length,"the work goes on"); await delay(3000);
        await again(); await draftIs("케이크도 넣어"); await finished(2); assert.equal(await said("오래 걸리는 일"),2); await shown("after closing");
    });
    await t.step("the app is ended by force in the middle of work",async () => {
        await field().press("ControlOrMeta+a"); await t.app.page.keyboard.press("Backspace"); await work("빵도 넣어"); /* Chromium writes what a page keeps after up to 5 seconds. */ await delay(6000); kill(t.app.pid); await t.app.gone(); await until(() => !t.running().some(r => r.command.includes("--user-data-dir")),"its helpers end",10000);
        assert.ok(others().length,"the work goes on");
        await again(); await draftIs("빵도 넣어"); await finished(3); assert.equal(await said("오래 걸리는 일"),3); await shown("after force");
    });
    await t.step("ending the sessions too leaves nothing behind, and the talk goes on later",async () => {
        await field().press("ControlOrMeta+a"); await t.app.page.keyboard.press("Backspace"); await work("차도 넣어"); pressX(); await answer(question,"세션도 끝내고 종료",["Tab","Tab","Return"]); await t.app.gone();
        // The program with the terminals stays for a while, so that their last output can be read.
        const left = () => t.running().filter(r => !r.command.includes("owner-process.js"));
        await until(() => !left().length,"nothing of CCC runs",20000).catch(error => { throw new Error(error.message + "\n" + left().map(r => r.pid + " " + r.command).join("\n")); });
        await again(); await shown("ended"); await draftIs("차도 넣어"); assert.ok(await said("답: 메뉴판 만들기"));
        await t.app.page.keyboard.press("ControlOrMeta+a"); await field().press("ControlOrMeta+a"); await t.app.page.keyboard.press("Backspace"); await say("이어서 하자"); await log().getByText("답: 이어서 하자").waitFor(); await shown("goes on");
    });
});
