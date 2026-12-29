// A folder that Git removes while sessions start in it, and a child that ends while its server has no state folder.
// A real server, page, terminal owner, shells and Git worktrees in a temporary HOME. Run from a built checkout:
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/messages-folders.mjs [screenshot folder]
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { sandbox, terminals, until } from "./messages-support.mjs";
import { show } from "./page-moves.cjs";

const {chromium} = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
function repository({home,root,env}) {
    writeFileSync(join(home,".gitconfig"),"[user]\n\tname = T\n\temail = t@example.org\n[init]\n\tdefaultBranch = main\n");
    const git = (...args) => execFileSync("git",args,{cwd:root,env,stdio:"ignore"});
    git("init","-q");
    return git;
}

await sandbox(async ({home,root,env,serve}) => {
    const git = repository({home,root,env});
    git("commit","-q","--allow-empty","-m","first");
    const server = await serve(), {id:project,checkouts:[{id:main}]} = (await server.api("projectList")).projects[0], client = randomUUID();
    const checkouts = async () => (await server.api("projectList")).projects[0].checkouts;
    const seen = {};
    for (let wait = 0, n = 0; wait <= 1500; wait += 50, n++) {
        const path = join(home,"copy-" + n);
        git("worktree","add","-q","-b","copy-" + n,path);
        const checkout = (await server.api("checkoutConnect",{project,path})).checkouts.find(c => c.path === path).id;
        const place = {project,checkout:main}, {worktrees} = await server.api("gitReferences",place);
        const request = {kind:"worktree-remove",worktree:worktrees.find(w => w.path === path).id};
        const {ids} = await server.api("gitPreview",{...place,request});
        const removing = server.post("gitRun",{...place,request,seen:ids,requestId:randomUUID()});
        await delay(wait);
        const started = await server.post("sessionStart",{project,checkout,environment:"local",runtime:"shell",client,cols:80,rows:24,requestId:randomUUID()});
        const removed = await removing;
        const runs = started.status === 200, gone = removed.status === 200;
        assert(!(runs && gone),"a session runs in a folder that was removed after " + wait + " ms");
        assert.equal(existsSync(path),!gone);
        assert.equal((await checkouts()).some(c => c.id === checkout),!gone);
        const outcome = (removed.value.code ?? "removed") + " / " + (started.value.code ?? "started");
        seen[outcome] = (seen[outcome] ?? 0) + 1;
        if (runs) {
            await server.api("sessionClaim",{project,id:started.value.id,client});
            await server.api("sessionStop",{project,id:started.value.id,client});
        }
    }
    console.log("PASS a removal and a start never both succeed: " + JSON.stringify(seen));
});

