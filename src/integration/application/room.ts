import type { MergeRequest } from "../domain/index.js";

/** A run that got a place, and the merge requests it made since. Without one the place is still kept for it. */
export interface Place { rule: string; run: string; made: Made[] }
export interface Made { connection: string; repository: string; id: string; source: string; target: string }
export interface RoomPorts {
    read(): Place[];
    update(change: (places: Place[]) => void): void;
    /** Undefined: the service gives no answer now. */
    state(made: Made): Promise<MergeRequest["state"] | "gone" | undefined>;
    /** Whether the run may still make a merge request. */
    working(run: string): boolean;
}
/** Lets a rule go on only while few of its merge requests wait for a review. */
export function createRoom(ports: RoomPorts) {
    let turn: Promise<unknown> = Promise.resolve();
    async function enter(rule: string, run: string, most: number): Promise<{open: number; entered: boolean}> {
        const own = ports.read().filter(p => p.rule === rule);
        let open = 0;
        const over = new Set<string>();
        for (const place of own.filter(p => p.run !== run)) {
            // Whoever does not answer is counted. Starting too much is worse than waiting.
            const states = await Promise.all(place.made.map(ports.state)), waiting = states.filter(s => s === "open" || s === undefined).length;
            const kept = waiting || (place.made.length ? 0 : ports.working(place.run) ? 1 : 0);
            if (!kept && !ports.working(place.run)) over.add(place.run);
            open += kept;
        }
        const entered = own.some(p => p.run === run) || open < most;
        ports.update(places => {
            for (let i = places.length - 1; i >= 0; i--) if (places[i].rule === rule && over.has(places[i].run)) places.splice(i,1);
            if (entered && !places.some(p => p.run === run)) places.push({rule,run,made:[]});
        });
        return {open,entered};
    }
    return {
        /** One after the other, so two runs do not take the last place. */
        enter(rule: string, run: string, most: number) {
            const result = turn.then(() => enter(rule,run,most));
            turn = result.catch(() => undefined);
            return result;
        },
        /** Only of a run that asked for a place. */
        made(run: string, all: Made[]) {
            if (!all.length || !ports.read().some(p => p.run === run)) return;
            ports.update(places => {
                const place = places.find(p => p.run === run);
                for (const m of all) if (place && !place.made.some(k => k.connection === m.connection && k.repository === m.repository && k.id === m.id)) place.made.push(m);
            });
        },
    };
}
