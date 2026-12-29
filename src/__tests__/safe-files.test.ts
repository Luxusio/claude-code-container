import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBelow, makeFolders, openFile, overwriteBelow, readBelow, readFile, readFileNow, readTree, removeBelow, renameBelow, replaceBelow, UnsafeFile } from "@ccc/safe-files";
import { fileSymlinkOrSkip } from "./helpers/file-symlink-fixture.js";

/** Everything that a program in a container can put in the place of a file, against every function that reads or writes one. */
const windows = process.platform === "win32";
let home: string, root: string, outside: string;
beforeEach(() => {
    home = realpathSync.native(mkdtempSync(join(tmpdir(),"ccc-safe-files-")));
    [root,outside] = ["root","outside"].map(name => join(home,name));
    for (const folder of [join(root,"sub"),outside]) mkdirSync(folder,{recursive:true});
    writeFileSync(join(outside,"file"),"OUTSIDE");
    writeFileSync(join(root,"sub/file"),"INSIDE");
});
afterEach(() => { rmSync(home,{recursive:true,force:true}); });

const pipe = (path: string) => { execFileSync("mkfifo",[path]); };
const trouble = async (run: () => unknown) => {
    try { await run(); return "none"; }
    catch (error) { return error instanceof UnsafeFile ? error.trouble : (error as NodeJS.ErrnoException).code; }
};
const most = 100;
const readers = {
    readBelow:(path: string) => readBelow(root,path,most),
    readFileNow:(path: string) => readFileNow(join(root,path),most,root),
    readFile:(path: string) => readFile(join(root,path),most,root),
    readTree:async (path: string) => {
        const found: Buffer[] = [], folder = path.includes("/") ? path.slice(0,path.lastIndexOf("/")) : "";
        await readTree(root,folder,() => most,(_,bytes) => { found.push(bytes); });
        return Buffer.concat(found);
    },
};
const writers = {
    createBelow:(path: string) => createBelow(root,path,"NEW"),
    replaceBelow:(path: string) => replaceBelow(root,path,"NEW"),
    overwriteBelow:(path: string) => overwriteBelow(root,path,"NEW"),
    removeBelow:(path: string) => removeBelow(root,path),
    renameBelow:(path: string) => renameBelow(root,path,"other"),
    makeFolders:(path: string) => makeFolders(root,path),
};

describe.each(Object.entries(readers))("%s",(name,read) => {
    it("reads an ordinary file, up to the limit and not beyond", async () => {
        expect(String(await read("sub/file"))).toBe("INSIDE");
        writeFileSync(join(root,"sub/file"),"x".repeat(most));
        expect((await read("sub/file")).length).toBe(most);
        appendFileSync(join(root,"sub/file"),"x");
        expect(await trouble(() => read("sub/file"))).toBe("large");
        // Windows sets the space aside at once.
        truncateSync(join(root,"sub/file"),process.platform === "win32" ? 2 ** 31 : 2 ** 40);
        expect(await trouble(() => read("sub/file"))).toBe("large");
    });
    it.skipIf(windows)("never waits for a pipe",{timeout:5000}, async () => {
        rmSync(join(root,"sub/file")); pipe(join(root,"sub/file"));
        expect(await trouble(() => read("sub/file"))).toBe("special");
    });
    it("gives nothing from outside of the folder", async () => {
        symlinkSync(outside,join(root,"linked"),"junction");
        expect(await trouble(() => read("linked/file"))).toBe(name === "readBelow" || name === "readTree" ? "link" : "outside");
        if (windows) return;
        rmSync(join(root,"sub/file")); symlinkSync(join(outside,"file"),join(root,"sub/file"));
        expect(await trouble(() => read("sub/file"))).toBe(name === "readBelow" || name === "readTree" ? "link" : "outside");
    });
});

it("takes no folder for a file", async () => {
    mkdirSync(join(root,"sub/file2"));
    for (const read of [readers.readBelow,readers.readFile,readers.readFileNow]) expect(await trouble(() => read("sub/file2"))).toBe("special");
});

