// A folder that is being taken from its project gets no new session, whoever removes it.
// Real Git, project files and features in a temporary HOME. Only the terminal owner is a stand-in.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Preview, References } from "../git/domain/model.js";
import { gitFeature } from "../git/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import type { Projects } from "../project/application/projects.js";
import { nativeRepositories } from "../repository/presentation/feature.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import { createSessions, type Sessions, type StartSession } from "../server/composition/sessions.js";
import { sessionApi } from "../server/presentation/api.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import type { OwnerClient } from "../terminal/adapters/owner-client.js";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

let box: GitSandbox, projects: Projects, sessions: Sessions, project: string, main: string;
let running: {id: string; requestId: string; state: string; refs: StartSession}[];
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
    slow = undefined;
    const owner = {leftovers:() => [],call:async (method: string, request: typeof running[number]) => {
        if (method === "list") return {sessions:structuredClone(running)};
        await slow;
        const session = {...request,project,state:"running",title:"Shell"};
        running.push(session);
        return session;
    }} as unknown as OwnerClient;
    sessions = createSessions({projects,owner,entry:"/ccc.js",hosted:() => undefined,host:async () => { throw new Error("no agents here"); }});
});
afterEach(() => box.close());

const start = (checkout: string, folder?: string, of = project) => sessions.start({project:of,checkout,folder,environment:"local",runtime:"shell",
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
/** Removes a working copy in the Git panel. `meanwhile` runs after CCC has looked at the sessions. */
async function removal(path: string, meanwhile: () => Promise<unknown>) {
    let confirmed = false;
    const call = gitPanel(async () => { if (confirmed) await meanwhile(); return 0; });
    const {worktrees} = await call<References>("gitReferences");
    const request = {kind:"worktree-remove",worktree:worktrees.find(w => w.path === path)!.id};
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
