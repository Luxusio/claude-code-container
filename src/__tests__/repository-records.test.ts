import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { nativePlaces } from "../repository/adapters/places.js";
import { objections } from "../repository/domain/removal.js";
import { getContainerName } from "../docker.js";
import { outsideUsers, runningContainers, stoppedContainers } from "../repository/adapters/users.js";
import { createRepositoryFeature } from "../repository/presentation/feature.js";
import { systemFolders } from "./helpers/programs.js";
import { client } from "./helpers/repository-client.js";
import { address, at, git, id, refusal, repository, served, useRepositoryHome } from "./helpers/repository-home.js";

// What CCC notes about repositories and copies, once the disk or another program says something else.

const blocked = vi.hoisted(() => ({renames:0}));
vi.mock("node:fs",async original => {
    const actual = await original<typeof import("node:fs")>();
    return {...actual,renameSync:(from: string, to: string) => {
        if (blocked.renames > 0 && from.includes(".partial-")) { blocked.renames--; throw Object.assign(new Error("busy"),{code:"EBUSY"}); }
        actual.renameSync(from,to);
    }};
});
useRepositoryHome();

describe("a finished clone", () => {
    const place = () => at("originals","one"), left = () => readdirSync(at("originals")).filter(name => name.startsWith("."));
    const fill = vi.fn(async (partial: string) => { mkdirSync(partial); writeFileSync(join(partial,"a"),"a"); });
    it("gets its name as soon as the scanner lets go", async () => {
        blocked.renames = 2;
        await nativePlaces.publish(place(),fill);
        expect([readdirSync(at("originals")),fill.mock.calls.length]).toEqual([["one"],1]);
    });
    it("is kept for the next try", async () => {
        fill.mockClear();
        blocked.renames = 10;
        expect((await refusal(nativePlaces.publish(place(),fill))).code).toBe("files-open");
        mkdirSync(at("originals",".partial-half"));
        await nativePlaces.publish(place(),fill);
        expect([readdirSync(place()),left(),fill.mock.calls.length]).toEqual([["a"],[],1]);
    });
});

it("does not take a second clone for the repository that other folders still use", async () => {
    const folder = repository("work"), {projects,repositories} = client(), project = projects.open(folder).project.id;
    git(folder,"worktree","add","--quiet","-b","second",at("second"));
    const second = projects.connect(project,at("second")).checkouts.find(c => c.path === at("second"))!.id;
    const [{id:own}] = repositories.list(project);
    git(at(),"clone","--quiet",folder,at("clone"));
    await repositories.overview(project);
    await repositories.relink(project,second,at("clone"));
    const groups = repositories.list(project);
    expect(groups.map(g => g.checkouts.length)).toEqual([1,1]);
    expect(groups[0].id).toBe(own);
    expect(repositories.list(project)).toEqual(groups);
    // A repository that moved as a whole stays the same one.
    const [first] = projects.list()[0].checkouts;
    renameSync(folder,at("moved"));
    await repositories.relink(project,first.id,at("moved"));
    expect(repositories.list(project)[0]).toMatchObject({id:own,checkouts:[first.id]});
});

it("knows a moved repository by its latest commit", async () => {
    const folder = repository("work"), {projects,repositories} = client(), project = projects.open(folder).project.id;
    await repositories.overview(project);
    git(folder,"commit","--quiet","--amend","-m","other words");
    await repositories.overview(project);
    // Without --no-local a clone also gets the commits that no branch has any more.
    git(at(),"clone","--quiet","--no-local",folder,at("clone"));
    rmSync(folder,{recursive:true});
    await repositories.relink(project,projects.list()[0].checkouts[0].id,at("clone"));
});

