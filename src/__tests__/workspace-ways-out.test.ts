import { workspaceMark } from "../workspace/adapters/workspace-command.js";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { assertWorkspaceReady, getWorkspacePath, getWorktreeGitMounts, isWorktreeWorkspace, listWorkspaces } from "../worktree.js";
import { lostAlsoWithForce } from "../workspace/composition/removal.js";
import { moveAside } from "../workspace/adapters/quarantine.js";
import { heldWork } from "../repository/application/held-work.js";
import { workObjections } from "../repository/domain/index.js";
import { nativeGit } from "../repository/adapters/git.js";
import { readLink } from "../git/adapters/files.js";
import { workInWorkspace } from "../workspace/composition/shared-rules.js";
import { at, git, repository, useRepositoryHome } from "./helpers/repository-home.js";
import { open, remove, words } from "./helpers/workspace-commands.js";

// Whatever somebody did in a workspace or its source, there is a way on that CCC names, and it works.
useRepositoryHome();
const several = (name: string) => { for (const part of ["front","back"]) repository(name + "/" + part); return at(name); };
const refusal = (work: Promise<unknown>) => work.then(() => { throw new Error("It was not refused."); },(error: Error) => error.message);
const registered = (folder: string) => git(folder,"worktree","list","--porcelain").match(/^worktree /gm)?.length;
/** Runs a command that a message names, as the user would paste it. */
const paste = (command: string) => { git(at(),...words(command).slice(1)); };

it.each([false,true])("makes and deletes a workspace with links beside the repositories, force %j", async force => {
    const folder = several("work"), workspace = getWorkspacePath(folder,"feature");
    writeFileSync(join(folder,"notes.txt"),"notes\n");
    symlinkSync("notes.txt",join(folder,"link"));
    symlinkSync("nowhere",join(folder,"dead"));
    await open(folder,"feature"); await open(folder,"feature");
    expect(lstatSync(join(workspace,"link")).isSymbolicLink()).toBe(true);
    expect((await remove(folder,"feature",force)).errors).toEqual([]);
    expect(existsSync(workspace)).toBe(false);
    expect(readdirSync(folder).sort()).toEqual(["back","dead","front","link","notes.txt"]);
    expect(readFileSync(join(folder,"notes.txt"),"utf8")).toBe("notes\n");
});

describe("a branch with a new name in the workspace", () => {
    it.each(["one","several"])("can be named back, or deleted with force, in a workspace of %s", async kind => {
        const folder = kind === "one" ? repository("work") : several("work"), workspace = getWorkspacePath(folder,"feature"), source = kind === "one" ? folder : join(folder,"back");
        const checkout = kind === "one" ? workspace : join(workspace,"back");
        await open(folder,"feature");
        git(checkout,"branch","-m","other");
        const message = await refusal(remove(folder,"feature"));
        expect(message).toContain("rm -f");
        paste(/`(git -C .*?)`/.exec(message)![1]);
        expect((await remove(folder,"feature")).errors).toEqual([]);
        await open(folder,"feature");
        git(checkout,"branch","-m","other");
        expect((await remove(folder,"feature",true)).errors).toEqual([]);
        expect(existsSync(workspace)).toBe(false);
        expect(registered(source)).toBe(1);
        expect(git(source,"branch","--list","other")).toContain("other");
    });
    it("can be left again, or has no commit yet", async () => {
        const folder = repository("work"), workspace = getWorkspacePath(folder,"feature");
        await open(folder,"feature");
        git(workspace,"checkout","-q","-b","other");
        paste(/`(git -C .*?)`/.exec(await refusal(remove(folder,"feature")))![1]);
        expect(git(workspace,"symbolic-ref","--short","HEAD")).toBe("feature");
        git(workspace,"checkout","-q","--orphan","fresh");
        expect((await remove(folder,"feature",true)).errors).toEqual([]);
        expect(registered(folder)).toBe(1);
        expect(existsSync(workspace)).toBe(false);
    });
});

it("opens and deletes the workspace of a repository that has its data elsewhere", async () => {
    mkdirSync(at("work"));
    git(at("work"),"init","-q","--separate-git-dir",at("data"));
    git(at("work"),"commit","-q","--allow-empty","-m","first");
    const workspace = getWorkspacePath(at("work"),"feature");
    await open(at("work"),"feature"); await open(at("work"),"feature");
    expect(isWorktreeWorkspace(workspace)).toBe(true);
    expect((await remove(at("work"),"feature")).errors).toEqual([]);
    expect(existsSync(workspace)).toBe(false);
});

