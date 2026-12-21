import { isObject } from "./document.js";

export interface Change { kind: "added" | "removed" | "changed"; path: string; before?: unknown; after?: unknown }
const equal = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
function sorted(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(sorted);
    return isObject(value) ? Object.keys(value).sort().map(k => [k,sorted(value[k])]) : value;
}
export const sameDocument = equal;

/** Widgets are matched by ID, so reordering code is not a change of the screen. */
export function difference(before: unknown, after: unknown, path = ""): Change[] {
    if (equal(before,after)) return [];
    if (isObject(before) && isObject(after)) return [...new Set([...Object.keys(before),...Object.keys(after)])].flatMap(key => {
        const at = path ? path + "." + key : key;
        if (!Object.hasOwn(before,key)) return [{kind:"added" as const,path:at,after:after[key]}];
        if (!Object.hasOwn(after,key)) return [{kind:"removed" as const,path:at,before:before[key]}];
        return difference(before[key],after[key],at);
    });
    if (path.endsWith("widgets") && Array.isArray(before) && Array.isArray(after)) {
        const ids = (list: unknown[]) => new Map(list.map((w,i) => [isObject(w) && typeof w.id === "string" ? w.id : "#" + i,w]));
        const a = ids(before), b = ids(after);
        // Without unique IDs entries cannot be matched. Show the lists as they are.
        if (a.size === before.length && b.size === after.length) return [...new Set([...a.keys(),...b.keys()])].flatMap(id => {
            const at = path + "[" + id + "]";
            if (!a.has(id)) return [{kind:"added" as const,path:at,after:b.get(id)}];
            if (!b.has(id)) return [{kind:"removed" as const,path:at,before:a.get(id)}];
            return difference(a.get(id),b.get(id),at);
        });
    }
    return [{kind:"changed",path,before,after}];
}
