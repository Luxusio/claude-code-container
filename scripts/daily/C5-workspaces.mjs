// C5: a workspace of a branch, on the page and with `ccc @branch`. The folder it comes from must stay as it is.
import { strict as assert } from "node:assert";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitOf } from "./git-page.mjs";
import { task, until } from "./kit.mjs";

await task("C5","작업 공간",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), copy = join(t.home,"가게 shop--새-메뉴");
    writeFileSync(join(project,"쓰던 것.txt"),"아직 커밋 안 함\n");
    const asBefore = () => {
        assert.deepEqual([t.git(project,"branch","--show-current"),t.git(project,"-c","core.quotePath=false","status","--short")],["main","?? \"쓰던 것.txt\""]);
        assert.equal(readFileSync(join(project,"쓰던 것.txt"),"utf8"),"아직 커밋 안 함\n");
    };
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url);
    const {panel,sheet,row,menu} = await t.step("the changes open with one click, and all of Git with another",() => gitOf(page,"가게 shop"));
    await t.step("a working copy with a new branch",async () => {
        await menu("가게 shop","새 작업 사본");
        await sheet.locator("input").first().fill("새-메뉴");
        await t.picture(page,"1-ask");
        await sheet.getByRole("button",{name:"만들기"}).click();
        await sheet.waitFor({state:"detached"});
        await row("가게 shop--새-메뉴").waitFor();
        await t.picture(page,"2-made");
        assert.equal(t.git(copy,"branch","--show-current"),"새-메뉴");
        asBefore();
    });
    await t.step("work in the copy, and commit it there",async () => {
        await menu("가게 shop--새-메뉴","이 사본 보기");
        writeFileSync(join(copy,"메뉴.md"),"- 김밥\n");
        await panel.getByText("메뉴.md").first().waitFor();
        await t.picture(page,"3-changed");
        await panel.getByRole("button",{name:"모두 스테이징"}).click();
        await panel.getByPlaceholder("커밋 메시지").fill("메뉴를 넣는다");
        await panel.getByRole("button",{name:/^파일 1개 커밋$/}).click();
        await until(() => t.git(copy,"log","-1","--format=%s") === "메뉴를 넣는다","the commit");
        await t.picture(page,"4-committed");
        asBefore();
    });
    const remove = sheet.getByRole("button",{name:"제거",exact:true}), close = sheet.getByRole("button",{name:"닫기"});
    await t.step("the copy on the screen says that another one must be opened first",async () => {
        await menu("가게 shop--새-메뉴","제거");
        await sheet.getByText("다른 사본을 연 뒤 제거하세요").waitFor();
        await close.click();
        await menu("가게 shop","이 사본 보기");
        await panel.getByText("쓰던 것.txt").first().waitFor();
    });
    await t.step("a copy with a file that is not committed is kept, and the page says why",async () => {
        writeFileSync(join(copy,"적어둠.txt"),"아직\n");
        await menu("가게 shop--새-메뉴","제거");
        await sheet.getByText(/커밋/).first().waitFor();
        await t.picture(page,"5-refused");
        assert.equal(await remove.isEnabled(),false);
        await close.click();
    });
    await t.step("after the commit it goes, and its branch stays",async () => {
        t.git(copy,"add","-A");
        t.git(copy,"commit","-qm","적어 둔 것");
        await menu("가게 shop--새-메뉴","제거");
        await until(() => remove.isEnabled(),"the button to remove");
        await t.picture(page,"6-remove");
        await remove.click();
        await sheet.waitFor({state:"detached"});
        await until(() => !existsSync(copy),"the folder of the copy is gone");
        await row("가게 shop--새-메뉴").waitFor({state:"detached"});
        await t.picture(page,"7-removed");
        assert.equal(t.git(project,"log","-1","--format=%s","새-메뉴"),"적어 둔 것");
        asBefore();
    });
    // PowerShell takes a bare @side for a variable.
    const side = t.windows ? '"@side"' : "@side", all = t.windows ? '"@"' : "@";
    const terminal = t.terminal(project), there = join(t.home,"가게 shop--side");
    // Without Docker the workspace is made all the same, and the command says what is missing.
    const engine = (await terminal.run("docker image inspect -f ok ccc")).code === 0;
    await t.step("ccc @branch makes a workspace" + (engine ? " and works in it" : ", and says what it needs to work in it"),async () => {
        const made = await terminal.run("ccc " + side + (engine ? " touch made-inside" : ""),180000);
        assert.equal(t.git(there,"branch","--show-current"),"side");
        if (engine) assert.equal(existsSync(join(there,"made-inside")),true,made.text);
        else {
            assert.match(made.text,/docker/i);
            assert.doesNotMatch(made.text,/^\s+at .*:\d+:\d+/m);
            t.note("without Docker: " + made.text.slice(-400));
            writeFileSync(join(there,"made-inside"),"");
        }
        asBefore();
        assert.match((await terminal.run("ccc " + all)).text,/@side/);
    });
    await t.step("ccc @branch rm keeps work, and ccc @branch rm -f deletes the workspace alone",async () => {
        const refused = await terminal.run("ccc " + side + " rm");
        assert.match(refused.text,/not committed\. Commit them first, or use -f/);
        assert.equal(existsSync(join(there,"made-inside")),true);
        const removed = await terminal.run("ccc " + side + " rm -f");
        assert.match(removed.text,/Workspace removed/);
        assert.equal(existsSync(there),false);
        assert.match(t.git(project,"branch","--list","side"),/side/);
        asBefore();
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
