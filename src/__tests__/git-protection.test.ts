import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DiffResult, Request } from "../git/domain/model.js";
import { fileSymlinkIfAllowed } from "./helpers/file-symlink-fixture.js";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

let box: GitSandbox, f: ReturnType<GitSandbox["feature"]>;
beforeEach(() => { box = gitSandbox(); f = box.feature(); });
afterEach(() => box.close());

const save = (name: string, content: string, message = name) => { box.put(name,content); box.git("add","-f",name); box.git("commit","-qm",message); return box.git("rev-parse","HEAD"); };
const hook = (name: string, body: string) => box.hook(name,body);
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
        hook("pre-commit",body); box.git("add","a");
        expect(await f.go({kind:"commit",message:"x",...(amend ? {amend} : {})}).catch(e => e),body).toMatchObject({code:"commit-failed",details:{output:expect.stringContaining("lint: 1 error")}});
        // As after `git commit`, what the hook did to the staging stays, and no change is lost.
        expect([box.git("rev-parse","HEAD"),box.git("diff","HEAD","--name-only")]).toEqual([head,"a"]);
    }
    box.git("add","a");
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

it.each(["merge","cherry-pick","revert"])("does not delete what took the place of a file when it ends a %s", async command => {
    save("d/y","1\n"); save("x","1\n"); save("gone","1\n"); save("other","1\n"); const base = box.git("rev-parse","HEAD"); box.put(".git/info/exclude","secret\ngone\n");
    const change = (value: string) => { box.put("d/y",value); box.put("x",value); }, commit = () => { box.git("add","-A"); box.git("commit","-qm","c"); return box.git("rev-parse","HEAD"); };
    change("side\n"); rmSync(join(box.root,"gone")); const side = commit();
    box.git("reset","-q","--hard",base); change("main\n"); const main = commit();
    // Something to revert: a commit that added the file, and a later one with the same lines.
    box.git("rm","-q","--cached","gone"); change("a\n"); rmSync(join(box.root,"gone")); commit(); change("b\n"); box.put("gone","1\n"); box.git("add","-f","gone"); const adds = commit(); change("c\n"); const last = commit();
    const [from,what] = command === "revert" ? [last,adds] : [main,side];
    const clear = () => { for (const name of ["x","d"]) rmSync(join(box.root,name),{recursive:true,force:true}); };
    for (const request of command === "merge" ? [abort] : [abort,skip]) {
        const name = [command,request.kind].join(" "); box.git("reset","-q","--hard",from); expect(() => box.git(command,what)).toThrow();
        const names = async (expected: string) => { expect(await blocked(request),name).toMatchObject({code:"overwrites",message:expect.stringMatching(expected)}); expect(await code(f.go(request)),name).toBe("overwrites"); };
        clear(); box.put("d","MINE"); await names(": d$"); box.put(".git/info/exclude","secret\ngone\n/d\n"); await names(": d$"); expect(box.get("d")).toBe("MINE");
        clear(); box.put("x/secret","MINE"); await names(": x/secret$"); expect(box.get("x/secret")).toBe("MINE");
        // The stopped commit deletes this one, and going back would write it again.
        clear(); box.put("gone","MINE"); await names(": gone$"); expect(box.get("gone")).toBe("MINE");
        rmSync(join(box.root,"gone")); box.put("other","MINE, tracked\n"); expect((await f.go(request)).state,name).toBe("done");
        expect([box.get("x"),box.get("other"),box.git("rev-parse","HEAD")],name).toEqual([box.git("show",from + ":x") + "\n","MINE, tracked\n",from]);
        box.put(".git/info/exclude","secret\ngone\n");
    }
    if (command === "revert") return;
    // A file that the operation had staged, and a folder in its place now. Git refuses this, so it is named before.
    box.git("reset","-q","--hard",base); box.git("switch","-qC","both"); box.put("other","2\n"); box.put("x","side\n"); commit(); box.git("switch","-qC","here",base); save("x","main\n");
    expect(() => box.git(command,"both")).toThrow(); rmSync(join(box.root,"other")); box.put("other/secret","MINE");
    expect(await blocked(abort)).toMatchObject({message:expect.stringContaining("other/secret")});
});

it("knows the first and the remaining commits of a cherry-pick or revert of several", async () => {
    save("f","1\n"); save("gone","1\n"); save("kept","1\n"); const base = box.git("rev-parse","HEAD"); box.put(".git/info/exclude","gone\nnew\nkept\n");
    box.git("rm","-q","gone"); box.git("commit","-qm","rm"); save("f","side\n"); save("new","1\n"); save("kept","2\n"); box.git("branch","side");
    const start = () => { box.git("reset","-q","--hard",base); save("f","main\n"); box.git("rm","-q","kept"); box.git("commit","-qm","no kept"); const head = box.git("rev-parse","HEAD"); expect(() => box.git("cherry-pick",base + "..side")).toThrow(); return head; };
    const head = start(); box.put("gone","MINE"); expect(await blocked(abort)).toMatchObject({code:"overwrites",message:expect.stringMatching(": gone$")}); rmSync(join(box.root,"gone"));
    // A commit that adds the file, and one that changes a file that is gone here.
    box.put("new","MINE"); box.put("kept","MINE"); await settle("ours"); const next: Request = {kind:"continue"};
    for (const request of [skip,next]) { expect(await blocked(request)).toMatchObject({code:"overwrites",message:expect.stringMatching(": kept, new$")}); expect(await code(f.go(request))).toBe("overwrites"); }
    expect([box.get("new"),box.get("kept")]).toEqual(["MINE","MINE"]); expect((await f.go(abort)).state).toBe("done"); expect(box.git("rev-parse","HEAD")).toBe(head);
    // Revert: the commit that is still to come deleted the file.
    box.git("reset","-q","--hard",base); rmSync(join(box.root,"new")); box.git("rm","-q","gone"); box.git("commit","-qm","rm"); save("f","2\n"); save("f","3\n"); expect(() => box.git("revert","HEAD~1","HEAD~2")).toThrow();
    box.put("gone","MINE"); expect(await blocked(skip)).toMatchObject({code:"overwrites",message:expect.stringMatching(": gone$")}); expect(await blocked(abort)).toBeUndefined(); await f.go(abort); expect(box.get("gone")).toBe("MINE");
});

