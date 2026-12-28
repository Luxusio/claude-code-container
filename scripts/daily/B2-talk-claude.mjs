// B2: a talk with the real Claude Code in the conversation view.
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { task, until } from "./kit.mjs";

await task("B2","Claude와 대화",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project);
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url);
    const log = page.getByRole("log",{name:"대화"}), field = page.locator(".term").getByLabel("세션에 할 말");
    const say = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    await t.step("a new Claude session is ready for words",async () => { await t.session(page,"가게 shop","claude"); await field.waitFor(); });
    await t.step("an answer appears once",async () => {
        await say("안녕");
        await log.getByText("답: 안녕").waitFor();
        assert.equal(await log.getByText("답: 안녕").count(),1);
    });
    await t.step("a command asks first and runs after the yes",async () => {
        await say("명령 하나 실행해 줘");
        await log.locator("pre").getByText("touch made-by-claude").waitFor();
        await t.picture(page,"question");
        assert.equal(existsSync(join(project,"made-by-claude")),false);
        await page.getByRole("button",{name:/^허용/}).first().click();
        await until(() => existsSync(join(project,"made-by-claude")),"the file of the command");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
