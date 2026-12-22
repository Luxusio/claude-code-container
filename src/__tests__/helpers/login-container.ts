import { spawn, spawnSync, type SpawnOptions, type SpawnSyncOptions } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { BoundNativeRuntimeRunner } from "../../container-runtime.js";

/** Runs the container scripts with the shell of this computer, below a temporary folder. */
export function folderContainer(root: string) {
    for (const path of ["dev/shm","home/ccc"]) mkdirSync(join(root,path),{recursive:true});
    const calls: string[][] = [];
    const here = (text: string) => text.replaceAll("/dev/shm",join(root,"dev/shm")).replaceAll("/home/ccc",join(root,"home/ccc"))
        .replaceAll("mv -fT","mv -f").replaceAll("mv -nT","mv -n");
    const command = (args: readonly string[]) => {
        calls.push([...args]);
        const [file,...rest] = args.slice(args[1] === "-i" ? 3 : 2).map(here);
        return {file,rest};
    };
    const runner = {
        spawn(args: readonly string[], options?: SpawnOptions) { const {file,rest} = command(args); return spawn(file,rest,options ?? {}); },
        spawnSync(args: readonly string[], options?: SpawnSyncOptions) { const {file,rest} = command(args); return spawnSync(file,rest,options); },
    } as unknown as BoundNativeRuntimeRunner;
    return {runner,calls,path:here};
}
