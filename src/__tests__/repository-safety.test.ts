import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { nativeProjects } from "../project/composition/native.js";
import { nativeGit } from "../repository/adapters/git.js";
import { movedBack, tryMove } from "../repository/adapters/moving.js";
import { readLink, view, withPrivateSettings } from "../repository/adapters/safe-git.js";
import { parseRemote } from "../repository/domain/index.js";
import { nativeRepositories } from "../repository/presentation/feature.js";
import { claimContainer } from "../server/adapters/environments.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import { fileSymlinkIfAllowed, fileSymlinkOrSkip } from "./helpers/file-symlink-fixture.js";
import { client } from "./helpers/repository-client.js";
import { address, at, clones, git, home, id, other, quoted, real as realGit, refusal, repository, served, until, useRepositoryHome } from "./helpers/repository-home.js";
import { gone } from "./helpers/terminal-owner.js";
import { ServerError } from "../server/adapters/errors.js";

// The thread that asks Docker is built code. This computer has none for these tests.
vi.mock("../server/adapters/containers.js",async original => ({...await original<typeof import("../server/adapters/containers.js")>(),
    containerEngine:async () => { throw new ServerError("engine-missing","Docker is not installed."); }}));

useRepositoryHome();
type Repositories = ReturnType<typeof client>["repositories"];
type Wish = {repository: string; mode: "fork" | "shared"; base?: string; branch?: string};
const prepare = (repositories: Repositories, project: string, ...list: Wish[]) => repositories.prepare({requestId:id(),project,repositories:list});
const add = (repositories: Repositories, project: string, url: string) => repositories.add({requestId:id(),project,url});
const commit = (folder: string, name: string) => { writeFileSync(join(folder,name),name);git(folder,"add",".");git(folder,"commit","-qm",name); };
const copyAt = async (repositories: Repositories, project: string, checkout: string) => (await repositories.overview(project)).folders.find(f => f.checkout === checkout)!.copy!;
const codes = async (repositories: Repositories, project: string, copy: string) => (await repositories.inspect(project,copy)).objections.map(o => o.code);
const remove = async (repositories: Repositories, project: string, copy: string) => {
    const {head,contents} = await repositories.inspect(project,copy);
    return repositories.clean({requestId:id(),project,copy,head,contents});
};
/** An empty project folder, so only the managed repository is a repository. */
function project(projects: ReturnType<typeof client>["projects"], name: string) { mkdirSync(at(name)); return projects.open(at(name)).project.id; }

describe("which repository an address names", () => {
    it("joins the web and SSH address of known services only", () => {
        const key = (url: string) => parseRemote(url).key;
        for (const url of ["https://github.com/Org/App","https://github.com/org/app.git","ssh://git@github.com/org/app.git","ssh://git@github.com:22/org/app"]) expect(key(url),url).toBe(key("git@github.com:org/app.git"));
        expect(key("https://nas/t/app")).toBe(key("https://nas:443/t/app.git"));
        expect(key("ssh://bob@nas/~/app.git")).toBe(key("bob@nas:app.git"));
        const different = ["alice@nas:t/app.git","bob@nas:t/app.git","nas:t/app.git","git@nas:t/app.git","git@nas:/t/app.git","ssh://git@nas:2222/t/app.git","ssh://git@nas:2223/t/app.git",
            "git@nas:t/app","http://nas/t/app","https://nas/t/app","https://nas:8443/t/app","http://github.com/t/app","ssh://git@github.com:2222/t/app"];
        expect(new Set(different.map(key)).size).toBe(different.length);
        // The same absolute path, in both ways to write it.
        expect(key("ssh://git@nas/t/app.git")).toBe(key("git@nas:/t/app.git"));
    });
    it("clones the server and account that was asked for", async () => {
        for (const name of ["alice","bob","2222","2223"]) { const source = repository("src-" + name); commit(source,name); mkdirSync(at("remote",name,"team"),{recursive:true}); git(home,"clone","-q","--bare",source,at("remote",name,"team/app.git")); }
        // Stands for ssh: another account or port is another server.
        writeFileSync(at("ssh"),["#!/bin/sh","port= user=",
            "while [ $# -gt 1 ]; do case $1 in -p) port=$2; shift;; *@*) user=${1%%@*};; esac; shift; done",
            // The last word is: git-upload-pack 'team/app.git'
            "path=${1#*\\'}; path=${path%\\'}",
            `cd "${home}/remote/\${port:-$user}" && exec git upload-pack "./\${path#/}"`,""].join("\n"));
        chmodSync(at("ssh"),0o755);
        git(home,"config","--global","core.sshCommand",quoted(at("ssh")));git(home,"config","--global","ssh.variant","ssh");
        const {projects,repositories} = client(), p = project(projects,"p");
        for (const [name,url] of [["2222","ssh://git@host:2222/team/app.git"],["2223","ssh://git@host:2223/team/app.git"],["alice","alice@box:team/app.git"],["bob","bob@box:team/app.git"]]) {
            const {checkout} = await add(repositories,p,url);
            expect(readdirSync(projects.resolve(p,checkout).cwd),url).toContain(name);
        }
        expect(repositories.list(p)).toHaveLength(4);
    });
});

describe("the base of new work", () => {
    it("asks when a local merge is not in the remote branch yet, and leaves the work of other projects out", async () => {
        const {url} = served("one"), {projects,repositories} = client(), p = project(projects,"p"), q = project(projects,"q");
        const main = await add(repositories,p,url), folder = projects.resolve(p,main.checkout).cwd;
        const {checkouts:[feature]} = await prepare(repositories,p,{repository:main.repository,mode:"fork",branch:"feat-a"});
        commit(feature.path,"feature.txt");
        expect(await repositories.target({requestId:id(),project:p,checkout:feature.checkout})).toMatchObject({checkout:main.checkout,branch:"main"});
        git(folder,"merge","-q","feat-a");
        for (const base of [undefined,"main"]) {
            const unclear = await refusal(prepare(repositories,p,{repository:main.repository,mode:"fork",branch:"feat-b",base}));
            expect([unclear.code,unclear.details.candidates.map((c: {ref: string}) => c.ref)]).toEqual(["base-ambiguous",["refs/remotes/origin/main","refs/heads/main"]]);
        }
        const {checkouts:[next]} = await prepare(repositories,p,{repository:main.repository,mode:"fork",branch:"feat-b",base:"refs/heads/main"});
        expect(existsSync(join(next.path,"feature.txt"))).toBe(true);
        const {checkouts:[clean]} = await prepare(repositories,p,{repository:main.repository,mode:"fork",branch:"feat-c",base:"refs/remotes/origin/main"});
        expect(existsSync(join(clean.path,"feature.txt"))).toBe(false);

        // Another project neither gets nor hears of it. Its own shared copy has another branch name and counts the same way.
        const own = await add(repositories,q,url);
        const {checkouts:[theirs]} = await prepare(repositories,q,{repository:own.repository,mode:"fork",branch:"feat-q"});
        expect(existsSync(join(theirs.path,"feature.txt"))).toBe(false);
        commit(projects.resolve(q,own.checkout).cwd,"q.txt");
        expect((await refusal(prepare(repositories,q,{repository:own.repository,mode:"fork",branch:"feat-r"}))).details.candidates.map((c: {ref: string}) => c.ref)).toEqual(["refs/remotes/origin/main","refs/heads/main-2"]);
    });
    it("follows the default branch of the remote when it is renamed", async () => {
        const {url,bare} = served("two"), {projects,repositories} = client(), p = project(projects,"p"), q = project(projects,"q");
        const added = await add(repositories,p,url);
        commit(projects.resolve(p,added.checkout).cwd,"unfinished.txt");
        git(bare,"branch","-m","main","trunk");
        const {checkouts:[fork]} = await prepare(repositories,p,{repository:added.repository,mode:"fork",branch:"job"});
        expect([fork.base,existsSync(join(fork.path,"unfinished.txt"))]).toEqual([git(bare,"rev-parse","trunk"),false]);
        // The old name is only a local branch now. It is offered under its full name and not taken silently.
        const gone = await refusal(prepare(repositories,p,{repository:added.repository,mode:"fork",branch:"job2",base:"main"}));
        expect([gone.code,gone.details.candidates.map((c: {ref: string}) => c.ref)]).toEqual(["base-missing",["refs/heads/main"]]);
        const second = await add(repositories,q,url);
        expect((await repositories.overview(q)).folders.find(f => f.checkout === second.checkout)).toMatchObject({branch:"trunk",upstream:"origin/trunk"});
        // The shared folder of the first project stays the shared one.
        expect((await prepare(repositories,p,{repository:added.repository,mode:"shared"})).checkouts[0].checkout).toBe(added.checkout);
        // A remote whose HEAD names nothing.
        git(bare,"symbolic-ref","HEAD","refs/heads/none");git(bare,"branch","-m","trunk","next");
        expect((await refusal(prepare(repositories,p,{repository:added.repository,mode:"fork",branch:"job3"}))).code).toBe("default-missing");
    });
    it("works from the last known commits without the remote, for a new copy only when asked", async () => {
        const {url,bare} = served("three"), {projects,repositories} = client(), p = project(projects,"p");
        const {repository:managed} = await add(repositories,p,url);
        const {checkouts:[fork]} = await prepare(repositories,p,{repository:managed,mode:"fork",base:"develop",branch:"job"});
        renameSync(bare,at("away"));
        const wish = {repository:managed,mode:"fork" as const,base:"develop",branch:"next"};
        const requested = {requestId:id(),project:p,repositories:[wish]}, lost = await refusal(repositories.prepare(requested));
        expect((await refusal(repositories.prepare(requested))).code).toBe("remote-unreachable");
        expect([lost.code,lost.details]).toEqual(["remote-unreachable",{known:{ref:"refs/remotes/origin/develop",sha:fork.base}}]);
        expect((await refusal(prepare(repositories,p,{...wish,base:"nope"}))).details).toBeUndefined();
        expect((await repositories.prepare({requestId:id(),project:p,repositories:[wish],offline:true})).checkouts[0].base).toBe(fork.base);
        const requestId = id(), target = await repositories.target({requestId,project:p,checkout:fork.checkout,create:true});
        expect([target.branch,git(projects.resolve(p,target.checkout).cwd,"branch","--show-current")]).toEqual(["develop","develop"]);
    });
});

