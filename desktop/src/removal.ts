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
    pause(milliseconds: number): Promise<void>;
}
/** Read by build/installer.nsi. */
export const removal = {ready:0,busy:1,refused:2} as const;

/** Ends what CCC left running, so that its files can be deleted. The data in ~/.ccc stays as it is. */
export async function prepareRemoval({inUse,state,ask,end,stop,pause}: RemovalPorts): Promise<number> {
    if (!inUse()) return removal.ready;
    const {sessions} = await state();
    if (sessions.length) {
        if (!ask || !await ask(sessions)) return removal.refused;
        if ((await end(sessions)).length) return removal.busy;
    }
    await stop();
    for (let waited = 0; inUse(); waited += 250) {
        if (waited >= 20000) return removal.busy;
        await pause(250);
    }
    return removal.ready;
}
