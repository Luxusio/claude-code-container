const prefix = "ccc-client-";
/** Takes the name for as long as this page lives. Another page that has it already keeps it. */
const take = (id: string) => new Promise<boolean>(done => {
    // The page before a reload may need a moment to let go. Only a duplicated tab finds the name taken for good.
    const reloaded = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";
    const patience = reloaded ? 4000 : 500;
    navigator.locks.request(prefix + id,{signal:AbortSignal.timeout(patience)},() => {
        done(true);
        return new Promise(() => { /* until the page ends */ });
    }).catch(() => done(false));
});
/** The tabs of this browser that are open now, also those in the background. */
export async function openTabs() {
    const {held = []} = await navigator.locks.query();
    return held.flatMap(({name = ""}) => name.startsWith(prefix) ? [name.slice(prefix.length)] : []).slice(0,1000);
}
/** Terminals know a tab by this ID. It survives a reload, so the tab may go on typing. A duplicated tab gets another one.
 *  A new tab goes on as the one closed last, or its sessions would wait for a window that is gone. */
export async function tabClient() {
    const name = "ccc-client";
    const known = (storage: () => Storage) => {
        // The browser may refuse to keep anything. Then a reload is a new tab.
        try { const id = storage().getItem(name); return id && /^[a-f0-9-]{36}$/.test(id) ? id : undefined; } catch { return undefined; }
    };
    const keep = (id: string) => {
        for (const storage of [() => sessionStorage,() => localStorage]) try { storage().setItem(name,id); } catch { /* no storage */ }
    };
    const own = known(() => sessionStorage), closed = known(() => localStorage);
    let id = own && await take(own) ? own : undefined;
    if (!id && closed && closed !== own && !(await openTabs()).includes(closed) && await take(closed)) id = closed;
    if (!id) void take(id = crypto.randomUUID());
    const mine = id;
    keep(mine);
    addEventListener("pagehide",() => keep(mine));
    return mine;
}