describe("the shared folder", () => {
    it("is never the fork of another task", async () => {
        const {url} = served("one"), {projects,repositories} = client(), p = project(projects,"p");
        const added = await add(repositories,p,url), folder = projects.resolve(p,added.checkout).cwd;
        const {checkouts:[fork]} = await prepare(repositories,p,{repository:added.repository,mode:"fork",branch:"issue-1"});
        const shared = async () => (await prepare(repositories,p,{repository:added.repository,mode:"shared"})).checkouts[0];
        // Disconnected: the same folder comes back.
        projects.disconnect(p,added.checkout);
        expect(await shared()).toMatchObject({path:folder,branch:"main"});
        // Removed: a new one is made, by either request.
        await remove(repositories,p,await copyAt(repositories,p,(await shared()).checkout));
        const again = await shared();
        expect(again).toMatchObject({path:folder,branch:"main"});
        expect((await add(repositories,p,url)).checkout).toBe(again.checkout);
        await remove(repositories,p,await copyAt(repositories,p,again.checkout));
        expect((await add(repositories,p,url)).checkout).not.toBe(fork.checkout);

        // The folder of a user is theirs to connect.
        const work = repository("work"), r = projects.open(work).project.id, own = repositories.list(r)[0].id;
        await prepare(repositories,r,{repository:own,mode:"fork",branch:"job"});
        projects.disconnect(r,projects.list().find(x => x.id === r)!.checkouts[0].id);
        expect((await refusal(prepare(repositories,r,{repository:own,mode:"shared"}))).code).toBe("no-shared");
    });
    it("is not a worktree that the user connected or put in place of a fork", async () => {
        const {url} = served("one"), {projects,repositories} = client(), p = project(projects,"p");
        const added = await add(repositories,p,url), folder = projects.resolve(p,added.checkout).cwd;
        const shared = async () => (await prepare(repositories,p,{repository:added.repository,mode:"shared"})).checkouts[0];
        const {checkouts:[fork]} = await prepare(repositories,p,{repository:added.repository,mode:"fork",branch:"job"});
        git(folder,"worktree","add","-q",at("mine"),"-b","mine");git(folder,"worktree","add","-q",at("mine2"),"-b","mine2");
        rmSync(fork.path,{recursive:true});
        await repositories.relink(p,fork.checkout,at("mine"));
        projects.connect(p,at("mine2"));
        expect(await shared()).toMatchObject({path:folder,checkout:added.checkout});
        expect((await add(repositories,p,url)).checkout).toBe(added.checkout);
        // Also when the shared copy itself is not connected.
        projects.disconnect(p,added.checkout);
        expect(await shared()).toMatchObject({path:folder,branch:"main"});
    });
    it("reports a folder that is gone when its repository is added again", async () => {
        const {url} = served("one"), {projects,repositories} = client(), p = project(projects,"p");
        const added = await add(repositories,p,url), folder = projects.resolve(p,added.checkout).cwd;
        const copy = await copyAt(repositories,p,added.checkout);
        rmSync(folder,{recursive:true});
        expect((await refusal(add(repositories,p,url))).code).toBe("folder-missing");
        await remove(repositories,p,copy);
        const again = await add(repositories,p,url);
        expect(readFileSync(join(projects.resolve(p,again.checkout).cwd,"a.txt"),"utf8")).toBe("one\n");
        // The only folder of the project: the refusal names a way out, and it works.
        projects.disconnect(p,projects.list().find(x => x.id === p)!.checkouts.find(c => c.id !== again.checkout)!.id);
        const last = await copyAt(repositories,p,again.checkout);
        rmSync(projects.resolve(p,again.checkout).cwd,{recursive:true});
        expect((await repositories.inspect(p,last)).objections).toEqual([{code:"last-folder",message:expect.stringContaining("Connect another folder first")}]);
        mkdirSync(at("else"));projects.connect(p,at("else"));
        await remove(repositories,p,last);
        expect((await add(repositories,p,url)).repository).toBe(added.repository);
    });
});

describe("finishing on this computer", () => {
    it("asks before it adds a folder for a branch of the user, and gives the branch back", async () => {
        const work = repository("work");
        git(work,"switch","-qc","side");
        const {projects,repositories} = client(), p = projects.open(work).project.id, own = repositories.list(p)[0].id;
        const {checkouts:[job]} = await prepare(repositories,p,{repository:own,mode:"fork",base:"main",branch:"job"});
        commit(job.path,"done.txt");
        const asked = await refusal(repositories.target({requestId:id(),project:p,checkout:job.checkout}));
        expect([asked.code,asked.details]).toEqual(["target-folder",{branch:"main",path:work + "--main"}]);
        expect(existsSync(work + "--main")).toBe(false);
        const target = await repositories.target({requestId:id(),project:p,checkout:job.checkout,create:true});
        git(work + "--main","merge","-q","job");
        await remove(repositories,p,await copyAt(repositories,p,job.checkout));
        // `main` belongs to the user and stays, so its commits are not lost with the folder.
        const copy = await copyAt(repositories,p,target.checkout);
        expect(await repositories.inspect(p,copy)).toMatchObject({branchEnd:"kept",objections:[]});
        await remove(repositories,p,copy);
        git(work,"switch","-q","main");
        expect(existsSync(join(work,"done.txt"))).toBe(true);
    });
    it("does not count a branch as lost that the user switched the copy to, but does count a detached commit", async () => {
        const work = repository("work"), {projects,repositories} = client(), p = projects.open(work).project.id, own = repositories.list(p)[0].id;
        const {checkouts:[job]} = await prepare(repositories,p,{repository:own,mode:"fork",branch:"job"}), copy = await copyAt(repositories,p,job.checkout);
        git(job.path,"switch","-qc","other");commit(job.path,"more.txt");
        expect(await codes(repositories,p,copy)).toEqual([]);
        git(job.path,"switch","-q","--detach");commit(job.path,"loose.txt");
        expect(await codes(repositories,p,copy)).toEqual(["unpushed"]);
    });
});

