import { ExtensionError } from "../domain/index.js";
import type { Registration } from "../ports/lifecycle.js";

/** Built-in and external contributions share this list. Pure bookkeeping, no lifecycle. */
export function createRegistry(report: (error: unknown) => void) {
    const owners = new Map<string,Registration[]>();
    const listeners = new Set<() => void>();
    const notify = () => { for (const listener of [...listeners]) try { listener(); } catch (error) { report(error); } };
    return {
        /** All or nothing, with one notification. */
        replace(owner: string, items: Registration[]) {
            const taken = new Set([...owners].flatMap(([name,list]) => name === owner ? [] : list.map(i => i.kind + "\n" + i.id)));
            for (const {kind,id} of items) {
                const key = kind + "\n" + id;
                if (taken.has(key)) throw new ExtensionError("duplicate","이미 등록된 기능입니다: " + kind + " " + id);
                taken.add(key);
            }
            owners.set(owner,items);
            notify();
        },
        remove(owner: string) { if (owners.delete(owner)) notify(); },
        has:(owner: string) => owners.has(owner),
        of:(owner: string) => owners.get(owner) ?? [],
        list:(kind: string) => [...owners.values()].flat().filter(i => i.kind === kind).map(i => i.value),
        get:(kind: string, id: string) => [...owners.values()].flat().find(i => i.kind === kind && i.id === id)?.value,
        changed(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}
export type Registry = ReturnType<typeof createRegistry>;
