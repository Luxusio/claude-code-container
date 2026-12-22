import { sdkVersion, type Contributed, type Contributions, type StepContext } from "@ccc/extension-sdk";
import { foreseen } from "../../failure/adapters/incidents.js";
import { CccError } from "../../failure/domain/index.js";
import { requireHelper } from "../../system/adapters/helpers.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { ExtensionService } from "../../server/presentation/services.js";
import { copies, readFolder, revisionOf } from "../adapters/copies.js";
import { coreOperations } from "../adapters/core-operations.js";
import { folderWatches } from "../adapters/folder-watch.js";
import { readRepository } from "../adapters/git-source.js";
import { extensionHost } from "../adapters/host.js";
import { defaultLimits, type Launcher, type Limits } from "../adapters/process.js";
import { secretStore, stateStore } from "../adapters/state.js";
import { createLifecycle, createRegistry, problemOf, type Lifecycle } from "../application/index.js";
import { admit, ExtensionError, manifestFile, parseManifest, readOperations, writes, type Installed, type SourceFile } from "../domain/index.js";
import type { LifecyclePorts } from "../ports/index.js";

export interface ExtensionOptions { launcher?: Launcher; limits?: Partial<Limits> }
/** Bytes of a page. */
export const pageLimit = 1024 * 1024;
const minute = 60000;
const timeouts: Record<string,number> = {execute:30 * minute,run:5 * minute,preview:minute,reconcile:minute,createMergeRequest:minute};

export function parse(files: SourceFile[]) {
    const file = files.find(f => f.path === manifestFile);
    if (!file) throw new ExtensionError("manifest-invalid",manifestFile + " 파일이 없습니다.");
    const manifest = parseManifest(new TextDecoder().decode(file.bytes),{sdk:sdkVersion,platform:process.platform,queries:readOperations});
    if (!files.some(f => f.path === manifest.main)) throw new ExtensionError("manifest-invalid","main 파일이 없습니다: " + manifest.main);
    return manifest;
}

export function createExtensions(context: Pick<FeatureContext,"projects" | "sessions" | "services" | "events" | "report">, options: ExtensionOptions = {}) {
    const {events,report} = context;
    const registry = createRegistry(report), secrets = secretStore(), carryOut = coreOperations(context);
    const limits = {...defaultLimits,...options.limits};

    const failure = (error: unknown) => problemOf(error,foreseen);
    /** An extension hears about an error in CCC only what its card would show. The state of CCC is no business of an extension,
     *  and the original message names the file. */
    const refused = (error: unknown): never => {
        const ofState = error instanceof CccError && ["state-unreadable","state-newer"].includes(error.code);
        if (error instanceof CccError && !ofState) throw error;
        report(error);
        const {code,message} = failure(error);
        throw new ExtensionError(code,message);
    };

    const bind: LifecyclePorts["bind"] = (extension,version,items,host) => items.map(({kind,id,data,methods}) => {
        const functions = Object.fromEntries(methods.map(method => [method,kind === "triggers"
            ? (settings: unknown, emit: (event: {id: string; data: unknown}) => void, signal: AbortSignal) => lifecycle.watch(extension,id,settings,emit,signal)
            : (...args: unknown[]) => {
                const last = args.at(-1) as AbortSignal | StepContext | undefined;
                const signal = last instanceof AbortSignal ? last : last && typeof last === "object" && (last as StepContext).signal instanceof AbortSignal ? (last as StepContext).signal : undefined;
                // A step sees the settings of its extension. Values of the step itself win.
                const sent = kind === "steps" ? args.map(a => a === last && signal ? {...last,settings:{...lifecycle.settings(extension,version.revision),...(last as StepContext).settings}} : a) : args;
                const write = writes({kind,data},method), answer = host.invoke({kind,id,method,args:sent,signal,timeout:timeouts[method],write});
                // A write that finished without an answer is done. Whoever reads its result must not take it for a failure.
                // A merge request has no such default: its address is the result.
                return write && kind !== "repositoryProviders" ? answer.then(value => value && typeof value === "object" ? value : {}) : answer;
            }]));
        return {kind,id:extension + "/" + id,value:{...data,...functions,id:extension + "/" + id,extension:{id:extension,version:version.manifest.version,revision:version.revision}}};
    });
    const folders = folderWatches(id => void renew(id,true).catch(() => undefined /* recorded as its problem */),
        // Reading it says what is wrong, for example that the folder is gone.
        id => void renew(id,true).catch(() => undefined));
    const lifecycle: Lifecycle = createLifecycle({
        store:stateStore(),secrets,copies,parse,bind,report,foreseen,now:Date.now,
        open(id,version,settings,hostEvents) {
            const {revision,manifest} = version;
            let files: string[] = [];
            return extensionHost({id,data:copies.data(id),version:manifest.version,directory:copies.directory(id,revision),main:manifest.main,settings,limits,launcher:options.launcher,events:hostEvents,
                secrets:() => Object.values(secrets.read(id)),
                async prepare() {
                    await requireHelper("extension");
                    files = (await copies.verify(id,revision)).map(f => f.path); await copies.prepareData(id);
                },
                admit:items => admit(manifest,files,items),
                call:(operation,input) => carryOut(manifest,operation,input).catch(refused),failure,report});
        },
        follow:folders.follow,unfollow:folders.end,
        changed:id => events.publish({type:"extension.changed",data:{extension:id,running:registry.has(id)}}),
    },registry);

    async function read({source}: Installed, signal: AbortSignal) {
        if (source.type === "folder") {
            const {files,omitted} = await readFolder(source.path);
            return {source,files,omitted};
        }
        if (source.type === "git") {
            const {files,omitted,commit} = await readRepository(source.url,source.ref,signal);
            return {source:{...source,commit},files,omitted};
        }
        throw new ExtensionError("unsupported","패키지 파일로 설치했습니다. 새 파일을 선택하세요.");
    }
    const renew = (id: string, automatic = false) => lifecycle.renew(id,read,automatic ? {revision:revisionOf} : undefined);

    const service: ExtensionService = {
        list:kind => registry.list(kind) as Contributed<Contributions[typeof kind]>[],
        get(kind,id,revision) {
            const current = registry.get(kind,id) as Contributed<Contributions[typeof kind]> | undefined;
            if (!revision || !id.includes("/") || current?.extension.revision === revision) return current;
            return lifecycle.pinned(id.split("/")[0],revision).find(r => r.kind === kind && r.id === id)?.value as typeof current;
        },
        registerBuiltin(id,version,contributions) {
            return registry.builtin(id,Object.entries(contributions).flatMap(([kind,items]) => (items as {id?: string; key?: string}[]).map(item => {
                const own = item.id ?? item.key!;
                return {kind,id:own,value:{...item,id:own,extension:{id,version}}};
            })));
        },
        changed:registry.changed,
        hold:lifecycle.hold,release:lifecycle.release,settings:id => lifecycle.settings(id),
    };
    const ended = new AbortController();
    const unsubscribe = events.subscribe(event => {
        // The built-in listeners below hear it also while the state cannot be read.
        try { lifecycle.dispatch(event); } catch (error) { report(error); }
        for (const listener of service.list("sessionListeners")) if (!listener.extension.revision && listener.events.includes(event.type))
            void Promise.resolve().then(() => listener.handle(event,ended.signal)).catch(report);
    });
    return {service,registry,lifecycle,renew,carryOut,
        async stop() { unsubscribe(); ended.abort(); await lifecycle.stop(); }};
}
export type Extensions = ReturnType<typeof createExtensions>;
