import { spawnSync } from "node:child_process";
import {
    chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync,
    symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    assertWorkspaceBranch, detectWorktreeWorkspaceBranch, fixBrokenWorktree, getWorkspacePath, getWorktreeGitMounts, hasGitMetadata, initWithSubmodules, isWorktreeWorkspace,
    listWorkspaces, needsSubmoduleSetup, removeWorkspace, createWorkspace,
} from "../worktree.js";
import { noteCreation } from "../workspace/adapters/moves.js";
import { pasteableArgument as pasted } from "../workspace/adapters/terminal-text.js";
import { settleInterrupted } from "../workspace/composition/recovery.js";
import { open, words } from "./helpers/workspace-commands.js";

// States that Git and people bring a repository into, which are no reason to refuse a workspace.

let folder: string;
/** Git on Windows writes paths with the other slash than Node. */
const slashes = (text: string) => text.replaceAll("\\","/");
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

/** `nested()` with a branch `topic` that records the first commit of the submodule, while the source is ahead in both. */
function ahead() {
    const source = nested(), inner = join(source,"libs","inner"), recorded = git(inner,"rev-parse","HEAD");
    git(source,"branch","topic");
    git(inner,"commit","--quiet","--allow-empty","-m","later");
    git(source,"commit","--quiet","-am","later");
    return {source,inner,recorded,place:join(getWorkspacePath(source,"topic"),"libs","inner")};
}
const commit = (path: string) => git(path,"rev-parse","HEAD");

beforeEach(() => {
    folder = realpathSync(mkdtempSync(join(tmpdir(),"ccc-states-")));
    for (const [name,value] of Object.entries({GIT_ALLOW_PROTOCOL:"file",GIT_AUTHOR_NAME:"t",GIT_AUTHOR_EMAIL:"t@example.com",GIT_COMMITTER_NAME:"t",GIT_COMMITTER_EMAIL:"t@example.com"})) vi.stubEnv(name,value);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(folder,{recursive:true,force:true}); });

describe("a submodule without the branch of the workspace", () => {
    it("starts where a branch that exists records it", async () => {
        const {source,inner,recorded,place} = ahead();
        await open(source,"topic");
        expect(commit(place)).toBe(recorded);
        expect(commit(inner)).not.toBe(recorded);
        expect(git(getWorkspacePath(source,"topic"),"status","--porcelain")).toBe("");
    });
    it("starts there too when the workspace gets it later, or anew", async () => {
        const {source,inner,recorded,place} = ahead();
        await open(source,"topic");
        const again = () => { git(inner,"worktree","remove","--force",place); git(inner,"branch","-D","topic"); };
        again(); await open(source,"topic");
        expect(commit(place)).toBe(recorded);
        again(); mkdirSync(place,{recursive:true}); writeFileSync(join(place,"mine.txt"),"mine");
        expect(fixBrokenWorktree(source,getWorkspacePath(source,"topic"),"libs/inner","topic",true)?.action).toBe("worktree-new");
        expect(commit(place)).toBe(recorded);
        expect(readFileSync(join(place,"mine.txt"),"utf8")).toBe("mine");
    });
    it("starts where its own parent records it", async () => {
        const deep = repository(join(folder,"deep")), middle = repository(join(folder,"middle")), source = repository(join(folder,"outer"));
        git(middle,"submodule","--quiet","add",deep,"deep"); git(middle,"commit","--quiet","-m","deep");
        git(source,"submodule","--quiet","add",middle,"middle"); git(source,"commit","--quiet","-m","middle");
        git(source,"submodule","--quiet","update","--init","--recursive");
        git(source,"branch","topic");
        const inner = join(source,"middle","deep"), recorded = commit(inner);
        for (const at of [inner,join(source,"middle"),source]) git(at,"commit","--quiet","--allow-empty","-am","later");
        const {path} = await open(source,"topic");
        expect(commit(join(path,"middle","deep"))).toBe(recorded);
        expect(commit((await open(source,"fresh")).path + "/middle/deep")).toBe(commit(inner));
    });
    it("goes on from the source when the branch is new", async () => {
        const {source,inner} = ahead();
        git(inner,"commit","--quiet","--allow-empty","-m","not recorded yet");
        const {path} = await open(source,"fresh");
        expect(commit(join(path,"libs","inner"))).toBe(commit(inner));
    });
    it("says how to get a commit that the source does not have", async () => {
        const {source,inner,place} = ahead(), origin = join(folder,"origin"), work = join(folder,"work");
        git(origin,"commit","--quiet","--allow-empty","-m","elsewhere");
        const needed = commit(origin);
        git(source,"worktree","add","--quiet",work,"topic");
        git(work,"update-index","--cacheinfo",`160000,${needed},libs/inner`); git(work,"commit","--quiet","-m","elsewhere");
        git(source,"worktree","remove","--force",work);
        await expect(open(source,"topic")).rejects.toThrow(`git -C ${pasted(inner)} fetch origin ${needed}`);
        expect(existsSync(getWorkspacePath(source,"topic"))).toBe(false);
        git(inner,"fetch","--quiet","origin",needed);
        await open(source,"topic");
        expect(commit(place)).toBe(needed);
    });
});

