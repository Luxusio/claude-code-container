import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { CommitDetail, Conflict, DiffResult, GraphPage, Point, References, ReflogEntry } from "../git/domain/model.js";
import { RequestError } from "../../web/app/contract.js";
import { explain } from "../../web/app/errors.js";
import "../../web/app/messages.js";
import { guard } from "../repository/adapters/store.js";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

let box: GitSandbox, f: ReturnType<GitSandbox["feature"]>;
beforeEach(() => { box = gitSandbox(); f = box.feature(); });
afterEach(() => box.close());

const save = (name: string, content: string, message = name) => { box.put(name,content); box.git("add","-A"); box.git("commit","-qm",message); return box.git("rev-parse","HEAD"); };
const hook = (name: string, body: string) => box.hook(name,body);
const commit = (message: string) => ({kind:"commit" as const,message});
const conflicting = () => {
    save("f","base\n"); box.git("switch","-qc","side"); const side = save("f","side\n"); save("s","1\n");
    box.git("switch","-q","main"); const main = save("f","main\n"); return {side,main,tip:box.git("rev-parse","side")};
};

it("holds a commit back when someone else staged more, and commits exactly the confirmed files", async () => {
    save("a","1\n"); box.put("a","2\n"); box.put("b","AI\n"); box.put("c","left\n");
    await f.stage(await f.rows("a"));
    const seen = (await f.preview(commit("내 변경"))).ids; await f.status();
    box.git("add","b"); // another program
    await f.status();
    expect(box.seen.map(e => [e.type,e.data?.outside ?? false])).toEqual([["git.changed",false],["git.changed",true]]);
    const error = await f.run(commit("내 변경"),seen).catch(e => e);
    expect(error.code).toBe("changed"); expect(error.details.differs).toEqual(["index"]);
    expect(error.details.now.facts.files.map((x: {path: string}) => x.path)).toEqual(["a","b"]);
    expect(box.git("log","--format=%s")).toBe("a");
    box.git("rm","-q","--cached","b");
    const done = await f.go(commit("내 변경\n\n# 본문"));
    expect(done).toEqual({state:"done",head:box.git("rev-parse","HEAD")});
    expect(box.git("show","--format=%B","--name-only")).toBe("내 변경\n\n# 본문\n\n\na");
    expect((await f.status()).changes.map(r => r.path)).toEqual(["b","c"]);
});

it("names what is staged while a hook runs, and what a hook changed", async () => {
    save("a","1\n"); box.put("a","2\n"); await f.stage(await f.rows("a"));
    // The hook plays another program, which stages meanwhile. Git commits that as well, and only a private index could keep it out. But Git
    // names that one to the hooks, also where they work in another repository.
    hook("pre-commit","(unset GIT_INDEX_FILE; echo x > b; git add b)\n");
    expect((await f.go(commit("one"))).altered).toEqual([{path:"b",code:"A"}]);
    expect(box.git("show","--format=","--name-only")).toBe("a\nb");
    expect((await f.status()).changes).toEqual([]);
    // A formatter in the hook that adds its result to the commit.
    hook("pre-commit","echo formatted > a; git add a\n");
    box.put("a","3\n"); await f.stage(await f.rows("a"));
    const done = await f.go(commit("two"));
    expect(done.altered).toEqual([{path:"a",code:"M"}]);
    expect(box.git("show","HEAD:a")).toBe("formatted");
    expect((await f.status()).changes).toEqual([]);
});

it("shows a failing hook, commits nothing and stores neither message nor output", async () => {
    save("a","1\n"); box.put("a","2\n"); await f.stage(await f.rows("a"));
    hook("commit-msg","echo '검사 실패: https://me:pass@host/x' >&2; exit 1\n");
    const error = await f.go(commit("비밀 메시지")).catch(e => e);
    expect(error).toMatchObject({code:"commit-failed",details:{output:"검사 실패: https://host/x"}});
    expect((await f.status()).changes.map(r => r.layer)).toEqual(["staged"]);
    const records = readFileSync(join(box.home,".ccc/server/operations/records.json"),"utf8");
    expect(records).not.toMatch(/비밀|검사/);
    expect(readdirSync(join(box.root,".git")).join("\n")).not.toContain("ccc-index");
});

