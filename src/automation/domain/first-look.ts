import { most } from "./frequency.js";

/** What a service had already when CCC began to watch it for a rule, by the IDs of the events. An event is in one list at most. */
export interface Before {
    /** The user has not said yet whether they start. */
    asked: string[];
    /** They never start. */
    declined: string[];
    /** They start as soon as the service offers them again. */
    agreed: string[];
}
export const nothingBefore: Before = {asked:[],declined:[],agreed:[]};
export const isEmpty = (b: Before) => !b.asked.length && !b.declined.length && !b.agreed.length;

/** A look at everything is complete. `found`: the events of it that would start something and have not yet. More than CCC starts by itself wait for the user.
 *  What the service no longer offers is forgotten. */
export function looked(before: Before, found: string[]): {start: string[]; next: Before} {
    const still = new Set(found), known = new Set([...before.asked,...before.declined,...before.agreed]), fresh = found.filter(id => !known.has(id));
    const left = (ids: string[]) => ids.filter(id => still.has(id)), tooMany = fresh.length > most;
    const agreed = new Set(before.agreed);
    return {start:found.filter(id => agreed.has(id) || !tooMany && !known.has(id)),
        next:{asked:[...left(before.asked),...(tooMany ? fresh : [])],declined:left(before.declined),agreed:left(before.agreed)}};
}
export const answered = ({asked,declined,agreed}: Before, all: boolean): Before =>
    ({asked:[],declined:all ? declined : [...declined,...asked],agreed:all ? [...agreed,...asked] : agreed});
/** Nobody waits for an answer any more, because the rule is off. When it is on again, the next look asks again. */
export const unasked = (before: Before): Before => ({...before,asked:[]});