it("sees a folder in the place of a file that is like the one with a conflict", async () => {
    // Git's search for renames pairs the deleted file with the conflict and lists neither.
    const same = Array.from({length:40},(_,i) => "key" + i + " = " + i + "\n").join(""); save("api/config.ini",same); save("web/config.ini",same); box.git("switch","-qc","side"); save("web/config.ini",same + "side\n"); save("more","1\n");
    box.git("switch","-q","main"); save("web/config.ini",same + "main\n"); box.git("switch","-q","side"); expect((await f.go(onto("main"))).state).toBe("conflict");
    const own = "api/config.ini/notes.txt", gone = () => rmSync(join(box.root,"api/config.ini"),{recursive:true});
    for (const ignored of ["","notes.txt\n"]) {
        box.put(".git/info/exclude",ignored); gone(); box.put(own,"MINE"); expect((await f.rows("api/config.ini")).map(r => [r.layer,r.code])).toEqual([["unstaged","D"]]);
        for (const request of [abort,skip]) { expect(await blocked(request)).toMatchObject({code:"overwrites",message:expect.stringMatching(": " + own + "$")}); expect(await code(f.go(request))).toBe("overwrites"); }
        expect(box.get(own)).toBe("MINE");
    }
    // Without the conflict, a new file that was only announced (add -N) hides the deleted one in the same way.
    await settle(); box.put("api/new.ini",same); box.git("add","-N","api/new.ini"); expect((await f.rows("api/new.ini"))[0]).toMatchObject({code:"R",from:"api/config.ini"});
    for (const request of [abort,skip]) expect(await blocked(request)).toMatchObject({code:"overwrites",message:expect.stringContaining(own)});
    gone(); expect((await f.go(abort)).state).toBe("done"); expect(box.get("api/config.ini")).toBe(same);
});

/** main and side change f. The other commits of side, b and c, each write a file of that name. */
const series = (...options: string[]) => {
    save("f","1\n"); save("b","1\n"); box.git("switch","-qc","side");
    for (const [i,name] of ["f","b","c"].entries()) { save(name,"side\n"); box.git("commit","-q","--amend","--no-edit","--date=2024-01-0" + (i + 1) + "T09:00:00Z"); }
    box.git("switch","-q","main"); const head = save("f","main\n");
    expect(() => box.git("cherry-pick",...options,"main..side")).toThrow(); return head;
};
const subjects = () => box.git("log","--format=%s").split("\n"), next: Request = {kind:"continue"};
const record = (message: string) => f.go({kind:"commit",message});

it("shows and continues a series that could not begin on a branch without commits", async () => {
    save("a","1\n");
    save("n","1\n");
    save("c","1\n");
    const shas = ["main~1","main"].map(name => box.git("rev-parse",name));
    box.git("switch","-q","--orphan","fresh");
    box.put("n","MINE\n");
    expect(() => box.git("cherry-pick",...shas)).toThrow();
    expect([".git/sequencer",".git/CHERRY_PICK_HEAD"].map(name => existsSync(join(box.root,name)))).toEqual([true,false]);
    const {head,changes,operation} = await f.status();
    expect([head,changes.map(row => row.path)]).toEqual(["",["n"]]);
    expect(operation).toMatchObject({kind:"cherry-pick",waiting:true,current:{sha:shas[0],subject:"n"}});
    expect(operation?.unsure).toBeUndefined();
    rmSync(join(box.root,"n"));
    expect((await f.go(next)).state).toBe("done");
    expect(subjects()).toEqual(["c","n"]);
});

