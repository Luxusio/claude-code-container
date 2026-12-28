// A folder that is being taken from its project gets no new session, whoever removes it.
// Real Git, project files and features in a temporary HOME. Only the terminal owner is a stand-in.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRegistry, type Registry } from "../agent/application/registry.js";
import type { Outcome, Preview, References } from "../git/domain/model.js";
import { gitFeature } from "../git/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import type { Projects } from "../project/application/projects.js";
import type { LeavingFolder } from "../project/domain/index.js";
import { nativeRepositories } from "../repository/presentation/feature.js";
import { ServerError } from "../server/adapters/errors.js";
import { runningSessions } from "../server/adapters/session-folders.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import { createSessions, type Sessions } from "../server/composition/sessions.js";
import { sessionApi } from "../server/presentation/api.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import type { OwnerClient } from "../terminal/adapters/owner-client.js";
import type { SessionReferences } from "../terminal/domain/session.js";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

// Every case runs many real Git processes, which take long on a busy computer.
vi.setConfig({testTimeout:120000});

let box: GitSandbox, projects: Projects, sessions: Sessions, project: string, main: string;
let running: {id: string; project: string; requestId: string; state: string; refs: SessionReferences}[];
let agents: Registry | undefined;
/** Holds the terminal owner's answer to a start back. */
let slow: Promise<void> | undefined;

beforeEach(() => {
    box = gitSandbox();
    box.put("a","1\n");
    box.git("add","-A");
    box.git("commit","-qm","a");
    projects = nativeProjects();
    const opened = projects.open(box.root);
    project = opened.project.id;
    main = opened.checkout.id;
    running = [];
    slow = agents = undefined;
    const owner = {leftovers:() => [],call:async (method: string, request: typeof running[number]) => {
        if (method === "list") return {sessions:structuredClone(running.filter(s => s.project === request.project))};
        await slow;
        const session = {...request,state:"running",title:"Shell"};
        running.push(session);
        return session;
    }} as unknown as OwnerClient;
    sessions = createSessions({projects,owner,entry:"/ccc.js",hosted:() => agents && {coordinator:{registry:agents}} as never,host:async () => { throw new Error("no agents here"); }});
});
afterEach(() => box.close());

const start = (checkout: string, folder?: string, of = project, checkouts?: string[]) =>
    sessions.start({project:of,checkout,checkouts,folder,environment:"local",runtime:"shell",origin:"user",
        client:randomUUID(),cols:80,rows:24,requestId:randomUUID()});
const context = () => ({projects,sessions,events:createEvents(Date.now,vi.fn()),operations:nativeOperations(),services:{},origin:() => "",report() {},
    holdFolder:sessions.holdFolder}) as unknown as FeatureContext;
const connected = () => projects.list()[0].checkouts.map(c => c.id);
function worktree(name: string, path = join(box.home,name)) {
    execFileSync("git",["worktree","add","-q","-b",name,path],{cwd:box.root});
    return path;
}
function copyOf(name: string) {
    const path = worktree(name);
    return {path,checkout:projects.connect(project,path).checkouts.find(c => c.path === path)!.id};
}
function gitPanel(outside = async () => 0) {
    const {actions} = gitFeature(outside)(context());
    return async <T>(name: string, params: object = {}) => {
        const {input,run} = actions![name];
        return await run(input.parse({project,checkout:main,...params}) as never) as T;
    };
}
/** What the Git panel shows of a working copy and of its removal, and what a removal answers. */
async function look(path: string) {
    const call = gitPanel(), {worktrees} = await call<References>("gitReferences");
    const found = worktrees.find(w => w.path === path)!, request = {kind:"worktree-remove",worktree:found.id};
    const {ids,blocked} = await call<Preview>("gitPreview",{request});
    const answer = blocked ? await code(call("gitRun",{request,seen:ids,requestId:randomUUID()})) : "possible";
    return {sessions:found.sessions.length,blocked:blocked?.code,answer};
}
/** What the Git panel asks before it removes a working copy. */
async function question(path: string) {
    const call = gitPanel(), {worktrees} = await call<References>("gitReferences");
    const request = {kind:"worktree-remove",worktree:worktrees.find(w => w.path === path)!.id};
    return (await call<Preview>("gitPreview",{request})).confirm;
}
/** Removes a working copy in the Git panel. `meanwhile` runs once, after CCC has looked at the sessions. */
async function removal(path: string, meanwhile: () => Promise<unknown>) {
    let confirmed = false;
    const call = gitPanel(async () => {
        if (!confirmed) return 0;
        confirmed = false;
        await meanwhile();
        return 0;
    });
    const {worktrees} = await call<References>("gitReferences");
    const request = {kind:"worktree-remove",worktree:worktrees.find(w => w.path === path)!.id,ignored:true};
    const {ids} = await call<Preview>("gitPreview",{request});
    confirmed = true;
    return () => call("gitRun",{request,seen:ids,requestId:randomUUID()});
}

