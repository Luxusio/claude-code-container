import { realProgram } from "./helpers/programs.js";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, basename, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Surroundings } from "../git/adapters/plan.js";
import { openRepository } from "../git/adapters/repository.js";
import { addedWorktree } from "../git/adapters/worktrees.js";
import type { Preview, References } from "../git/domain/model.js";
import { nativeGit } from "../repository/adapters/git.js";
import { getWorkspacePath } from "../worktree.js";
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
},180000);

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
    // The user can agree to lose a commit once it is named, whoever made it.
    expect(await f.preview(remove)).toMatchObject({confirm:{field:"ignored"},facts:{tags:["lib: " + own.slice(0,8)]}});
    at(join(path,"lib"))("push","-q","origin",own + ":refs/heads/kept");
    at(join(path,"lib"))("fetch","-q");
    expect((await f.preview(remove)).facts.tags).toEqual([]);
    await f.go(remove);
    expect([existsSync(path),box.git("branch","--list","job")]).toEqual([false,"  job"]);
},180000);

it("does not remove a copy that it only refuses because of its own commands", async () => {
    const head = (save("a","1\n"),save(".gitignore",".env\n")), path = await copy("side",head);
    box.git("config","extensions.worktreeConfig","true");
    at(path)("config","--worktree","filter.evil.clean","cat");
    writeFileSync(join(path,".env"),"KEY");
    const remove = {...await removal(path),ignored:false}, look = await f.preview(remove);
    expect(look.blocked?.code).toBe("untrusted");
    expect(await code(f.run(remove,look.ids))).toBe("untrusted");
    expect(readFileSync(join(path,".env"),"utf8")).toBe("KEY");
},180000);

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
    return {path,sub:at(join(path,"lib")),modules:join(box.root,".git/worktrees",basename(path),"modules/lib")};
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
},180000);

// It refused these before. Now each commit is named and the user decides, so only files that are not committed refuse.
it("names a branch, the stash, HEAD and earlier positions of a submodule, and refuses only for files", async () => {
    const {path,sub} = await copyWithSubmodule(), remove = {...await removal(path),ignored:undefined}, start = sub("rev-parse","HEAD");
    const short = (name = "HEAD") => sub("rev-parse","--short=8",name), made: string[] = [];
    const named = async () => (await f.preview(remove)).facts.tags;
    tagged(sub,"keep");
    sub("branch","mine","keep^{}");
    made.push(`lib: keep (${short("mine")})`,`lib: mine (${short("mine")})`);
    expect(await named()).toEqual(made);
    // Made on no branch and left again, amended, and taken over from another one.
    sub("commit","-q","--allow-empty","-m","detached");
    made.push("lib: " + short());
    sub("commit","-q","--allow-empty","--amend","-m","amended");
    made.push("lib: " + short());
    sub("checkout","-q",start);
    // Without -x it is the very same commit when the second is still the same.
    sub("cherry-pick","-x","--allow-empty","mine");
    made.push("lib: " + short());
    sub("checkout","-q",start);
    const before = await f.preview(remove);
    expect([before.blocked,before.confirm?.field,before.facts.tags]).toEqual([undefined,"ignored",[...made].sort()]);
    writeFileSync(join(path,"lib/a"),"2\n");
    expect((await f.preview(remove)).blocked).toMatchObject({code:"dirty"});
    sub("stash","-q");
    const all = await f.preview(remove);
    expect(all.blocked).toBeUndefined();
    expect(all.facts.tags).toEqual(expect.arrayContaining([...made,`lib: stash (${short("stash")})`]));
    // The agreement counts for exactly the list that was shown.
    expect(await code(f.run({...remove,ignored:true},before.ids))).toBe("changed");
    expect(await code(f.run(remove,all.ids))).toBe("confirm");
    expect(existsSync(path)).toBe(true);
    await f.run({...remove,ignored:true},all.ids);
    expect(existsSync(path)).toBe(false);
},180000);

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
    // Without the tag only the record of HEAD leads to the commit, which would still be lost.
    at(join(one.path,"lib"))("tag","-d","own");
    expect((await f.preview(one.remove)).facts.tags).toEqual([expect.stringMatching(/^lib: [0-9a-f]{8}$/)]);
    await f.go({...one.remove,ignored:true});
    expect(existsSync(one.path)).toBe(false);

    // The repository itself does not have the library, so all releases are named and nothing is refused.
    const two = await fresh("two");
    rmSync(join(box.root,".git/modules"),{recursive:true});
    const all = await f.preview(two.remove);
    expect([all.blocked,all.confirm?.field]).toEqual([undefined,"ignored"]);
    expect(all.facts.tags).toEqual([0,1,2,3,4,5,6,7].map(i => expect.stringMatching("^lib: v" + i + " \\([0-9a-f]{8}\\)$")));
    await f.go({...two.remove,ignored:true});
    expect(existsSync(two.path)).toBe(false);
},180000);

