import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { withSharedMutationLock, writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { inspectDeviceRuntimeProcessIdentity, ownProcessRecord, probeDeviceRuntimeProcessLiveness } from "@ccc/device-lab/device-lab-process-identity.js";
import { endpoint } from "../../agent/adapters/endpoint.js";
import { parseCoordinator, type SavedCoordinator } from "../../agent/adapters/server.js";
import { endLife, showLife, showsLife } from "../../terminal/adapters/state.js";
import { cccHome, runDir } from "../../home-layout.js";
import { askLocal } from "../../local-request.js";
import { readPrivateJson, refusedFile } from "../../private-json.js";
import { ServerError } from "./errors.js";
import { keepEarlier } from "./json-store.js";

// Not in run/: that folder may be deleted while this server works, and must not hide it.
export const serverDirectory = () => join(cccHome(),"server","state");
export const agentsDirectory = () => join(runDir(),"agents");
const file = () => join(serverDirectory(),"server.json");
export const serverLock = () => join(serverDirectory(),"server.lock");
/** File name earlier versions already use for the coordinator of a folder. */
export const coordinatorFile = (path: string) => join(agentsDirectory(),createHash("sha256").update(path).digest("hex").slice(0,24) + ".json");
const savedFile = (project: string) => join(serverDirectory(),"coordinator-" + project + ".json");

export const descriptor = z.object({version:z.literal(1),id:z.uuid(),port:z.int().min(1).max(65535),key:z.string().regex(/^[a-f0-9]{64}$/),
    url:z.string().regex(/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}$/),release:z.string(),
    identity:z.object({pid:z.int().positive(),startToken:z.string(),commandHash:z.string(),stable:z.string().optional()})});
export type ServerDescriptor = z.infer<typeof descriptor>;

const stored = (path: string) => readPrivateJson(path,4 * 1024 * 1024);
const unsafe = (path: string) => new ServerError("state-unreadable",
    "This file of the server must be a regular file that only you can read: " + path,refusedFile(path));

async function control(target: Pick<ServerDescriptor,"port" | "key">, action: string, params: object, patience = 15000) {
    const response = await askLocal(target.port,"/control",target.key,{action,...params},AbortSignal.timeout(patience));
    const value = await response.json() as {id?: string; message?: string; code?: string};
    if (!response.ok) throw new ServerError(value.code ?? "invalid",value.message ?? "The running server refused this folder.");
    return value;
}

function readServer() {
    const found = stored(file());
    if (found.kind === "unsafe") throw unsafe(file());
    return found.kind === "value" ? descriptor.safeParse(found.value).data : undefined;
}
/** The server of this user, if one runs. A silent but living server is never replaced. */
export async function runningServer(): Promise<ServerDescriptor | undefined> {
    let value: ServerDescriptor | undefined;
    // A living server repairs a missing or damaged address within seconds.
    for (const patience = Date.now() + 10000; !(value = readServer());) {
        if (!showsLife("server")) return undefined;
        if (Date.now() > patience) throw new ServerError("not-responding","A CCC server runs, but its address cannot be read. Stop it and try again. Its terminals keep running.");
        await new Promise(next => setTimeout(next,250));
    }
    try { if ((await control(value,"hello",{})).id === value.id) return value; }
    catch { /* Decide from the process below. */ }
    const {status} = inspectDeviceRuntimeProcessIdentity(value.identity,value.identity.pid);
    if (status === "exited" || status === "mismatch") return undefined;
    throw new ServerError("not-responding","The CCC server (PID " + value.identity.pid + ") is not responding. Stop it and try again. Its terminals keep running.");
}
/** Lets another computer in, for one that has no screen to do it on the page. */
export const allowComputer = async (server: ServerDescriptor) => z.object({name:z.string(),address:z.string().optional(),code:z.string(),left:z.number()}).parse(await control(server,"allow",{}));
export const openFolder = (server: ServerDescriptor, path: string) => control(server,"open",{path});

const word = z.string().max(262144), words = z.array(word).max(4096);
/** A session that the user began with `ccc` in a terminal. */
export const typedSession = z.strictObject({
    /** Node.js with its options, and the `ccc` that was typed. */
    program:words.min(2), before:words, tool:word.min(1), words,
    folder:z.string().min(1).max(4096), runtime:z.string().regex(/^[a-z]{1,40}$/), profile:z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
    env:z.record(z.string(),z.string()), client:z.uuid(), requestId:z.uuid(), cols:z.int().min(2).max(500), rows:z.int().min(2).max(250),
});
export type TypedSession = z.infer<typeof typedSession>;
/** A first start waits for the process that holds the terminals. An answer that never comes says nothing about the start. */
export async function startTyped(server: ServerDescriptor, session: TypedSession) {
    try { return await control(server,"start",{session},60000) as unknown as {id: string; project: string}; }
    catch (error) {
        if (error instanceof ServerError) throw error;
        throw new ServerError("unconfirmed","The CCC server did not confirm this session.");
    }
}

