import { RequestError, type App } from "./contract";
import { load } from "./page";
import type { Store } from "./store";

export const wish = "ccc-notices";
export const supported = () => typeof window !== "undefined" && "Notification" in window;
let wishFallback: boolean | undefined;
function readWish(): boolean {
    if (wishFallback !== undefined) return wishFallback;
    try { return localStorage.getItem(wish) === "on"; }
    catch { return false; }
}
/** Returns false if the browser blocked storage; the choice still holds for this tab. */
export function setNoticeWish(on: boolean): boolean {
    try {
        localStorage.setItem(wish,on ? "on" : "off");
        wishFallback = undefined;
        return true;
    } catch {
        wishFallback = on;
        return false;
    }
}
export const noticesOn = () => supported() && Notification.permission === "granted" && readWish();
/** The tools that say what they do. */
export const reporting = new Set(["claude","codex"]);
export const everySession = (store: Store) => store.projects().filter(p => !p.archived).flatMap(p => store.sessions(p.id));

export interface ViewedSession { project: string; session: string }
type ShownProvider = () => ViewedSession[];
const shownProviders = new Set<ShownProvider>();
const shownListeners = new Set<() => void>();
/** Registers extra sessions currently visible beside the main route (e.g. project main/thread panes). */
export function registerShown(provider: ShownProvider): () => void {
    shownProviders.add(provider);
    return () => { shownProviders.delete(provider); };
}
export function notifyShown() {
    for (const listener of [...shownListeners]) listener();
}
export function onShown(listener: () => void): () => void {
    shownListeners.add(listener);
    return () => { shownListeners.delete(listener); };
}
export const extraShown = (): ViewedSession[] => [...shownProviders].flatMap(p => p());

/** Whether an agent can want the user, or the user wants to hear of one that starts while the page is hidden. */
const needed = (store: Store) => noticesOn() || everySession(store).some(s => s.activity || reporting.has(s.refs.runtime));

/** Loads what watches the agents as soon as there is something to watch. The switch for notices goes to `place`.
 *  Returns how to set the title of the tab. */
export function attend(app: App, store: Store, place: Element) {
    let title = "", loading = false, told = false;
    let set = (text: string) => { document.title = text; };
    function look() {
        if (loading || !needed(store)) return;
        loading = true;
        load(() => import("./attention")).then(watcher => {
            off();
            place.append(watcher.noticeSwitch(app,store));
            set = watcher.createAttention(app,store);
            set(title);
        }).catch(error => {
            // The next change of the lists tries again.
            loading = false;
            if (told || error instanceof RequestError && error.code === "offline") return;
            told = true;
            app.failed(error);
        });
    }
    const off = store.on(look);
    look();
    return (text: string) => {
        title = text;
        set(text);
    };
}
