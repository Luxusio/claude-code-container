import { openTabs } from "./client";
import type { Rows, Words } from "./written-rows";

/** What the user wrote and nobody has got yet, kept by this browser. It outlives the page, also if that ends without a word: the app is
 *  closed, or the computer goes off. Each tab writes only its own rows. What a tab left behind that is gone goes to the one that shows the
 *  thing it was written for, and waits until one does. */
interface Kept { key: string; at: number; /** As JSON. */ value: string; /** Optional sender so repeated writes from the same ended owner replace instead of appending. */ owner?: object }
/** Between two writes, while somebody types. */
const pauseMs = 100;
/** The page waits no longer for its own words after a reload. They come in later then. */
const patienceMs = 1500;
let own = "", rows: Rows | undefined, writing: Promise<void> | undefined, isFirst = true, count = Date.now();
/** Not on the disk yet: the text of each row, or undefined if it goes. */
let waiting = new Map<string,{at: number; text: string | undefined}>(), onTheWay: typeof waiting = new Map();
/** `mine`: somebody here keeps it. `left`: belongs to this tab, and nobody has taken it yet. `others`: of tabs that are gone. */
const mine = new Map<string,Kept>(), left = new Map<string,Kept[]>(), others = new Map<string,(Words & {value: string})[]>();
/** Rows whose words were taken from `left`. They go once whoever took them keeps them or throws them away. */
const taken = new Map<string,string[]>(), claimed = new Set<string>(), claims = new Map<string,Promise<void>>(), listeners = new Set<() => void>();

function dropRows(target?: Rows) {
    if (target && rows !== target) return;
    const current = rows;
    rows = undefined;
    try { current?.close(); } catch { /* already closed */ }
}
async function writeAll() {
    // What is changed in one go is written in one go. Words that get another name would be nowhere in between.
    await Promise.resolve();
    while (rows && waiting.size) {
        const current = rows;
        onTheWay = waiting;
        waiting = new Map();
        try { await current.put(own,[...onTheWay].map(([key,row]) => ({key,...row}))); }
        catch { // The browser refuses. It is tried again when the window gets the focus.
            waiting = new Map([...onTheWay,...waiting]);
            dropRows(current);
        }
        onTheWay = new Map();
        if (rows && waiting.size) await new Promise(done => setTimeout(done,pauseMs));
    }
}
const write = () => writing ??= writeAll().finally(() => { writing = undefined; });
const put = (name: string, {key,at,value}: Kept) => { waiting.set(key,{at,text:JSON.stringify([name,value])}); };
/** Whether what was written last outlives the page. If not, it asks before it is left. */
export const isSafe = () => rows !== undefined && !waiting.size && !onTheWay.size;
/** Waits for the disk, but not long. */
export const settled = () => Promise.race([write(),new Promise<void>(done => setTimeout(done,500))]);
/** `undefined`: there is nothing any more. */
export function keep(name: string, value: unknown) {
    const before = mine.get(name), old = taken.get(name) ?? [], text = value === undefined ? undefined : JSON.stringify(value);
    if (!old.length && text === before?.value) return;
    taken.delete(name);
    for (const key of old) waiting.set(key,{at:0,text:undefined});
    if (text !== undefined) {
        const next = {key:before?.key ?? own + " " + count++,at:Date.now(),value:text};
        mine.set(name,next);
        put(name,next);
    } else if (before) {
        mine.delete(name);
        waiting.set(before.key,{at:0,text:undefined});
    }
    void write();
}
/** What was left for this thing and belongs to this tab, the oldest first. Whoever takes it keeps it from now on. What a tab left that is gone
 *  is fetched, and `onLeft` tells when it is there. */
export function take(name: string): unknown[] {
    void claim(name);
    const found = left.get(name) ?? [];
    if (!left.delete(name)) return [];
    taken.set(name,[...taken.get(name) ?? [],...found.map(k => k.key)]);
    return found.sort((a,b) => a.at - b.at).map(k => JSON.parse(k.value) as unknown);
}
/** The same, for who can wait. */
export async function fetched(name: string) { await claim(name); return take(name); }
/** Waits for what a tab left that is gone. `as`: the name it has from now on. */
export function claim(name: string, as = name): Promise<void> {
    const found = others.get(name);
    if (!found || !rows) return claims.get(name) ?? claims.get(as) ?? Promise.resolve();
    others.delete(name);
    // Held while in flight and after commit so nothing comes twice; released if the atomic IDB transaction rejects.
    for (const {key} of found) claimed.add(key);
    const current = rows;
    const run = current.claim(own,found).then(got => {
        if (!got.length) return;
        const gained = found.filter(f => got.some(g => g.key === f.key)).map(({key,at,value}) => ({key,at,value}));
        left.set(as,[...left.get(as) ?? [],...gained]);
        if (as !== name) { for (const one of gained) put(as,one); void write(); }
        tell();
    },() => {
        for (const {key} of found) claimed.delete(key);
        dropRows(current);
    }).finally(() => {
        if (claims.get(name) === run) claims.delete(name);
        if (as !== name && claims.get(as) === run) claims.delete(as);
    });
    claims.set(name,run);
    if (as !== name) claims.set(as,run);
    return run;
}
/** Whoever kept this is gone, but the page is not. Returns the raw JSON value handed over, if any. */
export function leave(name: string, owner?: object): string | undefined {
    const one = mine.get(name);
    if (!one) return undefined;
    mine.delete(name);
    left.set(name,[...left.get(name) ?? [],owner ? {...one,owner} : one]);
    return one.value;
}
/** Leaves a draft directly for whoever shows `name` now or next, without overwriting a live owner's entry in `mine`.
 *  `onlyOwned`: only replace/remove an existing row still owned by `owner` in `left` (no-op if a live store already took it). */
