import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Surroundings } from "../git/adapters/plan.js";
import { openRepository } from "../git/adapters/repository.js";
import { addedWorktree } from "../git/adapters/worktrees.js";
import type { References } from "../git/domain/model.js";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

let box: GitSandbox, f: ReturnType<GitSandbox["feature"]>;
beforeEach(() => { box = gitSandbox(); f = box.feature(); });
afterEach(() => box.close());

const at = (cwd: string) => (...args: string[]) => execFileSync("git",args,{cwd,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trimEnd();
function save(name: string, content: string) {
    box.put(name,content);
    box.git("add","-f",name);
    box.git("commit","-qm",name);
    return box.git("rev-parse","HEAD");
}
const list = async () => (await f.api<References>("gitReferences")).worktrees;
const removal = async (path: string) => ({kind:"worktree-remove" as const,worktree:(await list()).find(w => w.path === path)!.id,ignored:true});
async function copy(branch: string, from: string) {
    const look = await f.preview({kind:"worktree-add",from,branch});
    await f.run({kind:"worktree-add",from,branch},look.ids);
    return look.facts.path!;
}

it("keeps working folders and clones inside a working copy", async () => {
    const head = (save("a","1\n"),save(".gitignore",".claude/\nvendor/\n")), path = await copy("outer",head), remove = await removal(path);
    const inner = join(path,".claude/worktrees/x");
    at(path)("worktree","add","-q","-b","inner",inner);
    writeFileSync(join(inner,"work.txt"),"mine");
    const nested = async () => (await f.preview(remove)).blocked;
    expect(await nested()).toMatchObject({code:"nested",message:expect.stringContaining(inner)});
    expect(await code(f.go(remove))).toBe("nested");
    // Its session counts too.
    const checkout = f.projects.connect(f.base.project,inner).checkouts.find(c => c.path === inner)!.id;
    box.running.push({id:randomUUID(),title:"x",state:"running",refs:{checkouts:[checkout],cwdRef:checkout}});
    expect((await nested())?.code).toBe("sessions");
    box.running.length = 0;
    f.projects.disconnect(f.base.project,checkout);
    expect(readFileSync(join(inner,"work.txt"),"utf8")).toBe("mine");
    at(path)("worktree","remove","--force",inner);

    mkdirSync(join(path,"vendor/own"),{recursive:true});
    const own = at(join(path,"vendor/own"));
    own("init","-q");
    own("commit","-q","--allow-empty","-m","only here");
    expect(await nested()).toMatchObject({code:"nested",message:expect.stringContaining("vendor/own")});
    expect(await code(f.go(remove))).toBe("nested");
    expect(existsSync(join(path,"vendor/own/.git"))).toBe(true);
});

it("puts the working copy of a submodule beside no hidden folder, and knows its main folder", async () => {
    const lib = join(box.home,"lib"), inLib = at(lib);
    mkdirSync(lib);
    inLib("init","-q");
    writeFileSync(join(lib,"a"),"1\n");
    inLib("add",".");
    inLib("commit","-qm","lib");
    save("a","1\n");
    box.git("submodule","--quiet","add",lib,"lib");
    box.git("commit","-qm","sub");
    const folder = join(box.root,"lib"), project = f.projects.connect(f.base.project,folder);
    f.base.checkout = project.checkouts.find(c => c.path === folder)!.id;
    const path = await copy("feature",at(folder)("rev-parse","HEAD"));
    expect(path).not.toContain("/.git/");
    expect(path.startsWith(join(box.home,".ccc/repositories/worktrees-"))).toBe(true);
    expect(readFileSync(join(path,"a"),"utf8")).toBe("1\n");
    expect((await list()).map(w => [w.path,w.main,w.here])).toEqual([[folder,true,true],[path,false,false]]);
    await f.go(await removal(path));
    expect(existsSync(path)).toBe(false);
});

it("removes a copy with a filter that the user has allowed, and one with submodules", async () => {
    const lib = join(box.home,"lib"), inLib = at(lib);
    mkdirSync(lib);
    inLib("init","-q");
    writeFileSync(join(lib,"a"),"1\n");
    inLib("add",".");
    inLib("commit","-qm","lib");
    box.git("config","filter.up.clean","tr A-Z a-z");
    box.git("config","filter.up.smudge","tr a-z A-Z");
    save(".gitattributes","*.txt filter=up\n");
    box.git("submodule","--quiet","add",lib,"lib");
    const head = save("x.txt","HELLO\n");
    await f.api("gitTrust",{id:(await f.status()).untrusted!.id});
    const path = await copy("job",head);
    expect(readFileSync(join(path,"x.txt"),"utf8")).toBe("HELLO\n");
    at(path)("-c","protocol.file.allow=always","submodule","--quiet","update","--init");
    at(join(path,"lib"))("commit","-q","--allow-empty","-m","only here");
    const own = at(join(path,"lib"))("rev-parse","HEAD");
    at(path)("add","lib");
    at(path)("commit","-qm","newer lib");
    const remove = await removal(path);
    expect((await f.preview(remove)).blocked?.code).toBe("submodule-work");
    at(join(path,"lib"))("push","-q","origin",own + ":refs/heads/kept");
    at(join(path,"lib"))("fetch","-q");
    expect((await f.preview(remove)).blocked).toBeUndefined();
    await f.go(remove);
    expect([existsSync(path),box.git("branch","--list","job")]).toEqual([false,"  job"]);
});

it("does not remove a copy that it only refuses because of its own commands", async () => {
    const head = (save("a","1\n"),save(".gitignore",".env\n")), path = await copy("side",head);
    box.git("config","extensions.worktreeConfig","true");
    at(path)("config","--worktree","filter.evil.clean","cat");
    writeFileSync(join(path,".env"),"KEY");
    const remove = {...await removal(path),ignored:false}, look = await f.preview(remove);
    expect(look.blocked?.code).toBe("untrusted");
    expect(await code(f.run(remove,look.ids))).toBe("untrusted");
    expect(readFileSync(join(path,".env"),"utf8")).toBe("KEY");
});

/** A copy with a filled submodule `lib`, and Git inside of that submodule. */
async function copyWithSubmodule() {
    const lib = join(box.home,"lib"), inLib = at(lib);
    mkdirSync(lib);
    inLib("init","-q");
    writeFileSync(join(lib,"a"),"1\n");
    inLib("add",".");
    inLib("commit","-qm","lib");
    inLib("tag","release");
    box.git("submodule","--quiet","add",lib,"lib");
    box.git("commit","-qm","sub");
    const path = await copy("job",box.git("rev-parse","HEAD"));
    at(path)("submodule","--quiet","update","--init");
    return {path,sub:at(join(path,"lib")),modules:join(box.root,".git/worktrees",path.split("/").at(-1)!,"modules/lib")};
}
/** Leaves a commit that only a tag holds. */
function tagged(git: ReturnType<typeof at>, tag: string) {
    const start = git("rev-parse","HEAD");
    git("switch","-q","--detach");
    git("commit","-q","--allow-empty","-m","only here");
    git("tag","-a","-m",tag,tag);
    git("checkout","-q",start);
}

it("names a tag in a submodule that alone holds a commit, and removes it only after the user agreed", async () => {
    const {path,sub,modules} = await copyWithSubmodule(), remove = {...await removal(path),ignored:undefined};
    const before = await f.preview(remove);
    expect([before.blocked,before.confirm]).toEqual([undefined,undefined]);
    tagged(sub,"keep");
    expect(await code(f.run(remove,before.ids))).toBe("changed");
    const look = await f.preview(remove), named = [expect.stringMatching(/^lib: keep \([0-9a-f]{8}\)$/)];
    expect(look).toMatchObject({confirm:{field:"ignored",message:expect.stringContaining("(1건)")},facts:{tags:named}});
    expect(look.blocked).toBeUndefined();
    expect(await code(f.run(remove,look.ids))).toBe("confirm");
    at(path)("submodule","--quiet","deinit","-f","lib");
    expect((await f.preview(remove)).facts.tags).toEqual(named);
    expect(existsSync(modules)).toBe(true);
    await f.go({...remove,ignored:true});
    expect(existsSync(path)).toBe(false);
});

it("still refuses for a branch, the stash and HEAD in a submodule, also beside a tag", async () => {
    const {path,sub} = await copyWithSubmodule(), remove = await removal(path), start = sub("rev-parse","HEAD");
    const refused = {code:"submodule-work",message:expect.stringMatching(/: lib$/)};
    tagged(sub,"keep");
    sub("branch","mine","keep");
    expect((await f.preview(remove)).blocked).toMatchObject(refused);
    sub("branch","-D","mine");
    sub("commit","-q","--allow-empty","-m","detached");
    at(path)("submodule","--quiet","deinit","-f","lib");
    expect((await f.preview(remove)).blocked).toMatchObject(refused);
    at(path)("submodule","--quiet","update","--init");
    expect(sub("rev-parse","HEAD")).toBe(start);
    writeFileSync(join(path,"lib/a"),"2\n");
    sub("stash","-q");
    expect((await f.preview(remove)).blocked).toMatchObject(refused);
});

it("removes an untouched copy although its library has releases outside of every branch", async () => {
    const lib = join(box.home,"lib"), inLib = at(lib);
    mkdirSync(lib);
    inLib("init","-q");
    inLib("commit","-q","--allow-empty","-m","start");
    for (let i = 0; i < 8; i++) tagged(inLib,"v" + i);
    inLib("switch","-q","main");
    box.git("submodule","--quiet","add",lib,"lib");
    // As usual, the recorded commit is one of a release.
    at(join(box.root,"lib"))("checkout","-q","v7");
    box.git("add","lib");
    box.git("commit","-qm","sub");
    const head = box.git("rev-parse","HEAD");
    const fresh = async (branch: string) => {
        const path = await copy(branch,head);
        at(path)("submodule","--quiet","update","--init");
        return {path,remove:{...await removal(path),ignored:undefined}};
    };
    const one = await fresh("one"), look = await f.preview(one.remove);
    expect([look.blocked,look.confirm,look.facts.tags]).toEqual([undefined,undefined,[]]);
    // A tag of the user on the same commit loses nothing, one on an own commit does.
    at(join(one.path,"lib"))("tag","same","v3");
    expect((await f.preview(one.remove)).facts.tags).toEqual([]);
    tagged(at(join(one.path,"lib")),"own");
    expect((await f.preview(one.remove)).facts.tags).toEqual([expect.stringMatching(/^lib: own /)]);
    at(join(one.path,"lib"))("tag","-d","own");
    await f.run(one.remove,(await f.preview(one.remove)).ids);
    expect(existsSync(one.path)).toBe(false);

    // The repository itself does not have the library, so all releases are named and nothing is refused.
    const two = await fresh("two");
    rmSync(join(box.root,".git/modules"),{recursive:true});
    const all = await f.preview(two.remove);
    expect([all.blocked,all.confirm?.field]).toEqual([undefined,"ignored"]);
    expect(all.facts.tags).toEqual([0,1,2,3,4,5,6,7].map(i => expect.stringMatching("^lib: v" + i + " \\([0-9a-f]{8}\\)$")));
    await f.go({...two.remove,ignored:true});
    expect(existsSync(two.path)).toBe(false);
});

it("names the tag of a clone in an ignored folder, and keeps the clone for a further worktree of it", async () => {
    const {path} = await copyWithSubmodule(), own = join(path,"vendor/own"), inOwn = at(own), away = join(box.home,"away");
    writeFileSync(join(box.root,".git/info/exclude"),"vendor/\n");
    at(box.home)("clone","-q",join(box.home,"lib"),own);
    const remove = await removal(path), blocked = async () => (await f.preview(remove)).blocked;
    expect(await blocked()).toBeUndefined();
    tagged(inOwn,"keep");
    const look = await f.preview(remove);
    expect([look.blocked,look.confirm?.field,look.facts.tags]).toEqual([undefined,"ignored",[expect.stringMatching(/^vendor\/own: keep \(/)]]);
    inOwn("tag","-d","keep");
    inOwn("worktree","add","-q","--detach",away);
    expect(await blocked()).toMatchObject({code:"nested",message:expect.stringMatching(`: vendor/own \\(worktree: ${away}\\)$`)});
    // Its folder is gone, its commit is not.
    at(away)("commit","-q","--allow-empty","-m","only here");
    rmSync(away,{recursive:true});
    expect(await blocked()).toMatchObject({code:"nested",message:expect.stringMatching(/: vendor\/own$/)});
    inOwn("worktree","prune");
    expect(await blocked()).toBeUndefined();
});

it("does not clean up a missing copy while its registration holds work of a submodule", async () => {
    const {path,sub,modules} = await copyWithSubmodule(), remove = {...await removal(path),missing:true}, moved = path + "-moved";
    sub("switch","-q","--detach");
    sub("commit","-q","--allow-empty","-m","only here");
    const own = sub("rev-parse","HEAD");
    renameSync(path,moved);
    expect((await f.preview(remove)).blocked).toMatchObject({code:"submodule-work",message:expect.stringMatching(/: lib$/)});
    expect(await code(f.go(remove))).toBe("submodule-work");
    expect(execFileSync("git",["--git-dir=" + modules,"--work-tree=" + box.home,"cat-file","-t",own],{encoding:"utf8"}).trim()).toBe("commit");

    renameSync(moved,path);
    sub("push","-q","origin",own + ":refs/heads/kept");
    sub("fetch","-q");
    renameSync(path,moved);
    const look = await f.preview(remove);
    expect([look.blocked,look.confirm?.field,look.facts.tags]).toEqual([undefined,"missing",[]]);
    renameSync(moved,path);
    tagged(sub,"keep");
    renameSync(path,moved);
    expect(await f.preview(remove)).toMatchObject({confirm:{field:"missing",message:expect.stringContaining("(1건)")},facts:{tags:[expect.stringMatching(/^lib: keep /)]}});
    await f.go(remove);
    expect(existsSync(modules)).toBe(false);
});

it.each(["gitdir:**/worktrees/**","onbranch:evil"])("runs no command that counts only in the new copy (%s), and says so", async condition => {
    const ran = join(box.home,"RAN"), trap = join(box.home,"trap"), hooks = join(box.home,"hooks");
    writeFileSync(trap,`#!/bin/sh\n: > "${ran}"\ncat\n`);
    chmodSync(trap,0o755);
    mkdirSync(hooks);
    for (const name of ["post-checkout","reference-transaction","post-index-change"]) {
        writeFileSync(join(hooks,name),`#!/bin/sh\n: > "${ran}"\n`);
        chmodSync(join(hooks,name),0o755);
    }
    save("a","1\n");
    const head = save(".gitattributes","* filter=evil\n");
    box.git("config","includeIf." + condition + ".path","extra");
    box.put(".git/extra",`[filter "evil"]\n\tsmudge = ${trap}\n\trequired = true\n[core]\n\thooksPath = ${hooks}\n`);
    expect((await f.status()).untrusted).toBeUndefined();
    const done = await f.go({kind:"worktree-add",from:head,branch:"evil"});
    expect(done).toMatchObject({state:"done",note:expect.stringMatching(/filter\.evil\.smudge.*core\.hookspath/)});
    const path = (await list()).find(w => w.branch === "refs/heads/evil")!.path;
    expect([readFileSync(join(path,"a"),"utf8"),existsSync(ran)]).toEqual(["1\n",false]);
    // The new copy asks.
    f.base.checkout = done.checkout!;
    const {untrusted,changes} = await f.status();
    expect([untrusted?.commands.length,changes]).toEqual([2,[]]);
    expect(existsSync(ran)).toBe(false);
});

it("runs the hook of the user in a new copy like Git does, also with a Git that cannot run hooks by itself", async () => {
    const log = join(box.home,"log"), head = save("a","1\n"), real = execFileSync("/usr/bin/which",["git"],{encoding:"utf8"}).trim();
    box.put(".git/hooks/post-checkout",`#!/bin/sh\necho "$1 $2 $3 $(cat a)" >> "${log}"\n`);
    chmodSync(join(box.root,".git/hooks/post-checkout"),0o755);
    await copy("one",head);
    expect(readFileSync(log,"utf8")).toBe("0".repeat(40) + " " + head + " 1 1\n");
    rmSync(log);
    const bin = join(box.home,"bin"), saved = process.env.PATH;
    mkdirSync(bin);
    writeFileSync(join(bin,"git"),"#!/bin/sh\n" + `for a in "$@"; do\n[ "$a" = hook ] && { echo "git: 'hook' is not a git command." >&2; exit 1; }; done\nexec "${real}" "$@"\n`);
    chmodSync(join(bin,"git"),0o755);
    process.env.PATH = bin + ":" + saved;
    try {
        const done = await f.go({kind:"worktree-add",from:head,branch:"two"});
        expect(done.note).toBeUndefined();
    } finally { process.env.PATH = saved; }
    expect(readFileSync(log,"utf8")).toBe("0".repeat(40) + " " + head + " 1 1\n");
});

/** The hook also works in a second repository, which is returned. */
function hookWithTools(body: string) {
    const tools = join(box.home,"tools"), inTools = at(tools), count = join(box.home,"count");
    mkdirSync(tools);
    inTools("init","-q");
    writeFileSync(join(tools,"a"),"1\n");
    inTools("add",".");
    inTools("commit","-qm","tools");
    inTools("branch","stable");
    // The guard ends a hook that starts itself again.
    const guard = `echo "GIT_DIR=$GIT_DIR GIT_WORK_TREE=$GIT_WORK_TREE" >> "${count}"\n[ $(wc -l < "${count}") -gt 5 ] && exit 0\n`;
    box.put(".git/hooks/post-checkout","#!/bin/sh\n" + guard + body.replace("TOOLS",tools) + "\n");
    chmodSync(join(box.root,".git/hooks/post-checkout"),0o755);
    return {inTools,runs:() => readFileSync(count,"utf8")};
}

it("lets the hook of a new copy work in another repository, as `git worktree add` does", async () => {
    const head = save("a","1\n"), {inTools,runs} = hookWithTools("cd TOOLS && git switch -q stable && echo new >> a && git add a && git commit -qm 'log checkout'");
    const done = await f.go({kind:"worktree-add",from:head,branch:"job"});
    expect(done).toMatchObject({state:"done",branch:"job",head});
    expect(done.note).toBeUndefined();
    const panel = runs();
    expect([inTools("branch","--show-current"),inTools("log","-1","--format=%s"),inTools("status","--porcelain")]).toEqual(["stable","log checkout",""]);
    expect([box.git("rev-parse","job"),(await list()).find(w => !w.main)?.branch]).toEqual([head,"refs/heads/job"]);
    // Git itself gives the same.
    rmSync(join(box.home,"count"));
    inTools("switch","-q","main");
    rmSync(join(box.home,"count"),{force:true});
    box.git("worktree","add","-q","-b","plain",join(box.home,"plain"));
    expect(panel).toBe(runs());
},60000);

it("says where a hook moved the new copy", async () => {
    const head = save("a","1\n");
    hookWithTools("git switch -q -c elsewhere && git commit -q --allow-empty -m 'by hook'");
    const done = await f.go({kind:"worktree-add",from:head,branch:"job"});
    expect(done).toMatchObject({state:"done",branch:"elsewhere",head:box.git("rev-parse","elsewhere"),checkout:expect.any(String)});
    expect(done.note).toContain("post-checkout 훅이 다른 곳으로 옮겼습니다. 지금 위치: elsewhere " + done.head!.slice(0,8));
},60000);

it("keeps a new copy without files if a filter of the user fails", async () => {
    save("a","1\n");
    const head = save(".gitattributes","a filter=broken\n");
    // Git reads a file again that is as new as its index.
    box.git("config","--global","filter.broken.clean","cat");
    box.git("config","--global","filter.broken.smudge","false");
    // Git reads a file again that was written in the same second as its index. That way has to work, however fast this computer is.
    box.git("config","--global","filter.broken.clean","cat");
    box.git("config","--global","filter.broken.required","true");
    const done = await f.go({kind:"worktree-add",from:head,branch:"job"});
    expect(done).toMatchObject({state:"done",branch:"job",head,note:expect.stringContaining("git reset --hard")});
    expect((await list()).map(w => w.branch)).toEqual(["refs/heads/main","refs/heads/job"]);
},60000);

it("names no hook if Git only calls the branch of a new copy by another name", async () => {
    const head = save("a","1\n"), hook = expect.not.stringContaining("훅");
    box.git("branch","real");
    box.git("symbolic-ref","refs/heads/alias","refs/heads/real");
    box.git("symbolic-ref","refs/heads/second","refs/heads/alias");
    const request = {kind:"worktree-add" as const,from:head,branch:"second"}, look = await f.preview(request);
    const done = await f.run(request,look.ids);
    expect([done.branch,done.note]).toEqual(["real",undefined]);
    // Git refuses the real branch in a second folder, so the panel says it first.
    expect((await f.preview({...request,branch:"alias"})).blocked).toMatchObject({code:"branch-in-use"});
    const nfd = "한글".normalize("NFD"), other = await f.go({...request,branch:nfd});
    expect(other.note ?? "").toEqual(hook);
    expect((other.branch ?? "").normalize("NFC")).toBe("한글");
    // The list and the answers use the same name everywhere.
    const switched = await f.go({kind:"branch-create",name:"새 가지".replace(" ","-").normalize("NFD"),from:head,switch:true});
    expect(switched).toMatchObject({state:"done",branch:(await f.status()).branch});
    box.git("switch","-q","main");
    expect((await f.go({kind:"switch",branch:(await f.api<References>("gitReferences")).branches.find(b => b.name.startsWith("새"))!.ref})).state).toBe("done");
},60000);

it("recognises a copy of a branch with a second name after a lost answer", async () => {
    const head = save("a","1\n");
    box.git("branch","real");
    box.git("symbolic-ref","refs/heads/alias","refs/heads/real");
    const path = await copy("alias",head), repo = await openRepository(box.root);
    const around = {connect:() => ({checkout:"c"})} as unknown as Surroundings;
    const answer = (branch: string) => addedWorktree(repo,around,{kind:"worktree-add",from:head,branch},{path,from:head});
    expect(await answer("alias")).toMatchObject({state:"done",branch:"real"});
    expect(await answer("main")).toBeUndefined();
},60000);

it("asks about the recorded commit of a submodule that no branch holds, and still refuses for one made there", async () => {
    const lib = join(box.home,"lib"), inLib = at(lib);
    mkdirSync(lib);
    inLib("init","-q");
    inLib("commit","-q","--allow-empty","-m","start");
    box.git("submodule","--quiet","add",lib,"lib");
    const inSub = at(join(box.root,"lib"));
    inLib("switch","-q","-c","topic");
    inLib("commit","-q","--allow-empty","-m","topic");
    inSub("fetch","-q");
    inSub("checkout","-q","origin/topic");
    box.git("add","lib");
    box.git("commit","-qm","sub");
    inLib("switch","-q","main");
    inLib("branch","-D","topic");
    inLib("config","uploadpack.allowAnySHA1InWant","true");
    inSub("fetch","-q","--prune");
    const path = await copy("job",box.git("rev-parse","HEAD")), pinned = inSub("rev-parse","HEAD");
    at(path)("submodule","--quiet","update","--init");
    const sub = at(join(path,"lib")), remove = {...await removal(path),ignored:undefined}, look = () => f.preview(remove);
    expect(sub("rev-parse","HEAD")).toBe(pinned);
    // The submodule of the repository itself has the same commit checked out.
    const kept = await look();
    expect([kept.blocked,kept.confirm,kept.facts.tags]).toEqual([undefined,undefined,[]]);
    inSub("checkout","-q","main");
    const named = await look();
    expect([named.blocked,named.confirm?.field,named.facts.tags]).toEqual([undefined,"ignored",["lib: " + pinned.slice(0,8)]]);
    expect(await code(f.run(remove,named.ids))).toBe("confirm");
    // Also without the folder.
    renameSync(path,path + "-moved");
    expect(await f.preview({...remove,missing:true})).toMatchObject({confirm:{field:"missing"},facts:{tags:["lib: " + pinned.slice(0,8)]}});
    renameSync(path + "-moved",path);

    const refused = {code:"submodule-work"};
    sub("branch","mine");
    expect((await look()).blocked).toMatchObject(refused);
    sub("branch","-D","mine");
    sub("commit","-q","--allow-empty","-m","made here");
    at(path)("add","lib");
    at(path)("commit","-qm","newer lib");
    expect((await look()).blocked).toMatchObject(refused);
    at(path)("reset","-q","--hard","HEAD^");
    sub("checkout","-q",pinned);
    await f.go({...remove,ignored:true});
    expect(existsSync(path)).toBe(false);
},60000);
