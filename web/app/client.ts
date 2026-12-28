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
/** Terminals know a tab by this ID. It survives a reload, so the tab may go on typing. A duplicated tab gets another one. */
export async function tabClient() {
    const name = "ccc-client";
    let saved: string | null = null;
    // The browser may refuse to keep anything. Then a reload is a new tab.
    try { saved = sessionStorage.getItem(name); } catch { /* no storage */ }
    if (saved && /^[a-f0-9-]{36}$/.test(saved) && await take(saved)) return saved;
    const id = crypto.randomUUID();
    try { sessionStorage.setItem(name,id); } catch { /* no storage */ }
    void take(id);
    return id;
}