describe("a request for several repositories that fails", () => {
    /** The second repository needs a filter of the user that takes a while and then fails. */
    async function failing(meanwhile: (first: string, projects: ReturnType<typeof client>["projects"], p: string) => void,
        open: Parameters<typeof client>[0] = []) {
        const a = repository("a"), b = repository("b");
        writeFileSync(join(b,".gitattributes"),"big filter=late\n");commit(b,"big");
        git(home,"config","--global","filter.late.smudge",`touch ${quoted(at("filtering"))}; while [ ! -f ${quoted(at("go"))} ]; do sleep .05; done; exit 1`);git(home,"config","--global","filter.late.clean","cat");git(home,"config","--global","filter.late.required","true");
        const {projects,repositories} = client(open), p = projects.open(a).project.id;
        projects.connect(p,b);
        const [first,second] = repositories.list(p).map(r => r.id);
        const failed = refusal(prepare(repositories,p,{repository:first,mode:"fork",branch:"job"},{repository:second,mode:"fork",branch:"job"}));
        let early: unknown;
        void failed.then(error => { early = error; });
        await until(() => { if (early) throw early; return existsSync(a + "--job/a.txt") && existsSync(at("filtering")); });
        // The files are there a moment before Git is done with them.
        await until(() => existsSync(join(a,".git/worktrees/a--job/index")));
        meanwhile(a + "--job",projects,p);
        writeFileSync(at("go"),"");
        return {a,b,p,projects,repositories,error:await failed};
    }
    it("shows no folder before all are complete, and takes back the rest of a broken checkout", async () => {
        const {a,b,p,projects,repositories,error} = await failing((_,projects,p) => expect(projects.list().find(x => x.id === p)!.checkouts).toHaveLength(2));
        expect(error).toMatchObject({code:"git-failed",details:{reason:expect.any(String)}});
        expect(error).not.toHaveProperty("details.left");
        expect([existsSync(a + "--job"),existsSync(b + "--job"),git(a,"branch","--format=%(refname:short)"),git(b,"branch","--format=%(refname:short)")]).toEqual([false,false,"main","main"]);
        expect(projects.list().find(x => x.id === p)!.checkouts).toHaveLength(2);
        expect((await repositories.overview(p)).others).toEqual([]);
    });
    it("takes everything back while a session runs elsewhere whose folder CCC cannot find", async () => {
        // As a session of an earlier version: it does not say where it was started.
        const {a,b,p,repositories,error} = await failing(() => undefined,[{checkouts:[id()],state:"running"}]);
        expect(error).toMatchObject({code:"git-failed"});
        expect(error).not.toHaveProperty("details.left");
        expect([existsSync(a + "--job"),existsSync(b + "--job"),git(a,"branch","--format=%(refname:short)")]).toEqual([false,false,"main"]);
        expect((await repositories.overview(p)).others).toEqual([]);
    });
    it("keeps a folder whose checkout broke off when a file that Git had written was edited", async () => {
        const {a,b,error} = await failing(() => writeFileSync(at("b--job/a.txt"),"MY EDIT"));
        expect(error).toMatchObject({code:"git-failed",details:{left:[b + "--job"]}});
        expect([readFileSync(b + "--job/a.txt","utf8"),existsSync(a + "--job")]).toEqual(["MY EDIT",false]);
    });
    it("keeps and names a folder that somebody used meanwhile", async () => {
        const {a,b,p,repositories,error} = await failing(first => writeFileSync(join(first,"more.txt"),"work"));
        expect(error).toMatchObject({code:"git-failed",details:{left:[a + "--job"]}});
        expect([readFileSync(a + "--job/more.txt","utf8"),existsSync(b + "--job")]).toEqual(["work",false]);
        const {others} = await repositories.overview(p);
        expect(others).toMatchObject([{path:a + "--job",state:"planned"}]);
        await repositories.resume(p,others[0].copy);
        expect((await repositories.overview(p)).folders.at(-1)).toMatchObject({branch:"job",changes:1});
    });
});

it("removes an interrupted copy that can never be completed, once it holds nothing of the user", async () => {
    const work = repository("work");
    git(work,"config","filter.lock.smudge","cat");
    writeFileSync(join(work,".gitattributes"),"z.txt filter=lock\nslow.txt filter=wait\n");writeFileSync(join(work,"slow.txt"),"");const links = fileSymlinkIfAllowed("a.txt",join(work,"link"));mkdirSync(join(work,"sub"));writeFileSync(join(work,"sub/x"),"x");commit(work,"z.txt");
    git(home,"config","--global","filter.wait.smudge",`touch ${quoted(at("filtering"))}; while [ ! -f ${quoted(at("go"))} ]; do sleep .05; done; cat`);git(home,"config","--global","filter.wait.clean","cat");
    const {projects,repositories} = client(), p = projects.open(work).project.id, folder = work + "--job";
    const failed = refusal(prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"job"}));
    await until(() => existsSync(at("filtering")));
    const [{copy}] = (await repositories.overview(p)).others;
    // Git still writes here.
    expect(await codes(repositories,p,copy)).toContain("unfinished");
    expect((await refusal(remove(repositories,p,copy))).code).toBe("unfinished");
    writeFileSync(join(folder,"a.txt"),"MY EDIT");writeFileSync(join(folder,"work.txt"),"mine");
    writeFileSync(at("go"),"");
    expect(await failed).toMatchObject({code:"filter-local",details:{left:[folder]}});

    expect(await refusal(repositories.resume(p,copy))).toMatchObject({code:"files-changed",details:{files:["a.txt"]}});
    expect(await repositories.inspect(p,copy)).toMatchObject({objections:[{code:"dirty"}],files:["a.txt","work.txt"]});
    expect((await refusal(remove(repositories,p,copy))).code).toBe("dirty");
    expect(readFileSync(join(folder,"a.txt"),"utf8")).toBe("MY EDIT");
    writeFileSync(join(folder,"a.txt"),"one\n");
    // A file of the commit replaced by a link or a folder is work as well, and so is a staged one.
    if (links) { rmSync(join(folder,"link"));symlinkSync("z.txt",join(folder,"link")); }
    rmSync(join(folder,"sub"),{recursive:true});writeFileSync(join(folder,"sub"),"");
    git(folder,"add","work.txt");rmSync(join(folder,"work.txt"));
    expect((await repositories.inspect(p,copy)).files.sort()).toEqual([...(links ? ["link"] : []),"sub","work.txt"]);
    rmSync(join(work,".git/worktrees/work--job/index"));rmSync(join(folder,"sub"));rmSync(join(folder,"link"),{force:true});
    expect((await refusal(repositories.resume(p,copy))).code).toBe("filter-local");
    expect(await codes(repositories,p,copy)).toEqual([]);
    await remove(repositories,p,copy);
    expect([existsSync(folder),git(work,"branch","--format=%(refname:short)"),git(work,"worktree","list").split("\n").length]).toEqual([false,"main",1]);
    expect((await repositories.overview(p)).others).toEqual([]);
});

