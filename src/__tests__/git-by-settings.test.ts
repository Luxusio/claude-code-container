import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPlaces } from "../git/adapters/settings.js";
import type { Conflict, References } from "../git/domain/model.js";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

let box: GitSandbox, f: ReturnType<GitSandbox["feature"]>;
beforeEach(() => { box = gitSandbox(); f = box.feature(); });
afterEach(() => { vi.restoreAllMocks(); box.close(); });

const save = (name: string, content: string, message = name) => { box.put(name,content); box.git("add",name); box.git("commit","-qm",message); return box.git("rev-parse","HEAD"); };
const inside = (folder: string, ...args: string[]) => execFileSync("git",args,{cwd:folder,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trimEnd();
const conflicting = (...args: string[]) => { try { box.git(...args); } catch { return; } throw new Error("No conflict"); };
/** Both sides change `a`. */
function both() {
    save("a","1\n");
    box.git("switch","-qc","side"); save("a","side\n");
    box.git("switch","-q","main"); save("a","main\n");
}

describe("a conflict on a disk that knows less than Git", () => {
    const mode = () => box.git("ls-files","--stage","a").split(" ")[0];
    it.each(["ours","theirs","content","file"] as const)("stays executable with %s", async choice => {
        box.git("config","core.fileMode","false");
        save("a","1\n"); box.git("update-index","--chmod=+x","a"); box.git("commit","-qm","x");
        box.git("switch","-qc","side"); save("a","side\n");
        box.git("switch","-q","main"); save("a","main\n");
        conflicting("merge","side");
        const [row] = await f.rows("a");
        if (choice === "file") box.put("a","both\n");
        await f.go({kind:"resolve",file:row.id,choice,...(choice === "content" ? {content:"both\n"} : {})} as never);
        expect([mode(),box.git("show",":a")]).toEqual(["100755",choice === "ours" ? "main" : choice === "theirs" ? "side" : "both"]);
    });
    it("takes the bit that only one side has set", async () => {
        box.git("config","core.fileMode","false");
        both();
        box.git("switch","-q","side"); box.git("update-index","--chmod=+x","a"); box.git("commit","-qm","x"); box.git("switch","-q","main");
        conflicting("merge","side");
        await f.go({kind:"resolve",file:(await f.rows("a"))[0].id,choice:"content",content:"both\n"});
        expect(mode()).toBe("100755");
    });
    it("stays a link", async () => {
        box.git("config","core.symlinks","false");
        const link = (to: string) => {
            box.put("a",to);
            box.git("update-index","--add","--cacheinfo","120000," + box.git("hash-object","-w","a") + ",a"); box.git("commit","-qm",to);
        };
        link("one"); box.git("switch","-qc","side"); link("two");
        box.git("switch","-q","main"); link("three");
        conflicting("merge","side");
        await f.go({kind:"resolve",file:(await f.rows("a"))[0].id,choice:"theirs"});
        expect([mode(),box.git("show",":a")]).toEqual(["120000","two"]);
    });
    it.skipIf(process.platform === "win32")("follows the disk where that knows it", async () => {
        both(); conflicting("merge","side");
        box.put("a","both\n"); execFileSync("chmod",["+x",join(box.root,"a")]);
        await f.go({kind:"resolve",file:(await f.rows("a"))[0].id,choice:"file"});
        expect(mode()).toBe("100755");
    });
});

it("knows the length that a project gives the marks of a conflict", async () => {
    save(".gitattributes","a conflict-marker-size=12\n");
    both(); conflicting("merge","side");
    const [row] = await f.rows("a"), resolve = {kind:"resolve" as const,file:row.id};
    const {markers,result} = await f.api<Conflict>("gitConflict",{id:row.id});
    expect([markers,result.text!.startsWith("<".repeat(12) + " HEAD\n")]).toEqual([12,true]);
    expect((await f.preview({...resolve,choice:"file"})).confirm?.field).toBe("markers");
    expect((await f.preview({...resolve,choice:"content",content:result.text!})).confirm?.field).toBe("markers");
    // Such a line is text of the file.
    expect((await f.preview({...resolve,choice:"content",content:"<<<<<<< text\n"})).confirm).toBeUndefined();
});

it("shows every branch of the user beside thousands of newer ones", async () => {
    const old = save("a","1\n");
    box.git("branch","mine");
    const later = box.git("commit-tree",old + "^{tree}","-p",old,"-m","later");
    execFileSync("git",["update-ref","--stdin"],{cwd:box.root,input:Array.from({length:3001},(_,i) => `create refs/remotes/origin/b${i} ${later}\n`).join("")});
    const refs = await f.api<References>("gitReferences");
    expect([refs.branches.map(b => b.name).sort(),refs.remotes.length,refs.truncated]).toEqual([["main","mine"],3000,true]);
});

it("refuses a stash of a deleted folder whose name an announced file has now", async () => {
    save("x/a","1\n");
    box.git("rm","-rq","x"); box.put("x","1\n"); box.git("add","-N","x");
    const [row] = await f.rows("x/a","staged");
    expect((await f.preview({kind:"stash",message:"",untracked:false,files:[row.id]})).blocked?.code).toBe("overlap");
    expect(box.git("ls-files")).toBe("x");
});

it("removes the settings that an ended server with the number of this one left behind", () => {
    const old = join(box.home,`ccc-git-view-${process.pid}-old`), present = join(box.home,`ccc-git-view-${process.pid}-now`);
    for (const folder of [old,present]) mkdirSync(folder);
    utimesSync(old,1,1);
    clearPlaces(box.home);
    expect([existsSync(old),existsSync(present)]).toEqual([false,true]);
});

describe("a submodule", () => {
    let library: string;
    const next = (content: string) => { writeFileSync(join(library,"page"),content); inside(library,"add","page"); inside(library,"commit","-qm",content.trim()); return inside(library,"rev-parse","HEAD"); };
    beforeEach(() => {
        library = join(box.home,"library");
        mkdirSync(library); inside(library,"init","-q"); next("1\n");
        box.git("submodule","--quiet","add",library,"sub"); box.git("commit","-qm","sub");
    });
    const behind = async () => (await f.rows("sub","unstaged")).map(row => !!row.behind);
    it("that a colleague has updated is no work of the user", async () => {
        const sub = join(box.root,"sub"), before = inside(sub,"rev-parse","HEAD"), after = next("2\n");
        box.git("switch","-qc","side"); box.git("update-index","--cacheinfo","160000," + after + ",sub"); box.git("commit","-qm","update"); box.git("switch","-q","main");
        await f.go({kind:"merge",source:"refs/heads/side",mode:"ff-only"});
        // The new commit is not even in there.
        expect(await behind()).toEqual([true]);
        inside(sub,"fetch","-q");
        expect(await behind()).toEqual([true]);
        // The user can still choose it.
        await f.stage(await f.rows("sub","unstaged"));
        expect(box.git("ls-files","--stage","sub").split(" ")[1]).toBe(before);
    });
    it("that waits at the update of another branch is no work of the user either", async () => {
        const sub = join(box.root,"sub");
        box.git("switch","-qc","side");
        const second = next("2\n"); inside(sub,"fetch","-q"); inside(sub,"checkout","-q",second); box.git("commit","-qam","update");
        // The other branch records a commit that the folder does not have.
        box.git("switch","-q","main"); box.git("update-index","--cacheinfo","160000," + next("3\n") + ",sub"); box.git("commit","-qm","newer");
        expect(await behind()).toEqual([true]);
    });
    it("in which the user has gone on is", async () => {
        inside(join(box.root,"sub"),"commit","-q","--allow-empty","-m","own");
        expect(await behind()).toEqual([false]);
    });
    it("in which the user has gone on is, also when the repository records an update that is not in there", async () => {
        inside(join(box.root,"sub"),"commit","-q","--allow-empty","-m","own");
        box.git("update-index","--cacheinfo","160000," + next("2\n") + ",sub"); box.git("commit","-qm","update");
        expect(await behind()).toEqual([false]);
    });
    it("that was set back from the recorded commit is, unless the repository recorded that one later", async () => {
        const sub = join(box.root,"sub"), before = inside(sub,"rev-parse","HEAD"), after = next("2\n");
        const at = (time: number, folder: string, ...args: string[]) => execFileSync("git",args,{cwd:folder,stdio:"ignore",env:{...process.env,GIT_COMMITTER_DATE:`${time} +0000`}});
        const start = Math.floor(Date.now() / 1000) + 100;
        box.git("switch","-qc","side");
        inside(sub,"fetch","-q"); at(start,sub,"checkout","-q",after);
        at(start + 10,box.root,"commit","-qam","update");
        at(start + 20,sub,"checkout","-q",before);
        expect(await behind()).toEqual([false]);
        // The folder follows the other branch, and then the first one comes back.
        at(start + 30,box.root,"switch","-q","main");
        at(start + 40,sub,"checkout","-q",after); at(start + 50,sub,"checkout","-q",before);
        at(start + 60,box.root,"switch","-q","side");
        expect(await behind()).toEqual([true]);
    });
});

describe("a push", () => {
    beforeEach(() => {
        for (const name of ["origin","fork"]) { inside(box.home,"init","-q","--bare",name + ".git"); box.git("remote","add",name,join(box.home,name + ".git")); }
        save("a","1\n");
    });
    it("goes where the user has told Git to send the branch", async () => {
        const place = async () => (await f.status()).pushRemote;
        expect(await place()).toBeUndefined();
        const before = (await f.status()).stamp;
        box.git("config","remote.pushDefault","fork");
        expect([await place(),(await f.status()).stamp === before]).toEqual(["fork",false]);
        box.git("config","branch.main.pushRemote","origin");
        expect(await place()).toBe("origin");
        // Not the name of a remote.
        box.git("config","branch.main.pushRemote",join(box.home,"fork.git"));
        expect(await place()).toBeUndefined();
    });
    it("of an automation goes where the merge request is made, also if the branch follows another remote", async () => {
        for (const name of ["origin","fork"]) box.git("push","-q",name,"main");
        const has = (name: string) => inside(join(box.home,name + ".git"),"branch","--list","job*","--format=%(refname:short)");
        const publish = () => f.services.git!.publish!(f.base.project,f.base.checkout);
        box.git("config","remote.pushDefault","fork");
        box.git("switch","-qc","job"); save("a","2\n");
        expect(await publish()).toMatchObject({branch:"job",base:"main"});
        expect([has("origin"),has("fork")]).toEqual(["job",""]);
        box.git("switch","-qc","job2"); save("a","3\n"); box.git("config","branch.job2.remote","fork");
        await publish();
        expect([has("origin"),has("fork")]).toEqual(["job\njob2",""]);
        // Without an `origin` it is the one that the branch follows.
        box.git("remote","rename","origin","other");
        box.git("switch","-qc","job3"); save("a","4\n"); box.git("config","branch.job3.remote","fork");
        await publish();
        expect([has("origin"),has("fork")]).toEqual(["job\njob2","job3"]);
    });
    it("leaves time for a sign-in, and is not ended while data flows", async () => {
        const timers = vi.spyOn(globalThis,"setTimeout"), waits = () => timers.mock.calls.map(([,time]) => time ?? 0), push = {kind:"push" as const,remote:"origin",target:"main"};
        const {ids} = await f.preview(push);
        expect(Math.max(...waits())).toBe(300000);
        timers.mockClear();
        expect(await code(f.run(push,ids))).toBe("done");
        expect(Math.max(...waits())).toBe(24 * 3600000);
    });
});

it("writes and reads messages in UTF-8, also if the settings name another encoding for the terminal", async () => {
    box.git("config","i18n.commitEncoding","euc-kr"); box.git("config","i18n.logOutputEncoding","euc-kr");
    box.put("a","1\n"); box.git("add","a");
    const {head} = await f.go({kind:"commit",message:"한글 메시지"});
    expect(box.git("cat-file","commit",head!)).toMatch(/^(?![^]*\nencoding )[^]*\n\n한글 메시지$/);
    expect((await f.preview({kind:"uncommit",commit:head!})).facts.commits?.[0].subject).toBe("한글 메시지");
});

it.each(["--merge","--apply"])("goes on with a rebase %s of the terminal in the encoding that its message is in", async way => {
    box.git("config","user.name","Kim");
    save("a","1\n"); box.git("switch","-qc","side"); save("a","side\n","한글 메시지"); save("b","1\n","다음 커밋");
    box.git("switch","-q","main"); save("a","main\n"); box.git("switch","-q","side");
    box.git("config","i18n.commitEncoding","euc-kr");
    const subjects = () => box.git("log","-2","--encoding=UTF-8","--format=%s").split("\n");
    const solve = async () => { box.put("a","both\n"); box.git("add","a"); await f.go({kind:"continue"}); };
    const start = box.git("rev-parse","HEAD");
    conflicting("rebase",way,"main"); await solve();
    expect(subjects()).toEqual(["다음 커밋","한글 메시지"]);
    // One that the panel has begun is in UTF-8.
    box.git("reset","-q","--hard",start);
    await f.go({kind:"rebase",onto:"refs/heads/main"}); await solve();
    expect(subjects()).toEqual(["다음 커밋","한글 메시지"]);
});
