import { nextDelay, type Issue } from "../domain/index.js";
import type { IssuePage } from "../ports/index.js";

export interface WatchPorts {
    search(): Promise<IssuePage>;
    found(page: IssuePage): Promise<void> | void;
    failed(error: unknown, nextAt: number): void;
    /** Resolves early when the watch ends. */
    wait(milliseconds: number): Promise<void>;
    ended(): boolean;
    retryAt(error: unknown): number | undefined;
    now(): number;
    random(): number;
}
/** Asks the tracker again and again. Never calls a model. */
export async function follow(watch: {everySeconds: number}, ports: WatchPorts) {
    for (let failures = 0; !ports.ended();) {
        let retryAt: number | undefined;
        try {
            const page = await ports.search();
            if (ports.ended()) return;
            await ports.found(page);
            failures = 0;
        } catch (error) {
            if (ports.ended()) return;
            failures++;
            retryAt = ports.retryAt(error);
            const pause = nextDelay(watch,failures,ports.random(),ports.now(),retryAt);
            ports.failed(error,ports.now() + pause);
            await ports.wait(pause);
            continue;
        }
        await ports.wait(nextDelay(watch,0,ports.random(),ports.now()));
    }
}
/** Emits an assignment once per run of this server. The stable ID removes the repetition after a restart. */
export function assignments(id: (issue: Issue) => string, emit: (event: {id: string; data: Issue}) => void) {
    let known = new Set<string>();
    return ({issues,complete}: IssuePage) => {
        const now = new Map(issues.map(issue => [id(issue),issue]));
        for (const [event,issue] of now) if (!known.has(event)) emit({id:event,data:issue});
        known = complete ? new Set(now.keys()) : new Set([...known,...now.keys()]);
    };
}