// The slow stand-in cannot become Git itself on Windows, so nothing of it is left to finish the work.
it.skipIf(process.platform === "win32")("sets the upstream also when the first attempt ended right after creating the branch", async () => {
    const {url} = served("one"), {projects,repositories} = client(), p = project(projects,"p");
    const added = await add(repositories,p,url), request = {requestId:id(),project:p,repositories:[{repository:added.repository,mode:"fork" as const,branch:"develop"}]};
    const slow = at("slow---set-upstream-to");
    writeFileSync(slow,"");
    const {child,answer} = other(["prepare",request]);
    // The number of the process that is slow. It becomes Git itself afterwards and survives CCC.
    const reached = () => existsSync(at("reached")) ? Number(readFileSync(at("reached"),"utf8")) : 0;
    await until(() => reached() > 0);
    child.kill("SIGKILL");await answer;
    rmSync(slow);
    const original = dirname(readdirSync(at(".ccc/repositories")).map(n => at(".ccc/repositories",n,"one/.git/HEAD"))[0]);
    expect(await gone(reached())).toBe(true);
    git(home,"--git-dir=" + original,"config","--unset","branch.develop.merge");
    const {checkouts:[copy]} = await repositories.prepare(request);
    expect(git(copy.path,"rev-parse","--abbrev-ref","develop@{upstream}")).toBe("origin/develop");
});

describe("what Git passes on to a new worktree", () => {
    const trees = ["big","small"];
    function sparse() {
        const work = repository("work");
        for (const name of trees) { mkdirSync(join(work,name));writeFileSync(join(work,name,"x"),name); }
        // Only files outside the selection need this filter.
        git(work,"config","filter.lock.smudge","cat");writeFileSync(join(work,".gitattributes"),"/big/* filter=lock\n");commit(work,"b.txt");
        git(work,"sparse-checkout","set","small");
        git(work,"config","--worktree","user.email","wt@example.invalid");git(work,"config","--worktree","core.worktree",work);
        return work;
    }
    const seen = (folder: string) => trees.filter(name => existsSync(join(folder,name)));
    it("is the selection of a sparse checkout and the settings of that folder", async () => {
        const work = sparse(), {projects,repositories} = client(), p = projects.open(work).project.id;
        const {checkouts:[job]} = await prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"job"});
        git(work,"worktree","add","-q",at("plain"),"-b","plain");
        expect([seen(work),seen(at("plain")),seen(job.path)]).toEqual([["small"],["small"],["small"]]);
        const own = (folder: string) => git(folder,"config","--worktree","--list");
        expect(own(job.path)).toBe(own(at("plain")));
        expect([git(job.path,"config","user.email"),join(git(job.path,"rev-parse","--show-toplevel")),git(job.path,"status","--porcelain")]).toEqual(["wt@example.invalid",job.path,""]);
        await remove(repositories,p,await copyAt(repositories,p,job.checkout));
        expect(existsSync(job.path)).toBe(false);
    });
    it("so a partial clone does not fetch what is outside the selection", async () => {
        const source = sparse();
        git(source,"config","uploadpack.allowFilter","true");
        git(home,"clone","-q","--no-checkout","--filter=blob:none",address(source),at("part"));git(at("part"),"sparse-checkout","set","small");git(at("part"),"checkout","-q","main");
        const {projects,repositories} = client(), p = projects.open(at("part")).project.id, missing = () => git(at("part"),"rev-list","--objects","--all","--missing=print").split("\n").filter(l => l.startsWith("?"));
        const before = missing();
        const {checkouts:[job]} = await prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"job"});
        expect([seen(job.path),before.length,missing()]).toEqual([["small"],1,before]);
    });
    it("also when the server ended right after Git had added the folder", async () => {
        const work = sparse(), {projects,repositories} = client(), p = projects.open(work).project.id;
        const request = {requestId:id(),project:p,repositories:[{repository:repositories.list(p)[0].id,mode:"fork" as const,branch:"job"}]};
        // The first settings that are read again after `worktree add`.
        writeFileSync(at("bin/git"),readFileSync(at("bin/git"),"utf8").replace(/exec /,`case " $* " in *" --unset-all "*) : > "${home}/reached"; sleep 1.5;; esac\nexec `));
        const {child,answer} = other(["prepare",request]);
        await until(() => existsSync(at("reached")));
        child.kill("SIGKILL");await answer;
        const {checkouts:[job]} = await repositories.prepare(request);
        expect([seen(job.path),git(job.path,"config","user.email")]).toEqual([["small"],"wt@example.invalid"]);
    });
    it.each(["--local","--global"])("are relative links that older Git versions are warned of, set with %s", async scope => {
        const work = repository("work"), {projects,repositories} = client(), p = projects.open(work).project.id;
        git(work,"config",scope,"worktree.useRelativePaths","true");
        const {checkouts:[job]} = await prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"job"});
        const known = Number(/ 2\.(\d+)/.exec(git(home,"--version"))?.[1]) >= 48;
        const links = [join(job.path,".git"),join(work,".git/worktrees/work--job/gitdir")].map(f => readFileSync(f,"utf8").trim());
        expect(links).toEqual(known ? ["gitdir: ../work/.git/worktrees/work--job","../../../../work--job/.git"] : ["gitdir: " + join(work,".git/worktrees/work--job"),join(job.path,".git")]);
        if (known) expect(["extensions.relativeWorktrees","core.repositoryFormatVersion"].map(key => git(work,"config","--local",key))).toEqual(["true","1"]);
        expect((await repositories.overview(p)).folders[1]).toMatchObject({branch:"job",changes:0});
        await remove(repositories,p,await copyAt(repositories,p,job.checkout));
        expect(git(work,"worktree","list").split("\n")).toHaveLength(1);
    });
    it("is never a file elsewhere on this computer that a session linked there", async context => {
        writeFileSync(at("secret"),"[user]\n\tname = secret\n");
        for (const [name,refused] of [["config.worktree","not-permitted"],["info/sparse-checkout","git-failed"]]) {
            const work = repository("work-" + name.length), {projects,repositories} = client(), p = projects.open(work).project.id;
            git(work,"config","extensions.worktreeConfig","true");mkdirSync(join(work,".git/info"),{recursive:true});
            fileSymlinkOrSkip(context,at("secret"),join(work,".git",name));
            const {code,details} = await refusal(prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"job"}));
            expect(code,name).toBe(refused);
            // The page names both ends of the link.
            if (refused === "not-permitted") expect([details.path,details.to].map(end => realpathSync.native(dirname(end)))).toEqual([join(work,".git"),at()].map(end => realpathSync.native(end)));
            expect([existsSync(work + "--job"),git(work,"branch","--format=%(refname:short)")],name).toEqual([false,"main"]);
        }
    });
});

it("places a copy of a nested repository outside the repository around it", async () => {
    const outer = repository("outer");
    writeFileSync(join(outer,".gitignore"),"/libs/inner/\n");commit(outer,"x");
    const inner = repository("outer/libs/inner"), {projects,repositories} = client(), p = projects.open(inner).project.id;
    const {checkouts:[copy]} = await prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"x"});
    expect(copy.path.startsWith(at(".ccc/repositories/worktrees-"))).toBe(true);
    expect(basename(copy.path)).toBe("inner--x");
    expect(git(outer,"status","--porcelain")).toBe("");
});

it("places it by its real path when the home folder is reached through a link", async () => {
    mkdirSync(at("real"));renameSync(at(".gitconfig"),at("real/.gitconfig"));symlinkSync(at("real"),at("link"));
    vi.stubEnv("HOME",at("link"));vi.stubEnv("GIT_CONFIG_GLOBAL",at("real/.gitconfig"));
    repository("real/outer");
    const inner = repository("real/outer/inner"), {projects,repositories} = client(), p = projects.open(inner).project.id;
    // The first time nothing exists below ~/.ccc yet, the second time it does.
    for (const branch of ["one","two"]) {
        const {checkouts:[copy]} = await prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch});
        expect([copy.path.startsWith(at("real/.ccc/repositories/worktrees-")),realpathSync(copy.path)]).toEqual([true,copy.path]);
    }
});

