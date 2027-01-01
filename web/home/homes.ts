import { freeId, sameDocument, type DashboardDocument } from "../../src/dashboard/domain/index.js";
import { RequestError, type App, type Send } from "../app/contract";
import { page } from "../app/page";
import { theirsOf } from "../dashboard/conflict";
import type { MenuItem } from "../ui/molecules/menu";
import { elsewhere, settingsOf, type Settings } from "./order";

export interface Home { id: string; revision: number; builtin: boolean; doc: DashboardDocument }
interface Listing { items: Home[]; selected: string }

/** The homes of the user and which of them this device shows. One for the page: the header, the list on the left and 홈 look at the same. */
function createHomes(app: App) {
    const listeners = new Set<() => void>(), {store} = page();
    let all: Home[] = [], wanted = store.home().id, told = "", standard: Home | undefined, latest = 0;
    let editing: (() => void) | undefined, asked = false, additions: (() => MenuItem[]) | undefined;
    let pendingSelect: string | undefined, selecting = false;
    async function flushSelect(send: Send) {
        const target = pendingSelect;
        if (!target || selecting || !all.some(h => h.id === target)) return;
        selecting = true;
        try {
            await send("dashboardSelect",{kind:"dashboard",id:target});
            if (pendingSelect === target) pendingSelect = undefined;
        } finally { selecting = false; }
    }
    page().connection?.onChange?.(({online}) => {
        if (online && pendingSelect && typeof app.change === "function") {
            void app.change({about:"홈",shown:() => true,done:() => undefined,run:send => flushSelect(send)}).catch(() => undefined);
        }
    });

    const current = () => all.find(h => h.id === wanted) ?? all[0] ?? standard;
    const own = () => all.map(h => h.doc);
    function tell() {
        const now = JSON.stringify([current(),own()]);
        if (now === told) return;
        told = now;
        const home = current(), mine = home && !home.builtin ? home : undefined;
        store.setHome({...(mine ? {id:mine.id,title:mine.doc.title ?? mine.id} : {}),elsewhere:elsewhere(mine?.doc,own())});
        for (const listener of [...listeners]) listener();
    }
    /** Only the newest answer counts. Whoever asked before waits for it too, so that everyone goes on with the same list. */
    function waitSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
        if (!signal) return promise;
        if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted","AbortError"));
        return new Promise<T>((resolve,reject) => {
            const onAbort = () => reject(signal.reason ?? new DOMException("Aborted","AbortError"));
            signal.addEventListener("abort",onAbort,{once:true});
            promise.then(
                value => { signal.removeEventListener("abort",onAbort); resolve(value); },
                error => { signal.removeEventListener("abort",onAbort); reject(error); },
            );
        });
    }
    let newest: {id: number; done: Promise<void>; aborted: () => boolean; fallback?: Promise<void>} | undefined;
    function load(signal?: AbortSignal, send?: Send): Promise<void> {
        const ownSignal = send ? undefined : signal;
        if (ownSignal?.aborted) return Promise.reject(ownSignal.reason ?? new DOMException("Aborted","AbortError"));
        const mine = ++latest;
        const entry: {id: number; done: Promise<void>; aborted: () => boolean; fallback?: Promise<void>} = {id:mine,aborted:() => !!ownSignal?.aborted,done:Promise.resolve()};
        const reading = (async () => {
            const {items,selected} = await (send ? send<Listing>("dashboardList",{kind:"dashboard"}) : app.request<Listing>("dashboardList",{kind:"dashboard"},signal));
            if (mine !== latest) {
                while (mine !== latest) {
                    if (ownSignal?.aborted) throw ownSignal.reason ?? new DOMException("Aborted","AbortError");
                    const current = newest;
                    if (!current || current.id === mine) return;
                    try {
                        await waitSignal(current.done,ownSignal);
                        if (newest === current || !newest) return;
                    } catch (error) {
                        if (ownSignal?.aborted) throw ownSignal.reason ?? new DOMException("Aborted","AbortError");
                        if (newest && newest !== current) continue;
                        if (!current.aborted()) throw error;
                        // The superseding caller aborted its own signal; coalesce at most one fresh read without stale send/signal.
                        current.fallback ??= load();
                        await waitSignal(current.fallback,ownSignal);
                        return;
                    }
                }
                return;
            }
            standard = items.find(i => i.builtin);
            // A new device begins with the one that was chosen last on any of them.
            all = items.filter(i => !i.builtin).sort((a,b) => Number(b.id === selected) - Number(a.id === selected) || (a.doc.title ?? a.id).localeCompare(b.doc.title ?? b.id));
            if (wanted !== undefined && !all.some(h => h.id === wanted)) wanted = all[0]?.id;
            if (pendingSelect && (selected === pendingSelect || !all.some(h => h.id === pendingSelect))) pendingSelect = undefined;
            tell();
        })();
        reading.catch(() => undefined);
        entry.done = reading;
        newest = entry;
        return reading;
    }
    app.onEvents(["dashboard.changed"],() => void load().catch(() => { /* the page of 홈 reads it as well, and says why it cannot */ }));

    const changed = (error: unknown) => error instanceof RequestError && error.code === "changed";
    /** Changes a home, by default the one that is shown. Without a home of their own the user gets the first one, and everything that
     *  is changed meanwhile goes into that as well. */
    async function save(send: Send, change: (doc: DashboardDocument) => DashboardDocument, id = current()?.id) {
        const isOwn = id !== undefined && id !== standard?.id;
        let savedId: string | undefined, wasFirst = false;
        for (let left = 3;; left--) {
            await load();
            const found = all.find(h => h.id === id) ?? (isOwn ? undefined : all[0]);
            if (!found && isOwn) throw new RequestError("not-found","이 홈은 그 사이 삭제되었습니다. 다른 홈을 고른 뒤 다시 하세요.",undefined,{kind:"state"});
            const from = found?.doc ?? blank("내 홈"), doc = change(from), of = {kind:"dashboard",id:doc.id}, first = !all.length;
            try {
                const res = await send<{revision?: number}>("dashboardSave",{...of,base:found?.revision ?? 0,doc});
                const nextRev = typeof res?.revision === "number" ? res.revision : (found?.revision ?? 0) + 1;
                kept(doc,nextRev,first || doc.id === current()?.id);
                savedId = doc.id;
                wasFirst = first;
                break;
            } catch (error) {
                // Somebody else changed it. The change is made in what they left.
                if (!changed(error) || !left) throw error;
            }
        }
        if (wasFirst && savedId) pendingSelect = savedId;
        await flushSelect(send);
        await load(undefined,send);
    }
    const blank = (title: string, id = freeId("home",[...all,...(standard ? [standard] : [])].map(h => h.id))): DashboardDocument =>
        ({schemaVersion:1,id,title,columns:12,widgets:[]});
    function use(id: string) {
        wanted = id;
        tell();
    }
    /** Applies a home that was just saved so the page shows it immediately even if the follow-up list read fails. */
    function kept(doc: DashboardDocument, revision: number, select = true) {
        latest++;
        newest = undefined;
        const entry: Home = {id:doc.id,revision,builtin:false,doc};
        const at = all.findIndex(h => h.id === doc.id);
        all = at < 0 ? [entry,...all] : all.map((h,i) => i === at ? entry : h);
        if (select) wanted = doc.id;
        tell();
    }
    /** Applies a home that was just deleted so the page leaves it immediately even if the follow-up list read fails. */
    function dropped(id: string) {
        latest++;
        newest = undefined;
        all = all.filter(h => h.id !== id);
        if (wanted === id) wanted = all[0]?.id;
        if (pendingSelect === id) pendingSelect = undefined;
        tell();
    }
    const locks = new Set<object>(), defaultLock = {};
    return {
        load,save,use,kept,current,
        all:() => all,
        settings:(): Settings => settingsOf(current()?.builtin ? undefined : current()?.doc),
        /** Whether something of this project belongs to the home that is shown. */
        shows:(project?: string) => project === undefined || !store.home().elsewhere.includes(project),
        /** What a reader that shows only this home reads for. */
        key:() => JSON.stringify([current()?.id,store.home().elsewhere]),
        /** The first home stands for what the page showed before, so making a second one takes nothing away. */
        async add(send: Send, title: string, settings: Partial<Settings>, keep?: {id?: string}) {
            await load();
            if (!all.length) await save(send,doc => doc);
            let chosenId = keep?.id;
            for (let left = 3;; left--) {
                const doc = {...blank(title,chosenId),home:settings};
                if (keep) keep.id = doc.id;
                try {
                    const res = await send<{revision?: number}>("dashboardSave",{kind:"dashboard",id:doc.id,base:0,doc});
                    kept(doc,typeof res?.revision === "number" ? res.revision : 1);
                    break;
                } catch (error) {
                    // Another new one has just got this ID, or a lost response already created this exact home.
                    if (!changed(error)) throw error;
                    const theirs = theirsOf(error);
                    if (theirs?.doc && typeof theirs.revision === "number" && theirs.revision > 0 && sameDocument(doc,theirs.doc)) {
                        kept(doc,theirs.revision);
                        break;
                    }
                    if (!left) throw error;
                    chosenId = undefined;
                    if (keep) keep.id = undefined;
                    await load(undefined,send);
                }
            }
            await flushSelect(send);
            await load(undefined,send);
        },
        /** Exactly the home the user was asked about, as it was then. The one that is shown may be another by now. */
        async remove(send: Send, {id,revision}: Pick<Home,"id" | "revision">): Promise<boolean> {
            await send("dashboardRemove",{kind:"dashboard",id,base:revision});
            dropped(id);
            try { await load(undefined,send); return true; }
            catch { return false; }
        },
        /** 홈 says how it is arranged. If it is not on screen yet, it begins when it comes. */
        editor(run: (() => void) | undefined) { editing = run; if (run && asked) { asked = false; run(); } },
        /** 홈 says what can be put on it, as long as it is on screen. */
        offer(items: (() => MenuItem[]) | undefined) { if (additions === items) return; additions = items; for (const listener of [...listeners]) listener(); },
        additions:() => additions,
        /** While the user arranges one, the page stays with it. */
        lock(on: boolean, owner: object = defaultLock) { if (on) locks.add(owner); else locks.delete(owner); },
        locked:() => locks.size > 0,
        edit() { if (editing) editing(); else asked = true; },
        on(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}
export type Homes = ReturnType<typeof createHomes>;
let made: Homes | undefined;
export const homes = () => made ??= createHomes(page().app);
