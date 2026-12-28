import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { linked } from "../git/adapters/links.js";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

let box: GitSandbox, f: ReturnType<GitSandbox["feature"]>;
beforeEach(() => { box = gitSandbox(); f = box.feature(); });
afterEach(() => box.close());

const save = (name: string, content: string, message = name) => { box.put(name,content); box.git("add",name); box.git("commit","-qm",message); return box.git("rev-parse","HEAD"); };
const inside = (folder: string, ...args: string[]) => execFileSync("git",args,{cwd:folder,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trimEnd();
/** Another repository beside this one. */
function other(name: string) {
    const folder = join(box.home,name);
    mkdirSync(folder);
    inside(folder,"init","-q"); writeFileSync(join(folder,"page"),"1\n"); inside(folder,"add","page"); inside(folder,"commit","-qm","page");
    return folder;
}

describe("a commit hook that works in another repository", () => {
    it("leaves the staging of both alone", async () => {
        save("a","1\n");
        const docs = other("docs"), clone = other("clone");
        box.hook("post-commit",`cd ../docs && echo 2 > page && git add page && git commit -qm synced\n`);
        box.hook("pre-commit",`cd ../clone && echo 2 > page && git commit -qam synced\n`);
        box.put("a","2\n"); box.put("b","1\n");
        await f.stage(await f.rows("a"));
        await f.go({kind:"commit",message:"x"});
        expect([box.git("status","--porcelain"),box.git("ls-files"),box.git("show","--format=","--name-only","HEAD")]).toEqual(["?? b","a","a"]);
        for (const folder of [docs,clone]) expect([inside(folder,"status","--porcelain"),inside(folder,"show","HEAD:page"),inside(folder,"log","-1","--format=%s")]).toEqual(["","2","synced"]);
    });
    it("commits what a hook stages, and names it", async () => {
        save("a","1\n");
        box.hook("pre-commit","echo tidy > a && git add a\n");
        box.put("a","2\n");
        await f.stage(await f.rows("a"));
        const outcome = await f.go({kind:"commit",message:"x"});
        expect([outcome.altered?.map(file => file.path),box.git("show","HEAD:a"),box.git("status","--porcelain")]).toEqual([["a"],"tidy",""]);
    });
});

describe("a .git that leads to another repository", () => {
    it("is asked about before anything changes there", async () => {
        save("a","1\n");
        const victim = other("victim"), head = inside(victim,"rev-parse","HEAD");
        renameSync(join(box.root,".git"),join(box.home,"before"));
        writeFileSync(join(box.root,".git"),"gitdir: " + join(victim,".git") + "\n");
        const {untrusted} = await f.status(), request = {kind:"branch-create",name:"x",from:head,switch:false} as const;
        expect(untrusted?.commands).toEqual([expect.stringContaining(join(victim,".git"))]);
        expect(await code(f.go(request))).toBe("untrusted");
        expect(() => linked(box.root)).toThrow(expect.objectContaining({code:"not-permitted"}));
        expect(inside(victim,"branch","--format=%(refname:short)")).toBe("main");
        await f.api("gitTrust",{id:untrusted!.id});
        expect((await f.status()).untrusted).toBeUndefined();
        expect(linked(box.root).directory).toBe(join(victim,".git"));
        expect((await f.go(request)).state).toBe("done");
        // Another one is another question.
        writeFileSync(join(box.root,".git"),"gitdir: " + join(other("second"),".git") + "\n");
        expect((await f.status()).untrusted?.commands).toHaveLength(1);
    });
    it("needs no question if that one knows the folder, or lies in it", async () => {
        save("a","1\n");
        const copy = join(box.home,"copy");
        box.git("worktree","add","-q",copy);
        expect(linked(copy).kind).toBe("worktree");
        const library = other("library"), sub = join(box.root,"sub");
        box.git("submodule","add","-q",library,"sub");
        expect(linked(sub).directory).toBe(join(box.root,".git/modules/sub"));
        renameSync(join(box.root,".git"),join(box.root,".bare"));
        writeFileSync(join(box.root,".git"),"gitdir: ./.bare\n");
        expect((await f.status()).untrusted).toBeUndefined();
        expect(linked(box.root).directory).toBe(join(box.root,".bare"));
    });
    it("needs no question for a submodule with a sparse checkout, or one whose name Git writes in quotes", () => {
        save("a","1\n");
        for (const name of ["sub","one # two"]) {
            const library = other("library " + name);
            mkdirSync(join(library,"docs")); writeFileSync(join(library,"docs/x"),"1\n"); inside(library,"add","docs"); inside(library,"commit","-qm","docs");
            box.git("submodule","add","-q",library,name);
            const sub = join(box.root,name);
            inside(sub,"sparse-checkout","set","--cone","docs");
            expect(linked(sub).directory).toBe(join(box.root,".git/modules",name));
        }
    });
    it.skipIf(process.platform === "win32")("counts also as a link", () => {
        const victim = other("victim");
        rmSync(join(box.root,".git"),{recursive:true});
        symlinkSync(join(victim,".git"),join(box.root,".git"));
        expect(() => linked(box.root)).toThrow(/gitdir: /);
    });
});

describe("a message with a line that begins like a comment", () => {
    const body = "#12 fix\n\n# not a comment\nmore\n\n#last";
    /** `side` and `main` both change `a`, and two commits follow on `main`. */
    function both(message: string) {
        save("a","1\n");
        box.git("switch","-qc","side"); save("a","side\n");
        box.git("switch","-q","main");
        box.put("a","main\n"); box.git("commit","-qam",message,"--author","누구 <who@example.org>","--date","2020-01-02T03:04:05Z");
        save("b","1\n","#13 next");
    }
    const solve = () => { box.put("a","both\n"); box.git("add","a"); }, said = (at: string) => box.git("log","-1","--format=%an %aI%n%B",at);
    const own = "누구 2020-01-02T03:04:05+00:00\n";

    it.each([["whole",body],["alone","#12 fix"]])("stays as a %s after a rebase went on", async (_,message) => {
        both(message);
        expect((await f.go({kind:"rebase",onto:"refs/heads/side"})).state).toBe("conflict");
        solve();
        expect((await f.go({kind:"continue"})).state).toBe("done");
        expect([said("HEAD~1").replace("Z\n","+00:00\n"),box.git("log","-1","--format=%B"),(await f.status()).operation]).toEqual([own + message,"#13 next",undefined]);
    });
    it("gets no help of Git with it, whatever way of cleaning the user has chosen", async () => {
        box.git("config","commit.cleanup","scissors");
        both(body);
        expect((await f.go({kind:"rebase",onto:"refs/heads/side"})).state).toBe("conflict");
        solve();
        expect((await f.go({kind:"continue"})).state).toBe("done");
        expect(box.git("log","-1","--format=%B","HEAD~1")).toBe(body);
    });
    it("stays after a cherry-pick, alone and in a series", async () => {
        both(body);
        box.git("switch","-q","side");
        expect((await f.go({kind:"cherry-pick",commit:box.git("rev-parse","main~1")})).state).toBe("conflict");
        solve();
        expect((await f.go({kind:"continue"})).state).toBe("done");
        expect([said("HEAD").replace("Z\n","+00:00\n"),(await f.status()).operation]).toEqual([own + body,undefined]);
        box.git("reset","-q","--hard","HEAD~1");
        expect(() => box.git("cherry-pick","main~2..main")).toThrow();
        solve();
        expect((await f.go({kind:"continue"})).state).toBe("done");
        expect([said("HEAD~1").replace("Z\n","+00:00\n"),box.git("log","-1","--format=%s"),(await f.status()).operation]).toEqual([own + body,"#13 next",undefined]);
    });
});

describe("a rebase onto the remote branch", () => {
    it("leaves out what the remote has had and removed, and says so", async () => {
        const kept = save("a","1\n"), remote = join(box.home,"remote.git");
        box.git("init","-q","--bare",remote); box.git("remote","add","origin",remote);
        const secret = save("secret","1\n");
        box.git("push","-qu","origin","main");
        save("mine","1\n");
        // Somebody takes the second commit back and goes on.
        box.git("push","-qf","origin",box.git("commit-tree","-m","theirs","-p",kept,kept + "^{tree}") + ":main"); box.git("fetch","-q");
        const request = {kind:"rebase",onto:"refs/remotes/origin/main"} as const, shown = await f.preview(request);
        expect([shown.facts.commits?.map(commit => commit.subject),shown.warnings.join()]).toEqual([["mine"],expect.stringContaining(secret.slice(0,8))]);
        expect((await f.go(request)).state).toBe("done");
        expect(box.git("log","--format=%s")).toBe("mine\ntheirs\na");
        expect(readFileSync(join(box.root,"mine"),"utf8")).toBe("1\n");
    });
});

describe("a folder without a commit", () => {
    let head: string;
    beforeEach(() => {
        const team = other("team");
        head = inside(team,"rev-parse","HEAD");
        box.git("remote","add","origin",team); box.git("fetch","-q");
    });
    const clean = async () => [box.git("rev-parse","HEAD"),box.get("page"),box.git("status","--porcelain"),(await f.status()).branch];
    const track = () => ({kind:"branch-create",name:"main",from:head,track:"refs/remotes/origin/main"} as const);

    it.each([true,false])("gets the files of the branch that it is on, with switch %s", async change => {
        expect((await f.go({...track(),switch:change})).state).toBe("done");
        expect([await clean(),box.git("rev-parse","--abbrev-ref","@{upstream}")]).toEqual([[head,"1\n","","main"],"origin/main"]);
    });
    it.each([{kind:"merge",source:"refs/remotes/origin/main",mode:"no-ff"},{kind:"rebase",onto:"refs/remotes/origin/main"}] as const)("can pull by $kind", async request => {
        expect((await f.preview(request)).facts.commitCount).toBe(1);
        expect((await f.go(request)).state).toBe("done");
        expect(await clean()).toEqual([head,"1\n","","main"]);
    });
    it("loses neither what is staged nor a file of the user", async () => {
        box.put("page","mine\n");
        expect(await code(f.go({...track(),switch:true}))).not.toBe("done");
        box.git("add","page");
        for (const request of [{...track(),switch:true},{...track(),name:"next",switch:true},{kind:"merge",source:"refs/remotes/origin/main",mode:"ff"}] as const) expect(await code(f.go(request))).toBe("staged");
        expect([box.get("page"),box.git("show",":page")]).toEqual(["mine\n","mine"]);
    });
    it("keeps its branch free of commits that others make", async () => {
        const start = {from:head};
        expect((await f.preview({kind:"worktree-add",branch:"main",...start})).blocked?.code).toBe("branch-in-use");
        box.git("branch","-q","spare","origin/main");
        expect((await f.preview({kind:"branch-rename",branch:"refs/heads/spare",name:"main"})).blocked?.code).toBe("branch-in-use");
    });
});
