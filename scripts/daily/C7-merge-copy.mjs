// C7: a working copy for one job, "로컬에서 합치기" when it is done, a conflict on the way, and the copy goes. All of it from the 저장소 tab.
import { strict as assert } from "node:assert";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { task, until } from "./kit.mjs";

await task("C7","작업 사본을 로컬에서 합치기",async t => {
    const menu = price => `# 메뉴\n\n- 김밥 ${price}원\n- 라면 4000원\n`, project = t.folder("가게 shop",{git:true,files:{"메뉴.md":menu(3000)}});
    const read = name => readFileSync(join(project,name),"utf8").replaceAll("\r\n","\n"), log = () => t.git(project,"log","-1","--format=%s");
    const commit = (folder, name, text, message) => { writeFileSync(join(folder,name),text); t.git(folder,"add","-A"); t.git(folder,"commit","-qm",message); };
    /** Work that is going on in the user's own folder all the time. */
    writeFileSync(join(project,"쓰던 것.txt"),"아직 커밋 안 함\n");
    const kept = () => assert.equal(read("쓰던 것.txt"),"아직 커밋 안 함\n");

    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url), sheet = page.locator("dialog[open]");
    const repos = page.locator('[data-panel="repositories"]'), git = page.locator('[data-panel="git"]'), notice = git.locator(".git-notice"), op = git.locator(".git-op");
    const says = (text, where, timeout = 10000) => where.getByText(text,{exact:false}).filter({visible:true}).first().waitFor({timeout});
    const press = (where, name) => where.getByRole("button",{name,exact:true}).click(), shot = name => t.picture(page,name);
    const folder = branch => repos.locator(".repos-folder").filter({hasText:branch});
    const copyOf = branch => { const line = t.git(project,"-c","core.quotePath=false","worktree","list","--porcelain").split("\n\n").find(w => w.split("\n").includes("branch refs/heads/" + branch)); return line?.split("\n")[0].slice("worktree ".length); };
    const make = async branch => {
        await press(repos,"작업 사본 만들기");
        await repos.getByLabel("새 브랜치 이름").fill(branch);
        await press(repos,"만들기");
        await folder(branch).waitFor();
        return until(() => copyOf(branch),"the copy of " + branch);
    };
    const merge = async branch => {
        await press(folder(branch),"로컬에서 합치기");
        await says("병합: " + branch,sheet);
    };
    const back = async () => { await press(notice,"저장소 열기"); await repos.waitFor(); };
    const clean = async (branch, path) => {
        await press(folder(branch),"정리");
        await says("작업 사본을 정리할까요?",sheet);
        await shot("clean-" + branch);
        await press(sheet,"정리");
        await says("작업 사본을 정리했습니다",repos);
        assert.equal(existsSync(path),false);
        await folder(branch).waitFor({state:"detached"});
    };

    let copy;
    await t.step("a working copy with a new branch",async () => {
        await t.session(page,"가게 shop","shell");
        await page.locator(".tools > button").last().click();
        await page.locator('#more [data-tool="repositories"]').click();
        copy = await make("할인");
        await shot("1-made");
    });
    await t.step("its work is merged into the user's own folder",async () => {
        commit(copy,"할인.md","# 할인\n\n수요일 10%\n","할인 안내");
        await merge("할인");
        await shot("2-ask");
        await press(sheet,"병합");
        await sheet.waitFor({state:"detached"});
        await says("할인 브랜치를 합쳤습니다",notice);
        await shot("3-merged");
        assert.equal(read("할인.md"),"# 할인\n\n수요일 10%\n");
        assert.equal(log(),"할인 안내");
        kept();
    });
    await t.step("the copy that is no longer needed goes",async () => {
        await back();
        await shot("4-back");
        await clean("할인",copy);
        await shot("5-cleaned");
        kept();
    });
    await t.step("the next copy changes the same line, and has something that is not committed",async () => {
        copy = await make("가격/인상");
        commit(copy,"메뉴.md",menu(3500),"김밥 3500");
        writeFileSync(join(copy,"생각.txt"),"라면도?\n");
        t.git(project,"add","메뉴.md");
        writeFileSync(join(project,"메뉴.md"),menu(3300));
        t.git(project,"commit","-qm","김밥 3300","--","메뉴.md");
        await until(async () => (await folder("가격/인상").textContent()).includes("변경 1"),"the change of the copy",10000);
        await merge("가격/인상");
        await says("커밋하지 않은 변경 1개는 합쳐지지 않습니다",sheet);
        await says("충돌이 예상되는 파일: 메뉴.md",sheet);
        await shot("6-ask-conflict");
    });
    const field = git.locator(".git-conflict textarea"), typed = menu(3400);
    await t.step("the conflict is solved with the user's own words",async () => {
        await press(sheet,"병합");
        await sheet.waitFor({state:"detached"});
        await says("합치지 못한 파일 1개",git);
        await shot("7-conflict");
        await press(git,"Git 전체 보기에서 해결");
        await says("병합 진행 중",op);
        await git.locator(".git-work .git-row",{hasText:"메뉴.md"}).click();
        await field.fill(typed);
        await shot("8-typed");
        await press(git,"이 내용으로 해결");
        await says("충돌 없음",op);
        await press(op,"계속");
        await press(sheet,"계속");
        await op.waitFor({state:"hidden"});
        await shot("9-solved");
        assert.equal(read("메뉴.md"),typed);
        assert.equal(t.git(project,"log","-1","--format=%P").split(" ").length,2);
        kept();
    });
    await t.step("a copy with something that is not committed stays, and the page says why",async () => {
        await page.locator('.dv-default-tab[data-tab="repositories"]').click();
        await press(folder("가격/인상"),"정리");
        await says("아직 정리할 수 없습니다",repos);
        await shot("10-refused");
        await press(repos,"변경 열기");
        await says("생각.txt",git);
        assert.equal(readFileSync(join(copy,"생각.txt"),"utf8"),"라면도?\n");
    });
    await t.step("an agent solves the conflict first, and what the user typed is still there",async () => {
        await page.locator('.dv-default-tab[data-tab="repositories"]').click();
        commit(copy,"메뉴.md",menu(3600),"김밥 3600");
        t.git(project,"commit","-q","--allow-empty","-m","잠깐");
        writeFileSync(join(project,"메뉴.md"),menu(3450));
        t.git(project,"commit","-qm","김밥 3450","--","메뉴.md");
        await merge("가격/인상");
        await press(sheet,"병합");
        await says("병합 진행 중",op);
        await git.locator(".git-work .git-row",{hasText:"메뉴.md"}).click();
        await field.fill(menu(3500) + "- 떡볶이 5000원\n");
        writeFileSync(join(project,"메뉴.md"),menu(3600));
        t.git(project,"add","메뉴.md");
        await says("파일을 닫으세요",notice);
        await shot("10-solved-elsewhere");
        await git.getByRole("button",{name:"파일 비교 닫기"}).click();
        const returned = git.locator(".git-returned");
        await returned.locator("pre").getByText("떡볶이 5000원").waitFor({timeout:10000});
        await shot("11-returned");
        assert.equal(read("메뉴.md"),menu(3600));
        await press(returned,"닫기");
        await press(op,"계속");
        await press(sheet,"계속");
        await op.waitFor({state:"hidden"});
        kept();
    });
    await t.step("the second copy goes too",async () => {
        await page.locator('.dv-default-tab[data-tab="repositories"]').click();
        await clean("가격/인상",copy);
        await shot("12-end");
        assert.equal(t.git(project,"worktree","list").split("\n").length,1);
        kept();
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
