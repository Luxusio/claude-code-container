import { z, type ZodType } from "zod";
import { ServerError } from "../../server/adapters/errors.js";
import { action, type FeatureFactory } from "../../server/presentation/feature.js";
import { copies, decodePackage, encodePackage, packageLimit, readCopy, readFolder } from "../adapters/copies.js";
import { checkRepository, readRepository } from "../adapters/git-source.js";
import { createExtensions, pageLimit, type ExtensionOptions } from "../composition/extensions.js";
import { kit } from "../composition/kit.js";
import {
    changedFiles, confirmed, ExtensionError, isDoubtfulPath, kinds, operations, pagesOf, versionOf, withoutPrivate, type Installed, type Version,
} from "../domain/index.js";
import type { Registration } from "../ports/index.js";

const id = z.string().min(1).max(64), revision = z.string().regex(/^[a-f0-9]{64}$/), requestId = z.uuid(), page = z.string().min(1).max(400);
const one = {extension:id}, exact = {...one,revision};
/** Tells a page that it belongs to an earlier version. Code of an extension cannot answer with it. */
const replaced = "extension-replaced";
const uploadTime = 10 * 60000;

/** Errors of this area reach the page with their code and text. */
const shown = <T>(input: ZodType<T>, run: (input: T) => unknown) => action(input,async value => {
    try { return await run(value); }
    catch (error) { throw error instanceof ExtensionError ? new ServerError(error.code,error.message) : error; }
});

