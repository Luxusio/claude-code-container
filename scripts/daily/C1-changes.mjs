// C1: a change, a new file and a deleted one: look at them, commit only a part, find it in the history. Then the simple view.
import { strict as assert } from "node:assert";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitOf } from "./git-page.mjs";
import { task, until } from "./kit.mjs";

await task("C1","바꾸고 커밋",async t => {
    const lines = Array.from({length:30},(_,i) => `차림표 ${i + 1}`), text = all => all.join("\n") + "\n";
    const project = t.folder("가게 shop",{git:true,files:{"메뉴.txt":text(lines),"옛날 가격.txt":"900\n","src/계산.js":"export const sum = 1;\n"}});
    const git = (...args) => t.git(project,...args), last = () => git("log","-1","--format=%s");
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url), view = await t.step("Git opens",() => gitOf(page,"가게 shop"));
    const {panel,changes,commit,rest} = view;
    /** A line of the list of changes, without the ones of the difference. */
    const listed = name => panel.getByRole("listbox",{name:"변경된 파일"}).locator("[role=option]").filter({hasText:name}).first();
    const changed = lines.with(1,"차림표 2 김밥").with(27,"차림표 28 라면");
    await t.step("a changed, a new and a deleted file show without a reload",async () => {
        writeFileSync(join(project,"메뉴.txt"),text(changed));
        writeFileSync(join(project,"새 가격.txt"),"1200\n");
        rmSync(join(project,"옛날 가격.txt"));
        await panel.getByText("작업 중인 변경 3개").waitFor({timeout:10000});
        await changes();
        for (const name of ["메뉴.txt","새 가격.txt","옛날 가격.txt"]) await listed(name).waitFor();
        await t.picture(page,"1-changes");
    });
    await t.step("one of two places of a file is staged",async () => {
        await listed("메뉴.txt").click();
        await panel.getByText("차림표 28 라면").first().waitFor();
        await page.waitForTimeout(300);
        await t.picture(page,"2-difference");
        await panel.getByRole("button",{name:"이 부분 스테이징"}).first().click();
        await until(() => git("diff","--cached","--name-only","-z").includes("메뉴.txt"),"staged");
        const staged = git("diff","--cached");
        assert.ok(staged.includes("김밥") && !staged.includes("라면"),staged);
        await rest();
        await page.waitForTimeout(300);
        await t.picture(page,"3-part");
    });
    await t.step("only that part is committed",async () => {
        await commit("김밥을 차림표에",1);
        await until(() => last() === "김밥을 차림표에","the commit");
        assert.equal(readFileSync(join(project,"메뉴.txt"),"utf8"),text(changed));
        assert.ok(git("show","HEAD").includes("김밥") && !git("show","HEAD").includes("라면"));
        await panel.getByText("작업 중인 변경 3개").waitFor();
    });
    await t.step("the rest is committed with the mouse",async () => {
        await rest();
        await changes();
        await panel.getByRole("button",{name:"모두 스테이징"}).click();
        await commit("나머지",3);
        await until(() => last() === "나머지","the commit");
        assert.equal(git("status","--porcelain"),"");
        assert.equal(git("log","-1","--name-only","--format=","-z").split("\0").filter(Boolean).length,3);
    });
    await t.step("the history shows what a commit changed",async () => {
        await panel.getByText("김밥을 차림표에",{exact:true}).first().click();
        await panel.getByText("메뉴.txt",{exact:true}).filter({visible:true}).first().click();
        await panel.getByText("차림표 2 김밥").filter({visible:true}).first().waitFor();
        await page.waitForTimeout(300);
        await t.picture(page,"4-history");
    });
    await t.step("the simple view saves everything with one button",async () => {
        await panel.getByRole("button",{name:"간단히"}).click();
        writeFileSync(join(project,"메모.txt"),"내일 문 닫음\n");
        await panel.getByText("작업 중인 변경 1개").waitFor();
        await changes();
        await listed("메모.txt").waitFor();
        await panel.getByPlaceholder("무엇을 바꿨는지 적어 두세요").fill("쉬는 날");
        await page.waitForTimeout(300);
        await t.picture(page,"5-simple");
        await panel.getByRole("button",{name:"변경 저장",exact:true}).click();
        await until(() => last() === "쉬는 날","saved");
        assert.equal(git("status","--porcelain"),"");
        await page.waitForTimeout(600);
        await t.picture(page,"6-saved");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
