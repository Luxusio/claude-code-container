/** One row per thing in the browser of this computer. IndexedDB, because Chromium writes `localStorage` only seconds later, so an app that is
 *  ended from outside would lose the last words. */
interface Row { key: string; /** The tab it belongs to. */ client: string; at: number; iv: Uint8Array<ArrayBuffer>; sealed: ArrayBuffer }
export interface Words { key: string; client: string; at: number; text: string }
export interface Rows {
    /** Without those that nobody can read any more. */
    all(): Promise<Words[]>;
    /** All at once or nothing. They are on the disk afterwards. `text` undefined: the row goes. */
    put(client: string, rows: readonly {key: string; at: number; text: string | undefined}[]): Promise<void>;
    /** Gives rows of a tab that is gone to this one, unless another one was faster. Tells which it got. */
    claim(client: string, rows: readonly Words[]): Promise<Words[]>;
    /** Called once when the underlying database closes (e.g. versionchange or unexpected close). */
    onClosed?(notify: () => void): void;
    close(): void;
}
const table = "words";
/** As long as attached files that were never sent. */
export const longestMs = 30 * 86_400_000;
const done = <T>(request: IDBRequest<T>) => new Promise<T>((ok,failed) => { request.onsuccess = () => { ok(request.result); }; request.onerror = () => { failed(request.error ?? new Error("storage")); }; });
const ended = (work: IDBTransaction) => new Promise<void>((ok,failed) => { work.oncomplete = () => { ok(); }; work.onabort = work.onerror = () => { failed(work.error ?? new Error("storage")); }; });

/** `key`: only pages of the user's own CCC have it. Another program that gets the port of a stopped server gets the same storage, but can't read this. */
export async function openRows(key: string): Promise<Rows> {
    const secret = await crypto.subtle.importKey("raw",Uint8Array.from(key.match(/../g) ?? [],b => parseInt(b,16)),"AES-GCM",false,["encrypt","decrypt"]);
    const asked = indexedDB.open("ccc-words",1);
    asked.onupgradeneeded = () => { asked.result.createObjectStore(table,{keyPath:"key"}); };
    const db = await done(asked), change = () => db.transaction(table,"readwrite",{durability:"strict"});
    let closed = false;
    const closedListeners = new Set<() => void>();
    const markClosed = () => {
        if (closed) return;
        closed = true;
        for (const fn of [...closedListeners]) fn();
        closedListeners.clear();
    };
    // Nothing may hold up a later version of CCC.
    db.onversionchange = () => { db.close(); markClosed(); };
    db.onclose = markClosed;
    return {
        async all() {
            const rows = await done(db.transaction(table).objectStore(table).getAll()) as Row[], old = rows.filter(r => Date.now() - r.at > longestMs);
            if (old.length) { const work = change(); for (const r of old) work.objectStore(table).delete(r.key); await ended(work); }
            return (await Promise.all(rows.filter(r => !old.includes(r)).map(async ({key,client,at,iv,sealed}) => {
                try { return [{key,client,at,text:new TextDecoder().decode(await crypto.subtle.decrypt({name:"AES-GCM",iv},secret,sealed))}]; }
                catch { return []; } // sealed with another key
            }))).flat();
        },
        async put(client,rows) {
            const made = await Promise.all(rows.map(async ({key,at,text}) => {
                if (text === undefined) return key;
                const iv = crypto.getRandomValues(new Uint8Array(12));
                return {key,client,at,iv,sealed:await crypto.subtle.encrypt({name:"AES-GCM",iv},secret,new TextEncoder().encode(text))} satisfies Row;
            }));
            const work = change(), all = work.objectStore(table);
            for (const row of made) if (typeof row === "string") all.delete(row); else all.put(row);
            await ended(work);
        },
        async claim(client,rows) {
            const work = change(), all = work.objectStore(table), got: Words[] = [];
            for (const words of rows) {
                const now = all.get(words.key) as IDBRequest<Row | undefined>;
                now.onsuccess = () => {
                    if (now.result?.client !== words.client || now.result.at !== words.at) return;
                    all.put({...now.result,client});
                    got.push(words);
                };
            }
            await ended(work);
            return got;
        },
        onClosed(fn) { if (closed) fn(); else closedListeners.add(fn); },
        close() { db.close(); markClosed(); },
    };
}
