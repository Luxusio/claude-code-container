import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Coordinator } from "../agent/adapters/server.js";
import { _resetRuntimeCacheForTest, _setRuntimeInfoForTest } from "../container-runtime.js";
import { getContainerName } from "../docker.js";
import { operationStore } from "../environment/adapters/state.js";
import { environmentFeature } from "../environment/presentation/feature.js";
import { gitFeature } from "../git/presentation/feature.js";
import type { LeavingFolder } from "../project/domain/index.js";
import { nativeFolders } from "../project/adapters/folders.js";
import { nativeProjects } from "../project/composition/native.js";
import { createRepositoryFeature } from "../repository/presentation/feature.js";
import { ServerError } from "../server/adapters/errors.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import { createSessions } from "../server/composition/sessions.js";
import { sessionApi } from "../server/presentation/api.js";
import { askBeforeDisconnect, type Feature, type FeatureContext } from "../server/presentation/feature.js";
import type { OwnerClient } from "../terminal/adapters/owner-client.js";
import { commandLimit, startsManyProcesses } from "./helpers/limits.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// The thread that asks Docker is built code. This computer has none for these tests.
vi.mock("../server/adapters/containers.js",async original => ({...await original<typeof import("../server/adapters/containers.js")>(),
    containerEngine:async () => { throw new ServerError("engine-missing","Docker is not installed."); }}));

startsManyProcesses();

