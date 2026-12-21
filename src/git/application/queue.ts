/** Runs work under the same key one after the other. */
export function createQueue() {
    const last = new Map<string,Promise<unknown>>();
    return function serial<T>(key: string, work: () => Promise<T>): Promise<T> {
        const before = last.get(key) ?? Promise.resolve();
        const task = before.then(work,work);
        const settled = task.catch(() => undefined).then(() => { if (last.get(key) === settled) last.delete(key); });
        last.set(key,settled);
        return task;
    };
}
export type Queue = ReturnType<typeof createQueue>;