it("keeps a series open after a commit in the middle of it", async () => {
    const start = series(); await settle(); expect((await f.preview({kind:"commit",message:"x"})).warnings.join()).toContain("2개 더 남아");
    const {head} = await record("f by hand"); const {operation} = await f.status(); expect(operation).toMatchObject({kind:"cherry-pick",waiting:true,current:{subject:"b"}}); expect(operation?.unsure).toBeUndefined();
    // The words of Git itself: the panel keeps its note in a file of its own now.
    expect((await f.api<{entries: {action: string}[]}>("gitReflog")).entries[0].action).toBe("commit (cherry-pick): f by hand");
    expect(box.get(".git/sequencer/ccc-settled")).toMatch(new RegExp("^" + head + " [0-9a-f]{40}\n$"));
    for (const request of [to("side"),merge("side")]) expect((await blocked(request))?.code).toBe("unfinished"); expect((await blocked(skip))?.code).toBe("invalid");
    // Git leaves HEAD where it is now, and touches no file.
    box.put("b","MINE"); await f.stage(await f.rows("b")); expect((await blocked(next))?.code).toBe("staged"); const look = await f.preview(abort); expect([look.facts.files,look.warnings.join()]).toEqual([[],expect.stringContaining("그대로")]);
    await f.go(abort); expect([box.get("b"),box.git("rev-parse","HEAD"),(await f.status()).operation]).toEqual(["MINE",head,undefined]);
    box.git("reset","-q","--hard",start); expect(() => box.git("cherry-pick","main..side")).toThrow(); await settle(); await record("f by hand");
    expect((await f.preview(next)).facts.commits?.map(c => c.subject)).toEqual(["b","c"]); box.put(".git/info/exclude","c\n"); box.put("c","MINE"); expect(await blocked(next)).toMatchObject({message:expect.stringMatching(": c$")}); rmSync(join(box.root,"c"));
    expect((await f.go(next)).state).toBe("done"); expect(subjects().slice(0,4)).toEqual(["c","b","f by hand","f"]); expect((await f.status()).operation).toBeUndefined(); await f.go(to("side"));
});

it.each(["continue","skip"] as const)("does not leave out the next commit of a series that Git could not begin on %s", async kind => {
    const start = series(); await settle(); box.put("b","MINE"); expect(await code(f.go({kind}))).toBe("stopped"); const done = kind === "continue" ? ["f"] : [];
    expect((await f.status()).operation).toMatchObject({kind:"cherry-pick",waiting:true,current:{subject:"b"}}); expect((await blocked(to("side")))?.code).toBe("unfinished"); expect(box.get("b")).toBe("MINE");
    expect((await f.preview(next)).facts.commits?.map(c => c.subject)).toEqual(["b","c"]); expect((await f.preview(skip)).facts.commits?.map(c => c.subject)).toEqual(["c"]);
    // Still in the way, so it stays the next one.
    expect(await code(f.go(next))).toBe("stopped"); expect((await f.status()).operation?.current?.subject).toBe("b");
    box.git("checkout","-q","b"); expect((await f.go(next)).state).toBe("done"); expect(subjects()).toEqual(["c","b",...done,"f","b","f"]); expect((await f.status()).operation).toBeUndefined();
    box.git("reset","-q","--hard",start); expect(() => box.git("cherry-pick","main..side")).toThrow(); await settle(); box.put("b","MINE"); expect(await code(f.go({kind}))).toBe("stopped");
    if (kind === "skip") { box.git("checkout","-q","b"); expect((await f.go(skip)).state).toBe("done"); expect(subjects().slice(0,2)).toEqual(["c","f"]); return; }
    expect((await f.preview(abort)).facts.lost?.map(c => c.subject)).toEqual(["f"]); expect((await f.go(abort)).state).toBe("done"); expect([box.get("b"),box.git("rev-parse","HEAD")]).toEqual(["MINE",start]);
});

it("stops at a conflict of the commit that it applies again, and names what an own commit or an option changes", async () => {
    series(); box.git("cherry-pick","--abort"); save("b","main\n","own b"); expect(() => box.git("cherry-pick","main..side")).toThrow(); box.put("b","MINE\n"); expect(await code(f.go(skip))).toBe("stopped"); await f.stage(await f.rows("b"));
    expect((await f.preview({kind:"commit",message:"x"})).warnings.join()).toMatch(/--continue를 실행하면.*: [0-9a-f]{8} b/); box.git("reset","-q"); box.git("checkout","-q","b");
    expect((await f.go(next)).state).toBe("conflict"); const {operation} = await f.status(); expect(operation).toMatchObject({current:{subject:"b"}}); expect(operation?.waiting).toBeUndefined();
    await settle(); expect((await f.go(next)).state).toBe("done"); expect(subjects().slice(0,3)).toEqual(["c","b","own b"]);
    box.git("switch","-q","-C","main","side~3"); save("f","main\n"); expect(() => box.git("cherry-pick","-x","main..side")).toThrow(); await settle("ours"); box.put("b","MINE\n"); expect(await code(f.go(skip))).toBe("stopped"); box.git("checkout","-q","b");
    expect((await blocked(next))?.code).toBe("options"); expect((await f.go(skip)).state).toBe("done");
});

it("keeps a series of reverts open as well", async () => {
    save("f","1\n"); save("b","1\n"); save("b","2\n","two"); save("f","2\n","change"); save("f","3\n","last"); expect(() => box.git("revert","HEAD~1","HEAD~2")).toThrow();
    await settle("ours"); box.put("f","3, by hand\n"); await f.stage(await f.rows("f")); await record("by hand"); expect((await f.status()).operation).toMatchObject({kind:"revert",waiting:true,current:{subject:"two"}}); const by = box.git("rev-parse","HEAD");
    expect((await f.go(next)).state).toBe("done"); expect([box.get("b"),box.get("f")]).toEqual(["1\n","3, by hand\n"]);
    // Somebody else has already undone it in other words. Git has nothing to commit then, and says so without a commit in progress.
    box.git("reset","-q","--hard",by); save("b","1\n","undone"); expect(() => box.git("revert","HEAD~3","HEAD~4")).toThrow(); await settle("ours"); expect(await f.go(skip).catch(e => e)).toMatchObject({code:"stopped",message:expect.stringContaining("'건너뛰기'")});
    expect((await f.go(skip)).state).toBe("done"); expect([subjects()[0],(await f.status()).operation]).toEqual(["undone",undefined]);
});