export const extensionFeature = (options: ExtensionOptions = {}): FeatureFactory => context => {
    const extensions = createExtensions(context,options), {lifecycle,service,registry} = extensions;
    context.services.extensions = service;
    const uploads = new Map<string,{parts: string[]; size: number; at: number}>();

    function version(extension: Installed, item: Version) {
        const {manifest,at,approved,ran,source} = item;
        return {revision:item.revision,version:manifest.version,at,approved,ran,...(source?.type === "git" ? {commit:source.commit} : {}),permissions:manifest.permissions,added:lifecycle.added(extension,item),capabilities:manifest.capabilities};
    }
    /** What the user looks at before a version runs. Every file, because a long list is no reason to hide one. */
    async function review(extension: Installed, waiting: Version) {
        const base = confirmed(extension), compared = base && base.revision !== waiting.revision ? base : undefined;
        try {
            const [before,after] = await Promise.all([
                compared ? copies.hashes(extension.id,compared.revision) : [],
                copies.hashes(extension.id,waiting.revision),
            ]);
            return {...(compared ? {from:compared.manifest.version} : {}),files:changedFiles(before,after).map(f => ({...f,doubtful:isDoubtfulPath(f.path)}))};
        } catch { return {}; } // A damaged copy. The page says that nothing could be compared.
    }
    function settings(extension: string) {
        const values = lifecycle.settings(extension);
        // Only whether a secret exists. Its value never leaves the server.
        return lifecycle.definitions(extension).map(({key,title,type,choices,description}) => ({key,title,type,choices,description,
            ...(type === "secret" ? {saved:values[key] !== undefined} : {value:values[key]})}));
    }
    async function list() {
        const {extensions:installed,holds} = lifecycle.view();
        const contributed = (items: Registration[]) => items.map(({kind,id,value}) => ({kind,id,title:(value as {title?: string}).title ?? id.slice(id.indexOf("/") + 1)}));
        const owners = new Map(kinds.flatMap(kind => service.list(kind)).filter(c => !c.extension.revision).map(c => [c.extension.id,c.extension.version]));
        return {
            kit:kit(),
            builtin:[...owners].map(([id,version]) => ({id,version,contributions:contributed(registry.ofBuiltin(id)),settings:settings(id)})),
            extensions:await Promise.all(installed.map(async e => {
                const current = versionOf(e,e.active) ?? e.versions.at(-1)!, waiting = versionOf(e,e.waiting), failed = e.problem?.revision;
                const {name,description} = current.manifest;
                return {id:e.id,name,description,source:current.source ?? e.source,follow:e.follow,active:e.active,
                    state:!e.enabled ? "disabled" : lifecycle.isRunning(e.id) ? "running" : e.waiting ? "review" : "failed",
                    waiting:waiting && {...version(e,waiting),...await review(e,waiting)},
                    omitted:(waiting ?? current).omitted ?? [],doubtful:(waiting ?? current).doubtful ?? [],
                    versions:[...e.versions].sort((a,b) => b.at - a.at).map(v => version(e,v)),
                    problem:e.problem && {...e.problem,...(failed && failed !== e.active ? {output:lifecycle.output(e.id,failed)} : {})},
                    settings:registry.reserved(e.id) ? [] : settings(e.id),contributions:contributed(registry.of(e.id)),output:e.active ? lifecycle.output(e.id,e.active) : "",
                    inUse:[...new Set(holds.filter(h => h.extension === e.id).map(h => h.holder))].length};
            })),
        };
    }
    const after = async (work: Promise<unknown>) => { await work; return list(); };
    /** Only the running version answers its pages. A page of an earlier one reloads itself. */
    function running(extension: string, expected?: string) {
        const installed = lifecycle.need(extension), current = versionOf(installed,installed.active);
        if (!current || !lifecycle.isRunning(extension)) throw new ExtensionError("extension-stopped","이 Extension은 꺼져 있습니다. 설정에서 켜세요.");
        if (expected && expected !== current.revision) throw new ExtensionError(replaced,"Extension이 업데이트되었습니다. 화면을 다시 불러옵니다.");
        return current;
    }

    return {
        actions:{
            extensionList:shown(z.strictObject({}),list),
            extensionConnect:shown(z.strictObject({path:z.string().min(1).max(4096)}),async ({path}) => {
                const folder = await readFolder(path);
                return after(lifecycle.offer({source:{type:"folder",path:folder.path},files:folder.files,omitted:folder.omitted}));
            }),
            extensionInstallGit:shown(z.strictObject({url:z.string().min(1).max(1000),ref:z.string().min(1).max(200).optional(),requestId}),({url,ref,requestId}) => {
                checkRepository(url,ref);
                // Installing the same content again changes nothing, so an interrupted attempt may simply run again.
                return after(context.operations.run(requestId,JSON.stringify(["extensionInstallGit",url,ref]),async () => {
                    const {files,omitted,commit} = await readRepository(url,ref);
                    return lifecycle.offer({source:{type:"git",url,...(ref ? {ref} : {}),commit},files,omitted});
                },async () => "not-done" as const));
            }),
            /** A package comes from the browser in parts, because one request is limited to 128 KB. */
            extensionUpload:shown(z.strictObject({upload:z.uuid(),index:z.int().nonnegative(),data:z.string().min(1).max(100000)}),({upload,index,data}) => {
                for (const [key,{at}] of uploads) if (Date.now() - at > uploadTime) uploads.delete(key);
                const current = uploads.get(upload) ?? {parts:[],size:0,at:0};
                if (!uploads.has(upload) && uploads.size >= 3) throw new ExtensionError("busy","다른 파일을 올리는 중입니다. 잠시 후 다시 시도하세요.");
                if (index > current.parts.length) throw new ExtensionError("upload-incomplete","파일의 일부가 빠졌습니다. 다시 선택하세요.");
                current.size += data.length - (current.parts[index]?.length ?? 0);
                if (current.size > packageLimit) { uploads.delete(upload); throw new ExtensionError("package-too-large","패키지 파일은 12MB까지 설치할 수 있습니다."); }
                current.parts[index] = data;
                current.at = Date.now();
                uploads.set(upload,current);
                return {received:current.parts.length};
            }),
            extensionInstallFile:shown(z.strictObject({upload:z.uuid(),name:z.string().trim().min(1).max(200)}),async ({upload,name}) => {
                const file = uploads.get(upload);
                if (!file) throw new ExtensionError("upload-incomplete","올린 파일이 없습니다. 다시 선택하세요.");
                uploads.delete(upload);
                return after(lifecycle.offer({source:{type:"file",name},...decodePackage(file.parts.join(""))}));
            }),
            extensionApprove:shown(z.strictObject({...exact,permissions:z.array(z.string().max(60)).max(50)}),({extension,revision,permissions}) => after(lifecycle.approve(extension,revision,permissions))),
            extensionDecline:shown(z.strictObject(exact),({extension,revision}) => after(lifecycle.decline(extension,revision))),
            extensionReload:shown(z.strictObject(one),({extension}) => after(extensions.renew(extension))),
            extensionEnable:shown(z.strictObject({...one,enabled:z.boolean()}),({extension,enabled}) => after(lifecycle.enable(extension,enabled))),
            extensionRestore:shown(z.strictObject(exact),({extension,revision}) => after(lifecycle.restore(extension,revision))),
            extensionRemove:shown(z.strictObject(one),({extension}) => after(lifecycle.remove(extension))),
            extensionSettings:shown(z.strictObject({...one,values:z.record(z.string(),z.union([z.string(),z.number(),z.boolean()])),secrets:z.record(z.string(),z.string().min(1).nullable())}),
                ({extension,values,secrets}) => { lifecycle.configure(extension,values,secrets); return list(); }),
            /** Shown before a package is saved. Private files never get into it. */
            extensionFiles:shown(z.strictObject(exact),async ({extension,revision}) => {
                const {files,omitted} = withoutPrivate(await copies.verify(extension,revision));
                return {files:files.map(f => ({path:f.path,size:f.bytes.length,doubtful:isDoubtfulPath(f.path)})),omitted};
            }),
            extensionExport:shown(z.strictObject(exact),async ({extension,revision}) => {
                const found = versionOf(lifecycle.need(extension),revision);
                if (!found) throw new ExtensionError("not-found","이 버전의 사본이 없습니다. 목록을 새로고침하세요.");
                return {name:extension + "-" + found.manifest.version + ".cccext",content:encodePackage(await copies.verify(extension,revision))};
            }),
            /** For menus and pickers: what running extensions and built-in modules offer, without functions. */
            extensionContributed:shown(z.strictObject({kinds:z.array(z.enum(kinds)).min(1).max(kinds.length)}),({kinds}) => ({contributions:
                Object.fromEntries(kinds.map(kind => [kind,service.list(kind).map(c => JSON.parse(JSON.stringify(c)) as object)]))})),
            extensionPage:shown(z.union([z.strictObject({...one,page}),z.strictObject({...one,panel:z.string().min(1).max(200)})]),async input => {
                const {extension} = input, {revision,manifest,contributions} = running(extension);
                // Another version may keep the panel and name another file for it, so the page asks by the panel.
                const panel = "panel" in input && contributions.find(c => c.kind === "panels" && extension + "/" + c.id === input.panel);
                const page = "page" in input ? input.page : panel && panel.data.page as string;
                if (!page || !pagesOf(contributions).includes(page)) throw new ExtensionError("not-found","이 버전에 없는 화면입니다.");
                const html = await readCopy(extension,revision,page);
                if (Buffer.byteLength(html) > pageLimit) throw new ExtensionError("package-too-large","화면 파일은 1MB까지 표시할 수 있습니다.");
                return {html,revision,name:manifest.name,queries:[...manifest.queries,...contributions.filter(c => c.kind === "queries").map(c => c.id)]};
            }),
            /** Everything a page or widget can ask for: its own queries, and read operations named in its manifest. */
            extensionQuery:shown(z.strictObject({...one,revision:revision.optional(),query:z.string().min(1).max(100),parameters:z.unknown().optional()}),async ({extension,revision,query,parameters}) => {
                const current = running(extension,revision), own = service.get("queries",extension + "/" + query);
                if (own) {
                    const project = (parameters as {project?: unknown} | undefined)?.project;
                    const asked = {...(typeof project === "string" ? {project} : {}),signal:AbortSignal.timeout(30000)};
                    const value = await own.run(parameters,asked).catch((error: {code?: string; message: string}) => {
                        throw error.code === replaced ? new ExtensionError("failed",error.message) : error;
                    });
                    return {value:value ?? null};
                }
                if (!current.manifest.queries.includes(query) || operations[query]?.effect !== "read") throw new ExtensionError("permission-denied","이 화면에 허용되지 않은 조회입니다: " + query);
                return {value:await extensions.carryOut(current.manifest,query,parameters)};
            }),
            extensionGitAction:shown(z.strictObject({project:z.uuid(),checkout:z.uuid(),name:z.string().max(200),commits:z.array(z.string().regex(/^[a-f0-9]{40}([a-f0-9]{24})?$/)).max(100),requestId}),
                ({project,checkout,name,commits,requestId}) => {
                    const found = service.get("gitActions",name);
                    if (!found) throw new ExtensionError("not-found","이 Git 작업을 제공하는 Extension이 꺼져 있습니다.");
                    if (found.target === "commit" && !commits.length) throw new ExtensionError("invalid","커밋을 먼저 선택하세요.");
                    const {cwd:path} = context.projects.resolve(project,checkout);
                    return context.operations.run(requestId,JSON.stringify(["extensionGitAction",project,checkout,name,commits]),async () => {
                        // The work is done, also if the code forgot its answer. A failure here would invite a repetition.
                        const result = await found.run({project,checkout,path,commits,requestId},AbortSignal.timeout(5 * 60000)) as {text?: unknown} | null | undefined;
                        return {text:typeof result?.text === "string" && result.text ? result.text.slice(0,20000) : "완료했습니다."};
                    });
                }),
        },
        async start() {
            const alive = new Set<string>();
            // Without a complete list nothing is released. A copy kept too long does no harm.
            let complete = true;
            for (const project of context.projects.list(true)) try {
                for (const session of (await context.sessions.list(project.id)).sessions) if (session.state === "running" || session.state === "unknown") alive.add(session.id);
            } catch (error) { complete = false; context.report(error); }
            // In the background: a slow extension must not keep the page from opening. Its contributions are listed at once.
            void lifecycle.start(session => !complete || alive.has(session)).catch(context.report);
        },
        stop:() => extensions.stop(),
    };
};
export const createExtensionFeature = extensionFeature();
