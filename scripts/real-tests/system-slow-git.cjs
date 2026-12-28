// A commit after which Git answers too slowly, in the real page of a built server. Takes about a minute. Local Git only.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/system-slow-git.cjs
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");
const { trialHome } = require("./trial-home.cjs");

const shots = process.env.CCC_WEB_TEST_ARTIFACTS;

void sandbox(async t => {
    const root = t.folder("app"), real = "/usr/bin/git", ran = join(t.home,"ran"), once = join(t.home,"once");
    const env = {...trialHome(t.home),PATH:"/usr/bin:/bin",GIT_CONFIG_NOSYSTEM:"1"};
    const git = (...args) => execFileSync(real,args,{cwd:root,env,encoding:"utf8"}).trim();
    const edit = text => {
        writeFileSync(join(root,"a"),text);
        git("add","a");
    };
    writeFileSync(join(t.home,".gitconfig"),"[user]\n\tname = Test\n\temail = test@example.org\n[init]\n\tdefaultBranch = main\n");
    git("init","-q");
    edit("1\n");
    git("commit","-qm","one");

    // Only the first question for the positions of HEAD after a commit is slow, longer than the limit of 20 seconds.
    const program = join(t.home,"bin/git");
    writeFileSync(program,`#!/bin/sh
case " $* " in
    *" commit --file=- "*) ${real} "$@"; code=$?; mkdir ${ran}; exit $code;;
    *" log "*" -g "*) if [ -d ${ran} ] && mkdir ${once} 2>/dev/null; then sleep 25; fi;;
esac
exec ${real} "$@"
`);
    chmodSync(program,0o755);
    const again = () => { for (const folder of [ran,once]) rmSync(folder,{recursive:true,force:true}); };

    const server = await t.serve(root), project = (await server.api("projectList")).projects[0].id;
    edit("2\n");
    const request = {kind:"commit",message:"two"}, requestId = randomUUID();
    const {ids:seen} = await server.api("gitPreview",{project,request});
    const run = () => server.api("gitRun",{project,request,requestId,seen});
    await assert.rejects(run(),{code:"unconfirmed"});
    assert.equal(existsSync(once),true);
    assert.equal(git("log","-1","--format=%s"),"two");
    const record = () => JSON.parse(readFileSync(join(t.home,".ccc/server/operations/records.json"),"utf8")).content.find(r => r.id === requestId);
    assert.equal(record().state,"started");
    assert.equal((await run()).head,git("rev-parse","HEAD"));
    assert.equal(record().state,"done");
    assert.equal(git("rev-list","--count","HEAD"),"2");
    console.log("PASS the same request finds the commit that was made");

    const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1360,height:860}});
    const page = await t.page(context,server.url);
    page.setDefaultTimeout(90000);
    await t.start(page,"app");
    again();
    edit("3\n");
    await page.locator('[data-tool="git"]').click();
    const panel = page.locator('[data-panel="git"]'), sheet = page.locator(".git-sheet");
    await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor();
    await panel.locator(".git-commit textarea").fill("three");
    await panel.getByRole("button",{name:/커밋…$/,exact:true}).click();
    await sheet.getByText("커밋할 파일 1").waitFor();
    await sheet.getByRole("button",{name:"커밋",exact:true}).click();
    await panel.getByText(/커밋된 것을 확인했습니다: [0-9a-f]{8}/).waitFor();
    if (shots) await page.screenshot({path:join(shots,"slow-commit.png")});
    assert.equal(existsSync(once),true);
    assert.equal(git("log","--format=%s"),"three\ntwo\none");
    console.log("PASS the page says that the commit was made");
});
