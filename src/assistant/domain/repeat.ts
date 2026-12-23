/** Work that the user asked for more than once. The agent says which earlier work was the same when it gives work away, because it
 *  reads both anyway. CCC counts what it recorded itself, so neither a further model call nor a comparison of words is needed. */
export interface Asked {
    /** The entry of the conversation, or the session if the user started it themselves. */
    id: string;
    session: string;
    /** What the user said. Several sessions for one request are one time. */
    request: string;
    text: string;
    at: number;
}
/** `offered`: the user was asked about it, whatever they said. That happens once. */
export interface Repeat { id: string; project: string; work: Asked[]; offered?: string }

/** Once more on the same day may be another attempt, so it has to come back on another day as well. */
export const often = {times:3,days:2} as const;
export const repeatLimits = {kept:100,work:20,text:160,wish:500} as const;
const day = 86400000;

export const times = (r: Repeat) => new Set(r.work.map(w => w.request)).size;
/** `dayOf`: the day of the user that a time belongs to. */
export const isDue = (r: Repeat, dayOf: (at: number) => string) => r.offered === undefined && times(r) >= often.times && new Set(r.work.map(w => dayOf(w.at))).size >= often.days;

/** Puts new work to the earlier work that it repeats. Work that was the same as two others makes all of them the same. */
export function repeat(all: Repeat[], project: string, work: Asked, same: Asked[], id: string): {all: Repeat[]; now: Repeat} {
    const sessions = new Set(same.map(s => s.session)), touched = all.filter(r => r.project === project && r.work.some(w => sessions.has(w.session)));
    const known = touched.flatMap(r => r.work), has = new Set(known.map(w => w.session));
    const list = [...new Map([...known,...same.filter(s => !has.has(s.session)),work].map(w => [w.id,w])).values()].sort((a,b) => a.at - b.at);
    const offered = touched.find(r => r.offered !== undefined)?.offered;
    const now: Repeat = {id:touched[0]?.id ?? id,project,work:list.slice(-repeatLimits.work),...(offered === undefined ? {} : {offered})};
    return {all:[...all.filter(r => !touched.includes(r)),now].slice(-repeatLimits.kept),now};
}

/** An offer interrupts, so the next one waits: a day after a yes, a week if the user did not want the last one or left it alone. */
export const mayOffer = (last: {at: number; answer?: "yes" | "no"} | undefined, now: number) => !last || now - last.at >= (last.answer === "yes" ? day : 7 * day);
