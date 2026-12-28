// A removal of a working copy against a session that starts, and a removal that ends half way. Real Git and files.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { describe, expect, it, vi } from "vitest";
import { resolveFolders } from "../server/composition/session-place.js";
import { foldersBeingRemoved } from "../git/adapters/lock.js";
import type { Outcome, Preview, References } from "../git/domain/model.js";
import { gitFeature } from "../git/presentation/feature.js";
import { guard } from "../repository/adapters/store.js";
import { nativeWorkingCopies, watchCopies } from "../repository/composition/working-copies.js";
import { featureDirectory } from "../server/adapters/json-store.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { createSessions, type SessionPorts, type StartSession } from "../server/composition/sessions.js";
import { drives } from "../project/adapters/drives.js";
import { nativeProjects } from "../project/composition/native.js";
import { Hold } from "../terminal/application/hold.js";
import { client } from "./helpers/repository-client.js";
import { at, calls, git, id, photograph, real as realGit, refusal, repository, until, useRepositoryHome } from "./helpers/repository-home.js";

useRepositoryHome();

/** The real starts and reservations. Only the process that owns the terminals is a stand-in. `open`: what it lists. */
function realSessions(open: object[] = []) {
    const start = vi.fn(async () => ({refs:{environment:"local"}}));
    const owner = {call:(action: string) => action === "start" ? start() : Promise.resolve({sessions:open})} as unknown as SessionPorts["owner"];
    return {start,sessions:createSessions({projects:nativeProjects(),owner,entry:"/ccc.js",foldersBeingRemoved,
        hosted:() => undefined,host:async () => { throw new Error("no agents here"); }})};
}
/** A start that has taken its folder and does nothing more. The returned function ends it without a session. */
function begin(sessions: ReturnType<typeof realSessions>["sessions"], project: string, checkout: string, folder?: string) {
    let end = () => {}, refused: unknown;
    const ended = new Promise<void>(resolve => { end = resolve; });
    const start = Hold.during(async taking => {
        try { sessions.reserve(taking,project,resolveFolders(nativeProjects(),project,{checkout,folder})); }
        catch (error) { refused = error; return; }
        await ended;
    });
    if (refused) throw refused;
    return () => { end(); return start; };
}
const shell = (project: string, checkout: string): StartSession => ({project,checkout,environment:"local",runtime:"shell",origin:"user",client:id(),cols:80,rows:24,requestId:id()});

async function made({repositories,projects}: ReturnType<typeof client>) {
    const work = repository("work");
    writeFileSync(join(work,".gitignore"),"cache/\n");
    writeFileSync(join(work,"b.txt"),"two\n");
    git(work,"add",".");
    git(work,"commit","-qm","second");
    const project = projects.open(work).project.id;
    const wanted = {repository:repositories.list(project)[0].id,mode:"fork" as const,branch:"task"};
    const {checkouts:[job]} = await repositories.prepare({requestId:id(),project,repositories:[wanted]});
    const copy = (await repositories.overview(project)).folders.find(f => f.checkout === job.checkout)!.copy!;
    const clean = async () => {
        const {head,contents} = await repositories.inspect(project,copy);
        return repositories.clean({requestId:id(),project,copy,head,contents});
    };
    const codes = async () => (await repositories.inspect(project,copy)).objections.map(o => o.code);
    const rest = () => [existsSync(job.path),git(work,"branch","--format=%(refname:short)"),git(work,"worktree","list").split("\n").length,projects.list()[0].checkouts.length];
    return {work,project,job,copy,clean,codes,rest};
}
const nothing = [false,"main",1,1];
const idle: {list: unknown; holdFolder?: unknown} = {list:async () => ({sessions:[]})};
/** The removal of the Git panel, from the main folder of the project. */
function gitPanel({projects,events}: ReturnType<typeof client>, sessions: object & {holdFolder?: unknown} = idle) {
    const context = {projects,events,operations:nativeOperations(),services:{},owner:{},origin:() => "",report() {},sessions,holdFolder:sessions.holdFolder} as unknown as FeatureContext;
    const {actions} = gitFeature(async () => 0)(context), [{id:project,checkouts:[{id:checkout}]}] = projects.list();
    const ask = async <T>(name: string, input: object = {}) => {
        const {input:schema,run} = actions![name];
        return await run(schema.parse({project,checkout,...input}) as never) as T;
    };
    async function look(path: string) {
        const {worktrees} = await ask<References>("gitReferences");
        const request = {kind:"worktree-remove",worktree:worktrees.find(w => w.path === path)!.id,ignored:true};
        return {request,preview:await ask<Preview>("gitPreview",{request})};
    }
    const run = ({request,preview}: Awaited<ReturnType<typeof look>>) => ask<Outcome>("gitRun",{request,seen:preview.ids,requestId:id()});
    return {look,run,remove:async (path: string) => run(await look(path))};
}
/** Replaces the Git process of a removal. `$last` is the folder. */
const breaking = (script: string) => writeFileSync(at("bin/git"),`#!/bin/sh\nfor last; do :; done\ncase " $* " in *" worktree remove "*) ${script};; esac\nexec "${realGit}" "$@"\n`);
/** Lets Git begin a removal and go on only when the returned function is called, however long the checks between take. */
function heldRemoval() {
    // It also ends with the home of a test that failed.
    breaking(`: > "${at("reached")}"; while [ -f "${at("reached")}" ] && [ ! -f "${at("go")}" ]; do sleep 0.1; done`);
    return () => writeFileSync(at("go"),"");
}