it.skipIf(process.platform === "win32")("keeps a copy with a hidden edit of a file whose name Git would read differently from a list", async () => {
    const twins = ["Icon","Icon\r","a","\"a\"","\"q","two\nlines"];
    for (const name of twins) box.put(name,"same\n");
    box.git("add",".");
    box.git("commit","-qm","twins");
    const path = await copy("twins",box.git("rev-parse","HEAD")), remove = await removal(path);
    at(path)("update-index","--assume-unchanged","--",...twins);
    expect((await f.preview(remove)).blocked).toBeUndefined();
    for (const name of twins) {
        writeFileSync(join(path,name),"mine\n");
        expect((await nativeGit.leftovers(path)).hidden).toEqual([name]);
        expect(await code(f.go(remove))).toBe("hidden");
        writeFileSync(join(path,name),"same\n");
    }
    expect((await nativeGit.leftovers(path)).hidden).toEqual([]);
},180000);

it.skipIf(process.platform === "win32")("counts a hidden file as edited when its name is not UTF-8 or nobody may look at it", async () => {
    save("shut/a","1\n");
    const sha = box.git("rev-parse","HEAD:shut/a"), hidden = async () => (await nativeGit.leftovers(box.root)).hidden;
    const input = (args: string[], data: Buffer) => execFileSync("git",args,{cwd:box.root,input:data});
    const folder = Buffer.from([0x64,0xe9]), names = [Buffer.from([0x63,0xe9]),Buffer.concat([folder,Buffer.from("/x")])];
    for (const name of names) {
        input(["update-index","-z","--index-info"],Buffer.concat([Buffer.from(`100644 ${sha}\t`),name,Buffer.from([0])]));
        input(["update-index","-z","--skip-worktree","--stdin"],Buffer.concat([name,Buffer.from([0])]));
    }
    // Left out on purpose, as in a sparse checkout.
    expect(await hidden()).toEqual([]);
    // A disk of macOS takes only UTF-8. There a file whose name reads the same is in its place, with the content that Git expects.
    const onDisk = (name: Buffer) => Buffer.concat([Buffer.from(box.root + "/"),process.platform === "darwin" ? Buffer.from(name.toString("utf8")) : name]);
    writeFileSync(onDisk(names[0]),"1\n");
    expect(await hidden()).toEqual(["c\ufffd"]);
    mkdirSync(onDisk(folder));
    expect(await hidden()).toEqual(["c\ufffd"]);
    writeFileSync(onDisk(names[1]),"1\n");
    expect(await hidden()).toEqual(["c\ufffd","d\ufffd/x"]);
    rmSync(onDisk(names[0]));
    rmSync(onDisk(folder),{recursive:true});

    box.git("update-index","--assume-unchanged","shut/a");
    expect(await hidden()).toEqual([]);
    if (process.getuid?.() === 0) return; // may look everywhere
    chmodSync(join(box.root,"shut"),0);
    try { expect(await hidden()).toEqual(["shut/a"]); } finally { chmodSync(join(box.root,"shut"),0o700); }
},180000);