// The user removes a working copy in the page while a session works in a folder below it, however it got there.
await sandbox(async ({home,root,env,serve}) => {
    const git = repository({home,root,env});
    mkdirSync(join(root,"packages/app"),{recursive:true});
    writeFileSync(join(root,"packages/app/index.js"),"1\n");
    mkdirSync(join(root,"packages/lib"));
    writeFileSync(join(root,"packages/lib/index.js"),"1\n");
    writeFileSync(join(root,".gitignore"),".claude/\n");
    git("add","-A");
    git("commit","-qm","first");
    const folder = ".claude/worktrees/inner", inner = join(root,folder), outside = join(home,"copy"), app = join(outside,"packages/app");
    git("worktree","add","-q","-b","outside",outside);
    git("worktree","add","-q","-b","inner",inner);
    // One holds a worktree with work that CCC does not know, one the only folder of an archived project.
    const outer = join(home,"outer"), deep = join(outer,".claude/worktrees/deep"), held = join(home,"held");
    git("worktree","add","-q","-b","outer",outer);
    git("worktree","add","-q","-b","deep",deep);
    writeFileSync(join(deep,"work.txt"),"mine");
    git("worktree","add","-q","-b","held",held);
    const server = await serve(), {id:project,checkouts:[{id:main}]} = (await server.api("projectList")).projects[0], client = randomUUID();
    const checkouts = async () => (await server.api("projectList")).projects.find(p => p.id === project).checkouts;
    const {id:below} = (await server.api("checkoutConnect",{project,path:app})).checkouts.find(c => c.path === app);
    const start = place => server.api("sessionStart",{project,...place,environment:"local",runtime:"shell",client,cols:80,rows:24,requestId:randomUUID()});
    const stop = async ({id}) => {
        await server.api("sessionClaim",{project,id,client});
        await server.api("sessionStop",{project,id,client});
        await until(async () => (await server.api("sessionList",{project})).sessions.find(s => s.id === id)?.state !== "running","the session ended");
    };
    const only = await server.api("projectOpen",{path:join(held,"packages/app")});
    await server.api("projectArchive",{project:only.id,archived:true});
    // The user moves a copy that CCC made, and connects its new place.
    const {repositories:[{id:own}]} = await server.api("repositoryList",{project});
    const made = await server.api("repositoryFork",{project,repository:own,requestId:randomUUID()}), moved = join(home,"moved");
    git("worktree","move",made.path,moved);
    await server.api("checkoutConnect",{project,path:moved});
    // The place of another one is not connected after the move. A session goes on in it.
    const before = join(home,"before"), after = join(home,"after");
    git("worktree","add","-q","-b","before",before);
    const {id:lost} = (await server.api("checkoutConnect",{project,path:before})).checkouts.find(c => c.path === before);
    const fourth = await start({checkout:lost});
    git("worktree","move",before,after);
    // A connected one is moved while a session works in it that was started from the folder around it.
    const carriedFolder = ".claude/worktrees/carried", carried = join(home,"carried");
    git("worktree","add","-q","-b","carried",join(root,carriedFolder));
    await server.api("checkoutConnect",{project,path:join(root,carriedFolder)});
    const fifth = await start({checkout:main,folder:carriedFolder});
    git("worktree","move",join(root,carriedFolder),carried);
    // Another one was removed and added again at the same path by Git.
    const again = join(home,"again");
    git("worktree","add","-q","-b","again",again);
    const {id:earlier} = (await server.api("checkoutConnect",{project,path:again})).checkouts.find(c => c.path === again);
    git("worktree","remove",again);
    git("worktree","add","-q",again,"again");
    // All folders of a project are inside of one copy.
    const packages = join(home,"packages");
    git("worktree","add","-q","-b","packages",packages);
    const several = await server.api("projectOpen",{path:join(packages,"packages/app")});
    await server.api("projectRename",{project:several.id,name:"Several"});
    await server.api("checkoutConnect",{project:several.id,path:join(packages,"packages/lib")});
    const third = await start({checkout:made.checkout});
    const first = await start({checkout:below}), second = await start({checkout:main,folder});
    const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    try {
        const page = await browser.newPage({viewport:{width:1440,height:1000}}), errors = [];
        await page.addInitScript(() => { if (window.top === window && location.protocol === "http:" && !localStorage.getItem("ccc-git-level")) localStorage.setItem("ccc-git-level","full"); });
        page.setDefaultTimeout(30000);
        page.on("pageerror",e => errors.push(e.message));
        const shot = async name => { if (process.argv[2]) await page.screenshot({path:join(process.argv[2],name + ".png")}); };
        await page.goto(server.url);
        await show(page,second.id);
        await page.locator('[data-tool="git"]').click();
        const panel = page.locator('[data-panel="git"]'), sheet = page.locator(".git-sheet"), remove = sheet.getByRole("button",{name:"제거"});
        await panel.getByRole("tab",{name:"브랜치"}).click();
        const row = path => panel.locator(`.git-refs .git-row[data-tip^="${path}"]`).first();
        const ask = async path => {
            await row(path).hover();
            await row(path).getByRole("button",{name:"메뉴"}).click();
            await page.getByRole("menuitem",{name:"제거"}).click();
        };
        const refused = async (path,why) => {
            await ask(path);
            await sheet.getByText(why).waitFor();
            assert(await remove.isDisabled());
            await shot("folders-" + why.slice(0,2));
            await sheet.getByRole("button",{name:"닫기"}).click();
        };
        for (const path of [outside,inner,after,carried]) {
            await row(path).getByText("세션 1").waitFor();
            await refused(path,"실행 중인 세션 1개를 먼저 끝내세요.");
        }
        // Closed by the user, but its program goes on for a moment. Nobody has to end it once more.
        await server.api("sessionClose",{project,id:first.id});
        await ask(outside);
        await sheet.getByText("방금 닫은 세션이 끝나기를 기다리는 중입니다.").waitFor();
        assert(await remove.isDisabled());
        await shot("folders-closing");
        await server.api("sessionReopen",{project,id:first.id});
        // The open question notices by itself how it goes on.
        await sheet.getByText("실행 중인 세션 1개를 먼저 끝내세요.").waitFor();
        await sheet.getByRole("button",{name:"닫기"}).click();
        await stop(fifth);
        await ask(again);
        await remove.click();
        await until(() => !existsSync(again),"the worktree that was added again is removed");
        await panel.getByText("전에 이 경로에 있던 다른 폴더의 연결이 남아 있습니다.").waitFor();
        assert((await checkouts()).some(c => c.id === earlier));
        await shot("folders-again");
        await stop(fourth);
        await ask(after);
        await remove.click();
        await until(() => !existsSync(after),"the worktree is removed at its new place");
        await until(async () => !(await checkouts()).some(c => c.id === lost),"the connection of the moved worktree is gone");
        await refused(packages,"프로젝트 Several에는 이 안의 폴더만 있으니, 다른 폴더를 먼저 연결한 뒤 해제하세요.");
        await stop(first);
        await refused(outside,"이 사본 안의 폴더가 프로젝트에 연결되어 있습니다: " + app);
        await server.api("checkoutDisconnect",{project,checkout:below});
        await ask(outside);
        await remove.click();
        await until(() => !existsSync(outside),"the copy is removed");
        assert(existsSync(inner));
        // The lines below move up as soon as the list knows it.
        await row(outside).waitFor({state:"detached"});
        await refused(outer,"다른 작업 폴더나 저장소가 안에 있습니다. 먼저 정리하거나 옮기세요: " + deep);
        assert(existsSync(join(deep,"work.txt")));
        await refused(held,"보관한 이 프로젝트를 복원하고 다른 폴더를 먼저 연결한 뒤 해제하세요.");

        await page.locator('[data-tip="더보기"]').click();
        await page.locator('[data-tool="repositories"]').click();
        const folders = page.locator(".repos"), copy = folders.locator(".repos-folder").filter({hasText:moved});
        await copy.getByRole("button",{name:"정리"}).click();
        await folders.getByText("이 폴더를 쓰는 세션이나 컨테이너를 먼저 종료하세요.").waitFor();
        await shot("folders-moved");
        assert(existsSync(moved));
        await stop(third);
        await copy.getByRole("button",{name:"정리"}).click();
        const question = page.getByRole("dialog");
        await question.getByText(moved + " 폴더를 지웁니다.").waitFor();
        await question.getByRole("button",{name:"정리"}).click();
        await until(() => !existsSync(moved),"the moved copy is removed");
        await until(async () => !(await checkouts()).some(c => c.id === made.checkout),"its connection is gone");
        await stop(second);

        // The subfolder that a session was started in is made again, and its worktree is moved and connected at the new place.
        const roamingFolder = ".claude/worktrees/roaming", roaming = join(root,roamingFolder), roamed = join(home,"roamed");
        git("worktree","add","-q","-b","roaming",roaming);
        await server.api("checkoutConnect",{project,path:roaming});
        const sixth = await start({checkout:main,folder:roamingFolder + "/packages/app"});
        rmSync(join(roaming,"packages"),{recursive:true});
        execFileSync("git",["checkout","--","."],{cwd:roaming,env});
        git("worktree","move",roaming,roamed);
        await server.api("checkoutConnect",{project,path:roamed});
        await page.locator('[data-tool="git"]').click();
        await panel.getByRole("tab",{name:"브랜치"}).click();
        await ask(roamed);
        await sheet.getByText("작업 폴더를 찾을 수 없는 세션이 이 사본에서 작업하고 있을 수 있습니다: " + sixth.title).waitFor();
        assert(await remove.isDisabled());
        await shot("folders-roamed");
        await sheet.getByRole("checkbox").check();
        await remove.click();
        await until(() => !existsSync(roamed),"the worktree is removed after the answer");
        await stop(sixth);
        assert.deepEqual(errors,[]);
    } finally { await browser.close(); }
    console.log("PASS the page keeps a working copy while a folder below it is used or connected, around another worktree, and after a move");
});

await sandbox(async ({home,serve}) => {
    let server = await serve();
    const project = (await server.api("projectList")).projects[0].id, {open} = terminals(() => server,project);
    const parent = await open("claude");
    const {id:job} = await parent.tool("spawn_agent",{provider:"codex",task:"wait"});
    const state = join(home,".ccc/server/state"), saved = join(state,"coordinator-" + project + ".json");
    rmSync(state,{recursive:true,force:true});
    writeFileSync(join(home,"go"),"");
    const notice = async () => (await server.api("messageList",{project,session:parent.id})).messages.find(m => m.id === "ended:" + job);
    await until(notice,"the notice that the child ended");
    await until(() => existsSync(saved),"the state is stored again");
    await until(() => readFileSync(saved,"utf8").includes("ended:" + job),"the notice is stored");
    await server.end("SIGKILL");
    server = await serve();
    assert.equal((await notice()).state,"queued");
    const heard = await parent.line("next");
    assert(heard.includes("Child " + job + " (codex) completed"),heard);
    console.log("PASS a parent hears of its child although the state folder was gone, also from the next server");
});
