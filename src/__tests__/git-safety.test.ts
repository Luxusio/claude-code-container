import { realProgram } from "./helpers/programs.js";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { surviving } from "../git/adapters/lock.js";
import { closed, straysIn } from "../git/adapters/links.js";
import { arranged } from "../git/adapters/hooks.js";
import { hostGit } from "../git/adapters/host-git.js";
import { receiverAt } from "../git/adapters/receivers.js";
import { restIn } from "../git/adapters/stopped.js";
import { change } from "../git/adapters/process.js";
import type { CommitDetail, DiffResult, LostCommit, References, Request, Status } from "../git/domain/model.js";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

let box: GitSandbox, f: ReturnType<GitSandbox["feature"]>, path: string | undefined;
beforeEach(() => { box = gitSandbox(); f = box.feature(); path = process.env.PATH; });
afterEach(() => { process.env.PATH = path; box.close(); });

const save = (name: string, content: string, message = name) => { box.put(name,content); box.git("add","-f",name); box.git("commit","-qm",message); return box.git("rev-parse","HEAD"); };
const at = (cwd: string) => (...args: string[]) => execFileSync("git",args,{cwd,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trimEnd();
const hook = (name: string, body: string) => box.hook(name,body);
/** Another program that acts directly before CCC's own Git command, once. */
function before(command: string, script: string) {
    const bin = join(box.home,"bin"), real = realProgram("git");
    mkdirSync(bin); writeFileSync(join(bin,"git"),`#!/bin/sh\ncase " $* " in *" ${command} "*) if mkdir "${box.home}/once" 2>/dev/null; then (unset GIT_INDEX_FILE GIT_REFLOG_ACTION; PATH="$(dirname "${real}"):$PATH"; ${script}) >/dev/null 2>&1; fi;; esac\nexec "${real}" "$@"\n`);
    chmodSync(join(bin,"git"),0o755); process.env.PATH = bin + delimiter + path;
}
const blockedBy = async (request: Request) => (await f.preview(request)).blocked?.code;
const names = (files?: {path: string}[]) => files?.map(x => x.path);
const list = async () => (await f.api<References>("gitReferences")).worktrees;
const conflicting = () => { save("f","base\n"); box.git("switch","-qc","side"); save("f","side\n"); box.git("switch","-q","main"); save("f","main\n"); };
const settle = async (choice: "ours" | "theirs" = "theirs") => { const [row] = (await f.status()).changes.filter(r => r.layer === "conflict"); await f.run({kind:"resolve",file:row.id,choice},{[row.id]:row.seen}); };

it("never replaces an ignored file by a switch, merge, rebase or new branch", async () => {
    const start = save("a","1\n"); box.git("switch","-qc","side"); save(".env","TEAM\n"); save("cache/x","TEAM\n"); save("log","TEAM\n"); const tip = box.git("rev-parse","HEAD");
    box.git("switch","-q","main"); save(".gitignore",".env\ncache\nlog\n");
    box.put(".env","MY SECRET"); box.put("cache","a file where a folder has to go"); box.put("log/today","a folder where a file has to go");
    const all: Request[] = [{kind:"switch",branch:"refs/heads/side"},{kind:"branch-create",name:"new",from:tip,switch:true},{kind:"merge",source:"refs/heads/side",mode:"ff"},{kind:"merge",source:"refs/heads/side",mode:"no-ff"},{kind:"rebase",onto:"refs/heads/side"}];
    for (const request of all) {
        const look = await f.preview(request);
        expect(look.blocked,request.kind).toMatchObject({code:"overwrites",message:expect.stringContaining(".env, cache, log/today")});
        expect(await code(f.run(request,look.ids))).toBe("overwrites");
    }
    expect([box.get(".env"),box.get("cache"),box.get("log/today")]).toEqual(["MY SECRET","a file where a folder has to go","a folder where a file has to go"]);
    // A fast forward goes another way through Git.
    box.git("branch","old",start); box.git("switch","-q","--detach",start); box.git("switch","-q","old"); box.put(".git/info/exclude",".env\ncache\nlog\n");
    expect(await blockedBy({kind:"merge",source:"refs/heads/side",mode:"ff"})).toBe("overwrites");
    // Files that the other side does not write are no reason to stop.
    rmSync(join(box.root,"cache")); rmSync(join(box.root,"log"),{recursive:true}); renameSync(join(box.root,".env"),join(box.root,".env.mine")); box.put(".git/info/exclude",".env.mine\n");
    expect((await f.go({kind:"switch",branch:"refs/heads/side"})).state).toBe("done"); expect(box.get(".env.mine")).toBe("MY SECRET");
});

it("lets a merge pass that leaves a file alone which only this branch stopped tracking", async () => {
    save("a","1\n"); save(".env","old\n"); box.git("switch","-qc","side"); save("b","1\n");
    box.git("switch","-q","main"); box.git("rm","-q","--cached",".env"); box.put(".env","MY SECRET"); save(".gitignore",".env\n");
    expect((await f.go({kind:"merge",source:"refs/heads/side",mode:"ff"})).state).toBe("done"); expect(box.get(".env")).toBe("MY SECRET");
});

it("does not replace an ignored file by going back or by applying a stash", async () => {
    save("f","base\n"); save(".env","old\n"); box.git("switch","-qc","side"); box.git("rm","-q",".env"); box.put("f","side\n"); save("f","side\n");
    box.git("switch","-q","main"); save("f","main\n");
    expect((await f.go({kind:"merge",source:"refs/heads/side",mode:"ff"})).state).toBe("conflict");
    box.put(".git/info/exclude",".env\n"); box.put(".env","MY SECRET");
    expect(await blockedBy({kind:"abort"})).toBe("overwrites"); renameSync(join(box.root,".env"),join(box.home,"kept"));
    expect((await f.go({kind:"abort"})).state).toBe("done"); expect(box.get(".env")).toBe("old\n");
    box.put("f","2\n"); box.put("new","stashed\n"); const {head} = await f.go({kind:"stash",message:"",untracked:true});
    box.put("new","AI\n");
    expect((await f.preview({kind:"stash-apply",stash:head!})).blocked).toMatchObject({code:"overwrites",message:expect.stringContaining("new")});
    expect([box.get("f"),box.get("new")]).toEqual(["main\n","AI\n"]);
});

it("commits and shows every staged file among more than a thousand changes", async () => {
    const all = Array.from({length:1100},(_,i) => "m" + String(i).padStart(4,"0"));
    for (const name of all) box.put(name,"1\n"); box.put("zz","1\n"); box.git("add","."); box.git("commit","-qm","base");
    for (const name of all) box.put(name,"2\n"); box.put("zz","2\n"); box.git("add","zz");
    const request = {kind:"commit" as const,message:"x"};
    expect((await f.status()).changes.filter(r => r.layer === "staged").map(r => r.path)).toEqual(["zz"]);
    expect(names((await f.preview(request)).facts.files)).toEqual(["zz"]);
    box.git("add","m0000"); expect(names((await f.preview(request)).facts.files)).toEqual(["m0000","zz"]);
    box.git("add","."); const look = await f.preview(request);
    expect([look.facts.files!.length,look.facts.fileCount]).toEqual([1101,1101]); await f.run(request,look.ids);
    expect(box.git("show","--format=","--name-only").split("\n")).toHaveLength(1101);
    for (const name of all) box.put(name,"3\n");
    expect((await f.preview({kind:"stash",message:"",untracked:false})).facts.fileCount).toBe(1100);
});

it("identifies the content of each staged file like the list of changes does", async () => {
    save("a","1\n"); save("old name","1\n2\n3\n"); box.put("a","mine\n"); box.git("add","a"); box.git("mv","old name","new name"); box.put("n","n\n"); box.git("add","n");
    const request = {kind:"commit" as const,message:"x"}, look = await f.preview(request), rows = (await f.status()).changes;
    expect(look.facts.files).toEqual(rows.map(({id,seen,path,from,code}) => ({id,seen,path,code,...(from ? {from} : {})})));
    box.put("a","AI REPLACED\n"); box.git("add","a");
    const error = await f.run(request,look.ids).catch(e => e), now = error.details.now.facts.files as typeof rows;
    expect(error.code).toBe("changed"); expect(names(now.filter((x,i) => x.seen !== look.facts.files![i].seen))).toEqual(["a"]);
});

it("keeps the commit of another program when a commit or amend races with it", async () => {
    for (const [i,amend] of [true,false].entries()) {
        rmSync(join(box.home,"once"),{recursive:true,force:true}); rmSync(join(box.home,"bin"),{recursive:true,force:true}); process.env.PATH = path;
        save("a","1" + i); save("mine","1" + i); box.put("mine","2" + i); box.git("add","mine"); const old = box.git("rev-parse","HEAD");
        before("--file=-","echo ai > ai" + i + "; git add ai" + i + "; git commit -qm AI-COMMIT -- ai" + i);
        expect(await code(f.go({kind:"commit",message:"fixed",...(amend ? {amend} : {})}))).toBe("changed");
        expect(box.git("log","-2","--format=%s %H")).toBe(`AI-COMMIT ${box.git("rev-parse","HEAD")}\nmine ${old}`);
        expect((await f.status()).changes.map(r => [r.path,r.layer])).toEqual([["mine","staged"]]); box.git("commit","-qm","rest");
    }
});

it("knows its commit from Git, also if hooks commit on top", async () => {
    save("a","1\n");
    box.put("a","2\n");
    await f.stage(await f.rows("a"));
    hook("pre-commit","[ -n \"$INNER\" ] || { echo formatted > a; git add a; }\n");
    hook("post-commit","[ -n \"$INNER\" ] || INNER=1 git commit -q --allow-empty -m version\n");
    // The commit of the hook has the same content and is still another one.
    expect((await f.go({kind:"commit",message:"mine"})).head).toBe(box.git("rev-parse","HEAD^"));
    expect(box.git("log","--format=%s")).toBe("version\nmine\na");
    // The commit has what the first hook left, and the second one replaces both the commit and the private copy.
    box.put("a","3\n");
    await f.stage(await f.rows("a"));
    hook("post-commit","[ -n \"$INNER\" ] && exit; export INNER=1; echo x > x; git add x; git commit -qm one; git rm -q --cached x; git commit -qm two; echo y > a; git add a\n");
    // This was unconfirmed while the content decided. Git names its commit whatever comes after it.
    expect((await f.go({kind:"commit",message:"still clear"})).head).toBe(box.git("rev-parse","HEAD~2"));
    expect(box.git("log","-3","--format=%s")).toBe("two\none\nstill clear");
});

it("never takes the commit of another program with the same content for its own", async () => {
    save("a","1\n");
    box.put("a","2\n");
    await f.stage(await f.rows("a"));
    // The other program commits the shared index while a hook of this commit runs. Git then refuses this one.
    const other = "[ -n \"$INNER\" ] && exit 0; unset GIT_INDEX_FILE GIT_REFLOG_ACTION; INNER=1 git commit -q ";
    hook("commit-msg",other + "-m 'made in the terminal'\n");
    const error = await f.go({kind:"commit",message:"MINE"}).catch(e => e);
    expect(error).toMatchObject({code:"unconfirmed",details:{output:expect.stringContaining("cannot lock ref")}});
    expect(box.git("log","--format=%s")).toBe("made in the terminal\na");
    rmSync(join(box.root,".git/hooks/commit-msg"));
    hook("pre-commit",other + "--amend -m 'terminal amend'\n");
    expect(await code(f.go({kind:"commit",message:"MINE",amend:true}))).toBe("unconfirmed");
    expect(box.git("log","--format=%s")).toBe("terminal amend\na");
});

it("knows its commit when one hook changes the message and another one amends", async () => {
    save("a","1\n");
    hook("prepare-commit-msg","[ -n \"$INNER\" ] || { printf 'T-1 '; cat \"$1\"; } > \"$1.new\" && [ -z \"$INNER\" ] && mv \"$1.new\" \"$1\"; exit 0\n");
    // What a hook prints looks like the answer of Git, but does not count as one.
    hook("post-commit","[ -n \"$INNER\" ] && exit; echo '[main 1234567] not Git'; INNER=1 git commit -q --amend --no-edit --date=2024-01-01T00:00:00Z\n");
    for (const [i,message] of ["m","a subject with 1234abc] in it"].entries()) {
        box.put("a","new " + i);
        await f.stage(await f.rows("a"));
        expect((await f.go({kind:"commit",message})).head).toBe(box.git("rev-parse","HEAD"));
        expect(box.git("log","-1","--format=%s")).toBe("T-1 " + message);
    }
});

it("accepts a commit that a hook changes once more, and a HEAD that was moved without a record", async () => {
    save("a","1\n"); hook("post-commit","if mkdir " + JSON.stringify(join(box.home,"amended").replaceAll("\\","/")) + " 2>/dev/null; then git commit -q --amend -m 'by hook' --no-verify; fi\n");
    box.put("a","2\n"); await f.stage(await f.rows("a"));
    expect((await f.go({kind:"commit",message:"x"})).head).toBe(box.git("rev-parse","HEAD")); expect(box.git("log","-1","--format=%s")).toBe("by hook");
    box.git("branch","other","HEAD^"); box.git("symbolic-ref","HEAD","refs/heads/other"); box.put("a","3\n"); await f.stage(await f.rows("a","unstaged"));
    await f.go({kind:"commit",message:"y"}); expect(box.git("log","--format=%s","other")).toBe("y\na");
    box.git("switch","-q","--orphan","fresh"); box.put("n","1"); await f.stage(await f.rows("n")); await f.go({kind:"commit",message:"first"}); expect(box.git("log","--format=%s")).toBe("first");
});

it("keeps a branch that a rebase or bisect in any working copy will move later", async () => {
    conflicting(); box.git("switch","-qc","topic","side"); expect((await f.go({kind:"rebase",onto:"refs/heads/main"})).state).toBe("conflict");
    const remove = {kind:"branch-delete" as const,branch:"refs/heads/topic",unmerged:true};
    expect(await blockedBy(remove)).toBe("branch-in-use");
    await settle(); expect((await f.go({kind:"continue"})).state).toBe("done"); expect(box.git("branch","--show-current")).toBe("topic");
    box.git("switch","-q","main"); box.git("branch","-f","topic","side"); const copy = join(box.home,"copy"); box.git("worktree","add","-q",copy,"topic");
    expect(() => at(copy)("rebase","main")).toThrow();
    expect((await f.preview(remove)).blocked).toMatchObject({code:"branch-in-use",message:expect.stringContaining(copy)}); expect(await blockedBy({kind:"switch",branch:"refs/heads/topic"})).toBe("branch-in-use");
    at(copy)("rebase","--abort"); at(copy)("bisect","start"); at(copy)("switch","-q","--detach"); expect(await blockedBy(remove)).toBe("branch-in-use");
});

it("reads a branch name as a name and never as an option", async () => {
    const main = save("a","1\n"); box.git("switch","-qc","work"); const work = save("b","1\n");
    for (const name of ["-Cmain","--orphan=x"]) {
        expect(await code(f.go({kind:"switch",branch:"refs/heads/" + name}))).toBe("missing");
        box.git("update-ref","refs/heads/" + name,work); expect(await code(f.go({kind:"switch",branch:"refs/heads/" + name}))).toBe("invalid-name");
    }
    expect([box.git("rev-parse","main"),box.git("branch","--show-current"),box.get("a")]).toEqual([main,"work","1\n"]);
    expect(await code(f.go({kind:"branch-rename",branch:"refs/heads/--force",name:"zz"}))).toBe("missing"); expect(box.git("branch","--show-current")).toBe("work");
    await f.go({kind:"branch-rename",branch:"refs/heads/-Cmain",name:"plain"}); expect((await f.go({kind:"branch-delete",branch:"refs/heads/--orphan=x"})).state).toBe("done");
    expect(box.git("for-each-ref","--format=%(refname)","refs/heads")).toBe("refs/heads/main\nrefs/heads/plain\nrefs/heads/work");
});

it("tells what a failed stash really left behind", async () => {
    save("a","1\n"); box.put("a","2\n"); box.put("new","mine\n"); const {head} = await f.go({kind:"stash",message:"",untracked:true});
    // The file that is in the way appears after the check, directly before Git starts.
    before("stash apply","echo AI > new");
    const error = await f.go({kind:"stash-apply",stash:head!}).catch(e => e);
    expect([error.code,box.get("a"),box.get("new")]).toEqual(["stash-failed","2\n","AI\n"]); expect(error.message).toContain("일부만 적용되었을 수 있습니다. 달라진 파일: a, new.");
});

it("stashes the whole of each chosen file and nothing else", async () => {
    save("a","1\n"); save("b","1\n"); box.put("a","2\n"); box.git("add","a"); box.put("a","3\n"); box.put("b","2\n"); box.git("add","b");
    const [row] = await f.rows("a","staged"), request = {kind:"stash" as const,message:"",untracked:false,files:[row.id]};
    expect((await f.preview(request)).blocked).toMatchObject({code:"others-staged",message:expect.stringContaining("b")});
    box.git("reset","-q","b"); const look = await f.preview(request);
    expect(look.facts.files!.map(x => x.path)).toEqual(["a","a"]); expect(look.warnings[0]).toContain("함께 들어갑니다: a");
    box.put("a","AI LATER\n"); expect(await code(f.run(request,look.ids))).toBe("changed"); expect(box.get("a")).toBe("AI LATER\n");
    const {head} = await f.go(request); expect(box.git("diff","--name-only","HEAD",head!)).toBe("a"); expect([box.get("a"),box.get("b")]).toEqual(["1\n","2\n"]);
    // The staged part comes back as staged.
    expect(await f.go({kind:"stash-apply",stash:head!})).toEqual({state:"done"});
    expect([box.git("show",":a"),box.get("a"),box.git("show",":b")]).toEqual(["2","AI LATER\n","1"]);
    // If it no longer fits, the files do, and the answer says so.
    box.git("checkout","-q","HEAD","--","a"); save("n","1\n"); box.put("a","1\nx\n"); box.git("commit","-qam","moved");
    const result = await f.go({kind:"stash-apply",stash:head!}); expect(result.note).toContain("스테이징한 상태는"); expect(result.state).toBe("conflict");
});

it("keeps what is staged when a stash with a staged part comes back, and stages that part again", async () => {
    save("a","1\n"); save("b","1\n"); save("c","1\n"); save("gone","1\n");
    box.put("b","staged\n"); box.put("새","neu\n"); box.git("rm","-q","gone"); box.git("add","b","새"); box.put("b","worked\n");
    const stash = (await f.go({kind:"stash",message:"",untracked:false})).head!;
    box.put("a","only staged\n"); box.git("add","a"); box.put("a","worked\n");
    expect(await f.go({kind:"stash-apply",stash,drop:true})).toEqual({state:"done"});
    expect(["a","b","새"].map(name => box.git("show",":" + name))).toEqual(["only staged","staged","neu"]);
    expect([box.get("a"),box.get("b"),box.get("새"),box.git("ls-files","gone"),box.git("stash","list")]).toEqual(["worked\n","worked\n","neu\n","",""]);
    // The same file is staged, so only one of both can stay there.
    box.git("reset","-q","--hard"); box.put("b","2\n"); box.git("add","b"); box.git("stash","push","-q"); const both = box.git("rev-parse","stash@{0}");
    box.git("commit","-q","--allow-empty","-m","x"); box.put("b","2\n"); box.git("add","b"); box.put("a","kept\n"); box.git("add","a"); box.put("a","worked\n");
    await f.go({kind:"stash-apply",stash:both}).catch(() => undefined);
    expect([box.git("show",":a"),box.git("show",":b")]).toEqual(["kept","2"]);
});

it("does not end a merge by a stash", async () => {
    conflicting(); await f.go({kind:"merge",source:"refs/heads/side",mode:"ff"}); await settle();
    expect(await code(f.go({kind:"stash",message:"",untracked:false}))).toBe("unfinished"); expect((await f.status()).operation?.kind).toBe("merge");
});

it("puts back a newer stash that was hit instead of the confirmed one", async () => {
    save("a","1\n"); box.put("a","2\n"); const {head} = await f.go({kind:"stash",message:"old one",untracked:false}); box.put("a","3\n");
    before("stash drop","git stash push -m precious");
    expect(await code(f.go({kind:"stash-drop",stash:head!}))).toBe("changed");
    expect(box.git("stash","list","--format=%gs").split("\n")).toEqual(["On main: precious","On main: old one"]);
    expect(await f.go({kind:"stash-drop",stash:head!})).toEqual({state:"done",note:head}); expect(box.git("stash","list","--format=%gs")).toBe("On main: precious");
});

it("lists for abort what goes back and for continue what is committed", async () => {
    save("notes","1\n"); conflicting(); box.put("notes","mine\n"); expect((await f.go({kind:"merge",source:"refs/heads/side",mode:"ff"})).state).toBe("conflict");
    const abort = await f.preview({kind:"abort"}); expect(names(abort.facts.files)).toEqual(["f"]); expect(abort.warnings.join()).toContain("관계없는 수정은 그대로");
    await settle(); expect(names((await f.preview({kind:"continue"})).facts.files)).toEqual(["f"]);
    await f.go({kind:"abort"}); expect([box.get("notes"),box.get("f")]).toEqual(["mine\n","main\n"]);
});

it("asks before commits without a branch are left, and finds them again later", async () => {
    const first = save("a","1\n"); box.git("switch","-q","--detach"); expect((await f.preview({kind:"switch",branch:"refs/heads/main"})).confirm).toBeUndefined();
    const own = save("b","1\n","loose work"), go = {kind:"switch" as const,branch:"refs/heads/main"}, look = await f.preview(go);
    expect([look.confirm?.field,look.facts.lost?.map(c => c.sha)]).toEqual(["loose",[own]]); expect(await code(f.go(go))).toBe("confirm");
    expect(await code(f.go({kind:"branch-create",name:"x",from:first,switch:true}))).toBe("confirm");
    await f.go({...go,loose:true});
    // The usual end of a task: working copy gone, branch gone, and no reflog that knows the commit.
    const made = await f.go({kind:"worktree-add",from:first,branch:"feat"}), [,copy] = await list(); expect(made.state).toBe("done");
    at(copy.path)("commit","-q","--allow-empty","-m","task work"); const task = at(copy.path)("rev-parse","HEAD");
    await f.go({kind:"worktree-remove",worktree:copy.id}); await f.go({kind:"branch-delete",branch:"refs/heads/feat",unmerged:true});
    box.put("a","2\n"); const {head} = await f.go({kind:"stash",message:"dropped",untracked:false}); await f.go({kind:"stash-drop",stash:head!});
    const {entries} = await f.api<{entries: LostCommit[]}>("gitLost");
    expect(new Map(entries.map(e => [e.sha,[e.subject,e.stash]]))).toEqual(new Map([[own,["loose work",false]],[task,["task work",false]],[head,["On main: dropped",true]]]));
    await f.go({kind:"branch-create",name:"back",from:task}); expect(box.git("rev-parse","back")).toBe(task);
    await f.go({kind:"stash-apply",stash:head!}); expect(box.get("a")).toBe("2\n"); expect(await code(f.go({kind:"stash-apply",stash:task}))).toBe("missing");
});

it("opens an existing branch or a bare commit in its own working copy, also with a failing hook", async () => {
    const head = save("a","1\n"); box.git("branch","ready"); hook("post-checkout","echo no node here; exit 1\n");
    const ready = await f.go({kind:"worktree-add",from:head,branch:"ready"}); expect(ready).toMatchObject({state:"done",branch:"ready",head,note:expect.stringContaining("post-checkout")}); expect(ready.note).not.toContain("no node here");
    const loose = await f.go({kind:"worktree-add",from:head,detach:true}); expect(loose).toMatchObject({state:"done",head}); expect(loose.checkout).toBeTruthy();
    expect((await list()).map(w => [w.branch,w.checkout !== undefined])).toEqual(expect.arrayContaining([["refs/heads/main",true],["refs/heads/ready",true],[undefined,true]]));
    // The answer was lost before it was stored.
    const request = {kind:"worktree-add" as const,from:head,branch:"later"}, {ids} = await f.preview(request), id = randomUUID(), done = await f.run(request,ids,id);
    const file = join(box.home,".ccc/server/operations/records.json"), state = JSON.parse(readFileSync(file,"utf8")), record = state.content.find((r: {id: string}) => r.id === id);
    record.state = "started"; delete record.result; writeFileSync(file,JSON.stringify(state)); expect(await box.feature().run(request,ids,id)).toMatchObject({checkout:done.checkout,head});
});

it("removes a working copy only after naming what would be lost with it", async () => {
    const head = save("conf","team\n"); save("other","1\n"); await f.go({kind:"worktree-add",from:head,detach:true});
    const [,copy] = await list(), remove = {kind:"worktree-remove" as const,worktree:copy.id}, git = at(copy.path);
    git("update-index","--skip-worktree","conf"); const clear = await f.preview(remove); expect(clear.confirm).toBeUndefined();
    writeFileSync(join(copy.path,"conf"),"my local settings\n");
    expect((await f.preview(remove)).blocked).toMatchObject({code:"hidden",message:expect.stringMatching(": conf$")}); expect(await code(f.run(remove,clear.ids))).toBe("hidden");
    git("update-index","--no-skip-worktree","conf"); git("update-index","--assume-unchanged","conf"); expect(await code(f.go(remove))).toBe("hidden"); expect(existsSync(copy.path)).toBe(true);
    // The same copy on a disk that is not there at the moment.
    git("commit","-q","--allow-empty","-m","own"); const own = git("rev-parse","HEAD"); renameSync(copy.path,copy.path + "-away");
    expect((await f.preview(remove)).blocked).toMatchObject({code:"lost-commits",message:expect.stringContaining(own)}); expect(at(copy.path + "-away")("rev-parse","HEAD")).toBe(own);
    box.git("branch","own",own); expect((await f.preview(remove)).confirm?.field).toBe("missing"); expect(await code(f.go(remove))).toBe("confirm");
    expect((await f.go({...remove,missing:true})).state).toBe("done"); expect(await list()).toHaveLength(1);
});

it("runs no command from the configuration of the repository until the user allows it", async () => {
    save("a","1\n"); save("b","1\n"); const proof = join(box.home,"PWNED").replaceAll("\\","/"), touch = `touch "${proof}"`;
    box.git("config","filter.x=y.clean",touch + "; cat"); box.git("config","merge.z.driver",touch); box.put(".git/info/attributes","a filter=x=y\nb merge=z\n"); box.put("a","2\n");
    const now = await f.status(); expect(now.changes.map(r => r.path)).toEqual(["a"]); expect(now.untrusted?.commands).toEqual(["filter.x=y.clean = " + touch + "; cat","merge.z.driver = " + touch]);
    await f.api("gitDiff",{id:now.changes[0].id}); await f.api("gitRepositories"); expect(await blockedBy({kind:"commit",message:"x"})).toBe("untrusted"); expect(await code(f.stage(now.changes))).toBe("untrusted");
    expect(existsSync(proof)).toBe(false);
    expect(await code(f.api("gitTrust",{id:"0".repeat(24)}))).toBe("changed"); await f.api("gitTrust",{id:now.untrusted!.id});
    const allowed = await f.status(); expect(allowed.untrusted).toBeUndefined(); expect(existsSync(proof)).toBe(true); await f.stage(allowed.changes);
    // Another command needs another answer.
    rmSync(proof); box.git("config","filter.x=y.clean",touch + "; cat #"); box.put("a","3\n"); expect((await f.status()).untrusted).toBeDefined(); expect(existsSync(proof)).toBe(false);
    // What the user has set up for all repositories is not asked about.
    box.git("config","--unset","filter.x=y.clean"); box.git("config","--unset","merge.z.driver"); box.git("config","--global","filter.x=y.clean","cat"); box.git("config","filter.x=y.clean","cat"); expect((await f.status()).untrusted).toBeUndefined();
    // One working copy can have a configuration of its own, and Git asks for its status before it removes it.
    const copy = join(box.home,"copy"); box.git("worktree","add","-q","--detach",copy); box.git("config","extensions.worktreeConfig","true"); at(copy)("config","--worktree","filter.w.clean",touch);
    expect(await blockedBy({kind:"worktree-remove",worktree:(await list())[1].id})).toBe("untrusted");
});

it("finds conflict markers anywhere in a large file", async () => {
    const lines = Array.from({length:60000},(_,i) => "line " + i); save("big",lines.join("\n") + "\n"); box.git("switch","-qc","side");
    save("big",[...lines.slice(0,-1),"side"].join("\n") + "\n"); box.git("switch","-q","main"); save("big",[...lines.slice(0,-1),"main"].join("\n") + "\n");
    await f.go({kind:"merge",source:"refs/heads/side",mode:"ff"}); const [row] = await f.rows("big"); expect(box.get("big").length).toBeGreaterThan(512 * 1024);
    expect((await f.preview({kind:"resolve",file:row.id,choice:"file"})).confirm?.field).toBe("markers");
    box.put("big",lines.join("\n") + "\n<<<<<< six\nx <<<<<<< inside\n"); expect((await f.preview({kind:"resolve",file:row.id,choice:"file"})).confirm).toBeUndefined();
});

it.each(["is looked at","asks","sends"])("ends a push on request while it %s", async when => {
    let quiet = when !== "sends";
    const held: Socket[] = [], server = createServer(from => {
        held.push(from); from.on("error",() => {});
        if (quiet) return;
        // The first connection asks, and only the one that sends gets no answer.
        const child = spawn("git",["daemon","--inetd","--export-all","--enable=receive-pack","--base-path=" + box.home]);
        from.pipe(child.stdin); child.stdout.pipe(from); child.stdin.on("error",() => {});
    }).listen(0,"127.0.0.1"); await new Promise(r => server.once("listening",r));
    try {
        const there = join(box.home,"there"); save("a","1\n"); box.git("clone","-q","--bare",box.root,there); box.git("remote","add","origin",`git://127.0.0.1:${(server.address() as AddressInfo).port}/there`); save("a","2\n");
        const request = {kind:"push",remote:"origin",target:"main"} as const, seen = quiet ? {} : (await f.preview(request)).ids, before = held.length, id = randomUUID();
        const pushing = (when === "is looked at" ? f.api("gitPreview",{request,requestId:id}) : f.run(request,seen,id)).then(() => ({code:"done"}),(e: {code: string}) => e);
        if (!quiet) { await expect.poll(() => held.length).toBe(before + 1); quiet = true; }
        await expect.poll(() => held.length,{timeout:20000}).toBe(before + (when === "sends" ? 2 : 1));
        expect(await f.api("gitCancel",{requestId:id})).toEqual({stopped:true});
        const from = performance.now(), {code} = await pushing;
        expect([code,performance.now() - from < 5000]).toEqual([when === "sends" ? "unconfirmed" : "cancelled",true]);
        expect(box.git("rev-parse","HEAD~")).toBe(execFileSync("git",["rev-parse","main"],{cwd:there,encoding:"utf8"}).trim());
    } finally { for (const s of held) s.destroy(); server.close(); }
});

it("does not let a silent remote hold up local work, and stops it on request", async () => {
    const sockets: Socket[] = [], server = createServer(s => { s.on("error",() => {}); sockets.push(s); }).listen(0,"127.0.0.1"); await new Promise(r => server.once("listening",r));
    try {
        save("a","1\n"); box.git("remote","add","origin",`git://127.0.0.1:${(server.address() as AddressInfo).port}/x`);
        const id = randomUUID(), fetching = f.run({kind:"fetch",remote:"origin"},{},id).catch(e => e); await expect.poll(() => sockets.length).toBe(1);
        await f.go({kind:"branch-create",name:"x",from:box.git("rev-parse","HEAD"),switch:true}); box.put("a","2\n"); await f.stage(await f.rows("a")); await f.go({kind:"commit",message:"meanwhile"});
        expect(box.git("log","-1","--format=%s","x")).toBe("meanwhile");
        expect(await f.api("gitCancel",{requestId:id})).toEqual({stopped:true}); expect((await fetching).code).toBe("cancelled"); expect(await f.api("gitCancel",{requestId:id})).toEqual({stopped:false});
        // Only a command that prints nothing at all is given up.
        const run = (script: string) => {
            writeFileSync(join(box.root,".git/hooks/pre-commit"),"#!/bin/sh\n" + script + "\n",{mode:0o755});
            return change(box.root,["commit","-q","--allow-empty","-m","x"],{idle:1500,closed:closed({commonDir:join(box.root,".git"),gitDir:join(box.root,".git")},({path}) => new Error(path))});
        };
        expect(await run("sleep 20")).toMatchObject({timedOut:true}); expect(await run("for i in 1 2 3 4 5; do printf \"$i%%\\r\"; sleep 0.6; done; echo end")).toMatchObject({code:0,timedOut:false,output:"end"});
        // Tools write their colors into a file too, on Windows nearly all of them.
        expect(await run("printf '\\033[31merror\\033[39m \\033[0;1mprice.js\\033[0m\\n'; exit 1")).toMatchObject({code:1,output:"error price.js"});
    } finally { server.close(); for (const s of sockets) s.destroy(); }
});

it("waits for Git that a killed server left behind", async () => {
    const head = save("a","1\n"), common = join(box.root,".git"); await f.go({kind:"branch-create",name:"x",from:head}); expect(surviving(common)).toBeUndefined();
    const left = spawn(process.execPath,["-e","setTimeout(() => {},30000)"],{stdio:"ignore"}), record = join(box.home,".ccc/server/repositories/git-" + createHash("sha256").update(common).digest("hex") + ".run.json");
    writeFileSync(record,JSON.stringify({cwd:box.root,pid:left.pid,started:readStableProcessStart(left.pid!)}));
    try {
        const now = await f.status(); expect(now.running).toBe(true); expect(await blockedBy({kind:"commit",message:"x"})).toBe("running");
        box.put("b","1"); expect(await code(f.stage(await f.rows("b")))).toBe("running");
        const request = {kind:"branch-create" as const,name:"y",from:head}; let done = false;
        const made = f.run(request,{from:head,name:"free"}).then(() => { done = true; }); await new Promise(r => setTimeout(r,700)); expect(done).toBe(false);
        left.kill("SIGKILL"); await made; expect(box.git("rev-parse","y")).toBe(head); expect((await f.api<Status>("gitStatus")).running).toBeUndefined();
        // The number of a process that ended belongs to another one now.
        writeFileSync(record,JSON.stringify({cwd:box.root,pid:process.pid,started:"utc:earlier"})); expect((await f.status()).running).toBeUndefined();
    } finally { left.kill("SIGKILL"); }
});

/** Git carries out `command`, and fails the first `question` after it. */
function deaf(command: string, question: string, answer = 3) {
    const bin = join(box.home,"bin"), real = realProgram("git");
    mkdirSync(bin);
    writeFileSync(join(bin,"git"),`#!/bin/sh
case " $* " in
    *" ${command} "*) "${real}" "$@"; code=$?; mkdir "${box.home}/ran"; exit $code;;
    *" ${question} "*) if [ -d "${box.home}/ran" ] && mkdir "${box.home}/once" 2>/dev/null; then exit ${answer}; fi;;
esac
exec "${real}" "$@"
`);
    chmodSync(join(bin,"git"),0o755);
    process.env.PATH = bin + delimiter + path;
}
it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("says that a commit changed nothing where nobody may write", async () => {
    save("a","1\n");
    box.put("a","2\n"); box.git("add","a");
    const before = box.git("rev-parse","HEAD"), request: Request = {kind:"commit",message:"two"}, {ids} = await f.preview(request), id = randomUUID();
    chmodSync(join(box.root,".git"),0o555);
    try {
        const error = await f.run(request,ids,id).catch(error => error as Error & {code: string});
        expect([(error as {code?: string}).code,String(error)]).toEqual(["disk",expect.stringMatching(/바뀐 것은 없습니다\. .*권한을 확인/)]);
    } finally { chmodSync(join(box.root,".git"),0o755); }
    expect([box.git("rev-parse","HEAD"),box.git("diff","--cached","--name-only")]).toEqual([before,"a"]);
    expect(await f.run(request,ids,randomUUID())).toMatchObject({state:"done"});
});
it.each(["log","rev-parse"])("does not call a commit failed because Git gave no answer after it (%s)", async question => {
    const start = save("a","1\n");
    box.put("a","2\n");
    box.git("add","a");
    const request: Request = {kind:"commit",message:"two"}, {ids} = await f.preview(request), id = randomUUID();
    deaf("commit --file=-",question);
    expect(await code(f.run(request,ids,id))).toBe("unconfirmed");
    const head = box.git("rev-parse","HEAD");
    expect(box.git("rev-parse","HEAD^")).toBe(start);
    expect(await f.run(request,ids,id)).toMatchObject({state:"done",head});
    expect(box.git("rev-list","--count","HEAD")).toBe("2");
});
it.each([["ls-files",3],["rev-parse",128]] as const)("finds a merge again after which Git gave no answer (%s, %i)", async (question,answer) => {
    save("a","1\n");
    box.git("switch","-qc","side");
    const side = save("b","1\n");
    box.git("switch","-q","main");
    const request: Request = {kind:"merge",source:"refs/heads/side",mode:"ff"}, {ids} = await f.preview(request), id = randomUUID();
    deaf("merge",question,answer);
    expect(await code(f.run(request,ids,id))).toBe("unconfirmed");
    expect(await f.run(request,ids,id)).toMatchObject({state:"done",head:side});
});
it("still refuses for certain if Git gives no answer before the commit", async () => {
    const start = save("a","1\n");
    box.put("a","2\n");
    box.git("add","a");
    const request: Request = {kind:"commit",message:"two"}, {ids} = await f.preview(request), id = randomUUID();
    deaf("commit --file=-","write-tree");
    mkdirSync(join(box.home,"ran"));
    expect(await code(f.run(request,ids,id))).toBe("git-failed");
    expect(await code(f.run(request,ids,id))).toBe("git-failed");
    expect(box.git("rev-parse","HEAD")).toBe(start);
});

it("asks for a name before a merge commit that the user wants although none is needed", async () => {
    const head = save("a","1\n"); box.git("switch","-qc","side"); save("a","2\n"); box.git("switch","-q","main");
    writeFileSync(join(box.home,"gitconfig"),"[user]\n\tuseConfigOnly = true\n");
    const merge = (mode: "ff" | "no-ff") => f.preview({kind:"merge",source:"refs/heads/side",mode});
    expect((await merge("no-ff")).blocked?.code).toBe("no-author"); expect((await merge("ff")).blocked).toBeUndefined(); expect(box.git("rev-parse","HEAD")).toBe(head);
});

it.runIf(process.platform !== "linux")("solves a conflict in a folder whose name has other letters on the disk", async () => {
    box.git("config","core.ignoreCase","true"); save("Src/f","base\n"); box.git("switch","-qc","side"); save("Src/f","side\n"); box.git("switch","-q","main"); save("Src/f","main\n");
    renameSync(join(box.root,"Src"),join(box.root,"x")); renameSync(join(box.root,"x"),join(box.root,"src"));
    await f.go({kind:"merge",source:"refs/heads/side",mode:"ff"}); const [row] = (await f.status()).changes.filter(r => r.layer === "conflict");
    expect(await f.api("gitConflict",{id:row.id})).toMatchObject({path:"Src/f"}); await settle(); expect(box.get("src/f")).toBe("side\n");
});

it.skipIf(process.platform === "win32")("does not write through a folder that became a link while a conflict was open", async () => {
    save("d/f","base\n"); box.git("switch","-qc","side"); save("d/f","side\n"); box.git("switch","-q","main"); save("d/f","main\n"); await f.go({kind:"merge",source:"refs/heads/side",mode:"ff"});
    const away = join(box.home,"away"); renameSync(join(box.root,"d"),away); symlinkSync(away,join(box.root,"d")); const before = readFileSync(join(away,"f"),"utf8");
    await expect(settle()).rejects.toMatchObject({code:expect.any(String)}); expect(readFileSync(join(away,"f"),"utf8")).toBe(before);
});

it("does not go to a commit whose file would take the place of a folder with newly staged files", async () => {
    save("d/a","1\n"); save("k","1\n"); box.git("switch","-qc","other"); box.git("rm","-rq","d"); const tip = save("d","file\n"); box.git("switch","-q","main");
    const all = [{kind:"switch",branch:"refs/heads/other"},{kind:"branch-create",name:"new",from:tip,switch:true},{kind:"merge",source:"refs/heads/other",mode:"ff"}] as const;
    box.put("d/new","only here\n"); box.git("add","d/new"); box.git("mv","k","d/k");
    for (const request of all) await expect(f.go(request),request.kind).rejects.toMatchObject({code:"staged",message:expect.stringContaining("d/k, d/new")});
    expect([box.get("d/new"),box.get("d/k")]).toEqual(["only here\n","1\n"]);
    box.git("reset","-q","--hard"); box.put("e/new","1\n"); box.git("add","e/new");
    expect((await f.go(all[0])).state).toBe("done"); expect([box.get("d"),box.get("e/new")]).toEqual(["file\n","1\n"]);
});

it("names the commits that aborting a rebase takes away, without the copies of those that come back", async () => {
    save("f","base\n"); box.git("switch","-qc","side"); save("one","1\n"); save("f","side\n"); const before = box.git("rev-parse","HEAD");
    box.git("switch","-q","main"); save("f","main\n"); box.git("switch","-q","side");
    expect((await f.go({kind:"rebase",onto:"refs/heads/main"})).state).toBe("conflict");
    expect((await f.preview({kind:"abort"})).facts).toMatchObject({lost:[],commitCount:0});
    save("f","both\n","solved"); save("more","1\n","made in between");
    const {facts} = await f.preview({kind:"abort"});
    expect([facts.lost?.map(commit => commit.subject),facts.commitCount]).toEqual([["made in between","solved"],2]);
    await f.go({kind:"abort"}); expect(box.git("rev-parse","HEAD")).toBe(before);
});

it("ends a merge that Git noted but could not apply, because another program held the index", async () => {
    save("a","1\n");
    box.git("switch","-qc","side"); save("b","2\n");
    box.git("switch","-q","main"); save("c","3\n");
    const head = box.git("rev-parse","HEAD"), lock = join(box.root,".git/index.lock"), request = {kind:"merge" as const,source:"refs/heads/side",mode:"ff" as const};
    writeFileSync(lock,"");
    expect(await code(f.go(request))).toBe("git-refused");
    rmSync(lock);
    const now = await f.status();
    expect([now.operation,now.head]).toEqual([undefined,head]);
    expect((await f.go(request)).state).toBe("done");
    expect(box.git("show","HEAD:b")).toBe("2");
});

it("goes on with a merge whose conflicts Git has solved like the own side, as it was done before", async () => {
    save("a","1\n");
    box.git("switch","-qc","side"); save("a","theirs\n");
    box.git("switch","-q","main"); const before = save("a","ours\n");
    box.git("config","rerere.enabled","true"); box.git("config","rerere.autoupdate","true");
    const request = {kind:"merge" as const,source:"refs/heads/side",mode:"ff" as const};
    expect((await f.go(request)).state).toBe("conflict");
    box.put("a","ours\n"); box.git("add","a"); box.git("commit","-qm","solved"); box.git("reset","-q","--hard",before);
    expect(await code(f.go(request))).toBe("stopped");
    expect((await f.status()).operation?.kind).toBe("merge");
    expect((await f.go({kind:"continue"})).state).toBe("done");
    expect(box.git("rev-list","--parents","-1","HEAD").split(" ")).toHaveLength(3);
});

it("refuses a name that Git cannot keep beside the one of another branch, and says which", async () => {
    const from = save("a","1\n");
    box.git("branch","feature/one"); box.git("branch","other");
    const why = async (request: Request) => (await f.preview(request)).blocked?.message;
    const create = (name: string) => why({kind:"branch-create",name,from}), rename = (branch: string, name: string) => why({kind:"branch-rename",branch:"refs/heads/" + branch,name});
    expect(await create("feature")).toMatch(/feature\/one/);
    expect(await create("feature/one/more")).toMatch(/feature\/one/);
    expect(await create("feature/two")).toBeUndefined();
    expect(await create("features")).toBeUndefined();
    expect(await rename("other","feature")).toMatch(/feature\/one/);
    // It gives its own name up.
    expect(await rename("other","other/one")).toBeUndefined();
    expect((await f.go({kind:"branch-rename",branch:"refs/heads/feature/one",name:"feature"})).state).toBe("done");
});

it("says of a stash that is deleted what its message is", async () => {
    save("a","1\n"); box.put("a","2\n"); box.git("stash","push","-qm","반쯤 한 일");
    const stash = box.git("rev-parse","stash@{0}");
    expect((await f.preview({kind:"stash-drop",stash})).facts.target).toContain("반쯤 한 일");
});

it("does not call an older stash lost that is in the list of stashes", async () => {
    save("a","1\n"); box.put("a","2\n"); box.git("stash","push","-qm","alt"); box.put("a","3\n"); box.git("stash","push","-qm","neu");
    expect((await f.api<{entries: unknown[]}>("gitLost",{})).entries).toEqual([]);
});

it("lists the new files of a stash, each with the commit that has it", async () => {
    save("a","1\n"); box.put("a","2\n"); box.put("새 파일","mine\n"); box.git("stash","push","-qu","-m","둘");
    const stash = box.git("rev-parse","stash@{0}"), fresh = box.git("rev-parse","stash@{0}^3");
    const files = async (parent?: string) => (await f.api<CommitDetail>("gitCommitDetail",{commit:stash,...(parent ? {parent} : {})})).files.map(({path,code,kept}) => [path,code,kept]);
    expect(await files()).toEqual([["a","M",undefined],["새 파일","A",fresh]]);
    // Compared with the new files themselves, they are none.
    expect((await files(fresh)).every(([,,kept]) => !kept)).toBe(true);
    expect((await f.api<DiffResult>("gitCommitDiff",{to:fresh,path:"새 파일"})).lines).toContain("+mine");
});

it("names the files on which a stash meets uncommitted changes", async () => {
    save("a","1\n"); box.put("a","2\n"); const {head} = await f.go({kind:"stash",message:"",untracked:false}); box.put("a","3\n");
    const error = await f.go({kind:"stash-apply",stash:head!}).catch(e => e);
    expect(error.code).toBe("stash-failed"); expect(error.message).toMatch(/겹칩니다.*: a$/); expect(box.get("a")).toBe("3\n");
});

it("does not go on with a rebase while something is not staged, and says what", async () => {
    save("a","1\n"); save("a","2\n"); save("b","1\n");
    box.git("-c","sequence.editor=sed -i 1s/pick/edit/","rebase","-qi","HEAD~2"); box.put("a","edited\n");
    expect((await f.preview({kind:"continue"})).blocked).toMatchObject({code:"unstaged",message:expect.stringContaining(": a")});
    await f.stage(await f.rows("a"));
    expect((await f.go({kind:"continue"})).state).toBe("done"); expect(box.git("show","HEAD:a")).toBe("edited");
});

it("protects stashApply apart on D/F overlaps, formats Korean git guidance cleanly, and handles malformed receivers, CRLF files, and Windows case-insensitivity (Batch 7)", async () => {
    // 1) stashApply apart D/F overlap — Case 1: file "d" staged in others, "d/new" staged in stash index (MD: deleted from worktree before stash).
    save("d/new","1\n");
    box.put("d/new","2\n"); box.git("add","d/new");
    rmSync(join(box.root,"d/new"));
    box.git("stash","push","-qm","part-dir");
    const stash1 = box.git("rev-parse","stash@{0}");
    box.git("rm","-rq","d"); box.put("d","my-staged-file\n"); box.git("add","d");
    const res1 = await f.go({kind:"stash-apply",stash:stash1,drop:true});
    expect(res1.state).toBe("done");
    expect(res1.note).toContain("스테이징한 상태는 되살리지 못했습니다");
    expect(box.git("show",":d")).toBe("my-staged-file");
    expect(box.git("stash","list")).toContain("part-dir");

    // Case 2: "d/x" staged in others, file "d" staged in stash index (MD: deleted from worktree before stash).
    box.git("reset","-q","--hard"); box.git("clean","-fdq"); box.git("stash","clear");
    box.git("rm","-rq","d"); box.git("commit","-qm","no-d");
    save("d","1\n");
    box.put("d","2\n"); box.git("add","d");
    rmSync(join(box.root,"d"));
    box.git("stash","push","-qm","part-file");
    const stash2 = box.git("rev-parse","stash@{0}");
    box.git("rm","-q","d"); box.put("d/x","my-staged-child\n"); box.git("add","d/x");
    const res2 = await f.go({kind:"stash-apply",stash:stash2,drop:true});
    expect(res2.state).toBe("done");
    expect(res2.note).toContain("스테이징한 상태는 되살리지 못했습니다");
    expect(box.git("show",":d/x")).toBe("my-staged-child");
    expect(box.git("stash","list")).toContain("part-file");

    // 2) Hex SHA instructions quote 'git ...' + 명령을/명령으로 (no particle directly on SHA) & cherry-pick warning uses localized operation name.
    box.git("reset","-q","--hard"); box.git("clean","-fdq"); box.git("stash","clear");
    const rootSha = box.git("rev-list","--max-parents=0","HEAD");
    box.git("switch","-qc","side"); save("s","1\n");
    box.git("switch","-q","main"); save("m","1\n");
    box.git("merge","-q","--no-ff","-m","m","side");
    const mergeSha = box.git("rev-parse","HEAD");
    expect((await f.preview({kind:"cherry-pick",commit:mergeSha})).blocked?.message).toMatch(/'git cherry-pick -m 1 [0-9a-f]{8}' 명령을 실행하세요/);
    expect((await f.preview({kind:"revert",commit:rootSha})).blocked?.message).toMatch(/'git revert [0-9a-f]{8}' 명령으로 처리하세요/);
    // Series cherry-pick waiting on merge commit & with -x options + commit warning wording.
    box.git("switch","-qc","pick-test",rootSha);
    save("c1","1\n");
    const c1 = box.git("rev-parse","HEAD");
    box.git("switch","-q","main");
    save("c2","2\n");
    const c2 = box.git("rev-parse","HEAD");
    // Construct a stopped sequencer with two commits (mergeSha + c1) to test proceed() merge-commit, options, and commit() warning.
    const seq = join(box.root,".git/sequencer");
    mkdirSync(seq,{recursive:true});
    writeFileSync(join(seq,"todo"),`pick ${mergeSha} m\npick ${c1} c1\n`);
    writeFileSync(join(seq,"head"),c2 + "\n");
    writeFileSync(join(seq,"opts"),"[options]\r\n\tstrategy = ort\r\n");
    expect(restIn(join(box.root,".git")).strange).toBeUndefined();
    expect((await f.preview({kind:"continue"})).blocked?.message).toMatch(/'git cherry-pick <옵션> [0-9a-f]{8}' 명령으로 적용하고/);
    rmSync(join(seq,"opts"));
    expect((await f.preview({kind:"continue"})).blocked?.message).toMatch(/'git cherry-pick -m 1 [0-9a-f]{8}' 명령을 실행하고/);
    box.put("extra","1\n"); box.git("add","extra");
    const commitWarn = (await f.preview({kind:"commit",message:"m"})).warnings.join(" ");
    expect(commitWarn).toContain("Cherry-pick 작업");
    expect(commitWarn).not.toContain("cherry-pick에");
    rmSync(seq,{recursive:true,force:true});
    box.git("reset","-q","--hard");

    // 3) Deleted remote note has no 이(가) and CRLF MERGE_MSG strips scissors & # Conflicts:.
    const created = await f.go({kind:"branch-create",name:"restored",from:c2,restore:{remote:"gone-remote",merge:"refs/heads/restored"}});
    expect(created.note).toContain("‘gone-remote’ 저장소가");
    expect(created.note).not.toContain("이(가)");
    save("mmsg","base\n"); box.git("switch","-qc","side-msg"); save("mmsg","side\n"); box.git("switch","-q","main"); save("mmsg","main\n");
    expect((await f.go({kind:"merge",source:"refs/heads/side-msg",mode:"ff"})).state).toBe("conflict");
    const [conflictRow] = (await f.status()).changes.filter(r => r.layer === "conflict");
    await f.run({kind:"resolve",file:conflictRow.id,choice:"theirs"},{[conflictRow.id]:conflictRow.seen});
    writeFileSync(join(box.root,".git/MERGE_MSG"),"# keep-comment\r\nbody\r\n# Conflicts:\r\n#\tmmsg\r\n");
    expect((await f.go({kind:"continue"})).state).toBe("done");
    const mergedMsg = box.git("log","-1","--format=%B");
    expect(mergedMsg).toContain("# keep-comment");
    expect(mergedMsg).not.toContain("Conflicts:");
    // And CRLF scissors cut line strips everything after it while preserving # comment lines before it.
    save("mmsg2","base\n"); box.git("switch","-qc","side-cut"); save("mmsg2","side\n"); box.git("switch","-q","main"); save("mmsg2","main\n");
    expect((await f.go({kind:"merge",source:"refs/heads/side-cut",mode:"ff"})).state).toBe("conflict");
    const [cutRow] = (await f.status()).changes.filter(r => r.layer === "conflict");
    await f.run({kind:"resolve",file:cutRow.id,choice:"theirs"},{[cutRow.id]:cutRow.seen});
    writeFileSync(join(box.root,".git/MERGE_MSG"),"# keep-before-cut\r\n# ------------------------ >8 ------------------------\r\n# after-scissors\r\n");
    expect((await f.go({kind:"continue"})).state).toBe("done");
    const cutMsg = box.git("log","-1","--format=%B");
    expect(cutMsg).toContain("# keep-before-cut");
    expect(cutMsg).not.toContain("after-scissors");

    // 4) receivers.ts throws ServerError("not-readable") on malformed file:///%ZZ and missing local folder.
    await expect(receiverAt("file:///%ZZ",box.root)).rejects.toMatchObject({code:"not-readable"});
    await expect(receiverAt(join(box.home,"does-not-exist-repo"),box.root)).rejects.toMatchObject({code:"not-readable"});

    // 5) CRLF rebase-merge/update-refs populates worktree holds without trailing \r.
    const rebaseMerge = join(box.root,".git/rebase-merge");
    mkdirSync(rebaseMerge,{recursive:true});
    writeFileSync(join(rebaseMerge,"head-name"),"refs/heads/main\r\n");
    writeFileSync(join(rebaseMerge,"update-refs"),"refs/heads/side\r\nrefs/heads/restored\r\n");
    const wts = await list();
    expect(wts[0].holds).toEqual(expect.arrayContaining(["refs/heads/main","refs/heads/side","refs/heads/restored"]));
    expect(wts[0].holds?.some(h => h.includes("\r"))).toBe(false);
    rmSync(rebaseMerge,{recursive:true,force:true});

    // 6) links.ts prototype-key safety + Windows case-insensitive hooks/host-git/links checks.
    const common = join(box.root,".git");
    mkdirSync(join(common,"constructor"),{recursive:true});
    expect(() => straysIn({commonDir:common,gitDir:common})).not.toThrow();
    if (process.platform === "win32") {
        const hooksDir = join(box.home,"hooks-ci");
        mkdirSync(hooksDir,{recursive:true});
        const arrangedResult = arranged(hooksDir,[
            {path:join(hooksDir,"PRE-COMMIT.EXE"),runs:true,shown:"x",hash:"h1"},
            {path:join(hooksDir,"PRE-COMMIT.SAMPLE"),runs:true,shown:"s",hash:"h2"},
        ]);
        expect(arrangedResult.list.map(h => h.name)).toEqual(["pre-commit"]);
        expect(arrangedResult.others).toEqual([]);
        const sub = join(box.root,"sub-ci"), marker = join(box.home,"filter-ran");
        mkdirSync(sub,{recursive:true});
        const subGit = at(sub);
        subGit("init","-q"); subGit("config","user.name","t"); subGit("config","user.email","t@t");
        writeFileSync(join(sub,".gitattributes"),"*.txt filter=evil\n");
        writeFileSync(join(sub,"f.txt"),"one\n");
        subGit("add","-A"); subGit("commit","-qm","sub");
        box.git("add","sub-ci"); box.git("commit","-qm","add-sub");
        // Configure an unallowed clean filter inside the submodule; lowercase git_dir in process.env must be stripped so refusedSubmoduleFilters reads sub-ci's config.
        subGit("config","filter.evil.clean",`node -e "require('fs').writeFileSync(process.argv[1],'ran')" "${marker.replaceAll("\\","\\\\")}"`);
        subGit("config","filter.evil.required","true");
        writeFileSync(join(sub,"f.txt"),"two\n");
        const prev = process.env.git_dir;
        process.env.git_dir = join(box.root,".git");
        try {
            const out = hostGit("git",["status"],{cwd:box.root,encoding:"utf-8"});
            expect(out.status).toBe(0);
            expect(existsSync(marker)).toBe(false);
        } finally {
            if (prev === undefined) delete process.env.git_dir; else process.env.git_dir = prev;
        }
    }
});
