import { killedAfter, type Operation } from "./killed.js";

/** Picks one of the numbers below `n`. */
export type Draw = (n: number) => number;
/** Something that can happen now, with its name for the report. */
export type Step = [name: string, run: () => unknown];
export interface World {
    /** Each one is as likely as the others. It says nothing if it cannot happen now. */
    steps: ((draw: Draw) => Step | undefined)[];
    /** Throws if a promise is broken. Runs after each step. */
    check(): void | Promise<void>;
    /** An error that is a proper answer to a step. */
    refused(error: unknown): boolean;
}
export interface Walks { walks: number; seed: number; length?: number }
const choices = 8;

/** A fixed seed, so that every ordinary run does the same. With this one the walks find most of the faults that CCC once had.
 *  Set SEED and WALKS to look for something new. */
export const planned = (walks: number): Walks => ({walks:Number(process.env.WALKS ?? walks),seed:Number(process.env.SEED ?? 6)});
export const one = <T>(draw: Draw, list: readonly T[]): T | undefined => list.length ? list[draw(list.length)] : undefined;

/** A step that does the operation in a process of its own. Half of the time that process is ended hard after one of its first `most` steps.
 *  The next step of the walk finds what it left behind. Each one starts a process, so give such a walk few plays of a short length. */
export function killable(name: string, operation: Operation, draw: Draw, most = 20): Step {
    const after = draw(2) ? 1 + draw(most) : 0;
    return [name + (after ? ", killed after step " + after : ""),async () => {
        const {error} = await killedAfter(after,operation);
        if (error) throw error;
    }];
}

/** The same numbers for the same seed. */
function numbers(seed: number) {
    let state = seed;
    return () => {
        state = state + 0x6d2b79f5 | 0;
        let mixed = Math.imul(state ^ state >>> 15,state | 1);
        mixed ^= mixed + Math.imul(mixed ^ mixed >>> 7,mixed | 61);
        return (mixed ^ mixed >>> 14) >>> 0;
    };
}

/** What a play broke, with the steps up to there. */
async function failure(create: () => World, play: number[][]) {
    const names: string[] = [], world = create();
    for (const drawn of play) {
        let at = 0;
        const draw: Draw = n => drawn[at++ % choices] % n;
        const step = world.steps[draw(world.steps.length)](draw);
        if (!step) continue;
        const [name,run] = step;
        names.push(name);
        try {
            try { await run(); }
            catch (error) { if (!world.refused(error)) throw error; }
            // What the step started without waiting for it.
            await new Promise(done => setImmediate(done));
            await world.check();
        } catch (error) { return {error:error as Error,names}; }
    }
    return undefined;
}

/** Lets random steps happen to fresh worlds until a check fails, then leaves out every step that the failure does not need.
 *  A play is a list of numbers, so it repeats exactly. */
export async function walk(create: () => World, {walks,seed,length = 40}: Walks) {
    const next = numbers(seed);
    for (let i = 0; i < walks; i++) {
        let play = Array.from({length},() => Array.from({length:choices},next));
        let found = await failure(create,play);
        if (!found) continue;
        for (let size = length >> 1; size; size >>= 1) for (let from = 0; from < play.length;) {
            const shorter = play.toSpliced(from,size), still = await failure(create,shorter);
            if (still) {
                play = shorter;
                found = still;
            } else from += size;
        }
        throw new Error(found.error.message + "\nWalk " + i + " of seed " + seed + ":\n  " + found.names.join("\n  "),{cause:found.error});
    }
}
