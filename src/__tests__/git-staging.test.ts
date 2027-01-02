import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { DiffResult, Row } from "../git/domain/model.js";
import { parsePatch, selectLines } from "../git/domain/patch.js";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

let box: GitSandbox, f: ReturnType<GitSandbox["feature"]>;
beforeEach(() => { box = gitSandbox(); f = box.feature(); });
afterEach(() => box.close());

const blob = (spec: string) => execFileSync("git",["cat-file","blob",spec],{cwd:box.root});
/** Numbers of the changed lines whose text matches, as the page counts them. */
function pick(diff: DiffResult, match: (line: string) => boolean) {
    const from = diff.lines.findIndex(l => l.startsWith("@@ "));
    return diff.lines.slice(from).filter(l => !l.startsWith("@@ ") && !l.startsWith("\\")).flatMap((l,i) => l[0] !== " " && match(l) ? [i] : []);
}
async function lines(path: string, layer: Row["layer"], match: (line: string) => boolean) {
    const [row] = await f.rows(path,layer);
    const diff = await f.api<DiffResult>("gitDiff",{id:row.id});
    return f.run({kind:layer === "staged" ? "unstage-lines" : "stage-lines",file:row.id,lines:pick(diff,match)},{patch:diff.patch});
}

it("stages and unstages exactly the chosen lines, over several hunks", async () => {
    const base = Array.from({length:40},(_,i) => "line " + i);
    box.put("a.txt",base.join("\n") + "\n"); box.git("add","."); box.git("commit","-qm","base");
    const next = [...base]; next[2] = "two"; next.splice(20,1); next.splice(30,0,"added 1","added 2");
    box.put("a.txt",next.join("\n") + "\n");
    await lines("a.txt","unstaged",l => l === "+two" || l === "-line 2" || l === "+added 2");
    const staged = [...base]; staged[2] = "two"; staged.splice(31,0,"added 2");
    expect(blob(":a.txt").toString()).toBe(staged.join("\n") + "\n");
    expect(box.get("a.txt")).toBe(next.join("\n") + "\n");
    await lines("a.txt","staged",l => l === "+added 2");
    staged.splice(31,1);
    expect(blob(":a.txt").toString()).toBe(staged.join("\n") + "\n");
    await lines("a.txt","staged",() => true);
    expect(blob(":a.txt").toString()).toBe(base.join("\n") + "\n");
});

// Windows allows no such name.
it.skipIf(process.platform === "win32")("keeps CRLF, unusual bytes and a missing last line end", async () => {
    const odd = "폴더/한 글\"[0]\\\t'x.txt";
    const old = Buffer.from("a\r\nb\r\n\xff\xfe\r\nend","latin1"), now = Buffer.from("a\r\nB\r\n\xff\xfe\r\nend\r\nmore","latin1");
    box.put(odd,old); box.git("add","."); box.git("commit","-qm","base");
    box.put(odd,now);
    await lines(odd,"unstaged",l => l.startsWith("+B") || l.startsWith("-b"));
    expect(blob(":" + odd)).toEqual(Buffer.from("a\r\nB\r\n\xff\xfe\r\nend","latin1"));
    // "more" can only follow "end" if "end" gets its line end.
    await lines(odd,"unstaged",l => l === "+more");
    expect(blob(":" + odd)).toEqual(Buffer.from("a\r\nB\r\n\xff\xfe\r\nend\nmore","latin1"));
    expect(readFileSync(join(box.root,odd))).toEqual(now);
});

