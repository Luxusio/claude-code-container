import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { getWorktreeGitMounts } from "../worktree.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { nativeOperations } from "../server/composition/operations.js";
import { createRepositoryFeature } from "../repository/presentation/feature.js";
import { nativeGit } from "../repository/adapters/git.js";
import { nativePlaces } from "../repository/adapters/places.js";
import { nativeWorkingCopies } from "../repository/composition/working-copies.js";
import { fileSymlinkIfAllowed } from "./helpers/file-symlink-fixture.js";
import { client } from "./helpers/repository-client.js";
import { address, at, clones, git, home, id, other, photograph, real, refusal, repository, served, until, useRepositoryHome } from "./helpers/repository-home.js";

useRepositoryHome();

it("eight processes that ask first make one clone and one shared copy", async () => {
    const {url} = served("one"), {projects} = client();
    mkdirSync(at("p"));mkdirSync(at("q"));
    const p = projects.open(at("p")).project.id, q = projects.open(at("q")).project.id;
    const answers = await Promise.all(Array.from({length:8},(_,i) => other(["add",{requestId:id(),project:i % 2 ? p : q,url:i % 3 ? url : url + "/"}]).answer));
    expect(answers.map(a => a.message)).toEqual(Array(8).fill(undefined));
    expect(clones()).toBe(1);
    expect(new Set(answers.map(a => a.value.repository)).size).toBe(1);
    expect(new Set(answers.map(a => a.value.checkout)).size).toBe(2);
    const {repositories} = client();
    const branches = await Promise.all([p,q].map(async x => (await repositories.overview(x)).folders.find(f => f.copy)));
    expect(branches.map(b => b && "branch" in b && [b.branch,b.upstream,b.changes])).toEqual(expect.arrayContaining([["main","origin/main",0],["main-2","origin/main",0]]));
    // The Git panel sends the work of either to the branch that the user knows.
    const copies = nativeWorkingCopies(client() as never);
    expect(branches.map(b => copies.standIn(b!.path))).toEqual(expect.arrayContaining([{branch:"main",upstream:"origin/main"},{branch:"main-2",upstream:"origin/main"}]));
    // The existing container launch accepts both ends of such a copy, so Docker reaches the same files.
    expect(getWorktreeGitMounts(branches[0]!.path,true,"/project/x").length).toBeGreaterThan(0);
    for (const project of [p,q]) expect((await repositories.overview(project)).folders.map(f => f.links)).toEqual([undefined,undefined]);
    expect(readdirSync(at(".ccc/repositories",readdirSync(at(".ccc/repositories"))[0])).filter(n => n.startsWith("."))).toEqual([]);
});

it("names the branch that leaves no room for a new name, and tells a second window that a copy is gone", async () => {
    const folder = repository("work"), {projects,repositories} = client(), project = projects.open(folder).project.id, [{id:own}] = repositories.list(project);
    git(folder,"branch","feature/a");
    const fork = (branch: string) => repositories.prepare({requestId:id(),project,repositories:[{repository:own,mode:"fork",branch}]});
    for (const [branch,obstacle] of [["main/x","main"],["feature","feature/a"]])
        expect(await refusal(fork(branch))).toMatchObject({code:"branch-invalid",details:{obstacle}});
    await fork("mainly");
    const {copy} = (await repositories.overview(project)).folders.find(f => f.copy)!;
    const seen = await repositories.inspect(project,copy!), agreed = {project,copy:copy!,head:seen.head,contents:seen.contents};
    await repositories.clean({requestId:id(),...agreed});
    expect((await refusal(repositories.clean({requestId:id(),...agreed}))).code).toBe("unknown-copy");
});

