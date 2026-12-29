import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Conflict } from "../git/domain/model.js";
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
