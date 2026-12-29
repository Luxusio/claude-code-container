// F6: two windows of CCC on the same project, and a second `ccc agent serve` beside them. In the packed app (DAILY_APP=1) the first window is that of the app.
import { strict as assert } from "node:assert";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { alive, delay, kill, task, until } from "./kit.mjs";

await task("F6","CCC 창 두 개",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), made = join(project,"made-by-claude");
    t.settleClaude(project);
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const one = await t.browser(), two = await t.browser({width:1100,height:760,other:true}), a = await one.open(server.url), b = await two.open(server.url);
    const log = page => page.getByRole("log",{name:"대화"}), 
        // The first window shows the session as a page of its own, the others beside the main talk of the project.
        field = page => page === a ? page.locator(".term").getByLabel("세션에 할 말") : page.getByPlaceholder("안녕에 말하기");
    const say = async (page, text) => { await field(page).click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const answered = async (page, text) => { await log(page).getByText("답: " + text,{exact:true}).waitFor({timeout:10000}); assert.equal(await log(page).getByText("답: " + text,{exact:true}).count(),1,text + " is there once"); };

    await t.step("a session begins in the first window",async () => { await t.session(a,"가게 shop","claude"); await field(a).waitFor(); await say(a,"안녕"); await answered(a,"안녕"); });
    await t.step("the second window finds it by clicking and shows the talk",async () => {
        await b.locator(".tree .project").filter({hasText:"가게 shop"}).first().click();
        await t.picture(b,"project-in-second");
        await b.locator("main, .page, body").first().getByText("안녕").first().click({timeout:10000});
        await answered(b,"안녕");
    });
    await t.also("words typed in one window stay while the other one sends",async () => {
        await field(b).click();
        await b.keyboard.insertText("쓰다 만 글");
        await say(a,"첫째 창에서");
        await answered(a,"첫째 창에서");
        await answered(b,"첫째 창에서");
        assert.equal(await field(b).inputValue(),"쓰다 만 글");
        await field(b).fill("");
    });
    await t.also("both windows send at the same moment, and both messages arrive once",async () => {
        await field(a).fill("왼쪽 말");
        await field(b).fill("오른쪽 말");
        await Promise.all([field(a).press("Enter"),field(b).press("Enter")]);
        await delay(6000);
        await t.picture(a,"both-first");
        await t.picture(b,"both-second");
        for (const page of [a,b]) for (const text of ["왼쪽 말","오른쪽 말"])
            await until(async () => await log(page).getByText(text,{exact:true}).count() === 1,text + " once",10000);
        assert(t.said.claude.some(s => s.text.includes("왼쪽 말")) && t.said.claude.some(s => s.text.includes("오른쪽 말")),"Claude got both");
    });
    const card = page => log(page).getByRole("button",{name:/^허락/}).first();
    await t.also("a yes in one window takes the question away in the other",async () => {
        await say(a,"명령 하나 실행해 줘");
        await card(a).waitFor();
        await card(b).waitFor({timeout:10000});
        await card(a).click();
        await until(() => existsSync(made),"the file of the command",10000);
        await card(b).waitFor({state:"detached",timeout:10000});
    });
    await t.also("a yes in both windows at once runs it once and shows no error",async () => {
        rmSync(made,{force:true});
        await say(b,"명령 다시 실행해 줘");
        await Promise.all([card(a).waitFor(),card(b).waitFor()]);
        // Both pointers wait over their button. A click that first looks for it can come after the other window has answered.
        await Promise.all([card(a).hover(),card(b).hover()]);
        await Promise.all([a,b].map(async page => { await page.mouse.down(); await page.mouse.up(); }));
        await until(() => existsSync(made),"the file of the command",10000);
        await delay(1500);
        await t.picture(a,"yes-first");
        await t.picture(b,"yes-second");
        for (const page of [a,b]) await card(page).waitFor({state:"detached",timeout:10000});
        for (const page of [a,b]) assert.equal(await page.getByText("다시 시도하세요").count(),0);
        for (const page of [a,b]) assert.equal(await page.locator(".ui-toast").count(),0,"nothing lies over the field");
    });
    await t.also("a second ccc agent serve leads to the running CCC",async () => {
        const pid = t.server()?.identity?.pid ?? t.server()?.pid, second = t.terminal(project,{cols:160});
        second.enter("ccc agent serve");
        await delay(5000);
        t.note("second serve says: " + second.screen().replace(/[a-f0-9]{48}/g,"…").split("\n").slice(-4).join(" / "));
        assert.equal(t.server()?.identity?.pid ?? t.server()?.pid,pid,"the same server runs");
        await second.sees(server.url.match(/:\d+/)[0],5000);
        second.close();
        assert(alive(pid),"closing the second terminal leaves the server");
    });
    await t.also("a window that is killed leaves the other one working",async () => {
        await field(a).fill("창이 꺼지기 전에 쓴 글");
        await delay(1000);
        if (t.app) { process.kill(t.app.pid,"SIGKILL"); await t.app.gone(); } else await one.browser.close();
        await say(b,"아직 되나");
        await answered(b,"아직 되나");
    });
    await t.also("a session archived in one window is told in the other",async () => {
        const three = await t.browser({other:true}), c = await three.open(server.url);
        await c.locator(".tree .project").filter({hasText:"가게 shop"}).first().click();
        await c.locator("main, .page, body").first().getByText("안녕").first().click();
        await answered(c,"안녕");
        await b.getByRole("button",{name:"스레드 더보기"}).click();
        await t.picture(b,"menu");
        await b.locator("[data-action=archive]:visible").click();
        await delay(2500);
        await t.picture(b,"archived-first");
        await t.picture(c,"archived-second");
    });
    if (t.app) await t.step("the app opens again after that, beside the browser",async () => {
        await t.serve(null);
        await t.app.page.locator(".tree .project").filter({hasText:"가게 shop"}).first().waitFor();
        await delay(2500);
        await t.picture(t.app.page,"app-again");
        await t.app.stop();
    });
    else await t.step("the server ends with Ctrl+C",() => server.stop());
});
