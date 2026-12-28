import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { concerns, interrupted } from "../workspace/adapters/moves.js";
import { killedAfter } from "./helpers/killed.js";
import { at, git, repository, useRepositoryHome } from "./helpers/repository-home.js";
import { inside, left, open, remove } from "./helpers/workspace-commands.js";

// What a command finds that a killed one left, if the user, the disk or a second kill got in between. workspace-interrupted.test.ts
// kills the commands at each of their steps.
useRepositoryHome();
const module = new URL("./helpers/workspace-commands.ts",import.meta.url);
type Name = "open" | "remove" | "initialize";

let round = 0;
/** Kills the operation right after the step that `matches`, or after a later one like it. `prepare` makes the place in a folder of its own. */
async function killedAt(operation: Name, matches: RegExp, prepare: (name: string) => Promise<unknown[]> | unknown[], nth = 1) {
    const args = await prepare("round-" + round++ + "/work");
    const {killed,steps} = await killedAfter(nth,{module,operation,args},matches);
    expect(killed,steps.join("\n")).toBe(true);
    return args as [string,string];
}
const opened = async (name: string) => { const folder = repository(name); await open(folder,"feature"); return folder; };
const several = (name: string) => { for (const part of ["front","back"]) repository(name + "/" + part); return at(name); };
const notes = () => existsSync(at(".ccc/server/workspaces")) ? readdirSync(at(".ccc/server/workspaces")).filter(name => name.endsWith(".json")) : [];
const strays = (folder: string) => readdirSync(dirname(folder)).filter(name => name !== "work" && name !== "work--feature");
function isWhole(folder: string, file = "mine.txt") {
    const workspace = folder + "--feature";
    expect(git(workspace,"symbolic-ref","--short","HEAD")).toBe("feature");
    expect(git(workspace,"status","--porcelain")).toBe(file && "?? " + file);
    expect(git(folder,"worktree","list","--porcelain")).toContain("worktree " + workspace.replaceAll("\\","/") + "\n");
    expect(strays(folder)).toEqual([]);
    expect(notes()).toEqual([]);
}
const dirty = async (name: string) => {
    const folder = await opened(name);
    writeFileSync(join(folder + "--feature","mine.txt"),"mine\n");
    return [folder,"feature",true];
};
/** A workspace that is in its private folder, with links that lead there. */
const away = () => killedAt("remove",/^renameSync .*\.gitdir\.ccc-/,dirty);

describe("a repository that a killed command had begun", () => {
    const begun = () => killedAt("initialize",/ init$/,name => [several(name)]);
    it("is taken back while it is empty", async () => {
        const [folder] = await begun();
        await open(folder,"feature");
        expect(existsSync(join(folder,".git"))).toBe(false);
        expect(notes()).toEqual([]);
    });
    it.each([["on another branch",(folder: string) => { git(folder,"checkout","-q","--orphan","next"); }],["without a name",(folder: string) => { git(folder,"update-ref","-d","HEAD"); }]])(
        "stays when it holds a commit %s", async (_name,leave) => {
            const [folder] = await begun();
            writeFileSync(join(folder,"mine.txt"),"mine\n");
            git(folder,"add","mine.txt"); git(folder,"commit","-qm","mine");
            const commit = git(folder,"rev-parse","HEAD");
            leave(folder);
            const messages = await open(folder,"feature").then(done => done.messages,() => []);
            expect(git(folder,"show",commit + ":mine.txt")).toBe("mine");
            expect(messages.join() + notes().length).not.toContain("undefined");
            expect(notes().filter(name => readFileSync(at(".ccc/server/workspaces",name),"utf8").includes("initialize"))).toEqual([]);
        });
});