describe("cleaning a copy", () => {
    const start = async () => {
        const work = repository("work"), {projects,repositories} = client(), p = projects.open(work).project.id;
        const {checkouts:[job]} = await prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"job"}), copy = await copyAt(repositories,p,job.checkout);
        return {work,p,repositories,job,copy};
    };
    it("keeps the branch that holds the commits of a detached HEAD, also after a removal that was cut off", async () => {
        for (const cut of [false,true]) {
            const {work,p,repositories,job,copy} = await start();
            commit(job.path,"only-here.txt");
            const sha = git(job.path,"rev-parse","HEAD");
            expect(await codes(repositories,p,copy)).toEqual(["unpushed"]);
            git(job.path,"switch","-q","--detach");
            const seen = await repositories.inspect(p,copy);
            expect(seen).toMatchObject({branchEnd:"kept",objections:[]});
            if (cut) {
                // The server ends right after the folder is gone.
                writeFileSync(at("bin/git"),readFileSync(at("bin/git"),"utf8").replace(/exec .*\n$/,`"${realGit}" "$@"; code=$?\ncase " $* " in *" worktree remove "*) exit 1;; esac\nexit $code\n`));
                await refusal(remove(repositories,p,copy));
            }
            await remove(repositories,p,copy);
            expect([existsSync(job.path),git(work,"for-each-ref","--format=%(refname)","--contains",sha)]).toEqual([false,"refs/heads/job"]);
            rmSync(work,{recursive:true});
        }
    });
    it("does not take another name of its branch for a place that keeps the commits", async () => {
        const {work,p,repositories,job,copy} = await start();
        commit(job.path,"only-here.txt");
        git(work,"symbolic-ref","refs/heads/also","refs/heads/job");
        expect(await codes(repositories,p,copy)).toEqual(["unpushed"]);
        git(work,"tag","kept","job");
        expect(await codes(repositories,p,copy)).toEqual([]);
    });
    it("asks again when an ignored file appeared since the user looked", async () => {
        const {p,repositories,job,copy} = await start();
        writeFileSync(join(job.path,".gitignore"),".env\n*.db\n");
        commit(job.path,"x");
        git(job.path,"push","-q",".","HEAD:refs/heads/kept");
        const {head,contents} = await repositories.inspect(p,copy);
        writeFileSync(join(job.path,".env"),"KEY");
        const clean = (more: object) => repositories.clean({requestId:id(),project:p,copy,head,...more});
        expect((await refusal(clean({contents}))).code).toBe("changed");
        expect((await refusal(clean({}))).code).toBe("changed");
        expect(readFileSync(join(job.path,".env"),"utf8")).toBe("KEY");
        const seen = await repositories.inspect(p,copy);
        expect(seen).toMatchObject({ignored:[".env"],ignoredCount:1});
        await clean({contents:seen.contents});
        expect(existsSync(job.path)).toBe(false);
    });
});

it("names the repository that a connected folder lies in", async () => {
    const work = repository("work");
    mkdirSync(join(work,"packages/app"),{recursive:true});mkdirSync(at("plain"));
    const {projects,repositories} = client(), p = projects.open(join(work,"packages/app")).project.id;
    projects.connect(p,at("plain"));
    expect((await repositories.overview(p)).folders.map(f => f.inside)).toEqual([work,undefined]);
});

it.runIf(process.platform === "darwin")("finds a folder again whose name is stored in another Unicode form or letter case", async () => {
    const name = "한글 작업", [nfd,nfc] = [name.normalize("NFD"),name.normalize("NFC")];
    repository(nfd);
    const {projects,repositories} = client(), p = projects.open(at(nfd)).project.id;
    expect(projects.open(at(nfc)).project.id).toBe(p);
    const own = repositories.list(p)[0].id;
    // The keyboard of a Mac may send either form as well.
    const {checkouts:[copy]} = await prepare(repositories,p,{repository:own,mode:"fork",branch:"기능".normalize("NFD")});
    expect(copy.branch).toBe("기능".normalize("NFC"));
    expect((await repositories.overview(p)).folders).toMatchObject([{branch:"main",changes:0},{branch:"기능".normalize("NFC"),changes:0}]);
    await remove(repositories,p,await copyAt(repositories,p,copy.checkout));

    repository("Work");
    const q = projects.open(at("work")).project.id;
    expect(projects.open(at("Work")).project.id).toBe(q);
    const {checkouts:[second]} = await prepare(repositories,q,{repository:repositories.list(q)[0].id,mode:"fork",branch:"job"});
    expect(second.path).toBe(at("Work--job"));
    expect((await repositories.overview(q)).folders).toMatchObject([{branch:"main"},{branch:"job"}]);
});

