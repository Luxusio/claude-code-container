// B9: a talk that the user had with Claude Code or Codex in a terminal is found in CCC and goes on there.
import { strict as assert } from "node:assert";
import { task } from "./kit.mjs";

await task("B9","지난 대화 이어하기",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project); t.settleCodex(project);
    for (const [tool,words] of [["claude","결제 오류를 찾아 줘"],["codex","장바구니 시험을 써 줘"]]) await t.step("a talk with " + tool + " in a terminal, without CCC",async () => {
        const terminal = t.terminal(project,{cols:120});
        terminal.enter(tool); const [prompt] = await terminal.sees(tool === "claude" ? /❯|Make auto mode your default/ : /›/); await page_(1500);
        // Claude offers its auto mode first.
        if (prompt.startsWith("Make")) { terminal.type("\x1b"); await page_(1000); }
        terminal.type(words); await page_(500); terminal.enter();
        // Codex overlooks an Enter while it is still starting: people press it again.
        try { await terminal.sees("답: " + words,10000); } catch { terminal.enter(); await terminal.sees("답: " + words); }
        await page_(500); terminal.interrupt(); await page_(300); terminal.interrupt(); await page_(1500); terminal.close();
    });
    const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url);
    await page.getByText("가게 shop").first().click();
    const side = page.locator(".thread-open"), log = side.getByRole("log",{name:"대화"});
    for (const [tool,words] of [["claude","결제 오류를 찾아 줘"],["codex","장바구니 시험을 써 줘"]]) await t.step("the talk with " + tool + " is in the list, shows what was said and goes on",async () => {
        const row = page.locator(".thread-list .thread-row").filter({hasText:words}), done = page.locator("[data-action=done-threads]");
        await row.or(done).first().waitFor(); if (!await row.count()) await done.click();
        assert.equal(await row.count(),1); await t.picture(page,tool + "-1-list");
        await row.locator(".thread-main-button").click(); await log.getByText("답: " + words).waitFor(); await t.picture(page,tool + "-2-before");
        // Codex's own server in the background keeps the talk for a while after the terminal closed it.
        const copy = side.getByRole("button",{name:"사본으로 이어가기"}), held = tool === "codex" && await copy.isVisible();
        if (held) { await copy.click(); await copy.waitFor({state:"detached"}); await t.picture(page,tool + "-copy"); }
        await side.getByRole("textbox").click(); await page.keyboard.insertText("이어서 " + tool); await page.keyboard.press("Enter");
        await log.getByText("답: 이어서 " + tool).waitFor(); await t.picture(page,tool + "-3-goes-on");
        await log.getByText("답: " + words,{exact:true}).waitFor(); for (const text of [words,"답: " + words,"이어서 " + tool,"답: 이어서 " + tool]) assert.equal(await log.getByText(text,{exact:true}).count(),1,text);
        await side.locator("[data-action=thread-list]").click();
        await page.waitForTimeout(1500); assert.equal(await page.locator(".thread-list .thread-row").filter({hasText:words}).count(),held ? 2 : 1,"it stays one talk");
    });
    for (const tool of ["claude","codex"]) await t.step("the talk with " + tool + " goes on after its program was ended in the terminal of CCC",async () => {
        const rows = page.locator(".thread-list .thread-row").filter({hasText:"답: 이어서 " + tool}); await rows.first().locator(".thread-main-button").click(); await log.getByText("답: 이어서 " + tool).waitFor();
        await page.locator(".thread-open [data-action=thread-more]").click(); await page.getByRole("menuitem",{name:"터미널로 보기"}).click();
        await t.sees(page,"답: 이어서 " + tool); await page.locator(".term .xterm:visible").click(); await page.waitForTimeout(500); await page.keyboard.press("Control+c"); await page.waitForTimeout(300); await page.keyboard.press("Control+c"); await page.waitForTimeout(3000); await t.picture(page,tool + "-4-ended");
        await page.locator(".tree .project",{hasText:"가게 shop"}).click(); if (!await side.isVisible()) await rows.first().locator(".thread-main-button").click(); await log.getByText("답: 이어서 " + tool).waitFor(); await t.picture(page,tool + "-5-before");
        await side.getByRole("textbox").click(); await page.keyboard.insertText("한 번 더 " + tool); await page.keyboard.press("Enter");
        await log.getByText("답: 한 번 더 " + tool,{exact:true}).waitFor(); await t.picture(page,tool + "-6-again"); await side.locator("[data-action=thread-list]").click();
    });
    await server.stop();
});
function page_(ms) { return new Promise(done => setTimeout(done,ms)); }
