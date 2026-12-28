/** A folder of the computer that stands at `target` in a container. */
export interface AttachedFolder { host: string; target: string; readonly?: boolean }
/** `identity`: which folder it was, because another one may be at the same path later. */
export interface Recorded extends AttachedFolder { identity: string }

const within = (path: string, folder: string) => path.startsWith(folder + "/");
const depth = (path: string) => path.split("/").length;
/** What to take away and what to attach, both in the order in which it has to happen. */
export function changesFor<T extends Recorded>(wanted: readonly T[], recorded: readonly Recorded[], mounted: ReadonlySet<string>) {
    const same = (w: Recorded) => recorded.some(r => r.target === w.target && r.host === w.host && r.identity === w.identity && !r.readonly === !w.readonly) && mounted.has(w.target);
    const add = new Set(wanted.filter(w => !same(w)));
    // What is attached below another one is hidden as soon as that is attached again.
    for (const w of wanted) if ([...add].some(a => within(w.target,a.target))) add.add(w);
    // Something at the place of a folder to attach is an earlier one, also if nothing was written down about it.
    const gone = [...new Set([...add,...recorded.filter(r => !wanted.some(w => w.target === r.target))].map(r => r.target))].filter(target => mounted.has(target));
    return {gone:gone.sort((a,b) => depth(b) - depth(a)),add:[...add].sort((a,b) => depth(a.target) - depth(b.target))};
}
/** The places of all mounts, from /proc/<pid>/mountinfo. */
export function mountedAt(info: string): Set<string> {
    return new Set(info.split("\n").map(line => line.split(" ")[4]).filter(Boolean).map(path => path.replace(/\\([0-7]{3})/g,(_,code: string) => String.fromCharCode(parseInt(code,8)))));
}