it("handles parts of new and deleted files", async () => {
    box.put("gone.txt","1\n2\n3\n"); box.git("add","."); box.git("commit","-qm","base");
    rmSync(join(box.root,"gone.txt")); box.put("-new 파일","x\ny\nz");
    await lines("gone.txt","unstaged",l => l === "-2");
    expect(blob(":gone.txt").toString()).toBe("1\n3\n");
    await lines("-new 파일","untracked",l => l !== "+y");
    expect(blob(":-new 파일").toString()).toBe("x\nz");
    await lines("-new 파일","staged",l => l === "+z");
    expect(blob(":-new 파일").toString()).toBe("x\n");
    await lines("-new 파일","staged",() => true);
    expect((await f.rows("-new 파일")).map(r => r.layer)).toEqual(["untracked"]);
    await lines("gone.txt","unstaged",() => true);
    expect(box.git("ls-files")).toBe("");
    await lines("gone.txt","staged",l => l === "-3");
    expect(blob(":gone.txt").toString()).toBe("3\n");
});

it("applies line end conversion to single lines as Git does", async () => {
    box.git("config","core.autocrlf","true");
    box.put("w.txt","a\r\nb\r\n"); box.git("add","."); box.git("commit","-qm","base");
    box.put("w.txt","a\r\nb\r\nc\r\nd\r\n"); box.put("n.txt","q\r\nr\r\n");
    await lines("w.txt","unstaged",l => l.startsWith("+c")); await lines("n.txt","untracked",l => l.startsWith("+q"));
    expect(blob(":w.txt").toString()).toBe("a\nb\nc\n"); expect(blob(":n.txt").toString()).toBe("q\n");
});

it("selecting everything equals the whole change, for random files", () => {
    let state = 7;
    const random = (n: number) => (state = (state * 1103515245 + 12345) % 2147483648) % n;
    const make = () => Array.from({length:random(14)},() => "abc"[random(3)]).join("\n") + (random(2) ? "\n" : "");
    const plain = (...args: string[]) => execFileSync("git",args,{cwd:box.root,stdio:["pipe","pipe","pipe"]});
    for (let n = 0; n < 60; n++) {
        const [a,b] = [make(),make()];
        if (a === b || !a || !b) continue;
        box.put("r",a); plain("add","r"); box.put("r",b);
        const patch = parsePatch(plain("diff","--full-index","--","r").toString("latin1"));
        const all = patch.hunks.flatMap(h => h.lines), chosen = new Set(all.flatMap((_,i) => random(2) ? [i] : []));
        const text = selectLines(patch,chosen,"r",true);
        if (!text) continue;
        execFileSync("git",["apply","--cached","--whitespace=nowarn","-"],{cwd:box.root,input:text});
        // Model: walk the diff and keep what the choice says. Only a missing last line end may differ.
        const wanted: string[] = []; const rest = a.split("\n"); if (rest.at(-1) === "") rest.pop();
        let at = 0, k = 0;
        for (const h of patch.hunks) {
            const start = h.lines.some(l => l.op !== "+") ? h.oldStart - 1 : h.oldStart;
            while (at < start) wanted.push(rest[at++]);
            for (const l of h.lines) { const p = chosen.has(k++); if (l.op !== "+") at++; if (l.op === " " || (l.op === "-" && !p) || (l.op === "+" && p)) wanted.push(l.text); }
        }
        wanted.push(...rest.slice(at));
        expect(blob(":r").toString().replace(/\n$/,"")).toBe(wanted.join("\n"));
    }
});

