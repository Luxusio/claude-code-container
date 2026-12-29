import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mountMarker } from "../mount-marker.js";
import * as asking from "../git/adapters/run.js";
import * as looking from "../git/adapters/repository.js";
import type { Status } from "../git/domain/model.js";
import { gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

vi.mock("../git/adapters/repository.js",async original => {
    const real = await original<typeof looking>();
    return {...real,snapshot:vi.fn(real.snapshot)};
});
vi.mock("../git/adapters/run.js",async original => {
    const real = await original<typeof asking>();
    return {...real,read:vi.fn(real.read)};
});
let box: GitSandbox, f: ReturnType<GitSandbox["feature"]>;
beforeEach(() => { box = gitSandbox(); f = box.feature(); });
afterEach(() => box.close());
const save = (name: string, content: string) => { box.put(name,content); box.git("add",name); box.git("commit","-qm",name); };
const summary = () => f.services.git!.summary(f.base.project,f.base.checkout);

it("does not take another repository in the folder for a change, nor for a list that was cut", async () => {
    save("a","1\n");
    mkdirSync(join(box.root,"example"));
    execFileSync("git",["init","-q"],{cwd:join(box.root,"example")});
    expect(await f.status()).toMatchObject({changes:[],truncated:false,unlisted:0});
    expect((await summary()).dirty).toBe(false);
    box.put("a","2\n");
    expect((await f.status()).changes.map(row => row.path)).toEqual(["a"]);
    expect((await summary()).dirty).toBe(true);
});

it("does not take the file with which CCC checks a container for a change of the user", async () => {
    save("a","1\n");
    box.put(mountMarker("0".repeat(32)),"x"); box.put("mine","1\n");
    expect((await f.status()).changes.map(row => row.path)).toEqual(["mine"]);
});

it.runIf(process.platform === "linux")("counts files whose name is not UTF-8 apart from a list that was cut", async () => {
    save("a","1\n");
    writeFileSync(Buffer.concat([Buffer.from(box.root + "/"),Buffer.from([0x62,0xff])]),"x");
    expect(await f.status()).toMatchObject({changes:[],truncated:false,unlisted:1});
    expect((await summary()).dirty).toBe(true);
    // A stash takes new files along only if the user wants that.
    box.put("a","2\n");
    const about = async (untracked: boolean) => (await f.preview({kind:"stash",message:"",untracked})).warnings;
    expect([await about(false),await about(true)]).toEqual([[],["이름을 표시할 수 없는 변경 1개도 함께 들어갑니다."]]);
});

it("stages everything that it lists in one request", async () => {
    for (let i = 0; i < 600; i++) box.put("old/" + i,"1\n");
    box.git("add","-A"); box.git("commit","-qm","many");
    for (let i = 0; i < 600; i++) { box.put("old/" + i,"2\n"); box.put("new/" + i,"1\n"); }
    const {changes,truncated} = await f.status();
    expect([changes.length,truncated]).toEqual([1200,false]);
    await f.stage(changes);
    expect(box.git("diff","--cached","--name-only").split("\n")).toHaveLength(1200);
});

it("answers after a change with what is there after it, also while an earlier look still goes on", async () => {
    save("a","1\n"); box.put("a","2\n");
    const rows = await f.rows("a"), real = await vi.importActual<typeof looking>("../git/adapters/repository.js");
    let goOn = () => {};
    const held = new Promise<void>(done => { goOn = done; setTimeout(done,20000).unref(); });
    vi.mocked(looking.snapshot).mockImplementationOnce(async repo => { const now = await real.snapshot(repo); await held; return now; });
    const early = f.api<Status>("gitStatus");
    await vi.waitFor(() => expect(vi.mocked(looking.snapshot).mock.results.length).toBeGreaterThan(1));
    await f.stage(rows);
    expect((await f.status()).changes.map(row => row.layer)).toEqual(["staged"]);
    goOn();
    expect((await early).changes.map(row => row.layer)).toEqual(["unstaged"]);
});

it("tells of one moment, although the last conflict is solved while it looks", async () => {
    save("old","1\n2\n3\n"); save("a","1\n");
    box.git("switch","-qc","side"); save("a","side\n"); box.git("switch","-q","main"); save("a","main\n");
    expect(() => box.git("merge","side")).toThrow();
    box.git("mv","old","new");
    const real = await vi.importActual<typeof asking>("../git/adapters/run.js"), read = vi.mocked(asking.read);
    let solved = false;
    read.mockImplementation(async (...asked) => {
        if (!solved && (asked[1] as readonly string[]).includes("--no-renames")) { solved = true; box.put("a","both\n"); box.git("add","a"); }
        return real.read(...asked);
    });
    const now = await f.status().finally(() => read.mockImplementation(real.read));
    expect([solved,now.conflicts,now.changes.map(row => [row.path,row.code])]).toEqual([true,0,[["a","M"],["new","R"]]]);
    expect(now.stamp).toBe((await f.status()).stamp);
});

it("does not hand on what a look has found that began before a change made here and ended after it", async () => {
    save("a","1\n"); box.put("a","2\n");
    const rows = await f.rows("a"), real = await vi.importActual<typeof looking>("../git/adapters/repository.js");
    let goOn = () => {};
    const held = new Promise<void>(done => { goOn = done; setTimeout(done,20000).unref(); }), before = vi.mocked(looking.snapshot).mock.calls.length;
    vi.mocked(looking.snapshot).mockImplementationOnce(async repo => { const now = await real.snapshot(repo); await held; return now; });
    const early = f.status();
    await vi.waitFor(() => expect(vi.mocked(looking.snapshot).mock.calls.length).toBeGreaterThan(before));
    await f.stage(rows);
    const now = await f.status(), told = box.seen.length;
    goOn(); await early;
    expect(await f.api("gitStatus",{heard:true})).toEqual(now);
    expect(box.seen.length).toBe(told);
});

it("answers whoever heard of a change with what the look has found that told of it, so that looks do not cause each other", async () => {
    save("a","1\n");
    const {stamp} = await f.status(), looks = () => vi.mocked(looking.snapshot).mock.calls.length, told = () => box.seen.filter(e => e.type === "git.changed" && e.data?.outside).length;
    box.put("b","1\n");
    const found = await f.status(), before = looks();
    expect([told(),found.changes.map(row => row.path)]).toEqual([1,["b"]]);
    // The program goes on changing files while everybody hears of the first one.
    box.put("c","1\n");
    expect(await f.api<Status>("gitStatus",{known:stamp,heard:true})).toEqual(found);
    expect(await f.api("gitStatus",{known:found.stamp,heard:true})).toEqual({unchanged:true});
    expect([looks(),told()]).toEqual([before,1]);
    // Whoever asks by themselves gets the state of now, and so does everybody after a change made here.
    expect((await f.status()).changes.map(row => row.path)).toEqual(["b","c"]);
    await f.stage(await f.rows("b"));
    expect((await f.api<Status>("gitStatus",{heard:true})).changes.map(row => row.layer).sort()).toEqual(["staged","untracked"]);
});

it("does not guess the folder of a session that did not name one", async () => {
    save("a","1\n"); box.git("branch","job");
    box.running.push({id:"old",title:"older client",state:"running",refs:{}});
    const warnings = async () => (await f.preview({kind:"switch",branch:"refs/heads/job"})).warnings;
    expect(await warnings()).toEqual(["이 폴더에서 실행 중인 세션을 확인하지 못했습니다."]);
    expect((await f.api<{repositories: {sessions: number}[]}>("gitRepositories")).repositories.map(r => r.sessions)).toEqual([0]);
    box.running.push({id:"new",title:"here",state:"running",refs:{checkouts:[f.base.checkout],cwdRef:f.base.checkout}});
    expect(await warnings()).toEqual([expect.stringContaining("세션 1개")]);
});

it("looks only a few times while the list is cut or the conflicts come and go", async () => {
    save("old","1\n2\n3\n"); save("a","1\n");
    box.git("switch","-qc","side"); save("a","side\n"); box.git("switch","-q","main"); save("a","main\n");
    expect(() => box.git("merge","side")).toThrow();
    const real = await vi.importActual<typeof asking>("../git/adapters/run.js"), read = vi.mocked(asking.read);
    let looks = 0;
    for (const truncated of [true,false]) {
        looks = 0;
        // The second list has no conflict: it lies behind the cut, or was just solved.
        read.mockImplementation(async (...asked) => {
            const found = await real.read(...asked);
            if (!(asked[1] as readonly string[]).includes("--no-renames")) return found;
            if (++looks > 20) throw new Error("It never ends.");
            return {...found,truncated,out:Buffer.from(found.out.toString().split("\0").filter(row => !row.startsWith("u ")).join("\0"))};
        });
        const now = await f.status().finally(() => read.mockImplementation(real.read));
        expect([looks,now.conflicts]).toEqual(truncated ? [1,1] : [4,0]);
    }
});

it("looks for renamed files between two commits once, not in the preview of a switch and in the switch again", async () => {
    save("a","1\n2\n3\n"); box.git("switch","-qc","side"); box.git("mv","a","b"); box.git("commit","-qm","b"); box.git("switch","-q","main");
    const {read} = asking, searches = () => vi.mocked(read).mock.calls.filter(([,args]) => (args as readonly string[]).includes("-M")).length, before = searches();
    const there = {kind:"switch" as const,branch:"refs/heads/side"}, {ids,facts} = await f.preview(there);
    expect(facts.files).toEqual([{code:"R",from:"a",path:"b"}]);
    expect(await f.run(there,ids)).toMatchObject({state:"done",branch:"side"});
    expect(searches() - before).toBe(1);
    // Of other commits it is another question.
    expect((await f.preview({kind:"switch",branch:"refs/heads/main"})).facts.files).toEqual([{code:"R",from:"b",path:"a"}]);
});

it("looks at the folder once when a switch runs, right before it", async () => {
    save("a","1\n"); box.git("branch","side");
    const there = {kind:"switch" as const,branch:"refs/heads/side"}, {ids} = await f.preview(there);
    vi.mocked(looking.snapshot).mockClear();
    expect(await f.run(there,ids)).toMatchObject({state:"done",branch:"side"});
    // On Windows once more, for files that a program kept from being written.
    expect(vi.mocked(looking.snapshot)).toHaveBeenCalledTimes(process.platform === "win32" ? 2 : 1);
});

it("lists the index for submodules once, although several questions come at the same time, and asks for remotes only if a setting names one", async () => {
    save("a","1\n");
    const told = join(box.home,"told"); mkdirSync(told);
    appendFileSync(join(box.home,"gitconfig"),"[trace2]\n\teventTarget = " + told.replaceAll("\\","/") + "\n");
    await Promise.all([f.status(),f.status(),f.api("gitReferences"),f.api("gitGraph",{from:0,count:10})]);
    const asked = (command: RegExp) => readdirSync(told).filter(name => command.test(readFileSync(join(told,name),"utf8"))).length;
    expect(asked(/"event":"start".*"ls-files","--stage"/)).toBe(1);
    const remotes = () => asked(/"event":"start".*"remote"\]/), before = remotes();
    await f.status();
    expect(remotes()).toBe(before);
    box.git("remote","add","mine",box.home); box.git("config","remote.pushDefault","mine");
    expect(await f.status()).toMatchObject({pushRemote:"mine"});
    expect(remotes()).toBe(before + 1);
});