it("starts no session in a copy that is being removed", async () => {
    const {sessions,start} = realSessions(), feature = client([],undefined,sessions), {project,job,clean,rest} = await made(feature);
    const goOn = heldRemoval();
    const removal = clean();
    await until(() => existsSync(at("reached")));
    expect(existsSync(job.path)).toBe(true);
    expect((await refusal(sessions.start(shell(project,job.checkout)))).code).toBe("in-use");
    expect(() => begin(sessions,project,job.checkout)).toThrow();
    // Every other folder stays usable.
    const [main] = feature.projects.list()[0].checkouts;
    await sessions.start(shell(project,main.id));
    expect(start).toHaveBeenCalledTimes(1);
    goOn();
    await removal;
    expect(rest()).toEqual(nothing);
});

describe.each(["Git","repositories"])("a connection that changes while the %s panel deletes the folder", panel => {
    /** Changes the project while Git deletes the copy, and answers what the removal did. */
    async function during(change: (copy: {project: string; checkout: string; main: string; projects: ReturnType<typeof client>["projects"]}) => void) {
        const feature = client([],undefined,idle as never), {projects} = feature, {project,job,clean} = await made(feature);
        const git = gitPanel(feature), seen = panel === "Git" ? await git.look(job.path) : undefined;
        const goOn = heldRemoval(), removal = seen ? git.run(seen) : clean();
        // Handled here already, so that a failure of the removal does not end the test before Git may go on.
        const ended = removal.then(value => ({value}),(error: Error) => ({error}));
        await until(() => existsSync(at("reached")));
        try { change({project,checkout:job.checkout,main:projects.list()[0].checkouts[0].id,projects}); } finally { goOn(); }
        const result = await ended;
        expect(result).not.toHaveProperty("error");
        expect(existsSync(job.path)).toBe(false);
        return {result,job,folders:projects.list()[0].checkouts.map(c => c.path)};
    }
    it("keeps the folder that the user connected in its place", async () => {
        mkdirSync(at("plain"));
        const {folders} = await during(({projects,project,checkout}) => projects.relink(project,checkout,at("plain")));
        expect(folders).toEqual([at("work"),at("plain")]);
    });
    it("is content if the user has ended it already", async () => {
        const {folders} = await during(({projects,project,checkout}) => projects.disconnect(project,checkout));
        expect(folders).toEqual([at("work")]);
    });
    it("keeps the last connection of the project", async () => {
        const {folders,job,result} = await during(({projects,project,main}) => projects.disconnect(project,main));
        expect(folders).toEqual([job.path]);
        if (panel === "Git") expect(result).toMatchObject({value:{state:"done",note:expect.stringContaining("연결을 남겨 두었습니다")}});
    });
});