it("amends only with confirmation once a commit is on a remote, and repeats a request without a second commit", async () => {
    const first = save("a","1\n"); save("b","1\n"); box.git("update-ref","refs/remotes/origin/main","HEAD");
    expect(await code(f.go({...commit("new"),amend:true}))).toBe("confirm");
    const done = await f.go({...commit("new"),amend:true,rewrite:true});
    expect(box.git("rev-parse","HEAD^")).toBe(first); expect(done.head).toBe(box.git("rev-parse","HEAD"));
    box.put("c","1"); await f.stage(await f.rows("c"));
    const {ids} = await f.preview(commit("once")), id = randomUUID();
    const [x,y] = await Promise.all([f.run(commit("once"),ids,id),f.run(commit("once"),ids,id)]);
    expect(x).toEqual(y); expect(await f.run(commit("once"),ids,id)).toEqual(x);
    expect(box.git("rev-list","--count","HEAD")).toBe("3");
    // The server ended after Git had committed, before it stored the answer.
    const file = join(box.home,".ccc/server/operations/records.json"), state = JSON.parse(readFileSync(file,"utf8"));
    const record = state.content.find((r: {id: string}) => r.id === id); record.state = "started"; delete record.result; writeFileSync(file,JSON.stringify(state));
    expect(await box.feature().run(commit("once"),ids,id)).toEqual(x);
    record.state = "started"; box.git("reset","-q","--soft","HEAD^"); writeFileSync(file,JSON.stringify(state));
    expect(await code(box.feature().run(commit("once"),ids,id))).toBe("unconfirmed");
    expect(box.git("rev-list","--count","HEAD")).toBe("2");
});

it("starts a repository, commits the first change and merges without any remote", async () => {
    box.put("a","1"); await f.stage((await f.status()).changes); await f.go(commit("first"));
    const head = box.git("rev-parse","HEAD");
    await f.go({kind:"branch-create",name:"기능/one",from:head,switch:true});
    box.put("b","2"); await f.stage((await f.status()).changes); await f.go(commit("second"));
    await f.go({kind:"switch",branch:"refs/heads/main"});
    const look = await f.preview({kind:"merge",source:"refs/heads/기능/one",mode:"ff"});
    expect(look.facts).toMatchObject({fastForward:true,base:head,commitCount:1,files:[{path:"b",code:"A"}]});
    await f.go({kind:"merge",source:"refs/heads/기능/one",mode:"no-ff"});
    expect(box.git("log","-1","--format=%P").split(" ")).toHaveLength(2);
    expect(await code(f.go({kind:"merge",source:"refs/heads/기능/one",mode:"ff"}))).toBe("up-to-date");
    expect(box.git("remote")).toBe("");
    await f.go({kind:"branch-rename",branch:"refs/heads/기능/one",name:"done"});
    await f.go({kind:"branch-delete",branch:"refs/heads/done"});
    expect(box.git("branch","--format=%(refname:short)")).toBe("main");
    for (const name of ["-x","a..b","HEAD","@{-1}","a b"]) expect(await code(f.go({kind:"branch-create",name,from:head})),name).toBe("invalid-name");
});

it("predicts a conflict, keeps it over a server change, resolves by content and continues", async () => {
    const {tip} = conflicting(), objects = box.git("count-objects");
    const look = await f.preview({kind:"merge",source:"refs/heads/side",mode:"ff"});
    expect(look.facts.conflicts).toEqual(["f"]); expect(box.git("count-objects")).toBe(objects);
    expect(await f.run({kind:"merge",source:"refs/heads/side",mode:"ff"},look.ids)).toMatchObject({state:"conflict"});
    f = box.feature(); // a new server knows nothing but the repository
    const now = await f.status(), [row] = now.changes.filter(r => r.layer === "conflict");
    expect(now.operation).toMatchObject({kind:"merge",other:tip}); expect(now.conflicts).toBe(1);
    expect(await f.services.git!.summary(f.base.project,f.base.checkout)).toEqual({head:now.head,branch:"main",dirty:true,operation:"merge"});
    const c = await f.api<Conflict>("gitConflict",{id:row.id});
    expect([c.base.text,c.ours.text,c.theirs.text,c.result.editable]).toEqual(["base\n","main\n","side\n",true]);
    expect(await code(f.go({kind:"continue"}))).toBe("conflicts"); expect(await code(f.go(commit("x")))).toBe("conflicts");
    const seen = {[row.id]:row.seen};
    expect(await code(f.run({kind:"resolve",file:row.id,choice:"content",content:"<<<<<<< a\n"},seen))).toBe("confirm");
    await f.run({kind:"resolve",file:row.id,choice:"content",content:"둘 다\n"},seen);
    expect((await f.go({kind:"continue"})).state).toBe("done");
    expect(box.get("f")).toBe("둘 다\n"); expect(box.git("log","-1","--format=%P").split(" ")).toHaveLength(2);
    expect((await f.status()).operation).toBeUndefined();
});

