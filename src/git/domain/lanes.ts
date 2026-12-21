/** Lanes of a commit graph. A lane keeps its column until it ends, so a page never depends on later pages. */
export type Lanes = (string | undefined)[];
export interface Placed { lane: number; through: number[]; into: number[]; out: number[] }

/** Places one commit and turns `lanes` into the state below it. Commits must come before their parents. */
export function place(lanes: Lanes, sha: string, parents: string[]): Placed {
    const into: number[] = [], through: number[] = [];
    lanes.forEach((next,i) => { if (next === sha) into.push(i); else if (next !== undefined) through.push(i); });
    const free = () => { const at = lanes.indexOf(undefined); return at < 0 ? lanes.length : at; };
    const lane = into[0] ?? free();
    for (const i of into) lanes[i] = undefined;
    const out: number[] = [];
    parents.forEach((parent,i) => {
        let at = lanes.indexOf(parent);
        // A line keeps going straight down and only turns to a lane further left. So the main line stays at the left.
        if (at < 0 || (i === 0 && at > lane)) { at = i === 0 ? lane : free(); lanes[at] = parent; }
        if (!out.includes(at)) out.push(at);
    });
    while (lanes.length && lanes.at(-1) === undefined) lanes.pop();
    return {lane,through,into,out};
}
