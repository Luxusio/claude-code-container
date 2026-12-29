import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { z } from "zod";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { inspectDeviceRuntimeProcessIdentity, inspectDeviceRuntimeProcessIdentityAsync } from "@ccc/device-lab/device-lab-process-identity.js";
import { cccHome, runDir } from "../../home-layout.js";
import { readPrivateJson, refusedFile } from "../../private-json.js";
import { origins } from "../domain/origin.js";
import { TerminalError, type SessionRecord } from "../domain/session.js";
import { knownFolder } from "./protocol.js";

export const protocol = 1;
// Not in run/: that folder may be deleted, and a second owner would then be started.
export const ownerDirectory = () => join(cccHome(),"server","pty");
export const descriptorFile = (directory: string) => join(directory,"owner.json");
export const journalFile = (directory: string) => join(directory,"sessions.json");
export const helperFile = (directory: string) => join(directory,"spawn-helper");
/** Only on Windows: the native library of node-pty and its console, with this content. Earlier versions of CCC kept the library alone. */
export const libraryFolder = (directory: string, content: string) => join(directory,"console-" + content);
export const isLibrary = (name: string) => /^(?:console-[a-f0-9]{16}|conpty-[a-f0-9]{16}\.node)$/.test(name);
export const lockFile = (directory: string) => join(directory,"owner.lock");

const identity = z.object({pid:z.int().positive(), startToken:z.string().min(1), commandHash:z.string().min(1), stable:z.string().optional()});
export const descriptor = z.object({version:z.int(), id:z.uuid(), socket:z.string().min(1), key:z.string().regex(/^[a-f0-9]{64}$/), identity});
export type OwnerDescriptor = z.infer<typeof descriptor>;

const record = z.object({
    id:z.uuid(), project:z.string().min(1), title:z.string(), mode:z.enum(["pty","pipe"]),
    refs:z.object({checkouts:z.array(z.string()), cwdRef:z.string(), folder:z.string().optional(), environment:z.string(), profile:z.string(), runtime:z.string(), parent:z.string().optional(),
        origin:z.enum(origins).optional(), forkOf:z.string().optional(), startFolder:knownFolder.optional(),
        otherFolders:z.array(knownFolder).optional()}),
    cwd:z.string(), cols:z.int(), rows:z.int(), pid:z.int().positive(), started:z.string().optional(), createdAt:z.number(),
    state:z.enum(["running","exited","lost","unknown"]), endedAt:z.number().optional(), exitCode:z.int().optional(), completed:z.boolean(), requestId:z.uuid().optional(),
    cleanup:z.object({file:z.string(), args:z.array(z.string()), remains:z.array(z.string()).optional()}).optional(),
});
export const journal = z.object({version:z.literal(1), owner:z.uuid(), sessions:z.array(record).max(4096)});

const mine = (uid: number) => !process.getuid || uid === process.getuid();

/** Only this user may reach the socket or read the key. Checked, not assumed. */
export function assertPrivateDirectory(directory: string) {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || !mine(stat.uid) || (process.platform !== "win32" && (stat.mode & 0o077)))
        throw new TerminalError("state-unreadable","Expected a private directory owned by this user: " + directory,undefined,refusedFile(directory));
}
export function preparePrivateDirectory(directory: string) {
    if (!existsSync(directory)) {
        mkdirSync(cccHome(),{recursive:true,mode:0o700});
        mkdirSync(dirname(directory),{recursive:true,mode:0o700});
        mkdirSync(directory,{recursive:true,mode:0o700});
        if (process.platform !== "win32" && !lstatSync(directory).isSymbolicLink()) chmodSync(directory,0o700);
    }
    assertPrivateDirectory(directory);
}
/** Undefined if there is no such file. */
function readPrivate(path: string, limit: number): unknown {
    const found = readPrivateJson(path,limit);
    if (found.kind === "missing") return undefined;
    if (found.kind !== "value") throw new TerminalError("state-unreadable","This terminal state file is " + found.kind + ": " + path,undefined,refusedFile(path));
    return found.value;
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

const journalLimit = 8 * 1024 * 1024;
/** The owner that wrote the journal last. `unreadable`: there is one, but nobody can tell whose it is. */
export function journalOwner(directory: string): {state: "missing" | "unreadable"} | {state: "owner"; id: string} {
    try {
        const found = readPrivateJson(journalFile(directory),journalLimit);
        if (found.kind === "missing") return {state:"missing"};
        const known = found.kind === "value" ? journal.safeParse(found.value) : undefined;
        if (known?.success) return {state:"owner",id:known.data.owner};
    } catch { /* The disk gave no answer. */ }
    return {state:"unreadable"};
}
/** Keeps a journal that nobody could read under another name. It can be the only trace of sessions that still run. */
export function setJournalAside(directory: string) {
    const file = journalFile(directory);
    renameSync(file,file + "." + Date.now() + ".unreadable");
}
/** Refuses with `state-unreadable`. The next owner sets such a file aside, see owner-process.ts. */
export function readJournal(directory: string): SessionRecord[] {
    if (!existsSync(directory)) return [];
    assertPrivateDirectory(directory);
    const file = journalFile(directory);
    const found = readPrivateJson(file,journalLimit);
    if (found.kind === "missing") return [];
    const known = found.kind === "value" ? journal.safeParse(found.value) : undefined;
    if (known?.success) return known.data.sessions;
    const refused = refusedFile(file);
    if (refused.command) throw new TerminalError("state-unreadable","This terminal state file is " + found.kind + ": " + file,undefined,refused);
    throw new TerminalError("state-unreadable","이전 세션 목록(" + file + ")을 읽을 수 없습니다."
        + " 새 세션을 여세요. 그러면 CCC가 이 파일을 다른 이름으로 보관하고 계속합니다. 이전 세션의 프로그램은 아직 실행 중일 수 있습니다.");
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
    mkdirSync(cccHome(),{recursive:true,mode:0o700});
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

const ownerLooks = new Map<string,ReturnType<typeof lookAtOwner>>();
const lookAtOwner = async ({identity}: OwnerDescriptor) => (await inspectDeviceRuntimeProcessIdentityAsync(identity,identity.pid)).status;
/** What became of the process of a silent owner. Its number can belong to another program by now, and then the look at that one starts a PowerShell on
 *  Windows. Every request of a session asks this, so they share one look, and nobody looks again for an owner that has ended. */
export function ownerProcess(value: OwnerDescriptor) {
    const key = JSON.stringify(value.identity);
    let look = ownerLooks.get(key);
    if (!look) {
        look = lookAtOwner(value);
        ownerLooks.set(key,look);
        const again = () => { ownerLooks.delete(key); };
        look.then(status => { if (status !== "exited" && status !== "mismatch") again(); },again);
    }
    return look;
}
