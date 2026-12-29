// G57: a person who makes mistakes all day: the wrong folder, the wrong file, too early, twice, beside the dialog, back and reload.
// After each one there is a way back, the page says it, and nothing is done twice or lost.
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delay, mod, task, until } from "./kit.mjs";

await task("G57","온종일 실수하는 사람",async t => {
    t.env.DOCKER_HOST = "tcp://127.0.0.1:9";
    const shop = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n","a.txt":"하나\n","b.txt":"하나\n","안쪽/c.txt":"c\n"}}), blog = t.folder("blog",{git:true,files:{"글.txt":"글\n"}});
    t.settleClaude(shop,blog);
    const server = await t.serve(shop), {open} = await t.browser(), page = await open(server.url);
    const box = page.locator("dialog[open]"), rows = page.locator(".tree .project"), project = name => rows.filter({hasText:name}).first(), button = (name, where = page) => where.getByRole("button",{name,exact:true}).filter({visible:true}).first();
    const field = page.locator(".term").getByLabel("세션에 할 말"), log = page.getByRole("log",{name:"대화"}).filter({visible:true}), toast = page.locator(".ui-toast"), git = page.locator('[data-panel="git"]'), gitTool = page.locator('[data-tool="git"]').filter({visible:true});
    const listed = names => until(async () => JSON.stringify(await rows.locator(".clip").allTextContents()) === JSON.stringify(names),"the list: " + names,10000), given = text => t.said.claude.filter(s => s.text === text).length, last = () => t.git(shop,"log","-1","--format=%s");
    const name = box.getByLabel("프로젝트 이름"), create = async () => { await button("프로젝트 만들기").click(); await name.waitFor(); };
    const folder = async path => { await box.locator("[data-action=add-folder]").click(); await box.getByLabel("폴더의 전체 경로").fill(path); await box.locator("[data-action=use-folder]").click(); };
    const picture = (() => { let n = 0; return what => t.picture(page,++n + "-" + what); })();
    /** Reloads, and says what the browser asks before. A person who is asked stays. */
    const reload = async () => {
        const asked = []; page.on("dialog",d => { asked.push(d.type()); void d.dismiss(); });
        await page.reload({timeout:3000}).catch(error => { if (!asked.length) throw error; }); await delay(500); page.removeAllListeners("dialog"); return asked;
    };

    await t.also("a file instead of a folder is told as that, and its name does not stay for the next folder",async () => {
        await create(); await folder(join(shop,"a.txt")); await box.locator("button[type=submit]").dblclick();
        await box.getByText("폴더가 아니라 파일입니다. 그 파일이 들어 있는 폴더를 고르세요.").waitFor(); await picture("file"); await page.keyboard.press("Escape"); await box.waitFor({state:"detached"});
        await create(); assert.equal(await name.inputValue(),""); await folder(blog); assert.equal(await name.inputValue(),"blog"); await box.locator("button[type=submit]").dblclick(); await box.waitFor({state:"detached"}); await listed(["가게 shop","blog"]);
    });
    await t.also("a name that was typed is there again after a click beside the dialog, and a reload asks before it takes it away",async () => {
        await create(); await name.fill("내가 쓴 이름"); await page.mouse.click(5,5); await box.waitFor({state:"detached"}); await create(); assert.equal(await name.inputValue(),"내가 쓴 이름");
        assert.deepEqual(await reload(),["beforeunload"]); assert.equal(await name.inputValue(),"내가 쓴 이름");
        await button("취소",box).click(); await box.waitFor({state:"detached"}); assert.deepEqual(await reload(),[],"whoever cancelled is not asked");
    });
    await t.also("a project that was taken off the list says where it is, and comes back with one press",async () => {
        await project("blog").click({button:"right"}); await page.locator("[data-action=archive]:visible").click(); await box.getByRole("button",{name:"보관"}).dblclick(); await listed(["가게 shop"]);
        await toast.getByText("‘blog’ 프로젝트를 보관했습니다.").waitFor(); await button("보관한 대화 보기",toast).waitFor(); await picture("project-gone");
        await button("되돌리기",toast).dblclick(); await listed(["가게 shop","blog"]);
    });
    await t.also("double clicks start one session and send one message",async () => {
        await project("shop").click(); await button("새 스레드").dblclick(); await box.locator("input[name=runtime]").first().waitFor(); await delay(500); assert.equal(await box.count(),1);
        if (!await box.locator(".further").evaluate(e => e.open)) await box.locator(".further summary").click();
        await box.locator(".ui-select[name=environment]").click(); await box.getByRole("option",{name:"이 컴퓨터"}).click(); await box.locator("button[type=submit]").dblclick(); await field.waitFor();
        await field.fill("안녕"); await button("보내기").dblclick(); await log.getByText("답: 안녕",{exact:true}).waitFor(); await delay(1000);
        assert.deepEqual([(await t.moves.sessions(page)).length,given("안녕")],[1,1]);
    });
    await t.also("words that were sent too early are deleted before they arrive, and are in the field again if they are wanted",async () => {
        await field.fill("오래 걸리는 일"); await page.keyboard.press("Enter"); await until(() => given("오래 걸리는 일") === 1,"the long work"); await field.fill("아직 다 쓰지 않은 긴 글"); await page.keyboard.press("Enter");
        await button("지우기",log).dblclick(); await toast.getByText("보내지 않고 지웠습니다.").waitFor(); await log.getByText("아직 다 쓰지 않은 긴 글").waitFor({state:"detached"}); await picture("deleted");
        await button("입력란에 되살리기",toast).dblclick(); assert.equal(await field.inputValue(),"아직 다 쓰지 않은 긴 글");
        await log.getByText("답: 오래 걸리는 일",{exact:true}).waitFor(); await delay(500); assert.equal(given("아직 다 쓰지 않은 긴 글"),0); await field.fill("");
    });
    await t.also("a conversation that was archived or closed by mistake is back with one press",async () => {
        const id = (await t.moves.sessions(page))[0].id, now = async () => { const s = (await t.moves.sessions(page)).find(s => s.id === id); return [!!s?.completed,s?.closed !== undefined,s?.state].join(); };
        for (const [action,back,gone] of [["archive","되돌리기","true,false,running"],["close","되살리기","false,true,running"]]) {
            await button("더보기").click(); await page.locator(`[data-action=${action}]:visible`).dblclick(); await until(async () => await now() === gone,"it is gone: " + gone,5000); await picture(action);
            await button(back,toast).dblclick(); await until(async () => await now() === "false,false,running","it is back",5000);
        }
        await t.moves.show(page,id); await field.waitFor(); await log.getByText("답: 안녕",{exact:true}).waitFor();
    });
    const changed = text => git.getByText(text,{exact:true}).first();
    await t.also("the change of the wrong file is taken back again, also after a reload",async () => {
        writeFileSync(join(shop,"a.txt"),"하나\n둘\n"); writeFileSync(join(shop,"b.txt"),"하나\n셋\n");
        await gitTool.click(); await git.getByText(/^작업 중인 변경 2개/).click(); const back = async () => { await changed("a.txt").click({button:"right"}); await page.getByRole("menuitem",{name:/변경 되돌리기/}).dblclick(); await until(() => readFileSync(join(shop,"a.txt"),"utf8") === "하나\n","a.txt is as before",10000); };
        const there = () => until(() => readFileSync(join(shop,"a.txt"),"utf8") === "하나\n둘\n","the change is there again",10000);
        await back(); await button("되돌린 변경 다시 가져오기",git).dblclick(); await there();
        await back(); await delay(500); await page.reload(); await gitTool.waitFor(); if (!await git.isVisible()) await gitTool.click();
        await git.getByText(/되돌린 변경/).first().click({button:"right"}); await picture("reloaded"); await page.getByRole("menuitem",{name:"이 변경 다시 가져오기",exact:true}).click(); await there();
        assert.deepEqual([readFileSync(join(shop,"b.txt"),"utf8"),t.git(shop,"stash","list")],["하나\n셋\n",""]);
    });
    await t.also("too much was saved, twice pressed: one commit, and it is taken back with its words",async () => {
        await git.getByText(/^작업 중인 변경 2개/).click(); const words = git.locator(".git-commit textarea"); await words.fill("전부 저장"); await button("변경 저장",git).dblclick(); await until(() => last() === "전부 저장","the commit",10000);
        assert.equal(t.git(shop,"rev-list","--count","HEAD"),"2"); await button("마지막 저장 취소",git).dblclick(); await until(() => last() === "처음","it is taken back",10000);
        await git.getByText(/^작업 중인 변경 2개/).waitFor(); assert.deepEqual([await words.inputValue(),readFileSync(join(shop,"a.txt"),"utf8")],["전부 저장","하나\n둘\n"]);
    });
    await t.also("another branch while Claude works: the page asks first, and Escape changes nothing",async () => {
        t.git(shop,"branch","다른"); await field.fill("오래 걸리는 다른 일"); await page.keyboard.press("Enter"); await button("Git 전체 보기",git).click();
        const other = git.locator(".git-refs [role=option]").filter({hasText:"다른"}).first(); await other.waitFor(); await delay(1000); await other.dblclick();
        await box.getByText("세션이 보는 파일도 함께 바뀝니다.").waitFor({timeout:5000}); await picture("branch"); await page.keyboard.press("Escape"); await box.waitFor({state:"detached"}); assert.equal(t.git(shop,"branch","--show-current"),"main"); await button("간단히",git).click();
    });
    await t.also("unsaved words in a file outlive another file, the way home and back, and a reload asks",async () => {
        await page.locator('[data-tool="files"]').filter({visible:true}).click(); const files = page.locator(".files"), code = page.locator(".editor .cm-content");
        await files.getByText("a.txt").click(); await code.click(); await page.keyboard.insertText("쓰던 글 ");
        await files.getByText("b.txt").click(); await box.getByText("a.txt의 변경을 버리고 다른 파일을 열까요?").waitFor(); await picture("other-file"); await page.keyboard.press("Escape"); await box.waitFor({state:"detached"});
        await button("홈").click(); await code.waitFor({state:"hidden"}); await page.goBack(); const tab = page.getByText("에디터",{exact:true}).filter({visible:true}).first(); await tab.click(); await code.waitFor(); assert.match(await code.innerText(),/쓰던 글/);
        assert.deepEqual(await reload(),["beforeunload"]); assert.match(await code.innerText(),/쓰던 글/);
        await code.click(); await page.keyboard.press(mod + "+s"); await until(() => readFileSync(join(shop,"a.txt"),"utf8").includes("쓰던 글"),"the file is saved",10000);
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
