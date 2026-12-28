// F1: the user closes the browser in the middle of work, opens it again, and starts the server again.
import { strict as assert } from "node:assert";
import { task, until } from "./kit.mjs";

await task("F1","닫고 다시 열기",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project);
    let server = await t.serve(project);
    const {open} = await t.browser(); let page = await open(server.url), url;
    const log = () => page.getByRole("log",{name:"대화"}), field = () => page.locator(".term").getByLabel("세션에 할 말");
    const main_ = () => page.getByRole("region",{name:"메인 대화"});
    const type = async text => { await field().click(); await page.keyboard.insertText(text); }, say = async text => { await type(text); await page.keyboard.press("Enter"); };
    const once = async text => { await log().getByText(text,{exact:true}).waitFor(); assert.equal(await log().getByText(text,{exact:true}).count(),1,"once: " + text); };
    const given = text => t.said.claude.filter(s => s.text === text).length;
    await t.step("words that were still on their way when the page was closed are there again",async () => {
        await page.getByText("가게 shop").first().click();
        const main = page.getByRole("region",{name:"메인 대화"}), text = "컨테이너를 준비하는 동안 보낸 말";
        await main.getByLabel("세션에 할 말").click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter");
        await main.getByText("대화를 시작하는 중입니다",{exact:false}).first().waitFor(); url = page.url(); await page.waitForTimeout(500); await page.close(); await new Promise(done => setTimeout(done,1000));
        page = await open(url); await main_().getByText(text,{exact:true}).waitFor(); await main_().getByRole("button",{name:"다시 보내기"}).waitFor(); await t.picture(page,"0-unsent");
        await main_().getByRole("button",{name:"지우기"}).click(); await main_().getByText(text,{exact:true}).waitFor({state:"detached"});
        await page.reload(); await main_().getByLabel("세션에 할 말").waitFor(); assert.equal(await main_().getByText(text,{exact:true}).count(),0,"what was removed stays away");
    });
    await t.session(page,"가게 shop","claude"); await field().waitFor(); await say("안녕"); await once("답: 안녕");
    await t.step("work goes on without the browser, and typed words stay",async () => {
        await say("오래 걸리는 일"); await until(() => given("오래 걸리는 일") === 1,"the long work"); await type("아직 안 보낸 말"); await page.waitForTimeout(500);
        url = page.url(); await page.close(); await new Promise(done => setTimeout(done,9000));
        page = await open(url); await once("답: 오래 걸리는 일"); await once("오래 걸리는 일"); await t.picture(page,"1-again");
        assert.equal(await field().inputValue(),"아직 안 보낸 말");
        await field().click(); await page.keyboard.press("Enter"); await once("답: 아직 안 보낸 말");
    });
    await t.step("the page that stays open connects again to a server that was started again",async () => {
        await say("오래 걸리는 두 번째 일"); await until(() => given("오래 걸리는 두 번째 일") === 1,"the long work"); await type("서버가 없을 때 쓴 말");
        await server.stop(); await page.waitForTimeout(1500); await t.picture(page,"2-away"); server = await t.serve(project);
        await once("답: 오래 걸리는 두 번째 일"); assert.equal(await field().inputValue(),"서버가 없을 때 쓴 말"); await t.picture(page,"3-back");
        await field().click(); await page.keyboard.press("Enter"); await once("답: 서버가 없을 때 쓴 말"); assert.equal(given("서버가 없을 때 쓴 말"),1);
    });
    await t.step("a new window with the new address shows the same",async () => {
        await page.close(); page = await open(server.url); await page.getByText("가게 shop").first().click(); await t.picture(page,"4-new-window");
        await page.getByText(/오래|안녕/).first().waitFor();
    });
    await server.stop();
});