it("mixes a dirty user folder with a managed repository and forks only the listed one", async () => {
    const {url} = served("two"), folder = repository("work");
    writeFileSync(join(folder,"a.txt"),"staged\n");git(folder,"add","a.txt");
    writeFileSync(join(folder,"a.txt"),"staged and more\n");
    writeFileSync(join(folder,"새 파일.txt"),"untracked\n");
    fileSymlinkIfAllowed("a.txt",join(folder,"link"));
    const before = photograph(folder), status = git(folder,"--no-optional-locks","status","--porcelain=v2","--branch");
    const {projects,repositories,events} = client();
    const project = projects.open(folder).project.id;
    const added = await repositories.add({requestId:id(),project,url});
    const [own,managed] = repositories.list(project);
    expect([own.name,managed.name]).toEqual(["work","two"]);

    const requestId = id();
    const request = {requestId,project,repositories:[{repository:own.id,mode:"shared" as const},{repository:managed.id,mode:"fork" as const,base:"develop",branch:"feature/한글"}]};
    const first = await repositories.prepare(request);
    expect(await repositories.prepare(request)).toEqual(first);
    const [shared,forked] = first.checkouts;
    expect(shared).toEqual({repository:own.id,checkout:projects.list()[0].checkouts[0].id,path:folder,branch:"main",base:git(folder,"rev-parse","HEAD")});
    expect(forked).toMatchObject({branch:"feature/한글",base:git(at("two.git"),"rev-parse","develop")});
    expect(git(forked.path,"status","--porcelain=v2","--branch")).toContain("# branch.head feature/");
    expect(projects.resolve(project,forked.checkout).cwd).toBe(forked.path);
    expect(repositories.list(project)).toEqual([{...own},{...managed,checkouts:[added.checkout,forked.checkout]}]);
    // The shared repository got no worktree, and nothing of the user changed.
    expect(git(folder,"worktree","list").split("\n")).toHaveLength(1);
    expect(photograph(folder)).toEqual(before);

    // The same request from another process, and a different request under its ID.
    expect((await other(["prepare",request]).answer).value).toEqual(first);
    expect((await refusal(repositories.prepare({...request,repositories:request.repositories.slice(1)}))).code).toBe("conflict");

    // Forking the dirty folder starts at its commit and leaves its files and index alone.
    const fork = (await repositories.prepare({requestId:id(),project,repositories:[{repository:own.id,mode:"fork"}]})).checkouts[0];
    expect(fork.path).toBe(folder + "--" + fork.branch.replace("/","-"));
    expect(readFileSync(join(fork.path,"a.txt"),"utf8")).toBe("one\n");
    expect(photograph(folder)).toEqual(before);
    expect(git(folder,"--no-optional-locks","status","--porcelain=v2","--branch")).toBe(status);
    expect(events.since(0).events.map(e => e.type)).toContain("repository.changed");
    // Disconnecting only forgets the folder.
    projects.disconnect(project,shared.checkout);
    expect(photograph(folder)).toEqual(before);
});

