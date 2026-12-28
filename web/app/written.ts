import { openTabs } from "./client";

/** What the user wrote and nobody has got yet, kept by this browser. It outlives the page, also if that ends without a word: the app is
 *  closed, or the computer goes off. Each tab writes only its own record. What a tab left behind that is gone goes to one that is open. */
interface Kept { at: number; value: unknown }
const prefix = "ccc-written-";
/** As long as attached files that were never sent. */
const longestMs = 30 * 86_400_000;
let own: string | undefined, isKept = false, /** Taken, and still in the record until whoever took it keeps it or throws it away. */ taken = false;
/** `left`: of a page that is gone, until something here takes it. */
const now = new Map<string,Kept>(), left = new Map<string,Kept[]>(), listeners = new Set<() => void>();

function write() {
    if (own === undefined) return;
    taken = false;
    const all = [...[...left].flatMap(([name,values]) => values.map(kept => [name,kept] as const)),...now];
    // The browser may refuse to keep anything. Then it asks before the page is left.
    try { if (all.length) localStorage.setItem(own,JSON.stringify(all)); else localStorage.removeItem(own); isKept = true; } catch { isKept = false; }
}
/** Whether what was written last outlives the page. */
export const isSafe = () => isKept;
/** `undefined`: there is nothing any more. */
export function keep(name: string, value: unknown) {
    const before = now.get(name);
    if (!taken && (value === undefined ? !before : JSON.stringify(before?.value) === JSON.stringify(value))) return;
    if (value === undefined) now.delete(name); else now.set(name,{at:Date.now(),value});
    write();
}
/** What was left for this thing, the oldest first. Whoever takes it keeps it from now on. */
export function take(name: string): unknown[] {
    const found = left.get(name) ?? [];
    taken = left.delete(name) || taken;
    return found.sort((a,b) => a.at - b.at).map(k => k.value);
}
/** Whoever kept this is gone, but the page is not. */
export function leave(name: string) {
    const kept = now.get(name);
    if (!kept) return;
    now.delete(name);
    left.set(name,[...left.get(name) ?? [],kept]);
}
/** Runs when something was found that another tab left behind. */
export function onLeft(run: () => void) { listeners.add(run); return () => { listeners.delete(run); }; }

function parsed(text: string | null): [string,Kept][] {
    try {
        const found: unknown = JSON.parse(text ?? "[]");
        return Array.isArray(found) ? found.filter((e): e is [string,Kept] => Array.isArray(e) && typeof e[0] === "string" && typeof (e[1] as Kept | undefined)?.at === "number" && Date.now() - (e[1] as Kept).at < longestMs) : [];
    } catch { return []; }
}
/** Takes over what closed tabs left. `client`: of this tab. Two tabs never take the same. */
export async function takeLeft(client: string) {
    try {
        await navigator.locks.request("ccc-written",async () => {
            const open = new Set(await openTabs()), first = own === undefined, mine = prefix + client;
            const gone = Array.from({length:localStorage.length},(_,i) => localStorage.key(i) ?? "").filter(key => key.startsWith(prefix) && (key === mine ? first : !open.has(key.slice(prefix.length))));
            own = mine;
            const found = gone.flatMap(key => parsed(localStorage.getItem(key)));
            for (const [name,kept] of found) left.set(name,[...left.get(name) ?? [],kept]);
            write();
            // Not before it is in the record of this tab.
            if (isKept) for (const key of gone) if (key !== mine) localStorage.removeItem(key);
            if (found.length) for (const run of listeners) run();
        });
    } catch { own ??= prefix + client; /* What is written from now on may still be kept. */ }
}
