import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runtime } from "../../desktop/src/program.js";
import { list } from "../../desktop/build/pack.mjs";

let folder: string, resources: string, copies: string;
const files = {"node.exe":"the program","ccc/dist/system/composition/server-process.js":"the server","ccc/dist/index.js":"ccc"};
beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(),"ccc-programs-")); resources = join(folder,"resources"); copies = join(folder,"copies");
    for (const [file,text] of Object.entries({...files,build:"1.2.0-abc"})) { const path = join(resources,"runtime",file); mkdirSync(dirname(path),{recursive:true}); writeFileSync(path,text); }
    writeFileSync(join(resources,"runtime","files"),JSON.stringify(list(join(resources,"runtime"))));
});
afterEach(() => { vi.restoreAllMocks(); rmSync(folder,{recursive:true,force:true}); });
const copy = (file: string) => join(copies,"1.2.0-abc",file);
const ready = (thorough?: boolean) => runtime(resources,copies,true).ready(thorough);
const complete = () => { for (const [file,text] of Object.entries(files)) expect(readFileSync(copy(file),"utf8")).toBe(text); };

it("copies the programs to a place of their own on Windows, and uses those of the app elsewhere",async () => {
    expect((await ready()).node).toBe(copy("node.exe"));
    complete();
    expect(readdirSync(copies)).toEqual(["1.2.0-abc"]);
    expect((await runtime(resources,copies,false).ready()).node).toBe(join(resources,"runtime/bin/node"));
});
it("brings back what was taken away or cut off, and leaves everything else alone",async () => {
    await ready();
    const kept = statSync(copy("node.exe")).ino;
    rmSync(copy("ccc/dist/system"),{recursive:true});
    writeFileSync(copy("ccc/dist/index.js"),"c");
    await ready();
    complete();
    expect(statSync(copy("node.exe")).ino).toBe(kept);
    // The size is the same, so only a look into the files finds it.
    writeFileSync(copy("ccc/dist/index.js"),"ccd");
    await ready();
    expect(readFileSync(copy("ccc/dist/index.js"),"utf8")).toBe("ccd");
    await ready(true);
    complete();
});
it("says what to do when the app itself lost a file",async () => {
    await ready();
    rmSync(copy("ccc/dist/index.js"));
    rmSync(join(resources,"runtime/ccc/dist/index.js"));
    await expect(ready()).rejects.toThrow("다시 설치하세요");
});
it("shares the place with another process that makes the same copy",async () => {
    // The other one, such as the installer, is not done yet and finishes first.
    const other = join(copies,"1.2.0-abc." + process.ppid + ".part");
    mkdirSync(other,{recursive:true});
    writeFileSync(join(other,"half"),"");
    const copying = ready();
    mkdirSync(copy("."),{recursive:true});
    writeFileSync(copy("node.exe"),files["node.exe"]);
    await copying;
    complete();
    await runtime(resources,copies,true).tidy();
    expect(existsSync(join(other,"half"))).toBe(true);
    expect(readdirSync(copies).sort()).toEqual(["1.2.0-abc","1.2.0-abc." + process.ppid + ".part"]);
});
it("removes the copies of other builds and what an ended process left",async () => {
    const {pid} = spawnSync(process.execPath,["-e",""]);
    await ready();
    for (const name of ["1.1.0-old","1.2.0-abc.part","1.2.0-abc." + pid + ".part"]) { mkdirSync(join(copies,name)); writeFileSync(join(copies,name,"node.exe"),""); }
    await runtime(resources,copies,true).tidy();
    expect(readdirSync(copies)).toEqual(["1.2.0-abc"]);
});
it("goes on with an app that was built without a list",async () => {
    rmSync(join(resources,"runtime","files"));
    await ready();
    await ready();
    complete();
});