describe.each(["deleted","emptied"])("a folder of a workspace that somebody %s", state => {
    const lose = (path: string) => { rmSync(path,{recursive:true,force:true}); if (state === "emptied") mkdirSync(path); };
    it("comes back with its commits if it was that of a submodule", async () => {
        const source = nested(), {path} = await open(source,"topic"), place = join(path,"libs","inner");
        git(place,"commit","--quiet","--allow-empty","-m","mine");
        const mine = commit(place);
        lose(place);
        expect(isWorktreeWorkspace(path)).toBe(true);
        expect(detectWorktreeWorkspaceBranch(path)).toBe("topic");
        await open(source,"topic");
        expect(commit(place)).toBe(mine);
        expect(git(place,"symbolic-ref","--short","HEAD")).toBe("topic");
    });
    it("comes back with the command that is named if it was that of one of several repositories", async () => {
        const source = several(), {path} = await open(source,"topic");
        lose(join(path,"lib"));
        expect(isWorktreeWorkspace(path)).toBe(true);
        const refused = await open(source,"topic").then(() => "",(error: Error) => error.message);
        expect(refused).toContain(`To add it: git -C ${pasted(join(source,"lib"))} worktree add -f ${pasted(join(path,"lib"))} topic`);
        git(join(source,"lib"),"worktree","add","--quiet","-f",join(path,"lib"),"topic");
        await open(source,"topic");
        lose(join(path,"lib")); lose(join(path,"app"));
        expect(() => isWorktreeWorkspace(path)).toThrow("are gone");
    });
});

