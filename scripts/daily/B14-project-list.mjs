// B14: projects are added, renamed and taken off the list. The folders on disk stay as they are.
import { strict as assert } from "node:assert";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { task, until } from "./kit.mjs";

/** Every file and folder below `path` with content and time. */
const everything = path => readdirSync(path,{recursive:true,withFileTypes:true}).map(e => { const own = join(e.parentPath,e.name), s = statSync(own); return [relative(path,own),s.mtimeMs,s.isFile() ? readFileSync(own,"hex") : ""]; }).sort();

await task("B14","프로젝트 목록 정리",async t => {
    t.env.DOCKER_HOST = "tcp://127.0.0.1:9";
    const shop = t.folder(join("문서","내 가게 shop"),{git:true,files:{"읽어보기.md":"# 가게\n","안쪽/b.txt":"b"}}), plain = t.folder("그냥 폴더",{files:{"a.txt":"a"}});
    const before = [everything(shop),everything(plain)];
    const server = await t.serve(shop), {open} = await t.browser(), page = await open(server.url);
    // A closed dialog stays in the page while it fades, so everything is looked for in the open one.
    const box = page.locator("dialog[open]"), rows = page.locator(".tree .project"), name = box.getByLabel("프로젝트 이름"), make = box.locator("button[type=submit]");
    const listed = async (...names) => { await until(async () => JSON.stringify(await rows.locator(".clip").allTextContents()) === JSON.stringify(names),"the list: " + names.join(", "),10000).catch(async e => { throw new Error(e.message + "; it has " + await rows.locator(".clip").allTextContents()); }); };
    const start = async () => { await page.getByRole("button",{name:"프로젝트 만들기"}).first().click(); await name.waitFor(); await name.fill(""); };
    const typed = async path => { await start(); await box.locator("[data-action=add-folder]").click(); await box.getByLabel("폴더의 전체 경로").fill(path); };
    const made = () => box.waitFor({state:"detached",timeout:10000});
    const add = async path => { await typed(path); await box.locator("[data-action=use-folder]").click(); await make.click(); };
    const menu = async (project, action) => { await rows.filter({hasText:project}).click({button:"right"}); await page.locator(`[data-action=${action}]:visible`).click(); };

    await t.step("the folder of the start is a project, with its Korean name and spaces",() => listed("내 가게 shop"));
    await t.step("a new project by its name, pressed twice, is one",async () => {
        await start();
        await t.picture(page,"dialog");
        await name.fill("새 가게");
        await make.dblclick();
        await made();
        await listed("내 가게 shop","새 가게");
        assert.deepEqual(readdirSync(join(t.home,".ccc","projects")),["새 가게"]);
    });
    await t.also("the same name again is another project",async () => {
        await start();
        await name.fill("새 가게");
        await page.keyboard.press("Enter");
        await made();
        await listed("내 가게 shop","새 가게","새 가게 2");
    });
    await t.also("a name that no folder can have is refused with the reason",async () => {
        await start();
        await name.fill("가게: 1/2");
        await make.click();
        await box.getByText("이 이름으로는 폴더를 만들 수 없습니다").waitFor();
        await t.picture(page,"bad-name");
        await box.getByRole("button",{name:"취소"}).click();
    });
    await t.also("a folder without Git is a project too",async () => {
        await add(plain);
        await made();
        await listed("내 가게 shop","새 가게","새 가게 2","그냥 폴더");
    });
    await t.also("the same folder again opens its project and says so",async () => {
        await add(shop);
        await page.getByText("이미 추가한 폴더라서 ‘내 가게 shop’ 프로젝트를 열었습니다.").waitFor();
        await t.picture(page,"twice");
        await made();
        await listed("내 가게 shop","새 가게","새 가게 2","그냥 폴더");
    });
    await t.also("a folder inside of a project is a project of its own",async () => {
        await add(join(shop,"안쪽"));
        await made();
        await listed("내 가게 shop","새 가게","새 가게 2","그냥 폴더","안쪽");
    });
    const long = "아주 긴 이름의 프로젝트 " + "가나다라마바사".repeat(6);
    await t.also("a project gets another name, its folder does not",async () => {
        await menu("그냥 폴더","rename");
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.insertText(long);
        await page.keyboard.press("Enter");
        await listed("내 가게 shop","새 가게","새 가게 2",long,"안쪽");
        await t.picture(page,"long-name");
        assert.equal(existsSync(plain),true);
    });
    await t.also("a project leaves the list after a question, and comes back with its folder",async () => {
        await menu(long,"archive");
        await box.getByRole("button",{name:"취소"}).click();
        await box.waitFor({state:"detached"});
        await menu(long,"archive");
        await t.picture(page,"remove");
        await box.getByRole("button",{name:"보관"}).click();
        await listed("내 가게 shop","새 가게","새 가게 2","안쪽");
        await page.reload();
        await listed("내 가게 shop","새 가게","새 가게 2","안쪽");
        await add(plain);
        await made();
        await listed("내 가게 shop","새 가게","새 가게 2",long,"안쪽");
    });
    await t.step("the folders on disk are untouched",() => { assert.deepEqual([everything(shop),everything(plain)],before); });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
