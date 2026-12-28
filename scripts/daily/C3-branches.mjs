// C3: branches on the page: a new one, switching with work that is not committed, and merging. No change may get lost.
import { strict as assert } from "node:assert";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitOf } from "./git-page.mjs";
import { task, until } from "./kit.mjs";

await task("C3","가지",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"가격.md":"김밥 3000\n","메모.md":"처음\n"}});
    const read = file => readFileSync(join(project,file),"utf8").replaceAll("\r\n","\n"), write = (file, text) => writeFileSync(join(project,file),text);
    const now = () => t.git(project,"branch","--show-current");
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url), git = await t.step("Git opens",() => gitOf(page,"가게 shop"));
    const {panel,sheet,row,menu,press,done,goTo,changes} = git;
    /** What the page says after a click that does not work, whether in the window of the question or in the panel. */
    const says = async pattern => sheet.getByText(pattern).or(panel.getByText(pattern)).filter({visible:true}).first().waitFor();
    await t.step("a new branch, and the page goes there",async () => {
        await menu("main","여기서 새 브랜치");
        await sheet.locator("input").first().fill("할인");
        await sheet.getByText("만든 뒤 전환").click();
        await t.picture(page,"1-new");
        await press("만들기").click();
        await done();
        await until(() => now() === "할인","the new branch");
        await panel.getByRole("button",{name:"할인"}).first().waitFor();
    });
    await t.step("work that is not committed comes along to another branch",async () => {
        write("메모.md","처음\n쓰는 중\n");
        await git.file("메모.md").waitFor();
        await goTo("main",true);
        await until(() => now() === "main","back on main");
        assert.equal(read("메모.md"),"처음\n쓰는 중\n");
        await goTo("할인",true);
        await until(() => now() === "할인","on the new branch again");
        assert.equal(read("메모.md"),"처음\n쓰는 중\n");
    });
    await t.step("a click counts, although a file changes while the button is held",async () => {
        await done();
        await changes();
        await panel.getByPlaceholder("커밋 메시지").waitFor();
        await row("main").hover();
        await page.mouse.down();
        write("셈.md","1\n");
        await panel.getByText("작업 중인 변경 2개").waitFor();
        assert.equal(await panel.getByRole("button",{name:"여기서 새 브랜치"}).count(),0);
        await page.mouse.up();
        // The commit of the branch comes up beside the history.
        await panel.getByRole("button",{name:"여기서 새 브랜치"}).waitFor({timeout:3000});
        rmSync(join(project,"셈.md"));
        await panel.getByText("작업 중인 변경 1개").waitFor();
    });
    await t.step("a click counts, although a terminal makes a branch or a commit while the button is held",async () => {
        const read = action => page.waitForResponse(async r => r.request().postData()?.includes(`"${action}"`) && r.ok()), click = async (line, git, action) => {
            await line.hover();
            await page.mouse.down();
            const known = read(action);
            t.git(project,...git);
            await known;
            await page.waitForTimeout(300);
            await line.hover();
            await page.mouse.up();
        };
        await done();
        await changes();
        await panel.getByPlaceholder("커밋 메시지").waitFor();
        await click(row("main"),["branch","다른-일"],"gitReferences");
        await panel.getByRole("button",{name:"여기서 새 브랜치"}).waitFor({timeout:3000});
        await row("다른-일").waitFor();
        await changes();
        await panel.getByPlaceholder("커밋 메시지").waitFor();
        // All commits stand one line lower afterwards.
        await click(panel.locator(".git-graph [role=option]",{hasText:"처음"}).first(),["commit","-q","--allow-empty","-m","터미널에서"],"gitGraph");
        await panel.locator("strong",{hasText:/^처음$/}).waitFor({timeout:3000});
        await panel.locator(".git-graph [role=option]",{hasText:"터미널에서"}).waitFor();
        await t.picture(page,"1-held");
        t.git(project,"reset","-q","--soft","HEAD~1");
        t.git(project,"branch","-D","다른-일");
        await row("다른-일").waitFor({state:"detached"});
        await panel.locator(".git-graph [role=option]",{hasText:"터미널에서"}).waitFor({state:"detached"});
        await changes();
    });
    await t.step("a switch that would lose work does not happen, and the page says how to go on",async () => {
        await done();
        write("가격.md","김밥 2500\n");
        await changes();
        await git.file("가격.md").waitFor();
        await panel.getByRole("button",{name:"모두 스테이징"}).click();
        await git.commit("김밥을 싸게",2);
        await until(() => t.git(project,"log","-1","--format=%s") === "김밥을 싸게","the commit");
        await goTo("main");
        await until(() => now() === "main","back on main");
        write("가격.md","김밥 3500\n");
        await git.file("가격.md").waitFor();
        await changes();
        await goTo("할인",true);
        await says(/먼저 커밋하거나 stash에 넣으세요: 가격\.md/);
        assert.equal(await sheet.getByText("잠시 뒤 다시 시도하세요").count(),0);
        await page.waitForTimeout(400);
        await t.picture(page,"2-refused");
        assert.deepEqual([now(),read("가격.md")],["main","김밥 3500\n"]);
        if (await sheet.count()) await press("닫기").click();
    });
    await t.step("a branch is merged, and shows in the history",async () => {
        write("가격.md","김밥 3000\n");
        write("새것.md","떡볶이\n");
        await changes();
        await git.file("새것.md").waitFor();
        await panel.getByRole("button",{name:"모두 스테이징"}).click();
        await git.commit("떡볶이",1);
        await until(() => t.git(project,"log","-1","--format=%s") === "떡볶이","the commit");
        await menu("할인","main에 병합");
        await until(() => press("병합").isEnabled(),"the button to merge");
        await page.waitForTimeout(400);
        await t.picture(page,"3-merge");
        await press("병합").click();
        await done();
        await until(() => read("가격.md") === "김밥 2500\n","the merge");
        assert.equal(t.git(project,"log","-1","--format=%P").split(" ").length,2);
        await panel.getByText(/Merge|병합/).first().waitFor();
        await page.waitForTimeout(500);
        await t.picture(page,"4-merged");
        assert.equal(t.git(project,"status","--short"),"");
    });
    await t.step("a branch that is deleted can be had back",async () => {
        const at = t.git(project,"rev-parse","할인");
        await menu("할인","삭제");
        await until(() => press("삭제").isEnabled(),"the button to delete");
        await press("삭제").click();
        await done();
        await until(() => !t.git(project,"branch","--list","할인"),"the branch is gone");
        await panel.getByRole("button",{name:"되살리기"}).click();
        await press("만들기").click();
        await until(() => t.git(project,"branch","--list","할인"),"the branch is back");
        assert.equal(t.git(project,"rev-parse","할인"),at);
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