it("knows a repository that was cloned again after a commit was lost, but no other one", async () => {
    const {url} = served("one"), other = at("other"), {projects,repositories} = client();
    git(at(),"init","--quiet",other);
    git(other,"commit","--quiet","--allow-empty","-m","another first one");
    git(at(),"clone","--quiet",url,at("work"));
    const project = projects.open(at("work")).project.id, checkout = projects.list()[0].checkouts[0].id;
    git(at("work"),"commit","--quiet","--allow-empty","-m","never pushed");
    await repositories.overview(project);
    rmSync(at("work"),{recursive:true});
    git(at(),"clone","--quiet",url,at("again"));
    expect((await refusal(repositories.relink(project,checkout,other))).code).toBe("different-repository");
    await repositories.relink(project,checkout,at("again"));
});

it("makes a copy again that was deleted with Git", async () => {
    const folder = repository("work"), {projects,repositories} = client(), project = projects.open(folder).project.id;
    const [{id:own}] = repositories.list(project), fork = () => repositories.prepare({requestId:id(),project,repositories:[{repository:own,mode:"fork",branch:"topic"}]});
    const {checkouts:[{path}]} = await fork();
    git(folder,"worktree","remove",path);
    expect((await fork()).checkouts[0].path).toBe(path);
    // Without the folder alone Git still lists it.
    rmSync(path,{recursive:true});
    expect((await refusal(fork())).code).toMatch(/branch-in-use|folder-in-way/);
});

it("shows that a copy is being made, and does not continue it twice", async () => {
    const {url} = served("one"), {projects,repositories} = client();
    mkdirSync(at("p"));
    const project = projects.open(at("p")).project.id, {repository:own} = await repositories.add({requestId:id(),project,url});
    writeFileSync(at("slow-checkout"),""); writeFileSync(at("slow-read-tree"),""); writeFileSync(at("slow-reset"),"");
    const fork = repositories.prepare({requestId:id(),project,repositories:[{repository:own,mode:"fork",branch:"topic"}]});
    let copy: string | undefined, isDone = false;
    void fork.finally(() => { isDone = true; });
    while (!copy && !isDone) copy = (await repositories.overview(project)).others.find(o => o.making)?.copy;
    expect((await refusal(repositories.resume(project,copy!))).code).toBe("unfinished");
    expect((await refusal(Promise.resolve().then(() => repositories.forget(project,copy!)))).code).toBe("unfinished");
    await fork;
    expect((await repositories.overview(project)).others).toEqual([]);
});

it.skipIf(process.platform === "win32").each([
    ["is stopped","echo 'Cannot connect to the Docker daemon at unix:///x. Is the docker daemon running?' >&2; exit 1",[]],
    ["is not for this user","echo 'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock' >&2; exit 1",[]],
    ["is not shared with this Linux","echo \"The command 'docker' could not be found in this WSL 2 distro.\"; exit 1",[]],
    ["fails","echo 'context deadline exceeded' >&2; exit 1",undefined],
    ["runs two","echo a; echo b",["a","b"]],
])("tells what runs when the container engine %s", async (_name,script,names) => {
    writeFileSync(at("bin","docker"),"#!/bin/sh\n" + script + "\n",{mode:0o755});
    vi.stubEnv("PATH",at("bin") + ":/bin:/usr/bin");
    expect(await runningContainers(async () => { throw new Error("The look timed out."); })).toEqual(names);
});

it.skipIf(process.platform === "win32")("finds the stopped containers of a folder for every profile, and of no other one", async () => {
    const own = getContainerName(at("work"));
    writeFileSync(at("bin","docker"),`#!/bin/sh\ncase "$*" in *status=exited*) printf '%s\\n' ${own}--p--b ${own} ${own}x other;; esac\n`,{mode:0o755});
    vi.stubEnv("PATH",at("bin") + ":/bin:/usr/bin");
    expect(await stoppedContainers([at("work"),at("empty")],async () => { throw new Error("The look timed out."); })).toEqual(new Map([[at("work"),[own,own + "--p--b"]]]));
});

