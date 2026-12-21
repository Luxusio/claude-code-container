/** Runs work under the same key one after the other. Several keys are always taken in the same order. */
export function createQueue() {
    const last = new Map<string,Promise<unknown>>();
    function one<T>(key: string, work: () => Promise<T>): Promise<T> {
        const before = last.get(key) ?? Promise.resolve();
        const task = before.then(work,work);
        const settled = task.catch(() => undefined).then(() => { if (last.get(key) === settled) last.delete(key); });
        last.set(key,settled);
        return task;
    }
    return <T>(keys: string[], work: () => Promise<T>): Promise<T> =>
        [...new Set(keys)].sort().reduceRight<() => Promise<T>>((inner,key) => () => one(key,inner),work)();
}
export type Queue = ReturnType<typeof createQueue>;