describe("refusals", () => {
    it("names a missing or ambiguous base, a used branch and a folder in the way, and leaves nothing behind", async () => {
        const folder = repository("work"), second = repository("second"), {projects,repositories} = client();
        const project = projects.open(folder).project.id;
        projects.connect(project,second);
        const [a,b] = repositories.list(project);
        const fork = (base?: string, branch?: string, repository = a.id) => ({repository,mode:"fork" as const,base,branch});
        const ask = (...list: ReturnType<typeof fork>[]) => refusal(repositories.prepare({requestId:id(),project,repositories:list}));
        // PowerShell, which looks up processes on Windows, makes `AppData` in a home without one.
        const state = () => [git(folder,"for-each-ref"),git(folder,"worktree","list"),readdirSync(home).filter(n => n !== "calls" && n !== "AppData").sort().join(),JSON.stringify(projects.list())];
        git(folder,"branch","dev");
        const old = git(folder,"rev-parse","HEAD");
        git(folder,"commit","-q","--allow-empty","-m","second");
        git(folder,"update-ref","refs/remotes/origin/dev",git(folder,"rev-parse","HEAD"));
        git(folder,"worktree","add","-q",at("mine"),"-b","taken");
        mkdirSync(folder + "--blocked");
        const before = state();
        expect((await ask(fork("nope","x"))).code).toBe("base-missing");
        expect((await ask(fork("--upload-pack=x","x"))).code).toBe("base-missing");
        const unclear = await ask(fork("dev","x"));
        expect([unclear.code,unclear.details.candidates.map((c: {ref: string}) => c.ref).sort()]).toEqual(["base-ambiguous",["refs/heads/dev","refs/remotes/origin/dev"]]);
        expect(await ask(fork(undefined,"taken"))).toMatchObject({code:"branch-in-use",details:{path:at("mine")}});
        expect((await ask(fork(undefined,"blocked"))).code).toBe("folder-in-way");
        expect((await ask(fork("origin/dev","dev"))).code).toBe("branch-exists");
        expect((await ask(fork(undefined,"-x"))).code).toBe("branch-invalid");
        // The folder and the file of the branch would each get a name that the system does not take.
        if (process.platform === "linux") for (const name of ["가".repeat(100),"가".repeat(84)])
            expect(await ask(fork(undefined,name))).toMatchObject({code:"branch-invalid",details:{long:true}});
        // The second repository fails after the first worktree exists: another Git still holds the lock of the branch.
        writeFileSync(join(second,".git/refs/heads/late.lock"),"");
        expect((await ask(fork(undefined,"late"),fork(undefined,"late",b.id))).code).toBe("git-failed");
        expect(state()).toEqual(before);
        expect((await repositories.overview(project)).others).toEqual([]);
        // A clear name works, and an existing free branch is continued.
        const done = await repositories.prepare({requestId:id(),project,repositories:[fork("refs/heads/dev","fine")]});
        expect(done.checkouts[0].base).toBe(old);
        expect((await repositories.prepare({requestId:id(),project,repositories:[fork(undefined,"dev")]})).checkouts[0]).toMatchObject({branch:"dev",base:old});
    });
    it("refuses addresses that run programs, carry logins or look like options", async () => {
        const {projects,repositories} = client(), project = projects.open(repository("w")).project.id;
        for (const url of ["ext::sh -c x","ext::sh","--upload-pack=x","-u","https://user:pw@host/a/b","https://token@host/a","ssh://-oProxyCommand=x/a","git@-x:a","fd::1","ftp://h/a","https://h/a?x=1"])
            expect((await refusal((async () => repositories.add({requestId:id(),project,url}))())).code,url).toBe("url-invalid");
        expect(clones()).toBe(0);
        const lost = await refusal(repositories.add({requestId:id(),project,url:address(at("none.git"))}));
        expect(lost.code).toBe("remote-unreachable");
        execFileSync(real,["init","-q","--bare",at("empty.git")]);
        expect((await refusal(repositories.add({requestId:id(),project,url:address(at("empty.git"))}))).code).toBe("repository-empty");
        expect(repositories.list(project)).toHaveLength(1);
    });
});

it("says of a repository without a commit that it has none", async () => {
    mkdirSync(at("empty"));git(at("empty"),"init","-q");
    const {projects,repositories} = client(), project = projects.open(at("empty")).project.id, [{id:repository}] = repositories.list(project);
    expect((await refusal(repositories.prepare({requestId:id(),project,repositories:[{repository,mode:"fork",branch:"x"}]}))).code).toBe("repository-empty");
});

it("tells every window when a copy that could not be made is not being made any more", async () => {
    const folder = repository("work"), {projects,repositories,events} = client(), project = projects.open(folder).project.id;
    // Only making it shows that another Git still holds the lock of the branch.
    writeFileSync(join(folder,".git/refs/heads/late.lock"),"");
    const before = events.since(0).events.length;
    expect((await refusal(repositories.prepare({requestId:id(),project,repositories:[{repository:repositories.list(project)[0].id,mode:"fork",branch:"late"}]}))).code).toBe("git-failed");
    expect(events.since(0).events.slice(before).map(e => e.type)).toContain("repository.changed");
});

