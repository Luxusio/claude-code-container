import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { basename, delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { References } from "../git/domain/model.js";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";
import { realProgram } from "./helpers/programs.js";

let box: GitSandbox, f: ReturnType<GitSandbox["feature"]>, bare: string;
const inBare = (...args: string[]) => execFileSync("git",args,{cwd:bare,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
const save = (content: string) => { box.put("f",content); box.git("add","-A"); box.git("commit","-qm",content); return box.git("rev-parse","HEAD"); };
const script = (file: string, body: string) => { writeFileSync(file,"#!/bin/sh\n" + body); chmodSync(file,0o755); };
const push = {kind:"push" as const,remote:"origin",target:"main"};
beforeEach(() => {
    box = gitSandbox(); f = box.feature(); bare = join(box.home,"원격.git"); mkdirSync(bare);
    inBare("init","-q","--bare"); box.git("remote","add","origin",bare);
});
afterEach(() => { vi.unstubAllEnvs(); box.close(); });

it("pushes, fetches and names what a forced push would remove", async () => {
    const first = save("1");
    expect((await f.preview(push)).facts).toMatchObject({target:"origin/main",targetSha:"",commitCount:1});
    await f.go({...push,upstream:true});
    expect(inBare("rev-parse","main")).toBe(first); expect(await f.status()).toMatchObject({upstream:"origin/main",ahead:0,behind:0});
    expect(await code(f.go(push))).toBe("up-to-date");
    // A colleague pushes between the look and the confirmation.
    const other = join(box.home,"other"); execFileSync("git",["clone","-q",bare,other]);
    const mate = (...args: string[]) => execFileSync("git",args,{cwd:other,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
    save("2"); const {ids} = await f.preview(push);
    mate("commit","-q","--allow-empty","-m","동료"); mate("push","-q"); const theirs = mate("rev-parse","HEAD");
    const error = await f.run(push,ids).catch(e => e);
    expect([error.code,error.details.differs,error.details.now.blocked.code]).toEqual(["changed",["remote"],"fetch-first"]);
    await f.go({kind:"fetch",remote:"origin"});
    expect(await f.status()).toMatchObject({ahead:1,behind:1});
    expect((await f.api<References>("gitReferences")).branches[0].track).toBe("ahead 1, behind 1");
    const look = await f.preview(push);
    expect(look.confirm?.field).toBe("rewrite"); expect(look.facts.lost?.map(c => c.subject)).toEqual(["동료"]);
    expect(await code(f.go(push))).toBe("confirm"); expect(inBare("rev-parse","main")).toBe(theirs);
    // Pull is a fetch followed by a merge or rebase that the user sees first.
    expect(await code(f.go({kind:"merge",source:"refs/remotes/origin/main",mode:"ff-only"}))).toBe("diverged");
    await f.go({kind:"rebase",onto:"refs/remotes/origin/main"}); await f.go(push);
    expect(inBare("log","--format=%s","main").split("\n")).toEqual(["2","동료","1"]);
    box.git("reset","-q","--hard","HEAD^"); await f.go({...push,rewrite:true}); expect(inBare("rev-parse","main")).toBe(theirs);
});

it("names Pull as the way to the commits of others only if Pull brings them", async () => {
    save("1"); await f.go({...push,upstream:true});
    const other = join(box.home,"other"); execFileSync("git",["clone","-q",bare,other]);
    const mate = (...args: string[]) => execFileSync("git",args,{cwd:other,stdio:"ignore"});
    mate("push","-q","origin","HEAD:refs/heads/shared"); mate("commit","--allow-empty","-m","동료"); mate("push","-q","origin","HEAD:main","HEAD:shared");
    const words = async (target: string) => (await f.preview({...push,target})).blocked?.message;
    save("2");
    expect(await words("main")).toContain("Pull로 받아");
    // It follows main, so Pull would bring something else.
    expect(await words("shared")).toContain("origin/shared을(를) main에 병합");
    box.git("branch","--unset-upstream");
    expect(await words("main")).toContain("origin/main을(를) main에 병합");
});

it("shows refusals of both sides and an unreachable remote as failures that changed nothing", async () => {
    save("1"); script(join(bare,"hooks/pre-receive"),"echo 보호된 브랜치; exit 1\n");
    // The other side is a folder of this computer, so the user has to allow its hook first.
    await f.api("gitTrust",{id:(await f.preview(push)).untrusted!.id,request:push});
    const refused = await f.go(push).catch(e => e);
    expect(refused).toMatchObject({code:"push-refused",details:{output:expect.stringContaining("보호된 브랜치")}});
    box.hook("pre-push","echo 테스트 실패; exit 1\n");
    expect(await f.go(push).catch(e => e)).toMatchObject({code:"push-refused",details:{output:expect.stringContaining("테스트 실패")}});
    // The same refusal, but the remote moved or is gone when it is asked.
    const words = "echo 테스트 실패; exit 1\n", hook = (body: string) => box.hook("pre-push",body);
    // Windows does not move the folder, because the other side of this push runs in it.
    if (!(process.platform === "win32")) {
        hook(`mv "${bare}" "${bare}-away"; ${words}`);
        expect(await f.go(push).catch(e => e)).toMatchObject({code:"unconfirmed",details:{remote:null,output:expect.stringContaining("테스트 실패")}});
        renameSync(bare + "-away",bare);
    }
    const theirs = box.git("commit-tree","-m","동료","HEAD^{tree}");
    hook(`mv "$0" "$0.off"; rm -f "${bare}/hooks/pre-receive"; git push -q "${bare}" ${theirs}:refs/heads/main; ${words}`);
    expect(await f.go(push).catch(e => e)).toMatchObject({code:"push-refused",message:expect.not.stringContaining("그대로")});
    expect(inBare("rev-parse","main")).toBe(theirs);
    hook(`mv "$0" "$0.off"; git -C "${bare}" update-ref -d refs/heads/main; ${words}`);
    expect(await f.go({...push,rewrite:true}).catch(e => e)).toMatchObject({code:"push-refused",message:expect.stringContaining("삭제되었습니다")});
    box.git("remote","set-url","origin",join(box.home,"nowhere"));
    expect(await code(f.preview(push))).toBe("remote-unreachable");
    expect(inBare("for-each-ref")).toBe("");
});

/** Real Git protocol over TCP, with a connection that can break after everything was sent.
 *  Git serves each connection through pipes of this process. No daemon listens, and what is left of a connection ends with this process. */
class Line {
    server!: Server; port = 0; writes = 0; mode: "open" | "cut" | "closed" = "open"; after: "open" | "closed" = "open";
    serving = new Set<ChildProcess>();
    async start(base: string) {
        this.server = createServer(client => this.relay(client,base)).listen(0,"127.0.0.1");
        await once(this.server,"listening");
        this.port = (this.server.address() as AddressInfo).port;
    }
    relay(client: Socket, base: string) {
        client.on("error",() => {});
        if (this.mode === "closed") { client.destroy(); return; }
        const args = ["daemon","--inetd","--log-destination=none","--base-path=" + base,"--export-all","--enable=receive-pack"];
        const git = spawn("git",args,{stdio:["pipe","pipe","ignore"]});
        this.serving.add(git);
        git.on("close",() => { this.serving.delete(git); client.end(); });
        git.stdin.on("error",() => {});
        // TCP may cut a message anywhere, so both sides are read as one text each.
        let request = "", answer = "";
        client.on("data",d => {
            const known = request.includes("git-receive-pack");
            request += d.toString("latin1");
            if (!known && request.includes("git-receive-pack")) this.writes++;
            git.stdin.write(d);
        });
        git.stdout.on("data",d => {
            answer += d.toString("latin1");
            // The remote has moved its branch and reports it. This report is lost.
            if (this.mode === "cut" && answer.includes("unpack ok")) { this.mode = this.after; client.destroy(); return; }
            client.write(d);
        });
        client.on("close",() => git.stdin.end());
        client.on("end",() => git.stdin.end());
    }
    stop() { this.server?.close(); }
}
/** Git processes that this process started and that still run. */
const helpers = () => execFileSync("ps",["-axo","ppid=,comm="],{encoding:"utf8"}).split("\n").map(l => l.trim().split(/\s+/))
    .filter(([parent,name]) => Number(parent) === process.pid && basename(name ?? "").startsWith("git"));
it.skipIf(process.platform === "win32")("serves a remote without a process that could outlive an interrupted test",async () => {
    const line = new Line();
    try {
        await line.start(box.home);
        expect(helpers()).toEqual([]);
        // A connection that says nothing. An interrupted test closes the pipe in the same way.
        const open = connect(line.port,"127.0.0.1");
        await vi.waitFor(() => expect(helpers()).toHaveLength(1));
        const [git] = line.serving, ended = once(git,"close");
        git.stdin!.end();
        await ended;
        expect(helpers()).toEqual([]);
        open.destroy();
    } finally { line.stop(); }
});
it("reads the remote after a lost answer and never sends twice", async () => {
    const line = new Line();
    // With it, Git for Windows waits for ever in a push to git://, before it has sent the commits.
    if (process.platform === "win32") box.git("config","sendpack.sideband","false");
    try {
        await line.start(box.home);
        box.git("remote","set-url","origin",`git://127.0.0.1:${line.port}/원격.git`);
        const one = save("1"); line.mode = "cut";
        expect(await f.go(push)).toEqual({state:"done",head:one,branch:"main",note:"answer-lost"});
        expect([inBare("rev-parse","main"),line.writes]).toEqual([one,1]);
        // What else the user has to know does not hide that the answer was lost.
        const lock = join(box.root,".git/config.lock"), next = save("1b");
        writeFileSync(lock,""); line.mode = "cut";
        const {note} = await f.go({...push,upstream:true});
        rmSync(lock);
        expect([inBare("rev-parse","main"),note]).toEqual([next,expect.stringMatching(/^연결이 끊겼지만 .*연결하지 못했습니다/)]);
        // This time the remote cannot be asked either.
        const two = save("2"), {ids} = await f.preview(push), id = randomUUID();
        line.mode = "cut"; line.after = "closed";
        expect(await code(f.run(push,ids,id))).toBe("unconfirmed");
        expect(await code(f.run(push,ids,id))).toBe("unconfirmed");
        expect(inBare("rev-parse","main")).toBe(two);
        line.mode = "open"; f = box.feature();
        expect(await f.run(push,ids,id)).toEqual({state:"done",head:two,branch:"main"});
        expect([inBare("rev-parse","main"),line.writes]).toEqual([two,3]);
        expect(await code(f.go(push))).toBe("up-to-date");
    } finally { line.stop(); }
});

it("passes on why a remote gave no answer before a push, without the login in its address", async () => {
    save("1");
    box.git("remote","set-url","origin","file://kim:secret@localhost/" + box.home.replaceAll("\\","/").replace(/^\//,"") + "/nowhere");
    const error = await f.preview(push).catch(e => e);
    expect(error).toMatchObject({code:"remote-unreachable",details:{output:expect.stringMatching(/nowhere/)}});
    expect(error.details.output).not.toContain("secret");
    expect(await f.services.git!.publish!(f.base.project,f.base.checkout).catch(e => e)).toMatchObject({code:"remote-unreachable",details:{output:expect.stringMatching(/nowhere/)}});
});

it("says that a branch is not connected with its remote if Git could not write that", async () => {
    const head = save("1"), config = join(box.root,".git/config"), said = {state:"done",note:expect.stringContaining("연결하지 못했습니다")};
    await f.go({...push,target:"team"}); await f.go({kind:"fetch",remote:"origin"});
    writeFileSync(config + ".lock","");
    expect(await f.go({...push,upstream:true})).toMatchObject({...said,head});
    expect(inBare("rev-parse","main")).toBe(head);
    const request = {kind:"branch-create" as const,name:"mine",from:head,track:"refs/remotes/origin/team",switch:true};
    expect(await f.go(request)).toMatchObject({...said,branch:"mine"});
    expect(box.git("branch","--show-current")).toBe("mine");
    rmSync(config + ".lock");
    expect((await f.go({...request,name:"other"})).note).toBeUndefined();
    expect(box.git("rev-parse","--abbrev-ref","other@{upstream}")).toBe("origin/team");
});

it.skipIf(process.platform === "win32")("does not publish another branch that the folder was switched to while the remote answered", async () => {
    save("1"); await f.go(push); box.git("switch","-qc","job"); save("2"); box.git("branch","job2","main");
    const publish = () => f.services.git!.publish!(f.base.project,f.base.checkout), bin = join(box.home,"bin"), real = realProgram("git"), path = process.env.PATH;
    mkdirSync(bin);
    script(join(bin,"git"),`case " $* " in *" ls-remote --symref "*) mkdir "${box.home}/once" 2>/dev/null && "${real}" -C "${box.root}" switch -q job2;; esac\nexec "${real}" "$@"\n`);
    vi.stubEnv("PATH",bin + delimiter + path);
    expect(await code(publish())).toBe("changed");
    expect(inBare("branch","--list")).toBe("* main");
    box.git("switch","-q","job");
    expect(await publish()).toMatchObject({branch:"job",base:"main"});
    expect(inBare("log","-1","--format=%s","job")).toBe("2");
});

it("tells what a deleted branch followed, so that it follows the same when it is made again", async () => {
    const head = save("1"), upstream = (name: string) => box.git("rev-parse","--abbrev-ref",name + "@{upstream}");
    await f.go({...push,target:"team"}); await f.go({kind:"fetch",remote:"origin"});
    box.git("branch","-q","mine","--track","origin/team"); box.git("branch","-q","near","--track","main");
    box.git("commit","-q","--allow-empty","-m","2"); box.git("branch","-q","alone");
    // The remote branch went on, but the branch comes back at its own commit.
    await f.go({...push,target:"team"});
    // This remote is fetched to a place of another name.
    box.git("config","remote.fork.url",box.git("remote","get-url","origin")); box.git("config","remote.fork.fetch","+refs/heads/*:refs/remotes/apart/*");
    box.git("fetch","-q","fork"); box.git("branch","-q","other","--track","apart/team"); box.git("branch","-qf","other",head);
    for (const [name,remote,merge,short] of [["mine","origin","refs/heads/team","origin/team"],["near",".","refs/heads/main","main"],["other","fork","refs/heads/team","apart/team"]]) {
        const gone = await f.go({kind:"branch-delete",branch:"refs/heads/" + name});
        expect(gone).toMatchObject({head,upstream:{remote,merge}});
        await f.go({kind:"branch-create",name,from:gone.head!,restore:gone.upstream});
        expect([box.git("rev-parse",name),upstream(name)]).toEqual([head,short]);
    }
    expect((await f.go({kind:"branch-delete",branch:"refs/heads/alone"})).upstream).toBeUndefined();
    // Without its remote the branch still comes back, because nothing else may lead to its commits.
    const lost = await f.go({kind:"branch-delete",branch:"refs/heads/other"});
    box.git("remote","remove","fork");
    expect(await f.go({kind:"branch-create",name:"other",from:lost.head!,restore:lost.upstream})).toMatchObject({state:"done",note:expect.stringContaining("fork")});
    expect([box.git("rev-parse","other"),box.git("config","--list").includes("branch.other.")]).toEqual([head,false]);
});

it("remembers for one branch only that its work goes to a branch of another name", async () => {
    save("1"); await f.go({...push,target:"team"}); await f.go({kind:"fetch",remote:"origin"});
    const begin = (name: string) => { box.git("switch","-q","-c",name,"--track","origin/team"); }, meant = async () => (await f.status()).meant;
    begin("fix"); save("2");
    expect(await meant()).toBeUndefined();
    // Without the wish to go on like this it is only this one push.
    await f.go({kind:"push",remote:"origin",target:"team"});
    expect(await meant()).toBeUndefined();
    save("3"); await f.go({kind:"push",remote:"origin",target:"team",upstream:true});
    expect(await meant()).toBe(true);
    await f.go({kind:"branch-rename",branch:"refs/heads/fix",name:"repair"});
    expect(await meant()).toBe(true);
    // It follows something else now.
    box.git("branch","-q","--set-upstream-to","main");
    expect(await meant()).toBeUndefined();
    box.git("branch","-q","--set-upstream-to","origin/team");
    // Another branch of the same name is other work.
    box.git("switch","-q","main"); box.git("branch","-q","-D","repair"); begin("repair");
    expect(await meant()).toBeUndefined();
});