it("works with a repository that the user put beside the others", async () => {
    const folder = several("work"), workspace = getWorkspacePath(folder,"feature");
    await open(folder,"feature");
    repository("work--feature/own");
    await open(folder,"feature");
    expect(isWorktreeWorkspace(workspace)).toBe(true);
    for (const force of [false,true]) expect((await remove(folder,"feature",force)).errors).toEqual([expect.stringMatching(/^own: .*Move .*own"? elsewhere/)]);
    expect(existsSync(join(workspace,"own/.git"))).toBe(true);
    expect(registered(join(folder,"front"))).toBe(2);
    renameSync(join(workspace,"own"),at("own"));
    expect((await remove(folder,"feature",true)).errors).toEqual([]);
    expect(existsSync(workspace)).toBe(false);
});

it.each([false,true])("names the command that adds a repository of the source later, with the branch there %j", async known => {
    const folder = several("work");
    await open(folder,"feature");
    repository("work/later");
    if (known) git(at("work/later"),"branch","feature");
    paste(/To add it: (.*)/.exec(await refusal(open(folder,"feature")))![1]);
    await open(folder,"feature");
    expect(git(join(getWorkspacePath(folder,"feature"),"later"),"symbolic-ref","--short","HEAD")).toBe("feature");
});

it("says that a repository needs its first commit", async () => {
    const folder = several("work");
    mkdirSync(join(folder,"new"));
    git(join(folder,"new"),"init","-q");
    const message = await refusal(open(folder,"feature"));
    expect(message).toContain("no commit yet");
    expect(existsSync(getWorkspacePath(folder,"feature"))).toBe(false);
    git(join(folder,"new"),"commit","-q","--allow-empty","-m","first");
    await open(folder,"feature");
});

// Root may read everything.
it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("makes and deletes a workspace without what this user cannot read", async () => {
    const folder = several("work"), closed = [join(folder,"docs/deep/closed"),join(folder,"docs/secret.txt")];
    mkdirSync(closed[0],{recursive:true});
    writeFileSync(closed[1],"secret\n");
    writeFileSync(join(folder,"docs/open.txt"),"open\n");
    for (const path of closed) chmodSync(path,0);
    try {
        await open(folder,"feature");
        const docs = join(getWorkspacePath(folder,"feature"),"docs");
        expect([readdirSync(docs).sort(),readdirSync(join(docs,"deep"))]).toEqual([["deep","open.txt"],[]]);
        expect((await remove(folder,"feature")).errors).toEqual([]);
    } finally { for (const path of closed) chmodSync(path,0o700); }
});

describe("commits that only the workspace knows", () => {
    /** Deletes the workspace with force and gives what CCC said to keep a commit. */
    async function deleted(folder: string) {
        const said: string[] = [], write = vi.spyOn(process.stderr,"write").mockImplementation(text => { said.push(String(text)); return true; });
        try { expect((await remove(folder,"feature",true)).errors).toEqual([]); }
        finally { write.mockRestore(); }
        expect(existsSync(getWorkspacePath(folder,"feature"))).toBe(false);
        return /To keep it: (.*)/.exec(said.join(""))?.[1];
    }
    async function committed() {
        const folder = repository("work"), workspace = getWorkspacePath(folder,"feature");
        await open(folder,"feature");
        return {folder,workspace,commit:() => { git(workspace,"commit","-q","--allow-empty","-m","mine"); return git(workspace,"rev-parse","HEAD"); }};
    }
    it("are named when their branch was deleted", async () => {
        const {folder,workspace,commit} = await committed(), mine = commit();
        git(folder,"update-ref","-d","refs/heads/feature");
        const message = await refusal(remove(folder,"feature"));
        expect(message).toContain(mine);
        const keep = await deleted(folder);
        expect(git(folder,"for-each-ref","--contains",mine)).toBe("");
        paste(keep!);
        expect(git(folder,"rev-parse","feature")).toBe(mine);
        await open(folder,"feature");
        git(folder,"update-ref","-d","refs/heads/feature");
        paste(/`(git -C .*?)`/.exec(await refusal(remove(folder,"feature")))![1]);
        expect((await remove(folder,"feature")).errors).toEqual([]);
        expect(existsSync(workspace)).toBe(false);
    });
    it.each(["","inner"])("are named when their branch was deleted in the workspace itself (%s)", async inner => {
        const folder = repository("work"), workspace = getWorkspacePath(folder,"feature");
        if (inner) repository("work/" + inner);
        await open(folder,"feature");
        const place = join(workspace,inner);
        git(place,"commit","-q","--allow-empty","-m","mine");
        const mine = git(place,"rev-parse","HEAD");
        git(place,"update-ref","-d","refs/heads/feature");
        expect(await refusal(remove(folder,"feature"))).toContain(mine);
        paste((await deleted(folder))!);
        expect(git(join(folder,inner),"rev-parse","feature")).toBe(mine);
    });
    it("are named in a submodule", async () => {
        const library = repository("library"), folder = repository("work");
        git(library,"commit","-q","--allow-empty","-m","of the library");
        git(folder,"-c","protocol.file.allow=always","submodule","--quiet","add",library,"lib"); git(folder,"commit","-qm","lib");
        await open(folder,"feature");
        const place = join(getWorkspacePath(folder,"feature"),"lib");
        git(place,"commit","-q","--allow-empty","-m","mine");
        const mine = git(place,"rev-parse","HEAD");
        git(place,"update-ref","-d","refs/heads/feature");
        expect(await refusal(remove(folder,"feature"))).toContain(mine);
        paste((await deleted(folder))!);
        expect(git(join(folder,"lib"),"rev-parse","feature")).toBe(mine);
    });
    it.each(["refs/worktree/mine","refs/bisect/bad"])("are named when only %s has them, which goes with the workspace", async ref => {
        const {folder,workspace,commit} = await committed();
        git(workspace,"checkout","-q","--detach");
        const mine = commit();
        git(workspace,"update-ref",ref,mine);
        paste((await deleted(folder))!);
        expect(git(folder,"for-each-ref","--contains",mine)).toContain("refs/heads/");
    });
    it("are named when no branch was checked out", async () => {
        const {folder,workspace,commit} = await committed();
        git(workspace,"checkout","-q","--detach");
        const mine = commit();
        paste((await deleted(folder))!);
        expect(git(folder,"for-each-ref","--contains",mine)).toContain("refs/heads/");
    });
    it("are not made up when a branch has them all", async () => {
        const {folder,workspace,commit} = await committed();
        commit();
        git(workspace,"checkout","-q","--detach");
        expect(await deleted(folder)).toBeUndefined();
        await open(folder,"feature");
        git(workspace,"checkout","-q","--orphan","fresh");
        expect(await deleted(folder)).toBeUndefined();
    });
    it("can be saved when Git noted nothing about them", async () => {
        const {folder,workspace,commit} = await committed();
        commit();
        git(folder,"update-ref","-d","refs/heads/feature");
        rmSync(join(folder,".git/worktrees/work--feature/logs"),{recursive:true});
        const message = await refusal(remove(folder,"feature",true));
        expect(git(workspace,"symbolic-ref","HEAD")).toBe("refs/heads/feature");
        expect(message).toContain("commit --allow-empty");
        git(workspace,"commit","-q","--allow-empty","-m","Keep");
        expect(await deleted(folder)).toBeUndefined();
    });
});

describe("other working trees of the same repositories", () => {
    it("beside them in a folder are left out, also a workspace of one of them", async () => {
        const folder = several("work"), app = join(folder,"front");
        git(app,"worktree","add","-q",join(folder,"hotfix"),"-b","hotfix");
        await open(app,"own");
        const {path} = await open(folder,"feature");
        expect(readdirSync(path).sort()).toEqual(["back","front"]);
        await open(folder,"feature");
        expect((await remove(folder,"feature")).errors).toEqual([]);
        expect(existsSync(path)).toBe(false);
        expect(git(join(folder,"hotfix"),"symbolic-ref","--short","HEAD")).toBe("hotfix");
    });
    it.each([false,true])("in a repository are left out, source is a worktree itself: %j", async linked => {
        const main = repository("work");
        if (!linked) repository("work/app");
        if (linked) git(main,"worktree","add","-q",at("linked"),"-b","linked");
        const source = linked ? at("linked") : main;
        if (!linked) await open(join(main,"app"),"own");
        git(source,"worktree","add","-q",join(source,"hotfix"),"-b","hotfix");
        const {path} = await open(source,"feature");
        expect(readdirSync(path).filter(name => name !== ".git").sort()).toEqual(linked ? ["a.txt"] : ["a.txt","app"]);
        await open(source,"feature");
        expect((await remove(source,"feature",true)).errors).toEqual([]);
        expect(existsSync(path)).toBe(false);
        expect(git(join(source,"hotfix"),"symbolic-ref","--short","HEAD")).toBe("hotfix");
    });
    it("in a workspace do not keep it from being opened, and are never deleted without -f", async () => {
        const source = repository("work"), {path} = await open(source,"feature");
        git(path,"worktree","add","-q",join(path,"hotfix"),"-b","hotfix");
        await open(source,"feature");
        expect(getWorktreeGitMounts(path).length).toBeGreaterThan(0);
        const {errors} = await remove(source,"feature");
        expect(errors.join()).not.toBe("");
        expect(git(join(path,"hotfix"),"symbolic-ref","--short","HEAD")).toBe("hotfix");
        expect((await remove(source,"feature",true)).errors).toEqual([]);
        expect(existsSync(path)).toBe(false);
        expect(registered(source)).toBe(1);
    });
    it.each([
        ["files",(tree: string) => { writeFileSync(join(tree,"mine.txt"),"mine\n"); },"not committed"],
        ["a commit without a branch",(tree: string) => { git(tree,"checkout","-q","--detach"); git(tree,"commit","-q","--allow-empty","-m","mine"); },"is on no branch"],
        ["a lock",(tree: string) => { git(tree,"worktree","lock",tree); },"worktree unlock"],
    ])("in a workspace are not deleted with %s, also with -f", async (_name,change,why) => {
        for (const place of ["hotfix","deep/below/hotfix","inner/hotfix","inner--own"]) {
            const name = "round-" + place.replaceAll("/","-") + "/work", source = repository(name);
            repository(name + "/inner");
            const {path} = await open(source,"feature"), tree = join(path,place);
            if (place === "inner--own") await open(join(path,"inner"),"own");
            else git(place.startsWith("inner") ? join(path,"inner") : path,"worktree","add","-q",tree,"-b","hotfix");
            change(tree);
            await open(source,"feature");
            const {errors} = await remove(source,"feature",true);
            expect(errors.join(),place).toContain(why);
            expect(existsSync(join(tree,"a.txt"))).toBe(true);
            expect(existsSync(join(path,"inner/a.txt"))).toBe(true);
            // The named command is the way on.
            paste(/(git -C .*)$/.exec(errors[0])![1]);
            expect((await remove(source,"feature",true)).errors,place).toEqual([]);
            expect(existsSync(path)).toBe(false);
        }
    });
    /** What Git writes when a session makes one inside its container: paths that only exist there. */
    function fromContainer(source: string, tree: string, below: string) {
        const directory = join(source,".git/worktrees/tree");
        writeFileSync(join(directory,"gitdir"),`/project/work--feature-0123/${below}/.git\n`);
        // Git hides this file on Windows, and there a hidden one cannot be written over.
        rmSync(join(tree,".git"));
        writeFileSync(join(tree,".git"),"gitdir: /project/work-4567/.git/worktrees/tree\n");
        return directory;
    }
    it("that a session made in its container are not deleted with work in them, also with -f", async () => {
        const source = repository("work"), below = ".claude/worktrees/tree", {path} = await open(source,"feature"), tree = join(path,below);
        git(path,"worktree","add","-q",tree,"-b","side");
        const directory = fromContainer(source,tree,below), inside = (...args: string[]) => git(tree,"--git-dir=" + directory,"--work-tree=" + tree,...args);
        writeFileSync(join(tree,"mine.txt"),"mine\n");
        expect((await remove(source,"feature",true)).errors.join()).toContain("not committed. It was made in a container");
        rmSync(join(tree,"mine.txt"));
        inside("checkout","-q","--detach"); inside("commit","-q","--allow-empty","-m","mine");
        const mine = inside("rev-parse","HEAD"), {errors} = await remove(source,"feature",true);
        expect(errors.join()).toContain(mine);
        paste(/Keep it with: (git .*)/.exec(errors[0])![1]);
        // A copy of a working tree is no work of its own.
        cpSync(join(path,".git"),join(path,"copy/.git"));
        expect((await remove(source,"feature",true)).errors).toEqual([]);
        expect([existsSync(path),registered(source)]).toEqual([false,1]);
    });
    it("that nothing knows any more are not deleted either", async () => {
        const source = repository("work"), {path} = await open(source,"feature"), tree = join(path,"tree");
        git(path,"worktree","add","-q",tree,"-b","side");
        rmSync(fromContainer(source,tree,"tree"),{recursive:true});
        expect((await remove(source,"feature",true)).errors.join()).toContain("delete it yourself");
        rmSync(tree,{recursive:true});
        expect((await remove(source,"feature",true)).errors).toEqual([]);
    });
    it("beside each other whose repository is elsewhere count as one", async () => {
        const folder = at("work"), bare = join(at(),"store.git");
        mkdirSync(folder);
        git(at(),"clone","-q","--bare",repository("origin"),bare);
        git(bare,"worktree","add","-q",join(folder,"zeta"),"main");
        git(bare,"worktree","add","-q",join(folder,"alpha"),"-b","alpha");
        const {path} = await open(folder,"feature");
        expect(readdirSync(path)).toEqual(["zeta"]);
        await open(folder,"feature");
        git(path + "/zeta","worktree","add","-q",join(path,"another"),"-b","another");
        await open(folder,"feature");
        expect((await remove(folder,"feature",true)).errors.join()).toContain("another");
        git(path + "/zeta","worktree","remove",join(path,"another"));
        expect((await remove(folder,"feature",true)).errors).toEqual([]);
        expect(existsSync(path)).toBe(false);
    });
    it("in a copied folder have no link to the original beside them", async () => {
        const folder = several("work"), deep = repository("work/docs/repository");
        git(deep,"worktree","add","-q",join(folder,"docs/tree"),"-b","side");
        const {path} = await open(folder,"feature");
        expect(readdirSync(join(path,"docs/tree"))).toEqual(["a.txt"]);
        expect((await remove(folder,"feature")).errors).toEqual([]);
    });
    it("in a copied folder become plain files", async () => {
        const folder = several("work"), other = repository("other"), place = join(folder,"docs/tree");
        mkdirSync(join(folder,"docs"));
        git(other,"worktree","add","-q",place,"-b","side");
        const {path} = await open(folder,"feature");
        expect(readdirSync(join(path,"docs/tree"))).toEqual(["a.txt"]);
        expect((await remove(folder,"feature")).errors).toEqual([]);
        expect(git(place,"symbolic-ref","--short","HEAD")).toBe("side");
    });
});

it.skipIf(process.platform === "win32")("keeps who may enter a copied folder", async () => {
    const folder = several("work");
    mkdirSync(join(folder,"keys")); chmodSync(join(folder,"keys"),0o700);
    mkdirSync(join(folder,"open")); chmodSync(join(folder,"open"),0o755);
    mkdirSync(join(folder,"fixed")); chmodSync(join(folder,"fixed"),0o555);
    const {path} = await open(folder,"feature");
    expect(["keys","open","fixed"].map(name => (statSync(join(path,name)).mode & 0o777).toString(8))).toEqual(["700","755","755"]);
    expect((await remove(folder,"feature")).errors).toEqual([]);
});

it("has nothing to say against deleting a workspace that is not there", async () => {
    expect(await workInWorkspace(repository("work"),at("work--feature"),() => [])).toEqual([]);
});

it("deletes the workspace of another branch only by the name of that branch", async () => {
    const folder = repository("work"), {path} = await open(folder,"feature-a");
    expect(getWorkspacePath(folder,"feature/a")).toBe(path);
    expect(await refusal(remove(folder,"feature/a",true))).toContain(`ccc ${workspaceMark("feature-a")} rm -f`);
    expect(existsSync(path)).toBe(true);
    expect((await remove(folder,"feature-a",true)).errors).toEqual([]);
});

it("keeps the submodules of a working tree that it makes anew", async () => {
    const library = repository("library"), folder = repository("work");
    repository("work/inner");
    const {path} = await open(folder,"feature"), checkout = join(path,"inner");
    git(checkout,"-c","protocol.file.allow=always","submodule","--quiet","add",library,"lib"); git(checkout,"commit","-qm","lib");
    const lib = join(checkout,"lib");
    git(lib,"commit","-q","--allow-empty","-m","mine");
    const mine = git(lib,"rev-parse","HEAD");
    rmSync(join(checkout,".git"));
    const said: string[] = [], write = vi.spyOn(process.stderr,"write").mockImplementation(text => { said.push(String(text)); return true; });
    try { await open(folder,"feature"); await open(folder,"feature"); } finally { write.mockRestore(); }
    const kept = /ccc keeps it in "?(.*?)"?\. Each folder/.exec(said.join(""))?.[1];
    expect(git(join(kept!,"modules/lib"),"--git-dir=.","cat-file","-t",mine)).toBe("commit");
});

it("lists no folder that a repair set aside", async () => {
    const folder = repository("work"), {path} = await open(folder,"feature");
    mkdirSync(path + ".ccc-conflict-2026-12-28T09-10-11-123Z");
    expect(listWorkspaces(folder).map(({branch}) => branch)).toEqual(["feature"]);
});

it("still has a registration that it said to have preserved after the next command", async () => {
    const folder = repository("work"); repository("work/inner");
    const {path} = await open(folder,"feature");
    rmSync(join(path,"inner"),{recursive:true});
    const said: string[] = [], write = vi.spyOn(process.stderr,"write").mockImplementation(text => { said.push(String(text)); return true; });
    try { await open(folder,"feature"); } finally { write.mockRestore(); }
    const kept = /Preserved the previous Git worktree registration for .* at "?(.*?)"?\. If/.exec(said.join(""))![1];
    await open(folder,"feature");
    expect(existsSync(join(kept,"HEAD"))).toBe(true);
});

it("opens a workspace in which somebody added a submodule", async () => {
    const library = repository("library"), folder = repository("work"), {path} = await open(folder,"feature");
    git(path,"-c","protocol.file.allow=always","submodule","--quiet","add",library,"lib");
    expect(() => { assertWorkspaceReady(path,undefined,undefined,{allowTrackedGitlinks:true}); }).not.toThrow();
    await open(folder,"feature");
});

it("deletes a workspace by either name if its repositories are on both", async () => {
    const folder = repository("work"); repository("work/inner");
    for (const branch of ["feature/a","feature-a"]) {
        const {path} = await open(folder,"feature/a");
        git(join(path,"inner"),"checkout","-q","-B","feature-a");
        expect((await remove(folder,branch,true)).errors).toEqual([]);
        expect(existsSync(path)).toBe(false);
    }
});

it("makes and deletes a workspace of a folder around a bare repository", async () => {
    const folder = at("work"), bare = join(folder,".bare");
    mkdirSync(folder);
    git(at(),"clone","-q","--bare",repository("origin"),bare);
    writeFileSync(join(folder,".git"),"gitdir: ./.bare\n");
    git(folder,"worktree","add","-q","main","main");
    for (const force of [false,true]) {
        const {path} = await open(folder,"feature");
        await open(folder,"feature");
        expect(readdirSync(path).sort()).toEqual([".git","a.txt"]);
        expect((await remove(folder,"feature",force)).errors).toEqual([]);
        expect([existsSync(path),existsSync(join(folder,"main/a.txt"))]).toEqual([false,true]);
        git(folder,"branch","-q","-D","feature");
    }
});

describe("commits in other repositories of a workspace", () => {
    const commit = (path: string, text = "mine") => { git(path,"commit","-q","--allow-empty","-m",text); return git(path,"rev-parse","HEAD"); };
    /** With -f nothing goes as long as they would be lost. Without it, the same is said beside everything else. */
    async function kept(folder: string, path: string, sha: string) {
        const {errors: [error]} = await remove(folder,"feature",true);
        expect(error).toContain(sha.slice(0,12));
        expect(git(path,"cat-file","-t",sha)).toBe("commit");
        const said = await workInWorkspace(folder,getWorkspacePath(folder,"feature"),() => []);
        expect(said).toContain(error);
        return error;
    }
    it.each(["one","several"])("are kept in a workspace of %s, until they are elsewhere", async kind => {
        const folder = kind === "one" ? repository("work") : several("work"), {path} = await open(folder,"feature");
        const place = kind === "one" ? path : join(path,"front"), origin = repository("origin");
        writeFileSync(join(place,".gitignore"),"cache/\n");
        git(origin,"checkout","-q","--detach"); commit(origin,"release"); git(origin,"tag","v1"); git(origin,"checkout","-q","main");
        for (const name of ["clone","cache/clone"]) {
            const own = join(place,name);
            // Nothing in it is new, also with a tag that is on no branch.
            git(at(),"clone","-q",origin,own); git(own,"fetch","-q","--tags"); git(own,"checkout","-q","v1");
            expect(lostAlsoWithForce(folder,path).refusals).toEqual([]);
            git(own,"checkout","-q","main");
            expect(await kept(folder,own,commit(own,name))).toContain("push them");
            git(own,"push","-q","origin","HEAD:refs/heads/" + name.replace("/","-"));
            expect(lostAlsoWithForce(folder,path).refusals).toEqual([]);
            git(own,"checkout","-q","--detach");
            git(own,"tag","only",commit(own,"tagged"));
            git(own,"checkout","-q","main");
            await kept(folder,own,git(own,"rev-parse","only"));
            rmSync(own,{recursive:true});
        }
        const bare = join(place,"bare.git");
        git(at(),"clone","-q","--bare",origin,bare);
        await kept(folder,bare,git(bare,"rev-parse","main"));
        rmSync(bare,{recursive:true});
        expect((await remove(folder,"feature",true)).errors).toEqual([]);
        expect(existsSync(path)).toBe(false);
    });
    it("are kept in a copy of a folder, and can be saved in the source", async () => {
        const folder = several("work"), tool = repository("work/tools/tool");
        const {path} = await open(folder,"feature"), sha = commit(join(path,"tools/tool"));
        paste(/(git --git-dir=.*?) \./.exec(await kept(folder,join(path,"tools/tool"),sha))![1]);
        expect(git(tool,"branch","--contains",sha)).toContain("kept-");
        expect((await remove(folder,"feature",true)).errors).toEqual([]);
        expect(existsSync(path)).toBe(false);
    });
    it("are kept in every stash", async () => {
        const folder = several("work"), tool = repository("work/tools/tool"), {path} = await open(folder,"feature"), own = join(path,"tools/tool");
        for (const text of ["first","second"]) { writeFileSync(join(own,"a.txt"),text); git(own,"stash","-q"); }
        const all = ["stash@{0}","stash@{1}"].map(name => git(own,"rev-parse",name)), error = await kept(folder,own,all[0]);
        expect(error).toContain("stash@{1} " + all[1].slice(0,12));
        // The older one is still missing in the source.
        git(tool,"fetch","-q",own,all[0] + ":refs/heads/saved");
        paste(/(git --git-dir=.*?) \./.exec(await kept(folder,own,all[1]))![1]);
        expect(git(tool,"branch","--contains",all[1])).toContain("kept-");
        expect((await remove(folder,"feature",true)).errors).toEqual([]);
    });
    it("are kept when only a tag has them and the working tree in which they were made is gone", async () => {
        const folder = repository("work"), origin = repository("origin"), {path} = await open(folder,"feature"), own = join(path,"clone"), tree = at("tree");
        git(at(),"clone","-q",origin,own);
        git(own,"worktree","add","-q","--detach",tree);
        vi.stubEnv("GIT_COMMITTER_DATE",Math.ceil(Date.now() / 1000) + 60 + " +0000");
        const sha = commit(tree);
        git(own,"tag","only",sha); git(own,"worktree","remove",tree);
        await kept(folder,own,sha);
    });
    it("are not made up in the mirror that a tool keeps, or in damaged test data of the repository", async () => {
        const folder = repository("work"), origin = repository("origin"), broken = join(folder,"tests/broken.git");
        git(at(),"clone","-q","--bare",origin,broken); writeFileSync(join(broken,"config"),"[broken");
        git(folder,"add","-Af"); git(folder,"commit","-qm","test data");
        const {path} = await open(folder,"feature"), place = join(path,"cache");
        git(at(),"clone","-q","--mirror",origin,join(place,"mirror"));
        // Go fetches the branches as they are into a repository without a rule for it.
        git(at(),"init","-q","--bare",join(place,"fetched")); git(join(place,"fetched"),"remote","add","origin",origin); git(join(place,"fetched"),"fetch","-q","origin","refs/heads/*:refs/heads/*");
        commit(origin,"later"); git(join(place,"mirror"),"fetch","-q");
        expect(lostAlsoWithForce(folder,path).refusals).toEqual([]);
        expect((await remove(folder,"feature",true)).errors).toEqual([]);
        expect(existsSync(path)).toBe(false);
    });
    it.each(["source","workspace"])("are kept in a submodule that was added in the %s", async where => {
        const origin = repository("origin"), folder = repository("work"), {path} = await open(folder,"feature"), lib = join(path,"lib");
        const added = where === "source" ? folder : path;
        git(added,"-c","protocol.file.allow=always","submodule","--quiet","add",origin.replaceAll("\\","/"),"lib");
        git(added,"commit","-qm","add lib");
        if (added === folder) { git(path,"merge","-q","main"); git(path,"-c","protocol.file.allow=always","submodule","--quiet","update","--init"); }
        expect(lostAlsoWithForce(folder,path).refusals).toEqual([]);
        git(lib,"checkout","-q","--detach");
        const sha = commit(lib); git(path,"commit","-qam","use it");
        const error = await kept(folder,lib,sha), command = /(git --git-dir=.*?) \./.exec(error)?.[1];
        expect(command !== undefined).toBe(where === "source");
        if (command) paste(command); else for (const [,path] of /delete (.*) yourself/.exec(error)![1].matchAll(/(".*?")/g)) rmSync(JSON.parse(path),{recursive:true});
        expect((await remove(folder,"feature",true)).errors).toEqual([]);
        expect(existsSync(path)).toBe(false);
    });
    it("are kept in a working tree of a repository elsewhere", async () => {
        const folder = repository("work"), other = repository("other"), {path} = await open(folder,"feature"), tree = join(path,"cache/tree");
        writeFileSync(join(path,".gitignore"),"cache/\n");
        git(other,"worktree","add","-q","--detach",tree);
        const sha = commit(tree);
        const {errors: [error]} = await remove(folder,"feature",true);
        expect(error).toContain(sha);
        paste(/Keep it with: (git .*)/.exec(error)![1]);
        expect((await remove(folder,"feature",true)).errors).toEqual([]);
        expect([existsSync(path),registered(other)]).toEqual([false,1]);
    });
});

it("copies folders of any depth", async () => {
    const folder = several("work"), deep = join("deep",...Array.from({length:30},(_,index) => "d" + index)), long = "n".repeat(250);
    writeFileSync(join(folder,long),"x");
    mkdirSync(join(folder,deep),{recursive:true}); writeFileSync(join(folder,deep,"file"),"x");
    const {path} = await open(folder,"feature");
    expect(readFileSync(join(path,deep,"file"),"utf8")).toBe("x");
    expect((await remove(folder,"feature")).errors).toEqual([]);
});

it.each(["one","several"])("names a folder that a program made again during the removal, in a workspace of %s", async kind => {
    const folder = kind === "one" ? repository("work") : several("work"), part = "back";
    if (kind === "one") { repository("work/back"); }
    const {path} = await open(folder,"feature"), again = join(path,part);
    git(join(folder,part),"worktree","remove",again);
    mkdirSync(join(again,"cache"),{recursive:true}); writeFileSync(join(again,"cache/file"),"x");
    const message = await refusal(remove(folder,"feature",true));
    expect(message).toContain(JSON.stringify(again) + " has no Git data");
    expect(message).not.toContain("not owned by");
    rmSync(again,{recursive:true});
    expect((await remove(folder,"feature",true)).errors).toEqual([]);
    expect(existsSync(path)).toBe(false);
});

it.skipIf(process.platform === "win32")("puts a workspace back before it writes anything, because the disk may be full", async () => {
    const folder = repository("work"), {path} = await open(folder,"feature");
    git(folder,"worktree","lock",path);
    const fs = (await import("node:module")).createRequire(import.meta.url)("node:fs") as typeof import("node:fs"), write = fs.writeFileSync, sync = (await import("node:module")).syncBuiltinESMExports;
    const refused = vi.spyOn(fs,"writeFileSync").mockImplementation((...args) => {
        // Git has answered. From here on there is no room.
        if (!existsSync(path)) throw Object.assign(new Error("ENOSPC: no space left on device"),{code:"ENOSPC"});
        return write(...args);
    });
    expect(refused).toBeDefined(); sync();
    try { await remove(folder,"feature",true).catch(() => {}); } finally { refused.mockRestore(); sync(); }
    expect(existsSync(join(path,"a.txt"))).toBe(true);
    git(folder,"worktree","unlock",path);
    expect((await remove(folder,"feature")).errors).toEqual([]);
});

it("names the program that has a file open, and not a change that nobody made", async () => {
    // Git counts a file as changed that it cannot read. Only Windows lets a program keep others from it.
    const path = repository("shop"), link = readLink(path);
    if (link.kind !== "repository") throw new Error(link.kind);
    writeFileSync(join(path,"base.txt"),"unreadable\n");
    const look = async (names: string[]) => workObjections((await heldWork({...nativeGit,open:async () => names},path,link)).facts).map(o => o.code);
    expect(await look(["base.txt"])).toEqual(["files-open"]);
    writeFileSync(join(path,"mine.txt"),"mine\n");
    expect(await look(["base.txt"])).toEqual(["files-open","dirty"]);
    expect(await look([])).toEqual(["dirty"]);
});
it("says on Windows that another program keeps a folder, and repeats any other error", () => {
    const fails = (code: string, platform: NodeJS.Platform) => () => moveAside("C:/shop--side","C:/aside",() => { throw Object.assign(new Error(code + ": rename"),{code}); },platform);
    for (const code of ["EPERM","EBUSY","EACCES"]) expect(fails(code,"win32")).toThrow(/^Another program uses C:\/shop--side .* Close that program/);
    expect(fails("ENOSPC","win32")).toThrow("ENOSPC: rename");
    expect(fails("EPERM","linux")).toThrow("EPERM: rename");
});
