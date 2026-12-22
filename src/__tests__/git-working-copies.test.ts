import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
});
