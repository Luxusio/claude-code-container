import { z } from "zod";
import { nobodyCanTell } from "../../server/application/operations.js";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { copies, decodePackage, encodePackage, packageLimit, readFolder } from "../adapters/copies.js";
import { checkRepository, readRepository } from "../adapters/git-source.js";
import { createInstalled, type PluginOptions } from "../composition/installed.js";
import { kit, shipped } from "../composition/kit.js";
import {
    changedFiles, confirmed, PluginError, isDoubtfulPath, kinds, versionOf, type Installed, type Plugin, type Version,
} from "../domain/index.js";
import { choiceList } from "../adapters/protocol.js";
import type { Registration } from "../ports/index.js";
import { automationActions } from "./automations.js";
import { viewActions } from "./views.js";

const id = z.string().min(1).max(64), revision = z.string().regex(/^[a-f0-9]{64}$/), requestId = z.uuid();
const one = {plugin:id}, exact = {...one,revision};
/** Where it is offered. */
const chosen = z.union([z.literal("all"),z.array(z.uuid()).max(1000)]);
const choices = z.array(z.object({value:z.string().min(1).max(500),label:z.string().trim().min(1).max(300)}));
const uploadTime = 10 * 60000;
/** An upload without a new part for this long gives way to another one. */
const uploadPause = 15000;