it("keeps a working copy whose session started while the Git panel was removing it", async () => {
    const {path,checkout} = copyOf("one");
    const remove = await removal(path,() => start(checkout));
    expect(await code(remove())).toBe("sessions");
    expect([existsSync(path),connected().includes(checkout)]).toEqual([true,true]);

    // The start is still on its way when Git would remove the folder.
    running = [];
    let go!: () => void, opening: Promise<unknown> | undefined;
    slow = new Promise<void>(done => { go = done; });
    const again = await removal(path,async () => {
        opening = start(checkout);
        await vi.waitFor(() => expect(sessions.isStarting(project,checkout)).toBe(true));
    });
    expect(await code(again())).toBe("in-use");
    go();
    await opening;
    expect([existsSync(path),connected().includes(checkout)]).toEqual([true,true]);

    running = [];
    await (await removal(path,async () => undefined))();
    expect([existsSync(path),connected()]).toEqual([false,[main]]);
});

it("keeps a working copy whose session started while the repositories panel was removing it", async () => {
    let meanwhile = async (): Promise<unknown> => undefined;
    const repositories = nativeRepositories(context(),async () => { await meanwhile(); return 0; });
    const [{id}] = repositories.list(project);
    const {checkouts:[made]} = await repositories.prepare({requestId:randomUUID(),project,repositories:[{repository:id,mode:"fork"}]});
    const {copy} = (await repositories.overview(project)).folders.find(f => f.checkout === made.checkout)! as {copy: string};
    const clean = () => repositories.clean({requestId:randomUUID(),project,copy,head:made.base});
    let refused: string | undefined;
    meanwhile = async () => { refused ??= await code(start(made.checkout)); };
    await clean();
    expect(refused).toBe("in-use");
    expect([existsSync(made.path),connected(),running]).toEqual([false,[main],[]]);
});

it("starts nothing in a folder while the page disconnects it, and again after a refusal", async () => {
    const {checkout} = copyOf("one");
    let refused: string | undefined;
    const feature: Feature = {async beforeDisconnect() {
        refused = await code(start(checkout));
        throw new Error("still needed");
    }};
    const handle = sessionApi({projects,owner:undefined as never,sessions,events:createEvents(Date.now,vi.fn()),
        features:[feature],changed:async () => undefined});
    await handle({action:"checkoutDisconnect",project,checkout});
    expect(refused).toBe("in-use");
    expect(connected()).toContain(checkout);
    // Other folders are not affected, and a refused removal leaves nothing behind.
    const release = sessions.hold(project,checkout);
    expect(await code(start(main))).toBe("done");
    release();
    expect(await code(start(checkout))).toBe("done");
});

