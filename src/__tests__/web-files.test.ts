import { chmodSync, chownSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFileFeature } from "../files/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { fileSymlinkIfAllowed } from "./helpers/file-symlink-fixture.js";
import type { FeatureContext } from "../server/presentation/feature.js";

let home: string;
beforeEach(() => { home = realpathSync(mkdtempSync(join(tmpdir(),"ccc-files-"))); vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

function setup() {
    for (const name of ["a/src","b"]) mkdirSync(join(home,name),{recursive:true});
    writeFileSync(join(home,"a/src/한글.ts"),"\uFEFFconst a = 1;\r\n");
    writeFileSync(join(home,"b/private.txt"),"other project");
    const projects = nativeProjects();
    const a = projects.open(join(home,"a")).project, b = projects.open(join(home,"b")).project;
    const actions = createFileFeature({projects} as FeatureContext).actions!;
    const call = async (name: string, input: object): Promise<any> => actions[name].run(actions[name].input.parse(input) as never);
    return {projects,a,b,call,at:{project:a.id,checkout:a.checkouts[0].id}};
}

it("never leaves the selected checkout: no parent paths, links, Git data or foreign checkout", async () => {
    const {a,b,call,at} = setup();
    symlinkSync(join(home,"b"),join(home,"a/linked"));
    const links = fileSymlinkIfAllowed(join(home,"b/private.txt"),join(home,"a/linked.txt"));
    mkdirSync(join(home,"a/.git"));
    writeFileSync(join(home,"a/.git/config"),"x");
    const {entries} = await call("fileList",{...at,folder:""});
    expect(entries).toEqual([{name:"src",kind:"folder"},{name:"linked",kind:"link"},...(links ? [{name:"linked.txt",kind:"link"}] : [])]);
    for (const path of ["../b/private.txt","src/../../b/private.txt","/etc/hosts","./src/한글.ts","src//한글.ts","a\0b",join(home,"b/private.txt")])
        await expect(call("fileRead",{...at,path}),path).rejects.toMatchObject({code:"file-outside"});
    for (const path of ["linked/private.txt",...(links ? ["linked.txt"] : [])]) {
        await expect(call("fileRead",{...at,path}),path).rejects.toMatchObject({code:"file-link"});
        await expect(call("fileWrite",{...at,path,text:"x",revision:"0".repeat(64)}),path).rejects.toMatchObject({code:"file-link"});
    }
    await expect(call("fileList",{...at,folder:"linked"})).rejects.toMatchObject({code:"file-link"});
    for (const path of [".git/config",".GIT/config",".git./config","git~1/config","GIT~1./config","git~1 /config","gi7eba~1/config","GI7EBA~1./config"])
        await expect(call("fileRead",{...at,path}),path).rejects.toMatchObject({code:"file-refused"});
    writeFileSync(join(home,"a/.gitignore"),"node_modules\n");
    mkdirSync(join(home,"a/.github"),{recursive:true});
    writeFileSync(join(home,"a/.github/ci.yml"),"name: ci\n");
    expect((await call("fileRead",{...at,path:".gitignore"})).text).toBe("node_modules\n");
    expect((await call("fileRead",{...at,path:".github/ci.yml"})).text).toBe("name: ci\n");
    if (process.platform === "win32") {
        for (const path of ["CON","NUL","AUX.txt","COM1.js","lpt9 .","CON .txt","NUL   .js","CONIN$","CONOUT$"])
            await expect(call("fileRead",{...at,path}),path).rejects.toMatchObject({code:"file-refused"});
    }
    await expect(call("fileRead",{project:a.id,checkout:b.checkouts[0].id,path:"private.txt"})).rejects.toMatchObject({code:"unknown-checkout"});
    await expect(call("fileRead",{...at,path:"src"})).rejects.toMatchObject({code:"file-refused"});
    expect(readFileSync(join(home,"b/private.txt"),"utf8")).toBe("other project");
});

it("refuses a checkout whose folder was replaced by another one", async () => {
    const {call,at} = setup();
    renameSync(join(home,"a"),join(home,"moved"));
    await expect(call("fileList",{...at,folder:""})).rejects.toMatchObject({code:"folder-missing"});
    mkdirSync(join(home,"a"));
    await expect(call("fileList",{...at,folder:""})).rejects.toMatchObject({code:"folder-replaced"});
});

it("saves only over the version the user edited, keeps encoding marks and mode, and leaves nothing behind", async () => {
    const {call,at} = setup();
    const file = join(home,"a/src/한글.ts"), path = "src/한글.ts";
    if (process.platform !== "win32") chmodSync(file,0o750);
    const first = await call("fileRead",{...at,path});
    expect(first.text).toBe("\uFEFFconst a = 1;\r\n");
    expect(await call("fileRead",{...at,path,known:first.revision})).toEqual({revision:first.revision,mode:first.mode});
    const text = "\uFEFFconst a = 2;\r\n";
    const saved = await call("fileWrite",{...at,path,text,revision:first.revision});
    expect(readFileSync(file,"utf8")).toBe(text);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o750);
    // The answer was lost and the page asks again.
    expect(await call("fileWrite",{...at,path,text,revision:first.revision})).toEqual(saved);

    writeFileSync(file,"external");
    const refused = await call("fileWrite",{...at,path,text:"mine",revision:saved.revision}).catch((e: unknown) => e);
    expect(refused).toMatchObject({code:"changed"});
    expect(readFileSync(file,"utf8")).toBe("external");
    const {details} = refused as {details: {revision: string}};
    await call("fileWrite",{...at,path,text:"mine",revision:details.revision});
    expect(readFileSync(file,"utf8")).toBe("mine");
    // A save neither writes through a second name of the file nor separates the two.
    linkSync(file,join(home,"b/second.ts"));
    const {revision} = await call("fileRead",{...at,path});
    await expect(call("fileWrite",{...at,path,text:"again",revision})).rejects.toMatchObject({code:"file-shared"});
    for (const name of [file,join(home,"b/second.ts")]) expect(readFileSync(name,"utf8")).toBe("mine");
    expect(readdirSync(join(home,"a/src"))).toEqual(["한글.ts"]);
});

it.skipIf(process.platform === "win32")("makes a deleted file again with the permissions it had", async () => {
    const {call,at} = setup(), file = join(home,"a/src/한글.ts"), path = "src/한글.ts";
    // The last two have more than the umask leaves to a new file.
    for (const wanted of [0o755,0o600,0o664,0o777]) {
        chmodSync(file,wanted);
        const {mode} = await call("fileRead",{...at,path});
        rmSync(file);
        await call("fileWrite",{...at,path,text:"mine",revision:null,mode});
        expect(statSync(file).mode & 0o777).toBe(wanted);
    }
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("does not replace a write-protected file", async () => {
    const {call,at} = setup();
    const file = join(home,"a/src/한글.ts"), path = "src/한글.ts", {revision} = await call("fileRead",{...at,path});
    chmodSync(file,0o444);
    await expect(call("fileWrite",{...at,path,text:"mine",revision})).rejects.toMatchObject({code:"file-readonly"});
    expect(readFileSync(file,"utf8")).toBe("\uFEFFconst a = 1;\r\n");
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("tells a file or folder it may not read from one that is gone", async () => {
    const {call,at} = setup();
    const folder = join(home,"a/src"), file = join(folder,"한글.ts"), path = "src/한글.ts", {revision} = await call("fileRead",{...at,path});
    const refused = {code:"file-unreadable",kind:"state"};
    chmodSync(file,0);
    await expect(call("fileRead",{...at,path})).rejects.toMatchObject(refused);
    await expect(call("fileWrite",{...at,path,text:"mine",revision})).rejects.toMatchObject(refused);
    // Asked to create it again: there still is one.
    await expect(call("fileWrite",{...at,path,text:"mine",revision:null})).rejects.toMatchObject(refused);
    chmodSync(file,0o644);
    chmodSync(folder,0);
    try {
        await expect(call("fileList",{...at,folder:"src"})).rejects.toMatchObject(refused);
        await expect(call("fileRead",{...at,path})).rejects.toMatchObject(refused);
    } finally { chmodSync(folder,0o755); }
    expect(readFileSync(file,"utf8")).toBe("\uFEFFconst a = 1;\r\n");
    // A file where a folder was is no matter of permission.
    await expect(call("fileRead",{...at,path:path + "/x"})).rejects.toMatchObject({code:"file-missing"});
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("names the write-protected folder when it cannot save or create in it", async () => {
    const {call,at} = setup();
    const folder = join(home,"a/src"), path = "src/한글.ts", {revision} = await call("fileRead",{...at,path});
    const refused = {code:"folder-readonly",kind:"state"};
    chmodSync(folder,0o555);
    try {
        await expect(call("fileWrite",{...at,path,text:"mine",revision})).rejects.toMatchObject(refused);
        await expect(call("fileWrite",{...at,path:"src/new.ts",text:"mine",revision:null})).rejects.toMatchObject(refused);
        await expect(call("fileWrite",{...at,path:"src/deep/new.ts",text:"mine",revision:null})).rejects.toMatchObject(refused);
        expect(readdirSync(folder)).toEqual(["한글.ts"]);
    } finally { chmodSync(folder,0o755); }
    await call("fileWrite",{...at,path,text:"mine",revision});
    expect(readFileSync(join(home,"a",path),"utf8")).toBe("mine");
});

it("creates a deleted file again with its folders, but never over one that came back", async () => {
    const {call,at} = setup();
    const path = "src/한글.ts", file = join(home,"a",path), {revision} = await call("fileRead",{...at,path});
    rmSync(join(home,"a/src"),{recursive:true});
    await expect(call("fileWrite",{...at,path,text:"mine",revision})).rejects.toMatchObject({code:"file-missing"});
    const made = await call("fileWrite",{...at,path,text:"mine",revision:null});
    expect(readFileSync(file,"utf8")).toBe("mine");
    // The answer was lost and the page asks again.
    expect(await call("fileWrite",{...at,path,text:"mine",revision:null})).toEqual(made);
    await expect(call("fileWrite",{...at,path,text:"other",revision:null})).rejects.toMatchObject({code:"changed",details:made});
    expect(readFileSync(file,"utf8")).toBe("mine");
    symlinkSync(join(home,"b"),join(home,"a/linked"));
    const links = fileSymlinkIfAllowed(join(home,"b/none.txt"),join(home,"a/dangling.txt"));
    await expect(call("fileWrite",{...at,path:"linked/new.txt",text:"x",revision:null})).rejects.toMatchObject({code:"file-link"});
    await expect(call("fileWrite",{...at,path:"linked/deep/new.txt",text:"x",revision:null})).rejects.toMatchObject({code:"file-link"});
    if (links) await expect(call("fileWrite",{...at,path:"dangling.txt",text:"x",revision:null})).rejects.toThrow();
    await expect(call("fileWrite",{...at,path:"../b/new.txt",text:"x",revision:null})).rejects.toMatchObject({code:"file-outside"});
    await expect(call("fileWrite",{...at,path:".git/hooks/x",text:"x",revision:null})).rejects.toMatchObject({code:"file-refused"});
    expect(readdirSync(join(home,"b"))).toEqual(["private.txt"]);
});

it("opens text up to its limit and nothing else", async () => {
    const {call,at} = setup();
    writeFileSync(join(home,"a/binary"),Buffer.from([1,0,2]));
    writeFileSync(join(home,"a/latin"),Buffer.from([0xe9,0x20]));
    writeFileSync(join(home,"a/large"),"x".repeat(2 * 1024 * 1024 + 1));
    await expect(call("fileRead",{...at,path:"binary"})).rejects.toMatchObject({code:"file-binary",details:undefined});
    await expect(call("fileRead",{...at,path:"latin"})).rejects.toMatchObject({code:"file-binary",details:{encoding:true}});
    await expect(call("fileRead",{...at,path:"large"})).rejects.toMatchObject({code:"file-large"});
    await expect(call("fileRead",{...at,path:"none"})).rejects.toMatchObject({code:"file-missing"});
});

it.skipIf(process.getuid?.() !== 0 && !process.getgroups?.().some(g => g !== process.getgid!()))("keeps the owner and the group of a file that it saves", async () => {
    const {call,at} = setup(), path = "src/한글.ts", file = join(home,"a",path), isRoot = process.getuid!() === 0;
    const uid = isRoot ? 1234 : process.getuid!(), gid = isRoot ? 2345 : process.getgroups!().find(g => g !== process.getgid!())!;
    chownSync(file,uid,gid);
    const {revision} = await call("fileRead",{...at,path});
    await call("fileWrite",{...at,path,text:"mine",revision});
    expect([readFileSync(file,"utf8"),statSync(file).uid,statSync(file).gid]).toEqual(["mine",uid,gid]);
});

it("rejects NUL bytes and lone UTF-16 surrogates on fileWrite while round-tripping valid UTF-8 and surrogate pairs (Step 4 D#7)", async () => {
    const {call,at} = setup();
    const path = "src/한글.ts", file = join(home,"a",path);
    const {revision,text:original} = await call("fileRead",{...at,path});
    for (const bad of ["abc\0def","a\uD800b","a\uDC00b","\uDC00\uD800"]) {
        await expect(call("fileWrite",{...at,path,text:bad,revision})).rejects.toMatchObject({code:"file-binary"});
        expect(readFileSync(file,"utf8")).toBe(original);
        await expect(call("fileWrite",{...at,path:"src/new-bad.txt",text:bad,revision:null})).rejects.toMatchObject({code:"file-binary"});
        expect(readdirSync(join(home,"a/src"))).not.toContain("new-bad.txt");
    }
    const good = "😀 한글 \uFFFD\n";
    const saved = await call("fileWrite",{...at,path,text:good,revision});
    expect(await call("fileRead",{...at,path})).toMatchObject({revision:saved.revision,text:good});
});