it("leaves a file with single carriage returns to an editor, because a text field would rewrite them", async () => {
    conflicting(); await f.go({kind:"merge",source:"refs/heads/side",mode:"ff"});
    const editable = async () => { const [row] = (await f.status()).changes.filter(r => r.layer === "conflict"); return (await f.api<Conflict>("gitConflict",{id:row.id})).result.editable; };
    const text = box.get("f");
    expect(await editable()).toBe(true);
    box.put("f",text.replaceAll("\n","\r\n")); expect(await editable()).toBe(true);
    box.put("f",text + "a\rb\n"); expect(await editable()).toBe(false);
});

it("aborts a merge and asks again when files changed since", async () => {
    const {main} = conflicting(); await f.go({kind:"merge",source:"refs/heads/side",mode:"ff"});
    f = box.feature();
    const {ids} = await f.preview({kind:"abort"});
    box.put("f","edited meanwhile\n");
    expect(await code(f.run({kind:"abort"},ids))).toBe("changed");
    expect(await f.go({kind:"abort"})).toEqual({state:"done",head:main});
    expect(box.get("f")).toBe("main\n"); expect((await f.status()).operation).toBeUndefined();
});

it("rebases with continue, skip and abort after a server change", async () => {
    const {main,tip} = conflicting(); box.git("switch","-q","side");
    const look = await f.preview({kind:"rebase",onto:"refs/heads/main"});
    expect(look.facts).toMatchObject({commitCount:2,targetSha:main});
    for (const end of ["abort","skip","continue"] as const) {
        expect((await f.go({kind:"rebase",onto:"refs/heads/main"})).state).toBe("conflict");
        f = box.feature();
        const now = await f.status(), [row] = now.changes.filter(r => r.layer === "conflict");
        expect(now.operation).toMatchObject({kind:"rebase",branch:"side",other:main,original:tip,step:1,steps:2,current:{subject:"f"}});
        const c = await f.api<Conflict>("gitConflict",{id:row.id});
        expect([c.ours.text,c.theirs.text]).toEqual(["main\n","side\n"]); expect(c.theirs.label).toContain("다시 적용하는 커밋");
        if (end === "continue") await f.run({kind:"resolve",file:row.id,choice:"theirs"},{[row.id]:row.seen});
        expect((await f.go({kind:end})).state).toBe("done");
        const subjects = box.git("log","--reverse","--format=%s","main..side").split("\n");
        expect((await f.status()).branch).toBe("side");
        if (end === "abort") expect(box.git("rev-parse","HEAD")).toBe(tip);
        else expect(subjects).toEqual(end === "skip" ? ["s"] : ["f","s"]);
        if (end === "skip") box.git("reset","-q","--hard",tip);
    }
    box.git("update-ref","refs/remotes/origin/side","HEAD"); save("z","z\n"); box.git("switch","-q","main"); save("m2","m\n"); box.git("switch","-q","side");
    expect((await f.preview({kind:"rebase",onto:"refs/heads/main"})).confirm).toMatchObject({field:"published",message:expect.stringContaining("2개")});
    box.put("f","dirty\n"); expect((await f.preview({kind:"rebase",onto:"refs/heads/main"})).blocked?.code).toBe("dirty");
});

