import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { DiffResult, Request } from "../git/domain/model.js";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

let box: GitSandbox, f: ReturnType<GitSandbox["feature"]>;
beforeEach(() => { box = gitSandbox(); f = box.feature(); });
afterEach(() => box.close());

const save = (name: string, content: string, message = name) => { box.put(name,content); box.git("add","-f",name); box.git("commit","-qm",message); return box.git("rev-parse","HEAD"); };
const hook = (name: string, body: string) => { const file = join(box.root,".git/hooks",name); mkdirSync(join(box.root,".git/hooks"),{recursive:true}); writeFileSync(file,"#!/bin/sh\n" + body); chmodSync(file,0o755); };
const diff = (id: string) => f.api<DiffResult>("gitDiff",{id});
const abort: Request = {kind:"abort"}, skip: Request = {kind:"skip"}, onto = (name: string): Request => ({kind:"rebase",onto:"refs/heads/" + name}), merge = (name: string, mode: "ff" | "no-ff" = "ff"): Request => ({kind:"merge",source:"refs/heads/" + name,mode}), to = (name: string): Request => ({kind:"switch",branch:"refs/heads/" + name});
const keep = {kind:"stash" as const,message:"",untracked:false};
const blocked = async (request: Request) => (await f.preview(request)).blocked;
const settle = async (choice: "ours" | "theirs" = "theirs") => { const [row] = (await f.status()).changes.filter(r => r.layer === "conflict"); await f.run({kind:"resolve",file:row.id,choice},{[row.id]:row.seen}); };
/** Both branches change f, and side has one more commit. The present branch is side. */
const diverged = () => { save("f","base\n"); box.git("switch","-qc","side"); save("f","side\n"); save("more","1\n"); box.git("switch","-q","main"); save("f","main\n"); box.git("switch","-q","side"); };
/** A real repository as a submodule, with a file that only exists in there. */
const submodule = (name = "sub") => {
    const folder = join(box.root,name), git = (...args: string[]) => execFileSync("git",args,{cwd:folder}); mkdirSync(folder);
    git("init","-q"); git("commit","-q","--allow-empty","-m","one"); writeFileSync(join(folder,"own"),"MINE"); box.git("add",name); box.git("commit","-qm",name);
};

it("reports a refused commit as refused, whatever Git commands the hook ran", async () => {
    const bodies = ["git stash push -q --keep-index; echo 'lint: 1 error' >&2; git stash pop -q; exit 1\n","git reset -q; echo 'lint: 1 error' >&2; exit 1\n",
        "s=$(git stash create); git stash store $s; git reset -q --hard HEAD; git stash apply -q --index; git stash drop -q; echo 'lint: 1 error' >&2; exit 1\n"];
    save("a","1\n"); box.put("a","2\n"); await f.stage(await f.rows("a")); const head = box.git("rev-parse","HEAD");
    for (const body of bodies) for (const amend of [false,true]) {
        hook("pre-commit",body);
        expect(await f.go({kind:"commit",message:"x",...(amend ? {amend} : {})}).catch(e => e),body).toMatchObject({code:"commit-failed",details:{output:expect.stringContaining("lint: 1 error")}});
        expect([box.git("rev-parse","HEAD"),box.git("diff","--cached","--name-only")]).toEqual([head,"a"]);
    }
    // The same commands in a hook that agrees.
    hook("pre-commit",bodies[0].replace("exit 1","exit 0")); const done = await f.go({kind:"commit",message:"y"});
    expect([done.head,box.git("log","--format=%s"),box.git("show","HEAD:a")]).toEqual([box.git("rev-parse","HEAD"),"y\na","2"]);
});

it("notices a racing commit also behind a hook that resets", async () => {
    save("a","1\n"); box.put("a","2\n"); await f.stage(await f.rows("a"));
    hook("pre-commit","[ -n \"$INNER\" ] && exit 0; git reset -q --soft HEAD; (unset GIT_INDEX_FILE GIT_REFLOG_ACTION; echo ai > ai; git add ai; INNER=1 git commit -qm AI -- ai)\n");
    // Git itself refuses a commit whose parent moved while the hook ran, so nothing of the other program is undone.
    expect(await code(f.go({kind:"commit",message:"mine"}))).not.toBe("done");
    expect(box.git("log","--format=%s")).toBe("AI\na"); expect((await f.status()).changes.map(r => [r.path,r.layer])).toEqual([["a","staged"]]);
});

