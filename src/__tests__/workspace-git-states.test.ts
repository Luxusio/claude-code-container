import { spawnSync } from "node:child_process";
import {
    chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync,
    symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    assertWorkspaceBranch, fixBrokenWorktree, getWorkspacePath, getWorktreeGitMounts, hasGitMetadata, initWithSubmodules, isWorktreeWorkspace,
    listWorkspaces, needsSubmoduleSetup, removeWorkspace, createWorkspace,
} from "../worktree.js";
import { noteCreation } from "../workspace/adapters/moves.js";
import { pasteableArgument as pasted } from "../workspace/adapters/terminal-text.js";
import { settleInterrupted } from "../workspace/composition/recovery.js";
import { open } from "./helpers/workspace-commands.js";

// States that Git and people bring a repository into, which are no reason to refuse a workspace.

let folder: string;
function git(cwd: string, ...args: string[]) {
    const {status,stdout,stderr} = spawnSync("git",["-c","protocol.file.allow=always",...args],{cwd,encoding:"utf8"});
    expect(status,args.join(" ") + "\n" + stderr).toBe(0);
    return stdout.trim();
}
function repository(path: string) {
    mkdirSync(path,{recursive:true});
    git(path,"init","--quiet","-b","main");
    writeFileSync(join(path,"file.txt"),"first\n");
    git(path,"add",".");
    git(path,"commit","--quiet","-m","first");
    return path;
}
/** A repository with a submodule at `libs/inner`. */
function nested() {
    const source = repository(join(folder,"outer"));
    git(source,"submodule","--quiet","add",repository(join(folder,"origin")),"libs/inner");
    git(source,"commit","--quiet","-m","submodule");
    return source;
}
const several = () => { const source = join(folder,"several"); for (const name of ["app","lib"]) repository(join(source,name)); return source; };

beforeEach(() => {
    folder = realpathSync(mkdtempSync(join(tmpdir(),"ccc-states-")));
    for (const [name,value] of Object.entries({GIT_ALLOW_PROTOCOL:"file",GIT_AUTHOR_NAME:"t",GIT_AUTHOR_EMAIL:"t@example.com",GIT_COMMITTER_NAME:"t",GIT_COMMITTER_EMAIL:"t@example.com"})) vi.stubEnv(name,value);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(folder,{recursive:true,force:true}); });

describe("the branch of a workspace", () => {
    it.each(["one","several"])("is found beside a tag of the same name (%s)", async kind => {
        const source = kind === "one" ? repository(join(folder,"one")) : several();
        const {path} = await open(source,"v1");
        for (const at of kind === "one" ? [source] : ["app","lib"].map(name => join(source,name))) git(at,"tag","v1");
        assertWorkspaceBranch(path,"v1",spawnSync,source);
        expect(listWorkspaces(source)).toEqual([{branch:"v1",path}]);
        expect((await open(source,"v1")).path).toBe(path);
        expect(removeWorkspace(source,"v1").errors).toEqual([]);
        expect(existsSync(path)).toBe(false);
    });
    it.each(["one","several"])("is not needed to delete it with -f (%s)", async kind => {
        const source = kind === "one" ? repository(join(folder,"one")) : several();
        const {path} = await open(source,"topic"), checkout = kind === "one" ? path : join(path,"app");
        git(checkout,"switch","--quiet","--detach");
        expect(() => removeWorkspace(source,"topic")).toThrow(`git -C ${pasted(checkout)} switch topic`);
        expect(listWorkspaces(source)).toEqual([{branch:"topic",path,current:"HEAD"}]);
        expect(removeWorkspace(source,"topic",{force:true}).errors).toEqual([]);
        expect(existsSync(path)).toBe(false);
        expect(git(kind === "one" ? source : join(source,"app"),"worktree","list").split("\n")).toHaveLength(1);
        await open(source,"topic");
    });
    it("is missing during a rebase, and a refusal names the way out", async () => {
        const source = repository(join(folder,"one")), {path} = await open(source,"topic");
        writeFileSync(join(source,"file.txt"),"main\n"); git(source,"commit","--quiet","-am","main");
        writeFileSync(join(path,"file.txt"),"topic\n"); git(path,"commit","--quiet","-am","topic");
        expect(spawnSync("git",["rebase","main"],{cwd:path}).status).not.toBe(0);
        expect(() => removeWorkspace(source,"topic")).toThrow(`git -C ${pasted(path)} rebase --abort`);
        expect(removeWorkspace(source,"topic",{force:true}).errors).toEqual([]);
        expect(existsSync(path)).toBe(false);
    });
    it("is listed by the name of the folder when another one is checked out", async () => {
        const source = repository(join(folder,"one")), {path} = await open(source,"topic");
        git(path,"switch","--quiet","-c","other");
        expect(listWorkspaces(source)).toEqual([{branch:"topic",path,current:"other"}]);
        expect(() => removeWorkspace(source,"topic")).toThrow(`git -C ${pasted(path)} switch topic`);
    });
    it("is not read from a repository around the workspaces", async () => {
        const around = repository(folder), source = join(around,"several");
        repository(join(source,"app"));
        const {path} = await open(source,"topic/one");
        expect(listWorkspaces(source)).toEqual([{branch:"topic/one",path}]);
    });
});

