// Removals of working copies: against a session that starts at the same time, and one that breaks off half way.
// Real server, Git, shells and Chromium from a built checkout, in a temporary HOME.
//   PW=<playwright-core> BIN=<chromium> [SHOT=<folder for pictures>] node scripts/real-tests/repository-removal.mjs
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const {sandbox} = createRequire(import.meta.url)("./web-support.cjs");
await sandbox(async t => {
    const {home,delay} = t, work = t.folder("work"), client = randomUUID();
    const git = (...args) => execFileSync("git",args,{cwd:work,env:{HOME:home,PATH:"/usr/bin:/bin",GIT_CONFIG_NOSYSTEM:"1"},encoding:"utf8"}).trim();
    writeFileSync(join(home,".gitconfig"),"[user]\n name = T\n email = t@example.invalid\n[init]\n defaultBranch = main\n");
    git("init","-q");
    writeFileSync(join(work,"a.txt"),"one\n");
    writeFileSync(join(work,".gitignore"),"cache/\n");
    git("add",".");
    git("commit","-qm","first");
    const {api,url} = await t.serve(work);
    const [{id:project,checkouts:[{id:main}]}] = (await api("projectList")).projects;
    const {repositories:[{id:repository}]} = await api("repositoryList",{project});
    const fork = async branch => {
        const {checkout} = await api("repositoryFork",{project,requestId:randomUUID(),repository,branch});
        return (await api("repositoryList",{project})).folders.find(f => f.checkout === checkout);
    };
    const removals = {
        async clean({copy}) {
            const {head,contents} = await api("repositoryInspect",{project,copy});
            return () => api("repositoryClean",{project,copy,requestId:randomUUID(),head,contents});
        },
        async git({path}) {
            const {worktrees} = await api("gitReferences",{project,checkout:main});
            const request = {kind:"worktree-remove",worktree:worktrees.find(w => w.path === path).id};
            const {ids} = await api("gitPreview",{project,checkout:main,request});
            return () => api("gitRun",{project,checkout:main,request,seen:ids,requestId:randomUUID()});
        },
    };
    const seen = {};
    for (const [name,prepare] of Object.entries(removals)) for (let wait = 0; wait <= 1200; wait += 100) {
        const folder = await fork(name + wait), remove = await prepare(folder);
        const removal = remove().then(() => "removed",error => error.code);
        await delay(wait);
        const request = {project,checkout:folder.checkout,environment:"local",runtime:"shell",client,cols:80,rows:24,requestId:randomUUID()};
        const session = await api("sessionStart",request).catch(error => error.code), removed = await removal;
        const started = typeof session === "object", outcome = `${name}: ${removed}, session ${started ? "runs" : session}`;
        assert.equal(started,removed !== "removed",outcome + " after " + wait + " ms");
        assert.equal(existsSync(folder.path),started,outcome + " after " + wait + " ms");
        (seen[outcome] ??= []).push(wait);
        if (started) await api("sessionStop",{project,id:session.id,client});
    }
    for (const [outcome,waits] of Object.entries(seen)) console.log("ok  " + outcome + " (" + waits.join(", ") + " ms)");

    // Git deletes its links and then fails at a read-only folder. The panel says what is left to do, and the next try finishes it.
    const half = await fork("half"), cache = join(half.path,"cache");
    mkdirSync(cache);
    writeFileSync(join(cache,"x"),"x");
    chmodSync(cache,0o500);
    const {browser} = await t.browser(), page = await t.page(await browser.newContext({viewport:{width:1360,height:1000}}),url);
    page.setDefaultTimeout(30000);
    await page.locator(`.tree [data-key="p:${project}"]`).click();
    await page.locator('[data-tool="repositories"]').click();
    const panel = page.locator(".repos"), clean = panel.locator(".repos-folder").filter({hasText:"work--half"}).getByRole("button",{name:"정리"});
    const agree = () => page.locator("dialog[open] button.danger").click();
    await clean.click();
    await agree();
    await panel.getByText(/Permission denied/).waitFor();
    chmodSync(cache,0o700);
    await clean.click();
    await panel.getByText(/일부 파일만 남았습니다.*직접 지운 뒤 다시 정리하세요/).waitFor();
    if (process.env.SHOT) await page.screenshot({path:join(process.env.SHOT,"half-removed.png")});
    rmSync(half.path,{recursive:true});
    await clean.click();
    await agree();
    await panel.getByText(/작업 사본을 정리했습니다/).waitFor();
    assert.equal(git("branch","--list","half"),"");
    assert.doesNotMatch(git("worktree","list"),/work--half/);
    console.log("ok  the panel finishes a removal that broke off");
});
if (!process.exitCode) console.log("PASS repository-removal");