export const pluginFeature = (options: PluginOptions = {}): FeatureFactory => context => {
    const installed = createInstalled(context,options), {lifecycle,service,registry} = installed;
    context.services.contributions = service;
    context.services.plugins = {
        names:installed.servers.names,answer:installed.servers.answer,
        skills:installed.skills,skillList:installed.skillList,release:session => lifecycle.release("session:" + session),
        views:() => lifecycle.view().plugins.flatMap(e => {
            const active = installed.enabledOne(e.id);
            if (active) return active.plugin.views.map(({id,title,place}) => ({plugin:active.plugin.name,id,title,place,enabled:true as boolean}));
            if (e.enabled) return [];
            const version = versionOf(e,e.active);
            return version ? version.manifest.views.map(({id,title,place}) => ({plugin:version.manifest.name,id,title,place,enabled:false as boolean})) : [];
        }),
    };
    const uploads = new Map<string,{parts: string[]; size: number; at: number}>();

    /** What the user confirms: everything of the manifest that says what this version does. */
    const content = ({permissions,provides,main,domains,skills,servers,views,settings,automations,needs}: Plugin) => ({permissions,provides,main,domains,skills,needs,
        automations:automations.map(({title}) => title),
        servers:Object.entries(servers).map(([name,server]) => ({name,runs:server.type === "stdio" ? [server.command,...server.args].join(" ") : server.url})),
        views:views.map(({title,place}) => ({title,place})),settings:settings.map(({title,type}) => ({title,type}))});
    function version(plugin: Installed, item: Version) {
        const {manifest,at,approved,ran,source} = item;
        return {revision:item.revision,version:manifest.version,at,approved,ran,...(source?.type === "git" ? {commit:source.commit} : {}),added:lifecycle.added(plugin,item),...content(manifest)};
    }
    /** What the user looks at before a version runs. Every file, because a long list is no reason to hide one. */
    async function review(plugin: Installed, waiting: Version) {
        const base = confirmed(plugin), compared = base && base.revision !== waiting.revision ? base : undefined;
        const from = compared ? {from:compared.manifest.version,base:compared.revision} : {};
        try {
            const [before,after] = await Promise.all([
                compared ? copies.hashes(plugin.id,compared.revision) : [],
                copies.hashes(plugin.id,waiting.revision),
            ]);
            return {...from,files:changedFiles(before,after).map(f => ({...f,doubtful:isDoubtfulPath(f.path)}))};
        } catch { return from; } // A damaged copy. The page says that nothing could be compared.
    }
    function settings(plugin: string) {
        const values = lifecycle.settings(plugin);
        // Only whether a secret exists. Its value never leaves the server.
        return lifecycle.definitions(plugin).map(({key,title,type,choices,description}) => ({key,title,type,choices,description,
            ...(type === "secret" ? {saved:values[key] !== undefined} : {value:values[key]})}));
    }
    const output = (id: string, revision: string) => [lifecycle.output(id,revision),installed.servers.output(id,revision)].filter(Boolean).join("\n");
    async function list() {
        const {plugins:all,holds} = lifecycle.view();
        const contributed = (items: Registration[]) => items.map(({kind,id,value}) => ({kind,id,title:(value as {title?: string}).title ?? id.slice(id.indexOf("/") + 1)}));
        const owners = new Map(kinds.flatMap(kind => service.list(kind)).filter(c => !c.plugin.revision).map(c => [c.plugin.id,c.plugin.version]));
        return {
            kit:kit(),shipped:shipped(process.platform).filter(({id}) => !all.some(e => e.id === id)),projects:context.projects.list().map(({id,name}) => ({id,name})),
            builtin:[...owners].map(([id,version]) => ({id,version,contributions:contributed(registry.ofBuiltin(id)),settings:settings(id)})),
            plugins:await Promise.all(all.map(async e => {
                const current = versionOf(e,e.active) ?? e.versions.at(-1)!, waiting = versionOf(e,e.waiting), failed = e.problem?.revision;
                const {title,description} = current.manifest;
                return {id:e.id,name:title,description,projects:e.projects,source:current.source,follow:e.follow,active:e.active,
                    state:!e.enabled ? "disabled" : lifecycle.isRunning(e.id) ? "running" : e.waiting ? "review" : "failed",
                    waiting:waiting && {...version(e,waiting),...await review(e,waiting)},
                    omitted:(waiting ?? current).omitted,doubtful:(waiting ?? current).doubtful,
                    versions:[...e.versions].sort((a,b) => b.at - a.at).map(v => version(e,v)),
                    problem:e.problem && {...e.problem,...(failed && failed !== e.active ? {output:output(e.id,failed)} : {})},
                    settings:registry.reserved(e.id) ? [] : settings(e.id),contributions:contributed(registry.of(e.id).filter(r => r.kind !== "settings")),output:e.active ? output(e.id,e.active) : "",
                    inUse:[...new Set(holds.filter(h => h.plugin === e.id).map(h => h.holder))].length};
            })),
        };
    }
    const after = async (work: Promise<unknown>) => { await work; return list(); };
    return {
        actions:{
            ...viewActions(context,installed),
            ...automationActions(installed),
            pluginList:reading(z.strictObject({}),list),
            /** What a user or an automation can call in this project. Without a project: only what is on everywhere. */
            pluginSkills:reading(z.strictObject({project:z.uuid().optional()}),async ({project}) => ({skills:await installed.skillList(project)})),
            pluginConnect:action(z.strictObject({path:typed(z.string().min(1).max(4096),"폴더의 전체 경로를 입력하세요.")}),async ({path}) => {
                const folder = await readFolder(path);
                return after(lifecycle.offer({source:{type:"folder",path:folder.path},files:folder.files,omitted:folder.omitted}));
            }),
            pluginInstallGit:action(z.strictObject({url:typed(z.string().min(1).max(1000),"Git 저장소 주소를 입력하세요."),
                ref:typed(z.string().min(1).max(200),"브랜치, 태그, 커밋 이름은 200자까지 쓸 수 있습니다.").optional(),requestId}),({url,ref,requestId}) => {
                checkRepository(url,ref);
                // Installing the same content again changes nothing, so an interrupted attempt may simply run again.
                return after(context.operations.run(requestId,JSON.stringify(["pluginInstallGit",url,ref]),async () => {
                    const {files,omitted,commit} = await readRepository(url,ref);
                    return lifecycle.offer({source:{type:"git",url,...(ref ? {ref} : {}),commit},files,omitted});
                },async () => "not-done" as const));
            }),
            /** A package comes from the browser in parts, because one request is limited to 128 KB. */
            pluginUpload:action(z.strictObject({upload:z.uuid(),index:z.int().nonnegative(),data:z.string().min(1).max(100000)}),({upload,index,data}) => {
                for (const [key,{at}] of uploads) if (Date.now() - at > uploadTime) uploads.delete(key);
                const current = uploads.get(upload) ?? {parts:[],size:0,at:0};
                // Nobody says that an upload was given up, for example by loading the page again.
                if (!uploads.has(upload) && uploads.size >= 3) {
                    const [oldest,{at}] = [...uploads].sort(([,a],[,b]) => a.at - b.at)[0];
                    if (Date.now() - at > uploadPause) uploads.delete(oldest);
                }
                if (!uploads.has(upload) && uploads.size >= 3) throw new PluginError("busy","다른 파일을 올리는 중입니다. 잠시 후 다시 시도하세요.");
                if (index > current.parts.length) throw new PluginError("upload-incomplete","파일의 일부가 빠졌습니다. 다시 선택하세요.");
                current.size += Buffer.byteLength(data,"utf8") - (current.parts[index] ? Buffer.byteLength(current.parts[index],"utf8") : 0);
                if (current.size > packageLimit) { uploads.delete(upload); throw new PluginError("package-too-large","패키지 파일은 12MB까지 설치할 수 있습니다."); }
                current.parts[index] = data;
                current.at = Date.now();
                uploads.set(upload,current);
                return {received:current.parts.length};
            }),
            pluginInstallFile:action(z.strictObject({upload:z.uuid(),name:typed(z.string().trim().min(1).max(200),"파일 이름은 200자까지 쓸 수 있습니다.")}),async ({upload,name}) => {
                const file = uploads.get(upload);
                if (!file) throw new PluginError("upload-incomplete","올린 파일이 없습니다. 다시 선택하세요.");
                uploads.delete(upload);
                return after(lifecycle.offer({source:{type:"file",name},...decodePackage(file.parts.join(""))}));
            }),
            pluginApprove:action(z.strictObject({...exact,permissions:z.array(z.string().max(60)).max(50),projects:chosen.optional()}),({plugin,revision,permissions,projects}) => after(lifecycle.approve(plugin,revision,permissions,projects))),
            pluginProjects:action(z.strictObject({...one,projects:chosen}),({plugin,projects}) => { lifecycle.choose(plugin,projects); return list(); }),
            pluginDecline:action(z.strictObject(exact),({plugin,revision}) => after(lifecycle.decline(plugin,revision))),
            pluginReload:action(z.strictObject(one),({plugin}) => after(installed.renew(plugin))),
            pluginEnable:action(z.strictObject({...one,enabled:z.boolean()}),({plugin,enabled}) => after(lifecycle.enable(plugin,enabled))),
            pluginRestore:action(z.strictObject(exact),({plugin,revision}) => after(lifecycle.restore(plugin,revision))),
            pluginRemove:action(z.strictObject(one),({plugin}) => after(lifecycle.remove(plugin))),
            pluginSettings:action(z.strictObject({...one,values:z.record(z.string(),z.union([z.string(),z.number(),z.boolean()])),secrets:z.record(z.string(),typed(z.string().min(1).max(8000),"비밀 값은 1자부터 8,000자까지 쓸 수 있습니다.").nullable())}),
                ({plugin,values,secrets}) => { lifecycle.configure(plugin,values,secrets); return list(); }),
            /** Shown before a package is saved. */
            pluginFiles:reading(z.strictObject(exact),async ({plugin,revision}) => {
                const files = await copies.verify(plugin,revision);
                return {files:files.map(f => ({path:f.path,size:f.bytes.length,doubtful:isDoubtfulPath(f.path)}))};
            }),
            pluginExport:reading(z.strictObject(exact),async ({plugin,revision}) => {
                const found = versionOf(lifecycle.need(plugin),revision);
                if (!found) throw new PluginError("not-found","이 버전의 사본이 없습니다. 목록을 새로고침하세요.");
                return {name:[plugin,found.manifest.version].filter(Boolean).join("-") + ".cccplugin",content:encodePackage(await copies.verify(plugin,revision))};
            }),
            /** For menus and pickers: what running plugins and built-in modules offer, without functions. */
            pluginContributed:reading(z.strictObject({kinds:z.array(z.enum(kinds)).min(1).max(kinds.length)}),({kinds}) => ({contributions:
                Object.fromEntries(kinds.map(kind => [kind,service.list(kind).map(c => JSON.parse(JSON.stringify(c)) as object)]))})),
            /** The names behind the values of a field. Slow or refused by a service at times, so the page asks for each list by itself. */
            pluginChoices:reading(z.strictObject({from:z.string().regex(choiceList),given:z.record(z.string().max(100),z.unknown()).optional()}),async ({from,given = {}}) => {
                const found = service.get("choices",from);
                if (!found) throw new PluginError("not-found","이 목록을 제공하는 플러그인이 꺼져 있거나 설치되지 않았습니다: " + from.split("/")[0]);
                const read = choices.safeParse(await found.list(given,AbortSignal.timeout(60000)));
                if (!read.success) throw new PluginError("invalid","플러그인이 내놓은 목록의 형식이 올바르지 않습니다: " + from);
                return {choices:read.data.slice(0,5000),uses:found.uses ?? []};
            }),
            pluginGitAction:action(z.strictObject({project:z.uuid(),checkout:z.uuid(),name:z.string().max(200),commits:z.array(z.string().regex(/^[a-f0-9]{40}([a-f0-9]{24})?$/)).max(100),requestId}),
                ({project,checkout,name,commits,requestId}) => {
                    const found = service.get("gitActions",name);
                    if (!found) throw new PluginError("not-found","이 Git 작업을 제공하는 플러그인이 꺼져 있습니다.");
                    if (found.target === "commit" && !commits.length) throw new PluginError("invalid","커밋을 먼저 선택하세요.");
                    const {cwd:path} = context.projects.resolve(project,checkout);
                    return context.operations.run(requestId,JSON.stringify(["pluginGitAction",project,checkout,name,commits]),async () => {
                        // The work is done, also if the code forgot its answer. A failure here would invite a repetition.
                        const result = await found.run({project,checkout,path,commits,requestId},AbortSignal.timeout(5 * 60000)) as {text?: unknown} | null | undefined;
                        return {text:typeof result?.text === "string" && result.text ? result.text.slice(0,20000) : "완료했습니다."};
                    },nobodyCanTell);
                }),
        },
        async start() {
            const alive = new Set<string>();
            // Without a complete list nothing is released. A copy kept too long does no harm.
            let complete = true;
            for (const project of context.projects.list(true)) try {
                for (const session of (await context.sessions.list(project.id)).sessions) if (session.state === "running" || session.state === "unknown") alive.add(session.id);
            } catch (error) { complete = false; context.report(error); }
            // In the background: a slow plugin must not keep the page from opening. Its contributions are listed at once.
            installed.lookAround();
            void lifecycle.start(session => !complete || alive.has(session)).catch(context.report);
        },
        stop:() => installed.stop(),
    };
};
export const createPluginFeature = pluginFeature();
