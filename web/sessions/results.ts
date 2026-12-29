import type { App } from "../app/contract";
import type { Session } from "../app/store";
import { isJob } from "./parts/state";

export interface Result { result?: string; /** Its text is still on its way. */ reading?: boolean; /** Nobody could tell. */ failed?: true }
export const isLive = (s: Session) => s.state === "running" || s.state === "unknown";
/** The answers of tasks that ended. Each is asked for once, again after the server reports a change of the task,
 *  and after a failure when it is wanted the next time. */
export function createResults(app: App, changed: () => void) {
    const results = new Map<string,Result>(), asked = new Map<string,object>();
    // The list of sessions can stay the same when only the text of a result arrives, so nothing else would draw it.
    const dispose = app.onEvents(["delegate.changed"],(events,gap) => {
        if (gap) asked.clear();
        for (const event of events) if (event.session) asked.delete(event.session);
        changed();
    });
    return {dispose,
        /** Nothing for what is no such task, and until the answer is here. */
        of(s: Session): Result | undefined {
            if (!isJob(s) || isLive(s)) return undefined;
            if (!asked.has(s.id)) {
                const question = {};
                asked.set(s.id,question);
                app.request<Result>("delegateResult",{project:s.project,session:s.id}).then(answer => {
                    // A change was reported meanwhile, so a later question has the answer that counts.
                    if (asked.get(s.id) !== question) return;
                    results.set(s.id,answer);
                    changed();
                },() => {
                    if (asked.get(s.id) !== question) return;
                    asked.delete(s.id);
                    if (results.has(s.id)) return;
                    results.set(s.id,{failed:true});
                    changed();
                });
            }
            return results.get(s.id);
        }};
}
