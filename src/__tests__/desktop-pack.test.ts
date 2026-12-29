import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { load, pack, programs, usbPart } from "../../desktop/build/pack.mjs";
import { trialHome } from "../../scripts/real-tests/trial-home.cjs";

/** Real: the programs of CCC, each in one file as in the app. Not the app itself, see desktop/test. */
it("starts the programs that the app brings, each in one file",async () => {
    const folder = mkdtempSync(join(tmpdir(),"ccc-pack-")), home = join(folder,"home"), dist = resolve("dist");
    for (const program of programs) expect(existsSync(join(dist,program)),"Build CCC first: " + program).toBe(true);
    mkdirSync(home);
    try {
        cpSync(dist,join(folder,"dist"),{recursive:true});
        cpSync("package.json",join(folder,"package.json"));
        symlinkSync(resolve("node_modules"),join(folder,"node_modules"),"junction");
        await pack(folder);
        const run = (program: string, ...args: string[]) => execFileSync(process.execPath,[join(folder,"dist",program),...args],{cwd:folder,encoding:"utf8",timeout:60000,env:{...process.env,...trialHome(home)}});
        // Only the whole build puts the number in.
        expect(run("index.js","--version")).toMatch(/^(\d+\.\d+\.\d+|__CLI_VERSION__)/);
        for (const program of programs) execFileSync(process.execPath,["--check",join(folder,"dist",program)]);
        expect(JSON.parse(run("system/composition/server-process.js","check").trim().split("\n").pop()!)).toMatchObject({owner:"absent",state:"readable"});
    } finally { rmSync(folder,{recursive:true,force:true}); }
},180000);

it("knows for every system that gets the app which part of usb it can load",() => {
    const lock = JSON.parse(readFileSync("package-lock.json","utf8")) as {packages: Record<string,{os?: string[]; cpu?: string[]}>}, targets = [...readFileSync("desktop/build/build.mjs","utf8").matchAll(/^ {4}"((?:darwin|win32)-\w+)":\[/gm)].map(m => m[1]);
    expect(targets).toHaveLength(4);
    for (const target of targets) {
        const {name,url,sum} = usbPart(lock,target), [os,cpu] = target.split("-");
        expect(lock.packages[name]).toMatchObject({os:[os],cpu:[cpu]});
        expect([url.startsWith("https://registry.npmjs.org/@node-usb/"),sum.startsWith("sha512-")]).toEqual([true,true]);
    }
    expect(() => usbPart(lock,"plan9-x64")).toThrow("no node_modules");
});
it("loads a part once, and takes it from the last build only if it is still the right one",async () => {
    const folder = mkdtempSync(join(tmpdir(),"ccc-load-")), kept = join(folder,"work","part"), right = "data:,part", sum = "sha512-" + createHash("sha512").update("part").digest("base64");
    try {
        expect(String(await load(right,sum,kept))).toBe("part");
        expect(String(await load("data:,other",sum,kept))).toBe("part");
        writeFileSync(kept,"broken");
        await expect(load("data:,other",sum,kept)).rejects.toThrow("not the expected file");
        expect(String(await load(right,sum,kept))).toBe("part");
    } finally { rmSync(folder,{recursive:true,force:true}); }
});
