import { fileURLToPath } from "node:url";
import { SHARE_ENV, Worker } from "node:worker_threads";
import { validateNativeRuntimeInvocation, type NativeRuntimeInvocation } from "../../container-runtime.js";
import type { PreparedDocker } from "../../execution/adapters/docker.js";
import { requireHelper } from "../../system/adapters/helpers.js";
import { ServerError } from "./errors.js";

type Place = [root: string, cwd: string, profile?: string];
type Look = "engine" | "running" | "prepared";
export interface Question { id: number; look: Look; place: Place }
export type Answer = {id: number} & ({value: unknown} | {refused: {code: string; message: string}} | {failed: Error});

const native = () => new Worker(fileURLToPath(new URL("../composition/container-thread.js",import.meta.url)),{env:SHARE_ENV});

/** Asks Docker without holding up the server, which also carries the input and output of every terminal meanwhile. */
export function containerLookup(open: () => Worker = native, ready = () => requireHelper("containers")) {
    interface Waiting { done(value: unknown): void; failed(error: Error): void }
    const waiting = new Map<number,Waiting>(), asked = new Map<string,Promise<unknown>>();
    let thread: Worker | undefined, last = 0;
    function start() {
        const own = open();
        const ended = (error: Error) => {
            if (thread !== own) return;
            thread = undefined;
            const all = [...waiting.values()];
            waiting.clear();
            for (const {failed} of all) failed(error);
        };
        own.on("message",(answer: Answer) => {
            const found = waiting.get(answer.id);
            waiting.delete(answer.id);
            if ("value" in answer) found?.done(answer.value);
            else found?.failed("refused" in answer ? new ServerError(answer.refused.code,answer.refused.message) : answer.failed);
        });
        own.on("error",error => ended(error instanceof Error ? error : new Error(String(error))));
        own.on("exit",() => ended(new Error("The thread that asks Docker has ended.")));
        // It never keeps a server alive that wants to end. Listening to its messages would take that back, so this comes last.
        own.unref();
        return own;
    }
    async function ask(look: Look, place: Place) {
        if (!thread) await ready();
        return new Promise<unknown>((done,failed) => {
            const id = ++last;
            thread ??= start();
            waiting.set(id,{done,failed});
            thread.postMessage({id,look,place} satisfies Question);
        });
    }
    /** Several panels ask about the same container at once. One answer is enough for them. */
    function shared(look: Look, place: Place) {
        const key = JSON.stringify([look,...place]), running = asked.get(key);
        if (running) return running;
        const answer = ask(look,place).finally(() => { asked.delete(key); });
        asked.set(key,answer);
        return answer;
    }
    const container = async (answer: Promise<unknown>) => {
        const {invocation,containerId,cwd} = await answer as PreparedDocker;
        return {invocation:validateNativeRuntimeInvocation(invocation),containerId,cwd};
    };
    return {
        engine:async (): Promise<NativeRuntimeInvocation> => validateNativeRuntimeInvocation(await shared("engine",["",""])),
        running:(...place: Place): Promise<PreparedDocker> => container(shared("running",place)),
        /** For a new session. It asks again each time, because the container may have been replaced since another question began. */
        prepared:(...place: Place): Promise<PreparedDocker> => container(ask("prepared",place)),
    };
}
const lookup = containerLookup();
export const containerEngine = lookup.engine;
/** See `container-lookup.ts`. */
export const runningContainer = lookup.running;
export const preparedContainer = lookup.prepared;
