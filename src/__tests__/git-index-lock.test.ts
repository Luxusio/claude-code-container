import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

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

it("leaves no lock behind when the disk is full after a commit whose hook staged something", async () => {
    const f = box.feature(), hook = join(box.root,".git/hooks/pre-commit");
    writeFileSync(hook,"#!/bin/sh\necho formatted > new.txt\ngit add new.txt\n");
    chmodSync(hook,0o755);
    box.put("new.txt","raw\n");
    await f.stage(await f.rows("new.txt"));
    disk.full = true;
    expect(await f.go({kind:"commit",message:"first"})).toMatchObject({state:"done",indexKept:true});
    expect(existsSync(join(box.root,".git/index.lock"))).toBe(false);
    box.git("add","new.txt");
    expect(box.git("status","--porcelain")).toBe("");
});