it("takes a folder in the copy for one inside it although its name begins with two dots", async () => {
    const path = await copy("dots",save(".gitignore","..cache/\n")), remove = await removal(path);
    const cache = join(path,"..cache"), inner = join(cache,"r"), list = join(box.root,".git/objects/info/alternates");
    const blocked = async () => (await f.preview(remove)).blocked;
    execFileSync("git",["clone","-q",box.root,inner]);
    at(inner)("commit","-q","--allow-empty","-m","only there");
    const commit = at(inner)("rev-parse","HEAD");
    at(inner)("push","-q","origin","HEAD:refs/heads/borrowed");
    at(inner)("fetch","-q");
    // The branch of the repository stays, and its commit is only in the clone.
    rmSync(join(box.root,".git/objects",commit.slice(0,2),commit.slice(2)));
    writeFileSync(list,join(inner,".git/objects") + "\n");
    expect(box.git("rev-parse","borrowed^{commit}")).toBe(commit);
    expect(await blocked()).toMatchObject({code:"used-elsewhere",message:expect.stringContaining(join(box.root,".git"))});
    expect(await code(f.go(remove))).toBe("used-elsewhere");
    expect(box.git("log","-1","--format=%s","borrowed")).toBe("only there");

    rmSync(list);
    box.git("update-ref","-d","refs/heads/borrowed");
    at(inner)("worktree","add","-q","--detach",join(cache,"wt"));
    const held = await nativeGit.leftovers(path);
    expect(held.users).toEqual([]);
    expect(held.nested).toContain("..cache/wt");
    expect(await blocked()).toMatchObject({code:"nested",message:expect.stringContaining("..cache/wt")});
},180000);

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
    expect(await blocked()).toMatchObject({code:"used-elsewhere",message:expect.stringMatching(new RegExp(": " + away.replaceAll("\\","\\\\") + "$"))});
    // One inside the copy does not stay. It goes with the copy.
    const beside = join(path,"vendor/beside");
    inOwn("worktree","add","-q","--detach",beside);
    expect(await blocked()).toMatchObject({code:"used-elsewhere",message:expect.stringMatching(new RegExp(": " + away.replaceAll("\\","\\\\") + "$"))});
    inOwn("worktree","remove",away);
    expect(await blocked()).toMatchObject({code:"nested",message:expect.stringMatching(/: vendor\/beside$/)});
    inOwn("worktree","remove",beside);
    inOwn("worktree","add","-q","--detach",away);
    // Its folder is gone, its commit is not.
    at(away)("commit","-q","--allow-empty","-m","only here");
    rmSync(away,{recursive:true});
    expect(await blocked()).toMatchObject({code:"nested",message:expect.stringMatching(/: vendor\/own$/)});
    inOwn("worktree","prune");
    expect(await blocked()).toBeUndefined();
},180000);

it("does not clean up a missing copy while its registration holds work of a submodule", async () => {
    const {path,sub,modules} = await copyWithSubmodule(), remove = {...await removal(path),missing:true}, moved = path + "-moved";
    sub("switch","-q","--detach");
    sub("commit","-q","--allow-empty","-m","only here");
    const own = sub("rev-parse","HEAD");
    renameSync(path,moved);
    // The commit is named and not refused, like in a copy that is there.
    const tags = ["lib: " + own.slice(0,8)], gone = await f.preview(remove);
    expect(gone).toMatchObject({confirm:{field:"missing",message:expect.stringContaining("(1건)")},facts:{tags}});
    expect(await code(f.run({...remove,missing:undefined},gone.ids))).toBe("confirm");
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
},180000);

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
    box.put(".git/extra",`[filter "evil"]\n\tsmudge = ${trap.replaceAll("\\","/")}\n\trequired = true\n[core]\n\thooksPath = ${hooks.replaceAll("\\","/")}\n`);
    expect((await f.status()).untrusted).toBeUndefined();
    const done = await f.go({kind:"worktree-add",from:head,branch:"evil"});
    expect(done).toMatchObject({state:"done",note:expect.stringMatching(/filter\.evil\.smudge.*core\.hookspath/)});
    const path = (await list()).find(w => w.branch === "refs/heads/evil")!.path;
    expect([readFileSync(join(path,"a"),"utf8"),existsSync(ran)]).toEqual(["1\n",false]);
    // The new copy asks.
    f.base.checkout = done.checkout!;
    const {untrusted,changes} = await f.status();
    // Two settings, and three hooks in the folder that one of them names.
    expect([untrusted?.commands.length,changes]).toEqual([5,[]]);
    expect(existsSync(ran)).toBe(false);
},180000);

