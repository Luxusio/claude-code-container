/** The changes that are not saved yet, for who does not know Git: see, save, take back, and the way to all of Git.
 *  `git-review.mjs` checks the history and the review.
 *  Real page, real Git in a temporary home. Optional: folder for pictures. */
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { writeFileSync, readFileSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");
const { trialHome } = require("./trial-home.cjs");

const pictures = process.argv[2];
sandbox(async t => {
    writeFileSync(join(t.home,".gitconfig"),"[user]\n\tname = 김 기획\n\temail = plan@example.org\n[init]\n\tdefaultBranch = main\n");
    const env = {...process.env,...trialHome(t.home),GIT_CONFIG_NOSYSTEM:"1"};
    const root = t.folder("shop"), git = (...args) => execFileSync("git",args,{cwd:root,env,encoding:"utf8"}).trim();
    const put = (name,text) => writeFileSync(join(root,name),text), read = name => readFileSync(join(root,name),"utf8");
    // Git takes a file away for a moment before it writes the new one.
    const holds = (name,text) => existsSync(join(root,name)) && read(name).includes(text);
    git("init","-q");
    put("안내문.md","# 배송 안내\n\n주문 후 3일 안에 도착합니다.\n");
    put("가격표.csv","상품,가격\n컵,9000\n접시,12000\n");
    git("add","-A"); git("commit","-qm","처음");
    const plain = t.folder("notes");
    writeFileSync(join(plain,"a.txt"),"1\n");
    const server = await t.serve(root), {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:Number(process.env.SCALE ?? 1),colorScheme:process.env.THEME ?? "light"}), page = await t.page(context,server.url,{git:"simple"});
    await t.start(page,"shop");
    const panel = page.locator('[data-panel="git"]'), tool = page.locator('[data-tool="git"]'), rows = panel.locator(".git-work .git-row");
    const until = (work,what) => t.until(work,what,15000), shot = name => pictures ? page.screenshot({path:join(pictures,name + ".png")}) : undefined;
    const names = async () => (await rows.locator(".git-path").allTextContents()).sort();
    const button = name => panel.getByRole("button",{name,exact:true});

    put("안내문.md","# 배송 안내\n\n주문 후 2일 안에 도착합니다.\n제주는 하루 더 걸립니다.\n");
    put("가격표.csv","상품,가격\n컵,9900\n접시,12000\n");
    put("교환 안내.md","# 교환\n\n7일 안에 신청하세요.\n");
    await tool.click();
    // The history comes first. Its first line is the work that is not saved yet.
    const work = () => panel.locator(".git-graph .changes").click();
    await work();
    await until(async () => (await names()).length === 3,"three files");
    await until(async () => (await tool.getAttribute("data-tip")) === "변경: 바뀐 파일 3개","the number");
    await rows.filter({hasText:"안내문.md"}).click();
    await panel.getByText("제주는 하루 더 걸립니다.").waitFor();
    await shot("simple");
    // The message is written with the change in view, as long as the window has room for the files as well.
    const place = async at => (await panel.locator(at).boundingBox())?.height ?? 0, message = panel.locator(".git-commit textarea");
    assert.equal(await message.isVisible(),true,"nowhere to write the message while a change is open");
    const heights = {files:await place(".git-work .git-list"),lines:await place(".git-diff"),box:await place(".git-commit")};
    assert(heights.files > 90 && heights.lines > 200,JSON.stringify(heights));
    await page.setViewportSize({width:1440,height:640});
    assert.equal(await message.isVisible(),false);
    await page.setViewportSize({width:1440,height:900});
    // Beside the history no word of Git is on the screen, except the one way to it.
    const text = (await panel.innerText()).replace("Git 전체 보기","");
    assert.doesNotMatch(text,/스테이징|커밋|Push|Pull|Fetch|[Ss]tash|브랜치|rebase|HEAD|Git/,text);

    // Taking back one file, and taking that back.
    const back = async name => { const row = rows.filter({hasText:name}); await row.hover(); await row.getByRole("button",{name:"이 파일의 변경 되돌리기"}).click(); };
    git("add","안내문.md");
    await until(async () => (await names()).length === 3,"still three files");
    await back("가격표.csv");
    await until(() => holds("가격표.csv","9000"),"the file is as before");
    await until(async () => (await names()).length === 2,"two files");
    assert(read("안내문.md").includes("제주"),"the other file stays");
    // Git changes the files before it is finished, and until then the page asks to click again.
    const busy = panel.getByText("다른 변경을 처리하는 중입니다.",{exact:false});
    const pressed = async (press,done,what) => {
        await press();
        await until(async () => {
            if (done()) return true;
            if (await busy.isVisible()) { await button("닫기").click(); await press(); }
            return false;
        },what);
    };
    const again = () => button("되돌린 변경 다시 가져오기").click();
    await pressed(again,() => holds("가격표.csv","9900"),"the change is back");
    // Git writes the file first and forgets the stash after that.
    await until(() => { try { return git("stash","list") === ""; } catch { return false; /* Git is just deleting it */ } },"nothing is left aside");
    await pressed(() => back("교환 안내.md"),() => !existsSync(join(root,"교환 안내.md")),"the new file is gone");
    await pressed(again,() => existsSync(join(root,"교환 안내.md")),"the new file is back");

    // Saving takes everything that is listed, with one click.
    await until(async () => (await names()).length === 3,"three files again");
    const before = git("rev-parse","HEAD"), box = panel.locator(".git-commit textarea");
    await box.fill("배송 기간과 가격 수정");
    await button("변경 저장").click();
    await panel.getByText("변경을 이 컴퓨터에 저장했습니다.").waitFor();
    assert.equal(git("status","--porcelain"),"");
    assert.equal(git("log","-1","--format=%s"),"배송 기간과 가격 수정");
    assert.equal(await page.locator("dialog[open]").count(),0);
    await shot("saved");
    // Taking that back leaves the files changed, the text written and nothing staged.
    await button("마지막 저장 취소").click();
    await panel.getByText("저장을 취소했습니다.",{exact:false}).waitFor();
    assert.equal(git("rev-parse","HEAD"),before);
    // It says so once the commit is gone, and unstages after that.
    await until(() => git("diff","--cached","--name-only") === "","nothing is staged");
    assert.equal(await box.inputValue(),"배송 기간과 가격 수정");
    await until(async () => (await names()).length === 3,"three files once more");

    // All of Git, large, and remembered.
    await button("Git 전체 보기").click();
    await until(async () => (await panel.boundingBox()).width > 1000,"large");
    await button("Push").waitFor();
    await panel.locator(".git-graph .git-row").first().waitFor();
    assert.equal(await box.inputValue(),"배송 기간과 가격 수정");
    await shot("full");
    await page.reload();
    await button("Push").waitFor();
    await button("간단히").click();
    await button("Git 전체 보기").waitFor();
    assert.equal(await button("Push").isVisible(),false);
    await page.reload();
    await button("Git 전체 보기").waitFor();
    assert.equal(await panel.locator(".git-work").isVisible(),false);
    // The button of the area leads there as well.
    await page.getByRole("button",{name:"크게 보기"}).click();
    await button("Push").waitFor();
    await button("간단히").click();
    await until(async () => (await panel.boundingBox()).width < 1000,"small again");

    // Two versions that do not fit together.
    git("add","-A"); git("commit","-qm","가격"); git("switch","-qc","other","HEAD~1");
    put("가격표.csv","상품,가격\n컵,8000\n접시,12000\n"); git("commit","-qam","할인");
    try { git("merge","main"); } catch { /* the conflict */ }
    await panel.getByText("합치지 못한 파일 1개").waitFor();
    await shot("conflict");
    await button("Git 전체 보기에서 해결").click();
    await panel.locator(".git-bar").getByRole("button",{name:"Push",exact:true}).waitFor();

    // A narrow window shows the same.
    await panel.getByRole("button",{name:"간단히",exact:true}).click();
    git("merge","--abort"); put("가격표.csv","상품,가격\n컵,7000\n접시,12000\n");
    // Until the list knows that, a click on the file would still be about the conflict.
    await panel.getByText("합치지 못한 파일 1개").waitFor({state:"hidden"});
    await work();
    await until(async () => (await names()).join() === "가격표.csv","one file");
    await page.setViewportSize({width:390,height:760});
    await rows.filter({hasText:"가격표.csv"}).click();
    await panel.getByText("컵,7000").waitFor();
    const wide = await panel.evaluate(e => [...e.querySelectorAll("button")].filter(b => b.checkVisibility() && b.getBoundingClientRect().right > innerWidth + 1).map(b => b.textContent));
    assert.deepEqual(wide,[]);
    await shot("narrow");
    await page.setViewportSize({width:1440,height:900});

    // A submodule that a colleague has updated only waits for an update here. Saving must not put the old one back.
    const library = t.folder("library"), inLibrary = (...args) => execFileSync("git",args,{cwd:library,env,encoding:"utf8"}).trim();
    inLibrary("init","-q"); inLibrary("commit","-q","--allow-empty","-m","1");
    git("commit","-qam","가격 다시"); git("-c","protocol.file.allow=always","submodule","--quiet","add",library,"공용"); git("commit","-qm","공용");
    inLibrary("commit","-q","--allow-empty","-m","2");
    const updated = inLibrary("rev-parse","HEAD"), link = () => git("rev-parse","HEAD:공용");
    git("update-index","--cacheinfo","160000," + updated + ",공용"); git("commit","-qm","공용 업데이트");
    await work();
    await until(async () => (await names()).join() === "공용","the submodule");
    await rows.filter({hasText:"공용"}).getByText("업데이트 전").waitFor();
    await box.fill("가격 확정");
    await button("업데이트 전인 서브모듈뿐이라 저장할 변경이 없습니다.").waitFor();
    put("가격표.csv","상품,가격\n컵,6000\n접시,12000\n");
    await until(async () => (await names()).length === 2,"the submodule and a file");
    await button("변경 저장").click();
    await until(() => git("log","-1","--format=%s") === "가격 확정","saved beside the submodule");
    assert.deepEqual([link(),git("-c","core.quotePath=false","show","--format=","--name-only","HEAD")],[updated,"가격표.csv"]);
    await shot("submodule");
    put("가격표.csv","상품,가격\n컵,5000\n접시,12000\n"); git("rm","-qf","공용"); git("commit","-qm","공용 없이");

    // A folder without Git says so, and offers to begin with it.
    await server.api("projectOpen",{path:plain});
    await t.start(page,"notes");
    await until(async () => await tool.getAttribute("data-tip") === "변경: 아직 기록하지 않는 폴더입니다","the button knows that there is no Git");
    assert.equal(await tool.locator(".count").isVisible(),false);
    await page.locator(".tree").getByText("shop",{exact:true}).click();
    await until(async () => await tool.locator(".count").textContent() === "1","the number is back");
});
