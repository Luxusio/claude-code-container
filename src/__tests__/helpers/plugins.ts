import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";
import { pluginFeature } from "../../plugin/presentation/feature.js";
import { pluginApi, vendor, type Added } from "../../plugin/domain/index.js";
import type { Limits } from "../../plugin/adapters/process.js";
import { nativeProjects } from "../../project/composition/native.js";
import { createEvents } from "../../server/application/events.js";
import { nativeOperations } from "../../server/composition/operations.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import { sessionApi } from "../../server/presentation/api.js";
import { startsManyProcesses, waitLimit } from "./limits.js";

// Every plugin is a process of its own.
startsManyProcesses();

export const sample = fileURLToPath(new URL("../../../packages/plugin-sdk/example",import.meta.url));
/** Runs the real plugin process from the TypeScript sources. */
export const pluginLauncher = {command:process.execPath,args:["--import",import.meta.resolve("tsx"),fileURLToPath(new URL("../../plugin/composition/host-process.ts",import.meta.url))]};

/** `plugin.json` of a small plugin. `change`: fields of the declaration for CCC, or `name`, `version` and `description` of the format itself. */
export function manifest({name = "test.one",version = "1.0.0",description,...own}: Record<string,unknown> = {}) {
    return {$schema:"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",name,version,...(description ? {description} : {}),
        extensions:{[vendor]:{api:pluginApi,title:"Test",main:"main.mjs",provides:["steps"],...own}}};
}
/** What a watching server starts comes last, so that it finds the rest. */
export function writePlugin(folder: string, main: string, change: object = {}, files: Record<string,string> = {}) {
    for (const [name,text] of Object.entries({...files,"main.mjs":files["main.mjs"] ?? main,"plugin.json":files["plugin.json"] ?? JSON.stringify(manifest(change as Record<string,unknown>))})) {
        mkdirSync(dirname(join(folder,name)),{recursive:true});
        writeFileSync(join(folder,name),text);
    }
    return folder;
}
export function copySample(folder: string) { cpSync(sample,folder,{recursive:true}); return folder; }
export const edit = (file: string, change: (text: string) => string) => writeFileSync(file,change(readFileSync(file,"utf8")));

export interface Listed {
    id: string; state: string; projects: "all" | string[]; active?: string; follow: boolean; inUse: number; output: string;
    problem?: {code: string; message: string; revision?: string; output?: string};
    waiting?: {revision: string; version: string; permissions: string[]; added: Added;
        from?: string; commit?: string; files?: {path: string; change: string; doubtful: boolean}[]};
    omitted: string[];
    doubtful: string[];
    versions: {revision: string; version: string; approved: boolean; ran: boolean}[];
    settings: {key: string; value?: unknown; saved?: boolean}[]; contributions: {kind: string; id: string}[];
}
/** The feature behind the real request handler. Sessions are a list the test controls. */
export function serverWith(limits: Partial<Limits> = {}, live: {id: string; state: string; refs?: object}[] = [], earlierFolders = () => Promise.resolve<string[] | undefined>([])) {
    const report = vi.fn(), events = createEvents(Date.now,report), projects = nativeProjects();
    const sessions = {list:async () => ({sessions:live.map(s => ({title:"Shell",refs:{runtime:"shell"},...s}))}),start:vi.fn(async () => ({id:"new"}))};
    const context = {projects,sessions,events,operations:nativeOperations(),services:{},origin:() => "http://127.0.0.1:1",report} as unknown as FeatureContext;
    const feature = pluginFeature({launcher:pluginLauncher,earlierFolders,limits:{grace:1500,restart:[100,300,900],...limits}})(context);
    const handle = sessionApi({projects,owner:{} as never,sessions:sessions as never,events,features:[feature],changed:async () => undefined});
    const call = async (action: string, params: object = {}) => { const {status,body} = await handle({action,...params}); return {status,...body as {code?: string; message?: string; value?: unknown; plugins: Listed[]}}; };
    const list = async () => (await call("pluginList")).plugins;
    const find = async (id: string) => (await list()).find(e => e.id === id)!;
    async function connect(path: string) {
        const known = new Set((await list()).map(e => e.id)), answer = await call("pluginConnect",{path});
        if (answer.status !== 200) throw Object.assign(new Error(answer.message),{code:answer.code});
        const added = answer.plugins.find(e => !known.has(e.id))!;
        const approved = await call("pluginApprove",{plugin:added.id,revision:added.waiting!.revision,permissions:added.waiting!.permissions});
        return {id:added.id,answer:approved};
    }
    /** Runs a step that only reads. The tests use such steps to look into a plugin. */
    async function ask(plugin: string, id: string, input: object = {}): Promise<{value?: unknown; code?: string; message?: string}> {
        const step = context.services.contributions!.get("steps",plugin + "/" + id);
        if (!step) return {code:"plugin-stopped"};
        const run = {run:"r",step:"s",requestId:"q",settings:{},signal:new AbortController().signal,call:async () => { throw new Error("No operation of CCC is expected."); }};
        try { return {value:(await step.execute(input as never,run) as {output: unknown}).output}; }
        catch (error) { return {code:(error as {code?: string}).code,message:(error as Error).message}; }
    }
    return {context,feature,ask,events,sessions,projects,report,call,list,find,connect,service:context.services.contributions!};
}
export async function until<T>(check: () => T | Promise<T>, what: string, timeout = waitLimit): Promise<NonNullable<T>> {
    // A test may move Date.
    for (const end = performance.now() + timeout; performance.now() < end; await new Promise(next => setTimeout(next,40))) {
        const value = await check();
        if (value) return value;
    }
    throw new Error("Timed out: " + what);
}
