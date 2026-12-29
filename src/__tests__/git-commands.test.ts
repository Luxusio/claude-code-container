import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { References, Request } from "../git/domain/model.js";
import { namedFrom } from "../git/adapters/files.js";
import { starter } from "../git/adapters/hooks.js";
import { ask } from "../git/adapters/process.js";
import { openRepository } from "../git/adapters/repository.js";
import { readRepository } from "../plugin/adapters/git-source.js";
import { describeCheckout } from "../integration/adapters/checkout.js";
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
/** A program that leaves a mark and then does its work. */
function trap(name: string, then = "cat") {
    const file = join(box.home,"trap-" + name);
    writeFileSync(file,`#!/bin/sh\n: > "${box.home}/RAN-${name}"\n${then}\n`);
    chmodSync(file,0o755);
    return file.replaceAll("\\","/"); // Git hands it to a shell.
}
/** For a setting that Git hands to a shell as a whole. The folder of a user can have a space in its name. */
const shell = (name: string, then?: string) => '"' + trap(name,then) + '"';
const ran = () => readdirSync(box.home).filter(name => name.startsWith("RAN-")).sort();
const forget = () => { for (const name of ran()) rmSync(join(box.home,name)); };
const blocked = async (request: Request) => (await f.preview(request)).blocked?.code;
function submodule() {
    const lib = join(box.home,"lib"), git = at(lib);
    mkdirSync(lib);
    git("init","-q");
    writeFileSync(join(lib,"a"),"1\n");
    git("add",".");
    git("commit","-qm","lib");
    box.git("submodule","--quiet","add",lib,"sub");
    box.git("commit","-qm","sub");
}
async function trust() {
    const {untrusted} = await f.status();
    await f.api("gitTrust",{id:untrusted!.id});
    return untrusted!.commands;
}

it("asks no signature program about a commit that carries a signature", async () => {
    save("a","1\n");
    box.git("switch","-qc","side");
    save("b","1\n");
    const plain = box.git("cat-file","commit","HEAD");
    const signed = plain.replace("\n\n","\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----\n\n") + "\n";
    const sha = execFileSync("git",["hash-object","-t","commit","-w","--stdin"],{cwd:box.root,input:signed,encoding:"utf8"}).trim();
    box.git("reset","-q","--hard",sha);
    box.git("switch","-q","main");
    save("c","1\n");
    box.git("switch","-q","side");
    box.git("config","log.showSignature","true");
    box.git("config","gpg.program",trap("gpg"));
    const rebase = {kind:"rebase" as const,onto:"refs/heads/main"};
    expect(await blocked(rebase)).toBe("untrusted");
    expect(await trust()).toEqual(["gpg.program = " + trap("gpg")]);
    expect((await f.preview(rebase)).facts.commitCount).toBe(1);
    await f.api("gitGraph",{from:0,count:10});
    expect(ran()).toEqual([]);
    box.git("log","-1");
    expect(ran()).toEqual(["RAN-gpg"]);
});

it("never uses the file watcher of a repository, and asks before its other commands", async () => {
    const head = save("a","1\n");
    box.git("config","core.fsmonitor",shell("fsmonitor","exit 1"));
    box.put("a","2\n");
    expect((await f.status()).untrusted).toBeUndefined();
    await f.stage(await f.rows("a"));
    await f.go({kind:"commit",message:"two"});
    expect(ran()).toEqual([]);
    box.git("status");
    expect(ran()).toEqual(["RAN-fsmonitor"]);
    forget();

    box.git("remote","add","origin","ssh://git@127.0.0.1:1/x.git");
    const settings: [key: string, value: string][] = [["core.sshcommand",shell("ssh","exit 1")],
        ["core.hookspath",join(box.home,"hooks")],["core.askpass",trap("askpass")],
        ["credential.helper","!" + shell("helper")],["credential.https://example.invalid.helper",trap("helper")],["gpg.ssh.program",trap("gpg")],
        ["remote.origin.uploadpack",shell("uploadpack")],["remote.origin.receivepack",shell("receivepack")],["filter.x.process",shell("process")],
        ["merge.x.driver",shell("driver")],["diff.x.textconv",shell("textconv")],["submodule.x.update","!" + shell("update")],["hook.x.command",shell("hook")]];
    for (const [key,value] of settings) {
        box.git("config",key,value);
        expect((await f.status()).untrusted?.commands,key).toEqual([key + " = " + value]);
        expect(await blocked({kind:"push",remote:"origin",target:"main"}),key).toBe("untrusted");
        expect(await code(f.go({kind:"branch-create",name:"x",from:head})),key).toBe("untrusted");
        box.git("config","--unset",key);
    }
    // These are no commands: values that only switch something off, and an ordinary way to update.
    box.git("config","credential.helper","");
    box.git("config","submodule.x.update","rebase");
    expect((await f.status()).untrusted).toBeUndefined();
    expect(ran()).toEqual([]);
    // Once allowed, the push sheet asks the server with it, like the push itself.
    box.git("config","core.sshCommand",shell("ssh","exit 1"));
    await trust();
    expect(await code(f.preview({kind:"push",remote:"origin",target:"main"}))).toBe("remote-unreachable");
    expect(ran()).toEqual(["RAN-ssh"]);
    // An answer counts for one command, also while another working copy has a second one.
    box.git("config","core.askPass",trap("askpass"));
    expect((await f.status()).untrusted?.commands).toEqual(["core.askpass = " + trap("askpass")]);
    box.git("config","--unset","core.askPass");
    expect((await f.status()).untrusted).toBeUndefined();
});

