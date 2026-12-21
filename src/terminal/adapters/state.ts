import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { z } from "zod";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { inspectDeviceRuntimeProcessIdentity } from "@ccc/device-lab/device-lab-process-identity.js";
import { cccHome, runDir } from "../../home-layout.js";
import type { SessionRecord } from "../domain/session.js";

export const protocol = 1;
// Not in run/: that folder may be deleted, and a second owner would then be started.
export const ownerDirectory = () => join(cccHome(),"server","pty");
export const descriptorFile = (directory: string) => join(directory,"owner.json");
export const journalFile = (directory: string) => join(directory,"sessions.json");
export const helperFile = (directory: string) => join(directory,"spawn-helper");
export const lockFile = (directory: string) => join(directory,"owner.lock");

const identity = z.object({pid:z.int().positive(), startToken:z.string().min(1), commandHash:z.string().min(1), stable:z.string().optional()});
const descriptor = z.object({version:z.int(), id:z.uuid(), socket:z.string().min(1), key:z.string().regex(/^[a-f0-9]{64}$/), identity});
export type OwnerDescriptor = z.infer<typeof descriptor>;

const record = z.object({
    id:z.uuid(), project:z.string().min(1), title:z.string(), mode:z.enum(["pty","pipe"]),
    refs:z.object({checkouts:z.array(z.string()), cwdRef:z.string(), folder:z.string().optional(), environment:z.string(), profile:z.string(), runtime:z.string(), parent:z.string().optional()}),
    cwd:z.string(), cols:z.int(), rows:z.int(), pid:z.int().positive(), started:z.string().optional(), createdAt:z.number(),
    state:z.enum(["running","exited","lost","unknown"]), exitCode:z.int().optional(), completed:z.boolean(), requestId:z.uuid().optional(),
    cleanup:z.object({file:z.string(), args:z.array(z.string()), remains:z.array(z.string()).optional()}).optional(),
});
const journal = z.object({version:z.literal(1), owner:z.uuid(), sessions:z.array(record).max(4096)});

const mine = (uid: number) => !process.getuid || uid === process.getuid();

/** Only this user may reach the socket or read the key. Checked, not assumed. */
export function assertPrivateDirectory(directory: string) {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || !mine(stat.uid) || (process.platform !== "win32" && (stat.mode & 0o077)))
        throw new Error("Expected a private directory owned by this user: " + directory);
}
export function preparePrivateDirectory(directory: string) {
    if (!existsSync(directory)) {
        mkdirSync(cccHome(),{recursive:true});
        mkdirSync(dirname(directory),{recursive:true,mode:0o700});
        mkdirSync(directory,{recursive:true,mode:0o700});
        if (process.platform !== "win32" && !lstatSync(directory).isSymbolicLink()) chmodSync(directory,0o700);
    }
    assertPrivateDirectory(directory);
}
function readPrivate(path: string, limit: number): unknown {
    let stat;
    try { stat = lstatSync(path); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
    }
    if (!stat.isFile() || stat.size > limit || !mine(stat.uid) || (process.platform !== "win32" && (stat.mode & 0o077)))
        throw new Error("Unsafe terminal state file: " + path);
    return JSON.parse(readFileSync(path,"utf8"));
}

export function readDescriptor(directory: string): OwnerDescriptor | undefined {
    if (!existsSync(directory)) return undefined;
    assertPrivateDirectory(directory);
    const value = readPrivate(descriptorFile(directory),65536);
    return value === undefined ? undefined : descriptor.parse(value);
}
export function publishDescriptor(directory: string, value: OwnerDescriptor) {
    writeJsonFileAtomically(descriptorFile(directory),value);
}
export function withdrawDescriptor(directory: string, id: string) {
    try { if (readDescriptor(directory)?.id === id) rmSync(descriptorFile(directory)); }
    catch { /* Not ours, or already gone. */ }
}
export function removeStaleSockets(directory: string) {
    for (const name of readdirSync(directory)) if (/^[a-f0-9]{6}\.s$/.test(name)) rmSync(join(directory,name),{force:true});
}

/** The owner that wrote the journal last. */
export function journalOwner(directory: string): string | undefined {
    const value = readPrivate(journalFile(directory),8 * 1024 * 1024) as {owner?: string} | undefined;
    return value?.owner;
}
export function readJournal(directory: string): SessionRecord[] {
    if (!existsSync(directory)) return [];
    assertPrivateDirectory(directory);
    const value = readPrivate(journalFile(directory),8 * 1024 * 1024);
    return value === undefined ? [] : journal.parse(value).sessions;
}
export function writeJournal(directory: string, owner: string, sessions: SessionRecord[]) {
    writeJsonFileAtomically(journalFile(directory),{version:1,owner,sessions});
}

/** A second sign of life, kept apart from the state it vouches for. Without it, deleting
 *  or damaging that state for a moment would let a second process take over. */
const sign = (name: "terminals" | "server") => join(runDir(),name + ".alive.json");
export function showLife(name: "terminals" | "server", value: OwnerDescriptor["identity"]) {
    try { if (JSON.stringify(readPrivate(sign(name),65536)) === JSON.stringify(value)) return; }
    catch { /* Replace it. */ }
    mkdirSync(cccHome(),{recursive:true});
    mkdirSync(runDir(),{recursive:true,mode:0o700});
    writeJsonFileAtomically(sign(name),value);
}
export function endLife(name: "terminals" | "server", pid: number) {
    try { if (identity.parse(readPrivate(sign(name),65536)).pid === pid) rmSync(sign(name)); }
    catch { /* Not ours, or already gone. */ }
}
export function showsLife(name: "terminals" | "server") {
    let value;
    try { value = identity.parse(readPrivate(sign(name),65536)); }
    catch { return false; }
    const {status} = inspectDeviceRuntimeProcessIdentity(value,value.pid);
    return status === "match" || status === "unavailable";
}
/** A living owner accepts connections even while it is busy or paused. */
export async function socketAnswers(directory: string) {
    if (process.platform === "win32" || !existsSync(directory)) return false;
    const answers = readdirSync(directory).filter(name => /^[a-f0-9]{6}\.s$/.test(name)).map(name => new Promise<boolean>(done => {
        const socket = connect(join(directory,name));
        const finish = (alive: boolean) => { socket.destroy(); done(alive); };
        socket.once("connect",() => finish(true)).once("error",() => finish(false)).setTimeout(2000,() => finish(true));
    }));
    return (await Promise.all(answers)).includes(true);
}

export function ownerProcess(value: OwnerDescriptor) {
    return inspectDeviceRuntimeProcessIdentity(value.identity,value.identity.pid).status;
}
