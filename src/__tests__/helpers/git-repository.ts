import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Outcome, Preview, Request, Row, Status } from "../../git/domain/model.js";
import { commandsOf, hooksOf } from "../../git/adapters/hooks.js";
import { trust } from "../../git/adapters/settings.js";
import { gitFeature } from "../../git/presentation/feature.js";
import { nativeProjects } from "../../project/composition/native.js";
import { nativeOperations } from "../../server/composition/operations.js";
import { createEvents, type ServerEvent } from "../../server/application/events.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import { shortFolder } from "./short-folder.js";
import { commandLimit, startsManyProcesses } from "./limits.js";

startsManyProcesses();

/** The real feature with real Git and state files in a temporary HOME. Only the session list is a stand-in. */
export function gitSandbox(name = "app") {
    const home = shortFolder("ccc-g 홍-");
    const saved = {HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,GIT_CONFIG_GLOBAL:process.env.GIT_CONFIG_GLOBAL,GIT_CONFIG_NOSYSTEM:process.env.GIT_CONFIG_NOSYSTEM};
    Object.assign(process.env,{HOME:home,USERPROFILE:home,GIT_CONFIG_GLOBAL:join(home,"gitconfig"),GIT_CONFIG_NOSYSTEM:"1"});
    writeFileSync(join(home,"gitconfig"),"[user]\n\tname = 김 테스트\n\temail = test@example.org\n[init]\n\tdefaultBranch = main\n[protocol \"file\"]\n\tallow = always\n");
    const root = join(home,name);
    mkdirSync(root);
    const git = (...args: string[]) => {
        const env: NodeJS.ProcessEnv = {...process.env,GIT_EDITOR:"true"};
        delete env.GIT_SEQUENCE_EDITOR;
        return execFileSync("git",args,{cwd:root,env,timeout:commandLimit,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trimEnd();
    };
    const put = (name: string, content: string | Buffer) => { mkdirSync(dirname(join(root,name)),{recursive:true}); writeFileSync(join(root,name),content); };
    const get = (name: string) => readFileSync(join(root,name),"utf8");
    git("init","-q");
    /** What is in `.git/hooks` now, as if the user had read and allowed it. */
    const allowHooks = () => trust(join(root,".git"),commandsOf(hooksOf({own:[],user:[]},root,join(root,".git"))));
    /** A hook that the user has allowed. */
    const hook = (name: string, body: string) => {
        const file = join(root,".git/hooks",name);
        mkdirSync(dirname(file),{recursive:true});
        writeFileSync(file,"#!/bin/sh\n" + body);
        chmodSync(file,0o755);
        allowHooks();
        return file;
    };
    const running: {id: string; title: string; state: string; refs: object}[] = [];
    const seen: ServerEvent[] = [], outside = new Set<string>();
    function feature() {
        const projects = nativeProjects(), events = createEvents(Date.now,error => { throw error; });
        events.subscribe(e => seen.push(e));
        const services: FeatureContext["services"] = {};
        const made = gitFeature(async path => outside.has(path) ? 1 : 0)({projects,events,operations:nativeOperations(),services,owner:{},origin:() => "",report() {},
            sessions:{list:async () => ({sessions:running}),start() { throw new Error(); }}} as unknown as FeatureContext);
        const {project,checkout} = projects.open(root), base = {project:project.id,checkout:checkout.id};
        async function api<T>(name: string, params: object = {}): Promise<T> {
            const {input,run} = made.actions![name];
            // Requests about the whole project take no checkout.
            const place = /^git(Repositories|Point)/.test(name) ? {project:base.project} : base;
            return await run(input.parse({...place,...params}) as never) as T;
        }
        const status = () => api<Status>("gitStatus");
        const rows = async (path: string, layer?: string) => (await status()).changes.filter(r => r.path === path && (!layer || r.layer === layer));
        const preview = (request: Request) => api<Preview>("gitPreview",{request});
        const run = (request: Request, ids: Record<string,string>, requestId: string = randomUUID()) => api<Outcome>("gitRun",{request,seen:ids,requestId});
        return {actions:made.actions!,projects,services,base,api,status,rows,preview,run,
            async go(request: Request) { return run(request,(await preview(request)).ids); },
            async stage(list: Row[], kind: "stage" | "unstage" = "stage") { return run({kind,files:list.map(r => r.id)},Object.fromEntries(list.map(r => [r.id,r.seen]))); }};
    }
    return {home,root,git,put,get,hook,allowHooks,running,outside,seen,feature,
        close() { for (const [k,v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; rmSync(home,{recursive:true,force:true}); }};
}
export type GitSandbox = ReturnType<typeof gitSandbox>;
export const code = (task: Promise<unknown>) => task.then(() => "done",(e: {code?: string}) => e.code);