describe("a workspace", () => {
    it("can be made from a worktree of a bare repository", async () => {
        const first = repository(join(folder,"first")), bare = join(folder,"project",".bare"), source = join(folder,"project","main");
        git(folder,"clone","--quiet","--bare",first,bare);
        git(bare,"worktree","add","--quiet",source,"main");
        const {path} = await open(source,"topic");
        expect(git(path,"branch","--show-current")).toBe("topic");
        expect((await open(source,"topic")).path).toBe(path);
        expect(isWorktreeWorkspace(path)).toBe(true);
        expect(getWorktreeGitMounts(path,true).length).toBeGreaterThan(0);
        expect(removeWorkspace(source,"topic").errors).toEqual([]);
    });
    it.skipIf(spawnSync("git",["init","--ref-format=reftable",join(tmpdir(),"ccc-reftable-" + process.pid)]).status !== 0)("can be made with the reftable format", async () => {
        rmSync(join(tmpdir(),"ccc-reftable-" + process.pid),{recursive:true,force:true});
        const source = join(folder,"one");
        git(folder,"init","--quiet","-b","main","--ref-format=reftable",source);
        git(source,"commit","--quiet","--allow-empty","-m","first");
        const {path} = await open(source,"topic");
        expect((await open(source,"topic")).path).toBe(path);
        expect(removeWorkspace(source,"topic").errors).toEqual([]);
    });
    it("is not what a folder with a repository and its worktree is", () => {
        const app = repository(join(folder,"app"));
        git(app,"worktree","add","--quiet",join(folder,"app-hotfix"),"-b","hotfix");
        expect(isWorktreeWorkspace(folder)).toBe(false);
        git(app,"worktree","add","--quiet",join(app,"inside"),"-b","inside");
        expect(isWorktreeWorkspace(app)).toBe(false);
    });
    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("may lie beside a folder that nobody here can read", async () => {
        const source = repository(join(folder,"one"));
        mkdirSync(join(source,"data")); writeFileSync(join(source,".gitignore"),"data\n"); chmodSync(join(source,"data"),0);
        try { expect(isWorktreeWorkspace(source)).toBe(false); await open(source,"topic"); }
        finally { chmodSync(join(source,"data"),0o700); }
    });
    it("opens and goes when its source lacks a submodule that came later", async () => {
        const source = repository(join(folder,"outer")), {path} = await open(source,"topic");
        git(source,"submodule","--quiet","add",repository(join(folder,"origin")),"libs/inner");
        git(source,"commit","--quiet","-m","submodule");
        git(source,"submodule","--quiet","deinit","--force","--","libs/inner");
        expect((await open(source,"topic")).path).toBe(path);
        getWorktreeGitMounts(path,true);
        // One that is made new would lack the files.
        expect(() => createWorkspace(source,"second")).toThrow(`git -C ${pasted(source)} submodule update --init -- libs/inner`);
        expect(existsSync(getWorkspacePath(source,"second"))).toBe(false);
        expect(removeWorkspace(source,"topic").errors).toEqual([]);
        expect(existsSync(path)).toBe(false);
    });
    it("keeps a submodule that only it has initialized unless -f is given", async () => {
        const source = nested();
        git(source,"submodule","--quiet","deinit","--force","--","libs/inner");
        const path = getWorkspacePath(source,"topic");
        git(source,"worktree","add","--quiet",path,"-b","topic");
        git(path,"submodule","--quiet","update","--init");
        await open(source,"topic");
        expect(removeWorkspace(source,"topic").errors.join()).toContain(JSON.stringify(join(path,"libs","inner")));
        expect(existsSync(join(path,"libs","inner","file.txt"))).toBe(true);
        expect(removeWorkspace(source,"topic",{force:true}).errors).toEqual([]);
        expect(existsSync(path)).toBe(false);
    });
    it("opens with a file in the place of a submodule", async () => {
        const source = nested(), {path} = await open(source,"topic"), place = join(path,"libs","inner");
        git(join(source,"libs","inner"),"worktree","remove","--force",place);
        rmSync(place,{recursive:true,force:true}); writeFileSync(place,"mine");
        expect(isWorktreeWorkspace(path)).toBe(true);
        expect(readFileSync(place,"utf8")).toBe("mine");
    });
    it("says how to get rid of a repository around it, and of a repository whose source was renamed", async () => {
        const source = several(), {path} = await open(source,"topic");
        git(path,"init","--quiet");
        expect(() => removeWorkspace(source,"topic",{force:true})).toThrow(join(path,".git"));
        expect(() => isWorktreeWorkspace(path)).toThrow(join(path,".git"));
        rmSync(join(path,".git"),{recursive:true});
        renameSync(join(source,"lib"),join(source,"lib2"));
        expect(() => removeWorkspace(source,"topic",{force:true})).toThrow("its old name");
        git(join(source,"lib2"),"worktree","repair",join(path,"lib"));
        expect(() => removeWorkspace(source,"topic",{force:true})).toThrow(/git --git-dir .*lib2.*\.git"? worktree remove .*lib/);
        git(source,"--git-dir",join(source,"lib2",".git"),"worktree","remove",join(path,"lib"));
        expect(removeWorkspace(source,"topic",{force:true}).errors).toEqual([]);
        expect(existsSync(path)).toBe(false);
    });
    it.skipIf(process.platform === "win32")("gets the links of ordinary folders, but no pipes", async () => {
        const source = several(), tools = join(source,"tools");
        mkdirSync(join(tools,"bin"),{recursive:true}); writeFileSync(join(tools,"run"),"#!"); symlinkSync("../run",join(tools,"bin","run"));
        for (const pipe of [join(tools,"pipe"),join(source,"pipe")]) expect(spawnSync("mkfifo",[pipe]).status).toBe(0);
        const {path} = await open(source,"topic");
        expect(readlinkSync(join(path,"tools","bin","run"))).toBe("../run");
        expect(readdirSync(join(path,"tools")).sort()).toEqual(["bin","run"]);
        expect(removeWorkspace(source,"topic").errors).toEqual([]);
        expect(existsSync(path)).toBe(false);
    });
});

describe("repairing a worktree whose link is broken", () => {
    async function broken() {
        const source = nested();
        symlinkSync("file.txt",join(source,"libs","inner","link"));
        git(join(source,"libs","inner"),"add","."); git(join(source,"libs","inner"),"commit","--quiet","-m","link");
        const {path} = await open(source,"topic"), place = join(path,"libs","inner");
        return {source,path,place,cut:() => { rmSync(join(place,".git")); }};
    }
    it("keeps links and names one that differs", async () => {
        const {source,path,place,cut} = await broken();
        symlinkSync("elsewhere",join(place,"mine"));
        cut();
        fixBrokenWorktree(source,path,"libs/inner","topic",true);
        expect([readlinkSync(join(place,"link")),readlinkSync(join(place,"mine"))]).toEqual(["file.txt","elsewhere"]);
        cut(); rmSync(join(place,"link")); symlinkSync("other",join(place,"link"));
        expect(() => fixBrokenWorktree(source,path,"libs/inner","topic",true)).toThrow(expect.objectContaining({conflicts:[join(place,"link")]}));
        expect(readlinkSync(join(place,"link"))).toBe("other");
    });
    it("keeps a repository that somebody has in it", async () => {
        const {source,path,place,cut} = await broken(), own = repository(join(place,"own"));
        const head = git(own,"rev-parse","HEAD");
        cut();
        fixBrokenWorktree(source,path,"libs/inner","topic",true);
        expect(lstatSync(join(place,".git")).isFile()).toBe(true);
        expect(git(own,"rev-parse","HEAD")).toBe(head);
        expect(git(own,"rev-parse","--show-toplevel")).toBe(own.replaceAll("\\","/"));
    });
});

describe("a repository around the others", () => {
    it("is not left half made", () => {
        const source = several(), empty = join(source,"empty");
        mkdirSync(empty); git(empty,"init","--quiet");
        expect(() => initWithSubmodules(source)).toThrow("empty");
        expect(hasGitMetadata(source)).toBe(false);
        expect(existsSync(join(source,".gitmodules"))).toBe(false);
        rmSync(empty,{recursive:true});
        // Git takes no repository without a commit, wherever it is.
        const deeper = join(source,"tools","empty");
        mkdirSync(deeper,{recursive:true}); git(deeper,"init","--quiet");
        expect(() => initWithSubmodules(source)).toThrow("tools/empty");
        expect(needsSubmoduleSetup(source)).toEqual(["app","lib"]);
        rmSync(join(source,"tools"),{recursive:true});
        initWithSubmodules(source);
        expect(git(source,"status","--porcelain")).toBe("");
    });
    it("is taken back by the next command when it was killed", async () => {
        const source = several();
        // What is there after a kill, with the number of a process that ended.
        const {pid} = spawnSync(process.execPath,["-e",""]), self = Object.getOwnPropertyDescriptor(process,"pid")!;
        Object.defineProperty(process,"pid",{...self,value:pid});
        try { noteCreation({purpose:"initialize",workspace:source,source,branch:""}); } finally { Object.defineProperty(process,"pid",self); }
        git(source,"init","--quiet"); writeFileSync(join(source,".gitmodules"),"");
        await settleInterrupted(getWorkspacePath(source,"topic"),() => {},{source});
        expect(readdirSync(source).sort()).toEqual(["app","lib"]);
    });
});
