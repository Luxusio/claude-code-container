// F7: CCC is killed in the middle of work, first its server alone, then everything as if the power had gone off.
import { strict as assert } from "node:assert";
import { alive, delay, task, until } from "./kit.mjs";

await task("F7","일하는 중에 갑자기 끝남",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project);
    let server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url);
    const log = p => p.getByRole("log",{name:"대화"}), text = (p, words) => log(p).getByText(words,{exact:true});
    const field = p => p.locator(".term:visible").getByLabel("세션에 할 말").or(p.getByPlaceholder("안녕에 말하기")).first();
    const say = async (p, words) => { await field(p).click(); await p.keyboard.insertText(words); await p.keyboard.press("Enter"); };
    const answered = async (p, words, timeout = 10000) => { await text(p,"답: " + words).first().waitFor({timeout}); assert.equal(await text(p,"답: " + words).count(),1,"the answer to " + words + " is there once"); assert.equal(await text(p,words).count(),1,words + " is there once"); };
    const pidOf = () => t.server()?.identity?.pid;
    await t.step("a talk begins",async () => { await t.session(page,"가게 shop","claude"); await field(page).waitFor(); await say(page,"안녕"); await answered(page,"안녕"); });

    // The server alone is killed while Claude works.
    await say(page,"오래 걸리는 첫 일");
    await delay(1500);
    await field(page).fill("쓰다 만 글");
    // Without what it started: the sessions belong to a process of their own.
    process.kill(pidOf(),"SIGKILL");
    await until(() => !alive(pidOf()),"the server is gone");
    await delay(4000);
    await t.picture(page,"server-gone");
    if (t.app) await t.step("the app offers to start it again",async () => {
        const {answer, look} = await import("./packed-app.mjs");
        await delay(6000); look("F7-question");
        await answer("CCC 서버가 꺼졌습니다","서버 시작",["Return"]);
        await until(() => alive(pidOf()),"another server");
    });
    else { server.terminal.close(); server = await t.step("ccc agent serve starts again",() => t.serve(project)); }
    await t.also("the open page comes back by itself, with the words that were typed",async () => {
        const from = Date.now();
        await page.getByText("서버 연결 끊김").waitFor({state:"hidden"});
        t.note("connected again after " + (Date.now() - from) + " ms");
        await answered(page,"오래 걸리는 첫 일",20000);
        t.note("with the answer after " + (Date.now() - from) + " ms");
        await t.picture(page,"server-back");
        assert.equal(await field(page).inputValue(),"쓰다 만 글");
        await field(page).fill("");
        await say(page,"서버가 돌아온 뒤");
        await answered(page,"서버가 돌아온 뒤");
    });

    // Everything ends at once.
    await say(page,"오래 걸리는 둘째 일");
    await field(page).click(); await page.keyboard.insertText("전기가 나가기 전에 쓴 글");
    // Chromium writes what a page keeps after up to 5 seconds.
    await delay(6000);
    await t.crash();
    if (!t.app) await page.close();
    server = await t.step("after the power is back ccc agent serve starts at once",async () => { const from = Date.now(), s = await t.serve(project); assert(Date.now() - from < 10000,"took " + (Date.now() - from) + " ms"); return s; });
    const later = await open(server.url);
    await t.step("the session is found by clicking, with the talk so far",async () => {
        await later.locator(".tree .project").filter({hasText:"가게 shop"}).first().click();
        await delay(1500);
        await t.picture(later,"project-after");
        await later.locator("body").getByText("안녕",{exact:true}).first().click();
        await answered(later,"안녕");
        await answered(later,"서버가 돌아온 뒤");
        await text(later,"오래 걸리는 둘째 일").first().waitFor();
        await t.picture(later,"talk-after");
    });
    await t.also("the words that were typed before are there",async () => {
        await until(async () => await field(later).inputValue() === "전기가 나가기 전에 쓴 글","the field has the words",5000).finally(() => field(later).fill(""));
    });
    await t.step("the talk goes on, and nothing is sent twice",async () => {
        await say(later,"전기가 돌아온 뒤");
        await answered(later,"전기가 돌아온 뒤",20000);
        await t.picture(later,"goes-on");
        assert.equal(await log(later).getByText("No response requested.").count(),0,"no words that Claude Code writes for itself");
        assert.equal(t.said.claude.filter(s => s.text.trim().endsWith("오래 걸리는 첫 일")).length,1,"the first long task was asked once");
    });
    await t.also("home leads to the talk that goes on",async () => { await later.getByText("홈",{exact:true}).first().click(); await delay(1500); await t.picture(later,"home");
        // The session is open again, so no notice about its end is left, and its card leads to the talk.
        assert.equal(await later.getByRole("button",{name:"세션 열기"}).count(),0);
        await later.locator('[data-part="work"] [data-job]').first().click();
        await delay(1500);
        await t.picture(later,"from-home");
        await answered(later,"전기가 돌아온 뒤",3000);
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