it("continues after the process was killed during the clone and during the checkout", async () => {
    const {url} = served("three"), {projects,repositories} = client();
    mkdirSync(at("p"));
    const project = projects.open(at("p")).project.id, requestId = id();
    async function killed(command: string, request: [string,object]) {
        writeFileSync(at("slow-" + command),"");rmSync(at("reached"),{force:true});
        const {child,answer} = other(request);
        await until(() => existsSync(at("reached")));
        child.kill("SIGKILL");
        await answer;
        rmSync(at("slow-" + command));
    }
    await killed("clone",["add",{requestId,project,url}]);
    const added = await repositories.add({requestId,project,url});
    expect(repositories.list(project)).toMatchObject([{id:added.repository,checkouts:[added.checkout]}]);

    const request = {requestId:id(),project,repositories:[{repository:added.repository,mode:"fork" as const,base:"main",branch:"work"}]};
    await killed("checkout",["prepare",request]);
    const base = git(at("three.git"),"rev-parse","main");
    // The remote moves on meanwhile. The pinned base must not.
    git(at("src-three"),"commit","-q","--allow-empty","-m","later");git(at("src-three"),"push","-q",at("three.git"),"main");
    expect((await repositories.overview(project)).others).toMatchObject([{branch:"work",state:"planned"}]);
    const {checkouts:[copy]} = await repositories.prepare(request);
    expect(copy).toMatchObject({branch:"work",base});
    expect([git(copy.path,"rev-parse","HEAD"),git(copy.path,"status","--porcelain")]).toEqual([base,""]);
    expect((await repositories.overview(project)).others).toEqual([]);
    expect(projects.list()[0].checkouts).toHaveLength(3);
});

it("removes only its own clean copies whose work exists elsewhere and that nobody uses", async () => {
    const folder = repository("work"), open: {checkouts: string[]; state: string}[] = [], outside = {count:0};
    const {projects,repositories} = client(open,outside);
    const project = projects.open(folder).project.id, repository1 = repositories.list(project)[0].id;
    const {checkouts:[copy]} = await repositories.prepare({requestId:id(),project,repositories:[{repository:repository1,mode:"fork",branch:"job"}]});
    const {folders} = await repositories.overview(project);
    const mine = folders.find(f => f.checkout === copy.checkout)!;
    expect(folders.find(f => f.checkout !== copy.checkout)!.copy).toBeUndefined();
    const look = () => repositories.inspect(project,mine.copy!);
    const clean = async (head?: string) => repositories.clean({requestId:id(),project,copy:mine.copy!,head:head ?? (await look()).head});
    const codes = async () => { const seen = (await look()).objections.map(o => o.code); if (seen.length) { expect((await refusal(clean())).code).toBe(seen[0]); expect(existsSync(copy.path)).toBe(true); } return seen; };

    writeFileSync(join(copy.path,"new.txt"),"x");
    expect(await codes()).toEqual(["dirty"]);
    git(copy.path,"add",".");git(copy.path,"commit","-qm","only here");
    expect(await codes()).toEqual(["unpushed"]);
    expect((await look()).commits.map(c => c.subject)).toEqual(["only here"]);
    // Local work without a remote: the target is the folder that has the base branch.
    expect(await repositories.target({requestId:id(),project,checkout:copy.checkout})).toEqual({checkout:projects.list()[0].checkouts[0].id,branch:"main",source:"job"});
    git(folder,"merge","-q","job");
    expect(await codes()).toEqual([]);
    open.push({checkouts:[copy.checkout],state:"running"});
    expect(await codes()).toEqual(["in-use"]);
    open[0].state = "exited";outside.count = 1;
    expect(await codes()).toEqual(["in-use"]);
    outside.count = 0;
    git(folder,"worktree","lock",copy.path);
    expect(await codes()).toEqual(["locked"]);
    git(folder,"worktree","unlock",copy.path);
    expect((await refusal(clean("0".repeat(40)))).code).toBe("changed");
    // Another folder at the same path is not ours.
    renameSync(copy.path,at("aside"));cpSync(at("aside"),copy.path,{recursive:true});
    expect((await look()).objections.map(o => o.code)).toEqual(["not-ours"]);
    rmSync(copy.path,{recursive:true});renameSync(at("aside"),copy.path);

    expect((await refusal(repositories.clean({requestId:id(),project,copy:id()}))).code).toBe("unknown-copy");
    const requestId = id(), {head} = await look();
    expect(await repositories.clean({requestId,project,copy:mine.copy!,head})).toEqual({removed:copy.path,branch:"deleted"});
    expect(await repositories.clean({requestId,project,copy:mine.copy!,head})).toEqual({removed:copy.path,branch:"deleted"});
    expect(existsSync(copy.path)).toBe(false);
    expect(git(folder,"branch","--format=%(refname:short)")).toBe("main");
    expect(projects.list()[0].checkouts).toHaveLength(1);
    expect(existsSync(join(folder,"new.txt"))).toBe(true);
});