it("does not name sessions that nobody saw when the container engine does not answer", async () => {
    const find = async (): Promise<never> => { throw new Error("The look timed out."); };
    writeFileSync(at("bin","docker"),"#!/bin/sh\necho 'context deadline exceeded' >&2; exit 1\n",{mode:0o755});
    vi.stubEnv("PATH",at("bin") + systemFolders);
    expect(await outsideUsers(at("work"),find)).toBe("unknown");
    const nothing = {locked:false,changes:0,unpushed:0,submoduleWork:[],users:[],unreadable:[],nested:[],unfinished:false,replaced:false,remains:false,broken:false,lastFolder:false};
    expect(objections({...nothing,sessions:0,containersUnknown:true}).map(({code}) => code)).toEqual(["environment-unknown"]);
});

it.each([null,{items:[]}])("names the plugin whose search answers with %j", async rows => {
    const provider = {id:"p",title:"Search",plugin:{id:"plug"},settings:[],search:async () => rows};
    const feature = createRepositoryFeature({projects:{},sessions:{},events:{},operations:{},services:{contributions:{list:() => [provider]}}} as never);
    const search = Object.entries(feature.actions!).find(([name]) => /search/i.test(name))![1];
    await expect(search.run({provider:"p",query:""} as never)).rejects.toMatchObject({code:"provider-failed",message:expect.stringContaining("plug")});
});

it("follows a repository to its new address, and only if the same one is there", async () => {
    const {url,bare} = served("one"), {projects,repositories} = client();
    git(at(),"init","--quiet",at("second"));
    git(at("second"),"commit","--quiet","--allow-empty","-m","another first one");
    const other = {url:address(at("second"))};
    mkdirSync(at("p"));
    const project = projects.open(at("p")).project.id, {repository:own,checkout} = await repositories.add({requestId:id(),project,url});
    const folder = projects.resolve(project,checkout).cwd, branches = git(folder,"for-each-ref"), to = at("moved.git"), moved = address(to);
    const now = async () => (await repositories.overview(project)).repositories.find(r => r.id === own)!.url;
    const fork = (branch: string) => repositories.prepare({requestId:id(),project,repositories:[{repository:own,mode:"fork",branch}]});
    renameSync(bare,to);
    expect((await refusal(fork("a"))).code).toBe("remote-unreachable");
    expect((await refusal(repositories.readdress(project,own,url))).code).toBe("remote-unreachable");
    expect((await refusal(repositories.readdress(project,own,other.url))).code).toBe("address-other");
    git(folder,"init","-q","--bare",at("new.git"));
    expect((await refusal(repositories.readdress(project,own,address(at("new.git"))))).code).toBe("repository-empty");
    expect([await now(),git(folder,"for-each-ref"),git(folder,"remote","get-url","origin")]).toEqual([url,branches,url]);
    git(folder,"config","remote.origin.pushurl",url);
    await repositories.readdress(project,own,moved);
    await repositories.readdress(project,own,moved);
    expect([await now(),git(folder,"remote","get-url","origin"),git(folder,"remote","get-url","--push","origin")]).toEqual([moved,moved,moved]);
    expect((await fork("a")).checkouts[0].branch).toBe("a");
    // The new address leads to the same original. What is at the former one now is another repository.
    expect((await repositories.add({requestId:id(),project,url:moved})).repository).toBe(own);
    git(at(),"clone","--quiet","--bare",at("second"),bare);
    const newer = await repositories.add({requestId:id(),project,url});
    expect(newer.repository).not.toBe(own);
    expect((await repositories.add({requestId:id(),project,url})).repository).toBe(newer.repository);
    expect(await now()).toBe(moved);
    await repositories.add({requestId:id(),project,url:other.url});
    expect((await refusal(repositories.readdress(project,own,other.url))).code).toBe("address-taken");
    const mine = projects.open(repository("mine")).project.id, [{id:kept}] = repositories.list(mine);
    expect((await refusal(repositories.readdress(mine,kept,moved))).code).toBe("not-ours");
});
