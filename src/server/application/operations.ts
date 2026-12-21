export interface OperationRecord {
    id: string;
    /** What was asked. A different request under the same ID is refused. */
    meaning: string;
    state: "started" | "done" | "failed";
    at: number;
    result?: unknown;
    code?: string;
    message?: string;
}
export interface OperationStore { update<T>(change: (records: OperationRecord[]) => T): T }
export interface OperationErrors {
    conflict(): Error;
    unconfirmed(): Error;
    repeat(code: string | undefined, message: string): Error;
    describe(error: unknown): {code?: string; message: string};
}
const kept = 2000;

/** Writes that must not happen twice: commits, pushes, clones, merge requests, automation steps.
 *  The intent is stored first. If the server ends before the outcome is known, repeating the
 *  request reports `unconfirmed` instead of writing again. `reconcile` may look up what happened. */
export function createOperations(store: OperationStore, now: () => number, errors: OperationErrors) {
    const running = new Map<string,{meaning: string; task: Promise<unknown>}>();
    async function attempt<T>(id: string, meaning: string, write: () => Promise<T>, reconcile?: () => Promise<{result: T} | "not-done" | undefined>): Promise<T> {
        const earlier = store.update(records => {
            const found = records.find(r => r.id === id);
            if (found) return {...found};
            records.push({id,meaning,state:"started",at:now()});
            // Unfinished intents are evidence. Drop only finished ones.
            for (let i = 0; records.length > kept && i < records.length;) if (records[i].state === "started") i++; else records.splice(i,1);
        });
        if (earlier && earlier.meaning !== meaning) throw errors.conflict();
        if (earlier?.state === "done") return earlier.result as T;
        if (earlier?.state === "failed") throw errors.repeat(earlier.code,earlier.message ?? "");
        const finish = (change: Partial<OperationRecord>) => store.update(records => { Object.assign(records.find(r => r.id === id) ?? {},change); });
        if (earlier) {
            const known = await reconcile?.();
            if (known === undefined) throw errors.unconfirmed();
            if (known !== "not-done") { finish({state:"done",result:known.result}); return known.result; }
        }
        let result: T;
        try { result = await write(); }
        catch (error) {
            const {code,message} = errors.describe(error);
            // An unknown outcome stays "started", so nobody treats it as safe to repeat.
            if (code !== "unconfirmed") finish({state:"failed",code,message});
            throw error;
        }
        finish({state:"done",result});
        return result;
    }
    return {
        run<T>(id: string, meaning: string, write: () => Promise<T>, reconcile?: () => Promise<{result: T} | "not-done" | undefined>): Promise<T> {
            const current = running.get(id);
            if (current) return current.meaning === meaning ? current.task as Promise<T> : Promise.reject(errors.conflict());
            const task = attempt(id,meaning,write,reconcile).finally(() => running.delete(id));
            running.set(id,{meaning,task});
            return task;
        },
    };
}
export type Operations = ReturnType<typeof createOperations>;