it("lets the user put an edit aside that is in the way of the next commit, without losing that commit", {timeout:300000}, async () => {
    const start = series(); await settle(); box.put("b","MINE\n"); expect(await code(f.go(next))).toBe("stopped"); const {head} = await f.go(keep); expect([box.get("b"),box.git("show",head + ":b")]).toEqual(["1\n","MINE"]);
    expect((await f.status()).operation).toMatchObject({waiting:true,current:{subject:"b"}}); expect((await f.go(next)).state).toBe("done"); expect(subjects().slice(0,4)).toEqual(["c","b","f","f"]);
    // Two reasons why b could not begin are left: committed outside of the panel, or in it.
    for (const outside of [true,false]) for (const kind of ["continue","skip"] as const) {
        box.git("reset","-q","--hard",start); expect(() => box.git("cherry-pick","main..side")).toThrow(); await settle(); box.put("b","1\nMINE\n"); expect(await code(f.go(next))).toBe("stopped"); await f.stage(await f.rows("b"));
        if (outside) box.git("commit","-qm","my edit"); else await record("my edit");
        expect((await f.status()).operation).toMatchObject({waiting:true,unsure:true,current:{subject:"b"}}); const look = await f.preview({kind}); expect(look.warnings.join()).toMatch(kind === "continue" ? /확인할 수 없습니다: [0-9a-f]{8} b\..*cherry-pick --continue/ : /적용하지 않고 계속합니다: [0-9a-f]{8} b/);
        expect(look.facts.commits?.map(c => c.subject)).toEqual(kind === "continue" ? ["b","c"] : ["c"]);
        if (kind === "continue") { expect((await f.go(next)).state).toBe("conflict"); await settle(); expect((await f.go(next)).state).toBe("done"); } else expect((await f.go(skip)).state).toBe("done");
        expect(subjects().slice(0,4)).toEqual(kind === "continue" ? ["c","b","my edit","f"] : ["c","my edit","f","f"]);
    }
});

it("sees that the next commit was applied outside of the panel", async () => {
    // With the option of the series, which names the commit, and without it.
    for (const option of ["-x",""]) {
        const start = series(...option ? [option] : []); await settle(); box.put("b","MINE\n"); expect(await code(f.go(next))).toBe("stopped"); box.git("checkout","-q","b");
        if (option) expect(await blocked(next)).toMatchObject({code:"options",message:expect.stringMatching(/git cherry-pick <옵션> [0-9a-f]{8}으로.*git cherry-pick --continue/)});
        box.git("cherry-pick",...option ? [option] : [],"side~1"); expect((await f.status()).operation).toMatchObject({waiting:true,current:{subject:"c"}}); expect((await blocked(skip))?.code).toBe("invalid");
        expect((await f.preview(next)).facts.commits?.map(c => c.subject)).toEqual(["c"]); expect((await f.go(next)).state).toBe("done"); expect(subjects().slice(0,4)).toEqual(["c","b","f","f"]);
        // The last one of the list.
        box.git("reset","-q","--hard",start); expect(() => box.git("cherry-pick","main..side~1")).toThrow(); await settle(); box.put("b","MINE\n"); expect(await code(f.go(next))).toBe("stopped"); box.git("checkout","-q","b"); box.git("cherry-pick","side~1");
        const {operation} = await f.status(); expect([operation?.waiting,operation?.current]).toEqual([true,undefined]); expect((await f.go(next)).state).toBe("done"); expect([subjects()[0],(await f.status()).operation]).toEqual(["b",undefined]);
        box.git("switch","-q","--detach"); box.git("branch","-D","main","side"); box.git("switch","-q","--orphan","main");
    }
});

it("does not go back to a settled commit when another one is picked in between", async () => {
    const start = series(); const other = () => { box.git("branch","-f","other",start); const copy = join(box.home,"copy"); box.git("worktree","add","-q",copy,"other"); writeFileSync(join(copy,"fix"),"1\n"); box.git("-C",copy,"add","fix"); box.git("-C",copy,"commit","-qm","fix"); };
    other(); await settle(); await record("f by hand"); box.git("cherry-pick","other"); expect((await f.status()).operation).toMatchObject({waiting:true,current:{subject:"b"}});
    expect((await f.go(next)).state).toBe("done"); expect(subjects().slice(0,4)).toEqual(["c","b","fix","f by hand"]);
    // Committed in a terminal with other words only the author tells. That is no proof, so the panel says so and leaves the choice.
    box.git("reset","-q","--hard",start); expect(() => box.git("cherry-pick","main..side")).toThrow(); await settle(); box.git("commit","-qm","other words"); expect((await f.status()).operation).toMatchObject({unsure:true,current:{subject:"f"}});
    // Applied once more it has nothing new, and leaving it out then leads to the rest of the series.
    box.git("cherry-pick","other"); expect((await f.status()).operation).toMatchObject({unsure:true,current:{subject:"f"}}); for (const again of [false,true]) {
        if (again) { box.git("reset","-q","--hard",start); expect(() => box.git("cherry-pick","main..side")).toThrow(); await settle(); box.git("commit","-qm","other words"); box.git("cherry-pick","other"); expect(await f.go(next).catch(e => e)).toMatchObject({code:"stopped",message:expect.stringContaining("'건너뛰기'")}); }
        expect((await f.go(skip)).state).toBe("done"); expect(subjects().slice(0,4)).toEqual(["c","b","fix","other words"]);
    }
});