/** The files are in their place again. */
const back = /^renameSync .*quarantine-.+ -> .+--feature$/;
describe("a workspace that was on its way back", () => {
    it("is linked again after a second kill", async () => {
        const [folder] = await away();
        await killedAt("open",back,() => [folder,"feature"]);
        expect((await inside(folder + "--feature")).known).toBe(true);
        await open(folder,"feature");
        isWhole(folder);
    });
    it("stays registered when Git had refused to delete it", async () => {
        const locked = async (name: string) => {
            const args = await dirty(name), [folder] = args as [string];
            git(folder,"worktree","lock",folder + "--feature");
            return args;
        };
        const kills: [RegExp,number][] = [[/ worktree remove /,1],[back,1],[/^rmdirSync .*quarantine-/,1],[/^renameSync .*[\\/]\.gitdir\.ccc-/,2],[/^renameSync .*[\\/]\.\.git\.ccc-/,2]];
        for (const folder of await Promise.all(kills.map(async ([kill,nth]) => (await killedAt("remove",kill,locked,nth))[0]))) {
            const {messages} = await open(folder,"feature");
            expect(messages.join()).not.toMatch(/could not/);
            expect(git(folder + "--feature","status","--porcelain")).toBe("?? mine.txt");
            expect(git(folder,"worktree","list","--porcelain")).toContain("locked");
            expect(strays(folder)).toEqual([]);
        }
        expect(notes()).toEqual([]);
    });
});

/** Changes what the notes say, as another disk number or another folder at the same place would. */
function rewrite(change: (note: Record<string,unknown>) => void) {
    for (const name of notes()) {
        const file = at(".ccc/server/workspaces",name), note = JSON.parse(readFileSync(file,"utf8")) as Record<string,unknown>;
        change(note);
        writeFileSync(file,JSON.stringify(note));
    }
}
it("finds the files again when their disk has another number since a restart", async () => {
    const [folder] = await away();
    rewrite(note => { if (note.kind === "move") note.dev = "12345"; });
    await open(folder,"feature");
    isWhole(folder);
});
it("names files that it does not know until somebody took care of them", async () => {
    const [folder] = await away();
    rewrite(note => { if (note.kind === "move") note.ino = "1"; });
    const look = async () => (await inside(folder + "--feature")).messages.join();
    expect(await look()).toContain("It leaves them");
    expect(await look()).toContain(strays(folder)[0]);
    const [hidden] = strays(folder);
    renameSync(join(dirname(folder),hidden,"work--feature"),at("mine"));
    expect(await look()).toBe("");
    expect(readFileSync(at("mine/mine.txt"),"utf8")).toBe("mine\n");
    expect(left(folder + "--feature")).toBe(0);
});

it("deletes a workspace with force although Git had left a lock", async () => {
    const [folder] = await killedAt("open",/ worktree add /,name => [repository(name),"feature"]);
    const lock = join(folder,".git/worktrees/work--feature/index.lock");
    rmSync(join(folder + "--feature","a.txt"),{force:true});
    writeFileSync(lock,"");
    utimesSync(lock,new Date(),new Date());
    expect((await remove(folder,"feature",true)).errors).toEqual([]);
    expect(existsSync(folder + "--feature")).toBe(false);
    expect(git(folder,"worktree","list","--porcelain").match(/^worktree /gm)).toHaveLength(1);
});

it("cleans up beside the workspace of another repository", async () => {
    const [folder] = await away(), other = join(dirname(folder),"other");
    mkdirSync(other);
    git(other,"init","-q"); copyFileSync(join(folder,"a.txt"),join(other,"a.txt"));
    git(other,"add","."); git(other,"commit","-qm","first");
    // What is beside a workspace is no reason to say that this one is finished.
    const found = interrupted([other + "--feature"],dirname(other));
    expect([found.length > 0,found.some(record => concerns(other + "--feature",record))]).toEqual([true,false]);
    await open(other,"feature");
    expect(git(folder + "--feature","status","--porcelain")).toBe("?? mine.txt");
    expect(git(other + "--feature","status","--porcelain")).toBe("");
});

