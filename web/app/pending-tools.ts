import type { Scope } from "./contract";

export interface PendingTool { id: string; scope?: Scope; visit: number }

const sameProject = (scope: Scope | undefined, here: Scope) => !scope?.project || !here.project || scope.project === here.project;
const merged = (scope: Scope | undefined, here: Scope) => scope && {...here,...scope};

/** Queues tool opens requested before the dock is ready and visible, dropping stale visits and cross-project mismatches. */
export function createPendingTools() {
    let queue: PendingTool[] = [];
    return {
        queue(id: string, scope: Scope | undefined, visit: number) {
            queue.push({id,scope,visit});
        },
        open(dock: {open(id: string, scope?: Scope): void} | undefined, visible: boolean, id: string, scope: Scope | undefined, here: Scope, visit: number) {
            if (!sameProject(scope,here)) return;
            if (dock && visible) dock.open(id,merged(scope,here));
            else queue.push({id,scope,visit});
        },
        prune(visit: number) {
            if (queue.length) queue = queue.filter(p => p.visit === visit);
        },
        drain(visit: number, here: Scope): {id: string; scope?: Scope}[] {
            return queue.splice(0)
                .filter(p => p.visit === visit && sameProject(p.scope,here))
                .map(({id,scope}) => ({id,scope:merged(scope,here)}));
        },
    };
}
