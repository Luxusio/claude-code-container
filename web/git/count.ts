import type { Status } from "../../src/git/domain/model";
import type { App, Scope } from "../app/contract";

/** Watches how many files are changed in the folder the user works in. `undefined`: no Git repository, or not known.
 *  Agents and other programs change files without telling this server, so it has to look. A slow repository is asked less often. */
export function watchChanges(app: App, show: (count: number | undefined, more: boolean) => void) {
    let scope: Scope = {}, visible = false, stamp: string | undefined, timer = 0, abort = new AbortController();

    async function look() {
        clearTimeout(timer);
        abort.abort();
        const {project,checkout} = scope;
        if (!visible || !project || !checkout) return;
        const {signal} = abort = new AbortController(), began = performance.now();
        let pause = 0;
        try {
            const next = await app.request<Status | {unchanged: true}>("gitStatus",{project,checkout,...(stamp ? {known:stamp} : {})},signal);
            if (signal.aborted) return;
            if (!("unchanged" in next)) {
                stamp = next.stamp;
                show(new Set(next.changes.map(c => c.path)).size,next.truncated);
            }
        } catch {
            if (signal.aborted) return;
            stamp = undefined;
            show(undefined,false);
            pause = 60000;
        }
        timer = window.setTimeout(() => void look(),pause || Math.min(60000,Math.max(10000,(performance.now() - began) * 20)));
    }
    app.onEvents(["git.changed","session.ended"],(events,gap) => {
        if (!gap && !events.some(e => e.project === scope.project)) return;
        // One operation tells of several changes, and the Git panel looks at the same moment.
        clearTimeout(timer);
        timer = window.setTimeout(() => void look(),500);
    });
    return (next: Scope, shown: boolean) => {
        const same = next.project === scope.project && next.checkout === scope.checkout;
        if (same && shown === visible) return;
        scope = next;
        visible = shown;
        if (!same) {
            stamp = undefined;
            show(undefined,false);
        }
        void look();
    };
}
