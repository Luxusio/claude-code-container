// File numbers as Windows gives them: neighbours that an ordinary number of JavaScript cannot tell apart.
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { removeOwnedAndroidAvdArtifactsAsync } from "@ccc/device-lab/providers/state/android-avd-storage.mjs";
import { sameFile, statOfPath } from "@ccc/device-lab/providers/adapters/state/file-identity.mjs";
import { assertStateDirectoriesUnchanged, secureStateParentDirectory } from "../../packages/device-lab/src/device-lab-shared-state.js";
import * as ours from "../../packages/device-lab/src/device-lab-state-file.js";
import * as shared from "../../packages/device-lab/providers/state/state-file.mjs";

const swap = vi.hoisted(() => ({onOpen:undefined as (() => void) | undefined}));
vi.mock("fs", async importOriginal => {
    const fs = await importOriginal<typeof import("node:fs")>(), numbers = new Map<string,bigint>();
    type Stat = {ino: number | bigint; dev: number | bigint};
    const like = <T extends Stat>(stat: T): T => {
        const key = stat.dev + ":" + stat.ino;
        if (!numbers.has(key)) numbers.set(key,(1n << 62n) + BigInt(numbers.size + 1));
        const ino = numbers.get(key)!;
        return Object.assign(stat,{ino:typeof stat.ino === "bigint" ? ino : Number(ino)});
    };
    const lstatSync = (path: string, options?: object) => like(fs.lstatSync(path,options) as Stat);
    const changed = {...fs,lstatSync,
        fstatSync:(fd: number, options?: object) => like(fs.fstatSync(fd,options) as Stat),
        openSync:(...args: Parameters<typeof fs.openSync>) => { const fd = fs.openSync(...args); swap.onOpen?.(); return fd; },
        promises:{...fs.promises,lstat:async (path: string, options?: object) => like(await fs.promises.lstat(path,options) as Stat)}};
    return {...changed,default:changed};
});

const owner = "a".repeat(16), name = `ccc-${owner}-phone`;
let root: string;
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(),"ccc-numbers-"))); });
afterEach(() => { swap.onOpen = undefined; rmSync(root,{recursive:true,force:true}); });

it("tells neighbours apart, and refuses numbers that lost digits", () => {
    mkdirSync(join(root,"one")); mkdirSync(join(root,"two"));
    const one = statOfPath(join(root,"one")), two = statOfPath(join(root,"two"));
    expect(Number(one.ino)).toBe(Number(two.ino));
    expect(sameFile(one,two)).toBe(false); expect(sameFile(one,statOfPath(join(root,"one")))).toBe(true);
    expect(() => sameFile(one,{dev:one.dev,ino:Number(two.ino) as never})).toThrow("bigint");
});

it("does not delete an emulator folder that was put there meanwhile", async () => {
    const folder = join(root,name + ".avd"), verifyInactive = vi.fn(() => {
        if (verifyInactive.mock.calls.length === 1) { renameSync(folder,join(root,"kept")); mkdirSync(folder); writeFileSync(join(folder,"foreign"),"x"); }
        return true;
    });
    mkdirSync(folder); writeFileSync(join(root,name + ".ini"),"x");
    await expect(removeOwnedAndroidAvdArtifactsAsync(name,owner,{root,verifyInactive})).rejects.toThrow(/changed/);
    expect(statOfPath(join(folder,"foreign")).isFile()).toBe(true);
});

it("sees that a folder of the device records was replaced", () => {
    const folder = join(root,".ccc","devices"); mkdirSync(folder,{recursive:true});
    const known = secureStateParentDirectory(join(folder,"x.json"));
    assertStateDirectoriesUnchanged(known);
    renameSync(folder,join(root,"old")); mkdirSync(folder);
    expect(() => { assertStateDirectoriesUnchanged(known); }).toThrow(/Unsafe/);
});

for (const [kind,binding] of [["ours",ours],["shared",shared]] as const) it(`does not read a record that was replaced while it was opened (${kind})`, () => {
    const file = join(root,"record"); writeFileSync(file,"old");
    swap.onOpen = () => { swap.onOpen = undefined; renameSync(file,file + ".old"); writeFileSync(file,"new"); };
    expect(() => binding.readDeviceLabBinaryFile(file,"f",99)).toThrow("f-state-invalid");
    expect(binding.readDeviceLabBinaryFile(file,"f",99)?.toString()).toBe("new");
});
