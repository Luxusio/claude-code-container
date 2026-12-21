import { ExtensionError } from "../domain/index.js";
import type { Registration } from "../ports/lifecycle.js";

/** Built-in and external contributions share this list. Pure bookkeeping, no lifecycle.
 *  Owners are kept apart: an external extension with the ID of a built-in module cannot replace it. */
export function createRegistry(report: (error: unknown) => void) {
    const builtin = new Map<string,Registration[]>(), owners = new Map<string,Registration[]>();
    const listeners = new Set<() => void>();
    const notify = () => { for (const listener of [...listeners]) try { listener(); } catch (error) { report(error); } };
    const all = () => [...builtin.values(),...owners.values()].flat();
    /** All or nothing, with one notification. */
    function put(map: Map<string,Registration[]>, owner: string, items: Registration[]) {
        const earlier = map.get(owner) ?? [], taken = new Set(all().filter(i => !earlier.includes(i)).map(i => i.kind + "\n" + i.id));
        for (const {kind,id} of items) {
            const key = kind + "\n" + id;
            if (taken.has(key)) throw new ExtensionError("duplicate","이미 등록된 기능입니다: " + kind + " " + id);
            taken.add(key);
        }
        map.set(owner,items);
        notify();
    }
    return {
        replace:(owner: string, items: Registration[]) => put(owners,owner,items),
        remove(owner: string) { if (owners.delete(owner)) notify(); },
        has:(owner: string) => owners.has(owner),
        of:(owner: string) => owners.get(owner) ?? [],
        /** Returns the removal. */
        builtin(owner: string, items: Registration[]) {
            if (builtin.has(owner)) throw new ExtensionError("duplicate","Already registered: " + owner);
            put(builtin,owner,items);
            return () => { if (builtin.get(owner) === items) { builtin.delete(owner); notify(); } };
        },
        reserved:(owner: string) => builtin.has(owner),
        ofBuiltin:(owner: string) => builtin.get(owner) ?? [],
        list:(kind: string) => all().filter(i => i.kind === kind).map(i => i.value),
        get:(kind: string, id: string) => all().find(i => i.kind === kind && i.id === id)?.value,
        changed(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}
export type Registry = ReturnType<typeof createRegistry>;