export function publishServer(value: Omit<ServerDescriptor,"version" | "identity">) {
    const identity = ownProcessRecord();
    if (!identity) throw new Error("Unable to identify the server process.");
    writeJsonFileAtomically(file(),descriptor.parse({version:1,identity,...value}));
    showLife("server",identity);
}
/** Only fills a gap. Another server's address is never replaced. */
export function republishServer(value: Omit<ServerDescriptor,"version" | "identity">) {
    const current = readServer();
    if (current && current.id !== value.id) return;
    if (!current) {
        mkdirSync(serverDirectory(),{recursive:true,mode:0o700});
        publishServer(value);
    } else showLife("server",current.identity);
}
export function withdrawServer(id: string) {
    try { if (readServer()?.id === id) rmSync(file()); }
    catch { /* Not ours, or already gone. */ }
    endLife("server",process.pid);
}

/** Whether the disk of the state takes a file, and not only the few bytes that an existing one still has. */
export function hasRoom() {
    const probe = join(serverDirectory(),"room.tmp");
    try { writeFileSync(probe,Buffer.alloc(1 << 18),{mode:0o600}); return true; }
    catch (error) { return !["ENOSPC","EDQUOT"].includes((error as NodeJS.ErrnoException).code ?? ""); }
    finally { try { rmSync(probe,{force:true}); } catch { /* Some file systems need room for this too. The next one takes its place. */ } }
}

/** Grows with every change of `savedState`, because an earlier version would remove what it does not know. Files without a number are of version 1. */
export const linksVersion = 3;
const linksHead = z.object({version:z.number().default(1)});
/** Relations and key hashes of a project. Throws `state-newer` or `state-unreadable`, so that nobody takes such a file for a missing one
 *  and writes over the only copy. */
export function readCoordinator(project: string): SavedCoordinator | undefined {
    const file = savedFile(project), found = stored(file);
    if (found.kind === "missing") return undefined;
    if (found.kind === "unsafe") throw unsafe(file);
    const head = found.kind === "value" ? linksHead.safeParse(found.value).data : undefined;
    if (head && head.version > linksVersion) throw new ServerError("state-newer","A newer CCC wrote the agent links of this project. Install it again to use agents here.");
    if (head && found.kind === "value") try { return parseCoordinator(found.value); } catch { /* damaged */ }
    throw new ServerError("state-unreadable","The agent links of this project are damaged: " + file,refusedFile(file));
}
/** Keeps an unreadable file under another name. Returns the port that running agents know, if it can still be read. */
export function setCoordinatorAside(project: string): number | undefined {
    const file = savedFile(project);
    let port: number | undefined;
    try {
        const {size} = lstatSync(file), text = size <= 4 * 1024 * 1024 ? readFileSync(file,"utf8") : "";
        const found = Number(/"port"\s*:\s*(\d{1,5})\s*,/.exec(text)?.[1]);
        if (found >= 1 && found <= 65535) port = found;
    } catch { /* only a convenience */ }
    renameSync(file,file + "." + Date.now() + ".unreadable");
    return port;
}
export const coordinatorIsSaved = (project: string) => existsSync(savedFile(project));
export function saveCoordinator(project: string, value: SavedCoordinator) {
    keepEarlier(savedFile(project),linksVersion);
    writeJsonFileAtomically(savedFile(project),{version:linksVersion,...value});
}

type Published = ReturnType<typeof endpoint>;
/** A coordinator of an earlier version may still serve this folder. PIDs alone cannot tell. */
async function inUse(owner: Published) {
    if (probeDeviceRuntimeProcessLiveness(owner.pid) === "exited") return false;
    try {
        const response = await askLocal(owner.port,"/list",owner.admin,{},AbortSignal.timeout(2500));
        response.body.destroy();
        return response.ok;
    } catch (error) { return (error as Error).name === "TimeoutError"; }
}
export async function folderIsServed(path: string) {
    let owner: Published;
    try { owner = endpoint(coordinatorFile(path)); }
    catch { return false; } // none, or damaged beyond use by any client
    return inUse(owner);
}
export const coordinatorIsPublished = (path: string, admin: string) => {
    try { return endpoint(coordinatorFile(path)).admin === admin; } catch { return false; }
};
/** Replaces only the descriptor that was found unused. */
export function publishCoordinator(path: string, value: {port: number; admin: string}) {
    const target = coordinatorFile(path);
    withSharedMutationLock(target + ".lock",() => {
        if (existsSync(target)) unlinkSync(target);
        writeFileSync(target,JSON.stringify({...value,pid:process.pid,project:path}),{flag:"wx",mode:0o600});
    });
}
export function withdrawCoordinator(path: string, admin: string) {
    const target = coordinatorFile(path);
    try { withSharedMutationLock(target + ".lock",() => { if (endpoint(target).admin === admin) unlinkSync(target); }); }
    catch { /* Not ours, or already gone. */ }
}