it("tells how many files are staged while Git still works", async () => {
    box.put(".gitattributes","*.txt filter=slow\n"); box.git("add","-A"); box.git("commit","-qm","x");
    appendFileSync(join(box.home,"gitconfig"),"[filter \"slow\"]\n\tclean = \"sleep 0.12; cat\"\n");
    // Git writes its lines in blocks of 4 KB.
    for (let i = 0; i < 40; i++) box.put("a".repeat(180) + i + ".txt",i + "\n");
    const {changes} = await f.status();
    expect((await f.stage(changes)).state).toBe("done");
    const told = box.seen.filter(e => e.type === "git.progress").map(e => e.data!);
    expect(told.length).toBeGreaterThan(0);
    for (const {kind,done,total} of told) expect([kind,total,Number(done) > 0 && Number(done) < 40]).toEqual(["stage",40,true]);
},30000);

it("foresees a merge once for its preview and the merge itself, and anew once a hook is another one", async () => {
    save("a","1\n"); box.git("switch","-qc","side"); save("b","1\n"); box.git("switch","-q","main"); save("c","1\n");
    box.hook("pre-merge-commit","exit 0\n");
    const told = join(box.home,"told"); mkdirSync(told);
    appendFileSync(join(box.home,"gitconfig"),"[trace2]\n\teventTarget = " + told.replaceAll("\\","/") + "\n");
    const forecasts = () => readdirSync(told).filter(name => /"event":"start".*"merge-tree"/.test(readFileSync(join(told,name),"utf8"))).length;
    const wanted = {kind:"merge" as const,source:"refs/heads/side",mode:"ff" as const};
    await f.preview(wanted);
    expect(forecasts()).toBe(1);
    box.hook("pre-merge-commit","exit 0 # other\n");
    const {ids} = await f.preview(wanted);
    expect(forecasts()).toBe(2);
    expect((await f.run(wanted,ids)).state).toBe("done");
    expect([forecasts(),box.get("b")]).toEqual([2,"1\n"]);
});
