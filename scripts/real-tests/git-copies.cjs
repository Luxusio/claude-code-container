// New working copies with a hook that works in another repository, and the removal of copies whose submodule has tags outside
// of every branch, in the Git and the repositories panel of the page of a built server. Local Git only.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/git-copies.cjs [picture folder]
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { chmodSync, existsSync, renameSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");
const { trialHome } = require("./trial-home.cjs");

sandbox(async t => {
    const root = t.folder("app"), lib = t.folder("lib"), tools = t.folder("tools");
    const env = {...trialHome(t.home),PATH:"/usr/bin:/bin",GIT_CONFIG_NOSYSTEM:"1"};
    const git = (cwd, ...args) => execFileSync("git",args,{cwd,env,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trimEnd();
    writeFileSync(join(t.home,".gitconfig"),"[user]\n\tname = T\n\temail = t@example.org\n[init]\n\tdefaultBranch = main\n[protocol \"file\"]\n\tallow = always\n");
    for (const folder of [lib,tools,root]) {
        git(folder,"init","-q");
        git(folder,"commit","-q","--allow-empty","-m","first");
    }
    git(tools,"branch","stable");
    /** A tag beside every branch. The folder is as before. */
    const release = (folder, name) => {
        const start = git(folder,"rev-parse","HEAD");
        git(folder,"switch","-q","--detach");
        git(folder,"commit","-q","--allow-empty","-m",name);
        git(folder,"tag",name);
        git(folder,"checkout","-q",start);
    };
    for (let i = 0; i < 8; i++) release(lib,"v" + i);
    git(lib,"switch","-q","main");
    git(root,"submodule","--quiet","add",lib,"lib");
    git(root,"commit","-qm","lib");
    const hook = join(root,".git/hooks/post-checkout");
    writeFileSync(hook,`#!/bin/sh\necho x >> ${t.home}/runs; [ $(wc -l < ${t.home}/runs) -gt 5 ] && exit 0\ncd ${tools} && git switch -q stable\n`);
    chmodSync(hook,0o755);

    const server = await t.serve(root), {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1360,height:900}});
    const page = await t.page(context,server.url), panel = page.locator('[data-panel="git"]'), sheet = page.locator(".git-sheet");
    const shot = name => process.argv[2] && page.screenshot({path:join(process.argv[2],name + ".png")});
    page.setDefaultTimeout(30000);
    await page.locator(".tree [data-key^='p:']").first().click();
    await server.allowGit();
    await t.tool(page,"git");
    await panel.getByRole("tab",{name:"브랜치"}).click();
    const copyRow = name => panel.locator(".git-refs .git-row",{hasText:"app--" + name});
    const menu = async (row, item) => {
        // The button of the row is only there below the pointer, and a notice that comes or goes above moves the rows.
        await row.click({button:"right"});
        await page.getByRole("menuitem",{name:item,exact:true}).click();
    };
    const branch = name => panel.locator(".git-refs .git-row").filter({hasText:name}).first();
    const create = async name => {
        await panel.getByRole("tab",{name:"브랜치"}).click();
        await menu(branch(name),"새 작업 사본에서 열기");
        await sheet.getByText("app--" + name).waitFor();
        await sheet.getByRole("button",{name:"만들기"}).click();
        await sheet.waitFor({state:"detached"});
        await copyRow(name).waitFor();
        return join(t.home,"app--" + name);
    };
    git(root,"branch","one");
    git(root,"branch","two");
    await branch("one").waitFor();
    const one = await create("one");
    await panel.getByText("작업 사본을 만들고 프로젝트에 연결했습니다").waitFor();
    assert.deepEqual([git(one,"branch","--show-current"),git(tools,"branch","--show-current")],["one","stable"]);
    console.log("PASS a hook that switches another repository leaves the new copy alone");

    // The hook moves the copy itself. The panel says so, although the page has words of its own for a new copy.
    writeFileSync(hook,"#!/bin/sh\ngit symbolic-ref HEAD refs/heads/moved\ngit update-ref HEAD main\n");
    await server.allowGit();
    const two = await create("two");
    await panel.getByText(/post-checkout 훅이 다른 곳으로 옮겼습니다. 지금 위치: moved/).waitFor();
    await shot("copy-moved");
    rmSync(hook);
    console.log("PASS the page says where a hook moved a new copy");

    git(one,"submodule","--quiet","update","--init");
    await menu(copyRow("one"),"제거");
    const remove = sheet.getByRole("button",{name:"제거",exact:true});
    await t.until(() => remove.isEnabled(),"nothing to confirm for an untouched submodule");
    assert.equal(await sheet.locator(".git-confirm").count(),0);
    await sheet.getByRole("button",{name:"닫기"}).click();
    release(join(one,"lib"),"mine");
    await menu(copyRow("one"),"제거");
    await sheet.getByText("함께 사라지는 태그와 커밋 1").waitFor();
    await sheet.getByText(/^lib: mine \([0-9a-f]{8}\)$/).waitFor();
    assert(await remove.isDisabled());
    await shot("copy-tags");
    await sheet.locator(".git-confirm input").check();
    await remove.click();
    await sheet.waitFor({state:"detached"});
    assert(!existsSync(one));
    console.log("PASS only a tag that nothing else holds asks before a copy is removed");

    // The same for a copy that the repositories panel made.
    const {projects:[{id:project}]} = await server.api("projectList"), {repositories:[{id:repository}]} = await server.api("repositoryList",{project});
    await server.api("repositoryFork",{project,requestId:crypto.randomUUID(),repository,branch:"three"});
    const three = (await server.api("repositoryList",{project})).folders.find(f => f.branch === "three").path;
    git(three,"submodule","--quiet","update","--init");
    release(join(three,"lib"),"mine");
    // Another repository reads the objects of the copy. Then one of its commits cannot be read. Both panels say which it is.
    const store = join(root,".git/modules/lib"), list = join(store,"objects/info/alternates");
    const modules = git(join(three,"lib"),"rev-parse","--absolute-git-dir"), tag = git(join(three,"lib"),"rev-parse","mine");
    const object = join(modules,"objects",tag.slice(0,2),tag.slice(2)), away = join(t.home,"away");
    const row = page.locator(".repos .repos-folder").filter({hasText:"three"}), dialog = page.locator("dialog[open]"), repositories = page.locator(".repos");
    const refused = async (inGit, inRepositories, name) => {
        await t.tool(page,"git");
        await panel.getByRole("tab",{name:"브랜치"}).click();
        await menu(copyRow("three"),"제거");
        await sheet.getByText(inGit).waitFor();
        await shot(name + "-git");
        await sheet.getByRole("button",{name:"닫기"}).click();
        await t.tool(page,"repositories");
        await row.getByRole("button",{name:"정리"}).click();
        for (const text of inRepositories) await repositories.getByText(text).waitFor();
        assert.equal(await repositories.getByText("서브모듈에 다른 곳에 없는 작업이").count(),0);
        await shot(name + "-repositories");
    };
    writeFileSync(list,join(modules,"objects") + "\n");
    await refused(/다른 폴더가 이 사본 안의 저장소를 사용합니다.*modules\/lib/,[/다른 폴더가 이 사본 안의 저장소를 사용합니다/,/사용하는 폴더: .*modules\/lib/],"copy-used");
    rmSync(list);
    renameSync(object,away);
    await refused(/Git이 읽지 못하는 저장소가 안에 있어.*: lib/,[/무엇이 사라지는지 알 수 없어 정리하지 않습니다/,/읽지 못하는 저장소: lib/],"copy-unreadable");
    renameSync(away,object);
    console.log("PASS both panels tell a folder that needs the copy from a place that Git cannot read");
    await t.tool(page,"repositories");
    await row.getByRole("button",{name:"정리"}).click();
    await dialog.getByText(/다른 곳에 없는 다음 커밋도 함께 지워지고.*: lib: mine \([0-9a-f]{8}\)/).waitFor();
    await shot("repositories-tags");
    await dialog.locator(".ui-button:is(.main,.danger)").click();
    await page.locator(".repos").getByText(/작업 사본을 정리했습니다/).waitFor();
    assert(!existsSync(three) && existsSync(two));
    console.log("PASS the repositories panel names the tag too");
    await context.close();
    await server.end("SIGTERM");
});
