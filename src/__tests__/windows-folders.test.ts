// Folders of Windows that other programs name or hold differently from what CCC expects.
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse, relative, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readLink, slashes } from "../git/adapters/files.js";
import { hostGit } from "../git/adapters/host-git.js";
import type { Closed } from "../git/adapters/links.js";
import { treeOf, treesOf } from "../git/adapters/origins.js";
import { ask, change } from "../git/adapters/process.js";
import { openRepository } from "../git/adapters/repository.js";
import { worktrees } from "../git/adapters/worktrees.js";
import { maybeUnfinished } from "../inbox/adapters/conflicts.js";
import { isElsewhere, namedPlace } from "../real-path.js";
import { nativeGit } from "../repository/adapters/git.js";
import { renamePatiently } from "../server/adapters/patient-rename.js";
import { readShown } from "../talk/adapters/shown.js";
import { taskImages } from "../task/adapters/images.js";
import { nativeTerminalHost } from "../terminal/adapters/node-pty.js";
import { localShell } from "../terminal/adapters/shell.js";
import { gitLinkKind, managementGitdirBackpointer } from "../workspace/adapters/git-links.js";
import { listWorktrees } from "../workspace/adapters/git-queries.js";
import { captureNestedRepositoryIdentity } from "../workspace/adapters/repository-identity.js";

/** A folder named `nas` stands for one on another computer, so that every system can check who asks before it opens a path. */
vi.mock("../real-path.js",async original => {
    const real = await original<typeof import("../real-path.js")>(), isElsewhere = (path: string, folder: string, onWindows?: boolean) => (/[\\/]nas[\\/]/.test(path) && !/[\\/]nas[\\/]/.test(folder)) || real.isElsewhere(path,folder,onWindows);
    return {...real,isElsewhere,hasShares:true,namedPlace(folder: string, name: string, tree = folder) {
        if (isElsewhere(name,tree)) throw Object.assign(new Error("another computer"),{code:"ENOENT"});
        return real.namedPlace(folder,name,tree);
    }};
});

const windows = process.platform === "win32";
let home: string;
beforeEach(() => { home = realpathSync.native(mkdtempSync(join(tmpdir(),"ccc-a-long-name-"))); });
afterEach(() => { rmSync(home,{recursive:true,force:true,maxRetries:20,retryDelay:100}); });

it("chooses a shell that can work in the folder", () => {
    const system = "C:\\Windows\\System32\\", cmd = system + "cmd.exe", powershell = system + "WindowsPowerShell\\v1.0\\powershell.exe";
    const file = (cwd: string, ComSpec?: string) => localShell(cwd,{SystemRoot:"C:\\Windows",ComSpec},true).file;
    expect(file("C:\\work")).toBe(cmd);
    expect(file("C:\\work",cmd)).toBe(cmd);
    for (const folder of ["\\\\server\\share\\work","\\\\wsl.localhost\\Ubuntu\\home\\me"]) {
        expect(file(folder,cmd)).toBe(powershell);
        expect(file(folder)).toBe(powershell);
        expect(file(folder,"D:\\tools\\other.exe")).toBe("D:\\tools\\other.exe");
    }
});

it.runIf(windows)("opens a terminal in a network folder",{timeout:60_000}, async () => {
    const folder = "\\\\localhost\\" + home[0] + "$" + home.slice(2), state = join(home,"state");
    mkdirSync(state);
    expect(existsSync(folder)).toBe(true);
    let output = "";
    const shell = nativeTerminalHost(() => {},state).open(localShell(folder),{cols:100,rows:30},data => { output += data; },() => {});
    try {
        await vi.waitFor(() => { expect(output).toContain("PS "); },{timeout:30_000});
        shell.write("echo here > made.txt\r");
        await vi.waitFor(() => { expect(existsSync(join(home,"made.txt")),output).toBe(true); },{timeout:20_000});
    } finally { await shell.kill(); }
});

it.runIf(windows)("shows a temporary file by its short name too", async context => {
    writeFileSync(join(home,"a.png"),"A");
    // With /u it answers in Unicode. Otherwise a letter like é would arrive as another one.
    const short = spawnSync("cmd.exe",["/d","/u","/s","/c",`"for %I in ("${home}") do @echo %~sI"`],{encoding:"utf16le",windowsVerbatimArguments:true}).stdout.trim();
    expect(existsSync(short),short).toBe(true);
    if (short.toLowerCase() === home.toLowerCase()) context.skip();
    const read = async (file: string, temporary: string) => String((await readShown({folders:[]},file,temporary)).bytes);
    expect(await read(join(home,"a.png"),short)).toBe("A");
    expect(await read(join(short,"a.png"),home)).toBe("A");
});

it("waits until another program lets go of a new folder", async () => {
    const [from,to] = ["from","to"].map(name => join(home,name));
    mkdirSync(from);
    writeFileSync(join(from,"file"),"x");
    const held = openSync(join(from,"file"),"r"), later = setTimeout(() => { closeSync(held); },700);
    await renamePatiently(from,to);
    expect(readFileSync(join(to,"file"),"utf8")).toBe("x");
    clearTimeout(later);
    try { closeSync(held); } catch { /* closed by the clock */ }
    await expect(renamePatiently(from,to)).rejects.toMatchObject({code:"ENOENT"});
});