it("refuses a merge over uncommitted files and a switch when sessions appeared", async () => {
    conflicting(); box.git("reset","-q","--hard","HEAD^"); box.put("f","mine\n");
    expect(await code(f.go({kind:"merge",source:"refs/heads/side",mode:"ff"}))).toBe("overlap");
    expect(box.get("f")).toBe("mine\n");
    const {ids} = await f.preview({kind:"switch",branch:"refs/heads/side"});
    box.running.push({id:randomUUID(),title:"Claude",state:"running",refs:{checkouts:[f.base.checkout],cwdRef:f.base.checkout}});
    const error = await f.run({kind:"switch",branch:"refs/heads/side"},ids).catch(e => e);
    expect(error.details.differs).toEqual(["sessions"]); expect(error.details.now.warnings[0]).toContain("세션 1개");
    await expect(f.go({kind:"switch",branch:"refs/heads/side"})).rejects.toMatchObject({code:"switch-refused",
        message:"브랜치를 전환하지 못했습니다. 파일은 그대로입니다. 커밋하지 않은 변경이 그 브랜치의 내용과 겹칩니다. 먼저 커밋하거나 stash에 넣으세요: f"});
    expect(box.get("f")).toBe("mine\n"); expect(box.git("branch","--show-current")).toBe("main");
});

it("creates, protects and removes working copies", async () => {
    const head = save("a","1\n"); save(".gitignore",".env\n");
    const look = await f.preview({kind:"worktree-add",from:head,branch:"feature/새 작업".replace(" ","-")});
    expect(look.facts.path).toBe(join(box.home,"app--feature-새-작업"));
    const made = await f.run({kind:"worktree-add",from:head,branch:"feature/새-작업"},look.ids);
    const path = look.facts.path!, list = async () => (await f.api<References>("gitReferences")).worktrees;
    const [,copy] = await list();
    expect(copy).toMatchObject({path,checkout:made.checkout,here:false,main:false});
    expect((await f.preview({kind:"switch",branch:"refs/heads/feature/새-작업"})).blocked?.code).toBe("branch-in-use");
    expect((await f.preview({kind:"branch-delete",branch:"refs/heads/feature/새-작업"})).blocked?.code).toBe("branch-in-use");
    const remove = {kind:"worktree-remove" as const,worktree:copy.id};
    const {ids} = await f.preview(remove);
    writeFileSync(join(path,"new"),"x");
    expect(await code(f.run(remove,ids))).toBe("changed"); expect(await code(f.go(remove))).toBe("dirty");
    expect(existsSync(join(path,"new"))).toBe(true);
    rmSync(join(path,"new"));
    box.running.push({id:randomUUID(),title:"Shell",state:"running",refs:{checkouts:[f.base.checkout,made.checkout],cwdRef:f.base.checkout}});
    expect(await code(f.go(remove))).toBe("sessions"); box.running.pop();
    box.outside.add(path); expect(await code(f.go(remove))).toBe("in-use"); box.outside.clear();
    await f.go({kind:"worktree-lock",worktree:copy.id,locked:true}); expect(await code(f.go(remove))).toBe("locked");
    await f.go({kind:"worktree-lock",worktree:copy.id,locked:false});
    writeFileSync(join(path,".gitignore"),".env\n"); execFileSync("git",["add","."],{cwd:path}); execFileSync("git",["commit","-qm","i"],{cwd:path}); writeFileSync(join(path,".env"),"KEY");
    expect((await f.preview(remove)).facts.ignored).toEqual([".env"]); expect(await code(f.go(remove))).toBe("confirm");
    execFileSync("git",["switch","-q","--detach"],{cwd:path}); execFileSync("git",["commit","-q","--allow-empty","-m","loose"],{cwd:path});
    expect(await code(f.go({...remove,ignored:true}))).toBe("lost-commits");
    execFileSync("git",["switch","-q","feature/새-작업"],{cwd:path});
    await f.go({...remove,ignored:true});
    expect(existsSync(path)).toBe(false); expect(f.projects.list()[0].checkouts).toHaveLength(1);
    expect((await list())[0].main).toBe(true); expect(await code(f.go({kind:"worktree-remove",worktree:(await list())[0].id}))).toBe("main");
});