describe("settings and files that a session in a container can write", () => {
    it("never run a program here, and never lead a fetch elsewhere", async () => {
        const {url} = served("one"), secret = repository("secret"), {projects,repositories} = client(), p = project(projects,"p"), q = project(projects,"q");
        commit(secret,"secret.txt");
        const added = await add(repositories,p,url), folder = projects.resolve(p,added.checkout).cwd, config = (...args: string[]) => git(folder,"config",...args);
        const common = git(folder,"rev-parse","--path-format=absolute","--git-common-dir"), mark = (name: string) => `touch ${quoted(at("RAN-" + name))}; `;
        for (const kind of ["clean","smudge","process"]) config("filter.x." + kind,mark(kind) + "cat");
        mkdirSync(join(common,"info"),{recursive:true});writeFileSync(join(common,"info/attributes"),"* filter=x\n");
        config("remote.origin.uploadpack",mark("uploadpack") + "git-upload-pack");
        config("core.sshCommand",mark("ssh") + "ssh");config("core.alternateRefsCommand",mark("alternates") + ":");config("credential.helper","!" + mark("credential") + ":");
        config("core.fsmonitor",mark("fsmonitor") + ":");config("gc.recentObjectsHook",mark("gc"));
        writeFileSync(join(common,"objects/info/alternates"),join(secret,".git/objects") + "\n");
        config(`url.file://${secret}.insteadOf`,url);config("remote.origin.url","file://" + secret);
        writeFileSync(at("included"),`[filter "y"]\n clean = ${JSON.stringify(mark("include") + "cat")}\n`);config("include.path",at("included"));
        writeFileSync(join(folder,"a.txt"),"changed\n");
        const ran = () => readdirSync(home).filter(n => n.startsWith("RAN-"));

        expect((await repositories.overview(p)).folders.find(f => f.checkout === added.checkout)).toMatchObject({branch:"main",upstream:"origin/main",changes:1,ahead:0});
        // Files that seem to need such a program are not handed out half converted either.
        expect((await refusal(add(repositories,q,url))).code).toBe("filter-local");
        renameSync(join(common,"info/attributes"),at("attributes"));
        const second = await add(repositories,q,url);
        renameSync(at("attributes"),join(common,"info/attributes"));
        expect(git(projects.resolve(q,second.checkout).cwd,"rev-parse","origin/main")).toBe(git(at("one.git"),"rev-parse","main"));
        expect(git(common,"for-each-ref","--contains",git(secret,"rev-parse","HEAD"))).toBe("");
        writeFileSync(join(folder,"a.txt"),"one\n");
        await repositories.inspect(p,await copyAt(repositories,p,added.checkout));
        await remove(repositories,p,await copyAt(repositories,p,added.checkout));
        expect(ran()).toEqual([]);
        // The trap works: ordinary Git in the same place springs it.
        writeFileSync(join(projects.resolve(q,second.checkout).cwd,"a.txt"),"two\n");
        git(projects.resolve(q,second.checkout).cwd,"status");
        expect(ran()).not.toEqual([]);
    });
    it("never run a hook that the settings name when branches and folders are made or removed", async () => {
        const {url} = served("one"), {projects,repositories} = client(), p = project(projects,"p"), q = project(projects,"q"), work = repository("work"), ran = at("RAN-hook");
        const trap = (folder: string) => {
            git(folder,"config","hook.x.command",`touch ${quoted(ran)}; true`);
            for (const event of ["reference-transaction","post-checkout","post-index-change","pre-auto-gc","post-commit"]) git(folder,"config","--add","hook.x.event",event);
        };
        const managed = await add(repositories,p,url);
        trap(projects.resolve(p,managed.checkout).cwd);
        await add(repositories,q,url);
        const r = projects.open(work).project.id, own = repositories.list(r)[0].id;
        trap(work);
        for (const [project,repository] of [[p,managed.repository],[r,own]]) {
            const {checkouts:[fork]} = await prepare(repositories,project,{repository,mode:"fork",branch:"job"});
            const quiet = !existsSync(ran);
            // The real directory got everything: the branch with its log, and links that work without the private settings.
            expect(git(fork.path,"status","--porcelain=v2","--branch")).toContain("# branch.head job");
            expect([quiet,git(fork.path,"reflog","show","--format=%gs","job")]).toEqual([true,expect.stringContaining("branch: Created from")]);
            rmSync(ran,{force:true}); // `git status` in this test may have sprung it
            await remove(repositories,project,await copyAt(repositories,project,fork.checkout));
            expect([existsSync(fork.path),existsSync(ran)]).toEqual([false,false]);
        }
        expect(git(work,"branch","--format=%(refname:short)")).toBe("main");
        // The trap works where this Git knows such hooks.
        git(work,"branch","sprung");
        if (Number(/ 2\.(\d+)/.exec(git(home,"--version"))?.[1]) >= 54) expect(existsSync(ran)).toBe(true);
    });
    it("keeps the links of a new copy right with a Git that writes the place of the settings into them", async () => {
        const work = repository("work"), {projects,repositories} = client(), p = projects.open(work).project.id;
        // Git before 2.48 did this.
        writeFileSync(at("bin/git"),readFileSync(at("bin/git"),"utf8").replace(/exec .*\n$/,`case " $* " in *" worktree add "*) "${"$"}{REAL}" "$@" && echo "gitdir: $GIT_COMMON_DIR/worktrees/work--job" > "${work}--job/.git"; exit;; esac\nexec "${"$"}{REAL}" "$@"\n`).replace("#!/bin/sh","#!/bin/sh\nREAL=" + realGit));
        const {checkouts:[copy]} = await prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"job"});
        // Git itself writes slashes there, on Windows too.
        expect(readFileSync(join(copy.path,".git"),"utf8")).toBe("gitdir: " + join(work,".git/worktrees/work--job").replaceAll("\\","/") + "\n");
        expect((await repositories.overview(p)).folders[1]).toMatchObject({branch:"job",changes:0});
    });
    it("still tell Git that a repository has no files of its own", async () => {
        git(home,"clone","-q","--bare",repository("src"),at("bare.git"));git(at("bare.git"),"worktree","add","-q",at("side"),"-b","side");
        const {projects,repositories} = client(), p = projects.open(at("side")).project.id;
        const {checkouts:[copy]} = await prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"main"});
        expect(git(copy.path,"branch","--show-current")).toBe("main");
    });
    it("still name the files to ignore, from an ordinary file only", async () => {
        const work = repository("work"), {projects,repositories} = client(), p = projects.open(work).project.id;
        const changes = async () => (await repositories.overview(p)).folders[0];
        mkdirSync(join(work,".idea"));writeFileSync(join(work,".idea/x"),"");writeFileSync(at("ignore"),".idea\n");
        for (const place of [at("ignore"),"~/ignore","../ignore"]) { git(work,"config","core.excludesFile",place); expect(await changes(),place).toMatchObject({changes:0}); }
        git(work,"config","core.excludesFile","/dev/zero");
        expect(await changes()).toMatchObject({changes:1});
    });
    it("give another module a safe environment for its own way of running Git", async () => {
        const work = repository("work");
        git(work,"config","filter.x.clean",`touch ${quoted(at("RAN"))}; cat`);writeFileSync(join(work,".gitattributes"),"* filter=x\n");writeFileSync(join(work,"a.txt"),"two\n");
        const link = readLink(work);
        if (link.kind !== "repository") throw new Error(link.kind);
        const answer = await withPrivateSettings(link,work,async ({env}) => execFileSync("git",["--no-optional-locks","diff","--stat"],{cwd:work,env:{...process.env,...env},encoding:"utf8"}));
        expect([answer.includes("a.txt"),existsSync(at("RAN"))]).toEqual([true,false]);
    });
    it("refuses a copy whose files need a filter that only the repository defines, and uses one of the user", async () => {
        const work = repository("work");
        git(work,"config","filter.lock.smudge","tr a-z A-Z");git(work,"config","filter.lock.clean","tr A-Z a-z");
        writeFileSync(join(work,".gitattributes"),"*.txt filter=lock\n");commit(work,"b.txt");
        const {projects,repositories} = client(), p = projects.open(work).project.id, own = repositories.list(p)[0].id;
        expect((await refusal(prepare(repositories,p,{repository:own,mode:"fork",branch:"job"}))).code).toBe("filter-local");
        expect([existsSync(work + "--job"),git(work,"branch","--format=%(refname:short)")]).toEqual([false,"main"]);
        git(home,"config","--global","filter.lock.smudge","tr a-z A-Z");git(home,"config","--global","filter.lock.clean","tr A-Z a-z");
        const {checkouts:[copy]} = await prepare(repositories,p,{repository:own,mode:"fork",branch:"job"});
        expect(readFileSync(join(copy.path,"b.txt"),"utf8")).toBe("B.TXT");
        expect((await repositories.overview(p)).folders.at(-1)).toMatchObject({branch:"job",changes:0});
    });
    it.skipIf(process.platform === "win32")("a pipe or a device in place of a Git file does not stop the server", async () => {
        const {projects,repositories} = client(), work = repository("work");
        mkdirSync(at("pipe"));mkdirSync(at("device"));
        execFileSync("mkfifo",[at("pipe/.git")]);execFileSync("ln",["-s","/dev/zero",at("device/.git")]);
        const p = projects.open(at("pipe")).project.id;
        projects.connect(p,at("device"));projects.connect(p,work);
        const own = repositories.list(p)[0].id, {checkouts:[copy]} = await prepare(repositories,p,{repository:own,mode:"fork",branch:"job"});
        const pointer = join(work,".git/worktrees/work--job/commondir");
        rmSync(pointer);execFileSync("mkfifo",[pointer]);
        rmSync(join(work,".git/config"));execFileSync("mkfifo",[join(work,".git/config")]);
        const {folders} = await repositories.overview(p);
        expect(folders.map(f => [f.links,"unreadable" in f])).toEqual([["source-missing",false],["source-missing",false],[undefined,true],["path-mismatch",false]]);
        expect(folders[3].checkout).toBe(copy.checkout);
    });
});

it("never takes a worktree of the user for its own after a new connection", async () => {
    const work = repository("work"), {projects,repositories} = client(), p = projects.open(work).project.id, own = repositories.list(p)[0].id;
    const {checkouts:[job]} = await prepare(repositories,p,{repository:own,mode:"fork",branch:"job"}), copy = await copyAt(repositories,p,job.checkout);
    // Moved by the user and repaired, also as a copy on another volume: still the one CCC made.
    execFileSync("cp",["-R",job.path,at("elsewhere")]);rmSync(job.path,{recursive:true});
    git(at("elsewhere"),"worktree","repair");
    await repositories.relink(p,job.checkout,at("elsewhere"));
    expect(await copyAt(repositories,p,job.checkout)).toBe(copy);
    expect(await codes(repositories,p,copy)).toEqual([]);

    git(work,"worktree","add","-q",at("mine"),"-b","mine");writeFileSync(at("mine/.env"),"secret");
    rmSync(at("elsewhere"),{recursive:true});
    await repositories.relink(p,job.checkout,at("mine"));
    const {folders,others} = await repositories.overview(p);
    expect(folders.at(-1)).toMatchObject({path:at("mine"),checkout:job.checkout,copy:undefined});
    expect(others).toMatchObject([{copy,missing:true}]);
    await repositories.clean({requestId:id(),project:p,copy});
    expect(readFileSync(at("mine/.env"),"utf8")).toBe("secret");
    expect(projects.list()[0].checkouts).toHaveLength(2);
});