it("knows by the text alone which path leads to another computer", () => {
    const other = (path: string, folder = "C:\\work") => isElsewhere(path,folder,true);
    for (const path of ["\\\\nas1\\share\\x","//nas1/share/x","\\/nas1/share","//?/UNC/nas1/share/x","//./UNC/nas1/share","//wsl$/../nas1/share"]) expect(other(path),path).toBe(true);
    for (const path of ["C:/other/.git","D:\\x","..\\..\\x","/x","sub//x","\\\\wsl.localhost\\Ubuntu\\home","//wsl$/Ubuntu/home"]) expect(other(path),path).toBe(false);
    // A project that lies on a network folder itself names its own places there.
    expect([other("//NAS1/share/app/.git","\\\\nas1\\share\\tree"),other("//nas1/other/app","\\\\nas1\\share\\tree")]).toEqual([false,true]);
    expect(isElsewhere("//nas1/share/x","/work",false)).toBe(false);
    // The second way of Windows to write a full path means the same places.
    for (const path of ["\\\\?\\C:\\x","//?/d:/x","\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home","//?/UNC/wsl$/Ubuntu/home"]) expect(other(path),path).toBe(false);
    for (const path of ["\\\\?\\UNC\\nas1\\share\\x","//?/UNC/wsl$/../nas1/share","//?/UNC//nas1/share"]) expect(other(path),path).toBe(true);
    for (const [path,folder] of [["\\\\?\\UNC\\nas1\\share\\x","\\\\nas1\\share\\tree"],["//nas1/share/x","\\\\?\\UNC\\nas1\\share\\tree"]]) expect(other(path,folder),path).toBe(false);
});

it("opens no place on another computer that a file or a session in a project names", async () => {
    const main = join(home,"nas","app"), data = join(main,".git","worktrees","tree"), tree = join(home,"tree");
    for (const path of [data,tree]) mkdirSync(path,{recursive:true});
    const link = join(tree,".git"), picture = join(home,"nas","a.png");
    for (const [path,text] of [[link,"gitdir: " + data],[join(data,"commondir"),"../.."],[join(data,"gitdir"),link],[join(data,"HEAD"),"ref: refs/heads/work"],[join(main,".git","HEAD"),"ref: refs/heads/main"]]) writeFileSync(path,text + "\n");
    writeFileSync(picture,Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(20)]));
    expect(readLink(tree)).toEqual({kind:"broken",reason:"source-missing"});
    expect(treeOf(tree)).toBeUndefined();
    expect(maybeUnfinished(tree)).toBe(true); // Git decides, and that asks for the links first
    expect(() => gitLinkKind(link)).toThrow("does not exist here");
    expect(() => captureNestedRepositoryIdentity(tree)).toThrow();
    // The other files of Git name places too: the shared folder, the working tree, and a list of all of them.
    const app = join(home,"app"), own = join(app,".git","worktrees","tree"), far = join(home,"nas","far"), registered = join(own,"gitdir");
    for (const path of [own,far]) mkdirSync(path,{recursive:true});
    for (const [path,text] of [[link,"gitdir: " + own],[join(own,"commondir"),"../.."],[registered,link],[join(own,"HEAD"),"ref: refs/heads/work"],[join(app,".git","HEAD"),"ref: refs/heads/main"]]) writeFileSync(path,text + "\n");
    expect(treesOf(app)).toEqual([tree]);
    expect(captureNestedRepositoryIdentity(tree).commonDirectory.realpath).toBe(join(app,".git"));
    expect(managementGitdirBackpointer(registered,tree)).toBe(link);
    writeFileSync(join(own,"commondir"),join(main,".git"));
    expect(() => captureNestedRepositoryIdentity(tree)).toThrow();
    expect(() => gitLinkKind(link)).toThrow(expect.objectContaining({cause:expect.objectContaining({code:"ENOENT"})}));
    writeFileSync(join(own,"commondir"),"../..");
    writeFileSync(join(far,".git"),"gitdir: " + own);
    writeFileSync(registered,join(far,".git"));
    expect(treesOf(app)).toEqual([]);
    expect(() => managementGitdirBackpointer(registered,tree)).toThrow("another computer");
    expect(() => gitLinkKind(link)).toThrow(expect.objectContaining({cause:expect.objectContaining({recordedGitPath:join(far,".git")})}));
    await expect(readShown({folders:[{root:home}]},picture,home)).rejects.toThrow("no such file");
    expect(() => taskImages.copy("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",[{root:home}],picture)).toThrow("no such file");
    expect(namedPlace(tree,"../x")).toBe(join(home,"x"));
});