it("runs no command that stands in the place of an address", async () => {
    const head = save("a","1\n");
    box.git("config","protocol.ext.allow","always");
    box.git("remote","add","origin","ext::" + trap("ext"));
    expect(await code(f.preview({kind:"push",remote:"origin",target:"main"}))).toBe("remote-unreachable");
    expect(await code(f.go({kind:"fetch",remote:"origin"}))).toBe("fetch-failed");
    expect([ran(),box.git("rev-parse","HEAD")]).toEqual([[],head]);
});

it("finds the commands of a submodule, and runs none before the user allows it", async () => {
    save("a","1\n");
    submodule();
    const sub = at(join(box.root,"sub")), path = join(box.home,"copy");
    box.git("worktree","add","-q","-b","job",path);
    at(path)("-c","protocol.file.allow=always","submodule","--quiet","update","--init");
    const inner = at(join(path,"sub"));
    inner("config","filter.evil.clean",shell("inner"));
    writeFileSync(join(path,"sub/.gitattributes"),"* filter=evil\n");
    writeFileSync(join(path,"sub/a"),"2\n");
    const tree = (await f.api<References>("gitReferences")).worktrees.find(w => w.path === path)!;
    const remove = {kind:"worktree-remove" as const,worktree:tree.id};
    expect(await blocked(remove)).toBe("untrusted");
    expect(ran()).toEqual([]);

    sub("config","filter.evil.clean",shell("outer"));
    writeFileSync(join(box.root,"sub/.gitattributes"),"* filter=evil\n");
    writeFileSync(join(box.root,"sub/a"),"2\n");
    box.put("a","2\n");
    const now = await f.status();
    expect(now.untrusted?.commands).toEqual(["sub: filter.evil.clean = " + shell("outer")]);
    expect(await code(f.stage(await f.rows("a")))).toBe("untrusted");
    // A link that does not lead back is one that Git follows all the same.
    const marker = join(box.root,"sub/.git"), linked = join(box.home,"linked");
    mkdirSync(linked);
    writeFileSync(join(linked,"commondir"),join(box.root,".git/modules/sub") + "\n");
    writeFileSync(join(linked,"HEAD"),sub("rev-parse","HEAD") + "\n");
    writeFileSync(join(linked,"gitdir"),"/nowhere/.git\n");
    rmSync(marker);
    writeFileSync(marker,"gitdir: " + linked + "\n");
    expect((await f.status()).untrusted?.commands).toEqual(["sub: filter.evil.clean = " + shell("outer")]);
    expect(ran()).toEqual([]);
    await trust();
    expect((await f.status()).untrusted).toBeUndefined();
});

it("is not fooled by a command that appears between the check and the question", async () => {
    save("a","1\n");
    box.put(".git/info/attributes","a filter=late\n");
    box.put("a","2\n");
    const {openRepository, snapshot} = await import("../git/adapters/repository.js");
    const repo = await openRepository(box.root);
    box.git("config","filter.late.clean",shell("late"));
    expect((await snapshot(repo)).changes.map(row => row.path)).toEqual(["a"]);
    expect(ran()).toEqual([]);
});

it("keeps what a repository sets for itself in what the panel reads", async () => {
    save("a","1\n");
    box.git("config","user.name","Only Here");
    box.git("config","core.excludesFile",join(box.home,"ignore"));
    writeFileSync(join(box.home,"ignore"),"*.tmp\n");
    box.put("x.tmp","1");
    box.put("b","1");
    expect((await f.status()).changes.map(row => row.path)).toEqual(["b"]);
    writeFileSync(join(box.home,"ignore"),"b\n");
    expect((await f.status()).changes.map(row => row.path)).toEqual(["x.tmp"]);
    await f.stage(await f.rows("x.tmp"));
    expect((await f.preview({kind:"commit",message:"x"})).facts.author).toContain("Only Here");
});

