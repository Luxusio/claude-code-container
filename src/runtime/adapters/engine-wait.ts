import { containerEngineFailureHint } from "../../container-runtime.js";

/** How long CCC waits altogether for an engine that stopped answering. */
export const engineWaitMs = 10_000;
const pause = 1000;
let waited = 0;

/** After another command asked the engine itself. One that is off now is not waited for: that would only keep the user waiting for the same answer. */
export function engineAnswered(runs: boolean) { waited = runs ? 0 : engineWaitMs; }

/** Repeats a command that only reads while the engine itself does not answer, for example because Docker Desktop hiccups.
 *  Never for one that changes something: nobody knows whether the engine still did it. A process waits this long only once, until the engine answers again. */
export function readFromEngine<T extends {status: number | null; stderr: unknown}>(read: () => T, sleep = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }): T {
    for (let told = false;; told = true) {
        const result = read();
        if (result.status === 0 || !containerEngineFailureHint(String(result.stderr ?? ""))) {
            waited = 0;
            return result;
        }
        if (waited >= engineWaitMs) return result;
        if (!told) console.error(`[ccc] The container engine does not answer. Trying again for up to ${engineWaitMs / 1000} seconds.`);
        sleep(pause);
        waited += pause;
    }
}
