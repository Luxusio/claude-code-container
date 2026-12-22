import { nextDelay, type Connection, type Issue } from "../domain/index.js";
import type { IssuePage } from "../ports/index.js";

/** The outcome of one round. `error` is missing when it went well. */
export interface WatchState { at: number; connection?: string; count?: number; complete?: boolean; error?: unknown; nextAt?: number }
export interface WatchPorts {
    /** Asked in every round, because the user may correct, remove or add a connection meanwhile. Throws if there is none now. */
    connect(): Connection;
    search(connection: Connection): Promise<IssuePage>;
    found(connection: Connection, page: IssuePage): Promise<void> | void;
    /** Hears about every round. */
    told(state: WatchState): void;
    /** Resolves early when the watch ends or its connection changes. */
    wait(milliseconds: number): Promise<void>;
    ended(): boolean;
    retryAt(error: unknown): number | undefined;
    now(): number;
    random(): number;
}
/** Asks the tracker again and again. Never calls a model. */
export async function follow(watch: {everySeconds: number}, ports: WatchPorts) {
    let failures = 0;
    while (!ports.ended()) {
        let connection: Connection | undefined, page: IssuePage | undefined, error: unknown;
        let failed = false;
        try {
            connection = ports.connect();
            page = await ports.search(connection);
            if (ports.ended()) return;
            await ports.found(connection,page);
        } catch (caught) {
            failed = true;
            error = caught;
        }
        if (ports.ended()) return;
        failures = failed ? failures + 1 : 0;
        const at = ports.now(), pause = nextDelay(watch,failures,ports.random(),at,failed ? ports.retryAt(error) : undefined);
        const where = connection ? {connection:connection.id} : {};
        ports.told(failed ? {at,...where,error,nextAt:at + pause} : {at,...where,count:page!.issues.length,complete:page!.complete});
        await ports.wait(pause);
    }
}
/** Tells which assignments are new since this server watches. The stable ID removes the repetition after a restart. */
export function assignments() {
    let known = new Set<string>();
    return ({issues,complete}: IssuePage, id: (issue: Issue) => string): {id: string; issue: Issue}[] => {
        const now = new Map(issues.map(issue => [id(issue),issue]));
        const fresh = [...now].filter(([event]) => !known.has(event)).map(([event,issue]) => ({id:event,issue}));
        known = complete ? new Set(now.keys()) : new Set([...known,...now.keys()]);
        return fresh;
    };
}