describe("a full path", () => {
    it("may lead through links as long as the file lies in the folder", async () => {
        symlinkSync(join(root,"sub"),join(root,"near"),"junction");
        expect(String(await readers.readFile("near/file"))).toBe("INSIDE");
        expect(String(readers.readFileNow("near/file"))).toBe("INSIDE");
        expect(await trouble(() => readers.readBelow("near/file"))).toBe("link");
    });
    it("without a folder may lead anywhere, but only to an ordinary file",{timeout:5000}, async () => {
        symlinkSync(outside,join(root,"linked"),"junction");
        expect(String(readFileNow(join(root,"linked/file"),most))).toBe("OUTSIDE");
        expect(String(await readFile(join(root,"linked/file"),most))).toBe("OUTSIDE");
        if (windows) return;
        pipe(join(root,"pipe"));
        expect(await trouble(() => readFileNow(join(root,"pipe"),most))).toBe("special");
        expect(await trouble(() => openFile(join(root,"pipe")))).toBe("special");
    });
});

describe("writing", () => {
    it.each(Object.entries(writers))("%s does not go through a linked folder", async (_name,write) => {
        symlinkSync(outside,join(root,"linked"),"junction");
        for (const path of ["linked/file","linked/new/deep"]) expect(["link","none","ENOENT"]).toContain(await trouble(() => write(path)));
        expect(readdirSync(outside)).toEqual(["file"]);
        expect(readFileSync(join(outside,"file"),"utf8")).toBe("OUTSIDE");
    });
    it.skipIf(windows).each(Object.entries(writers))("%s changes nothing behind a linked file, and does not wait for a pipe",{timeout:5000}, async (_name,write) => {
        symlinkSync(join(outside,"file"),join(root,"a")); pipe(join(root,"b"));
        for (const path of ["a","b"]) await trouble(() => write(path));
        expect(readFileSync(join(outside,"file"),"utf8")).toBe("OUTSIDE");
    });
    it.each(["../outside/file","sub/../../outside/file","/file","sub//file","","a\0b"])("refuses the path %j", async path => {
        for (const run of [...Object.values(writers).filter(w => path !== "" || w !== writers.makeFolders),readers.readBelow]) expect(await trouble(() => run(path))).toBe("outside");
        expect(readFileSync(join(outside,"file"),"utf8")).toBe("OUTSIDE");
    });
    it("creates only what is not there, and replaces as a whole", () => {
        expect(() => { createBelow(root,"sub/file","NEW"); }).toThrow(expect.objectContaining({code:"EEXIST"}));
        createBelow(root,"a/b/c","NEW",{mode:0o600,folders:0o700});
        expect(readFileSync(join(root,"a/b/c"),"utf8")).toBe("NEW");
        if (!windows) expect([statSync(join(root,"a/b/c")),statSync(join(root,"a/b"))].map(s => s.mode & 0o777)).toEqual([0o600,0o700]);
        linkSync(join(root,"sub/file"),join(root,"second"));
        replaceBelow(root,"sub/file","NEW");
        expect([readFileSync(join(root,"sub/file"),"utf8"),readFileSync(join(root,"second"),"utf8")]).toEqual(["NEW","INSIDE"]);
        overwriteBelow(root,"second","IT");
        expect(readFileSync(join(root,"second"),"utf8")).toBe("IT");
        expect(readdirSync(join(root,"sub"))).toEqual(["file"]);
    });
    it("creates nothing where a link leads that leads to nothing yet", async context => {
        for (const [name,write] of Object.entries(writers)) {
            const target = join(outside,"none-" + name);
            fileSymlinkOrSkip(context,target,join(root,name));
            await trouble(() => write(name));
            expect(readdirSync(outside),name).toEqual(["file"]);
        }
    });
    it("leaves nothing half made", () => {
        mkdirSync(join(root,"sub/taken/full"),{recursive:true});
        expect(() => { replaceBelow(root,"sub/taken","NEW"); }).toThrow();
        expect(readdirSync(join(root,"sub")).sort()).toEqual(["file","taken"]);
    });
    it("deletes a folder with its links, and nothing that they lead to", () => {
        mkdirSync(join(root,"sub/deep/er"),{recursive:true});
        symlinkSync(outside,join(root,"sub/deep/linked"),"junction");
        removeBelow(root,"sub"); removeBelow(root,"sub");
        expect([existsSync(join(root,"sub")),readFileSync(join(outside,"file"),"utf8")]).toEqual([false,"OUTSIDE"]);
        symlinkSync(outside,join(root,"linked"),"junction");
        removeBelow(root,"linked");
        expect([lstatSync(outside).isDirectory(),readdirSync(root)]).toEqual([true,[]]);
    });
});