it("is sure about a commit that could not begin, also if the commits of a script share their second", async () => {
    for (const name of ["a","b"]) save(name,"1\n"); box.git("switch","-qc","side"); for (const name of ["a","b"]) { save(name,"side\n","change " + name); box.git("commit","-q","--amend","--no-edit","--date=2024-01-01T09:00:00Z"); } box.git("switch","-q","main"); box.put("b","MINE\n"); expect(() => box.git("cherry-pick","main..side")).toThrow();
    const sure = async () => { const {operation} = await f.status(); expect(operation).toMatchObject({waiting:true,current:{subject:"change b"}}); expect(operation?.unsure).toBeUndefined(); }; await sure();
    // Also after a conflict that the panel committed in other words.
    box.git("cherry-pick","--abort"); box.git("checkout","-q","b"); save("a","main\n"); expect(() => box.git("cherry-pick","main..side")).toThrow(); await settle(); await record("by hand"); await sure(); box.put("b","MINE\n"); expect(await code(f.go(next))).toBe("stopped"); await sure();
});

it("does not take a commit for applied because somebody made another one in the same second", async () => {
    const start = series(), date = box.git("log","-1","--format=%aI","side~2");
    box.git("reset","-q","--hard",start);
    box.put("own","1\n");
    box.git("add","own");
    box.git("commit","-qm","own","--date=" + date);
    expect((await f.status()).operation).toMatchObject({waiting:true,unsure:true,current:{sha:box.git("rev-parse","side~2")}});
    expect((await f.preview(next)).facts.commits?.map(c => c.subject)).toEqual(["f","b","c"]);
});

it("does not take a commit for applied because another one of the series looks like it", async () => {
    save("a","1\n"); save("b","1\n"); save("c","1\n"); box.git("switch","-qc","side"); for (const name of ["a","b","c"]) { box.put(name,"side\n"); box.git("add","."); box.git("commit","-qm","wip","--date=2024-01-01T09:00:00Z"); } box.git("switch","-q","main"); box.put("b","MINE\n");
    expect(() => box.git("cherry-pick","main..side")).toThrow(); expect((await f.status()).operation).toMatchObject({waiting:true,unsure:true,current:{sha:box.git("rev-parse","side~1")}});
    // Also not if that other one is committed again.
    for (const subject of ["wip","other"]) { box.git("commit","-q","--amend","-m",subject); expect((await f.status()).operation,subject).toMatchObject({unsure:true,current:{sha:box.git("rev-parse","side~1")}}); }
    box.git("checkout","-q","b"); expect((await f.go(next)).state).toBe("done"); expect(["a","b","c"].map(box.get)).toEqual(["side\n","side\n","side\n"]);
});

it("applies a commit again with the signature that the user has set", async () => {
    const start = series(), log = join(box.home,"keys"), gpg = join(box.home,"gpg"); writeFileSync(gpg,`#!/bin/sh\necho "$@" >> "${log}"; cat > /dev/null; echo "[GNUPG:] SIG_CREATED D" >&2; echo SIGNATURE\n`); chmodSync(gpg,0o755);
    box.git("cherry-pick","--abort"); box.git("config","--global","gpg.program",gpg); box.git("config","commit.gpgsign","true");
    for (const [options,key] of [[[],"test@example.org"],[["-SOTHER"],"OTHER"]] as const) {
        box.git("reset","-q","--hard",start); expect(() => box.git("cherry-pick",...options,"main..side")).toThrow(); expect(existsSync(join(box.root,".git/sequencer/opts"))).toBe(true); await settle(); box.put("b","MINE\n"); expect(await code(f.go(next))).toBe("stopped"); box.git("checkout","-q","b"); rmSync(log);
        expect(await blocked(next)).toBeUndefined(); expect((await f.go(next)).state).toBe("done"); expect(subjects().slice(0,3)).toEqual(["c","b","f"]);
        const signed = box.get("../keys").trim().split("\n"); expect(signed).toHaveLength(2); expect(signed.every(args => args.includes(key))).toBe(true); expect(box.git("cat-file","-p","HEAD")).toContain("SIGNATURE");
    }
});

it("applies a revert again that was started without an editor", async () => {
    for (const name of ["a","b","c"]) save(name,"1\n"); const start = box.git("rev-parse","HEAD");
    for (const edit of ["--no-edit","--edit"]) {
        box.git("reset","-q","--hard",start); box.put("b","MINE\n"); expect(() => box.git("-c","core.editor=true","revert",edit,"HEAD","HEAD~1","HEAD~2")).toThrow(); expect(box.get(".git/sequencer/opts")).toContain("edit = " + (edit === "--edit"));
        box.git("checkout","-q","b"); expect(await blocked(next)).toBeUndefined(); expect((await f.go(next)).state).toBe("done"); expect(subjects().slice(0,3)).toEqual(['Revert "a"','Revert "b"','Revert "c"']);
    }
});

