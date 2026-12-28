import { callAboutListed, listSessions, type OwnerClient } from "../../terminal/adapters/owner-client.js";
import { maxRunning, TerminalError, type SessionRecord } from "../../terminal/domain/session.js";
import type { ClosedSessions } from "../adapters/closed.js";

/** So long a closed session goes on unseen, and the user can take the closing back. */
export const closingTime = 30000;
/** An owner that starts, or a computer under load, can need this long to answer. */
const patience = 60000;
interface Ports {
    owner: OwnerClient;
    closed: ClosedSessions;
    client: string;
    /** The list shows something else now. */
    changed(project: string, session: string): void;
    report(error: unknown): void;
    now?(): number;
    time?: number;
    /** How long to wait before asking a terminal owner again that did not answer. */
    again?: number;
}

/** Closing a session takes it out of the list at once and ends its program a little later. */
export function sessionClosing({owner,closed,client,changed,report,now = Date.now,time = closingTime,again = 2000}: Ports) {
    const timers = new Map<string,ReturnType<typeof setTimeout>>(), ending = new Set<string>();
    let over = false;

    /** True if it no longer runs. `since`: when this was first tried. */
    async function finish(project: string, id: string, since = now()): Promise<boolean> {
        clearTimeout(timers.get(id));
        timers.delete(id);
        ending.add(id);
        let asked = false;
        try {
            const found = (await listSessions(owner,project)).find(s => s.id === id);
            asked = true;
            // One whose end nobody knows may still run, so it is ended as well, or shown again if that fails.
            if (found && found.state !== "exited" && found.state !== "lost") {
                await callAboutListed(owner,"claim",{project,id,client});
                await callAboutListed(owner,"stop",{project,id,client});
            }
            if (!over) changed(project,id);
            return true;
        } catch (error) {
            // The next server ends it.
            if (over || error instanceof TerminalError && error.code === "closing") return false;
            // Nothing was tried yet, so it stays closed.
            if (!asked && now() - since < patience) {
                later(project,id,again,since);
                return false;
            }
            // Nobody may believe that it ended, so it is listed again with the state it has.
            closed.remove(id);
            report(error);
            changed(project,id);
            return false;
        } finally { ending.delete(id); }
    }
    function later(project: string, id: string, wait: number, since?: number) {
        clearTimeout(timers.get(id));
        timers.set(id,setTimeout(() => void finish(project,id,since).catch(report),wait));
    }
    const plan = (project: string, id: string, at: number) => later(project,id,Math.max(0,at + time - now()));
    /** Those that still run on unseen, the ones of this project and the longest closed first. */
    function waiting(project?: string) {
        try {
            return Object.entries(closed.all()).filter(([id]) => timers.has(id))
                .sort(([,a],[,b]) => Number(b.project === project) - Number(a.project === project) || a.at - b.at);
        } catch (error) { report(error); return []; }
    }
    return {
        /** `along`: its extra shells, which are closed at the same moment and so are found again. */
        close(project: string, id: string, along: string[] = []) {
            const at = now();
            for (const one of [...along,id]) {
                closed.add(project,one,at);
                plan(project,one,at);
                changed(project,one);
            }
            return {until:at + time};
        },
        /** Only while something of it still runs. An extra shell that has ended meanwhile stays closed. */
        async reopen(project: string, id: string, along: string[] = []) {
            const all = await listSessions(owner,project), left = [id,...along].filter(one => !ending.has(one) && all.some(s => s.id === one && s.state === "running"));
            if (!left.length) throw new TerminalError("exited","This session has ended meanwhile.");
            for (const one of new Set([id,...left])) {
                clearTimeout(timers.get(one));
                timers.delete(one);
                closed.remove(one);
                changed(project,one);
            }
        },
        /** Ends one of them before its time, because a new session needs its place. False: there is none. */
        async makeRoom(project: string, mode: SessionRecord["mode"]) {
            const own = (await listSessions(owner,project)).filter(s => s.mode === mode && s.state === "running");
            // A full project gains nothing from the end of anything else.
            const full = own.length >= maxRunning;
            for (const [id,c] of waiting(project)) if ((!full || own.some(s => s.id === id)) && await finish(c.project,id)) return true;
            return false;
        },
        /** Ends all of them now. For when no server follows. */
        async endAll() { await Promise.all(waiting().map(([id,{project}]) => finish(project,id))); },
        /** What an earlier server did not get to. */
        resume() { for (const [id,{project,at}] of Object.entries(closed.all())) plan(project,id,at); },
        stop() {
            over = true;
            for (const timer of timers.values()) clearTimeout(timer);
        },
    };
}
export type SessionClosing = ReturnType<typeof sessionClosing>;