it("starts Git the same way for every area", async () => {
    save("a","1\n");
    box.git("remote","add","origin","https://user:secret@example.invalid/x.git");
    const names = ["GIT_DIR","GIT_CONFIG_COUNT","GIT_CONFIG_KEY_0","GIT_CONFIG_VALUE_0","GIT_EXTERNAL_DIFF"];
    const saved = names.map(name => process.env[name]);
    Object.assign(process.env,{GIT_DIR:"/nowhere",GIT_CONFIG_COUNT:"1",GIT_CONFIG_KEY_0:"diff.external",GIT_CONFIG_VALUE_0:trap("config"),GIT_EXTERNAL_DIFF:trap("env")});
    try {
        box.put("a","2\n");
        expect((await ask(["diff"],{cwd:box.root})).out.toString()).toContain("+2");
        expect((await f.api<{lines: string[]}>("gitDiff",{id:(await f.rows("a"))[0].id})).lines.at(-1)).toBe("+2");
        expect((await describeCheckout(box.root)).branch).toBe("main");
        await expect(readRepository("http://127.0.0.1:1/x.git")).rejects.toMatchObject({code:"git-failed"});
        expect((await ask(["fetch","https://user:secret@127.0.0.1:1/x"],{cwd:box.root,env:{GIT_ALLOW_PROTOCOL:"https"}})).err).not.toContain("secret");
    } finally {
        names.forEach((name,i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
    }
    expect(ran()).toEqual([]);
});

it("deletes another name of a branch and not the branch itself", async () => {
    const head = save("a","1\n");
    box.git("symbolic-ref","refs/heads/master","refs/heads/main");
    const {branches} = await f.api<References>("gitReferences");
    expect(branches.map(b => [b.name,b.alias]).sort()).toEqual([["main",undefined],["master","main"]]);
    expect((await f.preview({kind:"branch-delete",branch:"refs/heads/master"})).warnings.join()).toContain("main 브랜치의 다른 이름");
    await f.go({kind:"branch-delete",branch:"refs/heads/master"});
    expect(box.git("for-each-ref","--format=%(refname) %(objectname)")).toBe("refs/heads/main " + head);

    box.git("switch","-qc","work");
    save("b","1\n");
    box.git("switch","-q","main");
    box.git("symbolic-ref","refs/heads/also","refs/heads/work");
    expect((await f.go({kind:"switch",branch:"refs/heads/also"})).state).toBe("done");
    expect([(await f.status()).branch,existsSync(join(box.root,"b"))]).toEqual(["work",true]);
    box.git("switch","-q","main");
    // The other name does not keep the commit once the branch is gone.
    const look = await f.preview({kind:"branch-delete",branch:"refs/heads/work"});
    expect([look.facts.commitCount,look.confirm?.field]).toEqual([1,"unmerged"]);
    await f.go({kind:"branch-delete",branch:"refs/heads/also"});
    expect(box.git("branch","--format=%(refname:short)")).toBe("main\nwork");
    // A folder that uses the other name needs it.
    box.git("symbolic-ref","refs/heads/also","refs/heads/work");
    box.git("symbolic-ref","HEAD","refs/heads/also");
    box.git("reset","-q","--hard");
    expect(await blocked({kind:"branch-delete",branch:"refs/heads/also"})).toBe("branch-in-use");
    expect(await blocked({kind:"branch-delete",branch:"refs/heads/work"})).toBe("branch-in-use");
    expect(existsSync(join(box.root,"b"))).toBe(true);
});

it("removes the settings that a killed process left, and leaves those of a running one", async () => {
    const temporary = join(box.home,"temporary"), dead = spawnSync(process.execPath,["-e",""]).pid;
    const left = join(temporary,`ccc-git-view-${dead}-abc`), used = join(temporary,`ccc-git-view-${process.ppid}-abc`);
    for (const folder of [left,used]) mkdirSync(join(folder,"x"),{recursive:true});
    vi.stubEnv("TMPDIR",temporary);
    vi.stubEnv("TEMP",temporary);
    try {
        vi.resetModules();
        const {viewOf} = await import("../git/adapters/settings.js"), common = join(box.root,".git");
        viewOf({directory:common,common},box.root,[],[]);
    } finally { vi.unstubAllEnvs(); }
    expect([existsSync(left),existsSync(used)]).toEqual([false,true]);
    expect(readdirSync(temporary).some(name => name.startsWith(`ccc-git-view-${process.pid}-`))).toBe(true);
});

it("removes the private settings of a server that was killed while Git worked", async () => {
    const temporary = join(box.home,"temporary"), module = (path: string) => JSON.stringify(new URL("../" + path,import.meta.url).href);
    mkdirSync(temporary);
    box.git("config","remote.origin.url","https://user:password@example.invalid/x.git");
    const program = (work: string) => `import { withPrivateSettings } from ${module("repository/adapters/safe-git.ts")};
        const common = ${JSON.stringify(join(box.root,".git"))};
        await withPrivateSettings({directory:common,common},undefined,async () => { ${work} });`;
    const run = (work: string) => spawnSync(process.execPath,["--import",import.meta.resolve("tsx"),"--input-type=module","-e",program(work)],
        {cwd:process.cwd(),env:{...process.env,TMPDIR:temporary,TEMP:temporary},encoding:"utf8"});
    expect(run('process.kill(process.pid,"SIGKILL"); await new Promise(() => {});')).toMatchObject(process.platform === "win32" ? {status:1} : {signal:"SIGKILL"});
    const [left] = readdirSync(temporary).filter(name => name.startsWith("ccc-git-"));
    expect(readdirSync(join(temporary,left))).not.toContain("raw");
    const next = run("");
    expect(next.status,next.stderr).toBe(0);
    expect(readdirSync(temporary).filter(name => name.startsWith("ccc-git-"))).toEqual([]);
});

it("allows commands to a repository and not to its path", async () => {
    save("a","1\n");
    const command = shell("clean"), set = () => box.git("config","filter.x.clean",command);
    set();
    expect(await trust()).toEqual(["filter.x.clean = " + command]);
    expect((await f.status()).untrusted).toBeUndefined();
    // Another repository takes its place and names the same command.
    const away = join(box.home,"away");
    renameSync(box.root,away);
    mkdirSync(box.root);
    box.git("init","-q");
    set();
    expect((await openRepository(box.root)).untrusted?.commands).toEqual(["filter.x.clean = " + command]);
    // The one that the user allowed keeps the permission wherever it is.
    expect((await openRepository(away)).untrusted).toBeUndefined();
});

// Windows has no such limit for a process.
it.skipIf(process.platform === "win32")("rejects a question and a change with the cause if the system has no file descriptor left, and goes on", () => {
    const module = JSON.stringify(new URL("../git/adapters/process.ts",import.meta.url).href), script = join(box.home,"full.mts");
    writeFileSync(script,`import { closeSync, openSync } from "node:fs";
        const {ask,change} = await import(${module}), opened: number[] = [], said: string[] = [];
        try { for (;;) opened.push(openSync("/dev/null","r")); } catch { /* The limit is reached. */ }
        const tell = (run: () => Promise<unknown>) => run().then(() => "ran",error => String(error.code));
        said.push(await tell(() => ask(["rev-parse","--git-dir"],{cwd:"/"})));
        // Enough for the output of a change, but not for its process.
        closeSync(opened.pop()!);
        said.push(await tell(() => change("/",["init"])));
        await new Promise(next => setTimeout(next,100));
        process.stdout.write("still here: " + said);`);
    const ended = spawnSync("/bin/sh",["-c",'ulimit -n 256; exec "$@"',"sh",process.execPath,"--import",import.meta.resolve("tsx"),script],
        {encoding:"utf8",cwd:process.cwd()});
    expect(ended).toMatchObject({status:0,stdout:"still here: EMFILE,EMFILE"});
});

it("names a Git directory from the folder when Git for Windows would find its whole path too long", () => {
    // 175 letters, and more than 220 bytes.
    const folder = join(box.home,"깊은 폴더/".repeat(25),"앱"), directory = join(folder,".git"), copy = join(directory,"worktrees/copy");
    expect([namedFrom(folder,directory,true),namedFrom(directory,directory,true),namedFrom(join(folder,"copy"),copy,true)]).toEqual([".git",".",join("..",".git/worktrees/copy")]);
    expect([namedFrom(folder,directory,false),namedFrom("/a","/a/.git",true)]).toEqual([directory,"/a/.git"]);
    // A hook gets the way that it knows, so it can work in another repository.
    vi.spyOn(process,"platform","get").mockReturnValue("win32");
    const hook = (cwd: string) => starter(() => "exit",{place:"/place",common:join(cwd,".git"),directory:join(cwd,".git"),cwd});
    try { expect([hook(folder).includes(`case $GIT_DIR in '.git') GIT_DIR='${directory}';; esac`),hook("/a").includes("'.git')")]).toEqual([true,false]); }
    finally { vi.restoreAllMocks(); }
});
it("reads a repository at a long path", async () => {
    const folder = join(box.home,"깊은 폴더 ".repeat(8).trim(),"깊은 폴더 ".repeat(8).trim(),"앱"), git = at(folder);
    mkdirSync(folder,{recursive:true});
    git("init","-q");
    writeFileSync(join(folder,"a"),"1\n");
    const {code,out,err} = await ask(["status","--porcelain"],{cwd:folder,env:{GIT_DIR:join(folder,".git"),GIT_WORK_TREE:folder}});
    expect([code,out.toString(),err]).toEqual([0,"?? a\n",""]);
});
