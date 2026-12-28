import type { BrokerRequestLanes } from "../domain/broker-request-lanes.js";

/** Lets changes to one thing follow each other and changes to different things go on at the same time. */
export function createBrokerRequestQueue() {
    const running = new Map<string, Set<{ lanes: BrokerRequestLanes; done: Promise<void> }>>();
    const conflicts = (left: BrokerRequestLanes, right: BrokerRequestLanes) =>
        left === "everything" || right === "everything" || left.some(lane => right.includes(lane));

    /** Null when nobody waits for the answer any more: a request that was given up must not be carried out later. */
    return async function enqueue<Result>(ownerId: string, lanes: BrokerRequestLanes, stillWanted: () => boolean, task: () => Promise<Result>): Promise<Result | null> {
        const requests = running.get(ownerId) ?? new Set();
        running.set(ownerId, requests);
        const earlier = [...requests].filter(request => conflicts(request.lanes, lanes)).map(request => request.done);
        let settle!: () => void;
        const entry = { lanes, done: new Promise<void>(resolve => { settle = resolve; }) };
        requests.add(entry);
        try {
            await Promise.all(earlier);
            return stillWanted() ? await task() : null;
        } finally {
            settle();
            requests.delete(entry);
            if (requests.size === 0 && running.get(ownerId) === requests) running.delete(ownerId);
        }
    };
}
