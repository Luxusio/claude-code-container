/** What the user does with the mouse in the Git panel: one click for what needs no question, dragging, double clicks, undo.
 *  Real page, real Git in a temporary home. Optional: folder for pictures. */
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");
const { trialHome } = require("./trial-home.cjs");

const pictures = process.argv[2];
sandbox(async t => {
    const seconds = 15000;
    writeFileSync(join(t.home,".gitconfig"),"[user]\n\tname = 김 개발\n\temail = dev@example.org\n[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n");
    const env = {...process.env,...trialHome(t.home),GIT_CONFIG_NOSYSTEM:"1"};
    const gitIn = cwd => (...args) => execFileSync("git",args,{cwd,env,encoding:"utf8"}).trim();
    const root = t.folder("app"), git = gitIn(root), file = name => join(root,name), /** Git takes a file away for a moment while it writes it anew. */
        read = name => { try { return readFileSync(file(name),"utf8"); } catch (error) { if (error.code !== "ENOENT") throw error; return undefined; } };
    const put = (name,text) => { mkdirSync(join(file(name),".."),{recursive:true}); writeFileSync(file(name),text); };
    const save = (name,text,message) => { put(name,text); git("add","-A"); git("commit","-qm",message); };
    git("init","-q");
    save("a.txt","1\n","첫 커밋");
    git("switch","-qc","feature/login");
    save("login.txt","1\n","로그인 추가");
    git("switch","-q","main");
    save("b.txt","1\n","목록 추가");
    const bare = t.folder("remote"), remote = gitIn(bare);
    remote("init","-q","--bare");
    git("remote","add","origin",bare);
    git("push","-q","-u","origin","main");
    git("push","-q","origin","feature/login:only-there");
    // No session works in this folder, so nobody has to be told about a switch.
    const server = await t.serve(root), {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1440,height:900}}), page = await t.page(context,server.url);
    page.setDefaultTimeout(seconds);
    const panel = page.locator('[data-panel="git"]');
    await t.start(page,"app");
    const sheet = page.locator("dialog[open]"), button = name => panel.locator(".git-bar").getByRole("button",{name,exact:true});
    const shot = name => pictures ? page.screenshot({path:join(pictures,name + ".png")}) : undefined;
    const until = (work,what) => t.until(work,what,seconds);
    const branch = () => git("branch","--show-current");
    await page.locator('[data-tool="git"]').click();
    await page.getByRole("button",{name:"크게 보기"}).click();
    await until(async () => (await panel.boundingBox()).width > 1000,"the panel is large");
    const label = name => panel.locator(".git-graph .ref",{hasText:name}).first(), line = name => panel.locator(".git-refs .git-row",{hasText:name}).first();
    const agree = async name => { await sheet.getByRole("button",{name,exact:true}).click(); await sheet.waitFor({state:"detached"}); };
    await label("main").waitFor();
    assert.equal(await label("main").locator(".glyph").count(),3,"one label for the branch here and on the remote: mark, computer, cloud");

    // The shell of this test is a session that uses the folder. The user is told before its files change.
    await label("feature/login").dblclick();
    await sheet.getByText("세션이 보는 파일도 함께 바뀝니다",{exact:false}).waitFor();
    assert.equal(branch(),"main");
    await agree("전환");
    assert.equal(branch(),"feature/login");
    await until(async () => await label("feature/login").evaluate(e => e.classList.contains("now")),"the label shows the branch");
    await button("되돌리기").click();
    await agree("되돌리기");
    assert.equal(branch(),"main");

    // A commit of what the user sees needs no question, also not from the keyboard.
    put("a.txt","2\n");
    // The commit that was clicked is open. The line of the changes leads back to them.
    await panel.locator(".git-graph .git-row.changes").click();
    await panel.locator(".git-work .git-row",{hasText:"a.txt"}).hover();
    await panel.locator(".git-work .git-row",{hasText:"a.txt"}).getByRole("button",{name:"스테이징"}).click();
    await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor();
    const message = panel.locator(".git-commit textarea"), before = git("rev-parse","HEAD");
    await message.fill("바로 커밋");
    await message.press("ControlOrMeta+Enter");
    await until(() => git("log","-1","--format=%s") === "바로 커밋","committed at once");
    assert.equal(await sheet.count(),0);
    await until(async () => await message.inputValue() === "","the box is empty");
    // And back again, with the message.
    await until(async () => await button("되돌리기").getAttribute("aria-disabled") !== "true","can be undone");
    await button("되돌리기").click();
    await until(() => git("rev-parse","HEAD") === before,"taken back");
    await until(async () => await message.inputValue() === "바로 커밋","the message is back");
    assert.deepEqual([git("diff","--cached","--name-only"),read("a.txt")],["a.txt","2\n"]);
    // Somebody stages more in the moment of the click: nothing is committed without a question.
    put("secret.txt","x\n");
    await page.route("**/api",async route => {
        if (route.request().postDataJSON()?.request?.kind === "commit" && route.request().postDataJSON().action === "gitPreview") git("add","secret.txt");
        await route.fallback();
    });
    await until(async () => {
        await panel.getByRole("button",{name:"파일 1개 커밋",exact:true}).click();
        // While the last change is still being finished the page refuses the next one, and says so.
        const [opened,busy] = [sheet.first(),page.getByText("다른 변경을 처리하는 중입니다",{exact:false}).first()];
        await opened.or(busy).filter({visible:true}).first().waitFor();
        return await opened.isVisible();
    },"the question");
    await sheet.getByText("새로 포함됨",{exact:false}).waitFor();
    assert.equal(git("rev-parse","HEAD"),before);
    await page.unroute("**/api");
    await sheet.getByRole("button",{name:"닫기"}).click();
    git("rm","-q","--cached","secret.txt");
    // A hook runs on this computer. The user hears of it once.
    const hook = join(root,".git/hooks/pre-commit");
    mkdirSync(join(hook,".."),{recursive:true});
    writeFileSync(hook,"#!/bin/sh\nexit 0\n");
    chmodSync(hook,0o755);
    /** Reads what this repository wants to start, and allows it. */
    const allow = async text => {
        await panel.locator(".git-op",{hasText:"확인 필요"}).getByRole("button",{name:"내용 보기…"}).click();
        const dialog = page.getByRole("dialog",{name:"이 컴퓨터에서 허용할 내용"});
        await dialog.getByText(text,{exact:false}).waitFor();
        await dialog.getByRole("button",{name:"허용",exact:true}).click();
        await panel.locator(".git-op",{hasText:"확인 필요"}).waitFor({state:"hidden"});
    };
    await allow("훅 pre-commit:");
    await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor();
    await panel.getByRole("button",{name:"파일 1개 커밋",exact:true}).click();
    await until(() => git("log","-1","--format=%s") === "바로 커밋","committed with the hook");
    // The panel empties the message once it has the answer, and would take the next one with it.
    await until(async () => await message.inputValue() === "","the panel knows of the commit with the hook");
    put("a.txt","3\n");
    git("add","a.txt");
    await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor();
    await message.fill("훅이 있는 두 번째");
    // The message is gone a moment before the button can be pressed again.
    await panel.locator(".git-commit-run .ui-button.main:not([aria-busy])").waitFor();
    await panel.getByRole("button",{name:"파일 1개 커밋",exact:true}).click();
    await until(() => git("log","-1","--format=%s") === "훅이 있는 두 번째","committed again without a question");
    assert.equal(await sheet.count(),0);
    await until(async () => await message.inputValue() === "","the panel knows of the commit");
    await panel.locator(".git-group",{hasText:"스테이징됨 0"}).or(panel.locator(".git-work",{hasText:"변경 없음"})).first().waitFor();
    // Somebody writes another program into the same hook. That one was never agreed to.
    writeFileSync(hook,"#!/bin/sh\ntouch ran-unasked\n");
    put("a.txt","4\n");
    git("add","a.txt");
    await panel.locator(".git-op",{hasText:"확인 필요"}).waitFor();
    await shot("hook");
    assert.equal(existsSync(file("ran-unasked")),false);
    // The content that was allowed before needs no new answer.
    writeFileSync(hook,"#!/bin/sh\nexit 0\n");
    await panel.locator(".git-op",{hasText:"확인 필요"}).waitFor({state:"hidden"});
    git("reset","-q");
    git("checkout","-q","a.txt");
    await shot("wide");

    // Push to the branch that is followed, at once. One that the remote has rewritten is asked about.
    await until(async () => await panel.locator(".git-bar").getByText("↑2 ↓0").count() === 1,"two commits ahead");
    await button("Push").click();
    // The first time the user reads where it goes. From then on this address needs no question.
    await sheet.getByText(bare,{exact:false}).first().waitFor();
    await agree("Push");
    assert.equal(remote("rev-parse","main"),git("rev-parse","HEAD"));
    git("commit","-q","--allow-empty","-m","바로 보낼 커밋");
    await until(async () => await panel.locator(".git-bar").getByText("↑1 ↓0").count() === 1,"one commit ahead");
    await button("Push").click();
    await until(() => remote("rev-parse","main") === git("rev-parse","HEAD"),"pushed");
    await panel.getByText("커밋 1개를 origin/main에 보냈습니다.").waitFor();
    assert.equal(await sheet.count(),0);

    // Everything aside and back.
    put("b.txt","바꿈\n");
    await until(async () => await button("Stash").getAttribute("aria-disabled") !== "true","something to put aside");
    await button("Stash").click();
    await until(() => read("b.txt") === "1\n" && !existsSync(file("secret.txt")),"put aside");
    const kept = panel.locator(".git-graph .git-row.kept");
    await kept.waitFor();
    await until(async () => await button("Pop").getAttribute("aria-disabled") !== "true","the stash is known");
    await button("Pop").click();
    await until(() => read("b.txt") === "바꿈\n" && existsSync(file("secret.txt")) && !git("for-each-ref","refs/stash"),"taken back");
    await kept.waitFor({state:"detached"});
    git("checkout","-q","b.txt");

    // One branch dropped on another. What the drop can do is named, nothing happens by itself.
    await until(async () => await panel.locator(".git-work .git-row",{hasText:"b.txt"}).count() === 0,"b.txt is as before");
    const menu = page.getByRole("menuitem");
    await label("feature/login").dragTo(label("main"));
    await menu.filter({hasText:"main에 병합"}).waitFor();
    await shot("drop");
    assert.equal(git("log","-1","--format=%s"),"바로 보낼 커밋");
    await menu.filter({hasText:"main에 병합"}).click();
    await sheet.getByText("예상되는 충돌이 없습니다.").waitFor();
    await sheet.getByRole("button",{name:"닫기"}).click();
    await line("main").dragTo(line("feature/login"));
    assert.deepEqual(await menu.allTextContents(),["feature/login(으)로 전환한 뒤 main 병합","main을(를) feature/login 위로 rebase"]);
    await menu.first().click();
    // The question about the merge follows on the switch.
    await sheet.getByRole("button",{name:"전환",exact:true}).click();
    await sheet.getByRole("heading",{name:"병합: main"}).waitFor();
    await agree("병합");
    assert.deepEqual([branch(),git("rev-list","--count","--merges","HEAD"),read("a.txt")],["feature/login","1","3\n"]);

    // One commit of another branch, and its opposite.
    git("switch","-qc","other","main");
    save("only.txt","1\n","한 가지만");
    const only = git("rev-parse","HEAD");
    git("switch","-q","feature/login");
    const row = panel.locator(".git-graph .git-row",{hasText:"한 가지만"});
    await until(async () => await label("feature/login").evaluate(e => e.classList.contains("now")).catch(() => false),"back on the branch");
    await row.click({button:"right"});
    await menu.filter({hasText:"cherry-pick"}).click();
    await agree("가져오기");
    assert.deepEqual([git("log","-1","--format=%s"),git("rev-parse","HEAD") === only],["한 가지만",false]);
    await until(async () => await row.count() === 2,"both are in the graph");
    await panel.locator(".git-graph .git-row",{has:page.locator(".ref.now")}).click({button:"right"});
    await menu.filter({hasText:"revert"}).click();
    await agree("되돌리기");
    assert.equal(existsSync(file("only.txt")),false);

    // A branch that is only on the remote.
    await panel.locator(".git-refs .git-group",{hasText:"원격 브랜치"}).click();
    await line("origin/only-there").hover();
    await line("origin/only-there").getByRole("button",{name:"전환"}).click();
    await agree("만들기");
    assert.deepEqual([branch(),git("rev-parse","--abbrev-ref","@{u}")],["only-there","origin/only-there"]);

    // The session comes back with one click, and the arrangement is the one from before.
    await page.getByRole("button",{name:"원래 크기로"}).click();
    await until(async () => (await panel.boundingBox()).width < 700,"the panel is beside the session again");
    assert(await page.locator('[data-panel="session"]').isVisible());
    await panel.getByRole("tab",{name:"브랜치"}).click();
    // Beside the session the first click leads to the history, so the second one must not land there.
    await line("main").dblclick();
    await sheet.getByRole("heading",{name:"브랜치 전환: main"}).waitFor();
    assert.equal(await panel.getByRole("tab",{name:"브랜치"}).getAttribute("aria-selected"),"true");
    await agree("전환");
    assert.equal(branch(),"main");
    await line("feature/login").click();
    await panel.locator(".git-graph .git-row[aria-selected=true]",{hasText:"Revert"}).waitFor();
    await shot("narrow");
    console.log("ok");
});
