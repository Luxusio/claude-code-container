import type { Kind } from "../../failure/domain/index.js";

export interface OperationRecord {
    id: string;
    /** What was asked. A different request under the same ID is refused. */
    meaning: string;
    state: "started" | "done" | "failed";
    at: number;
    result?: unknown;
    code?: string;
    message?: string;
    kind?: Kind;
    /** The process that carries it out. While it lives, its write may still be on the way. */
    executor?: Executor;
}
export interface Executor { pid: number; started?: string }
interface OperationStore {
    update<T>(change: (records: OperationRecord[]) => T): T;
    /** Requests whose finished record was dropped. */
    dropped: {has(id: string): boolean; add(id: string): void};
}
export interface Refusal { code: string; message: string; kind: Kind }
export interface OperationErrors {
    conflict(): Error;
    /** The request was answered, but its record is gone. */
    forgotten(): Error;
    unconfirmed(cause?: unknown): Error;
    repeat(refusal: Partial<Refusal>): Error;
    /** What to answer from now on if this error says for certain that nothing was done. Undefined for every other error. */
    refusal(error: unknown): Refusal | undefined;
    /** What to answer to an error that is no refusal. Whoever asked must see that the write may have taken effect. */
    unclear(error: unknown): Error;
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
    /** Outcomes that the store did not take, for example because the disk was full. Only this process knows them. */
    const unsaved = new Map<string,OperationRecord>();
    /** Unfinished intents are evidence. Only finished records go, and their requests stay used. */
    function dropOldest(records: OperationRecord[]) {
        for (let i = 0; records.length > kept && i < records.length;) {
            if (records[i].state === "started") {
                i++;
                continue;
            }
            // A refusal for a passing reason proves that nothing was done, so the same request may come again.
            if (records[i].state !== "failed" || !errors.passes?.(records[i].code)) store.dropped.add(records[i].id);
            records.splice(i,1);
        }
    }
    /** What happened stays true if it cannot be stored, so this never throws. */
    function keep(record: OperationRecord) {
        unsaved.set(record.id,record);
        try {
            store.update(records => { Object.assign(records.find(r => r.id === record.id) ?? {},record); });
            unsaved.delete(record.id);
        } catch { /* The next request with this ID tries again. */ }
    }
    async function attempt<T>(id: string, meaning: string, write: () => Promise<T>, reconcile: Reconcile<T>): Promise<T> {
        const open = (r: OperationRecord) => r.state === "started" || r.state === "failed" && reconcile !== nobodyCanTell && !!errors.passes?.(r.code);
        const intent: OperationRecord = {id,meaning,state:"started",at:now(),executor:self};
        /** The record as it was. `taken`: this process carries the request out from now on. */
        function look(): {earlier?: OperationRecord; taken: boolean} {
            let earlier: OperationRecord | undefined;
            try {
                return store.update(records => {
                    const found = records.find(r => r.id === id);
                    if (!found) {
                        if (store.dropped.has(id)) throw errors.forgotten();
                        records.push(intent);
                        dropOldest(records);
                        return {taken:true};
                    }
                    earlier = {...found};
                    // Take over in the same step, so that two successors cannot both do it.
                    const taken = open(found) && found.meaning === meaning && !(found.state === "started" && elsewhere(found));
                    if (taken) {
                        found.state = "started";
                        found.executor = self;
                    }
                    return {earlier,taken};
                });
            } catch (error) {
                // The record could be read but not taken over. What it says about the earlier attempt still holds.
                if (!earlier) throw error;
                return {earlier,taken:false};
            }
        }
        const missed = unsaved.get(id);
        if (missed) keep(missed);
        const memory = unsaved.get(id);
        let {earlier,taken} = memory ? {earlier:memory,taken:false} : look();
        // Another process of this user is carrying it out right now. Its result is the answer.
        for (let waited = 0; waited < 60000 && !taken && earlier?.state === "started" && earlier.meaning === meaning && elsewhere(earlier); waited += 250) {
            await pause(250);
            ({earlier,taken} = look());
        }
        if (earlier && earlier.meaning !== meaning) throw errors.conflict();
        if (earlier?.state === "done") return earlier.result as T;
        const refused = earlier?.state === "failed" ? errors.repeat(earlier) : undefined;
        if (!taken) throw refused ?? errors.unconfirmed();
        const finish = (change: Partial<OperationRecord>) => keep({...intent,at:earlier?.at ?? intent.at,...change});
        if (earlier) {
            let known: Awaited<ReturnType<Reconcile<T>>>;
            try { known = await reconcile(); }
            catch (error) {
                // Only the look was refused. That says nothing about the write.
                if (!refused) throw errors.refusal(error) ? errors.unconfirmed(error) : errors.unclear(error);
            }
            if (known === undefined) {
                if (!refused) throw errors.unconfirmed();
                finish({...earlier,executor:self});
                throw refused;
            }
            if (known !== "not-done") {
                finish({state:"done",result:known.result});
                return known.result;
            }
        }
        let result: T;
        try { result = await write(); }
        catch (error) {
            const refusal = errors.refusal(error);
            // Anything else may have taken effect. It stays "started", so nobody treats it as safe to repeat.
            if (!refusal) throw errors.unclear(error);
            finish({state:"failed",...refusal});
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