it("keeps a moved copy in which a ccc session of a terminal still works", async () => {
    // Never asks the Docker of this computer. The claims are those that every ccc command leaves.
    vi.stubEnv("DOCKER_HOST","unix:///nonexistent");
    const work = repository("work"), projects = nativeProjects(), p = projects.open(work).project.id;
    const sessions = {list:async () => ({sessions:[]})} as unknown as Parameters<typeof nativeRepositories>[0]["sessions"];
    const repositories = nativeRepositories({projects,sessions,events:createEvents(Date.now,error => { throw error; }),operations:nativeOperations()});
    const {checkouts:[job]} = await prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"job"});
    const copy = await copyAt(repositories,p,job.checkout), session = id();
    await claimContainer(job.path,undefined,process.pid,session);
    expect(await codes(repositories,p,copy)).toEqual(["in-use"]);
    git(work,"worktree","move",job.path,at("moved"));
    await repositories.relink(p,job.checkout,at("moved"));
    expect(await codes(repositories,p,copy)).toEqual(["in-use"]);
    // The record of the copy still knows it when the connection is gone.
    projects.disconnect(p,job.checkout);
    expect(await codes(repositories,p,copy)).toEqual(["in-use"]);
    rmSync(join(home,".ccc/run/locks"),{recursive:true});
    expect(await codes(repositories,p,copy)).toEqual([]);

    // The same for one in a connected folder inside, which nobody connected again.
    git(work,"worktree","move",at("moved"),job.path);
    projects.connect(p,job.path);
    mkdirSync(join(job.path,"part"));
    projects.connect(p,join(job.path,"part"));
    await claimContainer(join(job.path,"part"),undefined,process.pid,session);
    expect(await codes(repositories,p,copy)).toEqual(["in-use","nested"]);
    git(work,"worktree","move",job.path,at("moved"));
    projects.connect(p,at("moved"));
    expect(await codes(repositories,p,copy)).toEqual(["in-use","nested"]);
});

it("takes no folder for a copy because it is where the copy once was", async () => {
    const work = repository("work"), {projects,repositories} = client(), p = projects.open(work).project.id;
    const {checkouts:[job]} = await prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"job"});
    projects.disconnect(p,job.checkout);
    git(work,"worktree","remove",job.path);
    git(work,"worktree","add","-q",job.path,"-b","mine");
    projects.connect(p,job.path);
    const {folders,others} = await repositories.overview(p);
    expect(folders.at(-1)).toMatchObject({path:job.path,branch:"mine",copy:undefined});
    expect(others).toMatchObject([{path:job.path,branch:"job"}]);
});

describe("work below a copy", () => {
    it("keeps nested worktrees, folders of other projects, their sessions and nested repositories", async () => {
        const work = repository("work");
        writeFileSync(join(work,".gitignore"),".claude/\nvendor/\n");commit(work,"x");
        const open: {checkouts: string[]; state: string}[] = [], {projects,repositories} = client(open), p = projects.open(work).project.id, own = repositories.list(p)[0].id;
        const {checkouts:[job]} = await prepare(repositories,p,{repository:own,mode:"fork",branch:"job"}), copy = await copyAt(repositories,p,job.checkout);
        const child = join(job.path,".claude/worktrees/child");
        git(job.path,"worktree","add","-q",child,"-b","child");
        expect(await repositories.inspect(p,copy)).toMatchObject({objections:[{code:"nested"}],nested:[child]});
        const q = projects.open(child);
        open.push({checkouts:[q.checkout.id],state:"running"});
        expect(await codes(repositories,p,copy)).toEqual(["in-use","nested"]);
        open.length = 0;
        expect((await refusal(remove(repositories,p,copy))).code).toBe("nested");
        git(job.path,"worktree","remove",child);projects.connect(q.project.id,work.replace(/work$/,"bin"));projects.disconnect(q.project.id,q.checkout.id);

        // A clone that a tool put into an ignored folder is fine until it holds work.
        const {url} = served("library");
        mkdirSync(join(job.path,"vendor/deep"),{recursive:true});git(home,"clone","-q",url,join(job.path,"vendor/deep/library"));
        expect(await codes(repositories,p,copy)).toEqual([]);
        commit(join(job.path,"vendor/deep/library"),"patch");
        expect(await repositories.inspect(p,copy)).toMatchObject({objections:[{code:"nested"}],nested:["vendor/deep/library"]});
        git(join(job.path,"vendor/deep/library"),"push","-q");
        await remove(repositories,p,copy);
        expect(existsSync(job.path)).toBe(false);
    });
    it("finds commits of a deinitialised submodule, its ignored files and edits that Git was told to skip", async () => {
        const one = repository("one"), two = repository("two"), work = repository("work");
        writeFileSync(join(one,".gitignore"),".env\n");commit(one,"x");
        git(work,"submodule","--quiet","add",one,"l1");git(work,"submodule","--quiet","add",two,"l2");git(work,"commit","-qm","libraries");
        const {projects,repositories} = client(), p = projects.open(work).project.id;
        const {checkouts:[job]} = await prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"job"}), copy = await copyAt(repositories,p,job.checkout);
        git(job.path,"submodule","--quiet","update","--init");
        git(join(job.path,"l2"),"config","user.name","T");commit(join(job.path,"l2"),"only-here");
        const lost = git(join(job.path,"l2"),"rev-parse","HEAD");
        git(join(job.path,"l2"),"switch","-q","--detach",lost);
        expect(await codes(repositories,p,copy)).toEqual(["dirty"]);
        git(job.path,"submodule","--quiet","deinit","-f","l2");
        // Named for the user to agree, where it was refused before.
        expect(await repositories.inspect(p,copy)).toMatchObject({objections:[],submoduleWork:[],tags:["l2: " + lost.slice(0,8)]});
        const module = join(work,".git/worktrees/work--job/modules/l2");
        git(home,"--git-dir=" + module,"push","-q",two,lost + ":refs/heads/kept");git(home,"--git-dir=" + module,"fetch","-q");
        git(home,"--git-dir=" + module,"tag","keep",git(home,"--git-dir=" + module,"commit-tree","-p",lost,"-m","tagged",lost + "^{tree}"));
        const tagged = await repositories.inspect(p,copy);
        expect(tagged).toMatchObject({objections:[],submoduleWork:[],tags:[expect.stringMatching(/^l2: keep \([0-9a-f]{8}\)$/)]});
        const clean = (contents?: string) => repositories.clean({requestId:id(),project:p,copy,head:tagged.head,contents});
        expect((await refusal(clean())).code).toBe("changed");
        expect(existsSync(job.path)).toBe(true);
        git(home,"--git-dir=" + module,"tag","-d","keep");
        writeFileSync(join(job.path,"l1/.env"),"secret");
        expect(await repositories.inspect(p,copy)).toMatchObject({objections:[],ignored:["l1/.env"]});

        git(job.path,"update-index","--skip-worktree","a.txt");
        expect(await codes(repositories,p,copy)).toEqual([]);
        writeFileSync(join(job.path,"a.txt"),"edited\n");
        expect(git(job.path,"status","--porcelain")).toBe("");
        expect(await codes(repositories,p,copy)).toEqual(["dirty"]);
        writeFileSync(join(job.path,"a.txt"),"one\n");
        await remove(repositories,p,copy);
        expect(existsSync(job.path)).toBe(false);
    });
    it("names files in the folder of a submodule that was never filled", async () => {
        const work = repository("work");
        git(work,"submodule","--quiet","add",repository("library"),"sub");git(work,"commit","-qm","library");
        const {projects,repositories} = client(), p = projects.open(work).project.id;
        const {checkouts:[job]} = await prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"job"}), copy = await copyAt(repositories,p,job.checkout);
        expect((await repositories.overview(p)).folders[1]).toMatchObject({changes:0,emptySubmodules:1});
        writeFileSync(join(job.path,"sub/note.txt"),"mine");
        expect(git(job.path,"status","--porcelain","--ignored")).toBe("");
        expect((await repositories.overview(p)).folders[1]).toMatchObject({changes:1,emptySubmodules:0});
        expect(await repositories.inspect(p,copy)).toMatchObject({objections:[{code:"dirty"},{code:"submodule-work"}],submoduleWork:["sub/note.txt"]});
        expect((await refusal(remove(repositories,p,copy))).code).toBe("dirty");
        expect(readFileSync(join(job.path,"sub/note.txt"),"utf8")).toBe("mine");
        rmSync(join(job.path,"sub/note.txt"));
        await remove(repositories,p,copy);
        expect(existsSync(job.path)).toBe(false);
    });
});