export function leaveValue(name: string, value: unknown, owner?: object, onlyOwned = false): boolean {
    const existing = left.get(name) ?? [];
    const replaced = owner ? existing.filter(entry => entry.owner === owner) : [];
    const kept = owner ? existing.filter(entry => entry.owner !== owner) : existing;
    if (onlyOwned && !replaced.length) return false;
    for (const old of replaced) waiting.set(old.key,{at:0,text:undefined});
    if (value === undefined) {
        if (kept.length) left.set(name,kept); else left.delete(name);
        if (replaced.length) void write();
        return replaced.length > 0;
    }
    const entry: Kept = {key:own + " " + count++,at:Date.now(),value:JSON.stringify(value),owner};
    left.set(name,[...kept,entry]);
    put(name,entry);
    void write();
    if (!onlyOwned) tell();
    return true;
}
/** Removes handed-over rows matching `match` regardless of which ended store left them. */
export function dropLeftIf(name: string, match: (value: unknown) => boolean) {
    const existing = left.get(name);
    if (!existing?.length) return;
    const kept: Kept[] = [];
    let dropped = false;
    for (const entry of existing) {
        let value: unknown;
        try { value = JSON.parse(entry.value); } catch { kept.push(entry); continue; }
        if (match(value)) { waiting.set(entry.key,{at:0,text:undefined}); dropped = true; }
        else kept.push(entry);
    }
    if (!dropped) return;
    if (kept.length) left.set(name,kept); else left.delete(name);
    void write();
}
/** Moves only the handed-over rows owned by `owner` from `from` to `to`, leaving other owners' rows at `from` intact. */
export function renameOwned(from: string, to: string, owner: object) {
    if (from === to) return false;
    const list = left.get(from);
    if (!list?.length) return false;
    const moved = list.filter(entry => entry.owner === owner);
    if (!moved.length) return false;
    const stayed = list.filter(entry => entry.owner !== owner);
    if (stayed.length) left.set(from,stayed); else left.delete(from);
    left.set(to,[...left.get(to) ?? [],...moved]);
    for (const one of moved) put(to,one);
    void write();
    return true;
}
/** What was left for a thing that has another name now, and that nobody has looked at yet. */
export function rename(from: string, to: string) {
    void claim(from,to);
    const found = left.get(from);
    if (!found) return false;
    left.delete(from);
    left.set(to,[...left.get(to) ?? [],...found]);
    for (const one of found) put(to,one);
    void write();
    return true;
}
/** Runs when there may be something to take that wasn't there before. */
export function onLeft(run: () => void) { listeners.add(run); return () => { listeners.delete(run); }; }
/** Notifies live stores after relocating an already-owned handed-over row to a new key. */
export function notifyLeft() { tell(); }
function tell() { for (const run of listeners) run(); }

function parsed(text: string): [name: string, value: string] | undefined {
    try {
        const found = JSON.parse(text) as unknown;
        return Array.isArray(found) && typeof found[0] === "string" && typeof found[1] === "string" ? [found[0],found[1]] : undefined;
    } catch { return undefined; }
}
const knownKey = (key: string) => claimed.has(key) || waiting.has(key) || onTheWay.has(key)
    || [...mine.values()].some(k => k.key === key)
    || [...left.values()].some(list => list.some(k => k.key === key))
    || [...taken.values()].some(list => list.includes(key));
let looking: Promise<void> | undefined, lookAgain = false, nextOpen: (() => Promise<Rows>) | undefined;
/** Finds what this tab had before a reload, and what closed tabs left. `client`: of this tab. */
export async function lookForLeft(client: string, open: () => Promise<Rows>) {
    own = client;
    nextOpen = open;
    if (looking) {
        lookAgain = true;
        await Promise.race([looking,new Promise(done => setTimeout(done,patienceMs))]);
        return;
    }
    const run = async () => {
        do {
            lookAgain = false;
            if (!rows) {
                const opened = await nextOpen!();
                rows = opened;
                opened.onClosed?.(() => dropRows(opened));
            }
            const current = rows;
            if (!current) continue;
            let all: Words[];
            try { all = await current.all(); }
            catch (error) { dropRows(current); throw error; }
            const tabs = new Set(await openTabs());
            others.clear();
            for (const words of all) {
                const found = knownKey(words.key) ? undefined : parsed(words.text);
                if (!found) continue;
                const [name,value] = found;
                if (words.client === client) {
                    // Of this tab before the reload. Later all of them are known.
                    if (isFirst) left.set(name,[...left.get(name) ?? [],{key:words.key,at:words.at,value}]);
                } else if (!tabs.has(words.client)) others.set(name,[...others.get(name) ?? [],{...words,value}]);
            }
            isFirst = false;
            void write();
            if (left.size || others.size) tell();
        } while (lookAgain);
    };
    looking = run().catch(() => undefined).finally(() => { looking = undefined; lookAgain = false; });
    await Promise.race([looking,new Promise(done => setTimeout(done,patienceMs))]); // What is written from now on may still be kept.
}
