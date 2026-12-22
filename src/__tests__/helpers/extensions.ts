import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";
import { extensionFeature } from "../../extension/presentation/feature.js";
import type { Limits } from "../../extension/adapters/process.js";
import { nativeProjects } from "../../project/composition/native.js";
import { createEvents } from "../../server/application/events.js";
import { nativeOperations } from "../../server/composition/operations.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import { sessionApi } from "../../server/presentation/api.js";
import { startsManyProcesses, waitLimit } from "./limits.js";

// Every extension is a process of its own.
startsManyProcesses();

export const sample = fileURLToPath(new URL("../../../packages/extension-sdk/example",import.meta.url));
/** Runs the real extension process from the TypeScript sources. */
export const extensionLauncher = {command:process.execPath,args:["--import",import.meta.resolve("tsx"),fileURLToPath(new URL("../../extension/composition/host-process.ts",import.meta.url))]};

export const manifest = (change: object = {}) => ({manifest:1,id:"test.one",name:"Test",version:"1.0.0",sdk:"1.0",main:"main.mjs",capabilities:["steps","queries"],permissions:[] as string[],...change});
export function writeExtension(folder: string, main: string, change: object = {}, files: Record<string,string> = {}) {
    for (const [name,text] of Object.entries({"main.mjs":main,"ccc-extension.json":JSON.stringify(manifest(change)),...files})) {
        mkdirSync(dirname(join(folder,name)),{recursive:true});
        writeFileSync(join(folder,name),text);
    }
    return folder;
}
export function copySample(folder: string) { cpSync(sample,folder,{recursive:true}); return folder; }
export const edit = (file: string, change: (text: string) => string) => writeFileSync(file,change(readFileSync(file,"utf8")));

export interface Listed {
    id: string; state: string; active?: string; follow: boolean; inUse: number; output: string;
    problem?: {code: string; message: string; revision?: string; output?: string};
    waiting?: {revision: string; version: string; permissions: string[]; added: string[];
        from?: string; commit?: string; files?: {path: string; change: string; doubtful: boolean}[]};
    omitted: string[];
    doubtful: string[];
    versions: {revision: string; version: string; approved: boolean; ran: boolean}[];
    settings: {key: string; value?: unknown; saved?: boolean}[]; contributions: {kind: string; id: string}[];
}
/** The feature behind the real request handler. Sessions are a list the test controls. */
export function serverWith(limits: Partial<Limits> = {}, live: {id: string; state: string}[] = []) {
    const report = vi.fn(), events = createEvents(Date.now,report), projects = nativeProjects();
    const sessions = {list:async () => ({sessions:live.map(s => ({...s,title:"Shell",refs:{runtime:"shell"}}))}),start:vi.fn(async () => ({id:"new"}))};
    const context = {projects,sessions,events,operations:nativeOperations(),services:{},origin:() => "http://127.0.0.1:1",report} as unknown as FeatureContext;
    const feature = extensionFeature({launcher:extensionLauncher,limits:{grace:1500,restart:[100,300,900],...limits}})(context);
    const handle = sessionApi({projects,owner:{} as never,sessions:sessions as never,events,features:[feature],changed:async () => undefined});
    const call = async (action: string, params: object = {}) => { const {status,body} = await handle({action,...params}); return {status,...body as {code?: string; message?: string; extensions: Listed[]; [key: string]: unknown}}; };
    const list = async () => (await call("extensionList")).extensions;
    const find = async (id: string) => (await list()).find(e => e.id === id)!;
    async function connect(path: string) {
        const known = new Set((await list()).map(e => e.id)), answer = await call("extensionConnect",{path});
        if (answer.status !== 200) throw Object.assign(new Error(answer.message),{code:answer.code});
        const added = answer.extensions.find(e => !known.has(e.id))!;
        const approved = await call("extensionApprove",{extension:added.id,revision:added.waiting!.revision,permissions:added.waiting!.permissions});
        return {id:added.id,answer:approved};
    }
    return {context,feature,events,sessions,projects,report,call,list,find,connect,service:context.services.extensions!};
}
export async function until<T>(check: () => T | Promise<T>, what: string, timeout = waitLimit): Promise<NonNullable<T>> {
    // A test may move Date.
    for (const end = performance.now() + timeout; performance.now() < end; await new Promise(next => setTimeout(next,40))) {
        const value = await check();
        if (value) return value;
    }
    throw new Error("Timed out: " + what);
}
