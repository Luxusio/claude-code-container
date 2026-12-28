import { renameSync } from "node:fs";
import { setTimeout } from "node:timers/promises";

/** Whether another program had the file or folder open. Windows has three codes for it. Elsewhere the other two mean that the user has no right to it. */
export const isHeldOpen = (error: unknown) => (process.platform === "win32" ? ["EPERM","EACCES","EBUSY"] : ["EBUSY"]).includes((error as NodeJS.ErrnoException | undefined)?.code ?? "");
/** A scanner or an index opens new files for a moment, and their folder cannot be renamed meanwhile. Gives up after some seconds. */
export async function renamePatiently(from: string, to: string) {
    for (let attempt = 1; ; attempt++) {
        try { renameSync(from,to); return; }
        catch (error) { if (!isHeldOpen(error) || attempt === 10) throw error; }
        await setTimeout(attempt * 100);
    }
}