it("keeps a working copy in the Git panel while a folder below it is connected or used", async () => {
    box.put("packages/app/index.js","1\n");
    box.git("add","-A");
    box.git("commit","-qm","app");
    const path = worktree("one"), app = join(path,"packages/app");
    const {id} = projects.connect(project,app).checkouts.find(c => c.path === app)!;
    await start(id);
    expect(await look(path)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    running = [];
    expect(await look(path)).toEqual({sessions:0,blocked:"nested",answer:"nested"});
    projects.disconnect(project,id);

    // Connected again, or used from another project, while Git would remove it.
    const connects = await removal(path,async () => projects.connect(project,app));
    expect(await code(connects())).toBe("nested");
    projects.disconnect(project,connected().find(c => c !== main)!);
    const outer = projects.open(box.home), starts = await removal(path,() => start(outer.checkout.id,"one/packages",outer.project.id));
    expect(await code(starts())).toBe("sessions");
    expect(existsSync(app)).toBe(true);
    running = [];
    expect(await look(path)).toEqual({sessions:0,blocked:undefined,answer:"possible"});
});

it.each([true,false])("keeps a working copy whose session was started from the folder around it, connected: %s", async known => {
    writeFileSync(join(box.root,".git/info/exclude"),".claude/\n");
    const folder = ".claude/worktrees/one", path = worktree("one",join(box.root,folder));
    if (known) projects.connect(project,path);
    await start(main,folder);
    expect(await look(path)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    // A session of the inner copy alone is not one of the outer copy, but goes away with it.
    running = [];
    const outer = worktree("outer"), inner = worktree("inner",join(outer,".claude/inner"));
    const around = projects.open(box.home);
    await start(around.checkout.id,"outer/.claude/inner",around.project.id);
    expect(await look(inner)).toMatchObject({sessions:1,blocked:"sessions"});
    expect(await look(outer)).toEqual({sessions:0,blocked:"sessions",answer:"sessions"});
    // Nothing starts there while the folder is held, and other folders are not affected.
    running = [];
    const release = sessions.holdFolder(path);
    expect(await code(start(main,folder))).toBe("in-use");
    expect(await code(start(main))).toBe("done");
    release();
    expect(await code(start(main,folder))).toBe("done");
});

it("keeps a working copy of the repositories panel that a session of the folder around it uses", async () => {
    const repositories = nativeRepositories(context(),async () => 0);
    const [{id}] = repositories.list(project);
    const {checkouts:[made]} = await repositories.prepare({requestId:randomUUID(),project,repositories:[{repository:id,mode:"fork"}]});
    const {copy} = (await repositories.overview(project)).folders.find(f => f.checkout === made.checkout)! as {copy: string};
    const around = projects.open(box.home);
    mkdirSync(join(box.home,"other"));
    await start(around.checkout.id,"other",around.project.id);
    expect((await repositories.inspect(project,copy)).sessions).toBe(0);
    await start(around.checkout.id,relative(box.home,made.path),around.project.id);
    expect((await repositories.inspect(project,copy)).sessions).toBe(1);
    expect(await code(repositories.clean({requestId:randomUUID(),project,copy,head:made.base}))).toBe("in-use");
    expect(existsSync(made.path)).toBe(true);
});

/** A copy that the repositories panel made, and that panel. */
async function made() {
    const repositories = nativeRepositories(context(),async () => 0), [{id}] = repositories.list(project);
    const {checkouts:[item]} = await repositories.prepare({requestId:randomUUID(),project,repositories:[{repository:id,mode:"fork"}]});
    const {copy} = (await repositories.overview(project)).folders.find(f => f.checkout === item.checkout)! as {copy: string};
    const clean = () => repositories.clean({requestId:randomUUID(),project,copy,head:item.base});
    return {...item,repositories,copy,clean};
}

it("keeps a copy that the user moved and connected again while a session works in it, and removes it there afterwards", async () => {
    const {path,checkout,repositories,copy,clean} = await made(), moved = join(box.home,"moved");
    execFileSync("git",["worktree","move",path,moved],{cwd:box.root});
    projects.connect(project,moved);
    expect(connected()).toEqual([main,checkout]);
    await start(checkout);
    expect(await repositories.inspect(project,copy)).toMatchObject({path:moved,missing:false,sessions:1,objections:[{code:"in-use"}]});
    expect(await code(clean())).toBe("in-use");
    expect([existsSync(moved),connected()]).toEqual([true,[main,checkout]]);
    running = [];
    // Nothing starts at the new place either while it is removed.
    const release = sessions.holdFolder(moved);
    expect(await code(start(checkout))).toBe("in-use");
    release();
    expect(await code(clean())).toBe("done");
    expect([existsSync(moved),connected()]).toEqual([false,[main]]);
});

it("leaves a folder of the user alone that took the connection of a copy", async () => {
    const {path,checkout,repositories,copy,clean} = await made(), own = worktree("own");
    projects.relink(project,checkout,own);
    await start(checkout);
    expect((await repositories.overview(project)).folders.find(f => f.checkout === checkout)).toMatchObject({path:own,copy:undefined,sessions:1});
    expect(await repositories.inspect(project,copy)).toMatchObject({path,sessions:0,objections:[]});
    expect(await code(clean())).toBe("done");
    expect([existsSync(path),existsSync(own),connected()]).toEqual([false,true,[main,checkout]]);
});

it("counts a session that names a copy whose connection is gone", async () => {
    const {path,checkout,clean} = await made();
    await start(checkout);
    projects.disconnect(project,checkout);
    expect(await code(clean())).toBe("in-use");
    expect(existsSync(path)).toBe(true);
});

it("keeps another worktree or a new ignored file that appears in a copy after the last look of the Git panel", async () => {
    writeFileSync(join(box.root,".git/info/exclude"),".claude/\n.env\n");
    const path = worktree("outer"), inner = join(path,".claude/worktrees/inner");
    const adds = await removal(path,async () => {
        worktree("inner",inner);
        writeFileSync(join(inner,"work.txt"),"mine");
    });
    expect(await code(adds())).toBe("nested");
    expect(existsSync(join(inner,"work.txt"))).toBe(true);
    expect(await look(path)).toEqual({sessions:0,blocked:"nested",answer:"nested"});
    execFileSync("git",["worktree","remove","--force",inner],{cwd:box.root});

    const writes = await removal(path,async () => writeFileSync(join(path,".env"),"KEY"));
    expect(await code(writes())).toBe("changed");
    expect(existsSync(join(path,".env"))).toBe(true);
});

it.each([false,true])("says how the only folder of a project inside a copy is released, archived: %s", async archived => {
    box.put("packages/app/index.js","1\n");
    box.git("add","-A");
    box.git("commit","-qm","app");
    const {path,repositories,copy} = await made(), app = join(path,"packages/app"), inner = projects.open(app).project;
    projects.rename(inner.id,"Inner");
    projects.archive(inner.id,archived);
    const call = gitPanel(), {worktrees} = await call<References>("gitReferences");
    const request = {kind:"worktree-remove",worktree:worktrees.find(w => w.path === path)!.id};
    const {blocked} = await call<Preview>("gitPreview",{request});
    expect(blocked?.code).toBe("nested");
    expect(blocked?.message).toContain(app);
    expect(blocked?.message).toContain("프로젝트 Inner에는 이 안의 폴더만 있으니, "
        + (archived ? "보관한 이 프로젝트를 복원하고 " : "") + "다른 폴더를 먼저 연결");
    // Both panels say the same.
    expect(await repositories.inspect(project,copy)).toMatchObject({release:blocked!.message,objections:[{code:"nested"}]});

    // What it says works.
    if (archived) projects.archive(inner.id,false);
    mkdirSync(join(box.home,"other"));
    projects.connect(inner.id,join(box.home,"other"));
    projects.disconnect(inner.id,inner.checkouts[0].id);
    expect(await look(path)).toEqual({sessions:0,blocked:undefined,answer:"possible"});
});

/** A connected worktree whose folder the user or an agent moves without telling CCC. */
const move = (from: string, to: string) => execFileSync("git",["worktree","move",from,to],{cwd:box.root});

it("keeps a worktree that was moved but not connected again while a session works in it", async () => {
    const {path,checkout} = copyOf("one"), moved = join(box.home,"moved");
    await start(checkout);
    move(path,moved);
    expect(await look(moved)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    // Another worktree at the old place is not the folder of that session, and its removal leaves the connection alone.
    worktree("two",path);
    expect(await look(path)).toEqual({sessions:0,blocked:undefined,answer:"possible"});
    await (await removal(path,async () => undefined))();
    expect([existsSync(path),existsSync(moved),connected()]).toEqual([false,true,[main,checkout]]);
    expect(await look(moved)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    // Without the session it can be removed, and its connection goes with it.
    running = [];
    await (await removal(moved,async () => undefined))();
    expect([existsSync(moved),connected()]).toEqual([false,[main]]);
});

it("finds the connected folders inside of a worktree that was moved", async () => {
    box.put("packages/app/index.js","1\n");
    box.git("add","-A");
    box.git("commit","-qm","app");
    writeFileSync(join(box.root,".git/info/exclude"),".claude/\n");
    const path = worktree("one"), app = join(path,"packages/app"), moved = join(box.home,"moved");
    const {id} = projects.connect(project,app).checkouts.find(c => c.path === app)!;
    await start(id);
    move(path,moved);
    expect(await look(moved)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    running = [];
    const call = gitPanel(), {worktrees} = await call<References>("gitReferences");
    const {blocked} = await call<Preview>("gitPreview",{request:{kind:"worktree-remove",worktree:worktrees.find(w => w.path === moved)!.id}});
    expect(blocked).toMatchObject({code:"nested",message:expect.stringContaining(join(moved,"packages/app") + " (프로젝트에는 옮기기 전 위치 " + app + ")")});
    projects.disconnect(project,id);

    // A worktree that was moved into another one, under a new name.
    const {path:two,checkout} = copyOf("two"), inner = join(moved,".claude/inner");
    await start(checkout);
    mkdirSync(join(moved,".claude"));
    move(two,inner);
    expect(await look(inner)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    expect(await look(moved)).toEqual({sessions:0,blocked:"sessions",answer:"sessions"});
});

const places = ["not connected again","connected again","relinked","moved and connected twice"];
it.each(places)("asks for what uses a moved worktree under its old path, %s", async state => {
    const {path,checkout} = copyOf("one"), moved = join(box.home,"moved"), between = join(box.home,"between");
    if (state === "moved and connected twice") {
        move(path,between);
        projects.connect(project,between);
        move(between,moved);
    } else move(path,moved);
    if (state === "relinked") projects.relink(project,checkout,moved);
    else if (state !== "not connected again") projects.connect(project,moved);
    const earlier = state === "moved and connected twice" ? [path,between] : [path];
    const asked: string[] = [], needed: string[] = [];
    const {actions} = gitFeature(async folder => { asked.push(folder); return folder === path ? 1 : 0; })({...context(),
        beforeRemove:async ({path,earlier}: LeavingFolder) => { needed.push(path,...earlier); }} as FeatureContext);
    const call = async <T>(name: string, params: object = {}) => {
        const {input,run} = actions![name];
        return await run(input.parse({project,checkout:main,...params}) as never) as T;
    };
    const {worktrees} = await call<References>("gitReferences");
    const {blocked} = await call<Preview>("gitPreview",{request:{kind:"worktree-remove",worktree:worktrees.find(w => w.path === moved)!.id}});
    expect(blocked?.code).toBe("in-use");
    expect(asked).toEqual([moved,...earlier]);
    expect(needed).toEqual([moved,...earlier]);
});

it("says once that a project with several folders has all of them inside a copy", async () => {
    for (const name of ["app","lib"]) box.put("packages/" + name + "/index.js","1\n");
    box.git("add","-A");
    box.git("commit","-qm","packages");
    const {path,repositories,copy} = await made(), [app,lib] = ["app","lib"].map(name => join(path,"packages",name));
    const inner = projects.open(app).project;
    projects.rename(inner.id,"Inner");
    projects.connect(inner.id,lib);
    const release = async () => (await repositories.inspect(project,copy)).release;
    const text = await release();
    expect(text).toContain(app + ", " + lib);
    expect(text!.split("프로젝트 Inner에는 이 안의 폴더만 있으니, 다른 폴더를 먼저 연결")).toHaveLength(2);
    const call = gitPanel(), {worktrees} = await call<References>("gitReferences");
    const {blocked} = await call<Preview>("gitPreview",{request:{kind:"worktree-remove",worktree:worktrees.find(w => w.path === path)!.id}});
    expect(blocked).toMatchObject({code:"nested",message:text});

    // With a folder elsewhere both can be disconnected, and nothing more is said about the project.
    mkdirSync(join(box.home,"other"));
    projects.connect(inner.id,join(box.home,"other"));
    expect(await release()).not.toContain("Inner");
    for (const {id,path:at} of projects.list().find(p => p.id === inner.id)!.checkouts) if (at.startsWith(path)) projects.disconnect(inner.id,id);
    expect(await look(path)).toEqual({sessions:0,blocked:undefined,answer:"possible"});
});

it.each(["the same project","another project"])("keeps a moved worktree whose session was started from the folder around it, connected to %s", async owner => {
    writeFileSync(join(box.root,".git/info/exclude"),".claude/\n");
    const folder = ".claude/worktrees/one", path = worktree("one",join(box.root,folder)), moved = join(box.home,"moved");
    mkdirSync(join(path,"sub"));
    if (owner === "the same project") projects.connect(project,path);
    else {
        mkdirSync(join(box.home,"other"));
        projects.connect(projects.open(path).project.id,join(box.home,"other"));
    }
    await start(main,folder + "/sub");
    move(path,moved);
    expect(await look(moved)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    // Another worktree at the old place is not the folder of that session.
    worktree("two",path);
    mkdirSync(join(path,"sub"));
    expect(await look(path)).toEqual({sessions:0,blocked:undefined,answer:"possible"});
    expect(await look(moved)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    // Of a session of an earlier version only the path is known. It may have begun before or after that.
    delete running[0].refs.startFolder;
    expect(await look(path)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    expect((await question(moved))?.message).toContain("Shell (프로젝트 ");
    running = [];
    expect(await question(moved)).toBeUndefined();
    await (await removal(moved,async () => undefined))();
    expect(existsSync(moved)).toBe(false);
});

it("keeps a worktree that was moved out of a main folder that was renamed and connected again, while a session works in it", async () => {
    writeFileSync(join(box.root,".git/info/exclude"),".claude/\n");
    const folder = ".claude/worktrees/one", path = worktree("one",join(box.root,folder));
    projects.connect(project,path);
    await start(main,folder);
    const renamed = join(box.home,"renamed"), moved = join(box.home,"moved");
    renameSync(box.root,renamed);
    const git = (...args: string[]) => execFileSync("git",args,{cwd:renamed,stdio:"ignore"});
    git("worktree","repair",join(renamed,folder));
    projects.connect(project,renamed);
    expect(await look(join(renamed,folder))).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    git("worktree","move",join(renamed,folder),moved);
    expect(await look(moved)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    running = [];
    expect(await look(moved)).toEqual({sessions:0,blocked:undefined,answer:"possible"});
});

it("keeps a moved worktree with a session after its new place was connected, and after it was moved once more", async () => {
    writeFileSync(join(box.root,".git/info/exclude"),".claude/\n");
    const folder = ".claude/worktrees/one", path = worktree("one",join(box.root,folder)), moved = join(box.home,"moved"), last = join(box.home,"last");
    projects.connect(project,path);
    await start(main,folder);
    move(path,moved);
    expect(await look(moved)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    // As "프로젝트에 연결" in the Git panel does.
    const call = gitPanel(), {worktrees} = await call<References>("gitReferences");
    const request = {kind:"worktree-connect",worktree:worktrees.find(w => w.path === moved)!.id};
    const {ids} = await call<Preview>("gitPreview",{request});
    await call("gitRun",{request,seen:ids,requestId:randomUUID()});
    expect(projects.list()[0].checkouts.map(c => c.path)).toEqual([box.root,moved]);
    expect(await look(moved)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    move(moved,last);
    expect(await look(last)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    running = [];
    expect(await look(last)).toEqual({sessions:0,blocked:undefined,answer:"possible"});
});

it.each(["was never connected","is connected no more","leads to another folder now"])("keeps a moved worktree with a session if its folder %s", async state => {
    writeFileSync(join(box.root,".git/info/exclude"),".claude/\n");
    const folder = ".claude/worktrees/one", path = worktree("one",join(box.root,folder)), moved = join(box.home,"moved");
    if (state === "was never connected") await start(main,folder);
    else {
        const {id} = projects.connect(project,path).checkouts.find(c => c.path === path)!;
        await start(id);
        if (state === "is connected no more") projects.disconnect(project,id);
        else projects.relink(project,id,worktree("own"));
    }
    expect(await look(path)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    move(path,moved);
    expect(await look(moved)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    running = [];
    expect(await look(moved)).toEqual({sessions:0,blocked:undefined,answer:"possible"});
});

it.each([false,true])("keeps a worktree whose session was started from a connected folder around it that was renamed, connected: %s", async known => {
    const outer = join(box.home,"ws"), renamed = join(box.home,"ws2"), path = join(outer,"one"), now = join(renamed,"one");
    mkdirSync(outer);
    worktree("one",path);
    const around = projects.open(outer);
    if (known) projects.connect(project,path);
    await start(around.checkout.id,"one",around.project.id);
    renameSync(outer,renamed);
    execFileSync("git",["worktree","repair",now],{cwd:box.root,stdio:"ignore"});
    expect(await look(now)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
    running = [];
    expect(await look(now)).toEqual({sessions:0,blocked:undefined,answer:"possible"});
});

it("keeps the connection of an earlier folder at the same path, says so, and still asks what needs it", async () => {
    const {path,checkout} = copyOf("one");
    execFileSync("git",["worktree","remove",path],{cwd:box.root});
    execFileSync("git",["worktree","add","-q",path,"one"],{cwd:box.root});
    // The new folder must differ from the removed one for this case.
    expect(projects.list()[0].checkouts.find(c => c.id === checkout)?.state).toBe("replaced");
    let running = true;
    const {actions} = gitFeature(async () => 0)({...context(),async beforeRemove(folder: LeavingFolder) {
        if (running && folder.path === path) throw new ServerError("environment-running","Stop it.");
    }} as FeatureContext);
    const call = async <T>(name: string, params: object) => {
        const {input,run} = actions![name];
        return await run(input.parse({project,checkout:main,...params}) as never) as T;
    };
    const {worktrees} = await call<References>("gitReferences",{});
    const request = {kind:"worktree-remove",worktree:worktrees.find(w => w.path === path)!.id};
    expect((await call<Preview>("gitPreview",{request})).blocked?.code).toBe("environment-running");
    running = false;
    const {ids} = await call<Preview>("gitPreview",{request});
    const outcome = await call<Outcome>("gitRun",{request,seen:ids,requestId:randomUUID()});
    expect(outcome).toMatchObject({state:"done",note:expect.stringContaining("다른 폴더의 연결이 남아 있습니다")});
    expect([existsSync(path),connected()]).toEqual([false,[main,checkout]]);
});

it.each(["added again","deleted","renamed"])("asks about a session in every worktree if the subfolder it was started in was %s", async change => {
    box.put("packages/app/index.js","1\n");
    box.git("add","-A");
    box.git("commit","-qm","app");
    writeFileSync(join(box.root,".git/info/exclude"),".claude/\n");
    const folder = ".claude/worktrees/one", path = worktree("one",join(box.root,folder)), app = join(path,"packages/app");
    const moved = join(box.home,"moved"), other = worktree("other");
    projects.connect(project,path);
    await start(main,folder + "/packages/app");
    // While its start folder is known, no other folder asks about it.
    expect([(await look(path)).blocked,await question(other)]).toEqual(["sessions",undefined]);
    renameSync(app,join(path,"packages/old"));
    if (change !== "renamed") rmSync(join(path,"packages/old"),{recursive:true});
    if (change === "added again") execFileSync("git",["checkout","--","."],{cwd:path});
    else execFileSync("git",["add","-A"],{cwd:path});
    if (change !== "added again") execFileSync("git",["commit","-qm","change"],{cwd:path});
    move(path,moved);
    projects.connect(project,moved);
    for (const place of [moved,other]) expect(await question(place)).toMatchObject({field:"ignored",message:expect.stringContaining("Shell (프로젝트 ")});

    // Nothing is removed without the answer, or if another such session came after it.
    const call = gitPanel(), {worktrees} = await call<References>("gitReferences");
    const request = {kind:"worktree-remove",worktree:worktrees.find(w => w.path === moved)!.id};
    const {ids} = await call<Preview>("gitPreview",{request});
    expect(await code(call("gitRun",{request,seen:ids,requestId:randomUUID()}))).toBe("confirm");
    const late = await removal(moved,async () => { running.push({...running[0],id:randomUUID()}); });
    expect(await code(late())).toBe("changed");
    expect(existsSync(moved)).toBe(true);
    await (await removal(moved,async () => undefined))();
    expect(existsSync(moved)).toBe(false);
});

it("shows an agent of the user's own terminal where it was opened, and in no folder if it did not say it", async () => {
    const path = worktree("one"), {id:checkout} = projects.connect(project,path).checkouts.at(-1)!;
    agents = createRegistry({id:randomUUID,now:Date.now,notify() {},launch:() => () => undefined,changed() {}} as never);
    const id = agents.open("claude",undefined,"docker",undefined,{checkout,profile:"default"},{origin:"user"});
    const used = async () => (await runningSessions(projects,sessions,[])).map(({id:session,folders,unlocated}) => ({session,folders,unlocated}));
    expect(await used()).toEqual([{session:id,folders:[path],unlocated:false}]);
    // A client of an earlier version.
    const older = agents.open("claude",undefined,"docker",undefined,{},{origin:"user"});
    expect((await used()).find(s => s.session === older)).toEqual({session:older,folders:[],unlocated:true});
});

it("asks about such a session also before it forgets a worktree whose folder is gone", async () => {
    const path = worktree("one");
    mkdirSync(join(path,"sub"));
    const around = projects.open(box.home);
    await start(around.checkout.id,"one/sub",around.project.id);
    // Moved without Git, to a place that CCC does not know.
    mkdirSync(join(box.home,"far"));
    renameSync(path,join(box.home,"far/one"));
    projects.relink(around.project.id,around.checkout.id,join(box.home,"far"));
    const asked = await question(path);
    expect(asked).toMatchObject({field:"missing",message:expect.stringContaining("작업 폴더를 찾을 수 없는 세션")});
});

it("asks about such a session in the repositories panel, and removes nothing before the answer", async () => {
    const {path,repositories,copy} = await made(), info = () => repositories.inspect(project,copy);
    expect((await info()).unlocated).toEqual([]);
    mkdirSync(join(box.home,"gone"));
    const around = projects.open(box.home);
    await start(around.checkout.id,"gone",around.project.id);
    rmSync(join(box.home,"gone"),{recursive:true});
    const {head,contents,unlocated,objections} = await info();
    expect([unlocated,objections]).toEqual([[{title:"Shell",project:around.project.name}],[]]);
    const clean = (agreed: object) => repositories.clean({requestId:randomUUID(),project,copy,head,...agreed});
    expect(await code(clean({}))).toBe("changed");
    expect(existsSync(path)).toBe(true);
    expect(await code(clean({contents}))).toBe("done");
    expect(existsSync(path)).toBe(false);
});

it.each(["was connected at its new place","leads to another folder now","leads to another worktree at the old path","is connected no more"])(
    "keeps a moved worktree that a session has as a further folder if its connection %s", async state => {
        const {path,checkout} = copyOf("one"), moved = join(box.home,"moved"), other = worktree("other");
        await start(main,undefined,project,[checkout]);
        expect(await look(path)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
        move(path,moved);
        if (state === "was connected at its new place") projects.connect(project,moved);
        if (state === "leads to another folder now") projects.relink(project,checkout,worktree("own"));
        if (state === "leads to another worktree at the old path") projects.connect(project,worktree("two",path));
        if (state === "is connected no more") projects.disconnect(project,checkout);
        expect(await look(moved)).toEqual({sessions:1,blocked:"sessions",answer:"sessions"});
        // Every folder of the session is known, so the others are not asked about.
        expect(await question(other)).toBeUndefined();
        running = [];
        expect(await look(moved)).toEqual({sessions:0,blocked:undefined,answer:"possible"});
    });

it.each(["is gone","was not recorded by an earlier version"])("asks about a session in every worktree if a further folder of it %s", async state => {
    const {path,checkout} = copyOf("one"), other = worktree("other");
    await start(main,undefined,project,[checkout]);
    expect(await question(other)).toBeUndefined();
    if (state === "is gone") rmSync(path,{recursive:true});
    else delete running[0].refs.otherFolders;
    expect(await question(other)).toMatchObject({field:"ignored",message:expect.stringContaining("Shell (프로젝트 ")});
});
