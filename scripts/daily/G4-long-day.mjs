// G4: a long day on this computer without containers. Three times the same talks go on, something is committed, half a sentence is left,
// and then CCC goes away in another way: ended and started again, killed with everything, and closed with its window.
import { strict as assert } from "node:assert";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until } from "./kit.mjs";

await task("G4","긴 하루: 여러 일과 세 번의 다시 시작",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), talks = {claude:[],codex:[]}, commits = [];
    t.settleClaude(project);
    t.settleCodex(project);
    // One browser for the whole day: it holds what was not sent.
    const {open} = await t.browser();
    let server = await t.serve(project), page = await open(server.url);
    const side = () => page.getByRole("complementary",{name:"스레드"}), log = () => page.getByRole("log",{name:"대화"}).filter({visible:true}).last(), field = () => page.getByLabel("세션에 할 말").filter({visible:true}).last();
    const text = words => log().getByText(words,{exact:true});
    const say = async (tool, words) => {
        await field().click(); await page.keyboard.insertText(words); await page.keyboard.press("Enter");
        // Right after a crash the server can be too busy to answer. The page says so, and the words wait for a press.
        const again = log().getByRole("button",{name:"다시 보내기"});
        await until(async () => await text("답: " + words).isVisible() || await again.isVisible(),"an answer");
        if (await again.isVisible()) { t.note("words right after the start: " + (await log().getByText(/^보내지 못했습니다/).last().innerText())); await delay(3000); await again.click(); }
        await text("답: " + words).waitFor(); talks[tool].push(words);
    };
    /** The talk is found by its first words in the list of the project. */
    const find = async tool => {
        await page.locator(".tree .project").filter({hasText:"가게 shop"}).first().click();
        const back = side().getByRole("button",{name:"스레드 목록"}), narrow = page.locator("[data-action=threads]").filter({visible:true}), row = side().locator(".thread-list").getByText(talks[tool][0],{exact:true}).first();
        await until(async () => await back.isVisible() || await row.isVisible() || await narrow.isVisible(),"the threads of the project");
        // Beside an open panel only one of the two has room.
        if (await narrow.isVisible()) await narrow.click();
        await until(async () => await back.isVisible() || await row.isVisible(),"the list of threads");
        if (await back.isVisible()) await back.click();
        await row.click();
    };
    /** Everything that was said is there, once. */
    const whole = async tool => {
        await find(tool);
        for (const words of talks[tool]) {
            await text("답: " + words).first().waitFor();
            assert.deepEqual([await text(words).count(),await text("답: " + words).count()],[1,1],tool + ": " + words);
        }
    };
    await t.step("a talk with each tool",async () => {
        for (const tool of ["claude","codex"]) { await t.session(page,"가게 shop",tool); await field().waitFor(); await say(tool,tool + "에게 맡긴 일"); }
    });
    const ways = {
        "아침, 다시 시작":async () => { await server.stop(); await delay(2000); server = await t.serve(project); },
        "점심, 전부 꺼짐":async () => { await t.crash(); await page.close(); server = await t.serve(project); page = await open(server.url); },
        "저녁, 창 닫기":async () => { await page.close(); await delay(2000); page = await open(server.url); },
    };
    for (const [name, away] of Object.entries(ways)) {
        const of = what => name + ": " + what;
        await t.step(of("the talks go on, and what they did is committed"),async () => {
            for (const tool of ["claude","codex"]) { await find(tool); await say(tool,name.split(",")[0] + "에 한 말"); }
            const file = name.split(",")[0] + ".md";
            writeFileSync(join(project,file),"# " + name + "\n");
            // The panel stays open in the next window, and there its own buttons have the same name.
            const panel = page.locator('[data-panel="git"]');
            if (!await panel.isVisible()) await page.getByRole("button",{name:"변경"}).first().click();
            await panel.getByRole("button",{name:"Git 전체 보기"}).click();
            await panel.getByText(/^작업 중인 변경/).first().click();
            await panel.getByText(file,{exact:true}).first().waitFor();
            await panel.getByRole("button",{name:"모두 스테이징"}).click();
            await panel.getByPlaceholder("커밋 메시지").fill(name);
            await panel.getByRole("button",{name:"파일 1개 커밋"}).click();
            await panel.getByRole("button",{name:"스테이징한 변경이 없습니다."}).waitFor();
            await panel.getByRole("button",{name:"간단히"}).click();
            commits.unshift(name);
        });
        await t.step(of("a shell prints much and stays"),async () => {
            await t.session(page,"가게 shop","shell");
            await page.locator(".term-screen:not([hidden])").last().click();
            await page.keyboard.type(t.windows ? "for /L %i in (1,1,3000) do @echo line %i" : "seq -f 'line %.0f' 3000");
            await page.keyboard.press("Enter");
            await t.sees(page,"line 3000");
        });
        await t.step(of("CCC goes away in the middle of a sentence, and comes back"),async () => {
            await find("claude");
            await field().click();
            await page.keyboard.insertText("쓰다 만 말, " + name);
            await delay(1000);
            await away();
        });
        await t.step(of("both talks are whole, the sentence is there, and nothing is asked twice"),async () => {
            await whole("claude");
            await t.picture(page,name);
            assert.equal(await field().inputValue(),"쓰다 만 말, " + name);
            await field().fill("");
            await whole("codex");
            for (const tool of ["claude","codex"]) for (const words of talks[tool]) assert.equal(t.said[tool].filter(s => (tool === "claude" ? s.text : s).trim() === words).length,1,tool + " was asked once: " + words);
            assert.deepEqual(t.git(project,"log","--format=%s").split("\n"),[...commits,"처음"]);
            assert.equal(t.git(project,"status","--porcelain"),"");
        });
    }
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
