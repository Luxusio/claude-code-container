// B17: two projects at once. What ends or waits in one is seen while the user is in the other, closing a thread leads back to where the user was, and a
// closed thread that goes on is one piece of work on 홈. A thread of Codex that is stopped at once keeps what it was told.
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { answers } from "./delegating.mjs";
import { delay, task, until } from "./kit.mjs";

/** A thread that begins a task of two steps and rests after the first. */
function claude(given) {
    const {text,results,request,use} = given, [,codex] = /Codex에 맡겨: (.+)/.exec(text) ?? [], known = results.join("\n");
    if (codex) return [use("mcp__ccc_agent__thread_start",{title:codex,tool:"codex",task:"할 일: " + codex,request_id:crypto.randomUUID()})];
    if (JSON.stringify(request.messages).includes("From the main conversation of this project") && JSON.stringify(request.messages).includes("할 일: 반만")) {
        if (known.includes('"revision"')) return "반만 했습니다.";
        if (!/할 일: /.test(text)) return undefined;
    }
    return answers(given);
}
await task("B17","두 프로젝트를 오가며 일하기",async t => {
    t.env.DOCKER_HOST = "tcp://127.0.0.1:9";
    const shop = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), blog = t.folder("블로그",{git:true,files:{"글.md":"첫 글\n"}}), fresh = t.folder("새 일",{git:true});
    t.settleClaude(shop,blog); t.settleCodex(shop,blog);
    const server = await t.serve(shop), {open} = await t.browser(), page = await open(server.url); let shots = 0;
    const main = page.getByLabel("메인 대화",{exact:true}).first(), log = main.getByRole("log",{name:"대화"}), field = main.getByRole("textbox").first(), side = page.getByLabel("스레드",{exact:true}).first(), beside = side.locator(".thread-open");
    const project = name => page.locator(".tree .project").filter({hasText:name}), mark = kind => project("가게 shop").locator(".dot." + kind), row = title => side.locator(".thread-list .thread-row").filter({hasText:title}).first();
    const shot = async name => { await delay(400); await t.picture(page,String(++shots).padStart(2,"0") + "-" + name); };
    const type = async (where, text) => { await where.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const go = async name => { await project(name).getByRole("button").first().click(); await page.getByPlaceholder(name + "에 말하기").first().waitFor(); }, home = () => page.locator('[data-key="v:home"]').click();
    const give = async title => { await type(field,"맡겨: " + title); };

    await t.step("a second project beside the first",async () => {
        await page.getByText("가게 shop").first().click(); await field.waitFor();
        await page.getByLabel("프로젝트 만들기").click(); await page.locator("dialog [data-action=add-folder]").click(); await page.locator("dialog input[name=path]").fill(blog); await page.locator("dialog [data-action=use-folder]").click(); await page.locator("dialog button[type=submit]").click();
        await page.getByPlaceholder("블로그에 말하기").first().waitFor();
    });
    await t.step("a thread in the first one does its work and is looked at",async () => {
        await go("가게 shop"); await give("장바구니 고치기"); await page.getByRole("button",{name:"이 컴퓨터에서 실행"}).click();
        await log.getByText("보고를 받았습니다.").waitFor(); await shot("done");
    });
    await t.also("a thread asks while the user is in the other project: the first one has a mark",async () => {
        await give("파일 만들기"); await go("블로그"); await mark("waiting").waitFor(); await shot("asks-elsewhere");
        await go("가게 shop"); await main.getByRole("button",{name:"허락",exact:true}).click(); await until(() => existsSync(join(shop,"made-by-thread")),"the command");
    });
    await t.also("an answer that came meanwhile marks the project, until the user has looked",async () => {
        await go("가게 shop"); await until(async () => await log.getByText("보고를 받았습니다.").count() === 2,"the second report");
        await delay(2000); await go("블로그"); await delay(1500); await shot("nothing-new"); assert.equal(await mark("ready").count(),0,"no mark for what was seen");
        await go("가게 shop"); await type(field,"오래 생각해 줘"); await go("블로그"); await mark("working").waitFor(); await mark("ready").waitFor(); await shot("ended-elsewhere");
        await go("가게 shop"); await log.getByText("답: 오래 생각해 줘").waitFor(); await delay(1500); await go("블로그"); await delay(1500); await shot("looked");
        assert.equal(await mark("ready").count(),0,"the mark goes away once the user has looked");
    });
    await t.also("지난 알림 shows what there was",async () => {
        await home(); await shot("home");
        const direct = page.getByRole("button",{name:"지난 알림",exact:true}); if (await direct.count() && await direct.first().isVisible()) await direct.first().click(); else { await page.locator(".home-switch > button").first().click(); await page.getByRole("menuitem",{name:"지난 알림"}).click(); }
        await delay(1000); await shot("past-notices"); await page.locator(".inbox-card").filter({hasText:"확인하세요"}).filter({hasText:"가게 shop"}).first().waitFor({timeout:5000});
    });
    await t.also("closing a thread from its full view leads back to the project, whatever became of its main conversation",async () => {
        await go("가게 shop"); await give("반만 하기"); await until(async () => /반만/.test(await side.innerText()),"the thread"); await row("반만 하기").click(); await beside.getByText("반만 했습니다.").waitFor(); await shot("half");
        await beside.locator('[data-action="thread-more"]').click(); await page.locator('[data-action="terminal"]:visible').last().click(); await t.sees(page,"반만"); await shot("full");
        const more = page.locator("main header").getByRole("button",{name:/더보기|메뉴/}).first(); await more.click(); await page.locator('[data-action="close"]:visible').last().click(); await delay(500);
        const box = page.locator("dialog[open]"); if (await box.isVisible()) await box.getByRole("button",{name:"닫기",exact:true}).last().click();
        await delay(1500); await shot("closed"); await page.getByPlaceholder("가게 shop에 말하기").first().waitFor({timeout:5000}); assert.match(page.url(),/#p\/[^/]+$/);
    });
    await t.also("a closed thread that goes on stands once on 홈",async () => {
        await delay(32000); await go("가게 shop"); await shot("over"); if (!await beside.isVisible()) await row("반만 하기").click(); await type(beside.getByLabel("세션에 할 말"),"오래 이어서 해 줘"); await beside.getByText("작업 중").waitFor(); await home();
        const jobs = page.locator("[data-job]").filter({hasText:"반만 하기"}); await jobs.first().waitFor(); await delay(1500); await shot("goes-on"); assert.equal(await jobs.count(),1);
        await delay(9000); await shot("went-on"); assert.equal(await jobs.count(),1);
    });
    await t.also("a thread of Codex that is stopped as soon as it can be keeps what it was told",async () => {
        await go("가게 shop"); if (await beside.isVisible()) await beside.locator('[data-action="thread-list"]').click();
        await type(field,"Codex에 맡겨: 오래 주소록"); await row("오래 주소록").locator(".thread-main-button").click(); await beside.getByRole("button",{name:"멈추기"}).click(); await beside.getByText("멈췄습니다").waitFor({timeout:10000}); await shot("stopped");
        await beside.getByRole("log",{name:"대화"}).getByText("할 일: 오래 주소록").waitFor({timeout:2000});
        await type(beside.getByLabel("세션에 할 말"),"이어서 하자"); await beside.getByText("답: 이어서 하자").waitFor(); await shot("stopped-goes-on");
    });
    await t.also("a project whose AI asks in its terminal whether it may work there has a mark too",async () => {
        await page.getByLabel("프로젝트 만들기").click(); await page.locator("dialog [data-action=add-folder]").click(); await page.locator("dialog input[name=path]").fill(fresh); await page.locator("dialog [data-action=use-folder]").click(); await page.locator("dialog button[type=submit]").click();
        await page.getByPlaceholder("새 일에 말하기").first().waitFor(); await type(field,"안녕"); await page.getByRole("button",{name:"이 컴퓨터에서 실행"}).click(); await go("블로그"); await project("새 일").locator(".dot.waiting").waitFor(); await shot("trust-elsewhere");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
},{claude});
