import type { Scope } from "./contract";

export interface PendingTool { id: string; scope?: Scope; visit: number }

/** Queues tool opens requested before the dock finishes loading, dropping stale visits and cross-project mismatches. */
export function createPendingTools() {
    let queue: PendingTool[] = [];
    return {
        queue(id: string, scope: Scope | undefined, visit: number) {
            queue.push({id,scope,visit});
        },
        prune(visit: number) {
            if (queue.length) queue = queue.filter(p => p.visit === visit);
        },
        drain(visit: number, here: Scope): {id: string; scope?: Scope}[] {
            return queue.splice(0)
                .filter(p => p.visit === visit && (!p.scope?.project || !here.project || p.scope.project === here.project))
                .map(({id,scope}) => ({id,scope:scope && {...here,...scope}}));
        },
    };
}