it("does not remove a copy in which a session is starting, and starts none after its last look", async () => {
    const {sessions} = realSessions();
    let start: (() => void) | undefined, refused = "";
    const outside = {get count() {
        // The last question of the look.
        try { start?.(); } catch (error) { refused = (error as {code: string}).code; }
        return 0;
    }};
    const {project,job,copy,rest,codes} = await made(client([],outside,sessions)), {repositories} = client([],outside,sessions);
    const {head,contents} = await repositories.inspect(project,copy), release = begin(sessions,project,job.checkout);
    expect((await refusal(repositories.clean({requestId:id(),project,copy,head,contents}))).code).toBe("in-use");
    expect([existsSync(join(job.path,"a.txt")),existsSync(join(job.path,"b.txt"))]).toEqual([true,true]);
    await release();
    // Nothing was begun, so the copy is an ordinary one again.
    rmSync(join(job.path,"b.txt"));
    expect(await codes()).toEqual(["dirty"]);
    git(job.path,"checkout","-q","--","b.txt");
    const seen = await repositories.inspect(project,copy);
    start = () => { begin(sessions,project,job.checkout); };
    await repositories.clean({requestId:id(),project,copy,head:seen.head,contents:seen.contents});
    expect(refused).toBe("in-use");
    expect(rest()).toEqual(nothing);
});

