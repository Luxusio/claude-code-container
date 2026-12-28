// Removals of working copies: against a session that starts at the same time or works in a subfolder, one that breaks off
// half way in either panel, and one that goes on after the server was killed.
// Real server, Git, shells and Chromium from a built checkout, in a temporary HOME.
//   PW=<playwright-core> BIN=<chromium> [SHOT=<folder for pictures>] node scripts/real-tests/repository-removal.mjs
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { trialHome } from "./trial-home.cjs";

const {sandbox} = createRequire(import.meta.url)("./web-support.cjs");
await sandbox(async t => {
    const {home,delay} = t, work = t.folder("work"), client = randomUUID();
    const git = (...args) => execFileSync("git",args,{cwd:work,env:{...trialHome(home),PATH:"/usr/bin:/bin",GIT_CONFIG_NOSYSTEM:"1"},encoding:"utf8"}).trim();
    writeFileSync(join(home,".gitconfig"),"[user]\n name = T\n email = t@example.invalid\n[init]\n defaultBranch = main\n");
    git("init","-q");
    writeFileSync(join(work,"a.txt"),"one\n");
    writeFileSync(join(work,".gitignore"),"cache/\n");
    git("add",".");
    git("commit","-qm","first");
    const first = await t.serve(work), {api,url} = first;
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
            const request = {kind:"worktree-remove",worktree:worktrees.find(w => w.path === path).id,ignored:true};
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

    // A worktree inside the main folder that is not connected. The session names the main folder and a folder in it.
    const folder = ".claude/worktrees/x", inner = join(work,folder), place = {project,checkout:main,environment:"local",runtime:"shell",client,cols:80,rows:24};
    git("worktree","add","-q","-b","x",inner);
    const session = await api("sessionStart",{...place,folder,requestId:randomUUID()});
    await assert.rejects(async () => (await removals.git({path:inner}))(),{code:"sessions"});
    assert.ok(existsSync(join(inner,"a.txt")));
    await api("sessionStop",{project,id:session.id,client});
    await (await removals.git({path:inner}))();
    assert.ok(!existsSync(inner));
    console.log("ok  the Git panel keeps a worktree while a session of the main folder works in it");

    // Git deletes its links and then fails at a read-only folder. The panel says what is left to do, and the next try finishes it.
    const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1360,height:1000}});
    const page = await t.page(context,url);
    page.setDefaultTimeout(60000);
    const panel = page.locator(".repos"), agree = () => page.locator("dialog[open] button.danger").click();
    const cleanOf = name => panel.locator(".repos-folder").filter({hasText:"work--" + name}).getByRole("button",{name:"정리"});
    const begins = {
        async repositories(name) {
            await page.locator(`.tree [data-key="p:${project}"]`).click();
            await t.tool(page,"repositories");
            await cleanOf(name).click();
            await agree();
            await panel.getByText(/Permission denied/).waitFor();
        },
        async git(name) {
            await page.locator(`.tree [data-key="p:${project}"]`).click();
            await t.tool(page,"git");
            await page.getByRole("tab",{name:"브랜치"}).click();
            const row = page.locator(".git-refs .git-row",{hasText:"work--" + name}), sheet = page.locator(".git-sheet");
            await row.hover();
            await row.getByRole("button",{name:"메뉴"}).click();
            await page.getByRole("menuitem",{name:"제거"}).click();
            await sheet.locator("input[type=checkbox]").check();
            await sheet.getByRole("button",{name:"제거",exact:true}).click();
            await sheet.getByText(/Permission denied/).waitFor();
            await sheet.getByRole("button",{name:"닫기"}).click();
            await t.tool(page,"repositories");
        },
    };
    // `holder`: another branch that has the commit of the copy when the removal begins, and is gone when it is finished.
    const breaks = Object.entries(begins).flatMap(([name,begin]) => [{name,begin,holder:false},{name,begin,holder:true}]);
    for (const {name,begin,holder} of breaks) {
        const branch = "half-" + name + (holder ? "-lost" : ""), half = await fork(branch), cache = join(half.path,"cache");
        const clean = panel.locator(".repos-folder").filter({has:page.getByText(half.path,{exact:true})}).getByRole("button",{name:"정리"});
        if (holder) {
            execFileSync("git",["-C",half.path,"commit","-q","--allow-empty","-m","own work"],{env:{...trialHome(home),PATH:"/usr/bin:/bin"}});
            git("branch","other",branch);
        }
        mkdirSync(cache);
        writeFileSync(join(cache,"x"),"x");
        chmodSync(cache,0o500);
        await begin(branch);
        chmodSync(cache,0o700);
        await clean.click();
        await panel.getByText(/일부 파일만 남았습니다.*직접 지운 뒤 다시 정리하세요/).waitFor();
        if (process.env.SHOT) await page.screenshot({path:join(process.env.SHOT,`${branch}.png`)});
        rmSync(half.path,{recursive:true});
        if (holder) git("branch","-D","other");
        await clean.click();
        const told = holder ? branch + " 브랜치는 남습니다." : branch + " 로컬 브랜치도 지웁니다.";
        await page.locator("dialog[open]").getByText(told).waitFor();
        if (process.env.SHOT) await page.screenshot({path:join(process.env.SHOT,`${branch}-dialog.png`)});
        await agree();
        await panel.getByText("작업 사본을 정리했습니다. " + branch + (holder ? " 브랜치는 남겼습니다." : " 로컬 브랜치도 지웠습니다.")).waitFor();
        await clean.waitFor({state:"detached"});
        assert.equal(git("branch","--list","--format=%(refname:short)",branch),holder ? branch : "");
        assert.ok(!git("worktree","list").includes("work--" + branch));
        const kept = holder ? ", and keeps the only branch with its commit" : "";
        console.log("ok  the repositories panel finishes a removal that broke off in the panel: " + name + kept);
    }

    // Nothing that is damaged outside keeps a copy in the list. Taking it off deletes nothing.
    {
        const damaged = await fork("damaged"), head = join(work,".git/HEAD");
        const row = panel.locator(".repos-folder").filter({has:page.getByText(damaged.path,{exact:true})});
        const press = name => page.locator("dialog[open]").getByRole("button",{name,exact:true}).click();
        renameSync(head,head + ".away");
        await row.getByRole("button",{name:"연결 해제"}).click();
        await press("연결 해제");
        await panel.getByText("연결을 해제했습니다. 폴더는 그대로 있습니다.").waitFor();
        await row.getByRole("button",{name:"정리"}).click();
        await panel.getByText(/not a git repository|Git 연결/).first().waitFor();
        if (process.env.SHOT) await page.screenshot({path:join(process.env.SHOT,"damaged.png")});
        await row.getByRole("button",{name:"목록에서 빼기"}).click();
        await page.locator("dialog[open]").getByText(damaged.path + " 폴더와 그 안의 파일은 그대로 남습니다.").waitFor();
        if (process.env.SHOT) await page.screenshot({path:join(process.env.SHOT,"damaged-dialog.png")});
        await press("목록에서 빼기");
        await panel.getByText("목록에서 뺐습니다. 폴더는 그대로 있습니다.").waitFor();
        await row.waitFor({state:"detached"});
        renameSync(head + ".away",head);
        assert.ok(existsSync(join(damaged.path,"a.txt")));
        assert.equal(git("branch","--list","--format=%(refname:short)","damaged"),"damaged");
        console.log("ok  a copy leaves the list although its repository is damaged, and its folder and branch stay");
    }

    // A removal broke off. Taking the copy off the list promises only what is still there.
    {
        const broken = await fork("broken"), cache = join(broken.path,"cache");
        const row = panel.locator(".repos-folder").filter({has:page.getByText(broken.path,{exact:true})});
        const press = name => page.locator("dialog[open]").getByRole("button",{name,exact:true}).click();
        mkdirSync(cache);
        writeFileSync(join(cache,"x"),"x");
        chmodSync(cache,0o500);
        await row.getByRole("button",{name:"연결 해제"}).click();
        await press("연결 해제");
        await panel.getByText("연결을 해제했습니다. 폴더는 그대로 있습니다.").waitFor();
        await row.getByRole("button",{name:"정리"}).click();
        await agree();
        await row.getByText("정리가 중단됨").waitFor();
        chmodSync(cache,0o700);
        await row.getByRole("button",{name:"목록에서 빼기"}).click();
        await page.locator("dialog[open]").getByText(/남은 파일은 지우지 않습니다.*일부 파일은 이미 지워졌을 수 있습니다/).waitFor();
        if (process.env.SHOT) await page.screenshot({path:join(process.env.SHOT,"broken-dialog.png")});
        await press("목록에서 빼기");
        await panel.getByText("목록에서 뺐습니다. 남은 파일은 그대로 두었습니다.").waitFor();
        await row.waitFor({state:"detached"});
        assert.ok(existsSync(join(cache,"x")));
        console.log("ok  a copy whose removal broke off leaves the list with a promise only about what is left");
    }

    // Git goes on without the server. The next one starts nothing in that folder.
    const large = await fork("large");
    for (let i = 0; i < 200; i++) {
        const part = join(large.path,"cache/" + i);
        mkdirSync(part,{recursive:true});
        for (let n = 0; n < 400; n++) writeFileSync(join(part,String(n)),"");
    }
    await delay(500); // the server has closed idle connections meanwhile, which is noticed only now
    const lost = (await removals.git(large))().catch(error => { if (error.code) throw error; });
    await t.until(() => readdirSync(join(large.path,"cache")).length < 200,"Git deletes",60000);
    // Held still, or it would be done before the next server is there. Every process of it: Git may have helpers.
    const deleting = execFileSync("ps",["-axo","pid=,command="],{encoding:"utf8"}).split("\n").filter(line => /worktree.* remove /.test(line) && line.includes(large.path)).map(line => parseInt(line,10));
    assert.ok(deleting.length,"Git still deletes");
    const signal = name => { for (const pid of deleting) try { process.kill(pid,name); } catch (error) { if (error.code !== "ESRCH") throw error; } };
    const answers = [];
    signal("SIGSTOP");
    try {
        await first.end("SIGKILL");
        await lost;
        const next = await t.serve(work);
        while (existsSync(large.path) && answers.length < 2000) {
            const request = {...place,checkout:large.checkout,requestId:randomUUID()};
            answers.push(await next.api("sessionStart",request).then(() => "runs",error => error.code));
            if (answers.length === 3) signal("SIGCONT");
            await delay(50);
        }
    } finally { signal("SIGCONT"); }
    assert.deepEqual(answers.slice(0,3),["in-use","in-use","in-use"]);
    assert.ok(!answers.includes("runs"),"a session started in a folder that is being deleted");
    assert.ok(!existsSync(large.path));
    console.log("ok  the server after a crash starts nothing in a folder that Git still deletes (" + answers.length + " starts refused)");
});
if (!process.exitCode) console.log("PASS repository-removal");