it("runs the hook of the user in a new copy like Git does, also with a Git that cannot run hooks by itself", async () => {
    const log = join(box.home,"log"), head = save("a","1\n"), real = realProgram("git");
    box.hook("post-checkout",`echo "$1 $2 $3 $(cat a)" >> "${log}"\n`);
    await copy("one",head);
    expect(readFileSync(log,"utf8")).toBe("0".repeat(40) + " " + head + " 1 1\n");
    rmSync(log);
    const bin = join(box.home,"bin"), saved = process.env.PATH;
    mkdirSync(bin);
    writeFileSync(join(bin,"git"),"#!/bin/sh\n" + `for a in "$@"; do\n[ "$a" = hook ] && { echo "git: 'hook' is not a git command." >&2; exit 1; }; done\nexec "${real}" "$@"\n`);
    chmodSync(join(bin,"git"),0o755);
    process.env.PATH = bin + delimiter + saved;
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
    box.hook("post-checkout",guard + body.replace("TOOLS",'"' + tools.replaceAll("\\","/") + '"') + "\n");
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
},180000);

it("says where a hook moved the new copy", async () => {
    const head = save("a","1\n");
    hookWithTools("git switch -q -c elsewhere && git commit -q --allow-empty -m 'by hook'");
    const done = await f.go({kind:"worktree-add",from:head,branch:"job"});
    expect(done).toMatchObject({state:"done",branch:"elsewhere",head:box.git("rev-parse","elsewhere"),checkout:expect.any(String)});
    expect(done.note).toContain("post-checkout 훅이 다른 곳으로 옮겼습니다. 지금 위치: elsewhere " + done.head!.slice(0,8));
},180000);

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
},180000);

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
    expect((await f.go({kind:"switch",branch:(await f.api<References>("gitReferences")).branches.find(b => b.name.normalize("NFC").startsWith("새"))!.ref})).state).toBe("done");
},180000);

it("recognises a copy of a branch with a second name after a lost answer", async () => {
    const head = save("a","1\n");
    box.git("branch","real");
    box.git("symbolic-ref","refs/heads/alias","refs/heads/real");
    const path = await copy("alias",head), repo = await openRepository(box.root);
    const around = {connect:() => ({checkout:"c"})} as unknown as Surroundings;
    const answer = (branch: string) => addedWorktree(repo,around,{kind:"worktree-add",from:head,branch},{path,from:head});
    expect(await answer("alias")).toMatchObject({state:"done",branch:"real"});
    expect(await answer("main")).toBeUndefined();
},180000);

it("does not remove a copy while a branch in its submodule cannot be read", async () => {
    const {path,sub,modules} = await copyWithSubmodule(), remove = await removal(path), start = sub("rev-parse","HEAD");
    sub("switch","-q","-c","wip");
    const made = ["P","Q"].map(message => {
        sub("commit","-q","--allow-empty","-m",message);
        return sub("rev-parse","HEAD");
    });
    sub("checkout","-q",start);
    const named = (await f.preview(remove)).facts.tags;
    expect(named).toEqual([`lib: ${made[0].slice(0,8)}`,`lib: wip (${made[1].slice(0,8)})`]);
    rmSync(join(modules,"logs"),{recursive:true});
    const file = (sha: string) => join(modules,"objects",sha.slice(0,2),sha.slice(2));
    // The commit of the branch itself, and the one below it.
    for (const sha of [...made].reverse()) {
        renameSync(file(sha),join(box.home,"away"));
        expect((await f.preview(remove)).blocked,sha).toMatchObject({code:"not-readable",message:expect.stringMatching(/: lib$/)});
        expect(await code(f.go(remove))).toBe("not-readable");
        renameSync(join(box.home,"away"),file(sha));
    }
    expect((await f.preview(remove)).facts.tags).toEqual(named);
},180000);