/** Side has the commits a, a merge of n, c and d. Main has none of them. */
const withMerge = () => {
    save("base","1\n"); box.git("switch","-qc","side"); save("a","1\n"); box.git("switch","-qc","topic","main"); save("n","1\n"); box.git("switch","-q","side"); box.git("merge","-q","--no-ff","-m","M","topic"); save("c","1\n"); save("d","1\n"); box.git("switch","-q","main");
};
// In one second, as a script makes them, the merge and the commit that it brings also have the same author and change.
it.each([["cherry-pick",false],["cherry-pick",true],["revert",false]] as const)("does not call a merge commit in a %s empty, and names the command for it (one second: %s)", async (command,atOnce) => {
    if (atOnce) vi.stubEnv("GIT_AUTHOR_DATE","2024-01-01T09:00:00Z");
    withMerge(); vi.unstubAllEnvs(); const pick = command === "cherry-pick", [d,c,M] = ["side","side~1","side~2"].map(name => box.git("rev-parse",name)); if (!pick) box.git("switch","-q","side");
    const start = box.git("rev-parse","HEAD"), all = pick ? [c,M,d] : [d,M,c], way = new RegExp(`git ${command} -m 1 ${M.slice(0,8)}을 .*git ${command} --continue`);
    for (const parent of ["1","2"]) {
        box.git("reset","-q","--hard",start); expect(() => box.git(command,...all)).toThrow();
        expect((await f.status()).operation).toMatchObject({kind:command,waiting:true,current:{subject:"M"}}); expect(await blocked(next)).toMatchObject({code:"merge-commit",message:expect.stringMatching(way)});
        const look = await f.preview(skip); expect([look.blocked,look.warnings]).toEqual([undefined,[`이 커밋을 적용하지 않고 계속합니다: ${M.slice(0,8)} M`]]);
        // Applied in a terminal: the panel goes on, or at least leaves the way to go on.
        box.git(command,"-m",parent,...(pick ? [] : ["--no-edit"]),M); if (parent === "1" || !pick) expect((await f.go(next)).state).toBe("done");
        else { expect((await f.status()).operation).toMatchObject({unsure:true,current:{subject:"M"}}); expect((await blocked(next))?.message).toContain("이미 적용했다면 건너뛰기"); expect((await f.go(skip)).state).toBe("done"); }
        expect((await f.status()).operation).toBeUndefined(); expect(box.git("log","--format=%s",start + "..").split("\n")).toHaveLength(3); expect(existsSync(join(box.root,"n"))).toBe(pick === (parent === "1"));
    }
    // It is only the next one after a commit that the panel applies again.
    box.git("reset","-q","--hard",start); if (!pick) return; box.put("c","MINE"); expect(() => box.git(command,...all)).toThrow(); rmSync(join(box.root,"c"));
    const error = await f.go(next).catch(e => e); expect(error).toMatchObject({code:"stopped",details:{output:expect.stringContaining("is a merge")}}); expect(error.message).not.toContain("건너뛰기");
    // With another option the text does not promise that this command is enough.
    box.git(command,"--abort"); box.git("reset","-q","--hard",start); expect(() => box.git(command,"-x",...all)).toThrow(); expect(await blocked(next)).toMatchObject({code:"options",message:expect.stringContaining("-m 옵션도")});
});

it("calls the next commit empty only if its content is there, not when something else is in its way", async () => {
    const start = series(), stuck = async () => { const error = await f.go(next).catch(e => e); expect(error.code).toBe("stopped"); return error as {message: string; details: {output: string}}; };
    // The lock of another Git process that comes between two commits of the series.
    await settle(); const lock = join(box.root,".git/index.lock"); hook("post-commit",`: > '${lock}'\n`);
    const locked = await stuck(); expect(locked.details.output).toContain("index.lock"); expect(locked.message).not.toContain("건너뛰기"); rmSync(lock); rmSync(join(box.root,".git/hooks/post-commit"));
    expect((await f.status()).operation).toMatchObject({waiting:true,current:{subject:"b"}}); expect((await f.go(next)).state).toBe("done"); expect(subjects().slice(0,3)).toEqual(["c","b","f"]);
    // An edit that Git was told not to look at.
    box.git("reset","-q","--hard",start); expect(() => box.git("cherry-pick","main..side")).toThrow(); await settle(); box.put("b","MINE\n"); box.git("update-index","--assume-unchanged","b");
    const covered = await stuck(); expect(covered.details.output).toContain("overwritten"); expect(covered.message).not.toContain("건너뛰기"); expect(box.get("b")).toBe("MINE\n"); box.git("update-index","--no-assume-unchanged","b"); box.git("checkout","-q","b");
    // An unrelated edit does not hide that a revert has nothing to do.
    box.git("cherry-pick","--abort"); box.git("reset","-q","--hard",start); save("g","1\n"); save("b","2\n","two"); save("f","3\n","last"); save("b","1\n","undone"); box.put("g","MINE\n");
    expect(() => box.git("revert","--no-edit","HEAD~1","HEAD~2")).toThrow(); expect((await f.status()).operation).toMatchObject({kind:"revert",waiting:true,current:{subject:"two"}});
    expect((await stuck().catch(e => e)).message).toContain("'건너뛰기'"); expect(box.get("g")).toBe("MINE\n");
});

