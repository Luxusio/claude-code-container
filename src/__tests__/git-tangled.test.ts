import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Conflict } from "../git/domain/model.js";
import { settle } from "../git/adapters/plan.js";
import { openRepository } from "../git/adapters/repository.js";
import { ConflictView, type Resolution } from "../../web/git/conflict.js";
import { Message } from "../../web/git/message.js";
import { gitSandbox, type GitSandbox } from "./helpers/git-repository.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

let box: GitSandbox, f: ReturnType<GitSandbox["feature"]>;
beforeEach(() => { box = gitSandbox(); f = box.feature(); });
afterEach(() => { vi.unstubAllGlobals(); box.close(); });
const save = (name: string, content: string, message = name) => { box.put(name,content); box.git("add","-A"); box.git("commit","-qm",message); return box.git("rev-parse","HEAD"); };
const at = (folder: string, ...args: string[]) => execFileSync("git",args,{cwd:folder,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trimEnd();
const failure = (task: Promise<unknown>) => task.then(() => undefined,(error: {code: string; message: string}) => error);

it("says what to do about the lock that a killed Git left behind, and nothing of it when there is none",async () => {
    save("a","1\n"); box.git("branch","other"); box.put("a","2\n");
    const locks = [[join(box.root,".git/index.lock"),async () => f.stage(await f.rows("a"))],
        [join(box.root,".git/index.lock"),() => f.go({kind:"stash",message:"",untracked:true})],
        [join(box.root,".git/refs/heads/new.lock"),() => f.go({kind:"branch-create",name:"new",from:box.git("rev-parse","HEAD")})]] as const;
    for (const [lock,act] of locks) {
        writeFileSync(lock,"");
        const {message} = (await failure(act()))!;
        rmSync(lock);
        expect(message).toContain("지우고 다시 시도하세요: ");
        expect(message.replaceAll("\\","/")).toContain("/app/" + lock.slice(lock.indexOf(".git")).replaceAll("\\","/"));
    }
    box.hook("pre-commit","exit 1\n"); await f.stage(await f.rows("a"));
    expect((await failure(f.go({kind:"commit",message:"x"})))?.message).not.toContain("잠금 파일");
});

/** Newer versions of Git end before they note a merge whose index they cannot write, so nothing of it is left to be told apart. */
const notesFirst = (() => {
    const box = gitSandbox(), save = (name: string) => { box.put(name,name); box.git("add","-A"); box.git("commit","-qm",name); };
    try {
        save("a"); box.git("switch","-qc","side"); save("b"); box.git("switch","-q","-"); save("c");
        writeFileSync(join(box.root,".git/index.lock"),"");
        try { box.git("merge","--no-edit","side"); } catch { /* it has to fail */ }
        return existsSync(join(box.root,".git/MERGE_HEAD"));
    } finally { box.close(); }
})();
describe("a merge while another Git has the index",() => {
    const merge = {kind:"merge",source:"refs/heads/side",mode:"ff"} as const, lock = () => join(box.root,".git/index.lock");
    beforeEach(() => { save("a","1\n"); box.git("switch","-qc","side"); save("b","2\n"); box.git("switch","-q","main"); save("c","3\n"); });
    it("is ended with the lock named, instead of being committed later without the other side",async () => {
        const head = box.git("rev-parse","HEAD");
        writeFileSync(lock(),"");
        const {code,message} = (await failure(f.go(merge)))!;
        rmSync(lock());
        expect(code).toBe("git-refused");
        expect(message.replaceAll("\\","/")).toMatch(/지우고 다시 시도하세요: .*\/app\/\.git\/index\.lock$/);
        const now = await f.status();
        expect([now.operation,now.head,now.changes]).toEqual([undefined,head,[]]);
        expect((await f.go(merge)).state).toBe("done");
        expect(box.git("show","HEAD:b")).toBe("2");
    });
    /** Another Git that has the index and ends as soon as the merge has been noted. It leaves these files of the repository as they are now, and `then` takes them away first. */
    async function another(files: string[], then: () => void) {
        const kept = files.map((name,i) => [join(box.home,"kept-" + i),join(box.root,name)]);
        for (const [at,from] of kept) copyFileSync(from,at);
        then();
        writeFileSync(lock(),"");
        const other = spawn(process.execPath,["-e",`const fs = require("node:fs"), [mark,lock,...files] = process.argv.slice(1);
            const wait = setInterval(() => { if (!fs.existsSync(mark)) return; clearInterval(wait); while (files.length) fs.copyFileSync(files.shift(),files.shift()); fs.rmSync(lock); },1); setTimeout(() => process.exit(1),20000).unref(); console.log("ready");`,
        join(box.root,".git/MERGE_MODE"),lock(),...kept.flat()]), ended = new Promise(done => other.once("exit",done));
        await new Promise(done => other.stdout.once("data",done));
        return {ended};
    }
    const left = async () => { const now = await f.status(); return [now.operation?.kind,now.changes.map(row => [row.path,row.layer])]; };
    it.runIf(notesFirst)("is also ended when that Git has staged something and is gone by the time Git answers",async () => {
        box.put("new","4\n");
        const {ids} = await f.preview(merge);
        box.git("add","new");
        const {ended} = await another([".git/index"],() => box.git("reset","-q"));
        const failed = await failure(f.run(merge,ids));
        expect(await ended).toBe(0);
        expect(failed?.code).toBe("git-refused");
        expect(await left()).toEqual([undefined,[["new","staged"]]]);
    });
    /** A stash of `text` in a, which has other text by now. */
    const stashed = (text: string) => { box.put("a",text); box.git("stash","-q"); save("a","main\n"); };
    it.runIf(notesFirst)("is ended when that Git has left conflicts of its own, which stay",async () => {
        stashed("stashed\n");
        const {ids} = await f.preview(merge), head = box.git("rev-parse","HEAD");
        expect(() => box.git("stash","pop")).toThrow();
        const unmerged = box.git("ls-files","-u"), text = box.get("a");
        const {ended} = await another([".git/index","a"],() => box.git("reset","-q","--hard"));
        const failed = await failure(f.run(merge,ids));
        expect(await ended).toBe(0);
        expect(failed).toMatchObject({code:"git-refused",message:expect.stringContaining("달라진 파일: a")});
        expect(await left()).toEqual([undefined,[["a","conflict"]]]);
        expect([box.git("ls-files","-u"),box.get("a"),box.git("rev-parse","HEAD")]).toEqual([unmerged,text,head]);
    });
    it.runIf(notesFirst)("is ended when these are the same conflicts, but the rest of the other side is missing",async () => {
        box.git("switch","-q","side"); save("a","same\n"); box.git("switch","-q","main"); stashed("same\n");
        const {ids} = await f.preview(merge);
        expect(() => box.git("stash","pop")).toThrow();
        const {ended} = await another([".git/index","a"],() => box.git("reset","-q","--hard"));
        expect((await failure(f.run(merge,ids)))?.code).toBe("git-refused");
        expect(await ended).toBe(0);
        expect(await left()).toEqual([undefined,[["a","conflict"]]]);
    });
    it.runIf(notesFirst)("leaves the other Git its cherry-pick, with the message",async () => {
        box.git("switch","-qc","third","HEAD~1"); save("a","third\n","the third"); box.git("switch","-q","main"); save("a","main\n");
        const {ids} = await f.preview(merge);
        expect(() => box.git("cherry-pick","third")).toThrow();
        const {ended} = await another([".git/index","a",".git/CHERRY_PICK_HEAD",".git/MERGE_MSG"],() => box.git("cherry-pick","--abort"));
        expect((await failure(f.run(merge,ids)))?.code).toBe("git-refused");
        expect(await ended).toBe(0);
        expect(await left()).toEqual(["cherry-pick",[["a","conflict"]]]);
        expect(box.get(".git/MERGE_MSG")).toContain("the third");
    });
    it("goes on with one that was applied, although a merge driver prints that the index could not be written",async () => {
        box.git("switch","-q","side"); save("a","side\n"); box.git("switch","-q","main"); save("a","main\n");
        const driver = join(box.home,"driver"); writeFileSync(driver,"echo 'error: Unable to write index.' >&2\nexit 1\n");
        box.git("config","--global","merge.loud.driver",`sh '${driver.replaceAll("\\","/")}'`); save(".gitattributes","a merge=loud\n");
        expect((await f.go(merge)).state).toBe("conflict");
        expect(await left()).toEqual(["merge",expect.arrayContaining([["a","conflict"],["b","staged"]])]);
    });
    it("goes on if rerere has solved everything with the own side, which leaves the stage as it was",async () => {
        box.git("config","rerere.enabled","true"); box.git("config","rerere.autoupdate","true");
        box.git("switch","-q","side"); save("a","side\n"); box.git("switch","-q","main"); save("a","main\n");
        expect(() => box.git("merge","side")).toThrow();
        save("a","main\n","solved"); box.git("reset","-q","--hard","HEAD~1");
        expect((await failure(f.go(merge)))?.code).toBe("stopped");
        expect((await f.status()).operation?.kind).toBe("merge");
        expect((await f.go({kind:"continue"})).state).toBe("done");
        expect([box.git("show","HEAD:b"),box.git("show","HEAD:a"),box.git("rev-parse","HEAD^2")]).toEqual(["2","main",box.git("rev-parse","side")]);
    });
    it("goes on after a hook has refused one that brings nothing new, whatever the hook prints",async () => {
        save("b","2\n","same");
        box.hook("pre-merge-commit","echo 'error: Unable to write index.'\nexit 1\n");
        expect((await failure(f.go(merge)))?.code).toBe("stopped");
        expect((await f.status()).operation?.kind).toBe("merge");
    });
    // The others refuse before they note anything.
    it("leaves nothing begun of the other ways to bring in commits",async () => {
        const head = box.git("rev-parse","HEAD"), side = box.git("rev-parse","side");
        for (const request of [{kind:"cherry-pick",commit:side},{kind:"revert",commit:head},{kind:"rebase",onto:"refs/heads/side"}] as const) {
            writeFileSync(lock(),"");
            const {message} = (await failure(f.go(request)))!;
            rmSync(lock());
            expect(message,request.kind).toContain("index.lock");
            expect([(await f.status()).operation,box.git("rev-parse","HEAD"),box.git("status","--porcelain")],request.kind).toEqual([undefined,head,""]);
        }
        box.put("a","9\n"); box.git("stash","-q");
        writeFileSync(lock(),"");
        expect((await failure(f.go({kind:"stash-apply",stash:box.git("rev-parse","stash@{0}"),drop:true})))?.message).toContain("index.lock");
        expect(box.git("stash","list")).not.toBe("");
    });
});
it("does not take the conflicts of another Git for those of a change that Git refused",async () => {
    save("a","1\n"); box.put("a","2\n"); box.git("stash","-q"); save("a","3\n");
    expect(() => box.git("stash","pop")).toThrow();
    const repo = await openRepository(box.root), written = (code: number) => ({code,output:"",timedOut:false,cancelled:false});
    expect(await failure(settle(repo,written(128)))).toMatchObject({code:"git-refused"});
    // Git itself puts edits back that it had set aside.
    expect((await settle(repo,written(0))).state).toBe("conflict");
});
it("advises to delete only a lock of this repository, whatever a hook prints",async () => {
    save("a","1\n"); box.put("a","2\n"); box.put("yarn.lock","mine\n"); await f.stage(await f.rows("a"));
    const say = (path: string) => `echo "fatal: Unable to create '${path.replaceAll("\\","/")}': File exists." >&2\n`, own = join(box.root,".git/index.lock"), other = say(join(box.root,"yarn.lock"));
    box.hook("pre-commit",other + "exit 1\n");
    expect((await failure(f.go({kind:"commit",message:"x"})))?.message).not.toMatch(/yarn\.lock|잠금 파일/);
    box.hook("pre-commit",other + say(own) + "touch .git/index.lock\nexit 1\n");
    const {message} = (await failure(f.go({kind:"commit",message:"x"})))!;
    expect(message.replaceAll("\\","/")).toMatch(/\/app\/\.git\/index\.lock$/);
});

describe("a merge that Git began with the edits set aside",() => {
    /** `git merge --autostash` with a conflict in f, which is solved. `mine`: the edit that was set aside. */
    async function solved(mine: string) {
        save("f","base\n"); save("a","1\n"); box.git("switch","-qc","side"); save("f","side\n"); save("a","side\n");
        box.git("switch","-q","main"); save("f","main\n");
        box.put(mine,"mine\n"); box.git("add",mine);
        expect(() => box.git("merge","--autostash","side")).toThrow();
        const [row] = await f.rows("f","conflict");
        await f.run({kind:"resolve",file:row.id,choice:"theirs"},{[row.id]:row.seen});
        return f.go({kind:"commit",message:"both"});
    }
    it("shows the conflict of these edits after its commit",async () => {
        const outcome = await solved("a");
        expect(outcome).toMatchObject({state:"conflict",note:expect.stringContaining("stash에도 남아 있습니다")});
        expect((await f.status()).changes.map(r => [r.path,r.layer])).toEqual([["a","conflict"]]);
        expect([box.git("log","-1","--format=%s"),box.git("stash","list").split("\n").length]).toEqual(["both",1]);
    });
    it("stages a new file among them again",async () => {
        expect((await solved("new")).state).toBe("done");
        expect((await f.status()).changes.map(r => [r.path,r.layer])).toEqual([["new","staged"]]);
    });
});

describe("a clone of only the newest commits",() => {
    beforeEach(() => {
        const source = join(box.home,"source");
        mkdirSync(source); at(source,"init","-q");
        const commit = (name: string, text: string) => { writeFileSync(join(source,name),text); at(source,"add","-A"); at(source,"commit","-qm",name + " " + text); };
        commit("a","1"); at(source,"branch","side"); commit("a","2"); commit("a","3"); at(source,"switch","-q","side"); commit("b","1"); at(source,"switch","-q","main");
        rmSync(box.root,{recursive:true}); at(box.home,"clone","-q","--depth","2","--no-single-branch","file://" + source,box.root);
        // The side has only its last commit here.
        box.git("fetch","-q","--depth","1","origin","side"); f = box.feature();
    });
    const oldest = () => box.git("rev-list","--max-parents=0","main");
    it("is told how to get the rest, instead of a command that would delete every file",async () => {
        for (const request of [{kind:"revert",commit:oldest()},{kind:"cherry-pick",commit:oldest()},{kind:"merge",source:"refs/remotes/origin/side",mode:"ff"},{kind:"rebase",onto:"refs/remotes/origin/side"}] as const) {
            const {blocked} = await f.preview(request);
            expect(blocked?.message,request.kind).toContain("git fetch --unshallow");
            expect(blocked?.message,request.kind).not.toContain("git revert");
        }
    });
    it("can do all of that once it has the rest",async () => {
        const last = oldest();
        box.git("fetch","-q","--unshallow","origin","+refs/heads/*:refs/remotes/origin/*");
        expect((await f.preview({kind:"revert",commit:last})).blocked).toBeUndefined();
        expect((await f.go({kind:"merge",source:"refs/remotes/origin/side",mode:"ff"})).state).toBe("done");
    });
});
it("says how to merge a history that began apart",async () => {
    save("a","1\n"); box.git("switch","-q","--orphan","apart"); save("b","1\n"); box.git("switch","-q","main");
    expect((await f.preview({kind:"merge",source:"refs/heads/apart",mode:"ff"})).blocked?.message).toContain("--allow-unrelated-histories");
});

it("does not call a branch up to date that is gone from the remote",async () => {
    const bare = join(box.home,"bare.git"), fetch = (branch?: string) => f.go({kind:"fetch",remote:"origin",...(branch ? {branch} : {})});
    mkdirSync(bare); at(bare,"init","-q","--bare"); box.git("remote","add","origin",bare);
    save("a","1\n"); box.git("push","-qu","origin","main"); box.git("switch","-qc","일/감"); box.git("push","-qu","origin","일/감");
    expect((await fetch("일/감")).state).toBe("done");
    at(bare,"branch","-D","일/감");
    expect(await failure(fetch("일/감"))).toMatchObject({code:"missing",message:expect.stringContaining("일/감 브랜치가 없어")});
    // Everything else was read, and the last known place of the branch stays.
    expect((await fetch()).state).toBe("done");
    expect(box.git("rev-parse","origin/일/감")).toBe(box.git("rev-parse","HEAD"));
});

it("finds a branch that the settings of the remote give another name here",async () => {
    const bare = join(box.home,"bare.git"), pull = () => f.go({kind:"fetch",remote:"origin",branch:"team/main"});
    mkdirSync(bare); at(bare,"init","-q","--bare"); box.git("remote","add","origin",bare);
    save("a","1\n"); box.git("push","-q","origin","main");
    box.git("config","remote.origin.fetch","+refs/heads/*:refs/remotes/origin/team/*"); box.git("fetch","-q"); box.git("branch","-q","-u","origin/team/main");
    expect((await f.status()).upstream).toBe("origin/team/main");
    expect((await pull()).state).toBe("done");
    at(bare,"update-ref","-d","refs/heads/main");
    expect(await failure(pull())).toMatchObject({code:"missing",message:expect.stringContaining("origin에 main 브랜치가 없어")});
});

describe("the view of a conflict",() => {
    it("names the two commits of a submodule",async () => {
        const lib = join(box.home,"lib"), inner = join(box.root,"lib");
        mkdirSync(lib); at(lib,"init","-q"); at(lib,"commit","-q","--allow-empty","-m","1");
        save("a","1\n"); box.git("submodule","--quiet","add",lib,"lib"); box.git("commit","-qm","lib");
        const step = (name: string) => { at(inner,"commit","-q","--allow-empty","-m",name); box.git("commit","-qam",name); return at(inner,"rev-parse","--short=8","HEAD"); };
        at(inner,"switch","-qc","side"); box.git("switch","-qc","side"); const theirs = step("side");
        at(inner,"switch","-q","main"); box.git("switch","-q","main"); const ours = step("ours");
        expect((await f.go({kind:"merge",source:"refs/heads/side",mode:"ff"})).state).toBe("conflict");
        const [row] = await f.rows("lib","conflict"), data = await f.api<Conflict>("gitConflict",{id:row.id});
        expect([data.ours.text,data.theirs.text]).toEqual([`서브모듈 커밋 ${ours}\n`,`서브모듈 커밋 ${theirs}\n`]);
        expect(data.result.editable).toBe(false);
    });
    it("makes no empty file of one that both sides renamed",async () => {
        save("old","1\n2\n3\n"); box.git("switch","-qc","side"); box.git("mv","old","theirs"); box.git("commit","-qm","side");
        box.git("switch","-q","main"); box.git("mv","old","ours"); box.git("commit","-qm","ours");
        await f.go({kind:"merge",source:"refs/heads/side",mode:"ff"});
        const [row] = await f.rows("old","conflict"), data = await f.api<Conflict>("gitConflict",{id:row.id}), asked: Resolution[] = [];
        standInPage();
        const root = document.createElement("div"), view = new ConflictView(root,async (_,how) => { asked.push(how); },() => undefined);
        view.show(data);
        inPage(inPage(root).all.find(node => node.tag === "button" && node.textContent.includes("이 내용으로 해결")) as never).press();
        await vi.waitFor(() => expect(asked).toEqual([{choice:"file"}]));
        await f.run({kind:"resolve",file:row.id,...asked[0]},{[row.id]:row.seen});
        expect([existsSync(join(box.root,"old")),box.git("ls-files","old")]).toEqual([false,""]);
    });
});

it("takes back the refusal of an action once it went well, but not what is still so",() => {
    standInPage();
    const message = new Message({} as never,() => undefined);
    message.fail(new Error("refused"));
    message.refusal()();
    expect(message.root.hidden).toBe(true);
    message.say("충돌이 있습니다.",{kind:"state",about:"conflicts"});
    message.refusal()();
    expect(message.root.hidden).toBe(false);
});