it("does not remove a copy whose objects a repository that stays reads", async () => {
    const {path,sub,modules} = await copyWithSubmodule(), remove = await removal(path), store = join(box.root,".git/modules/lib");
    sub("commit","-q","--allow-empty","-m","only here");
    const named = [`lib: ${sub("rev-parse","--short=8","HEAD")}`];
    sub("checkout","-q","HEAD^");
    const list = join(store,"objects/info/alternates");
    expect((await f.preview(remove)).facts.tags).toEqual(named);
    // Directly, and through another store that stays.
    const between = join(box.home,"between/objects");
    mkdirSync(join(between,"info"),{recursive:true});
    writeFileSync(join(between,"info/alternates"),join(modules,"objects") + "\n");
    for (const target of [join(modules,"objects"),between]) {
        writeFileSync(list,target + "\n");
        expect((await f.preview(remove)).blocked,target).toMatchObject({code:"used-elsewhere",message:expect.stringContaining(store)});
        expect(await code(f.go(remove))).toBe("used-elsewhere");
    }
    renameSync(path,path + "-moved");
    expect((await f.preview({...remove,missing:true})).blocked).toMatchObject({code:"used-elsewhere",message:expect.stringContaining(store)});
    renameSync(path + "-moved",path);
    // A store that has nothing to do with the copy is no reason.
    writeFileSync(join(between,"info/alternates"),"");
    expect((await f.preview(remove)).facts.tags).toEqual(named);
    await f.go(remove);
    expect(existsSync(path)).toBe(false);
},180000);

/** A copy of a repository with two versions of `lib`, whose newer commit no branch of the library has any more. */
async function copyWithDeletedBranch() {
    const lib = join(box.home,"lib"), inLib = at(lib), inner = join(box.home,"inner");
    for (const folder of [inner,lib]) {
        mkdirSync(folder);
        at(folder)("init","-q");
        at(folder)("commit","-q","--allow-empty","-m","start");
    }
    inLib("submodule","--quiet","add",inner,"inner");
    inLib("commit","-qm","inner");
    inLib("config","uploadpack.allowAnySHA1InWant","true");
    box.git("submodule","--quiet","add",lib,"lib");
    box.git("commit","-qm","older");
    const older = box.git("rev-parse","HEAD"), main = at(join(box.root,"lib"));
    inLib("switch","-q","-c","topic");
    inLib("commit","-q","--allow-empty","-m","topic");
    main("fetch","-q");
    main("checkout","-q","origin/topic");
    box.git("commit","-qam","newer");
    inLib("switch","-q","main");
    inLib("branch","-D","topic");
    main("fetch","-q","--prune");
    const path = await copy("job",older), pinned = main("rev-parse","HEAD");
    at(path)("submodule","--quiet","update","--init","--recursive");
    const remove = {...await removal(path),ignored:undefined};
    return {path,older,pinned,main,remove,sub:at(join(path,"lib")),look:() => f.preview(remove)};
}
it("lets a copy go whose submodule only has commits that stay, however it came to them", async () => {
    const {path,older,pinned,main,sub,remove,look} = await copyWithDeletedBranch(), inCopy = at(path);
    const nothing = async (how: string) => {
        expect(sub("rev-parse","HEAD") === pinned,how).toBe(how !== "back");
        const {blocked,confirm,facts} = await look();
        expect([blocked,confirm,facts.tags],how).toEqual([undefined,undefined,[]]);
    };
    inCopy("-c","submodule.recurse=true","merge","-q","main");
    inCopy("submodule","--quiet","update");
    await nothing("merge and update");
    inCopy("reset","-q","--hard","--recurse-submodules",older);
    await nothing("back");
    inCopy("reset","-q","--hard","--recurse-submodules","main");
    await nothing("reset");
    inCopy("switch","-q","--recurse-submodules","--detach",older);
    inCopy("switch","-q","--recurse-submodules","job");
    await nothing("switch");
    sub("reflog","expire","--expire=now","--all");
    await nothing("no reflog");
    // Another branch is checked out there now, but the commit is still in the repository.
    main("checkout","-q","main");
    await nothing("only stored");
    await f.run(remove,(await look()).ids);
    expect(existsSync(path)).toBe(false);
},180000);
it("names the commit of a deleted library branch once nothing that stays has it", async () => {
    const {path,pinned,main,sub,remove,look} = await copyWithDeletedBranch(), other = await copy("other",box.git("rev-parse","main"));
    at(path)("-c","submodule.recurse=true","merge","-q","main");
    at(path)("submodule","--quiet","update");
    at(other)("submodule","--quiet","update","--init");
    main("checkout","-q","main");
    main("reflog","expire","--expire=now","--all");
    main("gc","-q","--prune=now");
    expect(() => main("cat-file","-e",pinned)).toThrow();
    // The submodule of another copy has it.
    expect((await look()).facts.tags).toEqual([]);
    await f.go({...await removal(other),ignored:true});
    const tags = ["lib: " + pinned.slice(0,8)], named = await look();
    expect([named.blocked,named.confirm?.field,named.facts.tags]).toEqual([undefined,"ignored",tags]);
    expect(await code(f.run(remove,named.ids))).toBe("confirm");
    // Also without the folder.
    renameSync(path,path + "-moved");
    expect(await f.preview({...remove,missing:true})).toMatchObject({confirm:{field:"missing"},facts:{tags}});
    renameSync(path + "-moved",path);

    // A submodule of the submodule counts as well.
    const inner = at(join(path,"lib/inner"));
    inner("commit","-q","--allow-empty","-m","made here");
    sub("commit","-qam","newer inner");
    at(path)("commit","-qam","newer lib");
    const deeper = [...tags,"lib: " + sub("rev-parse","--short=8","HEAD"),"lib/inner: " + inner("rev-parse","--short=8","HEAD")].sort();
    expect((await look()).facts.tags).toEqual(deeper);

    // Nobody knows what stays if that cannot be read, so not even an agreement removes the copy.
    const objects = join(box.root,".git/modules/lib/objects");
    renameSync(objects,objects + "-away");
    mkdirSync(objects);
    expect((await look()).blocked).toMatchObject({code:"not-readable",message:expect.stringMatching(/: lib$/)});
    expect(await code(f.go({...remove,ignored:true}))).toBe("not-readable");
    rmSync(objects,{recursive:true});
    renameSync(objects + "-away",objects);
    await f.go({...remove,ignored:true});
    expect(existsSync(path)).toBe(false);
},180000);

