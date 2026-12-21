/** What the installed files say about themselves. `stamp` also changes when the same version is installed again. */
export interface Installation { version: string; stamp: string }
/** A session that ends if the terminal owner is replaced. */
export interface LiveSession { id: string; project: string; projectName: string; title: string }
/** Answer of the installed version, asked with its own code. */
export interface Readiness {
    release: string;
    /** `silent`: the owner did not answer, so nobody knows what it holds. */
    owner: "reachable" | "absent" | "incompatible" | "silent";
}
export type Held = "broken" | "sessions" | "owner-silent";
export type Decision = {go: true; replaceOwner: "no" | "try" | "must"} | {go: false; reason: Held};

/** May the installed version take over now? The owner goes only when it holds nothing. */
export function decide(ready: Readiness | undefined, live: number, ownerRelease?: string): Decision {
    if (!ready) return {go:false,reason:"broken"};
    if (ready.owner === "silent") return {go:false,reason:"owner-silent"};
    if (ready.owner === "absent") return {go:true,replaceOwner:"no"};
    if (ready.owner === "incompatible") return live ? {go:false,reason:"sessions"} : {go:true,replaceOwner:"must"};
    return {go:true,replaceOwner:!live && ownerRelease !== ready.release ? "try" : "no"};
}
/** Files that are still being written are absent or change between two looks. */
export function settledUpdate(running: Installation, before: Installation | undefined, now: Installation | undefined) {
    return now && now.stamp === before?.stamp && now.stamp !== running.stamp ? now : undefined;
}