it("names the commit that is left out, and the staged edits that go with it", async () => {
    series(); expect((await f.preview(skip)).warnings.join()).toMatch(/빼고 계속합니다: [0-9a-f]{8} f\. 이 커밋에서 해결하던 내용은 사라집니다/); await settle(); box.put("b","MINE\n"); expect(await code(f.go(next))).toBe("stopped");
    const look = await f.preview(skip); expect([look.warnings,look.facts.files]).toEqual([[expect.stringMatching(/적용하지 않고 계속합니다: [0-9a-f]{8} b$/)],[]]);
    await f.stage(await f.rows("b")); const staged = await f.preview(skip); expect([staged.warnings.join(),staged.facts.files?.map(row => row.path)]).toEqual([expect.stringMatching(/: [0-9a-f]{8} b,되돌아가는 파일의 커밋하지 않은 변경은 사라집니다/),["b"]]);
});

it.each(["cherry-pick","revert"])("knows the last commit of a %s although Git complains afterwards about a file that was only announced", async command => {
    if (command === "revert") { save("f","1\n"); save("f","2\n"); save("f","3\n"); expect(() => box.git("revert","HEAD~1")).toThrow(); await settle("ours"); box.put("f","4\n"); await f.stage(await f.rows("f")); }
    else { series(); box.git("cherry-pick","--abort"); save("c","main\n"); expect(() => box.git("cherry-pick","side~2","side")).toThrow(); await settle(); expect((await f.go(next)).state).toBe("conflict"); await settle(); }
    const before = box.git("rev-parse","HEAD"); box.put("new","1\n"); box.git("add","-N","new"); const done = await f.go(next);
    expect(done).toMatchObject({state:"done",head:box.git("rev-parse","HEAD")}); if (command === "cherry-pick") expect(done.note).toContain("마지막 커밋까지 만들었습니다"); expect([box.git("rev-parse","HEAD~1"),box.get("new"),(await f.status()).operation]).toEqual([before,"1\n",undefined]);
});

it("names the commit that an abort goes back to", async () => {
    diverged(); const tip = box.git("rev-parse","HEAD"); expect((await f.go(onto("main"))).state).toBe("conflict"); expect((await f.preview(abort)).facts.targetSha).toBe(tip); expect((await f.go(abort)).head).toBe(tip);
    box.git("switch","-q","--detach"); box.git("branch","-D","main","side"); box.git("switch","-q","--orphan","main");
    const start = series(); await settle(); box.put("b","MINE\n"); expect(await code(f.go(next))).toBe("stopped"); expect((await f.preview(abort)).facts.targetSha).toBe(start);
});

it("does not measure a merge by a series that was left open", async () => {
    series(); await settle(); await record("f by hand"); save("conf","team\n"); const copy = join(box.home,"copy"); box.git("worktree","add","-q","-b","drop",copy);
    writeFileSync(join(copy,"f"),"drop\n"); box.git("-C",copy,"rm","-q","conf"); box.git("-C",copy,"commit","-qam","drop"); const head = save("f","main again\n");
    const stop = () => expect(() => box.git("merge","drop")).toThrow(); stop(); expect((await f.status()).operation?.kind).toBe("merge");
    box.put(".git/info/exclude","conf\nc\n"); box.put("conf","MINE"); expect(await blocked(abort)).toMatchObject({code:"overwrites",message:expect.stringMatching(": conf$")}); expect(await code(f.go(abort))).toBe("overwrites"); expect(box.get("conf")).toBe("MINE");
    // The rest of the series has nothing to do with going on, and is still there afterwards.
    rmSync(join(box.root,"conf")); await settle(); box.put("c","MINE"); expect(await blocked(next)).toBeUndefined(); expect((await f.go(next)).state).toBe("done"); expect((await f.status()).operation).toMatchObject({kind:"cherry-pick",waiting:true});
    box.git("reset","-q","--hard",head); stop(); expect((await f.go(abort)).state).toBe("done"); expect([box.git("rev-parse","HEAD"),box.get("conf"),box.get("c")]).toEqual([head,"team\n","MINE"]);
});

it("stays out of submodules, also with submodule.recurse", async () => {
    const lib = join(box.home,"lib"), inLib = (...args: string[]) => execFileSync("git",args,{cwd:lib}); mkdirSync(lib); inLib("init","-q");
    const release = (...names: string[]) => { for (const name of names) writeFileSync(join(lib,name),"team " + names.length + "\n"); inLib("add","-A"); inLib("commit","-qm","r"); };
    release("a"); save("f","1\n"); box.git("submodule","add","-q",lib,"sub"); box.git("commit","-qm","sub"); const sub = (...args: string[]) => box.git("-C","sub",...args);
    release("a","b"); box.git("switch","-qc","side"); sub("pull","-q"); save("f","side\n"); box.git("commit","-qam","newer"); box.git("switch","-q","main"); box.git("submodule","update","-q");
    box.git("switch","-qc","plain"); save("f","plain\n"); box.git("switch","-q","main"); save("f","main\n"); box.git("config","submodule.recurse","true");
    const mine = () => { box.put("sub/a","MINE\n"); box.put("sub/b","MINE too\n"); }, kept = () => expect([box.get("sub/a"),box.get("sub/b")]).toEqual(["MINE\n","MINE too\n"]);
    expect((await f.go(merge("plain"))).state).toBe("conflict"); mine(); await f.go(abort); kept(); sub("checkout","-q","a");
    for (const request of [abort,skip]) { expect(() => box.git("cherry-pick","plain")).toThrow(); mine(); expect((await f.go(request)).state).toBe("done"); kept(); sub("checkout","-q","a"); }
    // Git refuses the switch for the edited file, but not for the new one.
    await f.go(to("side")); expect(box.get("sub/b")).toBe("MINE too\n"); await f.go(to("main")); mine(); await f.go(to("side")); kept(); await f.go(to("main")); kept();
});