it("waits for forks and cleanups of the repositories area", async () => {
    const head = save("a","1\n"); let release = () => {}; const order: string[] = [];
    const held = guard(realpathSync(join(box.root,".git")),async () => { await new Promise<void>(r => { release = r; }); order.push("fork"); });
    const {ids} = await f.preview({kind:"branch-create",name:"x",from:head});
    const made = f.run({kind:"branch-create",name:"x",from:head},ids).then(() => order.push("branch"));
    box.put("b","1"); await f.stage(await f.rows("b")); order.push("stage"); // the index is not affected
    expect(box.git("branch","--format=%(refname:short)")).toBe("main");
    release(); await Promise.all([held,made]); expect(order).toEqual(["stage","fork","branch"]);
});

it("puts changes aside and finds lost commits again", async () => {
    save("a","1\n"); const lost = save("a","2\n","lost work"); box.git("reset","-q","--hard","HEAD^");
    const {entries} = await f.api<{entries: ReflogEntry[]}>("gitReflog");
    expect(entries.map(e => e.lost)).toEqual([false,true,false]); expect(entries[1]).toMatchObject({sha:lost,subject:"lost work"});
    await f.go({kind:"branch-create",name:"found",from:lost});
    expect((await f.api<{entries: ReflogEntry[]}>("gitReflog")).entries.some(e => e.lost)).toBe(false);
    expect((await f.preview({kind:"branch-delete",branch:"refs/heads/found"})).facts.lost?.map(c => c.sha)).toEqual([lost]);
    expect(await code(f.go({kind:"branch-delete",branch:"refs/heads/found"}))).toBe("confirm");
    box.put("a","mine\n"); box.put("keep","k"); const [row] = await f.rows("a");
    const {head} = await f.go({kind:"stash",message:"잠시",untracked:false,files:[row.id]});
    expect(box.get("a")).toBe("1\n"); expect(box.get("keep")).toBe("k");
    const {stashes} = await f.api<References>("gitReferences"); expect(stashes).toMatchObject([{sha:head,name:"stash@{0}"}]);
    await f.go({kind:"stash-apply",stash:head!}); expect(box.get("a")).toBe("mine\n");
    await f.go({kind:"stash-drop",stash:head!}); expect(box.git("stash","list")).toBe("");
    box.git("stash","store",head!); box.git("add","a"); box.git("commit","-qm","x"); box.put("a","else\n"); box.git("commit","-qam","y");
    expect((await f.go({kind:"stash-apply",stash:head!})).state).toBe("conflict"); expect((await f.status()).conflicts).toBe(1);
});

it("reads commits, both parents of a merge, search and stable lanes", async () => {
    const first = save("한글 이름","1\n","처음 [x]"); box.git("switch","-qc","side"); const side = save("s","1\n");
    box.git("switch","-q","main"); const main = save("m","1\n"); box.git("merge","-q","--no-ff","-m","merged","side"); box.git("tag","-a","v1","-m","t");
    const tip = box.git("rev-parse","HEAD");
    const detail = await f.api<CommitDetail>("gitCommitDetail",{commit:tip}); expect(detail.parents).toEqual([main,side]); expect(detail.files.map(x => x.path)).toEqual(["s"]);
    expect((await f.api<CommitDetail>("gitCommitDetail",{commit:tip,parent:side})).files.map(x => x.path)).toEqual(["m"]);
    expect((await f.api<CommitDetail>("gitCommitDetail",{commit:first})).files).toEqual([{path:"한글 이름",code:"A"}]);
    expect((await f.api<DiffResult>("gitCommitDiff",{to:first,path:"한글 이름"})).lines.at(-1)).toBe("+1");
    expect((await f.api<{commits: unknown[]}>("gitSearch",{words:"[X]"})).commits).toHaveLength(1);
    expect((await f.api<{commits: unknown[]}>("gitSearch",{words:"--all"})).commits).toHaveLength(0);
    const page = await f.api<GraphPage>("gitGraph",{from:0,count:100});
    expect(page.rows.map(r => r.lane)).toEqual([0,...page.rows.slice(1,3).map(r => r.sha === main ? 0 : 1),0]);
    expect(page.rows[0].refs).toEqual(expect.arrayContaining([{name:"main",kind:"head",current:true},{name:"v1",kind:"tag"}]));
    save("n","1\n"); const next = await f.api<GraphPage>("gitGraph",{from:0,count:10,locate:side});
    expect(next.graph).not.toBe(page.graph); expect(next.rows.find((_,i) => next.from + i === next.at)?.sha).toBe(side);
});