it("keeps submodules and linked worktrees, and never repairs a link", async () => {
    const library = at("library"), folder = repository("work");
    // With the same words and time as in the other one, its first commit would be the same commit.
    git(at(),"init","-q",library);
    writeFileSync(join(library,"a.txt"),"one\n");
    git(library,"add",".");git(library,"commit","-qm","first of the library");
    git(folder,"submodule","--quiet","add",library,"lib");git(folder,"commit","-qm","lib");
    git(folder,"worktree","add","-q",at("mine"),"-b","mine");
    const {projects,repositories} = client();
    const project = projects.open(folder).project.id;
    projects.connect(project,at("mine"));projects.connect(project,join(folder,"lib"));
    const known = repositories.list(project);
    expect(known.map(r => r.checkouts.length)).toEqual([2,1]);
    const whole = /^$/;
    const before = [photograph(join(folder,"lib"),whole),photograph(at("mine"),whole),photograph(join(folder,".git/modules"),whole),photograph(join(folder,".git/worktrees/mine"),whole)];
    const {checkouts:[copy]} = await repositories.prepare({requestId:id(),project,repositories:[{repository:known[0].id,mode:"fork",branch:"job"}]});
    expect([photograph(join(folder,"lib"),whole),photograph(at("mine"),whole),photograph(join(folder,".git/modules"),whole),photograph(join(folder,".git/worktrees/mine"),whole)]).toEqual(before);

    // Git leaves submodules of a new worktree empty. That is shown, and commits that live only in one are named.
    expect((await repositories.overview(project)).folders.map(f => "emptySubmodules" in f ? f.emptySubmodules : undefined)).toEqual([0,1,0,1]);
    git(copy.path,"submodule","--quiet","update","--init");
    const mine = (await repositories.overview(project)).folders.find(f => f.checkout === copy.checkout)!.copy!;
    writeFileSync(join(copy.path,"lib/a.txt"),"hidden\n");git(join(copy.path,"lib"),"stash","-q");
    // A stash is a commit: it is named, and nothing goes without an agreement to exactly that.
    const stashed = await repositories.inspect(project,mine);
    expect(stashed).toMatchObject({objections:[],tags:expect.arrayContaining([expect.stringMatching(/^lib: stash \([0-9a-f]{8}\)$/)])});
    expect((await refusal(repositories.clean({requestId:id(),project,copy:mine,head:stashed.head}))).code).toBe("changed");
    git(join(copy.path,"lib"),"stash","drop","-q");
    expect((await repositories.inspect(project,mine)).objections).toEqual([]);

    // Moved without Git: reported with the reason, refused, and left exactly as it is.
    renameSync(at("mine"),at("moved"));
    const moved = photograph(at("moved"),whole), registered = readFileSync(join(folder,".git/worktrees/mine/gitdir"),"utf8");
    const lost = (await repositories.overview(project)).folders[1];
    expect(lost).toMatchObject({state:"missing",repository:known[0].id});
    expect((await refusal(repositories.relink(project,lost.checkout,at("moved")))).code).toBe("links-broken");
    expect([photograph(at("moved"),whole),readFileSync(join(folder,".git/worktrees/mine/gitdir"),"utf8")]).toEqual([moved,registered]);
    git(at("moved"),"worktree","repair");
    expect((await refusal(repositories.relink(project,lost.checkout,library))).code).toBe("different-repository");
    await repositories.relink(project,lost.checkout,at("moved"));
    expect(repositories.list(project)).toEqual([{...known[0],checkouts:[...known[0].checkouts,copy.checkout]},known[1]]);

    await repositories.clean({requestId:id(),project,copy:mine,head:(await repositories.inspect(project,mine)).head});
    expect(existsSync(copy.path)).toBe(false);
    expect(photograph(join(folder,"lib"),whole)).toEqual(before[0]);
    expect(git(folder,"submodule","status")).toMatch(/^ [0-9a-f]+ lib/);
    expect(statSync(at("moved")).isDirectory()).toBe(true);
});

