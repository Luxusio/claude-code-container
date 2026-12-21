/** Takes the name for as long as this page lives. Another page that has it already keeps it. */
const take = (id: string) => new Promise<boolean>(done => {
    // The page before a reload may need a moment to let go.
    navigator.locks.request("ccc-client-" + id,{signal:AbortSignal.timeout(500)},() => { done(true); return new Promise(() => { /* until the page ends */ }); }).catch(() => done(false));
});
/** Terminals know a tab by this ID. It survives a reload, so the tab may go on typing. A duplicated tab gets another one. */
export async function tabClient() {
    const name = "ccc-client", saved = sessionStorage.getItem(name);
    if (saved && /^[a-f0-9-]{36}$/.test(saved) && await take(saved)) return saved;
    const id = crypto.randomUUID();
    sessionStorage.setItem(name,id);
    void take(id);
    return id;
}
