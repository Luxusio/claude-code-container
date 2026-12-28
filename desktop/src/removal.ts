import type { Session, State } from "./server.js";

export interface RemovalPorts {
    /** Whether a program of the copies in `runtime` runs: the server, or the owner of the terminals. */
    inUse(): boolean;
    /** The sessions that run. Starts a server if only the terminals are left, because nothing else can end them. */
    state(): Promise<State>;
    /** Undefined if nobody can be asked. */
    ask?(sessions: Session[]): Promise<boolean>;
    /** Resolves with the sessions that are still there. */
    end(sessions: Session[]): Promise<Session[]>;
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
export async function prepareRemoval({inUse,state,ask,end,stop,cleaning,unfinished,endRest,pause,now = Date.now}: RemovalPorts): Promise<number> {
    if (!inUse()) return removal.ready;
    const {sessions} = await state();
    if (sessions.length) {
        if (!ask || !await ask(sessions)) return removal.refused;
        if ((await end(sessions)).length) return removal.busy;
    }
    await stop();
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
        if (now() >= until) { await unfinished?.(); break; }
        await pause(1000);
    }
    // What sessions started beside them, such as the program for devices, waits for the next session. There will be none.
    await endRest();
    return await ended(20000) ? removal.ready : removal.busy;
}