it("resolves a conflict of a submodule to the commit of the chosen side and leaves its folder alone", async () => {
    submodule(); const sub = (...args: string[]) => box.git("-C","sub",...args), next = (name: string, parent: string) => { sub("checkout","-q","--detach",parent); sub("commit","-q","--allow-empty","-m",name); box.git("commit","-qam",name); return sub("rev-parse","HEAD"); };
    const one = sub("rev-parse","HEAD"); box.git("switch","-qc","side"); const theirs = next("theirs",one); box.git("switch","-q","main"); const ours = next("ours",one);
    for (const recurse of ["false","true"]) for (const [choice,sha] of [["ours",ours],["theirs",theirs]] as const) {
        box.git("config","submodule.recurse",recurse); expect((await f.go(merge("side"))).state).toBe("conflict"); await settle(choice);
        expect([box.git("ls-files","-s","sub"),sub("rev-parse","HEAD"),box.get("sub/own")],recurse + choice).toEqual(["160000 " + sha + " 0\tsub",ours,"MINE"]); await f.go(abort);
    }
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

it("does not resolve a conflict over a file that took the place of the folder", async () => {
    save("d/e/f","1\n"); box.git("switch","-qc","side"); save("d/e/f","side\n"); box.git("switch","-q","main"); save("d/e/f","main\n"); box.put(".git/info/exclude","/d\n");
    const pick = async (choice: "ours" | "theirs" | "content" | "delete" | "file") => { const [row] = (await f.status()).changes.filter(r => r.layer === "conflict"); return f.run({kind:"resolve",file:row.id,choice,...(choice === "content" ? {content:"new\n"} : {})},{[row.id]:row.seen}); };
    for (const place of ["d","d/e"]) {
        await f.go(merge("side")); rmSync(join(box.root,place),{recursive:true}); box.put(".git/info/exclude","/" + place + "\n"); box.put(place,"MINE");
        for (const choice of ["ours","theirs","content"] as const) { expect(await pick(choice).catch(e => e),choice).toMatchObject({code:"whole-file",message:expect.stringMatching(": " + place + "$")}); expect(box.get(place)).toBe("MINE"); }
        // These two write nothing there.
        await pick(place === "d" ? "delete" : "file"); expect([box.get(place),box.git("ls-files","d")]).toEqual(["MINE",""]);
        rmSync(join(box.root,place)); box.git("reset","-q","--hard");
    }
    await f.go(merge("side")); rmSync(join(box.root,"d"),{recursive:true}); await pick("content"); expect(box.get("d/e/f")).toBe("new\n");
});

// Windows allows no such name.
it.skipIf(process.platform === "win32")("tells apart what is staged and what is not, by the exact name of the file", async () => {
    const odd = "한 글[0]\nfile.txt", near = "한 글0\nfile.txt"; save(odd,"original\n"); box.put("--help","1\n"); box.git("add","."); save(near,"neighbor\n");
    box.put(odd,"staged\n"); box.git("add","."); box.put(odd,"working\n"); box.put(near,"unrelated\n"); box.put("--help","2\n");
    const rows = await f.rows(odd); expect(rows.map(r => r.layer)).toEqual(["staged","unstaged"]);
    expect((await diff(rows[0].id)).lines.slice(-2)).toEqual(["-original","+staged"]);
    const {lines} = await diff(rows[1].id); expect(lines.slice(-2)).toEqual(["-staged","+working"]); expect(lines.join("\n")).not.toContain("unrelated");
    expect((await diff((await f.rows("--help"))[0].id)).lines.at(-1)).toBe("+2");
});

it("limits what it shows, starts no program for it and follows no link", async () => {
    save("a","1\n"); const proof = join(box.home,"PWNED").replaceAll("\\","/"); box.git("config","diff.external",`touch "${proof}"`); box.put(".git/info/attributes","* diff=x\n"); box.git("config","diff.x.textconv",`touch "${proof}"; cat`);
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
    box.put("note","local"); const [row] = await f.rows("note"); writeFileSync(join(box.home,"private"),"SECRET\n"); rmSync(join(box.root,"note"));
    if (fileSymlinkIfAllowed(join(box.home,"private"),join(box.root,"note"))) expect((await diff(row.id)).lines.join("\n")).not.toContain("SECRET");
    mkdirSync(join(box.root,"nested")); const {openRepository} = await import("../git/adapters/repository.js");
    await expect(openRepository(join(box.root,"nested"))).rejects.toMatchObject({code:"not-a-repository",details:{inside:box.root}});
    // macOS can take a folder back from a program at any time. That is no folder without a repository.
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
        chmodSync(join(box.root,"nested"),0);
        await expect(openRepository(join(box.root,"nested"))).rejects.toMatchObject({code:"not-readable"});
        chmodSync(join(box.root,"nested"),0o755);
    }
});
