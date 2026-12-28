import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createBelow, readBelow, removeBelow } from "@ccc/safe-files";
import { runDir } from "../../home-layout.js";

/** Files that CCC puts into mounted folders of the user for a moment. Each is written down first, so that somebody else can remove it
 *  if the command is killed in between. */
const records = () => join(runDir(), "mount-markers");
const recordOf = (name: string) => `${process.pid}-${name}`;

export function createMountMarker(root: string, name: string, content: string): void {
    try {
        mkdirSync(records(), { recursive: true, mode: 0o700 });
        createBelow(records(), recordOf(name), root, { mode: 0o600 });
    } catch (error) { throw new Error(`CCC cannot write into its own folder ${records()}`, { cause: error }); }
    try { createBelow(root, name, content, { mode: 0o600 }); }
    catch (error) {
        removeBelow(records(), recordOf(name));
        throw error;
    }
}
export function removeMountMarker(root: string, name: string): void {
    removeBelow(root, name);
    removeBelow(records(), recordOf(name));
}
/** For the one that cleans up after a process that has ended. */
export function removeMountMarkersOf(pid: number): void {
    let all: string[];
    try { all = readdirSync(records()); } catch { return; }
    for (const record of all) {
        const name = record.startsWith(`${pid}-`) ? record.slice(`${pid}-`.length) : "";
        if (!/^\.ccc-mount-identity-[a-f0-9]{32}$/.test(name)) continue;
        try {
            removeBelow(readBelow(records(), record, 64 * 1024).toString("utf8"), name);
            removeBelow(records(), record);
        } catch { /* The folder can be away for now. The record stays. */ }
    }
}
