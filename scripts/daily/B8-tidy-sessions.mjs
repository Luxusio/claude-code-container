// B8: several sessions of a project. Names, going to and fro with half a sentence in each, the search, the archive, closing and taking back.
import { strict as assert } from "node:assert";
import { delay, task, until } from "./kit.mjs";

await task("B8","세션 정리",async t => {
    const project = t.folder("가게 shop",{git:true}), other = t.folder("블로그",{git:true});
    t.settleClaude(project,other); t.settleCodex(project,other);
    const server = await t.serve(project);
    const {open} = await t.browser(), page = await open(server.url);
    const field = page.locator(".term").getByLabel("세션에 할 말"), log = page.getByRole("log",{name:"대화"});
    const say = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); await log.getByText("답: " + text).waitFor(); };
    const look = name => t.picture(page,name);
    const side = page.getByRole("complementary",{name:"스레드"}), row = name => side.locator(".thread-list").getByText(name,{exact:true});
    const list = async () => { await page.locator(".tree .project",{hasText:"가게 shop"}).click(); await side.waitFor(); };
    /** The menu of the session on screen. */
    const act = async name => { await page.getByRole("button",{name:"더보기"}).last().click(); await page.locator(".ui-menu:popover-open, [popover]:popover-open").getByText(name,{exact:true}).click(); };
    await t.step("two talks with Claude and one with Codex",async () => {
        for (const [tool,text] of [["claude","메뉴판 만들기"],["claude","가격 고치기"],["codex","사진 정리"]]) { await t.session(page,"가게 shop",tool); await field.waitFor(); await say(text); }
    });
    await t.also("a new name is in the title and in the list",async () => {
        await act("이름 변경");
        await look("rename");
        await page.keyboard.press("ControlOrMeta+A"); await page.keyboard.insertText("여름 사진 📷 정리"); await page.keyboard.press("Enter");
        await page.locator("header").getByText("여름 사진 📷 정리").waitFor();
        await list();
        await row("여름 사진 📷 정리").waitFor();
        await look("renamed");
    });
    const beside = side.getByLabel("세션에 할 말"), back = side.getByRole("button",{name:"스레드 목록"});
    await t.also("half a sentence stays in each thread",async () => {
        const names = ["메뉴판 만들기","가격 고치기","여름 사진 📷 정리"];
        for (const name of names) { await row(name).click(); await beside.click(); await page.keyboard.insertText(name + " 쓰다 만 글"); await back.click(); }
        await look("drafts");
        await page.locator(".tree .home, .tree button, aside button").getByText("홈",{exact:true}).first().click(); await delay(700); await list();
        for (const name of names.toReversed()) {
            await row(name).click();
            await until(async () => await beside.inputValue() === name + " 쓰다 만 글","the draft of " + name,5000);
            await back.click();
        }
    });
    await t.also("the search finds a thread by a piece of its name, also from the list on the left",async () => {
        await page.keyboard.press("Control+K"); await page.keyboard.insertText("가격"); await delay(500); await page.keyboard.press("Enter");
        await page.locator("header").getByText("가격 고치기").waitFor();
        await page.getByRole("searchbox",{name:"검색",exact:true}).fill("여름"); await delay(500); await look("left search");
        await page.locator(".tree").getByText("여름 사진 📷 정리").first().click();
        await page.locator("header").getByText("여름 사진 📷 정리").waitFor();
        await page.getByRole("searchbox",{name:"검색",exact:true}).fill("");
    });
    await t.also("an archived session leaves the list and comes back",async () => {
        await act("보관"); await delay(1500); await look("archived");
        await list(); await until(async () => !await row("여름 사진 📷 정리").count(),"the list without the archived one",3000); await look("list without it");
        await page.locator("aside").getByText("계정 및 설정").click(); await delay(500); await look("settings menu");
        await page.getByText("보관한 대화",{exact:true}).filter({visible:true}).first().click(); await delay(1500); await look("archive");
        await page.getByRole("button",{name:"보관 해제"}).first().click(); await delay(1500); await look("unarchived"); assert.equal(await page.getByRole("button",{name:"되돌리기"}).count(),0,"the offer to undo is gone");
        await list(); await row("여름 사진 📷 정리").waitFor();
    });
    await t.also("a closed session can be taken back, and one that is not goes on later",async () => {
        await row("가격 고치기").click({button:"right"}); await look("row menu"); await page.locator("[popover]:popover-open").getByText("닫기",{exact:true}).click(); await delay(1500); await look("closed");
        await page.getByRole("button",{name:"되살리기"}).first().click(); await delay(1500); await look("reopened");
        await act("닫기"); await delay(33000); await list(); await look("after 30 s"); assert.equal(await row("가격 고치기").count(),1,"a closed talk stays in the list");
        const find = page.getByRole("searchbox",{name:"검색",exact:true});
        await find.fill("가격"); await delay(700); await look("ended search");
        await page.locator(".tree").getByText("지난 세션").click(); await page.locator(".tree").getByText("가격 고치기").first().click(); await delay(1500); await look("ended");
        await page.getByRole("button",{name:/이어/}).filter({visible:true}).first().click(); await field.waitFor(); await delay(1500); await look("resumed");
        await field.click(); await page.keyboard.press("ControlOrMeta+A"); await say("다시 하자"); await look("goes on");
        assert.ok(await log.getByText("답: 가격 고치기").count(),"the earlier words are there");
        await find.fill(""); await list(); await row("가격 고치기").waitFor(); await look("back in the list");
    });
});
