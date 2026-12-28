import { callAboutListed, listSessions, type OwnerClient } from "../../terminal/adapters/owner-client.js";
import { TerminalError } from "../../terminal/domain/session.js";
import type { ClosedSessions } from "../adapters/closed.js";

/** So long a closed session goes on unseen, and the user can take the closing back. */
export const closingTime = 30000;
interface Ports {
    owner: OwnerClient;
    closed: ClosedSessions;
    client: string;
    /** The list shows something else now. */
    changed(project: string, session: string): void;
    report(error: unknown): void;
    now?(): number;
    time?: number;
}

/** Closing a session takes it out of the list at once and ends its program a little later. */
export function sessionClosing({owner,closed,client,changed,report,now = Date.now,time = closingTime}: Ports) {
    const timers = new Map<string,ReturnType<typeof setTimeout>>(), ending = new Set<string>();
    let over = false;

    async function finish(project: string, id: string) {
        timers.delete(id);
        ending.add(id);
        try {
            const found = (await listSessions(owner,project)).find(s => s.id === id);
            // One whose end nobody knows may still run, so it is ended as well, or shown again if that fails.
            if (!found || found.state === "exited" || found.state === "lost") return;
            await callAboutListed(owner,"claim",{project,id,client});
            await callAboutListed(owner,"stop",{project,id,client});
        } catch (error) {
            // The next server ends it.
            if (over || error instanceof TerminalError && error.code === "closing") return;
            // Nobody may believe that it ended, so it is listed again with the state it has.
            closed.remove(id);
            report(error);
        } finally {
            ending.delete(id);
            if (!over) changed(project,id);
        }
    }
    function plan(project: string, id: string, at: number) {
        clearTimeout(timers.get(id));
        timers.set(id,setTimeout(() => void finish(project,id).catch(report),Math.max(0,at + time - now())));
    }
    return {
        close(project: string, id: string) {
            const at = now();
            closed.add(project,id,at);
            plan(project,id,at);
            changed(project,id);
            return {until:at + time};
        },
        /** Only while its program still runs. */
        async reopen(project: string, id: string) {
            const runs = (await listSessions(owner,project)).some(s => s.id === id && s.state === "running");
            if (ending.has(id) || !runs) throw new TerminalError("exited","This session has ended meanwhile.");
            clearTimeout(timers.get(id));
            timers.delete(id);
            closed.remove(id);
            changed(project,id);
        },
        /** What an earlier server did not get to. */
        resume() { for (const [id,{project,at}] of Object.entries(closed.all())) plan(project,id,at); },
        stop() {
            over = true;
            for (const timer of timers.values()) clearTimeout(timer);
        },
    };
}
export type SessionClosing = ReturnType<typeof sessionClosing>;