/** The way of macOS works on Linux as well. */
const ways = [process.platform,...(process.platform === "linux" ? ["darwin" as const] : [])], native = process.platform;
const as = (platform: string) => { Object.defineProperty(process,"platform",{value:platform}); };
it.skipIf(windows).each(ways)("neither reads nor writes elsewhere while a program swaps the folder for a link: %s",{timeout:20_000}, async way => {
    const swap = spawn(process.execPath,["-e",`const fs = require("node:fs"), [real,outside,name] = process.argv.slice(1);
        // The other side makes the folder too when it is away.
        const now = run => { for (;;) try { return run(); } catch { try { fs.rmSync(name,{recursive:true,force:true}); } catch { /* once more */ } } };
        // It rests now and then with the folder in place. On a busy computer a slow reader would never meet it otherwise.
        const rest = new Int32Array(new SharedArrayBuffer(4));
        for (let n = 0;; n++) { now(() => fs.renameSync(real,name)); if (n % 8 === 0) Atomics.wait(rest,0,0,2); fs.renameSync(name,real); now(() => fs.symlinkSync(outside,name)); fs.unlinkSync(name); }`,join(root,"sub"),outside,join(root,"swapped")]);
    const before = process.cwd();
    try {
        as(way);
        const got: Record<string,Set<string>> = {}, start = Date.now(), seen = () => Object.values(got).every(words => words.size);
        // On a busy computer it takes longer until each one has met the folder once.
        for (let n = 0; Date.now() < start + 2500 || !seen() && Date.now() < start + 15_000; n++) {
            for (const name of ["readBelow","readFileNow","readFile"] as const) {
                try { (got[name] ??= new Set()).add(String(await readers[name]("swapped/file"))); } catch { /* it is away right now */ }
            }
            for (const write of [writers.replaceBelow,writers.overwriteBelow,writers.createBelow,writers.removeBelow]) await trouble(() => write("swapped/new" + n));
        }
        for (const [name,words] of Object.entries(got)) expect([name,...words]).toEqual([name,"INSIDE"]);
        expect(readdirSync(outside)).toEqual(["file"]);
        expect(process.cwd()).toBe(before);
    } finally { as(native); swap.kill("SIGKILL"); }
});
it.skipIf(windows).each(ways.flatMap(way => (["renamed","deleted"] as const).map(fate => [way,fate] as const)))("does its work and leaves the folder even if the one it started in is gone: %s, %s", (way,fate) => {
    const before = process.cwd(), start = join(home,"start");
    mkdirSync(start);
    try {
        process.chdir(start);
        expect(process.cwd()).toBe(start); // Node remembers it from here on
        if (fate === "renamed") renameSync(start,start + "2"); else rmdirSync(start);
        as(way);
        createBelow(root,"sub/new","NEW");
        expect(String(readBelow(root,"sub/new",most))).toBe("NEW");
        as(native);
        if (way === "darwin") expect(process.cwd()).toBe("/");
    } finally { as(native); process.chdir(before); }
});
it.skipIf(windows).each(ways)("deletes folders in folders, names the whole path in errors, and stays where it was: %s", async way => {
    const before = process.cwd();
    try {
        as(way);
        for (const path of ["sub/a/b/one","sub/a/c/two","sub/a/three"]) createBelow(root,path,"NEW");
        removeBelow(root,"sub/a");
        expect(readdirSync(join(root,"sub"))).toEqual(["file"]);
        const none = join(root,"sub/none");
        expect(() => readBelow(root,"sub/none",most)).toThrow(expect.objectContaining({path:none,message:expect.stringContaining("'" + none + "'")}));
        await expect(readFile(join(root,"sub/file"),most,root)).resolves.toEqual(Buffer.from("INSIDE"));
        expect(process.cwd()).toBe(before);
    } finally { as(native); }
});
/** A list of the kernel states no size. It is asked for whenever the conversations are listed. */
it.runIf(process.platform === "linux")("reads a file that states no size in pieces, not byte by byte", async () => {
    const calls = () => Number(/^syscr: (\d+)/m.exec(readFileSync("/proc/self/io","utf8"))![1]);
    for (const read of [readFile,readFileNow]) {
        const before = calls(), {length} = await read("/proc/self/status",100_000);
        expect(length).toBeGreaterThan(500);
        expect(calls() - before).toBeLessThan(length / 2);
    }
});
