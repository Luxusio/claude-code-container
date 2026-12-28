import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { pack, programs } from "../../desktop/build/pack.mjs";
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
