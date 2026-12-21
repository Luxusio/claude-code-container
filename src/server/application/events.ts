/** Facts about what happened. Free text from users, agents or services never goes in here. */
export interface ServerEvent {
    sequence: number;
    at: number;
    /** `area.fact`, for example `session.ended` or `git.changed`. */
    type: string;
    project?: string;
    session?: string;
    data?: Record<string, string | number | boolean | string[]>;
}
export type NewEvent = Omit<ServerEvent, "sequence" | "at">;
const kept = 1000;

/** In memory only. Whoever must survive a restart keeps its own state and compares it on start. */
export function createEvents(now: () => number, report: (error: unknown) => void) {
    const history: ServerEvent[] = [];
    const listeners = new Set<(event: ServerEvent) => void>();
    let sequence = 0;
    return {
        publish(event: NewEvent) {
            const full = {...event,sequence:++sequence,at:now()};
            history.push(full);
            if (history.length > kept) history.shift();
            // One failing listener must not hide the event from the others.
            for (const listener of [...listeners]) try { listener(full); } catch (error) { report(error); }
        },
        subscribe(listener: (event: ServerEvent) => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        /** `gap`: events are missing, or the server was replaced. Read the current state again. */
        since(after: number) {
            const first = history[0]?.sequence ?? sequence + 1;
            return {events:history.filter(e => e.sequence > after),sequence,gap:after > sequence || after + 1 < first};
        },
    };
}
export type Events = ReturnType<typeof createEvents>;