it("finds a disconnected copy again and finishes a removal that was cut off", async () => {
    const folder = repository("work"), {projects,repositories} = client();
    const project = projects.open(folder).project.id, own = repositories.list(project)[0].id, request = {requestId:id(),project,repositories:[{repository:own,mode:"fork" as const,branch:"job"}]};
    // One request from several processes at the same time is one worktree.
    const answers = await Promise.all(Array.from({length:4},() => other(["prepare",request]).answer));
    expect(new Set(answers.map(a => JSON.stringify(a.value))).size).toBe(1);
    const copy = answers[0].value.checkouts[0];
    expect(git(folder,"worktree","list").split("\n")).toHaveLength(2);

    projects.disconnect(project,copy.checkout);
    const {others} = await repositories.overview(project);
    expect(others).toMatchObject([{path:copy.path,branch:"job",state:"ready",missing:false}]);
    projects.connect(project,copy.path);
    expect((await repositories.overview(project)).folders[1]).toMatchObject({copy:others[0].copy,branch:"job",base:{ref:"refs/heads/main"}});

    // The last thing an ended server did was to delete a file of the copy.
    const records = at(".ccc/server/repositories/records.json"), saved = JSON.parse(readFileSync(records,"utf8"));
    Object.assign(saved.content.copies[0],{state:"removing",last:git(copy.path,"rev-parse","HEAD")});
    writeFileSync(records,JSON.stringify(saved),{mode:0o600});
    rmSync(join(copy.path,"a.txt"));
    writeFileSync(join(copy.path,"later.txt"),"new work");
    const clean = () => repositories.clean({requestId:id(),project,copy:others[0].copy});
    expect((await refusal(clean())).code).toBe("dirty");
    rmSync(join(copy.path,"later.txt"));
    await clean();
    expect([existsSync(copy.path),git(folder,"branch","--format=%(refname:short)"),projects.list()[0].checkouts.length]).toEqual([false,"main",1]);
});

it("offers repositories of a service, passes on its settings and drops addresses it would not clone", async () => {
    const {projects,events} = client(), search = vi.fn(async () => [{id:"1",name:"good",cloneUrl:"https://git.example/a/good.git",defaultBranch:"main"},{id:"2",name:"bad",cloneUrl:"ext::sh"},{id:"3"}]);
    const provider = {id:"gitlab",title:"GitLab",settings:[{key:"host",title:"",type:"text",default:"gitlab.com"},{key:"token",title:"",type:"secret"}],search,plugin:{id:"gl",version:"1"}};
    const services = {contributions:{list:() => [provider],settings:() => ({host:"git.example",token:"s3cret"})}};
    const context = {projects,events,operations:nativeOperations(),services,sessions:{list:async () => ({sessions:[]})}} as unknown as FeatureContext;
    const {actions} = createRepositoryFeature(context), run = (name: string, input: object) => actions![name].run(actions![name].input.parse(input) as never);
    const {repositories} = await run("repositorySearch",{provider:"gitlab",query:"go"}) as {repositories: {name: string}[]};
    expect(repositories.map(r => r.name)).toEqual(["good"]);
    expect(search).toHaveBeenCalledWith({host:"git.example",token:"s3cret"},"go",expect.any(AbortSignal));
    expect(JSON.stringify(run("repositoryProviders",{}))).not.toContain("s3cret");
    search.mockRejectedValueOnce(new Error("token s3cret refused"));
    await expect(run("repositorySearch",{provider:"gitlab",query:""})).rejects.toMatchObject({name:"ServerError",code:"provider-failed",message:expect.not.stringContaining("s3cret"),
        details:{service:expect.any(String)}});
    // A defect in these leaves nothing the user has to look for.
    expect(Object.keys(actions!).filter(name => actions![name].reads)).toEqual(["repositoryList","repositoryInspect","repositoryProviders","repositorySearch"]);
    const project = projects.open(repository("w")).project.id;
    await expect(run("repositoryAdd",{project,requestId:id(),url:"ext::sh"})).rejects.toMatchObject({name:"ServerError",code:"url-invalid"});
    expect(services).toHaveProperty("repositories");
});

