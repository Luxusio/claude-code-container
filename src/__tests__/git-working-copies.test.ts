import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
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
    expect((await nested())?.code).toBe("in-use");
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
},60000);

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
},60000);

it("does not remove a copy that it only refuses because of its own commands", async () => {
    const head = (save("a","1\n"),save(".gitignore",".env\n")), path = await copy("side",head);
    box.git("config","extensions.worktreeConfig","true");
    at(path)("config","--worktree","filter.evil.clean","cat");
    writeFileSync(join(path,".env"),"KEY");
    const remove = {...await removal(path),ignored:false}, look = await f.preview(remove);
    expect(look.blocked?.code).toBe("untrusted");
    expect(await code(f.run(remove,look.ids))).toBe("untrusted");
    expect(readFileSync(join(path,".env"),"utf8")).toBe("KEY");
},60000);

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

it("keeps a commit that only a tag in a submodule holds, and names the tag", async () => {
    const {path,sub,modules} = await copyWithSubmodule(), remove = await removal(path);
    expect((await f.preview(remove)).blocked).toBeUndefined();
    tagged(sub,"keep");
    expect((await f.preview(remove)).blocked).toMatchObject({code:"submodule-work",message:expect.stringMatching(/: lib \(tag: keep\)$/)});
    expect(await code(f.go(remove))).toBe("submodule-work");
    at(path)("submodule","--quiet","deinit","-f","lib");
    expect((await f.preview(remove)).blocked?.message).toContain("lib (tag: keep)");
    expect(existsSync(modules)).toBe(true);
    execFileSync("git",["--git-dir=" + modules,"tag","-d","keep"],{stdio:"ignore"});
    await f.go(remove);
    expect(existsSync(path)).toBe(false);
},60000);

it("keeps a clone in an ignored folder for its tag, and for a further worktree of it", async () => {
    const {path} = await copyWithSubmodule(), own = join(path,"vendor/own"), inOwn = at(own), away = join(box.home,"away");
    writeFileSync(join(box.root,".git/info/exclude"),"vendor/\n");
    at(box.home)("clone","-q",join(box.home,"lib"),own);
    const remove = await removal(path), blocked = async () => (await f.preview(remove)).blocked;
    expect(await blocked()).toBeUndefined();
    tagged(inOwn,"keep");
    expect(await blocked()).toMatchObject({code:"nested",message:expect.stringMatching(/: vendor\/own \(tag: keep\)$/)});
    inOwn("tag","-d","keep");
    inOwn("worktree","add","-q","--detach",away);
    expect(await blocked()).toMatchObject({code:"nested",message:expect.stringMatching(`: vendor/own \\(worktree: ${away}\\)$`)});
    // Its folder is gone, its commit is not.
    at(away)("commit","-q","--allow-empty","-m","only here");
    rmSync(away,{recursive:true});
    expect(await blocked()).toMatchObject({code:"nested",message:expect.stringMatching(/: vendor\/own$/)});
    inOwn("worktree","prune");
    expect(await blocked()).toBeUndefined();
},60000);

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
    expect([look.blocked,look.confirm?.field]).toEqual([undefined,"missing"]);
    await f.go(remove);
    expect(existsSync(modules)).toBe(false);
},60000);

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
},60000);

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
    expect(readFileSync(log,"utf8")).toBe(head + " " + head + " 1 1\n");
});

it("keeps a copy in which a session started after the last look", async () => {
    const head = save("a","1\n"), path = await copy("late",head), remove = await removal(path);
    const checkout = f.projects.find(path)!.checkout.id, {ids} = await f.preview(remove), has = box.outside.has.bind(box.outside);
    box.outside.has = folder => {
        // The last question of the look. The session appears right after it.
        if (folder === path && !box.running.length) box.running.push({id:randomUUID(),title:"Shell",state:"running",refs:{checkouts:[checkout],cwdRef:checkout}});
        return has(folder);
    };
    expect(await code(f.run(remove,ids))).toBe("in-use");
    expect([existsSync(join(path,"a")),f.projects.find(path)?.checkout.id]).toEqual([true,checkout]);
    box.running.length = 0;
    box.outside.has = has;
    await f.go(remove);
    expect(existsSync(path)).toBe(false);
});
