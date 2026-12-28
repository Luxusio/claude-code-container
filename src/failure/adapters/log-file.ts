import { renameSync, statSync } from "node:fs";

const limit = 1024 * 1024;
/** Call it before a program is started that adds to this file. A long one becomes `.old` in place of the one before, so both stay small. */
export function turnLog(file: string) {
    try { if (statSync(file).size > limit) renameSync(file,file + ".old"); }
    catch { /* none yet, or another program has it open: the next start tries again */ }
}
