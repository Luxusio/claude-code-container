import { RequestError, type App } from "./contract";
import { load } from "./page";
import { providers } from "../../src/agent/domain/session.js";
import type { Store } from "./store";

export const wish = "ccc-notices";
export const supported = "Notification" in window;
export const noticesOn = () => supported && Notification.permission === "granted" && localStorage.getItem(wish) === "on";
/** The tools that say what they do. */
export const reporting = new Set<string>(providers);
export const everySession = (store: Store) => store.projects().filter(p => !p.archived).flatMap(p => store.sessions(p.id));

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