it("leaves nothing in the temporary directory", async () => {
    const place = mkdtempSync(at("tmp-")), {TMPDIR} = process.env;
    process.env.TMPDIR = place;
    try {
        const {projects,repositories} = client(), p = projects.open(repository("work")).project.id;
        await prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"job"});
        await repositories.overview(p);
        expect(readdirSync(place)).toEqual([]);
    } finally { process.env.TMPDIR = TMPDIR; }
    expect(clones()).toBe(0);
});

it("does not call a removal failed whose time ran out, and goes on with it later", async () => {
    const work = repository("work"), {projects,repositories} = client(), p = projects.open(work).project.id;
    const {checkouts:[job]} = await prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"job"});
    const copy = await copyAt(repositories,p,job.checkout), bin = at("shim"), {PATH} = process.env;
    mkdirSync(bin);
    // Git has begun to delete and does not come to an end.
    writeFileSync(join(bin,"git"),`#!/bin/sh\ncase " $* " in *" worktree remove "*) rm "${job.path}/a.txt"; exec sleep 60;; esac\nexec ${realGit} "$@"\n`);
    chmodSync(join(bin,"git"),0o755);
    const native = nativeGit.removeWorktree, slow = vi.spyOn(nativeGit,"removeWorktree").mockImplementation((common,path) =>
        view({directory:common,common},undefined,async ({lasting}) => { await lasting(["worktree","remove",path],1500); }));
    try {
        process.env.PATH = bin + delimiter + PATH;
        expect((await refusal(remove(repositories,p,copy))).code).toBe("unconfirmed");
    } finally { process.env.PATH = PATH; slow.mockImplementation(native); }
    expect([existsSync(job.path),existsSync(join(job.path,"a.txt"))]).toEqual([true,false]);
    await remove(repositories,p,copy);
    slow.mockRestore();
    expect(existsSync(job.path)).toBe(false);
});

it("keeps a copy whose folder was restored at the same path, but takes no other folder there for one", async () => {
    const {projects,repositories} = client(), p = projects.open(repository("app")).project.id;
    const [{id:source}] = repositories.list(p), restored = at("restored");
    const {checkouts:[job]} = await prepare(repositories,p,{repository:source,mode:"fork",branch:"job"});
    const {checkouts:[lost]} = await prepare(repositories,p,{repository:source,mode:"fork",branch:"lost"});
    const copy = await copyAt(repositories,p,job.checkout), gone = await copyAt(repositories,p,lost.checkout);
    cpSync(job.path,restored,{recursive:true});
    rmSync(job.path,{recursive:true});
    renameSync(restored,job.path);
    expect(await codes(repositories,p,copy)).toEqual(["not-ours"]);
    await repositories.relink(p,job.checkout,job.path);
    expect(await codes(repositories,p,copy)).toEqual([]);
    expect(await remove(repositories,p,copy)).toEqual({removed:job.path,branch:"deleted"});

    // A clone of the user has no registration in the repository, so it stays theirs.
    rmSync(lost.path,{recursive:true});
    git(home,"clone","-q",at("app"),lost.path);
    projects.relink(p,lost.checkout,lost.path);
    expect((await repositories.overview(p)).folders.find(f => f.checkout === lost.checkout)!.copy).toBeUndefined();
    expect(await codes(repositories,p,gone)).toContain("not-ours");
    expect(existsSync(lost.path)).toBe(true);
});

it("knows a copy on a volume that was mounted again with another device number", async () => {
    const {projects,repositories} = client(), p = projects.open(repository("app")).project.id;
    const {checkouts:[job]} = await prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"job"});
    const copy = await copyAt(repositories,p,job.checkout);
    // Only the saved numbers change. No volume is really mounted again.
    for (const file of ["repositories/records.json","projects.json"]) {
        const path = join(home,".ccc/server",file), saved = readFileSync(path,"utf8");
        expect(saved).toMatch(/"device": ?"/);
        writeFileSync(path,saved.replace(/("device": ?)"[^"]*"/g,'$1"1"'));
    }
    expect(await codes(repositories,p,copy)).toEqual([]);
    expect(await remove(repositories,p,copy)).toEqual({removed:job.path,branch:"deleted"});
    expect(projects.list()[0].checkouts).toHaveLength(1);
});

it("does not take a number in the address for the answer of the server", async () => {
    vi.stubEnv("no_proxy","127.0.0.1"); vi.stubEnv("NO_PROXY","127.0.0.1");
    try {
        const {projects,repositories} = client(), p = project(projects,"p");
        expect((await refusal(add(repositories,p,"http://127.0.0.1:1/team403/access-denied-401.git"))).code).toBe("remote-unreachable");
        // The page says what the network on the way needs.
        vi.stubEnv("https_proxy","http://proxy.invalid:1"); vi.stubEnv("HTTPS_PROXY","http://proxy.invalid:1");
        expect(await refusal(add(repositories,p,"https://git.invalid/x.git"))).toMatchObject({code:"remote-unreachable",details:{passage:expect.stringContaining("프록시 주소")}});
    } finally { vi.unstubAllEnvs(); }
});

describe("the try whether a folder is in use", () => {
    it("goes on until the folder has its name back, and names the other one if that is not possible", async () => {
        mkdirSync(at("copy"));
        let busy = 3;
        const rename = (from: string, to: string) => { if (basename(from).startsWith(".ccc-removing-") && busy-- > 0) throw new Error("EPERM"); renameSync(from,to); };
        await tryMove(at("copy"),rename);
        expect(existsSync(at("copy"))).toBe(true);
        busy = Infinity;
        const error = await refusal(tryMove(at("copy"),rename)), [aside] = readdirSync(home).filter(name => name.startsWith(".ccc-removing-"));
        expect(error).toMatchObject({code:"files-open",message:expect.stringContaining(at(aside)),details:{left:[at(aside)]}});
    });
    it("finds a copy again whose server ended in between, and no other folder", () => {
        repository("app");
        git(at("app"),"worktree","add","-q","-b","x",at("copy")); git(at("app"),"worktree","add","-q","-b","y",at("second"));
        renameSync(at("second"),at(".ccc-removing-2")); renameSync(at("copy"),at(".ccc-removing-1")); mkdirSync(at(".ccc-removing-0"));
        expect([movedBack(at("copy")),existsSync(join(at("copy"),".git")),existsSync(at(".ccc-removing-2")),movedBack(at("copy2"))]).toEqual([true,true,true,false]);
    });
});
