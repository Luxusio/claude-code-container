import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { probeDeviceRuntimeProcessLiveness, readStableProcessStart, readStableProcessStartAsync } from "@ccc/device-lab/device-lab-process-identity.js";
import { withSharedMutationLockAsync, writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { featureDirectory, persistentDirectory } from "../../server/adapters/json-store.js";
import { recorder } from "./process.js";

const name = (common: string) => "git-" + createHash("sha256").update(common).digest("hex");
const directory = () => join(persistentDirectory(),"repositories"), suffix = ".run.json";
const runs = (common: string) => join(directory(),name(common) + suffix);
const run = z.object({cwd:z.string(),pid:z.int().positive(),started:z.string().optional(),removes:z.string().optional()});
function recorded(file: string) {
    try { return run.parse(JSON.parse(readFileSync(file,"utf8"))); } catch { return undefined; }
}
/** Git that this server runs now. It is known to live, without asking the system about it again and again. */
const own = new Set<number>();
/** What was found out about the process behind a record. The system answers that slowly on Windows, and everything waits for it. */
const known = new Map<string,{same: boolean; at: number}>(), knownFor = 10000;
function isAlive({pid,started}: z.infer<typeof run>) {
    if (own.has(pid)) return true;
    const key = pid + " " + started;
    if (probeDeviceRuntimeProcessLiveness(pid) === "exited") { known.delete(key); return false; }
    if (!started) return true;
    // The number may belong to a later process by now.
    const keep = (now: string | null) => { const found = {same:!now || now === started,at:performance.now()}; known.set(key,found); return found.same; };
    const last = known.get(key);
    if (!last) return keep(readStableProcessStart(pid));
    // What was another process stays another one. For the same one the answer is renewed while the last one still counts.
    if (last.same && performance.now() - last.at > knownFor) {
        last.at = performance.now();
        void readStableProcessStartAsync(pid).then(keep,() => undefined);
    }
    return last.same;
}
/** Git that changes this repository right now, even if the server that started it has ended. */
export function surviving(common: string): {cwd: string} | undefined {
    const found = recorded(runs(common));
    return found && isAlive(found) ? found : undefined;
}
/** Folders that Git deletes right now, in any repository, even if the server that started it has ended. */
export function foldersBeingRemoved(): string[] {
    let files: string[];
    try { files = readdirSync(directory()).filter(file => file.endsWith(suffix)); } catch { return []; }
    return files.flatMap(file => {
        const found = recorded(join(directory(),file));
        return found?.removes !== undefined && isAlive(found) ? [found.removes] : [];
    });
}

/** For a removal that this process does itself. No session starts in the folder meanwhile, whichever process is asked. */
export async function whileRemoving<T>(path: string, work: () => Promise<T>): Promise<T> {
    const file = runs(path);
    featureDirectory("repositories");
    writeJsonFileAtomically(file,{cwd:path,pid:process.pid,started:readStableProcessStart(process.pid) ?? undefined,removes:path});
    try { return await work(); } finally { rmSync(file,{force:true}); }
}

/**
 * One change of branches or worktrees at a time per shared Git directory, for all CCC processes of this user. `common`
 * is its real path. Programs outside CCC do not know this lock, so every change also passes Git the value it expects.
 * A lock of a process that ended is taken over, but only once the Git that it started has ended too.
 */
export async function withRepositoryLock<T>(common: string, work: () => Promise<T>, busy: () => Error, waitMs: number): Promise<T> {
    const file = join(featureDirectory("repositories"),name(common) + ".lock"), end = performance.now() + waitMs;
    let running: number | undefined;
    const record = {
        begin(cwd: string, pid: number, removes?: string) {
            // Git runs in any case, so a full disk must not break this off.
            const keep = (started?: string) => { try { writeJsonFileAtomically(runs(common),{cwd,pid,started,removes}); } catch { /* not recorded */ } };
            running = pid;
            own.add(pid);
            keep();
            // Tells it from a later process with this number. Nothing waits for the answer.
            void readStableProcessStartAsync(pid).then(started => { if (started && running === pid) keep(started); },() => undefined);
        },
        end() {
            if (running !== undefined) own.delete(running);
            running = undefined;
            rmSync(runs(common),{force:true});
        },
    };
    let started = false;
    try {
        return await withSharedMutationLockAsync(file,async () => {
            started = true;
            for (; surviving(common); await delay(250)) if (performance.now() > end) throw busy();
            return recorder.run(record,work);
        },{waitMs});
    } catch (error) {
        if (!started && (error as {code?: string}).code === "shared-mutation-lock-timeout") throw busy();
        throw error;
    }
}