it("leaves the folder of a submodule in place and lets every command pass", async () => {
    save("a","1\n"); box.git("switch","-qc","side"); submodule(); const mine = () => box.get("sub/own");
    await f.go(to("main")); expect(mine()).toBe("MINE"); expect((await f.go(to("side"))).state).toBe("done"); await f.go(to("main"));
    expect((await f.go(merge("side","no-ff"))).state).toBe("done"); expect(mine()).toBe("MINE"); box.git("reset","-q","--hard","HEAD^1");
    // A rebase stops at the commit before the one with the submodule.
    box.git("switch","-qc","topic"); save("a","topic\n"); box.git("add","sub"); box.git("commit","-qm","sub"); box.git("switch","-q","main"); save("a","main\n");
    for (const end of ["abort","skip","continue"] as const) {
        box.git("switch","-qC","work","topic"); expect((await f.go(onto("main"))).state).toBe("conflict");
        if (end === "continue") await settle();
        expect((await f.go({kind:end})).state,end).toBe("done"); expect(mine()).toBe("MINE"); expect(box.git("ls-files","-s","sub")).toContain("160000");
    }
});

it("does not delete a submodule for a file of the same name", async () => {
    save("a","1\n"); box.git("switch","-qc","side"); save("sub","a file\n"); box.git("switch","-q","main"); submodule();
    expect(await blocked(to("side"))).toMatchObject({code:"overwrites",message:expect.stringContaining("sub/")}); expect(await code(f.go(to("side")))).toBe("overwrites");
    expect(box.get("sub/own")).toBe("MINE");
});

it("applies a stash completely or not at all, also over a file that was committed since", async () => {
    save("a","1\n"); box.put("a","2\n"); box.put("new","mine\n"); const {head} = await f.go({...keep,untracked:true}); save("new","committed\n");
    const apply: Request = {kind:"stash-apply",stash:head!};
    expect(await blocked(apply)).toMatchObject({code:"overwrites",message:expect.stringContaining("new")}); expect(await code(f.go(apply))).toBe("overwrites");
    expect([box.get("a"),box.get("new")]).toEqual(["1\n","committed\n"]);
    box.git("rm","-q","new"); box.git("commit","-qm","gone"); await f.go(apply); expect([box.get("a"),box.get("new")]).toEqual(["2\n","mine\n"]);
});

it("names edits that are hidden from Git before a command would lose them", async () => {
    save("conf","team\n"); diverged(); save("conf","side\n"); box.git("switch","-q","main"); save("z","1\n"); const hide = (flag: string) => { box.git("update-index","--" + flag,"conf"); box.put("conf","MINE\n"); };
    for (const flag of ["assume-unchanged","skip-worktree"]) {
        hide(flag); expect(await blocked(merge("side"))).toMatchObject({code:"hidden",message:expect.stringContaining("conf")}); expect(await code(f.go(merge("side")))).toBe("hidden"); expect(box.get("conf")).toBe("MINE\n");
        box.git("update-index","--no-" + flag,"conf"); box.git("checkout","-q","conf");
    }
    // Other files are merged as usual.
    box.git("branch","other","side^"); hide("assume-unchanged"); expect((await f.go(merge("other"))).state).toBe("conflict"); await f.go(abort); expect(box.get("conf")).toBe("MINE\n");
    // The reset of a whole stash would take the edit, that of chosen files does not.
    box.put("z","2\n"); expect(await blocked(keep)).toMatchObject({code:"hidden",message:expect.stringContaining("conf")});
    await f.go({...keep,files:(await f.rows("z")).map(r => r.id)}); expect([box.get("z"),box.get("conf")]).toEqual(["1\n","MINE\n"]);
    for (const request of [abort,skip]) {
        box.git("switch","-qC","work","main"); box.put("conf","MINE\n"); expect((await f.go(onto("other"))).state).toBe("conflict"); expect(box.get("conf")).toBe("MINE\n");
        const look = await f.preview(request); expect([look.confirm?.field,look.facts.ignored]).toEqual(["hidden",["conf"]]); expect(look.confirm?.message).toContain("conf");
        expect(await code(f.go(request))).toBe("confirm"); box.put("conf","MINE, newer\n"); expect(await code(f.run({...request,hidden:true} as Request,look.ids))).toBe("changed"); expect(box.get("conf")).toBe("MINE, newer\n");
        expect((await f.go({...request,hidden:true} as Request)).state).toBe("done");
    }
});

it("does not delete what took the place of a tracked file", async () => {
    save("d/y","1\n"); save("x","1\n"); diverged(); const swap = () => { rmSync(join(box.root,"x")); box.put("x/secret","MINE"); rmSync(join(box.root,"d"),{recursive:true}); box.put("d","MINE"); };
    swap(); box.put(".git/info/exclude","secret\n/d\n");
    const named = {code:"overwrites",message:expect.stringContaining("d, x/secret")};
    for (const untracked of [false,true]) expect(await blocked({...keep,untracked})).toMatchObject(named);
    rmSync(join(box.root,"x"),{recursive:true}); rmSync(join(box.root,"d")); box.git("checkout","-q","."); await f.go(onto("main")); swap();
    for (const request of [abort,skip]) expect(await blocked(request)).toMatchObject(named);
    expect([box.get("x/secret"),box.get("d")]).toEqual(["MINE","MINE"]);
    rmSync(join(box.root,"x"),{recursive:true}); rmSync(join(box.root,"d")); expect((await f.go(abort)).state).toBe("done");
    // A stash takes new files along, and the content of a file that is only gone from the index.
    rmSync(join(box.root,"x")); box.put("x/other","MINE"); expect((await blocked(keep))?.code).toBe("overwrites"); const {head} = await f.go({...keep,untracked:true}); expect(box.git("show",head + "^3:x/other")).toBe("MINE");
    box.git("rm","-q","--cached","x"); box.put("x","MINE"); const again = await f.go(keep); expect(box.git("show",again.head + ":x")).toBe("MINE");
    // Another repository in the place of a file.
    rmSync(join(box.root,"x")); mkdirSync(join(box.root,"x")); execFileSync("git",["init","-q"],{cwd:join(box.root,"x")}); execFileSync("git",["commit","-q","--allow-empty","-m","1"],{cwd:join(box.root,"x")});
    expect(await blocked(keep)).toMatchObject({code:"overwrites",message:expect.stringContaining("x/")});
});