it("treats binary, links, modes and submodules as a whole", async () => {
    box.put("b.bin",Buffer.from([0,1,2])); box.put("run.sh","echo\n");
    const sub = join(box.root,"sub"); mkdirSync(sub);
    for (const args of [["init","-q"],["commit","-q","--allow-empty","-m","one"]]) execFileSync("git",args,{cwd:sub});
    box.git("add",".");
    box.git("commit","-qm","base");
    // Windows has no such mode.
    box.put("b.bin",Buffer.from([0,9])); chmodSync(join(box.root,"run.sh"),0o755);
    execFileSync("git",["commit","-q","--allow-empty","-m","two"],{cwd:sub});
    const modes = process.platform === "win32" ? [] : [["run.sh",false]];
    const {changes} = await f.status();
    expect(changes.map(r => [r.path,r.submodule ?? false])).toEqual([["b.bin",false],...modes,["sub",true]]);
    for (const row of changes) {
        const diff = await f.api<DiffResult>("gitDiff",{id:row.id});
        expect(diff.partial,row.path).toBe(false);
        expect(await code(f.run({kind:"stage-lines",file:row.id,lines:[0]},{patch:diff.patch}))).toBe("whole-file");
    }
    if (modes.length) expect(await f.api<DiffResult>("gitDiff",{id:changes[1].id})).toMatchObject({oldMode:"100644",newMode:"100755"});
    await f.stage(changes);
    expect((await f.status()).changes.map(r => r.layer)).toEqual(changes.map(() => "staged"));
    await f.stage((await f.status()).changes,"unstage");
    expect((await f.status()).changes.map(r => r.layer)).toEqual(changes.map(() => "unstaged"));
});

it("unstages renames and first files, and never takes a folder for a file", async () => {
    box.put("one","1\n2\n3\n"); box.put("slot","file\n");
    await f.stage((await f.status()).changes);
    await f.stage(await f.rows("one","staged"),"unstage");
    expect(box.git("ls-files")).toBe("slot");
    box.git("add","."); box.git("commit","-qm","base"); box.git("mv","one","이름 two");
    const [renamed] = await f.rows("이름 two");
    expect(renamed).toMatchObject({code:"R",from:"one",layer:"staged"});
    await f.stage([renamed],"unstage");
    expect(box.git("diff","--cached","--name-only")).toBe("");
    rmSync(join(box.root,"slot")); box.put("slot/inner","secret\n");
    await f.stage(await f.rows("slot","unstaged"));
    expect(box.git("diff","--cached","--name-status")).toBe("D\tslot");
});

it("refuses a choice that was made on an older view and writes nothing for a view", async () => {
    box.put("a","1\n2\n3\n"); box.put("b","x\n"); box.git("add","."); box.git("commit","-qm","base");
    box.put("a","1\n2\n3\n4\n");
    const [row] = await f.rows("a"), diff = await f.api<DiffResult>("gitDiff",{id:row.id});
    const files = () => ["index","HEAD"].map(n => { const s = statSync(join(box.root,".git",n)); return [s.mtimeMs,s.ino,s.size]; });
    const before = files(), objects = box.git("count-objects","-v");
    await f.status(); await f.api("gitDiff",{id:row.id}); await f.api("gitReferences"); await f.api("gitGraph",{from:0,count:10}); await f.api("gitReflog"); await f.api("gitRepositories");
    expect(files()).toEqual(before); expect(box.git("count-objects","-v")).toBe(objects); expect(existsSync(join(box.root,".git/index.lock"))).toBe(false);
    // Another hunk of the same file changes: the old line numbers must not be used.
    box.put("a","0\n1\n2\n3\n4\n");
    expect(await code(f.run({kind:"stage-lines",file:row.id,lines:pick(diff,() => true)},{patch:diff.patch}))).toBe("changed");
    expect(await code(f.stage([row]))).toBe("changed");
    expect(box.git("diff","--cached","--name-only")).toBe("");
    const lock = join(box.root,".git/index.lock"); writeFileSync(lock,"");
    await expect(f.stage(await f.rows("a"))).rejects.toMatchObject({code:"stage-failed",message:expect.stringContaining(lock)});
    rmSync(lock);
});