describe("a start of Git",() => {
    const git = (cwd: string, ...args: string[]) => { const {status,stderr} = spawnSync("git",["-c","user.name=t","-c","user.email=t@example.org",...args],{cwd,encoding:"utf8"}); if (status !== 0) throw new Error(stderr); };
    /** A repository with a working copy. */
    const made = (main: string, tree: string) => {
        mkdirSync(main,{recursive:true});
        git(main,"init","-q"); git(main,"commit","-q","--allow-empty","-m","first"); git(main,"worktree","add","-q",tree);
    };
    const codes = async (cwd: string) => [(await ask(["rev-parse","--git-dir"],{cwd})).code,(await change(cwd,["branch","-f","new"],{closed:cwd as Closed})).code,hostGit("git",["rev-parse","--git-dir"],{cwd}).status];
    it("works for a repository that lies on the other computer as a whole, and for one that lies here", async () => {
        for (const place of ["nas","here"]) {
            const main = join(home,place,"app"), tree = join(home,place,"tree");
            made(main,tree);
            for (const folder of [main,tree]) expect(await codes(folder),folder).toEqual([0,0,0]);
        }
    });
    it.each([
        ["the link of the folder",(main: string, tree: string) => ({[join(tree,".git")]:"gitdir: " + join(home,"nas","x") + "\n\n"}),["tree"]],
        ["the shared folder",(main: string) => ({[join(main,".git/worktrees/tree/commondir")]:join(home,"nas","x")}),["tree"]],
        ["a shared folder of the repository itself",(main: string) => ({[join(main,".git/commondir")]:join(home,"nas","x")}),["app"]],
    ] as [string,(main: string, tree: string) => Record<string,string>,string[]][])("does not happen where %s names another computer", async (_,files,folders) => {
        const main = join(home,"app"), tree = join(home,"tree");
        made(main,tree);
        // Git hides its file on Windows, and a hidden file cannot be written over.
        for (const [path,text] of Object.entries(files(main,tree))) { rmSync(path,{force:true}); writeFileSync(path,text); }
        for (const name of folders) {
            const folder = join(home,name), below = join(folder,"below");
            mkdirSync(below);
            for (const cwd of [folder,below]) expect(await codes(cwd),cwd).toEqual([128,128,128]);
            await expect(openRepository(folder)).rejects.toThrow("다른 컴퓨터");
        }
    });
    it("goes on beside a working copy on another computer, and never looks for that one", async () => {
        const main = join(home,"app"), tree = join(home,"tree"), far = join(home,"nas","far"), common = join(main,".git"), more = join(home,"more");
        made(main,tree);
        for (const [path,branch] of [[far,"far"],[more,"more"]]) git(main,"worktree","add","-q","-b",branch,path);
        git(main,"worktree","lock","--reason","on a disk",tree);
        git(more,"checkout","-q","--detach");
        const list = ["worktree","list","--porcelain","-z"] as const, real = spawnSync("git",[...list],{cwd:main,encoding:"utf8"}).stdout.split("\0\0").sort();
        for (const cwd of [main,tree]) {
            expect(await codes(cwd)).toEqual([0,0,0]);
            // The same words as Git's, and a mark at the one that nobody looked for.
            for (const text of [(await ask(list,{cwd})).out.toString(),hostGit("git",[...list],{cwd,encoding:"utf8"}).stdout])
                expect(text.split("\0\0").map(block => block.replace("\0away","")).sort()).toEqual(real);
            expect(listWorktrees({cwd})!.map(w => resolve(w.path)).sort()).toEqual([main,more,tree]);
        }
        const repo = await openRepository(main);
        git(main,"pack-refs","--all");
        expect((await worktrees(repo)).find(w => w.path === far)).toMatchObject({away:true,elsewhere:true,missing:false,branch:"refs/heads/far",head:expect.stringMatching(/^[0-9a-f]{40}$/)});
        expect(await nativeGit.worktrees(common)).toContainEqual({path:far,branch:"far",away:true});
        expect((await change(main,["config","--get","gc.auto"],{closed:main as Closed})).output).toBe("0");
        git(main,"config","core.bare","true");
        expect(hostGit("git",[...list],{cwd:main,encoding:"utf8"}).stdout.split("\0\0")).toContain("worktree " + slashes(main) + "\0bare");
        expect(spawnSync("git",[...list],{cwd:main,encoding:"utf8"}).stdout.split("\0\0")).toContain("worktree " + slashes(main) + "\0bare");
        git(main,"config","core.bare","false");
        // Git would look for every copy with these.
        const refused = async (...args: Parameters<typeof ask>[0]) => (await change(main,args,{closed:main as Closed})).output;
        expect(await refused("worktree","add",join(home,"new"))).toContain("another computer");
        expect(await refused("worktree","remove",far)).toContain("another computer");
        expect(hostGit("git",["--git-dir",common,"worktree","repair"],{cwd:tmpdir(),encoding:"utf8"}).stderr).toContain("another computer");
        await nativeGit.removeWorktree(common,more,false);
        expect([existsSync(more),existsSync(far)]).toEqual([false,true]);
        // Two paths with the same end: Git would have to look.
        writeFileSync(join(common,"worktrees/far/gitdir"),join(home,"nas",relative(parse(tree).root,tree),".git"));
        expect(await refused("worktree","unlock",tree)).toContain("another computer");
    });
});