it("leaves a folder alone that the user made where a killed command had wanted a workspace", async () => {
    const [folder] = await killedAt("open",/^renameSync .*[\\/]workspaces[\\/][0-9a-f]+\.json$/,name => [several(name),"feature"]), workspace = folder + "--feature";
    rmSync(workspace,{recursive:true,force:true});
    mkdirSync(workspace);
    writeFileSync(join(workspace,"mine.txt"),"mine\n");
    await open(folder,"feature").catch(() => undefined);
    expect(readdirSync(workspace)).toEqual(["mine.txt"]);
});

it("says what to do when it cannot write its notes", async () => {
    const folder = await opened("work"), notes = at(".ccc/server/workspaces");
    rmSync(notes,{recursive:true,force:true});
    // A folder that leads nowhere is as useless as a full disk, also for root.
    symlinkSync(at("missing"),notes);
    await expect(remove(folder,"feature").then(({errors}) => { throw new Error(errors.join()); })).rejects.toThrow(/Make room|run this command again/);
    expect(statSync(folder + "--feature").isDirectory()).toBe(true);
});

it("forgets a repair that was stopped before its last folder was gone", async () => {
    const [folder] = await killedAt("open",/^renameSync .*[\\/]\.ccc-worktree-quarantine-[^\\/]+[\\/][^\\/]+ -> .*\.ccc-delete-[0-9a-f]+$/,async name => {
        const folder = repository(name);
        repository(name + "/inner");
        await open(folder,"feature");
        rmSync(join(folder + "--feature/inner/.git"));
        return [folder,"feature"];
    });
    await open(folder,"feature");
    expect(git(folder + "--feature/inner","symbolic-ref","--short","HEAD")).toBe("feature");
    expect([notes(),strays(folder)]).toEqual([[],[]]);
});

it.each([["the note of Git",{}],["the checkout",{HEAD:"0".repeat(40)}],["the head",{HEAD:undefined}]] as [string,{HEAD?: string}][])("starts again after Git was stopped between %s and the rest", async (name,left) => {
    for (const how of ["open","remove","force"]) {
        const [folder] = await killedAt("open",/ worktree add /,name => [repository(name),"feature"]), workspace = folder + "--feature";
        // What `git worktree add` has written by then.
        const registration = join(folder,".git/worktrees/work--feature");
        for (const file of readdirSync(workspace)) if (file !== ".git") rmSync(join(workspace,file),{recursive:true});
        rmSync(join(registration,"index"),{force:true}); writeFileSync(join(registration,"locked"),"initializing\n");
        if ("HEAD" in left) { if (left.HEAD) writeFileSync(join(registration,"HEAD"),left.HEAD + "\n"); else rmSync(join(registration,"HEAD")); }
        else rmSync(join(workspace,".git"));
        if (how === "open") { await open(folder,"feature"); isWhole(folder,""); }
        else {
            expect((await remove(folder,"feature",how === "force")).errors,name).toEqual([]);
            expect([existsSync(workspace),notes(),git(folder,"worktree","list").split("\n").length]).toEqual([false,[],1]);
        }
    }
});

it("keeps an edit that was made after a kill, unless the user had agreed to lose it", async () => {
    for (const force of [false,true]) {
        const [folder] = await killedAt("remove",/ worktree remove /,async name => {
            const source = await opened(name);
            // Git refuses, so the kill finds the folder whole.
            git(source,"worktree","lock",source + "--feature");
            return [source,"feature",force];
        });
        const moved = join(dirname(folder),strays(folder)[0],"work--feature");
        git(folder,"worktree","unlock",moved);
        writeFileSync(join(moved,"a.txt"),"mine\n");
        await inside(folder + "--feature");
        expect(existsSync(folder + "--feature") && readFileSync(join(folder + "--feature","a.txt"),"utf8")).toBe(!force && "mine\n");
        expect(notes()).toEqual([]);
    }
});
