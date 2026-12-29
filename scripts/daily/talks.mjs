// The talk of B2 and B3: the same steps with the real Claude Code and the real Codex.
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { task, until } from "./kit.mjs";

export const talk = (id, title, tool) => task(id,title,async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), made = join(project,"made-by-" + tool), isClaude = tool === "claude";
    if (isClaude) t.settleClaude(project); else t.settleCodex(project);
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url);
    const log = page.getByRole("log",{name:"대화"}), field = page.locator(".term").getByLabel("세션에 할 말"), stop = page.getByRole("button",{name:"멈추기"});
    const say = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const once = async text => { await log.getByText(text,{exact:true}).waitFor(); assert.equal(await log.getByText(text,{exact:true}).count(),1,"once: " + text); };
    const given = text => t.said[tool].filter(s => (isClaude ? s.text : s) === text).length;
    await t.step("a new session is ready for words",async () => { await t.session(page,"가게 shop",tool); await field.waitFor(); await t.picture(page,"1-new"); });
    await t.step("what is said and the answer appear once",async () => { await say("안녕"); await once("안녕"); await once("답: 안녕"); assert.equal(given("안녕"),1); await t.picture(page,"2-answer"); });
    await t.step("a command asks first and runs after the yes",async () => {
        await say("명령 하나 실행해 줘");
        await log.locator("pre").getByText("touch made-by-" + tool).waitFor(); await t.picture(page,"3-question");
        assert.equal(existsSync(made),false);
        await log.getByRole("button",{name:"허락",exact:true}).click();
        await until(() => existsSync(made),"the file of the command");
        await log.getByRole("button",{name:"허락",exact:true}).waitFor({state:"detached"});
    });
    if (isClaude) await t.step("a question with choices is answered with the mouse",async () => {
        await say("하나 골라 줘");
        await log.getByRole("button",{name:/운영 서버/}).click(); await log.getByRole("button",{name:"답하기",exact:true}).click();
        await log.getByText('="운영 서버"').waitFor(); await t.picture(page,"4-choice");
    });
    await t.step("work can be stopped, and the talk goes on",async () => {
        await stop.waitFor({state:"hidden"});
        await say("오래 걸리는 일"); await until(() => given("오래 걸리는 일") === 1,"the long work"); await stop.click(); await stop.waitFor({state:"hidden"}); await t.picture(page,"5-stopped");
        await say("이어서 하자"); await once("답: 이어서 하자");
    });
    await t.step("what is said during work waits and arrives once",async () => {
        await say("오래 걸리는 다른 일"); await until(() => given("오래 걸리는 다른 일") === 1,"the long work");
        await say("그다음 일"); await t.picture(page,"6-waits"); await once("답: 오래 걸리는 다른 일"); await once("답: 그다음 일"); await once("그다음 일"); assert.equal(given("그다음 일"),1);
    });
    await t.step("the same talk is in the terminal view, and back",async () => {
        await page.getByRole("button",{name:"터미널로 보기"}).click(); await t.sees(page,"그다음 일"); await t.picture(page,"7-terminal");
        await page.getByRole("button",{name:"대화로 보기"}).click(); await once("답: 그다음 일");
    });
    let its = "";
    await t.step("a message that did not get away, and words beside it, are there on the page of the project too",async () => {
        its = page.url();
        const isSaid = r => r.postData()?.includes('"talkSay"');
        await page.route("**/api",route => isSaid(route.request()) ? route.abort() : route.fallback());
        await say("못 가는 말"); await log.getByText(/전달됐는지 확인하지 못했습니다|보내지 못했습니다|보내는 중/).first().waitFor(); await field.fill("쓰다 만 말");
        await page.locator(".tree .project",{hasText:"가게 shop"}).click(); await page.locator(".thread-list [data-thread]").first().click();
        const beside = page.locator(".threads .session-talk:visible").filter({hasText:"못 가는 말"}); await beside.waitFor(); await t.picture(page,"8-beside");
        assert.equal(await beside.getByLabel("세션에 할 말").inputValue(),"쓰다 만 말");
        // The browser reports the request that was held back here.
        for (let i; (i = t.problems.findIndex(p => p.includes("net::ERR_FAILED"))) >= 0;) t.problems.splice(i,1);
    });
    await t.step("words that were not sent are there after a reload, wherever the talk is opened",async () => {
        const beside = page.locator(".threads .session-talk:visible").filter({hasText:"못 가는 말"}).getByLabel("세션에 할 말"), has = (where, text) => until(async () => await where.inputValue() === text,"the words " + text);
        await page.goto(its); await page.reload(); await field.waitFor(); await has(field,"쓰다 만 말"); await field.fill("세션에서 쓴 말"); await page.waitForTimeout(500); await page.reload();
        await page.locator(".tree .project",{hasText:"가게 shop"}).click(); await page.locator(".thread-list [data-thread]").first().click(); await beside.waitFor(); await has(beside,"세션에서 쓴 말"); await t.picture(page,"9-reloaded");
        await beside.fill("스레드에서 쓴 말"); await page.waitForTimeout(500); await page.goto(its); await page.reload(); await field.waitFor(); await has(field,"스레드에서 쓴 말");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
