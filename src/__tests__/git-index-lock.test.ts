import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

const disk = vi.hoisted(() => ({full:false}));
/** A disk that is full after the first bytes of Git's lock file. */
vi.mock("node:fs/promises",async original => {
    const real = await original<typeof import("node:fs/promises")>();
    const noSpace = () => Object.assign(new Error("ENOSPC: no space left on device"),{code:"ENOSPC"});
    const fails = (path: unknown) => disk.full && String(path).endsWith("index.lock");
    const writeFile = async (path: string, data: Buffer, options: object) => {
        if (!fails(path)) return real.writeFile(path,data,options);
        await real.writeFile(path,data.subarray(0,10),options);
        throw noSpace();
    };
    const open = async (path: string, ...rest: [string]) => {
        const file = await real.open(path,...rest);
        if (fails(path)) file.writeFile = async data => { await file.write((data as Buffer).subarray(0,10)); throw noSpace(); };
        return file;
    };
    return {...real,writeFile,open};
});

let box: GitSandbox;
beforeEach(() => { box = gitSandbox(); });
afterEach(() => { disk.full = false; box.close(); });

it("leaves no lock behind when the disk is full while the staging is put back", async () => {
    const f = box.feature();
    box.put("old","1\n"); box.git("add","old"); box.git("commit","-qm","old"); box.git("rm","-q","old");
    // Git makes no stash.
    box.hook("reference-transaction","exit 1\n");
    const files = (await f.status()).changes.map(row => row.id);
    disk.full = true;
    expect(await code(f.go({kind:"stash",message:"",untracked:false,files}))).toBe("stash-failed");
    expect(existsSync(join(box.root,".git/index.lock"))).toBe(false);
});
