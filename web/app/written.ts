import { openTabs } from "./client";
import { longestMs, type Rows } from "./written-rows";

/** What the user wrote and nobody has got yet, kept by this browser. It outlives the page, also if that ends without a word: the app is
 *  closed, or the computer goes off. Each tab writes only its own record. What a tab left behind that is gone goes to one that is open. */
interface Kept { at: number; value: unknown }
/** Between two writes, while somebody types. */
const pauseMs = 100;
/** The page waits no longer for what was left. That comes in later then. */
const patienceMs = 1500;
let own = "", rows: Rows | undefined, /** Counts the changes. */ now = 0, /** What of them is on the disk. */ kept = 0, writing: Promise<void> | undefined;
/** Taken, and still in the record until whoever took it keeps it or throws it away. */
let taken = false, isFirst = true;
/** `left`: of a page that is gone, until something here takes it. `gone`: whose records go away once theirs are in the one of this tab. */
const mine = new Map<string,Kept>(), left = new Map<string,Kept[]>(), listeners = new Set<() => void>();
let gone: string[] = [];

async function writeAll() {
    while (rows && kept !== now) {
        const until = now, over = gone, all = [...[...left].flatMap(([name,values]) => values.map(k => [name,k] as const)),...mine];
        try { await rows.put(own,all.length ? JSON.stringify(all) : undefined,over); }
        catch { rows.close(); rows = undefined; return; } // The browser refuses. It is tried again when the window gets the focus.
        gone = gone.filter(id => !over.includes(id));
        kept = until;
        if (kept !== now) await new Promise(done => setTimeout(done,pauseMs));
    }
}
const write = () => writing ??= writeAll().finally(() => { writing = undefined; });
function changed() { taken = false; now++; void write(); }
/** Whether what was written last outlives the page. If not, it asks before it is left. */
export const isSafe = () => rows !== undefined && kept === now;
/** `undefined`: there is nothing any more. */
export function keep(name: string, value: unknown) {
    const before = mine.get(name);
    if (!taken && (value === undefined ? !before : JSON.stringify(before?.value) === JSON.stringify(value))) return;
    if (value === undefined) mine.delete(name); else mine.set(name,{at:Date.now(),value});
    changed();
}
/** What was left for this thing, the oldest first. Whoever takes it keeps it from now on. */
export function take(name: string): unknown[] {
    const found = left.get(name) ?? [];
    taken = left.delete(name) || taken;
    return found.sort((a,b) => a.at - b.at).map(k => k.value);
}
/** Whoever kept this is gone, but the page is not. */
export function leave(name: string) {
    const one = mine.get(name);
    if (!one) return;
    mine.delete(name);
    left.set(name,[...left.get(name) ?? [],one]);
}
/** What was left for a thing that has another name now, and that nobody has looked at yet. */
export function rename(from: string, to: string) {
    const found = left.get(from);
    if (!found) return false;
    left.delete(from);
    left.set(to,[...left.get(to) ?? [],...found]);
    changed();
    return true;
}
/** Runs when something was found that another tab left behind. */
export function onLeft(run: () => void) { listeners.add(run); return () => { listeners.delete(run); }; }

function parsed(text: string): [string,Kept][] {
    try {
        const found: unknown = JSON.parse(text);
        return Array.isArray(found) ? found.filter((e): e is [string,Kept] => Array.isArray(e) && typeof e[0] === "string" && typeof (e[1] as Kept | undefined)?.at === "number" && Date.now() - (e[1] as Kept).at < longestMs) : [];
    } catch { return []; }
}
/** Takes over what closed tabs left. `client`: of this tab. Two tabs never take the same. */
export async function takeLeft(client: string, open: () => Promise<Rows>) {
    own = client;
    const all = navigator.locks.request("ccc-written",async () => {
        rows ??= await open();
        const tabs = new Set(await openTabs()), there = (await rows.all()).filter(r => r.client === client ? isFirst : !tabs.has(r.client));
        const found = there.flatMap(r => parsed(r.text));
        isFirst = false;
        for (const [name,one] of found) left.set(name,[...left.get(name) ?? [],one]);
        gone.push(...there.map(r => r.client).filter(id => id !== client));
        if (there.length) now++;
        // Whoever comes next finds it in the record of this tab, or still in the old one.
        await write();
        if (found.length) for (const run of listeners) run();
    }).catch(() => undefined); // What is written from now on may still be kept.
    await Promise.race([all,new Promise(done => setTimeout(done,patienceMs))]);
}
