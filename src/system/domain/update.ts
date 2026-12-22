/** What the installed files say about themselves. `stamp` also changes when the same version is installed again. */
export interface Installation { version: string; stamp: string }
/** A session that ends if the terminal owner is replaced. */
export interface LiveSession { id: string; project: string; projectName: string; title: string }
/** Answer of the installed version, asked with its own code. */
export interface Readiness {
    release: string;
    /** `silent`: the owner did not answer, so nobody knows what it holds. */
    owner: "reachable" | "absent" | "incompatible" | "silent";
    /** Saved data without which it cannot serve. `newer`: a later version wrote it. */
    state: "readable" | "newer" | "unreadable";
}
export type Held = "broken" | "state-newer" | "state-unreadable" | "sessions" | "owner-silent";
export type Decision = {go: true; replaceOwner: "no" | "try" | "must"} | {go: false; reason: Held};

/** May the installed version take over now? The owner goes only when it holds nothing.
 *  An owner that the installed version can use also keeps the output of ended sessions.
 *  `holds` is undefined if nobody knows it. Then only the owner itself can answer, and it refuses to end while a session runs. */
export function decide(ready: Readiness | undefined, holds: {live: number; ended: number} | undefined, ownerRelease?: string): Decision {
    if (!ready) return {go:false,reason:"broken"};
    if (ready.state !== "readable") return {go:false,reason:ready.state === "newer" ? "state-newer" : "state-unreadable"};
    if (ready.owner === "silent") return {go:false,reason:"owner-silent"};
    if (ready.owner === "absent") return {go:true,replaceOwner:"no"};
    if (ready.owner === "incompatible") return holds?.live ? {go:false,reason:"sessions"} : {go:true,replaceOwner:"must"};
    const empty = holds !== undefined && !holds.live && !holds.ended;
    return {go:true,replaceOwner:empty && ownerRelease !== ready.release ? "try" : "no"};
}
/** Files that are still being written are absent or change between two looks. */
export function settledUpdate(running: Installation, before: Installation | undefined, now: Installation | undefined) {
    return now && now.stamp === before?.stamp && now.stamp !== running.stamp ? now : undefined;
}
