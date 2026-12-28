import { fileURLToPath } from "node:url";
import { SHARE_ENV, Worker } from "node:worker_threads";
import { validateNativeRuntimeInvocation, type NativeRuntimeInvocation } from "../../container-runtime.js";
import { engineCauseCodes } from "../../environment/domain/engine-causes.js";
import type { PreparedDocker } from "../../execution/adapters/docker.js";
import { requireHelper } from "../../system/adapters/helpers.js";
import { ServerError } from "./errors.js";

type Place = [root: string, cwd: string, profile?: string];
type Look = "engine" | "running" | "prepared";
export interface Question { id: number; look: Look; place: Place }
export type Answer = {id: number} & ({value: unknown} | {refused: {code: string; message: string}} | {failed: Error});

/** So long a thread is believed about which container engine this computer uses. */
const trusted = 15000;
const engineMayDiffer: ReadonlySet<string> = new Set(["engine-missing","engine-unavailable","engine-unsupported",...engineCauseCodes,"environment-not-ready"]);
const native = () => new Worker(fileURLToPath(new URL("../composition/container-thread.js",import.meta.url)),{env:SHARE_ENV});

/** Asks Docker without holding up the server, which also carries the input and output of every terminal meanwhile. */
export function containerLookup(open: () => Worker = native, ready = () => requireHelper("containers"), now = () => performance.now()) {
    interface Waiting { done(value: unknown): void; failed(error: Error): void }
    /** A thread keeps the container engine that it found first. */
    interface Asker { thread: Worker; waiting: Map<number,Waiting>; born: number }
    const asked = new Map<string,Promise<unknown>>();
    let current: Asker | undefined, last = 0;
    const isOld = (asker: Asker | undefined) => asker !== undefined && now() - asker.born > trusted;
    const dismiss = (asker: Asker) => { if (asker !== current && !asker.waiting.size) void asker.thread.terminate(); };
    /** The next question goes to a new thread, which looks for the engine again. This one still answers what it was asked. */
    function retire(asker: Asker) {
        if (current === asker) current = undefined;
        dismiss(asker);
    }
    function start(): Asker {
        const own = open(), waiting = new Map<number,Waiting>(), asker = {thread:own,waiting,born:now()};
        const ended = (error: Error) => {
            if (current === asker) current = undefined;
            const all = [...waiting.values()];
            waiting.clear();
            for (const {failed} of all) failed(error);
        };
        own.on("message",(answer: Answer) => {
            const found = waiting.get(answer.id);
            waiting.delete(answer.id);
            if ("value" in answer) found?.done(answer.value);
            else found?.failed("refused" in answer ? new ServerError(answer.refused.code,answer.refused.message) : answer.failed);
            dismiss(asker);
        });
        own.on("error",error => ended(error instanceof Error ? error : new Error(String(error))));
        own.on("exit",() => ended(new Error("The thread that asks Docker has ended.")));
        // It never keeps a server alive that wants to end. Listening to its messages would take that back, so this comes last.
        own.unref();
        return asker;
    }
    async function askOnce(look: Look, place: Place) {
        if (!current) await ready();
        const asker = current ??= start(), id = ++last;
        const answer = new Promise<unknown>((done,failed) => {
            asker.waiting.set(id,{done,failed});
            asker.thread.postMessage({id,look,place} satisfies Question);
        });
        return {asker,answer};
    }
    /** The user may have chosen another engine since this thread looked for it. A new session must join the present one, whoever asks for the
     *  engine wants the present one too, and "there is none" is said only by a thread that has just looked. */
    async function ask(look: Look, place: Place) {
        if (current && look !== "running" && isOld(current)) retire(current);
        const {asker,answer} = await askOnce(look,place);
        try { return await answer; }
        catch (error) {
            if (!(error instanceof ServerError) || !engineMayDiffer.has(error.code) || !isOld(asker)) throw error;
            retire(asker);
            return (await askOnce(look,place)).answer;
        }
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
