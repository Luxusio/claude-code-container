import { uptime } from "node:os";
import { z } from "zod";
import { probeDeviceRuntimeProcessLiveness } from "@ccc/device-lab/device-lab-process-identity.js";
import { sameProcess, startedAt } from "../../credentials/adapters/process-start.js";
import { endTree } from "../../process-tree.js";
import { jsonStore } from "../../server/adapters/json-store.js";

/** `by`: the CCC server that started it. `at`: when, in milliseconds. */
interface Running { pid: number; by: number; at: number }
export const runningServers = () => jsonStore<Running[]>({file:"plugins/running.json",version:1,initial:() => [],
    schema:z.array(z.object({pid:z.number().int().positive(),by:z.number().int().positive(),at:z.number()}))});

/** Writes down a program that would go on if CCC itself ended without warning. Call the answer once the program is gone. */
export function noteProgram(pid: number, report: (error: unknown) => void): () => void {
    const own = {pid,by:process.pid,at:Date.now()};
    // The program runs also without the note.
    const safely = (change: (all: Running[]) => Running[]) => { try { runningServers().update(all => { all.splice(0,all.length,...change(all)); }); } catch (error) { report(error); } };
    const others = (all: Running[]) => all.filter(r => r.pid !== pid);
    safely(all => [...others(all),own]);
    return () => { safely(others); };
}

/** Whether something of what the note is about can still run. Its number can belong to another program by now. */
function isLeft({pid,at}: Running) {
    const start = startedAt(pid);
    if (start !== undefined) return Math.abs(start - at) <= 5000;
    if (process.platform === "win32" || at < Date.now() - uptime() * 1000) return false;
    // It has ended itself, but not what it started. No other program gets the number of a group that is still there.
    return probeDeviceRuntimeProcessLiveness(pid) === "exited";
}
/** Ends what a CCC that is gone has left behind, before the same program starts again on the same data. */
export async function endLeftovers() {
    const store = runningServers(), gone = store.read().filter(({by,at}) => by === process.pid ? at < Date.now() - process.uptime() * 1000 : !sameProcess(by,at));
    if (!gone.length) return;
    await Promise.all(gone.filter(isLeft).map(({pid}) => endTree(pid)));
    store.update(all => { all.splice(0,all.length,...all.filter(r => !gone.some(g => g.pid === r.pid && g.at === r.at))); });
}
