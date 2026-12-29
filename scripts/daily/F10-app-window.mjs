// F10: the window of the app closes, a second one is started, or the app is ended by force, while an AI works and half a sentence stands in the field.
import { strict as assert } from "node:assert";
import { alive, delay, task, until } from "./kit.mjs";

await task("F10","일하는 중에 앱 창 닫기와 다시 열기",async t => {
    if (!process.env.DAILY_APP) return t.skip("all","only with DAILY_APP=1");
    const {answer, fromDock, leave, look, pressX, start} = await import("./packed-app.mjs"), mac = process.platform === "darwin";
    const project = t.folder("가게 shop",{git:true,files:{"메뉴.md":"커피 3000\n"}});
    t.settleClaude(project);
    await t.serve(project);
    const field = () => t.app.page.locator(".term").getByLabel("세션에 할 말"), log = () => t.app.page.getByRole("log",{name:"대화"}), shown = name => t.picture(t.app.page,name);
    const type = async text => { await field().click(); await t.app.page.keyboard.insertText(text); }, say = async text => { await type(text); await t.app.page.keyboard.press("Enter"); };
    const said = text => log().getByText(text,{exact:true}).count(), question = "실행 중인 세션이";
    const others = () => t.running().filter(r => !r.command.includes("--user-data-dir") && !/CCC(?:\.exe)?"? --type=/.test(r.command));
    /** Opens the app again, as the user finds it. The conversation is one click away at most. */
    const again = async (has = field) => { await t.serve(null); await t.app.page.locator(".tree .project",{hasText:"가게 shop"}).waitFor(); await delay(1500); await shown("again " + ++count);
        if (!await has().isVisible()) await t.app.page.getByText("메뉴판 만들기",{exact:true}).filter({visible:true}).first().click(); await has().waitFor(); };
    let count = 0, works = 1;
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
        leave(); await delay(2500); look("F10-question"); await answer(question,"취소",["Escape"]); await delay(1000);
        assert.ok(alive(t.app.pid)); await draftIs("쿠키도 넣어"); look("F10-cancelled"); await finished(1);
    });
    if (mac) await t.step("the red button closes only the window, and the Dock brings it back",async () => {
        await field().press("ControlOrMeta+a"); await t.app.page.keyboard.press("Backspace"); await work("우유도 넣어"); const old = t.app.page; pressX(); await until(() => old.isClosed(),"the window closes",10000); await delay(1000); look("F10-window-closed");
        assert.ok(alive(t.app.pid)); assert.ok(others().length,"the work goes on"); await fromDock(t); await delay(1500); await shown("from the Dock");
        if (!await field().isVisible()) await t.app.page.getByText("메뉴판 만들기",{exact:true}).filter({visible:true}).first().click(); await field().waitFor(); await draftIs("우유도 넣어"); await finished(++works);
    });
    await t.step("the work goes on without the window, and everything is there again",async () => {
        await field().press("ControlOrMeta+a"); await t.app.page.keyboard.press("Backspace"); await work("케이크도 넣어"); leave(); await answer(question,"계속 실행하고 종료",["Return"]); await t.app.gone();
        assert.ok(others().length,"the work goes on"); await delay(3000);
        await again(); await draftIs("케이크도 넣어"); await finished(++works); assert.equal(await said("오래 걸리는 일"),works); await shown("after closing");
    });
    await t.step("the app is ended by force in the middle of work",async () => {
        await field().press("ControlOrMeta+a"); await t.app.page.keyboard.press("Backspace"); await work("빵도 넣어"); /* Chromium writes what a page keeps after up to 5 seconds. */ await delay(6000); process.kill(t.app.pid,"SIGKILL"); await t.app.gone(); await until(() => !t.running().some(r => r.command.includes("--user-data-dir")),"its helpers end",10000);
        assert.ok(others().length,"the work goes on");
        await again(); await draftIs("빵도 넣어"); await finished(++works); assert.equal(await said("오래 걸리는 일"),works); await shown("after force");
    });
    await t.step("ending the sessions too leaves nothing behind, and the talk goes on later",async () => {
        await field().press("ControlOrMeta+a"); await t.app.page.keyboard.press("Backspace"); await work("차도 넣어"); leave(); await answer(question,"세션도 끝내고 종료",["Tab","Tab","Return"]); await t.app.gone();
        // The program with the terminals stays for a while, so that their last output can be read.
        const left = () => t.running().filter(r => !r.command.includes("owner-process.js"));
        await until(() => !left().length,"nothing of CCC runs",20000).catch(error => { throw new Error(error.message + "\n" + left().map(r => r.pid + " " + r.command).join("\n")); });
        await again(log); await log().getByText("답: 메뉴판 만들기").waitFor(); await shown("ended");
        await t.app.page.getByRole("button",{name:/이어가기/}).filter({visible:true}).first().click(); await delay(1500); await shown("taken up again");
        // Claude sometimes offers its auto mode first. That stands in its terminal, which has the keyboard then.
        await until(async () => { if ((await t.screen(t.app.page).catch(() => "")).includes("Make auto mode your default")) { await t.app.page.keyboard.press("Escape"); await delay(1000); } return field().isVisible(); },"the field for words",30000);
        await draftIs("차도 넣어");
        await field().press("Enter"); await log().getByText("답: 차도 넣어").waitFor(); assert.ok(await said("답: 메뉴판 만들기")); await shown("goes on");
    });
});