it("puts a renamed, a deleted, a forgotten and an announced file aside and takes them back", async () => {
    for (const name of ["old","gone","same","kept"]) box.put(name,name + "\n1\n2\n3\n");
    box.git("add","."); box.git("commit","-qm","base");
    const before = box.git("ls-files","--stage"), put = async (...names: string[]) => {
        const rows = (await f.status()).changes.filter(row => names.includes(row.path));
        return f.go({kind:"stash",message:"",untracked:false,files:rows.map(row => row.id)});
    };
    const clean = () => expect([box.git("status","--porcelain"),box.git("ls-files","--stage")]).toEqual(["",before]);
    box.git("mv","old","new");
    const renamed = await put("new");
    clean();
    await f.go({kind:"stash-apply",stash:renamed.head!,drop:true});
    expect([existsSync(join(box.root,"old")),box.get("new")]).toEqual([false,"old\n1\n2\n3\n"]);
    box.git("reset","-q","--hard");
    box.git("rm","-q","gone");
    const deleted = await put("gone");
    clean();
    await f.go({kind:"stash-apply",stash:deleted.head!,drop:true});
    expect(existsSync(join(box.root,"gone"))).toBe(false);
    box.git("reset","-q","--hard");
    // Only the index has left it. Its content is the same, so there is nothing to keep.
    box.git("rm","-q","--cached","same");
    expect((await put("same")).head).toBeUndefined();
    clean();
    box.git("rm","-q","--cached","kept"); box.put("kept","mine\n");
    await f.go({kind:"stash-apply",stash:(await put("kept")).head!,drop:true});
    expect(box.get("kept")).toBe("mine\n");
    box.git("checkout","-q","-f","HEAD","--",".");
    box.put("fresh","1\n"); box.git("add","-N","fresh");
    const announced = await put("fresh");
    clean();
    await f.go({kind:"stash-apply",stash:announced.head!,drop:true});
    expect(box.get("fresh")).toBe("1\n");
    // The same without a choice of files.
    box.git("reset","-q"); box.git("add","-N","fresh");
    await f.go({kind:"stash",message:"",untracked:false});
    clean();
});

it("does not put a file aside that is staged in the place of a folder, unless everything goes", async () => {
    box.put("d/f","1\n"); box.git("add","."); box.git("commit","-qm","base");
    rmSync(join(box.root,"d"),{recursive:true}); box.put("d","staged\n"); box.git("add","-A"); box.put("d","later\n");
    const files = (await f.status()).changes.map(row => row.id);
    expect(await code(f.go({kind:"stash",message:"",untracked:false,files}))).toBe("overlap");
    expect([box.git("show",":d"),box.get("d")]).toEqual(["staged","later\n"]);
    const {head} = await f.go({kind:"stash",message:"",untracked:false});
    expect([box.get("d/f"),box.git("show",head + "^2:d"),box.git("show",head + ":d")]).toEqual(["1\n","staged","later"]);
});

it("leaves the index as it was when a file cannot be put aside", async () => {
    box.put("old","1\n2\n3\n"); box.git("add","."); box.git("commit","-qm","base");
    box.git("mv","old","new");
    const before = readFileSync(join(box.root,".git/index"));
    writeFileSync(join(box.root,".git/refs/stash"),"broken\n");
    const [row] = (await f.status()).changes;
    await expect(f.go({kind:"stash",message:"",untracked:false,files:[row.id]})).rejects.toMatchObject({code:"stash-failed"});
    expect([readFileSync(join(box.root,".git/index")).equals(before),box.get("new")]).toEqual([true,"1\n2\n3\n"]);
});

it("names the staged files that Git ignores without the stage", async () => {
    box.put(".gitignore","*.log\n"); box.put("a","1\n"); box.git("add","-A"); box.git("commit","-qm","first");
    box.put("b.log","x\n"); box.put("c","x\n"); box.git("add","-f","b.log","c");
    const staged = [...await f.rows("b.log"),...await f.rows("c")];
    expect((await f.preview({kind:"unstage",files:staged.map(r => r.id)})).facts.ignored).toEqual(["b.log"]);
    expect((await f.preview({kind:"unstage",files:(await f.rows("c")).map(r => r.id)})).facts.ignored).toBeUndefined();
});

