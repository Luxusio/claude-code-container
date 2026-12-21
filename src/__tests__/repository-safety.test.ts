import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseRemote } from "../repository/domain/index.js";
import { client } from "./helpers/repository-client.js";
import { at, clones, git, home, id, other, refusal, repository, served, until, useRepositoryHome } from "./helpers/repository-home.js";

useRepositoryHome();
type Repositories = ReturnType<typeof client>["repositories"];
type Wish = {repository: string; mode: "fork" | "shared"; base?: string; branch?: string};
const prepare = (repositories: Repositories, project: string, ...list: Wish[]) => repositories.prepare({requestId:id(),project,repositories:list});
const add = (repositories: Repositories, project: string, url: string) => repositories.add({requestId:id(),project,url});
const commit = (folder: string, name: string) => { writeFileSync(join(folder,name),name);git(folder,"add",".");git(folder,"commit","-qm",name); };
const copyAt = async (repositories: Repositories, project: string, checkout: string) => (await repositories.overview(project)).folders.find(f => f.checkout === checkout)!.copy!;
const codes = async (repositories: Repositories, project: string, copy: string) => (await repositories.inspect(project,copy)).objections.map(o => o.code);
const remove = async (repositories: Repositories, project: string, copy: string) => repositories.clean({requestId:id(),project,copy,head:(await repositories.inspect(project,copy)).head});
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
        writeFileSync(at("ssh"),`#!/bin/sh\nport=; while [ $# -gt 1 ]; do case "$1" in -p) port=$2; shift;; *@*) user=\${1%%@*};; esac; shift; done\ncd "${home}/remote/\${port:-$user}" && eval "exec \${1#* \\'/}" 2>/dev/null || { path=$(echo "$1" | sed "s/.* '//;s/'$//;s#^/##"); exec git-upload-pack "$path"; }\n`);
        chmodSync(at("ssh"),0o755);
        git(home,"config","--global","core.sshCommand",at("ssh"));git(home,"config","--global","ssh.variant","ssh");
        const {projects,repositories} = client(), p = project(projects,"p");
        for (const [name,url] of [["2222","ssh://git@host:2222/team/app.git"],["2223","ssh://git@host:2223/team/app.git"],["alice","alice@box:team/app.git"],["bob","bob@box:team/app.git"]]) {
            const {checkout} = await add(repositories,p,url);
            expect(readdirSync(projects.resolve(p,checkout).cwd),url).toContain(name);
        }
        expect(repositories.list(p)).toHaveLength(4);
    },60000);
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
    },60000);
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
    },60000);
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
    },60000);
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
    },60000);
    it("reports a folder that is gone when its repository is added again", async () => {
        const {url} = served("one"), {projects,repositories} = client(), p = project(projects,"p");
        const added = await add(repositories,p,url), folder = projects.resolve(p,added.checkout).cwd;
        const copy = await copyAt(repositories,p,added.checkout);
        rmSync(folder,{recursive:true});
        expect((await refusal(add(repositories,p,url))).code).toBe("folder-missing");
        await remove(repositories,p,copy);
        const again = await add(repositories,p,url);
        expect(readFileSync(join(projects.resolve(p,again.checkout).cwd,"a.txt"),"utf8")).toBe("one\n");
    },60000);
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
        expect(await repositories.inspect(p,copy)).toMatchObject({newBranch:false,objections:[]});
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
    async function failing(meanwhile: (first: string, projects: ReturnType<typeof client>["projects"], p: string) => void) {
        const a = repository("a"), b = repository("b");
        writeFileSync(join(b,".gitattributes"),"big filter=late\n");commit(b,"big");
        git(home,"config","--global","filter.late.smudge",`touch ${at("filtering")}; while [ ! -f ${at("go")} ]; do sleep .05; done; exit 1`);git(home,"config","--global","filter.late.clean","cat");git(home,"config","--global","filter.late.required","true");
        const {projects,repositories} = client(), p = projects.open(a).project.id;
        projects.connect(p,b);
        const [first,second] = repositories.list(p).map(r => r.id);
        const failed = refusal(prepare(repositories,p,{repository:first,mode:"fork",branch:"job"},{repository:second,mode:"fork",branch:"job"}));
        await until(() => existsSync(a + "--job/a.txt") && existsSync(at("filtering")));
        // The files are there a moment before Git is done with them.
        await until(() => existsSync(join(a,".git/worktrees/a--job/index")));
        meanwhile(a + "--job",projects,p);
        writeFileSync(at("go"),"");
        return {a,b,p,projects,repositories,error:await failed};
    }
    it("shows no folder before all are complete, and takes back the rest of a broken checkout", async () => {
        const {a,b,p,projects,repositories,error} = await failing((_,projects,p) => expect(projects.list().find(x => x.id === p)!.checkouts).toHaveLength(2));
        expect(error).toMatchObject({code:"git-failed",details:undefined});
        expect([existsSync(a + "--job"),existsSync(b + "--job"),git(a,"branch","--format=%(refname:short)"),git(b,"branch","--format=%(refname:short)")]).toEqual([false,false,"main","main"]);
        expect(projects.list().find(x => x.id === p)!.checkouts).toHaveLength(2);
        expect((await repositories.overview(p)).others).toEqual([]);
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

it("sets the upstream also when the first attempt ended right after creating the branch", async () => {
    const {url} = served("one"), {projects,repositories} = client(), p = project(projects,"p");
    const added = await add(repositories,p,url), request = {requestId:id(),project:p,repositories:[{repository:added.repository,mode:"fork" as const,branch:"develop"}]};
    const slow = "--set-upstream-to=origin";
    mkdirSync(at("slow-" + slow));writeFileSync(at("slow-" + slow,"develop"),"");
    const {child,answer} = other(["prepare",request]);
    await until(() => existsSync(at("reached")));
    child.kill("SIGKILL");await answer;
    rmSync(at("slow-" + slow),{recursive:true});
    const original = dirname(readdirSync(at(".ccc/repositories")).map(n => at(".ccc/repositories",n,"one/.git/HEAD"))[0]);
    await until(() => !execFileSync("/bin/ps",["-axo","command"],{encoding:"utf8"}).includes(at("bin/git")));
    git(home,"--git-dir=" + original,"config","--unset","branch.develop.merge");
    const {checkouts:[copy]} = await repositories.prepare(request);
    expect(git(copy.path,"rev-parse","--abbrev-ref","develop@{upstream}")).toBe("origin/develop");
},60000);

it("places a copy of a nested repository outside the repository around it", async () => {
    const outer = repository("outer");
    writeFileSync(join(outer,".gitignore"),"/libs/inner/\n");commit(outer,"x");
    const inner = repository("outer/libs/inner"), {projects,repositories} = client(), p = projects.open(inner).project.id;
    const {checkouts:[copy]} = await prepare(repositories,p,{repository:repositories.list(p)[0].id,mode:"fork",branch:"x"});
    expect(copy.path.startsWith(at(".ccc/repositories/worktrees-"))).toBe(true);
    expect(copy.path.endsWith("/inner--x")).toBe(true);
    expect(git(outer,"status","--porcelain")).toBe("");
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
        const common = git(folder,"rev-parse","--path-format=absolute","--git-common-dir"), mark = (name: string) => `touch ${at("RAN-" + name)}; `;
        for (const kind of ["clean","smudge","process"]) config("filter.x." + kind,mark(kind) + "cat");
        mkdirSync(join(common,"info"),{recursive:true});writeFileSync(join(common,"info/attributes"),"* filter=x\n");
        config("remote.origin.uploadpack",mark("uploadpack") + "git-upload-pack");
        config("core.sshCommand",mark("ssh") + "ssh");config("core.alternateRefsCommand",mark("alternates") + ":");config("credential.helper","!" + mark("credential") + ":");
        config("core.fsmonitor",mark("fsmonitor") + ":");config("gc.recentObjectsHook",mark("gc"));
        writeFileSync(join(common,"objects/info/alternates"),join(secret,".git/objects") + "\n");
        config(`url.file://${secret}.insteadOf`,url);config("remote.origin.url","file://" + secret);
        writeFileSync(at("included"),`[filter "y"]\n clean = ${mark("include")}cat\n`);config("include.path",at("included"));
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
    },60000);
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
    },20000);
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
    },30000);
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
        expect(await codes(repositories,p,copy)).toEqual(["dirty","submodule-work"]);
        git(job.path,"submodule","--quiet","deinit","-f","l2");
        expect(await repositories.inspect(p,copy)).toMatchObject({objections:[{code:"submodule-work"}],submoduleWork:["l2"]});
        const module = join(work,".git/worktrees/work--job/modules/l2");
        git(home,"--git-dir=" + module,"push","-q",two,lost + ":refs/heads/kept");git(home,"--git-dir=" + module,"fetch","-q");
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
    },30000);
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
