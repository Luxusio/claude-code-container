import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { getWorkspacePath, isWorktreeWorkspace } from "../worktree.js";
import { at, git, repository, useRepositoryHome } from "./helpers/repository-home.js";
import { open, remove } from "./helpers/workspace-commands.js";

// Whatever somebody did in a workspace or its source, there is a way on that CCC names, and it works.
useRepositoryHome();
const several = (name: string) => { for (const part of ["front","back"]) repository(name + "/" + part); return at(name); };
const refusal = (work: Promise<unknown>) => work.then(() => { throw new Error("It was not refused."); },(error: Error) => error.message);
const registered = (folder: string) => git(folder,"worktree","list","--porcelain").match(/^worktree /gm)?.length;
/** Runs a command that a message names, as the user would paste it. */
const paste = (command: string) => { git(at(),...command.replace(/^git /,"").match(/"[^"]*"|'[^']*'|\S+/g)!.map(word => word.replace(/^(["'])(.*)\1$/,"$2"))); };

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
    for (const force of [false,true]) expect((await remove(folder,"feature",force)).errors).toEqual([expect.stringMatching(/^own: .*Move .*own elsewhere/)]);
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