it("sees where a rebase puts a new file when its folder was renamed", async () => {
    for (const n of [1,2,3]) save("old/" + n,"file " + n + "\n"); box.git("switch","-qc","side"); save("old/x","side\n"); box.git("switch","-q","main"); box.git("mv","old","next"); box.git("commit","-qm","renamed"); box.git("switch","-q","side");
    box.put(".git/info/exclude","next\n"); box.put("next/x","MINE");
    expect(await blocked(onto("main"))).toMatchObject({code:"overwrites",message:expect.stringContaining("next/x")}); expect(box.get("next/x")).toBe("MINE");
});

it("does not resolve a conflict over a folder that took the place of the file", async () => {
    diverged(); await f.go(onto("main")); rmSync(join(box.root,"f")); box.put(".git/info/exclude","secret\n"); box.put("f/secret","MINE");
    for (const choice of ["ours","theirs"] as const) expect(await code(settle(choice as "ours"))).toBe("whole-file");
    expect(await blocked(abort)).toMatchObject({code:"overwrites",message:expect.stringContaining("f/secret")}); expect(box.get("f/secret")).toBe("MINE");
});

it("tells apart what is staged and what is not, by the exact name of the file", async () => {
    const odd = "한 글[0]\nfile.txt", near = "한 글0\nfile.txt"; save(odd,"original\n"); box.put("--help","1\n"); box.git("add","."); save(near,"neighbor\n");
    box.put(odd,"staged\n"); box.git("add","."); box.put(odd,"working\n"); box.put(near,"unrelated\n"); box.put("--help","2\n");
    const rows = await f.rows(odd); expect(rows.map(r => r.layer)).toEqual(["staged","unstaged"]);
    expect((await diff(rows[0].id)).lines.slice(-2)).toEqual(["-original","+staged"]);
    const {lines} = await diff(rows[1].id); expect(lines.slice(-2)).toEqual(["-staged","+working"]); expect(lines.join("\n")).not.toContain("unrelated");
    expect((await diff((await f.rows("--help"))[0].id)).lines.at(-1)).toBe("+2");
});

it("limits what it shows, starts no program for it and follows no link", async () => {
    save("a","1\n"); const proof = join(box.home,"PWNED"); box.git("config","diff.external","touch " + proof); box.put(".git/info/attributes","* diff=x\n"); box.git("config","diff.x.textconv","touch " + proof + "; cat");
    box.put("large","new line\n".repeat(50000)); box.put("many","x\n".repeat(400000)); box.put("binary",Buffer.from([0,127,240])); box.put("a","2\n");
    for (const layer of ["untracked","staged"]) {
        const large = await diff((await f.rows("large",layer))[0].id), many = await diff((await f.rows("many",layer))[0].id);
        expect([large.truncated,large.lines.length,large.partial]).toEqual([true,20000,false]); expect(many.truncated).toBe(true);
        expect(await diff((await f.rows("binary",layer))[0].id)).toMatchObject({binary:true,lines:[]}); expect((await diff((await f.rows("a"))[0].id)).lines.at(-1)).toBe("+2"); box.git("add",".");
    }
    expect(existsSync(proof)).toBe(false);
    // An ID only selects a present change. A path is not accepted at all.
    expect(await code(diff("a".repeat(24)))).toBe("changed"); await expect(f.api("gitDiff",{id:"x",path:"../x"})).rejects.toThrow();
    // A remote that was added elsewhere has no refs yet, and the panel still has to offer it.
    const {refs} = await f.status(); box.git("remote","add","origin","/nowhere"); expect((await f.status()).refs).not.toBe(refs);
    box.put("note","local"); const [row] = await f.rows("note"); writeFileSync(join(box.home,"private"),"SECRET\n"); rmSync(join(box.root,"note")); symlinkSync(join(box.home,"private"),join(box.root,"note"));
    expect((await diff(row.id)).lines.join("\n")).not.toContain("SECRET");
    mkdirSync(join(box.root,"nested")); expect(await code(import("../git/adapters/repository.js").then(m => m.openRepository(join(box.root,"nested"))))).toBe("not-a-repository");
});
