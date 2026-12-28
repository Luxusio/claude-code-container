import type { Found, Prepared } from "./containers.js";
import { sessionsOf, type Session, type State } from "./server.js";

export interface RemovalPorts {
    /** Whether a program of the copies in `runtime` runs: the server, or the owner of the terminals. */
    inUse(): boolean;
    /** The sessions that run. Starts a server if only the terminals are left, because nothing else can end them. */
    state(): Promise<State>;
    /** Undefined if nobody can be asked. None: whether some run could not be found out. */
    ask?(sessions: Session[]): Promise<boolean>;
    /** Resolves with the sessions that are still there. */
    end(sessions: Session[]): Promise<Session[]>;
    /** Containers that go on without a session. `ending`: those of the sessions that end before. */
    prepared?(ending: Session[]): Promise<Found>;
    /** Whether they are stopped as well. Asked too if none was found, but some could not be looked at. */
    askPrepared?(found: Found): Promise<"stop" | "leave" | "cancel">;
    /** Resolves with those that may still run. */
    stopPrepared?(prepared: Prepared[]): Promise<Prepared[]>;
    /** Server and owner of the terminals. */
    stop(): Promise<void>;
    /** Whether something of an ended session still stops its container and its devices. */
    cleaning(): Promise<boolean>;
    /** That did not end in time, so a container or a device may go on. */
    unfinished?(): Promise<void>;
    /** Ends every program that still runs from the copies in `runtime`. */
    endRest(): Promise<void>;
    pause(milliseconds: number): Promise<void>;
    now?(): number;
}
/** Read by build/installer.nsi. */
export const removal = {ready:0,busy:1,refused:2} as const;

/** The limits of what a session does at its end, one after the other: its devices, looking for its container, and 30 seconds to stop it. */
const cleaningTime = 60000;

/** Ends what CCC left running, so that its files can be deleted. The data in ~/.ccc stays as it is. */
export async function prepareRemoval({inUse,state,ask,end,prepared,askPrepared,stopPrepared,stop,cleaning,unfinished,endRest,pause,now = Date.now}: RemovalPorts): Promise<number> {
    if (!inUse()) return removal.ready;
    let known = await state();
    // It may only have been busy.
    for (let again = 0; again < 3 && sessionsOf(known) === "unknown"; again++) { await pause(2000); known = await state(); }
    const {sessions} = known;
    if (sessionsOf(known) !== "none" && (!ask || !await ask(sessions))) return removal.refused;
    // With nobody to ask they stay as they are.
    const found = askPrepared && await prepared?.(sessions);
    let idle = found ? found.prepared : [];
    if (found && (idle.length || found.unknown.length)) {
        const answer = await askPrepared!(found);
        if (answer === "cancel") return removal.refused;
        if (answer === "leave") idle = [];
    }
    if (sessions.length && (await end(sessions)).length) return removal.busy;
    const left = idle.length ? await stopPrepared?.(idle).catch(() => idle) : [];
    await stop();
    if (left?.length) await unfinished?.();
    const ended = async (patience: number) => {
        for (let waited = 0; inUse(); waited += 250) {
            if (waited >= patience) return false;
            await pause(250);
        }
        return true;
    };
    if (await ended(5000)) return removal.ready;
    // Looking takes time itself.
    for (const until = now() + cleaningTime; await cleaning();) {
        if (now() >= until) { if (!left?.length) await unfinished?.(); break; }
        await pause(1000);
    }
    // What sessions started beside them, such as the program for devices, waits for the next session. There will be none.
    await endRest();
    return await ended(20000) ? removal.ready : removal.busy;
}