it("records the state at a moment of a conversation with submodules, and changes nothing", async () => {
    const sub = join(box.root,"sub"); mkdirSync(sub);
    const inside = (...args: string[]) => execFileSync("git",args,{cwd:sub,encoding:"utf8"}).trim();
    inside("init","-q"); inside("commit","-q","--allow-empty","-m","1"); const recorded = inside("rev-parse","HEAD");
    const head = save("a","1\n"); inside("commit","-q","--allow-empty","-m","2"); box.put("a","2\n");
    const session = randomUUID(); box.running.push({id:session,title:"Claude",state:"running",refs:{checkouts:[f.base.checkout],cwdRef:f.base.checkout}});
    const before = readFileSync(join(box.root,".git/index")), call = {session,requestId:randomUUID(),note:"리팩터링 전"};
    const point = await f.api<Point>("gitPointAdd",call);
    expect(point.states).toEqual([{checkout:f.base.checkout,name:"app",head,branch:"main",changes:2,submodules:[{path:"sub",recorded,actual:inside("rev-parse","HEAD"),state:"different"}]}]);
    expect(await f.api("gitPointAdd",call)).toEqual(point);
    expect((await box.feature().api<{points: Point[]}>("gitPointList",{session})).points).toEqual([point]);
    expect(readFileSync(join(box.root,".git/index"))).toEqual(before); expect(box.git("stash","list")).toBe("");
    await f.api("gitPointRemove",{id:point.id}); expect((await f.api<{points: Point[]}>("gitPointList")).points).toEqual([]);
});

it("switches, merges and shows commits in a clone without the content of old files", async () => {
    const lines = Array.from({length:30},(_,i) => "line " + i).join("\n") + "\n";
    box.put("a",lines); box.git("add","."); box.git("commit","-qm","base");
    box.git("switch","-qc","side"); box.git("mv","a","b"); box.put("b",lines + "more\n"); box.git("commit","-qam","moved");
    const moved = box.git("rev-parse","HEAD");
    box.git("switch","-q","main");
    // On a Mac, Git misses this one in the repository itself if its path has a letter such as "홍".
    box.git("config","--global","uploadpack.allowFilter","true");
    const all = join(box.home,"all"), part = join(box.home,"part");
    renameSync(join(box.root,".git"),all);
    execFileSync("git",["clone","-q","--filter=blob:none","file://" + all,part],{stdio:"pipe"});
    renameSync(join(part,".git"),join(box.root,".git"));
    box.git("reset","-q");
    const detail = await f.api<CommitDetail>("gitCommitDetail",{commit:moved});
    expect(detail.files.map(file => file.path).sort()).toEqual(["a","b"]);
    expect((await f.preview({kind:"merge",source:"refs/remotes/origin/side",mode:"ff"})).blocked).toBeUndefined();
    await f.go({kind:"merge",source:"refs/remotes/origin/side",mode:"ff"});
    expect([box.git("rev-parse","HEAD"),box.get("b")]).toEqual([moved,lines + "more\n"]);
});

it("warns that merge commits get lost only if Git does not make them again", async () => {
    save("a","1"); box.git("branch","base"); box.git("switch","-qc","side"); save("s","1"); box.git("switch","-q","main"); save("m","1"); box.git("merge","-q","--no-edit","side");
    box.git("switch","-q","base"); save("b","1"); box.git("switch","-q","main");
    const warnings = async () => (await f.preview({kind:"rebase",onto:"refs/heads/base"})).warnings.filter(text => text.includes("병합 커밋"));
    expect(await warnings()).toHaveLength(1);
    box.git("config","rebase.rebaseMerges","true");
    expect(await warnings()).toEqual([]);
    await f.go({kind:"rebase",onto:"refs/heads/base"});
    expect(box.git("rev-list","--merges","--count","HEAD")).toBe("1");
});

