import type { RepositorySummary, Status } from "../../src/git/domain/model";
import type { App, Scope } from "../app/contract";
import { askedBy, isPartial } from "./facts";

const longest = 60000, first = 3000;

/** "none": the project has no Git repository. "failed": it could not be read several times, so an earlier number says nothing any more.
 *  `undefined`: not known yet, or this folder has none and another one of the project does. */
export type Changed = number | "failed" | "none" | undefined;

/** Watches how many files are changed in the folder the user works in.
 *  Agents and other programs change files without telling this server, so it has to look. A slow repository is asked less often. */
export function watchChanges(app: App, show: (count: Changed, more: boolean) => void) {
    let scope: Scope = {}, visible = false, stamp: string | undefined, timer = 0, failures = 0, usual = 10000, abort = new AbortController();
    /** Something happened that nobody has looked at yet. */
    let news = false;
    /** The next look comes in a moment, because of what was told. */
    let soon = false;
    /** When the next look of its own comes at the latest. What was only heard does not put it off. */
    let due = 0;
    /** The look of its own that goes on now. */
    let own: AbortController | undefined;

    /** `heard`: only what the look has found that told of a change. */
    async function look(heard = false) {
        clearTimeout(timer);
        news = soon = false;
        // Its answer is at least as new.
        if (heard && own) return;
        abort.abort();
        own = undefined;
        const {project,checkout} = scope;
        if (!visible || !project || !checkout) return;
        const {signal} = abort = new AbortController(), began = performance.now();
        if (!heard) own = abort;
        let pause = 0;
        try {
            const next = await app.request<Status | {unchanged: true}>("gitStatus",{project,checkout,...(stamp ? {known:stamp} : {}),...(heard ? {heard} : {})},signal);
            if (signal.aborted) return;
            failures = 0;
            if (!("unchanged" in next)) {
                stamp = next.stamp;
                show(new Set(next.changes.map(c => c.path)).size,isPartial(next));
            }
        } catch (error) {
            if (signal.aborted) return;
            stamp = undefined;
            const none = (error as {code?: string}).code === "not-a-repository";
            // One failure passes, for example while agents keep the repository busy. The number stays for that moment.
            pause = none ? longest : Math.min(longest,first * 2 ** failures++);
            if (none) {
                const others = await app.request<{repositories: RepositorySummary[]}>("gitRepositories",{project},signal).catch(() => undefined);
                if (signal.aborted) return;
                show(others?.repositories.every(r => r.problem === "not-a-repository") ? "none" : undefined,false);
            }
            else if (failures > 1) show("failed",false);
        }
        if (!heard) {
            own = undefined;
            usual = Math.min(longest,Math.max(10000,(performance.now() - began) * 20));
        }
        if (!heard || pause) due = performance.now() + (pause || usual);
        timer = window.setTimeout(() => void look(),Math.max(0,due - performance.now()));
    }
    // An agent that has stopped working says what it changed, and the page must not say otherwise beside it.
    app.onEvents(["git.changed","session.ended","agent.activity"],(events,gap) => {
        const told = gap ? "look" : askedBy(events.filter(e => e.project === scope.project),scope.checkout);
        if (!told) return;
        news ||= told === "look";
        // One operation tells of several changes, and the Git panel looks at the same moment.
        if (soon) return;
        soon = true;
        clearTimeout(timer);
        timer = window.setTimeout(() => void look(!news),500);
    });
    return (next: Scope, shown: boolean) => {
        const same = next.project === scope.project && next.checkout === scope.checkout;
        if (same && shown === visible) return;
        scope = next;
        visible = shown;
        if (!same) {
            stamp = undefined;
            failures = 0;
            show(undefined,false);
        }
        void look();
    };
}
