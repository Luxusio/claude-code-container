/** One row per tab in the browser of this computer. IndexedDB, because Chromium writes `localStorage` only seconds later, so an app that is
 *  ended from outside would lose the last words. */
interface Row { client: string; at: number; iv: Uint8Array<ArrayBuffer>; sealed: ArrayBuffer }
export interface Rows {
    /** Without those that nobody can read any more. */
    all(): Promise<{client: string; text: string}[]>;
    /** Both at once or nothing. It is on the disk afterwards. `text` undefined: this tab has nothing. */
    put(client: string, text: string | undefined, gone: readonly string[]): Promise<void>;
    close(): void;
}
const table = "tabs";
/** As long as attached files that were never sent. */
export const longestMs = 30 * 86_400_000;
const done = <T>(request: IDBRequest<T>) => new Promise<T>((ok,failed) => { request.onsuccess = () => { ok(request.result); }; request.onerror = () => { failed(request.error ?? new Error("storage")); }; });
const ended = (work: IDBTransaction) => new Promise<void>((ok,failed) => { work.oncomplete = () => { ok(); }; work.onabort = work.onerror = () => { failed(work.error ?? new Error("storage")); }; });

/** `key`: only pages of the user's own CCC have it. Another program that gets the port of a stopped server gets the same storage, but can't read this. */
export async function openRows(key: string): Promise<Rows> {
    const secret = await crypto.subtle.importKey("raw",Uint8Array.from(key.match(/../g) ?? [],b => parseInt(b,16)),"AES-GCM",false,["encrypt","decrypt"]);
    const asked = indexedDB.open("ccc-written",1);
    asked.onupgradeneeded = () => { asked.result.createObjectStore(table,{keyPath:"client"}); };
    const db = await done(asked);
    // Nothing may hold up a later version of CCC.
    db.onversionchange = () => { db.close(); };
    return {
        async all() {
            const rows = await done(db.transaction(table).objectStore(table).getAll()) as Row[], old = rows.filter(r => Date.now() - r.at > longestMs);
            if (old.length) { const work = db.transaction(table,"readwrite"); for (const r of old) work.objectStore(table).delete(r.client); await ended(work); }
            return (await Promise.all(rows.filter(r => !old.includes(r)).map(async ({client,iv,sealed}) => {
                try { return [{client,text:new TextDecoder().decode(await crypto.subtle.decrypt({name:"AES-GCM",iv},secret,sealed))}]; }
                catch { return []; } // sealed with another key
            }))).flat();
        },
        async put(client,text,gone) {
            const iv = crypto.getRandomValues(new Uint8Array(12)), sealed = text === undefined ? undefined : await crypto.subtle.encrypt({name:"AES-GCM",iv},secret,new TextEncoder().encode(text));
            const work = db.transaction(table,"readwrite",{durability:"strict"}), rows = work.objectStore(table);
            for (const id of gone) rows.delete(id);
            if (sealed) rows.put({client,at:Date.now(),iv,sealed} satisfies Row); else rows.delete(client);
            await ended(work);
        },
        close() { db.close(); },
    };
}
