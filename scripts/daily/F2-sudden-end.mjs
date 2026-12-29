// F2: everything of CCC ends at once, as when the power goes off, while an AI works, a question is open, a shell runs and files are staged. Then the user starts CCC again.
import { strict as assert } from "node:assert";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until } from "./kit.mjs";

await task("F2","갑자기 꺼진 컴퓨터",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"메뉴.md":"커피 3000\n"}});
    t.settleClaude(project); t.settleCodex(project);
    let server = await t.serve(project), browser = await t.browser(), page = await browser.open(server.url);
    const parts = () => ({field:page.locator(".term").getByLabel("세션에 할 말"),log:page.getByRole("log",{name:"대화"}),side:page.getByRole("complementary",{name:"스레드"})});
    const look = name => t.picture(page,name);
    const type = async text => { const {field} = parts(); await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const say = async text => { await type(text); await parts().log.getByText("답: " + text).waitFor(); };
    const panel = () => page.locator('[data-panel="git"]');
    const commit = async words => { await panel().getByText(/^작업 중인 변경/).click(); await panel().getByPlaceholder(/무엇을 바꿨는지|커밋 메시지/).click(); await page.keyboard.insertText(words); await panel().getByRole("button",{name:/^(커밋|변경 저장|저장)/}).filter({visible:true}).last().click(); };
    // The page keeps the panel with the changes open. The list of the threads stands beside the conversation once it is closed.
    const list = async () => { await page.locator(".tree .project",{hasText:"가게 shop"}).click(); await delay(1500); const close = page.getByRole("button",{name:"변경 닫기"}); if (await close.isVisible()) await close.click(); await parts().side.waitFor(); };
    const start = async (tool, text) => { await t.session(page,"가게 shop",tool); if (tool !== "shell") { await parts().field.waitFor(); await say(text); } };
    await t.step("work in five sessions",async () => {
        await start("claude","메뉴판 만들기");
        await start("claude","가격 고치기");
        await start("codex","사진 정리");
        await start("shell");
        await t.sees(page,t.windows ? "shop>" : /[$%] *$/m); await page.locator('[data-panel="session"] .term-screen:not([hidden])').click(); await page.keyboard.type(t.windows ? "cd .. & echo here" : "cd ..; echo here"); await page.keyboard.press("Enter"); await t.sees(page,"here");
        writeFileSync(join(project,"메뉴.md"),"커피 3500\n"); t.git(project,"add","-A");
        const {side} = parts(), row = name => side.locator(".thread-list").getByText(name,{exact:true}), back = side.getByRole("button",{name:"스레드 목록"});
        await list();
        for (const [name,text] of [["가격 고치기","명령 하나 실행해 줘"],["메뉴판 만들기","오래 걸리는 일"],["사진 정리","오래 걸리는 사진"]]) {
            await row(name).click(); await side.getByLabel("세션에 할 말").click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); await delay(700); await back.click();
        }
        await look("before");
    });
    await t.step("a commit whose hook takes long",async () => {
        const slow = join(project,"slow");
        writeFileSync(join(project,".git/hooks/pre-commit"),"#!/bin/sh\nif [ -f slow ]; then echo ran >> hook-ran; sleep 60; fi\n",{mode:0o755});
        writeFileSync(join(project,".git/info/exclude"),"slow\nhook-ran\n"); writeFileSync(slow,"");
        await page.getByRole("button",{name:/^변경/}).first().click(); await delay(1500); await look("changes");
        await page.getByRole("button",{name:"내용 보기…"}).click(); await page.locator("dialog[open]").getByRole("button",{name:"허용",exact:true}).click(); await delay(1500);
        await page.locator("dialog[open]").waitFor({state:"detached"});
        await commit("가격 올림"); await delay(1500); await look("committing");
        await until(() => existsSync(join(project,"hook-ran")),"the hook runs",15000);
    });
    await t.step("everything ends at once",async () => { await t.crash(); await delay(1500); await look("off"); });
    await t.step("CCC starts again",async () => { server = await t.serve(project); if (t.app) page = await (await t.browser()).open(); else await page.goto(server.url); await list(); await delay(4000); await look("again");
        await page.locator("aside").first().getByText("홈",{exact:true}).click(); await delay(1500); await look("home"); assert.equal(await page.getByText("연결 유실").count(),0,"nothing to look after: all of them go on");
    });
    const {side} = parts(), beside = side.getByLabel("세션에 할 말"), row = name => side.locator(".thread-list").getByText(name,{exact:true});
    for (const [name,cut] of [["메뉴판 만들기","오래 걸리는 일"],["가격 고치기","명령 하나 실행해 줘"],["사진 정리","오래 걸리는 사진"]]) await t.also(name + " goes on where it was",async () => {
        await list();
        if (await side.getByRole("button",{name:"스레드 목록"}).isVisible()) await side.getByRole("button",{name:"스레드 목록"}).click();
        await row(name).click(); await side.getByText("답: " + name,{exact:true}).waitFor(); await delay(1500); await look("open " + name);
        assert.equal(await side.getByText(cut,{exact:true}).count(),1,"what the user had said last stands there once");
        await side.getByText("프로그램이 꺼져 하던 일이 여기서 끊겼습니다").first().waitFor({timeout:5000}); assert.equal(await side.getByRole("button",{name:"이어서 하기"}).count(),1);
        assert.equal(await side.getByText("No response requested.").count(),0);
        await beside.click(); await page.keyboard.insertText("이어서 하자"); await page.keyboard.press("Enter");
        await side.getByText("답: 이어서 하자",{exact:true}).waitFor({timeout:30000}); await look("on " + name);
    });
    await t.also("the commit is made after all",async () => {
        rmSync(join(project,"slow"));
        await page.getByRole("button",{name:/^변경/}).first().click(); await delay(1500); await look("changes again");
        await commit("가격 올림"); await until(() => t.git(project,"log","-1","--format=%s").includes("가격 올림"),"the commit",15000); await delay(1500); await look("committed");
    });
    await t.also("Git has no lock left and the staged change is there",async () => { assert.equal(t.git(project,"status","--porcelain"),""); assert.equal(t.git(project,"show","HEAD:메뉴.md"),"커피 3500"); });
});
