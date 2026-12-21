import type { ClipboardChangePorts } from "../ports/change-feed.js";

export type ChangeResult = "changed" | "unchanged" | "busy" | "unavailable";
interface Waiter {
    marker: string;
    complete: (result: ChangeResult) => void;
}

// Waiters share a single native probe, regardless of the number of containers.
// A marker is a snapshot version, so missed or coalesced changes still wake the bridge.
export function createClipboardChangeFeed(ports: ClipboardChangePorts) {
    const listeners = new Set<Waiter>();
    let cancel: (() => void) | undefined;
    let reading = false;
    let closed = false;

    function schedule(delay: number) {
        if (!closed && listeners.size && !reading && !cancel) {
            cancel = ports.schedule(delay, () => { void probe(); });
        }
    }
    async function probe() {
        cancel = undefined;
        reading = true;
        const batch = [...listeners];
        let current: string | null;
        try { current = await ports.readMarker(); }
        catch { current = null; }
        for (const waiter of batch) {
            if (current === null) waiter.complete("unavailable");
            else if (current !== waiter.marker) waiter.complete("changed");
        }
        reading = false;
        schedule(25);
    }
    function wait(marker: string, respond: (result: ChangeResult) => void): () => void {
        if (closed || listeners.size >= 64) {
            respond(closed ? "unavailable" : "busy");
            return () => {};
        }
        function disconnect() {
            if (!listeners.delete(waiter)) return false;
            expire();
            if (!listeners.size) { cancel?.(); cancel = undefined; }
            return true;
        }
        const waiter: Waiter = {
            marker,
            complete(result) { if (disconnect()) respond(result); },
        };
        const expire = ports.schedule(350, () => waiter.complete("unchanged"));
        listeners.add(waiter);
        schedule(0);
        return disconnect;
    }
    function close() {
        closed = true;
        for (const waiter of listeners) waiter.complete("unavailable");
    }
    return { wait, close };
}