const id = "a".repeat(64);
let home: string, features: Feature[] = [];
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("CCC_DOCKER_SOCKET","");
    // Never asks the Docker of this computer.
    vi.stubEnv("DOCKER_HOST","unix:///nonexistent");
    vi.stubEnv("GIT_CONFIG_GLOBAL",join(home,"gitconfig"));
    vi.stubEnv("GIT_CONFIG_NOSYSTEM","1");
    writeFileSync(join(home,"gitconfig"),"[user]\nname=t\nemail=t@example.org\n[init]\ndefaultBranch=main\n");
    writeFileSync(join(home,"worker.mjs"),`import {appendFileSync,readFileSync} from "node:fs";appendFileSync(${JSON.stringify(join(home,"asked"))},process.argv.slice(2).join(" ")+"\\n");console.log(readFileSync(${JSON.stringify(join(home,"container.json"))},"utf8"));`);
    container({state:"none",claims:[]});
});
afterEach(() => {
    for (const feature of features.splice(0)) void feature.stop?.();
    vi.unstubAllEnvs();
    // A feature that was stopped can still write its last file.
    rmSync(home,{recursive:true,force:true,maxRetries:10,retryDelay:100});
});
const container = (value: object) => writeFileSync(join(home,"container.json"),JSON.stringify(value));
const git = (cwd: string, ...args: string[]) => execFileSync("git",args,{cwd,timeout:commandLimit,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
function repository(name: string) {
    const path = join(home,name);
    mkdirSync(path);
    git(path,"init","-q");
    writeFileSync(join(path,"a.txt"),"a");
    git(path,"add",".");
    git(path,"commit","-qm","first");
    return path;
}
/** The real environment, repository and Git features together, connected as in the server. The container is a stand-in. */
function server(open: object[] = []) {
    const projects = nativeProjects(), events = createEvents(Date.now,vi.fn()), made: Feature[] = [];
    const sessions = {list:async () => ({sessions:open})};
    const context = {projects,sessions,events,operations:nativeOperations(),services:{},origin:() => "",report:vi.fn(),
        beforeRemove:(folder: LeavingFolder) => askBeforeDisconnect(made,folder)} as unknown as FeatureContext;
    made.push(...[createRepositoryFeature,gitFeature(async () => 0),environmentFeature({command:process.execPath,args:[join(home,"worker.mjs")]})].map(create => create(context)));
    features.push(...made);
    const api = sessionApi({projects,sessions,events,features:made,changed:async () => undefined} as unknown as Parameters<typeof sessionApi>[0]);
    return {projects,services:context.services,async ask(action: string, params: object = {}) {
        const {status,body} = await api({action,...params});
        return status === 200 ? body as Record<string,any> : {refused:(body as {code: string}).code,...(body as object)} as Record<string,any>;
    }};
}
/** The page once prepared a container here, and it keeps running. */
function keep(project: string, checkout: string, root: string) {
    operationStore().update(all => { all.push({id:randomUUID(),container:getContainerName(root),project,checkout,profile:"default",root,action:"prepare",state:"done",phase:"setup",at:1,updated:1}); });
    container({state:"running",id,kept:true,claims:[]});
}

it("neither cleaning a working copy nor removing a worktree takes a running container out of sight", async () => {
    const {ask,projects} = server(), project = projects.open(repository("app")).project.id;
    const {repositories:[{id:source}]} = await ask("repositoryList",{project});
    const copies: Record<string,any>[] = [];
    for (const branch of ["one","two"]) copies.push(await ask("repositoryFork",{project,requestId:randomUUID(),repository:source,branch,offline:true}));
    for (const {checkout,path} of copies) keep(project,checkout,path);
    // The folder was deleted by hand, so nothing but the saved preparation points to its container.
    rmSync(copies[0].path,{recursive:true});
    const listed = await ask("repositoryList",{project});
    const clean = (path: string) => ask("repositoryClean",{project,requestId:randomUUID(),copy:listed.folders.find((f: {path: string}) => f.path === path).copy,head:git(join(home,"app"),"rev-parse","HEAD")});
    const connected = () => projects.list()[0].checkouts.map(c => c.id);
    expect((await clean(copies[0].path)).refused).toBe("environment-running");
    expect(connected()).toHaveLength(3);
    const main = projects.list()[0].checkouts[0].id;
    const {worktrees} = await ask("gitReferences",{project,checkout:main});
    const remove = {kind:"worktree-remove",worktree:worktrees.find((w: {path: string}) => w.path === copies[1].path).id};
    expect((await ask("gitPreview",{project,checkout:main,request:remove})).blocked).toMatchObject({code:"environment-running",message:expect.stringContaining("컨테이너")});
    expect(existsSync(copies[1].path)).toBe(true);
    container({state:"stopped",id,claims:[]});
    expect((await clean(copies[0].path)).removed).toBe(copies[0].path);
    expect((await ask("gitPreview",{project,checkout:main,request:remove})).blocked).toBeUndefined();
    expect(connected()).toHaveLength(2);
});

it.each([
    ["nobody can look at",{state:"unavailable",reason:"engine-unavailable",kept:true},"environment-unknown"],
    ["runs on",{state:"running",id,kept:true},"environment-running"],
])("deletes no disconnected folder whose container %s", async (_title,seen,code) => {
    const {ask,projects} = server(), project = projects.open(repository("app")).project.id;
    const {repositories:[{id:source}]} = await ask("repositoryList",{project});
    const {checkout,path} = await ask("repositoryFork",{project,requestId:randomUUID(),repository:source,branch:"one",offline:true});
    keep(project,checkout,path);
    container({state:"unavailable",reason:"engine-unavailable",kept:true,claims:[]});
    expect((await ask("checkoutDisconnect",{project,checkout})).refused).toBeUndefined();
    container({...seen,claims:[]});
    const {copy} = (await ask("repositoryList",{project})).others.find((c: {path: string}) => c.path === path);
    const head = git(join(home,"app"),"rev-parse","HEAD");
    const clean = () => ask("repositoryClean",{project,requestId:randomUUID(),copy,head});
    expect((await clean()).refused).toBe(code);
    const main = projects.list()[0].checkouts[0].id, {worktrees} = await ask("gitReferences",{project,checkout:main});
    const request = {kind:"worktree-remove",worktree:worktrees.find((w: {path: string}) => w.path === path).id};
    const preview = () => ask("gitPreview",{project,checkout:main,request});
    expect((await preview()).blocked).toMatchObject({code:expect.stringMatching(/^environment-/),message:expect.stringContaining("컨테이너")});
    expect(existsSync(path)).toBe(true);
    container({state:"stopped",id,claims:[]});
    expect((await preview()).blocked).toBeUndefined();
    expect((await clean()).removed).toBe(path);
    expect(existsSync(path)).toBe(false);
});

/** A copy whose container was prepared in the page and runs on, and both ways to remove whatever folder it is in later. */
async function prepared(open: object[] = []) {
    const {ask,projects} = server(open), root = repository("app"), project = projects.open(root).project.id;
    const {repositories:[{id:source}]} = await ask("repositoryList",{project});
    const {checkout,path} = await ask("repositoryFork",{project,requestId:randomUUID(),repository:source,branch:"one",offline:true});
    expect((await ask("environmentPrepare",{project,checkout,requestId:randomUUID()})).refused).toBeUndefined();
    operationStore().update(all => { for (const operation of all) Object.assign(operation,{state:"done",phase:"setup"}); });
    container({state:"running",id,kept:true,claims:[]});
    const main = projects.list()[0].checkouts[0].id;
    const move = (to: string) => { git(root,"worktree","move",path,join(home,to)); return join(home,to); };
    async function clean() {
        const {folders,others} = await ask("repositoryList",{project}), {copy} = [...folders,...others].find((f: {copy?: string}) => f.copy);
        return ask("repositoryClean",{project,requestId:randomUUID(),copy,head:git(root,"rev-parse","HEAD")});
    }
    async function preview(folder: string) {
        const {worktrees} = await ask("gitReferences",{project,checkout:main});
        const request = {kind:"worktree-remove",worktree:worktrees.find((w: {path: string}) => w.path === folder).id};
        return (await ask("gitPreview",{project,checkout:main,request})).blocked;
    }
    /** Allowed while nobody can look at the container, because the folder stays. */
    async function disconnect() {
        container({state:"unavailable",reason:"engine-unavailable",kept:true,claims:[]});
        expect((await ask("checkoutDisconnect",{project,checkout})).refused).toBeUndefined();
        container({state:"running",id,kept:true,claims:[]});
    }
    return {ask,projects,project,checkout,path,move,clean,preview,disconnect};
}
const inUse = {code:"environment-running",message:expect.stringContaining("컨테이너")};

it("deletes no copy that was moved and connected again while its container runs on", async () => {
    const {ask,project,checkout,move,clean,preview} = await prepared(), moved = move("moved");
    expect((await ask("repositoryRelink",{project,checkout,path:moved})).refused).toBeUndefined();
    expect((await clean()).refused).toBe("environment-running");
    expect(await preview(moved)).toMatchObject(inUse);
    expect((await ask("checkoutDisconnect",{project,checkout})).refused).toBe("environment-running");
    expect(existsSync(moved)).toBe(true);
    container({state:"stopped",id,claims:[]});
    expect(await preview(moved)).toBeUndefined();
    expect((await clean()).removed).toBe(moved);
});

it("knows the container of a folder whose files were copied to another disk", async () => {
    const {ask,project,checkout,path,clean,disconnect} = await prepared(), moved = join(home,"moved");
    // Another directory now, so only the connection and the record of the copy tell that it is the same one.
    cpSync(path,moved,{recursive:true});
    rmSync(path,{recursive:true});
    git(moved,"worktree","repair");
    expect((await ask("repositoryRelink",{project,checkout,path:moved})).refused).toBeUndefined();
    expect((await clean()).refused).toBe("environment-running");
    await disconnect();
    expect((await clean()).refused).toBe("environment-running");
});

it("knows the container of a copy that was disconnected, connected again and only then moved", async () => {
    const {ask,projects,project,checkout,path,move,clean,preview,disconnect} = await prepared();
    // As an earlier version saved it: without the directory.
    operationStore().update(all => { for (const operation of all) delete operation.identity; });
    await disconnect();
    const again = projects.connect(project,path).checkouts.find(c => c.path === path)!.id;
    expect(again).not.toBe(checkout);
    await ask("repositoryList",{project});
    const moved = move("moved");
    expect((await ask("repositoryRelink",{project,checkout:again,path:moved})).refused).toBeUndefined();
    expect((await clean()).refused).toBe("environment-running");
    expect(await preview(moved)).toMatchObject(inUse);
});

it("knows the container and the copy of a folder that was moved while no project had it", async () => {
    const {ask,projects,project,move,clean,preview,disconnect} = await prepared();
    await disconnect();
    const moved = move("moved");
    expect(await preview(moved)).toMatchObject(inUse);
    projects.connect(project,moved);
    expect((await ask("repositoryList",{project})).folders.at(-1)).toMatchObject({path:moved,copy:expect.any(String)});
    expect((await clean()).refused).toBe("environment-running");
});

/** What the terminal owner lists of a shell of the page in this container. */
const shellIn = (checkout: string, cwd: string, folder?: string) => ({id:randomUUID(),title:"Shell",source:"ccc",state:"running",pid:5,cwd,
    refs:{checkouts:[checkout],cwdRef:checkout,folder,startFolder:startOf(cwd),environment:"docker",profile:"default",runtime:"shell"}});
function startOf(folder: string) {
    const {path,identity} = nativeFolders.canonical(folder);
    return {path,identity};
}
const ways = ["moved","copied to another disk"];

/** The copy with a connected folder inside, whose container is stopped. The folder inside has nothing yet. */
async function around(open: object[] = []) {
    const made = await prepared(open), {ask,projects,project,checkout,path,move} = made, inner = join(path,"part");
    mkdirSync(inner);
    const part = projects.connect(project,inner).checkouts.find(c => c.path === inner)!.id;
    operationStore().update(all => { all.splice(0); });
    /** Only the copy itself is connected again. */
    async function leave(way: string) {
        const moved = way === "moved" ? move("moved") : join(home,"moved");
        if (way !== "moved") {
            cpSync(path,moved,{recursive:true});
            rmSync(path,{recursive:true});
            git(moved,"worktree","repair");
        }
        expect((await ask("repositoryRelink",{project,checkout,path:moved})).refused).toBeUndefined();
        return moved;
    }
    return {...made,part,inner,leave};
}

it.each(ways)("deletes no copy that was %s while the container of a connected folder inside runs on", async way => {
    const {ask,project,part,inner,leave,clean,preview} = await around();
    keep(project,part,inner);
    expect((await clean()).refused).toBe("environment-running");
    const moved = await leave(way);
    expect((await clean()).refused).toBe("environment-running");
    expect(await preview(moved)).toMatchObject(inUse);
    expect(existsSync(moved)).toBe(true);
    // Without its container it is still a folder of the project.
    container({state:"stopped",id,claims:[]});
    expect(await clean()).toMatchObject({refused:"nested",details:{nested:[join(moved,"part")]}});
    expect((await ask("checkoutDisconnect",{project,checkout:part})).refused).toBeUndefined();
    expect((await clean()).removed).toBe(moved);
});

it.each(ways)("deletes no copy that was %s while a session works in a connected folder inside", async way => {
    const open: object[] = [], {part,inner,leave,clean,preview} = await around(open);
    container({state:"none",claims:[]});
    open.push(shellIn(part,inner));
    expect((await clean()).refused).toBe("in-use");
    const moved = await leave(way);
    expect(await clean()).toMatchObject({refused:"in-use",details:{sessions:1,nested:[join(moved,"part")]}});
    expect((await preview(moved)).code).toBe("sessions");
    expect(existsSync(moved)).toBe(true);
});

it("knows a connected folder inside of a worktree of the user that was moved and that no project has", async () => {
    const open: object[] = [], {ask,projects} = server(open), root = repository("app"), project = projects.open(root).project.id;
    const path = join(home,"own"), moved = join(home,"moved");
    git(root,"worktree","add","-q","-b","own",path);
    mkdirSync(join(path,"part"));
    const [main,part] = projects.connect(project,join(path,"part")).checkouts;
    const session = shellIn(part.id,part.path);
    git(root,"worktree","move",path,moved);
    const {worktrees} = await ask("gitReferences",{project,checkout:main.id});
    const request = {kind:"worktree-remove",worktree:worktrees.find((w: {path: string}) => w.path === moved).id};
    const blocked = async () => (await ask("gitPreview",{project,checkout:main.id,request})).blocked;
    open.push(session);
    expect((await blocked()).code).toBe("sessions");
    open.splice(0);
    keep(project,part.id,part.path);
    expect(await blocked()).toMatchObject(inUse);
});

it("deletes a moved copy although a connected folder at the earlier place of one inside is in use", async () => {
    const open: object[] = [], {ask,projects,project,part,inner,leave,clean} = await around(open), moved = await leave("moved");
    expect((await ask("checkoutDisconnect",{project,checkout:part})).refused).toBeUndefined();
    mkdirSync(inner,{recursive:true});
    const other = projects.connect(project,inner).checkouts.find(c => c.path === inner)!.id;
    keep(project,other,inner);
    open.push(shellIn(other,inner));
    expect((await clean()).removed).toBe(moved);
    expect(existsSync(inner)).toBe(true);
});

it("deletes no moved copy whose session was started from a connected folder around it", async () => {
    const open: ReturnType<typeof shellIn>[] = [], {ask,projects,project,checkout,path,move,clean,preview} = await prepared(open);
    container({state:"none",claims:[]});
    const around = projects.connect(project,home).checkouts.find(c => c.path === home)!.id;
    open.push(shellIn(around,path,basename(path)));
    expect((await clean()).refused).toBe("in-use");
    const moved = move("moved");
    await ask("repositoryRelink",{project,checkout,path:moved});
    expect((await clean()).refused).toBe("in-use");
    expect((await preview(moved)).code).toBe("sessions");
    // An earlier version did not record the directory. Nobody knows where the session works then, so the user has to agree.
    Object.assign(open[0].refs,{startFolder:undefined});
    expect((await clean()).refused).toBe("changed");
    expect(existsSync(moved)).toBe(true);
    open.splice(0);
    expect((await clean()).removed).toBe(moved);
});

it("deletes no copy under its session after its connection was led to another worktree", async () => {
    const open: ReturnType<typeof shellIn>[] = [], {ask,project,checkout,path,clean} = await prepared(open), other = join(home,"other");
    container({state:"none",claims:[]});
    open.push(shellIn(checkout,path));
    git(join(home,"app"),"worktree","add","-q","-b","other",other);
    expect((await ask("repositoryRelink",{project,checkout,path:other})).refused).toBeUndefined();
    expect((await clean()).refused).toBe("in-use");
    Object.assign(open[0].refs,{startFolder:undefined});
    expect((await clean()).refused).toBe("changed");
    expect(existsSync(path)).toBe(true);
    open.splice(0);
    expect((await clean()).removed).toBe(path);
});

it("knows a container by the directory and not by its connection, if that leads to another worktree now", async () => {
    const {ask,project,checkout,path,clean,preview} = await prepared(), other = join(home,"other");
    git(join(home,"app"),"worktree","add","-q","-b","other",other);
    await ask("repositoryRelink",{project,checkout,path:other});
    expect(await preview(other)).toBeUndefined();
    expect((await clean()).refused).toBe("environment-running");
    expect(existsSync(path)).toBe(true);
});

it("knows the container of a disconnected folder inside of a worktree of the user that was moved", async () => {
    const {ask,projects} = server(), root = repository("app"), project = projects.open(root).project.id;
    const path = join(home,"own"), moved = join(home,"moved");
    git(root,"worktree","add","-q","-b","own",path);
    mkdirSync(join(path,"part"));
    const [main,part] = projects.connect(project,join(path,"part")).checkouts;
    expect((await ask("environmentPrepare",{project,checkout:part.id,requestId:randomUUID()})).refused).toBeUndefined();
    operationStore().update(all => { for (const operation of all) Object.assign(operation,{state:"done",phase:"setup"}); });
    container({state:"unavailable",reason:"engine-unavailable",kept:true,claims:[]});
    expect((await ask("checkoutDisconnect",{project,checkout:part.id})).refused).toBeUndefined();
    container({state:"running",id,kept:true,claims:[]});
    git(root,"worktree","move",path,moved);
    const {worktrees} = await ask("gitReferences",{project,checkout:main.id});
    const request = {kind:"worktree-remove",worktree:worktrees.find((w: {path: string}) => w.path === moved).id};
    expect((await ask("gitPreview",{project,checkout:main.id,request})).blocked).toMatchObject(inUse);
});

it("still knows a session in a connected folder that was renamed inside of the moved copy", async () => {
    const open: ReturnType<typeof shellIn>[] = [], {part,inner,leave,clean} = await around(open);
    container({state:"none",claims:[]});
    open.push(shellIn(part,inner));
    const moved = await leave("moved");
    renameSync(join(moved,"part"),join(moved,"renamed"));
    expect((await clean()).refused).toBe("in-use");
});

it("counts a session with the container that it was opened in, and not with the one of the new place", async () => {
    const open: object[] = [], {ask,project,checkout,path,move} = await prepared(open);
    const {id:session} = open[open.push(shellIn(checkout,path)) - 1] as {id: string};
    const listed = async () => (await ask("environmentReview",{project,checkout,purpose:"stop"})).sessions.map((s: {session: string}) => s.session);
    expect(await listed()).toEqual([session]);
    await ask("repositoryRelink",{project,checkout,path:move("moved")});
    expect(await listed()).toEqual([]);
    // The old container ends it, and is still listed with it.
    const {containers} = await ask("environmentLeft");
    expect(containers).toEqual([expect.objectContaining({path,sessions:[expect.objectContaining({session})]})]);
    expect((await ask("environmentStop",{project,checkout,requestId:randomUUID(),container:id,accepted:[]})).operation).toBeDefined();
});

it("deletes a moved copy although the container of another folder runs at its earlier place", async () => {
    const {ask,projects,project,checkout,path,move,clean} = await prepared(), moved = move("moved");
    await ask("repositoryRelink",{project,checkout,path:moved});
    mkdirSync(path);
    const other = projects.connect(project,path).checkouts.find(c => c.path === path)!.id;
    // A container name has one operation, the latest.
    operationStore().update(all => { all.splice(0); });
    keep(project,other,path);
    expect((await clean()).removed).toBe(moved);
    expect((await ask("checkoutDisconnect",{project,checkout:other})).refused).toBe("environment-running");
});

it("deletes no folder around one whose container runs on", async () => {
    const {ask,projects} = server(), project = projects.open(repository("app")).project.id;
    const {repositories:[{id:source}]} = await ask("repositoryList",{project});
    const {path} = await ask("repositoryFork",{project,requestId:randomUUID(),repository:source,branch:"one",offline:true});
    // A folder inside was connected and prepared, then disconnected.
    keep(project,randomUUID(),join(path,"part"));
    const copy = (await ask("repositoryList",{project})).folders.find((f: {path: string}) => f.path === path).copy;
    const clean = () => ask("repositoryClean",{project,requestId:randomUUID(),copy,head:git(join(home,"app"),"rev-parse","HEAD")});
    expect((await clean()).refused).toBe("environment-running");
    expect(existsSync(path)).toBe(true);
    container({state:"stopped",id,claims:[]});
    expect((await clean()).removed).toBe(path);
});

it.each(["connected again","connected again and then disconnected","disconnected"])("deletes no moved worktree whose container runs on, %s", async state => {
    const {ask,projects} = server(), app = repository("app"), {project:{id:project},checkout:{id:main}} = projects.open(app);
    const path = join(home,"one"), moved = join(home,"moved");
    git(app,"worktree","add","-q","-b","one",path);
    const {id:checkout} = projects.connect(project,path).checkouts[1];
    // The preparation itself records the folder. Its process and the container are stand-ins.
    expect((await ask("environmentPrepare",{project,checkout,requestId:randomUUID()})).refused).toBeUndefined();
    operationStore().update(all => { Object.assign(all[0],{state:"done",phase:"setup"}); });
    container({state:"running",id,kept:true,claims:[]});
    git(app,"worktree","move",path,moved);
    if (state !== "disconnected") projects.connect(project,moved);
    if (state !== "connected again") projects.disconnect(project,checkout);
    const {worktrees} = await ask("gitReferences",{project,checkout:main});
    const request = {kind:"worktree-remove",worktree:worktrees.find((w: {path: string}) => w.path === moved).id};
    const blocked = async () => (await ask("gitPreview",{project,checkout:main,request})).blocked;
    expect(await blocked()).toMatchObject({code:expect.stringMatching(/^environment-/),message:expect.stringContaining("컨테이너")});
    // The settings show the container that has to be stopped.
    expect((await ask("environmentLeft")).containers).toMatchObject([{path}]);
    // A copy that has nothing to do with it is not held up.
    git(app,"worktree","add","-q","-b","two",path);
    container({state:"stopped",id,claims:[]});
    expect(await blocked()).toBeUndefined();
});

it("tells other features where new sessions run and whether one could start there now", async () => {
    mkdirSync(join(home,"app"));
    mkdirSync(join(home,".ccc/profiles/work"),{recursive:true});
    const {ask,projects,services} = server(), {project:{id:project}} = projects.open(join(home,"app")), {standard,ready} = services.environments!;
    const asked = () => { try { return readFileSync(join(home,"asked"),"utf8").trim().split("\n").length; } catch { return 0; } };
    expect(standard(project)).toEqual({environment:"docker",profile:"default"});
    expect(await ready({project})).toEqual({environment:"docker",profile:"default",ready:false,reason:"none"});
    await ask("environmentChoose",{project,choice:{environment:"docker",profile:"work"}});
    container({state:"running",id,claims:[]});
    expect(await ready({project})).toEqual({environment:"docker",profile:"work",ready:true});
    expect(await ask("environmentReady",{project,profile:"default"})).toEqual({environment:"docker",profile:"default",ready:true});
    let before = asked();
    // Local needs no preparation and uses no profile of CCC. Docker is not asked.
    expect(await ready({project,environment:"local"})).toEqual({environment:"local",profile:"default",ready:true});
    expect(asked()).toBe(before);
    // Docker chosen once has the login that the user picked for it, also while Local is the usual place.
    await ask("environmentChoose",{project,choice:{environment:"local"}});
    expect(await ready({project})).toEqual({environment:"local",profile:"default",ready:true});
    expect(await ready({project,environment:"docker"})).toEqual({environment:"docker",profile:"work",ready:true});
    await ask("environmentChoose",{project,choice:{environment:"docker"}});
    // A container of an older version can control Docker. A start is refused, and so is its preparation.
    for (const state of ["running","stopped"]) {
        container({state,id,socket:true,claims:[]});
        expect(await ready({project})).toEqual({environment:"docker",profile:"work",ready:false,reason:"replace-needed"});
    }
    container({state:"running",id,socket:true,claims:[]});
    vi.stubEnv("CCC_DOCKER_SOCKET","1");
    expect(await ready({project})).toMatchObject({ready:true});
    vi.stubEnv("CCC_DOCKER_SOCKET","");
    // Without Docker it names what a start would be refused with.
    container({state:"unavailable",reason:"engine-missing",claims:[]});
    expect(await ready({project})).toEqual({environment:"docker",profile:"work",ready:false,reason:"unavailable",code:"engine-missing"});
    before = asked();
    expect(await ready({project,profile:"gone"})).toMatchObject({ready:false,reason:"profile-missing"});
    operationStore().update(all => { all.push({id:randomUUID(),container:getContainerName(join(home,"app"),"work"),project,checkout:randomUUID(),profile:"work",action:"replace",state:"running",phase:"removing",at:1,updated:Date.now()}); });
    expect(await ready({project})).toMatchObject({ready:false,reason:"busy"});
    expect(asked()).toBe(before);
    rmSync(join(home,"app"),{recursive:true});
    for (const environment of ["docker","local"]) expect((await ask("environmentReady",{project,environment})).refused).toBe("folder-missing");
});

it("never calls a start ready that is always refused", async () => {
    mkdirSync(join(home,"app"));
    mkdirSync(join(home,".ccc/profiles/work"),{recursive:true});
    const {ask,projects,services} = server(), {project:{id:project}} = projects.open(join(home,"app"));
    const {ready} = services.environments!, refused = async (choice: object) => ready({project,...choice}).then(() => "ready",error => error.code);
    container({state:"running",id,claims:[]});
    expect(await refused({environment:"dokcer"})).toBe("invalid");
    expect(await refused({environment:"local",profile:"work"})).toBe("unsupported");
    // Only a plugin that is switched on can start something in its environment.
    expect(await refused({environment:"kit/box"})).toBe("invalid");
    services.contributions = {get:(kind: string, name: string) => kind === "environments" && name === "kit/box" ? {} : undefined} as never;
    expect(await refused({environment:"kit/box"})).toBe("ready");
    await ask("environmentChoose",{project,choice:{environment:"local",profile:"default"}});
    expect(await refused({profile:"work"})).toBe("unsupported");
    expect((await ask("environmentReady",{project,profile:"work"})).refused).toBe("unsupported");
    projects.archive(project,true);
    for (const environment of ["docker","local"]) expect(await refused({environment})).toBe("archived");
});

it("refuses a Docker agent in a subfolder or with several folders and says what to do", async () => {
    for (const path of ["app/part","other"]) mkdirSync(join(home,path),{recursive:true});
    const projects = nativeProjects(), project = projects.open(join(home,"app")).project.id, other = projects.connect(project,join(home,"other")).checkouts[1].id;
    const host = {coordinator:{open:() => ({id:randomUUID(),key:"k"}),close:vi.fn(),registry:{list:() => []}} as unknown as Coordinator,port:1,watch:vi.fn()};
    const call = vi.fn(async (action: string, request: object) => action === "list" ? {sessions:[]} : {...request,pid:1,refs:{},cwd:home,id:"s"});
    const find = vi.fn((_root: string, cwd: string) => ({invocation:{runtime:"docker"},containerId:id,cwd:cwd === join(home,"app/part") ? "/project/app/part" : "/project/app"}));
    const sessions = createSessions({projects,owner:{call} as unknown as OwnerClient,entry:"/ccc.js",hosted:() => host,host:async () => host,container:find as never,claim:async () => undefined});
    const start = (more: object) => sessions.start({project,environment:"docker",runtime:"codex",client:randomUUID(),cols:80,rows:24,requestId:randomUUID(),...more} as never);
    await expect(start({folder:"part"})).rejects.toMatchObject({code:"unsupported",message:expect.stringContaining("하위 폴더")});
    for (const runtime of ["codex","shell"]) await expect(start({checkouts:[other],runtime})).rejects.toMatchObject({code:"unsupported",message:expect.stringContaining("상위 폴더")});
    expect(call.mock.calls.filter(([action]) => action === "start")).toEqual([]);
    _setRuntimeInfoForTest({runtime:"docker"});
    try { await start({folder:"."}); } finally { _resetRuntimeCacheForTest(); }
    expect(find).toHaveBeenCalledTimes(1);
});
