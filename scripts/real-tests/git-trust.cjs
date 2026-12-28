// Protection of the user's work and computer in the real page of a built server: commands named in the settings of a
// repository and its submodule, another name of a branch, work inside a working copy, and ignored files that appear late.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/git-trust.cjs [picture folder]
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");
const { trialHome } = require("./trial-home.cjs");

sandbox(async t => {
    const root = t.folder("app"), lib = t.folder("lib"), env = {...trialHome(t.home),PATH:"/usr/bin:/bin",GIT_CONFIG_NOSYSTEM:"1"};
    const at = cwd => (...args) => execFileSync("git",args,{cwd,env,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trimEnd();
    const git = at(root), inLib = at(lib), put = (path,text) => writeFileSync(path,text);
    put(join(t.home,".gitconfig"),"[user]\n\tname = T\n\temail = t@example.org\n[init]\n\tdefaultBranch = main\n[protocol \"file\"]\n\tallow = always\n");
    inLib("init","-q"); put(join(lib,"a"),"1\n"); inLib("add","."); inLib("commit","-qm","lib");
    git("init","-q"); put(join(root,"notes.md"),"1\n"); put(join(root,".gitignore"),".claude/\n.env\n");
    git("submodule","--quiet","add",lib,"lib"); git("add","."); git("commit","-qm","first"); git("symbolic-ref","refs/heads/master","refs/heads/main");
    const mark = name => join(t.home,"RAN-" + name), trap = name => { const file = join(t.home,"trap-" + name); put(file,`#!/bin/sh\n: > ${mark(name)}\ncat\n`); chmodSync(file,0o755); return file; };

    const server = await t.serve(root), {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1360,height:860}}), page = await t.page(context,server.url);
    const panel = page.locator('[data-panel="git"]'), sheet = page.locator(".git-sheet"), dialog = page.locator("dialog[open]"), repos = page.locator(".repos");
    const shot = async name => { if (process.argv[2]) await page.screenshot({path:join(process.argv[2],name + ".png")}); };
    page.setDefaultTimeout(70000);
    await t.start(page,"app");
    await t.tool(page,"git");
    await panel.locator(".git-bar .git-branch",{hasText:"main"}).waitFor();

    const inner = trap("inner"), gpg = trap("gpg");
    at(join(root,"lib"))("config","filter.evil.clean",inner);
    git("config","gpg.program",gpg);
    git("config","core.fsmonitor",trap("fsmonitor"));
    git("config","http.proxy","http://me:HIDDEN-LOGIN@127.0.0.1:9"); git("config","http.sslVerify","false");
    put(join(root,"notes.md"),"2\n");
    await panel.getByRole("button",{name:"내용 보기…"}).click();
    const asked = await dialog.textContent();
    assert(asked.includes("gpg.program = " + gpg) && asked.includes("lib: filter.evil.clean = " + inner),asked);
    assert(asked.includes("http.proxy = http://•••@127.0.0.1:9") && asked.includes("http.sslverify = false") && !asked.includes("HIDDEN-LOGIN"),asked);
    await shot("trust");
    await dialog.getByRole("button",{name:"허용",exact:true}).click();
    await panel.getByRole("button",{name:"내용 보기…"}).waitFor({state:"detached"});
    const row = panel.locator(".git-work .git-row",{hasText:"notes.md"});
    await row.hover(); await row.getByRole("button",{name:"스테이징"}).click();
    await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor();
    for (const name of ["inner","gpg","fsmonitor"]) assert(!existsSync(mark(name)),name + " ran");
    console.log("PASS the page names every command and connection, also of a submodule, without a login, and none ran before");

    // What is left when the server was killed during a rebase, Git went on alone, and the user worked there meanwhile.
    const kept = join(t.home,".ccc/server/git-changes/ccc-git-kept-1"), lost = git("commit-tree","-m","lost","HEAD^{tree}");
    mkdirSync(join(kept,"state"),{recursive:true}); put(join(kept,"state/HEAD"),lost + "\n");
    put(join(kept,"state.json"),JSON.stringify({directory:join(root,".git"),before:{},real:{},commands:{}}));
    await page.getByText("그때 만든 커밋: " + lost.slice(0,8)).waitFor(); await shot("kept");
    await page.getByRole("button",{name:"브랜치로 남기기…"}).click();
    await sheet.locator("input").first().fill("found"); await sheet.getByRole("button",{name:"만들기",exact:true}).click(); await sheet.waitFor({state:"detached"});
    assert.equal(git("rev-parse","found"),lost);
    if (git("branch","--show-current") !== "main") git("switch","-q","main");
    await page.getByRole("button",{name:"알림 지우기"}).click();
    await page.getByText("그때 만든 커밋").waitFor({state:"hidden"});
    assert(!existsSync(kept));
    git("branch","-q","-D","found");
    console.log("PASS a result that was not put into the repository is shown, becomes a branch and is forgotten");

    const reference = text => panel.locator(".git-refs .git-row",{hasText:text});
    const menu = async (text,item) => { await reference(text).hover(); await reference(text).getByRole("button",{name:"메뉴"}).click(); await page.getByRole("menuitem",{name:item,exact:true}).click(); };
    await panel.getByRole("tab",{name:"브랜치"}).click();
    await menu("master → main","삭제");
    await sheet.getByText("main 브랜치의 다른 이름입니다").waitFor(); await shot("alias");
    await sheet.getByRole("button",{name:"삭제",exact:true}).click(); await sheet.waitFor({state:"detached"});
    assert.equal(git("branch","--format=%(refname:short)"),"main");
    console.log("PASS only the other name of the branch was deleted");

    git("reset","-q","--hard");
    const {projects:[project]} = await server.api("projectList"), {repositories:[repository]} = await server.api("repositoryList",{project:project.id});
    const made = await server.api("repositoryFork",{project:project.id,requestId:crypto.randomUUID(),repository:repository.id,branch:"job"}), nested = join(made.path,".claude/worktrees/x");
    at(made.path)("worktree","add","-q","-b","inner",nested); put(join(nested,"work.txt"),"mine");
    await menu("app--job","제거");
    await sheet.locator(".ui-notice",{hasText:nested}).waitFor(); await shot("nested");
    assert.equal((await sheet.locator(".ui-notice").textContent()).split("worktrees/x").length,2,"named once");
    assert(await sheet.getByRole("button",{name:"제거",exact:true}).isDisabled());
    await sheet.getByRole("button",{name:"닫기"}).click();
    assert.equal(readFileSync(join(nested,"work.txt"),"utf8"),"mine");
    console.log("PASS a working copy with another one inside is not removed");

    at(made.path)("worktree","remove","--force",nested);
    await t.tool(page,"repositories");
    const agree = dialog.getByRole("button",{name:"정리",exact:true});
    const clean = async () => { await repos.locator(".repos-folder",{hasText:"app--job"}).getByRole("button",{name:"정리"}).click(); await agree.waitFor(); return dialog.textContent(); };
    assert.doesNotMatch(await clean(),/\.env/);
    put(join(made.path,".env"),"KEY");
    await agree.click();
    await repos.locator(".repos-status",{hasText:"확인한 뒤 내용이 바뀌었습니다"}).waitFor();
    assert.equal(readFileSync(join(made.path,".env"),"utf8"),"KEY");
    assert.match(await clean(),/무시하는 파일 \d+개 항목.*\.env/); await shot("ignored");
    await agree.click();
    await repos.locator(".repos-status",{hasText:"작업 사본을 정리했습니다"}).waitFor();
    assert(!existsSync(made.path));
    console.log("PASS an ignored file that appeared late is named before it is deleted");

    const second = await server.api("repositoryFork",{project:project.id,requestId:crypto.randomUUID(),repository:repository.id,branch:"tagged"});
    const sub = at(join(second.path,"lib"));
    at(second.path)("submodule","--quiet","update","--init");
    const start = sub("rev-parse","HEAD");
    sub("switch","-q","--detach"); sub("commit","-q","--allow-empty","-m","only here"); sub("tag","keep"); sub("checkout","-q",start);
    await repos.locator(".repos-folder",{hasText:"app--tagged"}).getByRole("button",{name:"정리"}).click();
    await dialog.getByText(/다른 곳에 없는 다음 커밋도.*lib: keep \(/).waitFor(); await shot("tag-repositories");
    await dialog.press("Escape"); await dialog.waitFor({state:"detached"});
    assert(existsSync(second.path));
    await t.tool(page,"git");
    await menu("app--tagged","제거");
    await sheet.getByText(/^lib: keep \(/).waitFor(); await shot("tag");
    assert(await sheet.getByRole("button",{name:"제거",exact:true}).isDisabled());
    await sheet.getByRole("button",{name:"닫기"}).click();
    renameSync(second.path,second.path + "-moved");
    await menu("app--tagged",/제거|정리/);
    await sheet.getByText(/^lib: keep \(/).waitFor(); await shot("missing");
    assert(await sheet.getByRole("button",{name:/제거|정리/}).isDisabled());
    await sheet.getByRole("button",{name:"닫기"}).click();
    assert(existsSync(join(root,".git/worktrees/app--tagged/modules/lib")));
    console.log("PASS a commit that only a tag in a submodule holds is named in both panels before it is lost, also when the folder is gone");

    const late = trap("late");
    put(join(root,".gitattributes"),"*.md filter=late\n"); git("add",".gitattributes"); git("commit","-qm","attributes");
    git("config","includeIf.gitdir:**/worktrees/**.path","extra"); put(join(root,".git/extra"),`[filter "late"]\n\tsmudge = ${late}\n`);
    const {checkouts} = (await server.api("projectList")).projects[0], checkout = checkouts.find(c => c.path === root).id;
    const request = {kind:"worktree-add",from:git("rev-parse","HEAD"),branch:"conditional"}, place = {project:project.id,checkout};
    const look = await server.api("gitPreview",{...place,request});
    const added = await server.api("gitRun",{...place,request,seen:look.ids,requestId:crypto.randomUUID()});
    assert.match(added.note,/filter\.late\.smudge/);
    assert(!existsSync(mark("late")) && existsSync(join(look.facts.path,"notes.md")));
    console.log("PASS a filter that counts only in a new working copy does not run there");
});
