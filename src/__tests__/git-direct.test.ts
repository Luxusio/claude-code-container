import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { GraphPage, References } from "../git/domain/model.js";
import { gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

let box: GitSandbox, f: ReturnType<GitSandbox["feature"]>;
beforeEach(() => { box = gitSandbox(); f = box.feature(); });
afterEach(() => box.close());
const save = (name: string, content: string, message = name) => {
    box.put(name,content);
    box.git("add","-A");
    box.git("commit","-qm",message);
    return box.git("rev-parse","HEAD");
};
const reason = async (request: Parameters<typeof f.preview>[0]) => (await f.preview(request)).blocked?.code;

it("applies one commit of another branch, and its opposite", async () => {
    save("a","1\n");
    box.git("switch","-qc","side");
    const wanted = save("b","b\n","가져올 커밋");
    box.git("switch","-q","main");
    const base = save("c","c\n");
    const {facts,warnings,confirm} = await f.preview({kind:"cherry-pick",commit:wanted});
    expect([facts.commits?.map(c => c.subject),facts.files?.map(x => x.path),facts.conflicts,warnings,confirm]).toEqual([["가져올 커밋"],["b"],[],[],undefined]);
    const {state,head} = await f.go({kind:"cherry-pick",commit:wanted});
    expect([state,box.git("log","-2","--format=%s"),box.git("rev-parse",head + "^")]).toEqual(["done","가져올 커밋\nc",base]);
    expect(await reason({kind:"cherry-pick",commit:wanted})).toBe("up-to-date");
    expect(await reason({kind:"revert",commit:wanted}),"only the copy is in this branch").toBe("elsewhere");
    await f.go({kind:"revert",commit:head!});
    expect([existsSync(join(box.root,"b")),box.git("rev-list","--count","HEAD")]).toEqual([false,"4"]);
});

it("keeps edits that a cherry-pick would touch, and leaves a conflict to the user", async () => {
    save("a","1\n");
    box.git("switch","-qc","side");
    const other = save("a","side\n"), ignored = save("new","x\n");
    box.git("switch","-q","main");
    box.put("a","mine\n");
    expect(await reason({kind:"cherry-pick",commit:other})).toBe("overlap");
    box.git("add","a");
    expect(await reason({kind:"cherry-pick",commit:ignored})).toBe("staged");
    box.git("commit","-qm","mine");
    box.put(".git/info/exclude","new\n");
    box.put("new","secret\n");
    expect((await f.preview({kind:"cherry-pick",commit:ignored})).blocked,"Git would replace the ignored file").toBeDefined();
    expect(box.get("new")).toBe("secret\n");
    expect((await f.preview({kind:"cherry-pick",commit:other})).facts.conflicts).toEqual(["a"]);
    expect((await f.go({kind:"cherry-pick",commit:other})).state).toBe("conflict");
    expect((await f.status()).operation?.kind).toBe("cherry-pick");
    expect(await reason({kind:"cherry-pick",commit:ignored})).toBe("unfinished");
    await f.go({kind:"abort"});
    expect([box.get("a"),box.get("new")]).toEqual(["mine\n","secret\n"]);
});

it("does not lead a user who looks for the files of the first commit to losing them all", async () => {
    box.put("a","1\n");
    expect((await f.preview({kind:"stash",message:"되돌린 변경",untracked:true})).blocked).toMatchObject({code:"no-commit",message:expect.stringContaining("먼저 변경을 모두 저장(커밋)하세요")});
    const first = save("a","1\n"); save("a","2\n");
    const {blocked} = await f.preview({kind:"revert",commit:first});
    expect(blocked?.code).toBe("root-commit"); expect(blocked?.message).toMatch(/모두 지워지므로.*‘여기서 새 브랜치’/); expect(blocked?.message).not.toContain("git revert");
    await f.go({kind:"branch-create",name:"그때",from:first,switch:true});
    expect(box.get("a")).toBe("1\n");
});

it("takes back only the last commit, and leaves its content staged and every file as it is", async () => {
    const first = save("a","1\n"), second = save("a","2\n");
    box.put("a","3\n");
    box.put("b","new\n");
    expect(await reason({kind:"uncommit",commit:first})).toBe("moved");
    const seen = (await f.preview({kind:"uncommit",commit:second})).ids;
    expect(await f.run({kind:"uncommit",commit:second},seen)).toEqual({state:"done",head:first});
    expect([box.git("rev-parse","HEAD"),box.git("show",":a"),box.get("a"),box.get("b")]).toEqual([first,"2","3\n","new\n"]);
    expect(await reason({kind:"uncommit",commit:first})).toBe("root-commit");
    // Seen for a branch that has gone on since.
    box.git("commit","-qm","again");
    await expect(f.run({kind:"uncommit",commit:second},seen)).rejects.toMatchObject({code:"changed"});
});

it("asks before it takes back a commit that a remote already has", async () => {
    save("a","1\n");
    const second = save("a","2\n");
    box.git("update-ref","refs/remotes/origin/main",second);
    expect((await f.preview({kind:"uncommit",commit:second})).confirm?.field).toBe("published");
    await expect(f.go({kind:"uncommit",commit:second})).rejects.toMatchObject({code:"confirm"});
    await f.go({kind:"uncommit",commit:second,published:true});
    expect(box.git("log","--format=%s")).toBe("a");
});

it("makes a tag only under a free and valid name", async () => {
    const at = save("a","1\n");
    await f.go({kind:"tag-create",name:"v1",from:at});
    expect(box.git("rev-parse","refs/tags/v1")).toBe(at);
    expect(await reason({kind:"tag-create",name:"v1",from:at})).toBe("name-taken");
    await expect(f.preview({kind:"tag-create",name:"a..b",from:at})).rejects.toMatchObject({code:"invalid-name"});
});

it.runIf(process.platform === "linux")("says in plain words that a Korean name is too long for the disk", async () => {
    const at = save("a","1\n"), long = "가".repeat(100), refusal = {code:"invalid-name",message:expect.stringContaining("한글은 80자") as string};
    await expect(f.go({kind:"branch-create",name:long,from:at})).rejects.toMatchObject(refusal);
    await expect(f.go({kind:"tag-create",name:long,from:at})).rejects.toMatchObject(refusal);
    await f.go({kind:"branch-create",name:"가".repeat(80),from:at});
    await expect(f.go({kind:"branch-rename",branch:"refs/heads/" + "가".repeat(80),name:long})).rejects.toMatchObject(refusal);
});

it("takes a stash out of the list only once it is applied completely", async () => {
    save("a","1\n");
    const put = async (text: string) => {
        box.put("a",text);
        return (await f.go({kind:"stash",message:text.trim(),untracked:true})).head!;
    };
    const one = await put("one\n"), two = await put("two\n");
    expect(await f.go({kind:"stash-apply",stash:one,drop:true})).toEqual({state:"done"});
    expect([box.get("a"),(await f.api<References>("gitReferences")).stashes.map(s => s.sha)]).toEqual(["one\n",[two]]);
    box.git("commit","-qam","other");
    expect(await f.go({kind:"stash-apply",stash:two,drop:true})).toMatchObject({state:"conflict",note:expect.stringContaining("stash는 지우지 않았습니다")});
    expect((await f.api<References>("gitReferences")).stashes.map(s => s.sha)).toEqual([two]);
});

it("keeps the first lane for the present branch, and shows every stash as one line", async () => {
    const base = save("a","1\n");
    const stashes = ["one\n","two\n"].map(text => {
        box.put("a",text);
        box.put("fresh",text);
        box.git("stash","-u");
        return box.git("rev-parse","refs/stash");
    });
    box.git("switch","-qc","ahead");
    const ahead = save("b","1\n"), tip = save("b","2\n");
    box.git("switch","-q","main");
    const page = await f.api<GraphPage>("gitGraph",{from:0,count:50}), line = (sha: string) => page.rows.find(r => r.sha === sha)!;
    expect(page.rows.map(r => r.sha).sort(),"no helper commits of a stash").toEqual([base,ahead,tip,...stashes].sort());
    expect([...stashes].reverse().map(sha => line(sha).refs)).toEqual([[{name:"stash@{0}",kind:"stash"}],[{name:"stash@{1}",kind:"stash"}]]);
    expect(stashes.map(sha => line(sha).parents)).toEqual([[base],[base]]);
    expect(page.rows.at(-1)).toMatchObject({sha:base,lane:0});
    expect(page.rows.slice(0,-1).every(r => r.lane > 0)).toBe(true);
    // Up to there nothing but the uncommitted changes uses the lane.
    const joined = page.rows.findIndex(r => r.lane === 0 || r.out.includes(0));
    expect(page.work).toBe(joined);
    expect((await f.api<GraphPage>("gitGraph",{from:0,count:50,scope:"head"})).work).toBe(0);
});

it("does not hide that a hook runs for a commit", async () => {
    save("a","1\n");
    box.hook("pre-commit","exit 0\n");
    box.put("a","2\n");
    await f.stage(await f.rows("a"));
    expect((await f.preview({kind:"commit",message:"x"})).facts.hooks).toEqual(["pre-commit"]);
    expect(readFileSync(join(box.root,"a"),"utf8")).toBe("2\n");
});
