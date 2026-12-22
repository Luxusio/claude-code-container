import { spawn, spawnSync, type SpawnOptions, type SpawnSyncOptions } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BoundNativeRuntimeRunner } from "../../container-runtime.js";

/** Runs the container scripts with the shell of this computer, below a temporary folder. */
export function folderContainer(root: string) {
    for (const path of ["dev/shm","home/ccc"]) mkdirSync(join(root,path),{recursive:true});
    // macOS has no such program. The lock belongs to the open file of the shell, as with the real one.
    const flock = existsSync("/usr/bin/flock") ? "/usr/bin/flock" : join(root,"flock");
    if (flock !== "/usr/bin/flock") writeFileSync(flock,"#!/usr/bin/perl\nuse Fcntl ':flock'; my $now = $ARGV[0] eq '-n' ? shift : 0; "
        + "open(my $file,'<&=' . $ARGV[0]) or exit 1; flock($file,$now ? LOCK_EX | LOCK_NB : LOCK_EX) or exit 1;\n",{mode:0o700});
    // Neither has it a "mv" that never moves into a folder which already has the name, or a "diff" that compares links.
    const move = join(root,"mv-nT");
    writeFileSync(move,'#!/bin/sh\nif [ -e "$2" ] || [ -L "$2" ]; then exit 1; fi\nexec /bin/mv "$1" "$2"\n',{mode:0o700});
    const calls: string[][] = [];
    const here = (text: string) => text.replaceAll("/dev/shm",join(root,"dev/shm")).replaceAll("/home/ccc",join(root,"home/ccc"))
        .replaceAll("mv -fT","mv -f").replaceAll("/bin/mv -nT",move).replaceAll("diff -r --no-dereference","diff -r").replaceAll("/usr/bin/flock",flock);
    const command = (args: readonly string[]) => {
        calls.push([...args]);
        const [file,...rest] = args.slice(args[1] === "-i" ? 3 : 2).map(here);
        return {file,rest};
    };
    const runner = {
        spawn(args: readonly string[], options?: SpawnOptions) { const {file,rest} = command(args); return spawn(file,rest,options ?? {}); },
        spawnSync(args: readonly string[], options?: SpawnSyncOptions) {
            // This container mounts nothing.
            if (args[0] === "container") return {status:0,stdout:"[]"};
            const {file,rest} = command(args); return spawnSync(file,rest,options);
        },
    } as unknown as BoundNativeRuntimeRunner;
    return {runner,calls,path:here};
}