it("finds a stash once, without the commits that Git makes beside it", async () => {
    save("a","1\n","처음"); box.put("a","2\n"); box.put("new","1\n"); box.git("stash","push","-qu","-m","반쯤");
    const subjects = async (words: string) => (await f.api<{commits: {subject: string}[]}>("gitSearch",{words})).commits.map(c => c.subject);
    expect(await subjects("반쯤")).toEqual(["On main: 반쯤"]);
    expect(await subjects("index on")).toEqual([]);
    expect(await subjects("untracked files on")).toEqual([]);
});

it("names the present commit also without a branch", async () => {
    const first = save("a","1\n"); save("a","2\n");
    box.git("switch","-q","--detach",first);
    const {rows} = await f.api<GraphPage>("gitGraph",{scope:"all",from:0,count:10});
    expect(rows.map(r => r.refs.filter(ref => ref.current).map(ref => ref.name))).toEqual([[],["HEAD"]]);
});

it("avoids duplicated commit-failed title, uses branch-based default stash message, hides slash-remote HEAD, and publishes point events only on mutation (Batch 7)", async () => {
    // 1) commit-failed title vs body & silent hook guidance.
    save("a","1\n"); box.put("a","2\n"); await f.stage(await f.rows("a"));
    hook("commit-msg","echo '검사 실패' >&2; exit 1\n");
    const err1 = await f.go(commit("msg")).catch(e => e);
    const shown1 = explain(new RequestError(err1.code,err1.message,err1.details,{kind:"outside",original:err1.message}))!;
    expect(shown1.title).toBe("커밋하지 못했습니다");
    expect(shown1.text).not.toContain("커밋하지 못했습니다");
    expect(shown1.text).toContain("메시지는 그대로 남아 있습니다");
    hook("commit-msg","exit 1\n");
    const err2 = await f.go(commit("msg")).catch(e => e);
    const shown2 = explain(new RequestError(err2.code,err2.message,err2.details,{kind:"outside",original:err2.message}))!;
    expect(shown2.text.startsWith("메시지는 그대로 남아 있습니다.")).toBe(true);
    expect(shown2.text).toContain("pre-commit");
    rmSync(join(box.root,".git/hooks/commit-msg"),{force:true});

    // 2) Default stash message uses "<branch>에서 작업 중" (never "CCC").
    box.git("reset","-q","--hard");
    box.put("a","changed\n");
    await f.go({kind:"stash",message:"",untracked:false});
    const stashTitle = box.git("stash","list","--format=%gs");
    expect(stashTitle).toBe("On main: main에서 작업 중");
    expect(stashTitle).not.toContain("CCC");

    // 3) references() and graphPage() hide refs/remotes/team/origin/HEAD for slash-containing remote.
    const head = box.git("rev-parse","HEAD");
    box.git("remote","add","team/origin","https://example.test/team.git");
    box.git("update-ref","refs/remotes/team/origin/main",head);
    box.git("symbolic-ref","refs/remotes/team/origin/HEAD","refs/remotes/team/origin/main");
    const refs = await f.api<References>("gitReferences");
    expect(refs.remotes.map(r => r.ref)).toEqual(["refs/remotes/team/origin/main"]);
    const page = await f.api<GraphPage>("gitGraph",{scope:"all",from:0,count:10});
    expect(page.rows[0].refs.some(r => r.name.endsWith("/HEAD"))).toBe(false);

    // 4) gitPointAdd & gitPointRemove publish git.changed {points:true,session} only on actual add/remove.
    const session = randomUUID();
    box.running.push({id:session,title:"Claude",state:"running",refs:{checkouts:[f.base.checkout],cwdRef:f.base.checkout}});
    box.seen.length = 0;
    const reqId = randomUUID();
    const pt = await f.api<Point>("gitPointAdd",{session,requestId:reqId,note:"시점"});
    expect(box.seen).toEqual([expect.objectContaining({type:"git.changed",data:{points:true,session}})]);
    box.seen.length = 0;
    await f.api<Point>("gitPointAdd",{session,requestId:reqId,note:"시점"}); // idempotent replay -> no event
    expect(box.seen).toEqual([]);
    await f.api("gitPointRemove",{id:pt.id});
    expect(box.seen).toEqual([expect.objectContaining({type:"git.changed",data:{points:true,session}})]);
    box.seen.length = 0;
    await f.api("gitPointRemove",{id:randomUUID()}); // unknown id -> no event
    expect(box.seen).toEqual([]);
});