it("does not say that a stash takes the change of a submodule back", async () => {
    const lib = box.home + "/lib"; mkdirSync(lib);
    const inLib = (...args: string[]) => execFileSync("git",args,{cwd:lib,stdio:"ignore"});
    inLib("init","-q"); inLib("commit","-q","--allow-empty","-m","1");
    box.put("a","1\n"); box.git("add","-A"); box.git("submodule","--quiet","add",lib,"sub"); box.git("commit","-qm","first");
    box.git("-C","sub","commit","-q","--allow-empty","-m","2");
    const only = {kind:"stash" as const,message:"",untracked:true};
    expect((await f.preview({...only,files:(await f.rows("sub")).map(r => r.id)})).blocked?.code).toBe("submodule");
    expect((await f.preview(only)).blocked?.code).toBe("submodule");
    box.put("a","2\n");
    const both = await f.preview(only);
    expect(both.blocked).toBeUndefined(); expect(both.warnings.join()).toContain("sub");
});

it("does not drop a file from the stage when the one that it replaced comes back", async () => {
    box.put("a","1\n"); box.git("add","."); box.git("commit","-qm","base");
    box.git("rm","-q","a"); box.put("a/b","only staged\n"); box.git("add","-A"); box.put("a/b","later\n");
    const gone = await f.rows("a","staged"), fresh = await f.rows("a/b","staged");
    await expect(f.stage(gone,"unstage")).rejects.toMatchObject({code:"overlap",message:expect.stringContaining("a/b")});
    expect(box.git("show",":a/b")).toBe("only staged");
    await f.stage([...gone,...fresh],"unstage");
    expect(box.git("diff","--cached","--name-only")).toBe("");
});

it("takes a deletion back without the new files in its place, if the disk has the same content", async () => {
    box.put("a","1\n"); box.git("add","."); box.git("commit","-qm","base");
    box.git("rm","-q","a"); box.put(".git/info/exclude","*.log\n"); box.put("a/b","new\n"); box.put("a/c.log","new\n"); box.git("add","-A","-f");
    const gone = await f.rows("a","staged"), request = {kind:"unstage" as const,files:gone.map(row => row.id)};
    expect(await f.preview(request)).toMatchObject({facts:{ignored:["a/c.log"]}});
    // An edit that Git does not look for.
    box.git("update-index","--assume-unchanged","a/b"); box.put("a/b","later\n");
    expect((await f.preview(request)).blocked?.code).toBe("overlap");
    box.put("a/b","new\n");
    await f.stage(gone,"unstage");
    expect([box.git("diff","--cached","--name-only"),box.get("a/b"),box.get("a/c.log")]).toEqual(["","new\n","new\n"]);
});

it("does not say that it took back a file that Git calls changed only by the rule for its line ends", async () => {
    box.git("config","core.autocrlf","false");
    box.put("win.txt","a\r\nb\r\n"); box.put("own.txt","1\n"); box.git("add","."); box.git("commit","-qm","base");
    box.put(".gitattributes","win.txt text eol=lf\n"); box.git("add",".gitattributes"); box.git("commit","-qm","rule");
    box.put("win.txt","a\r\nb\r\n"); box.put("own.txt","2\n");
    const [own,win] = [...await f.rows("own.txt","unstaged"),...await f.rows("win.txt","unstaged")], back = (...rows: Row[]) => ({kind:"stash" as const,message:"",untracked:false,files:rows.map(row => row.id)});
    const {blocked} = await f.preview(back(win));
    expect(blocked?.code).toBe("nothing"); expect(blocked?.message).toContain("win.txt");
    expect((await f.preview(back(own,win))).warnings.join()).toContain("win.txt"); expect((await f.preview(back(own))).warnings).toEqual([]);
    // A real edit in such a file is taken back like any other.
    box.put("win.txt","a\r\nc\r\n");
    const edited = await f.rows("win.txt","unstaged");
    expect((await f.preview(back(...edited))).blocked).toBeUndefined();
    await f.go(back(...edited));
    expect(box.get("win.txt")).toBe("a\r\nb\r\n");
});
