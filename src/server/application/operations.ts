export interface OperationRecord {
    id: string;
    /** What was asked. A different request under the same ID is refused. */
    meaning: string;
    state: "started" | "done" | "failed";
    at: number;
    result?: unknown;
    code?: string;
    message?: string;
    /** The process that carries it out. While it lives, its write may still be on the way. */
    executor?: Executor;
}
export interface Executor { pid: number; started?: string }
export interface OperationStore { update<T>(change: (records: OperationRecord[]) => T): T }
export interface OperationErrors {
    conflict(): Error;
    unconfirmed(): Error;
    repeat(code: string | undefined, message: string): Error;
    /** What to answer from now on if this error says for certain that nothing was done. Undefined for every other error. */
    refusal(error: unknown): {code: string; message: string} | undefined;
    /** The cause of this refusal can go away, so the same request may work later. */
    passes?(code: string | undefined): boolean;
}
/** What really happened to a write. Undefined: nobody can tell. */
export type Reconcile<T> = () => Promise<{result: T} | "not-done" | undefined>;
/** For writes whose outcome cannot be looked up. Repeating one without a known outcome is refused. */
export const nobodyCanTell = async (): Promise<undefined> => undefined;
const kept = 2000;

/** Writes that must not happen twice: commits, pushes, clones, merge requests, automation steps.
 *  The intent is stored first. If the server ends before the outcome is known, repeating the
 *  request reports `unconfirmed` instead of writing again. `reconcile` may look up what happened.
 *  A refusal whose cause can pass is no final answer either: where `reconcile` finds nothing done, the request is carried out. */
export function createOperations(store: OperationStore, now: () => number, errors: OperationErrors, self: Executor, lives: (executor: Executor) => boolean,
    pause: (milliseconds: number) => Promise<void> = async () => undefined) {
    const mine = (e?: Executor) => e?.pid === self.pid && e.started === self.started;
    const elsewhere = ({executor}: OperationRecord) => executor !== undefined && !mine(executor) && lives(executor);
    const running = new Map<string,{meaning: string; task: Promise<unknown>}>();
    async function attempt<T>(id: string, meaning: string, write: () => Promise<T>, reconcile: Reconcile<T>): Promise<T> {
        const open = (r: OperationRecord) => r.state === "started" || r.state === "failed" && reconcile !== nobodyCanTell && !!errors.passes?.(r.code);
        const look = () => store.update(records => {
            const found = records.find(r => r.id === id);
            if (found) {
                const before = {...found};
                // Take over in the same step, so that two successors cannot both do it.
                if (open(found) && found.meaning === meaning && !(found.state === "started" && elsewhere(found))) {
                    found.state = "started";
                    found.executor = self;
                }
                return before;
            }
            records.push({id,meaning,state:"started",at:now(),executor:self});
            // Unfinished intents are evidence. Drop only finished ones.
            for (let i = 0; records.length > kept && i < records.length;) if (records[i].state === "started") i++; else records.splice(i,1);
        });
        let earlier = look();
        // Another process of this user is carrying it out right now. Its result is the answer.
        for (let waited = 0; waited < 60000 && earlier?.state === "started" && earlier.meaning === meaning && elsewhere(earlier); waited += 250) {
            await pause(250);
            earlier = look();
        }
        if (earlier && earlier.meaning !== meaning) throw errors.conflict();
        if (earlier?.state === "done") return earlier.result as T;
        const refused = earlier?.state === "failed" ? errors.repeat(earlier.code,earlier.message ?? "") : undefined;
        if (refused && !open(earlier!)) throw refused;
        const finish = (change: Partial<OperationRecord>) => store.update(records => { Object.assign(records.find(r => r.id === id) ?? {},change); });
        if (earlier) {
            if (!refused && elsewhere(earlier)) throw errors.unconfirmed();
            const known = await reconcile();
            if (known === undefined) {
                if (!refused) throw errors.unconfirmed();
                finish({state:"failed"});
                throw refused;
            }
            if (known !== "not-done") { finish({state:"done",result:known.result}); return known.result; }
        }
        let result: T;
        try { result = await write(); }
        catch (error) {
            const refused = errors.refusal(error);
            // Anything else may have taken effect. It stays "started", so nobody treats it as safe to repeat.
            if (refused) finish({state:"failed",...refused});
            throw error;
        }
        finish({state:"done",result});
        return result;
    }
    return {
        run<T>(id: string, meaning: string, write: () => Promise<T>, reconcile: Reconcile<T>): Promise<T> {
            const current = running.get(id);
            if (current) return current.meaning === meaning ? current.task as Promise<T> : Promise.reject(errors.conflict());
            const task = attempt(id,meaning,write,reconcile).finally(() => running.delete(id));
            running.set(id,{meaning,task});
            return task;
        },
    };
}
export type Operations = ReturnType<typeof createOperations>;