it("sees the containers and ccc sessions of a copy that began before it was moved", async () => {
    box.put("a","1\n");
    box.git("add",".");
    box.git("commit","-qm","a");
    box.git("branch","side");
    const before = join(box.home,"before"), after = join(box.home,"after"), {projects} = f;
    box.git("worktree","add","-q","-b","copy",before);
    const {id:project} = projects.list()[0], {id:checkout} = projects.connect(project,before).checkouts[1];
    box.git("worktree","move",before,after);
    projects.relink(project,checkout,after);
    box.outside.add(before);
    const {worktrees} = await f.api<References>("gitReferences");
    const remove = {kind:"worktree-remove",worktree:worktrees.find(w => w.path === after)!.id} as const;
    expect((await f.preview(remove)).blocked?.code).toBe("in-use");
    const warnings = async () => (await f.api<Preview>("gitPreview",{checkout,request:{kind:"switch",branch:"refs/heads/side"}})).warnings;
    expect(await warnings()).toEqual([expect.stringContaining("컨테이너")]);
    box.outside.clear();
    expect(await warnings()).toEqual([]);
    expect((await f.preview(remove)).blocked).toBeUndefined();
});

it("leaves no new branch behind if its copy cannot be made", async () => {
    const head = save("a","1\n"), request = {kind:"worktree-add" as const,from:head,branch:"job"}, {ids} = await f.preview(request);
    // Git cannot write the registration of the copy.
    writeFileSync(join(box.root,".git/worktrees"),"");
    expect(await code(f.run(request,ids))).toBe("worktree-failed");
    expect(box.git("branch","--list","job")).toBe("");
    // So the same request is still what the user has seen.
    rmSync(join(box.root,".git/worktrees"));
    expect(await f.run(request,ids)).toMatchObject({state:"done",branch:"job",head});
});

it("puts a copy where `ccc @branch` looks for it, whatever the branch is called", async () => {
    const head = save("a","1\n");
    for (const branch of ["fix#12","feature/a+b"]) {
        const {facts} = await f.preview({kind:"worktree-add",from:head,branch});
        expect(facts.path).toBe(getWorkspacePath(box.root,branch));
    }
});