it("goes on with a removal that deleted some files and then ended", async () => {
    const {job,clean,rest} = await made(client());
    breaking(`rm "$last/a.txt"; kill -9 $$`);
    expect((await refusal(clean())).code).toBe("git-failed");
    breaking("true");
    // Work that is new since then is still kept.
    writeFileSync(join(job.path,"new.txt"),"work");
    expect((await refusal(clean())).code).toBe("dirty");
    rmSync(join(job.path,"new.txt"));
    await clean();
    expect(rest()).toEqual(nothing);
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("finishes a removal that Git could not finish because of a read-only folder", async () => {
    const {job,clean,codes,rest} = await made(client()), cache = join(job.path,"cache/module");
    mkdirSync(cache,{recursive:true});
    writeFileSync(join(cache,"x.go"),"x");
    chmodSync(cache,0o500);
    try {
        expect(await refusal(clean())).toMatchObject({code:"git-failed",message:expect.stringContaining("Permission denied")});
        expect(readFileSync(join(cache,"x.go"),"utf8")).toBe("x");
        expect(await codes()).toEqual(["remains"]);
    } finally { chmodSync(cache,0o700); }
    // Git's links are gone, so CCC cannot tell its files from new ones. The user deletes the rest.
    expect((await refusal(clean())).code).toBe("remains");
    rmSync(job.path,{recursive:true});
    await clean();
    expect(rest()).toEqual(nothing);
});

it("also drops the registration when only the link of the folder was deleted, and never takes another folder for the rest", async () => {
    const {job,clean,codes,rest} = await made(client());
    breaking(`rm "$last/.git" "$last/a.txt"; exit 1`);
    expect((await refusal(clean())).code).toBe("git-failed");
    breaking("true");
    expect(await codes()).toEqual(["remains"]);
    rmSync(job.path,{recursive:true});
    mkdirSync(job.path);
    expect(await codes()).toEqual(["not-ours"]);
    rmSync(job.path,{recursive:true});
    await clean();
    expect(rest()).toEqual(nothing);
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("finishes in the repositories panel what broke off in the Git panel, with the branch", async () => {
    const feature = client(), {job,clean,codes,rest} = await made(feature), cache = join(job.path,"cache/module");
    mkdirSync(cache,{recursive:true});
    writeFileSync(join(cache,"x.go"),"x");
    chmodSync(cache,0o500);
    try { expect((await refusal(gitPanel(feature).remove(job.path))).code).toBe("git-failed"); }
    finally { chmodSync(cache,0o700); }
    expect(await codes()).toEqual(["remains"]);
    rmSync(job.path,{recursive:true});
    await clean();
    expect(rest()).toEqual(nothing);
});

it("keeps the branch of a removal in the Git panel if only that branch has its commits", async () => {
    const feature = client(), {work,job,clean} = await made(feature);
    git(job.path,"commit","-q","--allow-empty","-m","only here");
    const own = git(job.path,"rev-parse","HEAD");
    breaking(`rm "$last/.git" "$last/a.txt"; exit 1`);
    expect((await refusal(gitPanel(feature).remove(job.path))).code).toBe("git-failed");
    breaking("true");
    rmSync(job.path,{recursive:true});
    await clean();
    expect(git(work,"rev-parse","task")).toBe(own);
});

const holders = ["refs/remotes/origin/task","refs/heads/other","refs/tags/v1"];
const lostHolders = (["Git","repositories"] as const).flatMap(panel => holders.map(holder => ({panel,holder})));
it.each(lostHolders)("keeps the branch if $holder had its commits too, but went away after a removal broke off in the $panel panel", async ({panel,holder}) => {
    const feature = client(), {work,project,job,copy,clean} = await made(feature);
    git(job.path,"commit","-q","--allow-empty","-m","own work");
    const own = git(job.path,"rev-parse","HEAD"), look = () => feature.repositories.inspect(project,copy);
    git(work,"update-ref",holder,own);
    breaking(`rm "$last/.git" "$last/a.txt"; exit 1`);
    const begun = panel === "Git" ? gitPanel(feature).remove(job.path) : clean();
    expect((await refusal(begun)).code).toBe("git-failed");
    breaking("true");
    rmSync(job.path,{recursive:true});
    expect(await look()).toMatchObject({missing:true,branchEnd:"deleted",objections:[]});
    git(work,"update-ref","-d",holder);
    expect(await look()).toMatchObject({missing:true,branchEnd:"kept",objections:[]});
    expect(await clean()).toEqual({removed:job.path,branch:"kept"});
    expect(git(work,"for-each-ref","--format=%(refname)","--contains",own)).toBe("refs/heads/task");
    expect((await feature.repositories.overview(project)).others).toEqual([]);
});

it("looks for the other place of the commits again when the folder is gone, whatever the user was told", async () => {
    const {repositories} = client(), {work,project,job,copy} = await made(client());
    git(job.path,"commit","-q","--allow-empty","-m","own work");
    const own = git(job.path,"rev-parse","HEAD");
    git(work,"branch","other",own);
    const {head,contents,branchEnd} = await repositories.inspect(project,copy);
    expect(branchEnd).toBe("deleted");
    breaking(`"${realGit}" -C "${work}" update-ref -d refs/heads/other`);
    const answer = await repositories.clean({requestId:id(),project,copy,head,contents,deletesBranch:true});
    expect(answer).toEqual({removed:job.path,branch:"kept"});
    expect([existsSync(job.path),git(work,"rev-parse","task")]).toEqual([false,own]);
});

it("does not delete a branch after the user was told that it stays", async () => {
    const {repositories} = client(), {project,copy,job,rest} = await made(client());
    git(job.path,"checkout","-q","--detach");
    const {head,contents,branchEnd} = await repositories.inspect(project,copy), request = {project,copy,head,contents};
    expect(branchEnd).toBe("kept");
    git(job.path,"checkout","-q","task");
    expect((await refusal(repositories.clean({...request,requestId:id(),deletesBranch:false}))).code).toBe("changed");
    expect(existsSync(job.path)).toBe(true);
    expect(await repositories.clean({...request,requestId:id(),deletesBranch:true})).toEqual({removed:job.path,branch:"deleted"});
    expect(rest()).toEqual(nothing);
});

it("keeps a copy on the list whose folder went away after the user agreed to delete it", async () => {
    const feature = client(), {project,copy,job,rest} = await made(feature), before = rest(), away = job.path + "-away";
    const {head,contents,missing} = await feature.repositories.inspect(project,copy);
    const clean = async () => feature.repositories.clean({requestId:id(),project,copy,head,contents,missing,deletesBranch:true});
    renameSync(job.path,away);
    await expect(clean()).rejects.toMatchObject({code:"changed"});
    renameSync(away,job.path);
    expect(rest()).toEqual(before);
    await clean();
    expect(rest()).toEqual(nothing);
});

it("leaves the branch alone after a complete removal in the Git panel, and a whole copy as it was", async () => {
    const feature = client(), {work,job,copy,codes} = await made(feature), panel = gitPanel(feature);
    breaking("exit 1");
    expect((await refusal(panel.remove(job.path))).code).toBe("git-failed");
    // It is an ordinary copy again, in which a missing file is a change.
    rmSync(join(job.path,"b.txt"));
    expect(await codes()).toEqual(["dirty"]);
    git(job.path,"checkout","-q","--","b.txt");
    breaking("true");
    await panel.remove(job.path);
    const [{id:project}] = feature.projects.list();
    await feature.repositories.clean({requestId:id(),project,copy});
    expect(git(work,"branch","--format=%(refname:short)").split("\n")).toEqual(["main","task"]);
});

/** A worktree of the user inside the main folder that is not connected itself. */
function inner(work: string) {
    const folder = ".claude/worktrees/x", path = join(work,folder);
    git(work,"worktree","add","-q","-b","x",path);
    return {folder,path};
}
it("keeps a worktree in which a session of the main folder works", async () => {
    const open: object[] = [], {sessions} = realSessions(open), feature = client([],undefined,sessions), {work,project} = await made(feature);
    const {folder,path} = inner(work), panel = gitPanel(feature,sessions), [main] = feature.projects.list()[0].checkouts;
    const early = await panel.look(path);
    expect(early.preview.blocked).toBeUndefined();
    const refs = {checkouts:[main.id],cwdRef:main.id,folder,environment:"local",profile:"default",runtime:"shell"};
    open.push({id:id(),project,title:"Shell",state:"running",cwd:path,refs});
    expect((await panel.look(path)).preview.blocked?.code).toBe("sessions");
    // The user agreed to a list without this session.
    expect((await refusal(panel.run(early))).code).toBe("changed");
    expect(existsSync(join(path,"a.txt"))).toBe(true);
    open.length = 0;
    // The same while the start is not in the list yet.
    const release = begin(sessions,project,main.id,folder);
    expect((await refusal(panel.run(early))).code).toBe("in-use");
    await release();
    await panel.run(early);
    expect(existsSync(path)).toBe(false);
});

it.each(["still connected at its old place","disconnected"])("removes a copy that was moved and not connected again, %s", async state => {
    const feature = client([]), {work,project,job} = await made(feature), moved = at("moved");
    if (state === "disconnected") feature.projects.disconnect(project,job.checkout);
    git(work,"worktree","move",job.path,moved);
    await gitPanel(feature).remove(moved);
    expect(existsSync(moved)).toBe(false);
});
it("does not take another worktree at the former place of a moved copy for that copy", async () => {
    const open: object[] = [], {sessions} = realSessions(open), feature = client([],undefined,sessions), {work,project,job} = await made(feature);
    const panel = gitPanel(feature,sessions), moved = at("moved"), refs = {checkouts:[job.checkout],cwdRef:job.checkout,environment:"local",profile:"default",runtime:"shell"};
    open.push({id:id(),project,title:"Shell",state:"running",cwd:moved,refs});
    git(work,"worktree","move",job.path,moved);
    git(work,"worktree","add","-q","-b","new",job.path);
    expect((await panel.look(moved)).preview.blocked).toBeDefined();
    const {preview} = await panel.look(job.path);
    expect(preview.blocked).toBeUndefined();
});
it("starts no session in a subfolder that is being removed, also after a change of the server", async () => {
    const {sessions} = realSessions(), feature = client([],undefined,sessions), {work,project} = await made(feature);
    const {folder,path} = inner(work), [main] = feature.projects.list()[0].checkouts, request = {...shell(project,main.id),folder};
    // It knows only what is on disk, as the server that follows a crash.
    const next = realSessions();
    const goOn = heldRemoval();
    const removal = gitPanel(feature,sessions).remove(path);
    await until(() => existsSync(at("reached")) && foldersBeingRemoved().includes(path));
    expect((await refusal(sessions.start(request))).code).toBe("in-use");
    expect((await refusal(next.sessions.start(request))).code).toBe("in-use");
    await next.sessions.start(shell(project,main.id));
    goOn();
    await removal;
    expect([existsSync(path),foldersBeingRemoved()]).toEqual([false,[]]);
});

type Damage = [name: string, damage: (work: string) => void, end: string];
const damages: Damage[] = [
    ["an empty ref",work => writeFileSync(join(work,".git/refs/heads/bad"),""),"kept"],
    ["a ref to a missing commit",work => writeFileSync(join(work,".git/refs/heads/bad"),"1".repeat(40) + "\n"),"kept"],
    ["a damaged ref of the branch itself",work => writeFileSync(join(work,".git/refs/heads/task"),""),"unknown"],
];
const unreadable: Damage[] = [
    ["an emptied repository",work => {
        rmSync(join(work,".git"),{recursive:true});
        mkdirSync(join(work,".git"));
    },"unknown"],
    ["no HEAD",work => rmSync(join(work,".git/HEAD")),"unknown"],
    ["no objects",work => rmSync(join(work,".git/objects"),{recursive:true}),"unknown"],
    ["broken settings",work => writeFileSync(join(work,".git/config"),"[broken"),"unknown"],
    ["a folder in place of the settings",work => {
        rmSync(join(work,".git/config"));
        mkdirSync(join(work,".git/config"));
    },"unknown"],
    ["a file in place of the repository",work => {
        rmSync(join(work,".git"),{recursive:true});
        writeFileSync(join(work,".git"),"");
    },"unknown"],
    ["a repository that is gone",work => rmSync(work,{recursive:true}),"unknown"],
];
async function drops({repositories}: ReturnType<typeof client>, {project,job,copy}: Awaited<ReturnType<typeof made>>, end: string) {
    const seen = await repositories.inspect(project,copy);
    expect(seen).toMatchObject({missing:true,branchEnd:end,objections:[]});
    const request = {requestId:id(),project,copy,contents:seen.contents,deletesBranch:false};
    expect(await repositories.clean(request)).toEqual({removed:job.path,branch:end});
    const {folders,others} = await repositories.overview(project);
    expect([folders.length,others]).toEqual([1,[]]);
}
it.each([...damages,...unreadable])("drops a copy whose folder was deleted by hand in a repository with %s",async (_name,damage,end) => {
    const feature = client(), copy = await made(feature);
    rmSync(copy.job.path,{recursive:true});
    damage(copy.work);
    await drops(feature,copy,end);
});
it.each(unreadable)("drops it also if its removal had begun, with %s",async (_name,damage,end) => {
    const feature = client(), copy = await made(feature);
    breaking(`rm "$last/.git" "$last/a.txt"; exit 1`);
    expect((await refusal(copy.clean())).code).toBe("git-failed");
    breaking("true");
    rmSync(copy.job.path,{recursive:true});
    damage(copy.work);
    await drops(feature,copy,end);
});

/** What keeps a copy from being cleaned up while its folder is there. */
const obstacles: [name: string, spoil: (place: {work: string; path: string}) => void][] = [
    ["a damaged repository",({work}) => rmSync(join(work,".git/HEAD"))],
    ["a repository that is gone",({work}) => rmSync(join(work,".git"),{recursive:true})],
    ["another folder in its place",({path}) => {
        rmSync(path,{recursive:true});
        mkdirSync(path);
    }],
    ["changes",({path}) => writeFileSync(join(path,"new.txt"),"work")],
];
it.each(obstacles)("takes a copy off the list and touches nothing, with %s",async (_name,spoil) => {
    const feature = client(), {work,project,job,copy} = await made(feature), {repositories,projects} = feature;
    projects.disconnect(project,job.checkout);
    spoil({work,path:job.path});
    const before = [photograph(job.path),photograph(work,/^$/)];
    expect((await repositories.overview(project)).others.map(o => o.copy)).toEqual([copy]);
    writeFileSync(at("calls"),"");
    repositories.forget(project,copy);
    // An answer that was lost is asked for again.
    repositories.forget(project,copy);
    expect(calls().join("")).toBe("");
    expect([photograph(job.path),photograph(work,/^$/)]).toEqual(before);
    expect((await repositories.overview(project)).others).toEqual([]);
});

it("takes only a copy of this project off the list, and none that is still being prepared", async () => {
    const {repositories,projects} = client(), {project,copy} = await made(client());
    const foreign = projects.open(repository("foreign")).project.id;
    expect(() => repositories.forget(foreign,copy)).toThrow(expect.objectContaining({code:"not-ours"}));
    const wanted = {repository:repositories.list(project)[0].id,mode:"fork" as const,branch:"slow"};
    writeFileSync(at("slow-worktree"),"");
    rmSync(at("reached"),{force:true});
    const making = repositories.prepare({requestId:id(),project,repositories:[wanted]});
    await until(() => existsSync(at("reached")));
    const {others} = await repositories.overview(project), [{copy:planned}] = others;
    expect(() => repositories.forget(project,planned)).toThrow(expect.objectContaining({code:"unfinished"}));
    await making;
});

it.each(["repositories","Git"])("keeps a copy in the list while the %s panel removes it", async panel => {
    const feature = client(), {project,job,copy,clean} = await made(feature), {repositories,projects} = feature;
    projects.disconnect(project,job.checkout);
    breaking(`: > "${at("reached")}"; while [ ! -f "${at("go")}" ]; do sleep 0.1; done; rm "$last/.git" "$last/a.txt"; exit 1`);
    const removal = panel === "Git" ? gitPanel(feature).remove(job.path) : clean();
    const ended = refusal(removal);
    await until(() => existsSync(at("reached")));
    // Also a second window, which has a service of its own.
    for (const {repositories} of [feature,client()])
        expect(() => repositories.forget(project,copy)).toThrow(expect.objectContaining({code:"busy"}));
    writeFileSync(at("go"),"");
    await ended;
    // It broke off half way, so the record is needed to finish it.
    expect((await repositories.overview(project)).others).toMatchObject([{copy,state:"removing",missing:false}]);
    expect(repositories.forget(project,copy)).toEqual({left:"rest"});
    expect(repositories.forget(project,copy)).toEqual({});
});
it("keeps a copy in the list while its removal waits for its turn", async () => {
    const feature = client(), {work,project,job,copy,clean} = await made(feature), {removals} = nativeWorkingCopies(feature as never);
    let release: (() => void) | undefined;
    const held = guard(realpathSync(join(work,".git")),() => new Promise<void>(resolve => { release = resolve; }));
    await until(() => release !== undefined);
    const removal = clean();
    await until(() => removals.isRunning(job.path));
    expect(() => feature.repositories.forget(project,copy)).toThrow(expect.objectContaining({code:"busy"}));
    release!();
    await Promise.all([held,removal]);
    expect([existsSync(job.path),removals.isRunning(job.path)]).toEqual([false,false]);
});
it("keeps a copy in the list while Git goes on with its removal after the server ended", async () => {
    const feature = client(), {work,project,job,copy} = await made(feature), {repositories} = feature;
    const running = spawn("sleep",["60"],{stdio:"ignore"});
    try {
        // What a server that ended leaves behind. Only this record tells of the process.
        const name = "git-" + createHash("sha256").update(realpathSync(join(work,".git"))).digest("hex") + ".run.json";
        const record = {cwd:work,pid:running.pid,started:readStableProcessStart(running.pid!),removes:job.path};
        writeFileSync(join(featureDirectory("repositories"),name),JSON.stringify(record));
        expect(foldersBeingRemoved()).toEqual([job.path]);
        expect(() => repositories.forget(project,copy)).toThrow(expect.objectContaining({code:"busy"}));
    } finally { running.kill("SIGKILL"); }
    await until(() => !foldersBeingRemoved().length);
    expect(repositories.forget(project,copy)).toEqual({left:"folder"});
});

const locked: [name: string, path: string][] = [["repository",".git"],["settings",".git/config"]];
it.skipIf(process.platform === "win32").each(locked)("ends a begun removal although nobody may read the %s",async (_name,path) => {
    const feature = client(), copy = await made(feature), place = join(copy.work,path), {mode} = statSync(place);
    breaking(`rm "$last/.git" "$last/a.txt"; exit 1`);
    expect((await refusal(copy.clean())).code).toBe("git-failed");
    breaking("true");
    rmSync(copy.job.path,{recursive:true});
    chmodSync(place,0);
    try { await drops(feature,copy,"unknown"); }
    finally { chmodSync(place,mode); }
});
it.skipIf(process.platform === "win32").each(locked)("says that Git failed, and not CCC, if nobody may read the %s of a copy",async (_name,path) => {
    const {repositories} = client(), {work,project,copy} = await made(client()), place = join(work,path), {mode} = statSync(place);
    chmodSync(place,0);
    // An answer or a refusal of its own, never a raw error of the system.
    try { expect(await repositories.inspect(project,copy).then(seen => seen.branchEnd,error => error.code)).toMatch(/^(unknown|git-failed|not-readable)$/); }
    finally { chmodSync(place,mode); }
});

it("keeps the branch and says that its end is unknown if a ref breaks while a removal is broken off", async () => {
    const feature = client(), {work,project,job,copy} = await made(feature), tip = git(work,"rev-parse","task");
    breaking(`rm "$last/.git" "$last/a.txt"; exit 1`);
    const seen = await feature.repositories.inspect(project,copy), request = {project,copy,head:seen.head,contents:seen.contents,deletesBranch:true};
    expect(seen.branchEnd).toBe("deleted");
    expect((await refusal(feature.repositories.clean({...request,requestId:id()}))).code).toBe("git-failed");
    breaking("true");
    rmSync(job.path,{recursive:true});
    writeFileSync(join(work,".git/refs/heads/bad"),"1".repeat(40) + "\n");
    expect(await feature.repositories.inspect(project,copy)).toMatchObject({missing:true,branchEnd:"unknown",objections:[]});
    expect(await feature.repositories.clean({...request,requestId:id()})).toEqual({removed:job.path,branch:"unknown"});
    rmSync(join(work,".git/refs/heads/bad"));
    expect(git(work,"rev-parse","task")).toBe(tip);
});

it("removes and forgets nothing of a copy whose drive does not answer", async () => {
    const feature = client([],undefined,idle as never), {repositories,projects} = feature, {project,work,job,copy,clean,rest} = await made(feature), panel = gitPanel(feature);
    const before = rest(), seen = await repositories.inspect(project,copy), away = at("away");
    // The system says of every file there that it cannot be read.
    renameSync(job.path,away);
    const drive = vi.spyOn(drives,"isAway").mockImplementation(path => path === job.path);
    try {
        expect((await refusal(clean())).code).toBe("folder-away");
        expect((await refusal(repositories.clean({requestId:id(),project,copy,head:seen.head,contents:seen.contents}))).code).toBe("folder-away");
        const {folders} = await repositories.overview(project);
        expect(folders.find(f => f.checkout === job.checkout)).toMatchObject({state:"away",copy});
        expect((await panel.look(job.path)).preview.blocked).toMatchObject({code:"folder-away"});
        // Disconnected it is still no lost one.
        projects.disconnect(project,job.checkout);
        expect((await repositories.overview(project)).others).toMatchObject([{copy,missing:false,away:true}]);
        // Its drive is asked all the same.
        const include = vi.spyOn(drives,"include").mockImplementation(() => { /* only what is named counts here */ });
        try {
            watchCopies();
            expect(include.mock.calls[0][0]()).toMatchObject([{path:job.path}]);
        } finally { include.mockRestore(); }
    } finally { drive.mockRestore(); }
    renameSync(away,job.path);
    projects.connect(project,job.path);
    expect(rest()).toEqual(before);
    expect((await repositories.overview(project)).folders.find(f => f.path === job.path)).toMatchObject({state:"ready",copy});
    expect(git(work,"worktree","list").split("\n")).toHaveLength(2);
});