describe.each(["one","several"])("a workspace folder that somebody deleted (%s)", kind => {
    const make = () => {
        const source = kind === "one" ? repository(join(folder,"one")) : several(), path = getWorkspacePath(source,"topic");
        const checkouts = kind === "one" ? [[source,path]] : ["app","lib"].map(name => [join(source,name),join(path,name)]);
        return {source,path,checkouts,refusal:() => open(source,"topic").then(() => "",(error: Error) => error.message)};
    };
    const registrations = (repo: string) => git(repo,"worktree","list","--porcelain");
    const kept = (repo: string) => readdirSync(join(repo,".git")).filter(name => name.startsWith(".ccc-worktree-quarantine-")).length;
    it.each(["deleted","emptied"])("is made again on its branch (%s)", async state => {
        const {source,path,checkouts} = make();
        await open(source,"topic");
        const mine = checkouts.map(([,checkout]) => { git(checkout,"commit","--quiet","--allow-empty","-m","mine"); return commit(checkout); });
        rmSync(path,{recursive:true}); if (state === "emptied") mkdirSync(path);
        await open(source,"topic");
        expect(checkouts.map(([,checkout]) => commit(checkout))).toEqual(mine);
        expect(checkouts.map(([repo]) => kept(repo))).toEqual(mine.map(() => 1));
        expect(removeWorkspace(source,"topic").errors).toEqual([]);
    });
    it("stays registered when it cannot be made again", async () => {
        const {source,path,checkouts,refusal} = make();
        await open(source,"topic");
        rmSync(path,{recursive:true});
        const [repo] = checkouts.at(-1)!, before = registrations(repo);
        // The branch is in use at another place too.
        git(repo,"worktree","add","--quiet","-f",join(folder,"elsewhere"),"topic");
        expect(await refusal()).toContain("elsewhere");
        expect(existsSync(path)).toBe(false);
        for (const [repo] of checkouts) expect(kept(repo)).toBe(0);
        expect(registrations(repo)).toContain(before.split("\n\n")[1]);
    });
    it.each(["locked","moved","detached"])("says what is in the way (%s)", async state => {
        const {source,path,checkouts,refusal} = make(), [repo,checkout] = checkouts[0];
        await open(source,"topic");
        if (state === "locked") git(repo,"worktree","lock",checkout);
        else if (state === "detached") { git(checkout,"checkout","--quiet","--detach"); git(checkout,"commit","--quiet","--allow-empty","-m","mine"); }
        const lost = commit(checkout);
        // Made in a container, where the folder has another name.
        // Git writes the paths of Windows with /.
        const known = process.platform === "win32" ? checkout.replaceAll("\\","/") : checkout, place = state === "moved" ? "/project/elsewhere" : known;
        if (state === "moved") writeFileSync(join(repo,".git","worktrees",readdirSync(join(repo,".git","worktrees"))[0],"gitdir"),place + "/.git\n");
        rmSync(path,{recursive:true});
        // On a drive that is not connected now.
        const other = join(folder,"drive"), away = join(folder,"away");
        git(repo,"worktree","add","--quiet","--detach",other); git(other,"commit","--quiet","--allow-empty","-m","other");
        const elsewhere = commit(other);
        renameSync(other,away);
        const said = await refusal();
        if (state !== "detached") expect(() => assertWorkspaceBranch(path,"topic",spawnSync,source)).toThrow(expect.objectContaining({message:expect.toSatisfy((text: string) => slashes(text).includes(slashes(`git -C ${pasted(repo)} worktree remove --force -- ${pasted(place)}`)))}));
        else { const keep = `branch <name> ${lost}`; expect(said).toContain(keep); git(repo,...keep.replace("<name>","rescued").split(" ")); }
        const commands = [...said.matchAll(/git -C (?:"[^"]*"|'[^']*'|\S+) (worktree .*)/g)].map(([,command]) => command);
        expect(commands.map(slashes)).toEqual([slashes(state === "locked" ? `worktree unlock -- ${pasted(checkout)}` : `worktree remove --force -- ${pasted(place)}`)]);
        for (const command of commands) git(repo,...words(command));
        await open(source,"topic");
        expect(git(checkout,"symbolic-ref","--short","HEAD")).toBe("topic");
        renameSync(away,other);
        expect(commit(other)).toBe(elsewhere);
    });
});

describe("a branch that only a remote has", () => {
    /** A clone whose remotes each have a branch `topic` with a commit of its own. */
    function clone(...remotes: string[]) {
        const source = repository(join(folder,"work")), commits: Record<string,string> = {};
        for (const remote of remotes) {
            const server = repository(join(folder,"server-" + remote.replace("/","-")));
            git(server,"checkout","--quiet","-b","topic"); git(server,"commit","--quiet","--allow-empty","-m",remote);
            commits[remote] = commit(server);
            git(source,"remote","add",remote,server); git(source,"fetch","--quiet",remote);
        }
        return {source,commits,path:getWorkspacePath(source,"topic")};
    }
    it.each([[["upstream"],"upstream"],[["team/fork"],"team/fork"],[["upstream","origin"],"origin"]])("is followed on %j", async (remotes,followed) => {
        const {source,commits,path} = clone(...remotes);
        await open(source,"topic");
        expect(commit(path)).toBe(commits[followed]);
        expect(git(path,"rev-parse","--symbolic-full-name","@{upstream}")).toBe(`refs/remotes/${followed}/topic`);
    });
    it("is chosen by the user if several have it", async () => {
        const {source,commits,path} = clone("first","second");
        const refused = await open(source,"topic").then(() => "",(error: Error) => error.message);
        expect(refused).toContain(`git -C ${pasted(source)} branch --track topic refs/remotes/first/topic`);
        expect([existsSync(path),git(source,"branch","--list","topic")]).toEqual([false,""]);
        git(source,"branch","--quiet","--track","topic","refs/remotes/second/topic");
        await open(source,"topic");
        expect(commit(path)).toBe(commits.second);
    });
    it("is that of the remote which Git is told to prefer", async () => {
        const {source,commits,path} = clone("first","second");
        git(source,"config","checkout.defaultRemote","second");
        await open(source,"topic");
        expect(commit(path)).toBe(commits.second);
    });
});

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
