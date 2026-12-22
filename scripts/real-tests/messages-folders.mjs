// A folder that Git removes while sessions start in it, and a child that ends while its server has no state folder.
// A real server, terminal owner, shells and Git worktrees in a temporary HOME. Run from a built checkout:
//   node scripts/real-tests/messages-folders.mjs
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { sandbox, terminals, until } from "./messages-support.mjs";

await sandbox(async ({home,root,env,serve}) => {
    writeFileSync(join(home,".gitconfig"),"[user]\n\tname = T\n\temail = t@example.org\n[init]\n\tdefaultBranch = main\n");
    const git = (...args) => execFileSync("git",args,{cwd:root,env,stdio:"ignore"});
    git("init","-q");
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
    assert(heard.includes("Child " + job + " completed"),heard);
    console.log("PASS a parent hears of its child although the state folder was gone, also from the next server");
});