it("handles case-insensitive obstacle/below/.LOCK, CRLF alternates, and relinking moved folder+copy pairs (Batch 10A)", async () => {
    const folder = repository("case-repo"), common = join(folder,".git");
    git(folder,"branch","feature/a");
    if (process.platform === "win32" || process.platform === "darwin") {
        expect(await nativeGit.obstacle(common,"Main/x")).toBe("main");
        expect(await nativeGit.obstacle(common,"FEATURE")).toBe("feature/a");
    }
    expect(() => nativePlaces.branchName("feat.LOCK")).toThrow();
    expect(() => nativePlaces.branchName("dir.Lock/sub")).toThrow();
    if (process.platform === "win32") {
        expect(nativePlaces.below("C:\\Work\\Repo","c:\\work\\repo\\sub")).toBe(true);
    }

    // CRLF objects/info/alternates is parsed without trailing \r so borrowers() detects staying repo referencing copy's gitdir.
    const {projects,repositories} = client();
    const project = projects.open(folder).project.id, own = repositories.list(project)[0].id;
    const copy = (await repositories.prepare({requestId:id(),project,repositories:[{repository:own,mode:"fork",branch:"move-me"}]})).checkouts[0];
    const copyLink = nativeGit.link(copy.path);
    expect(copyLink.kind).toBe("worktree");
    const borrowedObjects = join(copyLink.kind === "worktree" ? copyLink.directory : "", "modules", "sub", "objects");
    mkdirSync(borrowedObjects,{recursive:true});
    writeFileSync(join(common,"objects/info/alternates"),borrowedObjects + "\r\n");
    const copyId = (await repositories.overview(project)).folders.find(f => f.checkout === copy.checkout)!.copy!;
    const inspected = await repositories.inspect(project,copyId);
    expect(inspected.users.length).toBeGreaterThan(0);
    rmSync(join(common,"objects/info/alternates"));
    rmSync(join(copyLink.kind === "worktree" ? copyLink.directory : "", "modules"),{recursive:true,force:true});

    // Relinking a moved CCC working copy whose parent `folder` repo ALSO moved AND was already registered as another Repository:
    // succeeds, syncs copy.repository to the new Repository ID (no split-brain), and inspect() works against the new common dir!
    const movedRepo = at("moved-parent-repo"), movedCopy = at("moved-child-copy");
    renameSync(folder,movedRepo);
    renameSync(copy.path,movedCopy);
    git(movedRepo,"worktree","repair",movedCopy);
    git(movedCopy,"worktree","repair",movedRepo);
    const otherProject = projects.open(movedRepo).project.id;
    expect(repositories.list(otherProject).length).toBe(1);
    await repositories.relink(project,copy.checkout,movedCopy);
    const after = (await repositories.overview(project)).folders.find(f => f.checkout === copy.checkout)!;
    expect(after.state).toBe("ready");
    expect(after.path.toLowerCase()).toBe(realpathSync(movedCopy).toLowerCase());
    const afterInspect = await repositories.inspect(project,copyId);
    expect(afterInspect.unreadable).toEqual([]);
});
