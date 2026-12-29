import { CccError } from "../../failure/domain/index.js";
import { added, checkSetting, confirmed, disposable, PluginError, isDoubtfulPath, isLatest, needsReview, settingValues, versionOf,
    type Installed, type SettingDefinition, type Source, type SourceFile, type State, type Version } from "../domain/index.js";
import type { Host, Stored } from "../ports/host.js";
import type { LifecyclePorts, Registration, Values } from "../ports/lifecycle.js";
import type { Registry } from "./registry.js";

/** What was read from a source: its files, and which private ones were left out. */
export interface Content { source: Source; files: SourceFile[]; omitted: string[] }
interface Watch { trigger: string; settings: unknown; emit(event: {id: string; data: unknown; at?: number}): void; detach?: () => void }
export interface Fact { type: string; project?: string; session?: string; data?: object }
const codeOf = (error: unknown) => { const {code} = (error ?? {}) as {code?: unknown}; return typeof code === "string" ? code : ""; };
/** What the request ends with. Whoever reads a source or runs the code of a plugin makes its failures an PluginError there.
 *  Any other exception arose in CCC itself. It passes unchanged, so that `failed` names its cause or gives it a number. */
const failureOf = (error: unknown) => error instanceof CccError && !error.code ? new PluginError("failed",error.message) : error;
/** Failures of CCC itself, for the plugin card. Without the original message, which can hold a path. */
const own: Record<string,string> = {
    disk:"CCC가 자기 파일을 읽거나 쓰지 못했습니다. 남은 공간과 권한을 확인한 뒤 다시 시도하세요.",
    busy:"다른 CCC 프로세스가 아직 상태를 바꾸고 있습니다. 잠시 뒤 다시 시도하세요.",
    "state-unreadable":"CCC가 저장한 상태를 읽을 수 없습니다. 파일은 바꾸지 않았습니다. 플러그인의 잘못이 아닙니다.",
    "state-newer":"더 새로운 CCC가 저장한 상태입니다. CCC를 업데이트하세요.",
    internal:"CCC 내부 오류로 끝내지 못했습니다. 플러그인의 잘못이 아닙니다.",
};
/** The same as the plugin card keeps and shows it. */
export function problemOf(error: unknown, foreseen: LifecyclePorts["foreseen"]): {code: string; message: string} {
    const failure = failureOf(error);
    // The second one is written for this card too.
    if (failure instanceof PluginError || (failure instanceof CccError && failure.code === "restart-needed")) return failure;
    const known = foreseen(error)?.code ?? "";
    const code = Object.hasOwn(own,known) ? known : "internal";
    return {code,message:own[code]};
}
/** Leaves room for the rest of a message to the process, which is limited to 1 MB. */
const settingsLimit = 250000;

/** Install, load, replace, turn off and remove. One change at a time per plugin.
 *  A new version becomes active only after its process registered everything. */
export function createLifecycle(ports: LifecyclePorts, registry: Registry) {
    const {store,copies} = ports;
    const hosts = new Map<string,Map<string,Host>>();
    const chains = new Map<string,Promise<unknown>>();
    const watches = new Map<string,Set<Watch>>();
    /** Whose contributions are registered. Process events ask this and not the store, which may be unreadable. */
    const serving = new Map<string,Host>();
    /** Newest folder content that was looked at, so an unchanged folder does not ask again. */
    const seen = new Map<string,string>();
    /** What a version printed before it failed to start. In memory only, like the output of a running one. */
    const failures = new Map<string,{revision: string; output: string}>();
    /** Reading a source can take minutes. It never blocks turning off, returning or removing. */
    const reads = new Map<string,AbortController>();
    let ended = false;

    function serial<T>(plugin: string, work: () => Promise<T>): Promise<T> {
        const task = (chains.get(plugin) ?? Promise.resolve()).catch(() => undefined).then(() => {
            if (ended) throw new PluginError("closing","CCC 서버가 종료되는 중입니다.");
            return work();
        });
        chains.set(plugin,task);
        return task;
    }
    const find = (id: string) => store.read().plugins.find(e => e.id === id);
    function need(id: string): Installed {
        return find(id) ?? (() => { throw new PluginError("not-found","설치되지 않은 플러그인입니다. 목록을 새로고침하세요."); })();
    }
    function needVersion(plugin: Installed, revision: string): Version {
        return versionOf(plugin,revision) ?? (() => { throw new PluginError("not-found","이 버전의 사본이 없습니다. 목록을 새로고침하세요."); })();
    }
    const change = (id: string, edit: (plugin: Installed, state: State) => void) => {
        store.update(state => { const plugin = state.plugins.find(e => e.id === id); if (plugin) edit(plugin,state); });
        ports.changed(id);
    };
    /** Also called from process events, where an exception would end the server. */
    const safely = (work: () => void) => { try { work(); } catch (error) { ports.report(error); } };
    const problem = (id: string, error: unknown, revision?: string) => safely(() => {
        const {code,message} = problemOf(error,ports.foreseen);
        change(id,e => { e.problem = {code,message,at:ports.now(),...(revision ? {revision} : {})}; });
    });
    const reserved = (id: string) => new PluginError("duplicate","기본 기능이 사용하는 ID입니다: " + id);

    // Settings of external and built-in plugins follow the same rules.
    function definitions(id: string, revision?: string): SettingDefinition[] {
        if (registry.reserved(id)) return registry.ofBuiltin(id).filter(r => r.kind === "settings").map(r => r.value as SettingDefinition);
        const external = find(id);
        // Before the first start: what the user looks at now, so that a token can be there when it begins.
        const version = external && (versionOf(external,revision) ?? versionOf(external,external.active) ?? confirmed(external) ?? versionOf(external,external.waiting));
        return version?.manifest.settings ?? [];
    }
    const stored = (id: string): Stored => ({values:store.read().settings[id] ?? {},secrets:ports.secrets.read(id)});
    function settings(id: string, revision?: string): Record<string,unknown> {
        const {values,secrets} = stored(id);
        return settingValues(definitions(id,revision),values,secrets);
    }
    const register = (id: string, items: Registration[], host: Host) => { registry.replace(id,items); serving.set(id,host); };

    function hostOf(id: string, version: Version): Host {
        const own = hosts.get(id) ?? new Map<string,Host>();
        hosts.set(id,own);
        const existing = own.get(version.revision);
        if (existing) return existing;
        const {revision} = version;
        const isActive = () => own.get(revision) === host && registry.has(id) && serving.get(id) === host;
        const host = ports.open(id,version,stored(id),{
            contributions(items) {
                if (!isActive()) return;
                try { register(id,ports.bind(id,version,items,host),host); }
                catch (error) { return problem(id,error,revision); }
                safely(() => change(id,e => { const saved = versionOf(e,revision); if (saved) saved.contributions = items; }));
            },
            problem(code,message) { if (own.get(revision) === host) problem(id,new PluginError(code,message),revision); },
            gaveUp(code,message) {
                if (!isActive()) return;
                registry.remove(id);
                problem(id,new PluginError(code,message),revision);
            },
            idle:() => void retire(id).catch(ports.report),
        });
        own.set(revision,host);
        // Work that was under way when the server ended. A stopped host starts nothing.
        if (ended) void host.stop().catch(ports.report);
        return host;
    }
    async function drop(id: string, revision: string) {
        const host = hosts.get(id)?.get(revision);
        if (!host) return;
        hosts.get(id)!.delete(revision);
        await host.stop();
    }
    /** Ends processes of earlier versions once no session, held run or open call needs them. */
    async function retire(id: string) {
        const {plugins,holds} = store.read();
        const active = plugins.find(e => e.id === id)?.active;
        const held = holds.filter(h => h.plugin === id).map(h => h.revision);
        await Promise.all([...hosts.get(id) ?? []].map(async ([revision,host]) => {
            if (revision !== active && !held.includes(revision) && host.idle()) await drop(id,revision);
        }));
    }
    async function prune(id: string) {
        const {holds} = store.read(), plugin = find(id);
        if (!plugin) return;
        const old = disposable(plugin,[...holds.filter(h => h.plugin === id).map(h => h.revision),...hosts.get(id)?.keys() ?? []]);
        if (!old.length) return;
        store.update(state => { const e = state.plugins.find(e => e.id === id); if (e) e.versions = e.versions.filter(v => !old.includes(v.revision)); });
        for (const revision of old) await copies.remove(id,revision);
    }
    function detach(id: string) {
        for (const watch of watches.get(id) ?? []) {
            watch.detach?.();
            watch.detach = undefined;
        }
    }
    /** Begins the triggers that do not run. */
    function attach(id: string, host: Host, items: {kind: string; id: string}[]) {
        for (const watch of watches.get(id) ?? []) if (!watch.detach) {
            watch.detach = items.some(i => i.kind === "triggers" && i.id === watch.trigger) ? host.watch(watch.trigger,watch.settings,watch.emit) : undefined;
        }
    }
    async function load(id: string, revision: string) {
        const plugin = need(id), version = needVersion(plugin,revision), previous = plugin.active;
        if (registry.reserved(id)) {
            registry.remove(id);
            problem(id,reserved(id),revision);
            throw reserved(id);
        }
        let host: Host | undefined;
        try {
            host = hostOf(id,version);
            const items = await host.start();
            // Read only now: the earlier version may have changed its list, or ended, during the start.
            const replaced = registry.has(id), earlier = {items:registry.of(id),host:serving.get(id)!};
            register(id,ports.bind(id,version,items,host),host);
            try {
                change(id,e => {
                    const saved = versionOf(e,revision)!;
                    Object.assign(saved,{contributions:items,ran:true});
                    Object.assign(e,{active:revision,enabled:true});
                    if (e.waiting === revision) delete e.waiting;
                    if (previous !== revision) delete e.wanted;
                    delete e.problem;
                });
            } catch (error) {
                // Not recorded as active, so the process ends below. Nothing may stay registered for it.
                if (replaced) register(id,earlier.items,earlier.host); else registry.remove(id);
                throw error;
            }
            failures.delete(id);
            detach(id);
            attach(id,host,items);
            host.resident(true);
        } catch (error) {
            // A failing first version has nothing behind it. A failing later one leaves the earlier one untouched.
            if (previous === revision) registry.remove(id);
            if (host) {
                await drop(id,revision);
                failures.set(id,{revision,output:host.output()});
            }
            problem(id,error,revision);
            if (previous !== revision) safely(() => change(id,e => {
                if (codeOf(error) === "restart-needed") e.wanted = revision;
                else if (e.wanted === revision) delete e.wanted;
            }));
            throw failureOf(error);
        }
        if (previous && previous !== revision) hosts.get(id)?.get(previous)?.resident(false);
        await ports.settle(id);
        await retire(id);
        await prune(id);
    }
    /** Runs what the user confirmed: the active version, and after it one that had to wait for a restart. */
    async function resume(id: string) {
        const plugin = need(id), {active,wanted} = plugin, first = active ?? (wanted ? undefined : confirmed(plugin)?.revision);
        if (first) await load(id,first).catch(error => { if (!wanted) throw error; });
        if (wanted && wanted !== active) await load(id,wanted);
    }
    /** A start can fail for a reason that passes, such as a busy computer. What the user confirmed must not stay off for that.
     *  After the last wait it starts again with the next server, or when the user turns it on. */
    function again(id: string, error: unknown, waits = ports.restart) {
        if (ended || !waits.length || ["restart-needed","duplicate"].includes(codeOf(error))) return;
        ports.later(waits[0],() => {
            if (ended) return;
            void serial(id,async () => {
                // Turned off, removed, or another start came first.
                if (find(id)?.enabled && !registry.has(id)) await resume(id);
            }).catch((failure: unknown) => {
                if (!(failure instanceof CccError)) ports.report(failure);
                again(id,failure,waits.slice(1));
            });
        });
    }
    /** A start that the user or the server asks for. Fails like the first try. */
    const lasting = (id: string, start: Promise<void>) => start.catch((error: unknown) => { again(id,error); throw error; });
    /** The source can be read again. Problems of a certain version stay. */
    const readable = (plugin: Installed) => { if (plugin.problem && !plugin.problem.revision) delete plugin.problem; };
    /** Whether a container can write in the connected folder of this plugin, or could since it was connected. Keeps a yes. */
    async function exposed(id: string): Promise<boolean> {
        const plugin = need(id), {source,contained} = plugin;
        if (source.type !== "folder" || contained) return contained === true;
        // What the user confirmed last was seen, whoever wrote it.
        const found = await ports.contained(source.path,confirmed(plugin)?.at ?? ports.now());
        if (found && find(id)) store.update(state => { const e = state.plugins.find(e => e.id === id); if (e) e.contained = true; });
        return found !== false; // Without an answer the user decides.
    }
    /** Stores a candidate. `needsReview` says whether the user has to see it before it runs. */
    async function offer({source,files,omitted}: Content, expected?: string) {
        const manifest = ports.parse(files), id = manifest.name;
        if (expected !== undefined && expected !== id) throw new PluginError("id-changed","플러그인 ID가 " + expected + "에서 " + id + "로 바뀌었습니다. 제거한 뒤 다시 연결하세요.");
        const task = async () => {
            const existing = find(id);
            if (registry.reserved(id)) throw reserved(id);
            const same = !existing || existing.source.type === source.type && (source.type === "file"
                || (source.type === "folder" ? source.path === (existing.source as {path: string}).path : source.url === (existing.source as {url: string}).url));
            if (!same) throw new PluginError("duplicate","같은 ID의 플러그인이 다른 위치에서 설치되어 있습니다. 먼저 제거하세요: " + id);
            const revision = await copies.save(id,files), doubtful = files.map(f => f.path).filter(isDoubtfulPath);
            seen.set(id,revision);
            store.update(state => {
                let e = state.plugins.find(e => e.id === id);
                if (!e) state.plugins.push(e = {id,source,enabled:true,projects:[],follow:true,versions:[]});
                e.source = source;
                delete e.declined;
                const saved = versionOf(e,revision);
                if (saved) Object.assign(saved,{at:ports.now(),source,omitted,doubtful});
                else e.versions.push({revision,manifest,at:ports.now(),approved:false,ran:false,contributions:[],source,omitted,doubtful});
            });
            const contained = await exposed(id);
            const plugin = need(id), version = needVersion(plugin,revision);
            if (plugin.active === revision && plugin.enabled && registry.has(id)) {
                change(id,e => { e.follow = true; delete e.waiting; delete e.wanted; delete e.problem; });
            } else if (!plugin.enabled || needsReview(plugin,version,contained)) {
                change(id,e => { e.waiting = revision; readable(e); });
            } else {
                change(id,e => { versionOf(e,revision)!.approved = true; delete e.waiting; });
                await load(id,revision);
                if (find(id)?.active === revision) change(id,e => { e.follow = true; });
            }
            await prune(id);
            follow(id);
            return {plugin:id,revision};
        };
        return expected === undefined ? serial(id,task) : task();
    }
    function follow(id: string) {
        const plugin = find(id);
        ports.follow(id,plugin?.enabled && plugin.follow && plugin.source.type === "folder" ? plugin.source.path : undefined);
    }
    const cancelRead = (id: string) => reads.get(id)?.abort(new PluginError("cancelled","플러그인 상태가 바뀌어 새 버전 확인을 중단했습니다."));
    /** The state must already say that it is off, so that nothing opens a process again. */
    async function quiet(id: string) {
        cancelRead(id);
        ports.follow(id,undefined);
        for (const watch of watches.get(id) ?? []) watch.detach?.();
        watches.delete(id);
        registry.remove(id);
        serving.delete(id);
        for (let own; (own = hosts.get(id))?.size;) await Promise.all([...own.keys()].map(revision => drop(id,revision)));
        hosts.delete(id);
        await ports.settle(id);
    }

    return {
        definitions,settings,need,
        offer:(content: Content) => offer(content),
        /** Reads the source again. `automatic` ignores content that was already looked at. */
        renew:(id: string, read: (plugin: Installed, signal: AbortSignal) => Promise<Content>, automatic?: {revision(files: SourceFile[]): string}) => serial("read " + id,async () => {
            const plugin = need(id);
            if (automatic && !(plugin.enabled && plugin.follow)) return;
            if (!plugin.enabled) throw new PluginError("disabled","먼저 플러그인을 켜세요.");
            const reading = new AbortController(), {signal} = reading;
            reads.set(id,reading);
            try {
                const content = await read(plugin,signal).catch((error: unknown) => ({error}));
                await serial(id,async () => {
                    const current = find(id);
                    // The user returned to an earlier version or turned it off while this waited.
                    if (automatic && !(current?.enabled && current.follow)) return;
                    // Another change came first. What was read belongs to the state before it.
                    if (!signal.aborted && JSON.stringify(current?.source) !== JSON.stringify(plugin.source)) cancelRead(id);
                    if (signal.aborted) { if (automatic) return; throw signal.reason as Error; }
                    try {
                        // The same content is looked at again once the source is back.
                        if ("error" in content) { seen.delete(id); throw content.error; }
                        const {files} = content;
                        if (automatic) {
                            const revision = automatic.revision(files), known = seen.get(id);
                            const {active,declined,waiting,wanted,problem} = current!;
                            seen.set(id,revision);
                            // Running already, or not wanted. Whatever else was found in between is gone.
                            if (revision === declined || (revision === active && (known === undefined || known === revision))) {
                                if (waiting || wanted || (problem && !problem.revision)) change(id,e => { delete e.waiting; if (revision === active) delete e.wanted; readable(e); });
                                return;
                            }
                            if (known === revision) return;
                        }
                        await offer(content,id);
                    } catch (error) {
                        // Loading problems are already recorded with their version.
                        const now = find(id);
                        if (now?.problem?.message !== problemOf(error,ports.foreseen).message && !(automatic && now?.problem && !registry.has(id))) problem(id,error);
                        const failure = failureOf(error);
                        // Nobody waits for the answer, so nobody else would tell.
                        if (automatic && !(failure instanceof CccError)) ports.report(error);
                        throw failure;
                    }
                });
            } finally { if (reads.get(id) === reading) reads.delete(id); }
        }),
        /** The page repeats what it showed, so nobody confirms a list that changed meanwhile. */
        approve:(id: string, revision: string, shown: string[], projects?: Installed["projects"]) => serial(id,async () => {
            const plugin = need(id), version = needVersion(plugin,revision), {permissions} = version.manifest;
            if (plugin.waiting !== revision || shown.length !== permissions.length || permissions.some(p => !shown.includes(p)))
                throw new PluginError("changed","확인하는 동안 새 버전이 도착했습니다. 권한을 다시 확인하세요.");
            change(id,e => {
                const saved = versionOf(e,revision)!;
                saved.approved = true;
                if (projects) e.projects = projects;
                delete e.waiting;
                // After a return the user may still take the newest version. Its source is followed again.
                Object.assign(e,{enabled:true,follow:isLatest(e,saved)});
            });
            follow(id);
            await lasting(id,load(id,revision));
        }),
        /** Where skills, servers and views are offered. */
        choose(id: string, projects: Installed["projects"]) {
            need(id);
            change(id,e => { e.projects = projects; });
            void ports.settle(id).catch(ports.report);
        },
        /** Something of this version failed outside of its process. */
        failed:(id: string, revision: string, error: unknown) => problem(id,error,revision),
        decline:(id: string, revision: string) => serial(id,async () => {
            if (need(id).waiting !== revision) throw new PluginError("changed","확인할 버전이 바뀌었습니다. 목록을 새로고침하세요.");
            change(id,e => { delete e.waiting; e.declined = revision; });
        }),
        enable:(id: string, enabled: boolean) => serial(id,async () => {
            need(id);
            if (!enabled) {
                change(id,(e,state) => {
                    e.enabled = false;
                    // A session keeps running. Only this plugin stops hearing about it.
                    state.holds = state.holds.filter(h => h.plugin !== id || !h.holder.startsWith("session:"));
                });
                await quiet(id);
                return ports.changed(id);
            }
            change(id,e => { e.enabled = true; });
            follow(id);
            await lasting(id,resume(id));
        }),
        /** Stays on this version until the user reads the source again. */
        restore:(id: string, revision: string) => serial(id,async () => {
            const plugin = need(id), version = needVersion(plugin,revision);
            if (!version.approved) {
                change(id,e => { e.waiting = revision; });
                throw new PluginError("permission-review","이 버전의 권한을 먼저 확인하세요.");
            }
            cancelRead(id);
            const stay = () => { change(id,e => { e.follow = false; }); follow(id); };
            // The next server carries out a return that has to wait for it. The folder must not undo it.
            await load(id,revision).catch(error => { if (codeOf(error) === "restart-needed") stay(); throw error; });
            stay();
        }),
        remove:(id: string) => serial(id,async () => {
            need(id);
            change(id,e => { e.enabled = false; });
            await quiet(id);
            store.update(state => {
                state.plugins = state.plugins.filter(e => e.id !== id);
                state.holds = state.holds.filter(h => h.plugin !== id);
                if (!registry.reserved(id)) delete state.settings[id];
            });
            if (!registry.reserved(id)) ports.secrets.remove(id);
            seen.delete(id);
            failures.delete(id);
            await copies.remove(id);
            ports.changed(id);
        }),
        configure(id: string, values: Record<string,unknown>, secrets: Record<string,string | null>) {
            const known = definitions(id);
            const checked: Values = {};
            const definition = (key: string, secret: boolean) => known.find(d => d.key === key && (d.type === "secret") === secret)
                ?? (() => { throw new PluginError("setting-invalid","이 버전에 없는 설정입니다: " + key.slice(0,60)); })();
            for (const [key,value] of Object.entries(values)) checked[key] = checkSetting(definition(key,false),value);
            for (const [key,value] of Object.entries(secrets)) { definition(key,true); if (value !== null) checkSetting(definition(key,true),value); }
            const next = stored(id), size = () => JSON.stringify(next).length;
            const secretChange = {...secrets}, dropped = Object.keys(secrets); // An earlier version may have kept the same key as readable text.
            Object.assign(next.values,checked);
            for (const [key,value] of Object.entries(secrets)) if (value === null) delete next.secrets[key]; else next.secrets[key] = value;
            // What only other versions declare is kept for a return to them, and gives way when the space ends.
            if (size() > settingsLimit) {
                const unused = (part: object, secret: boolean) => Object.keys(part).filter(key => !known.some(d => d.key === key && (d.type === "secret") === secret));
                for (const key of unused(next.values,false)) { delete next.values[key]; dropped.push(key); }
                for (const key of unused(next.secrets,true)) { delete next.secrets[key]; secretChange[key] = null; }
            }
            if (size() > settingsLimit) throw new PluginError("setting-invalid","설정 값의 전체 길이가 너무 깁니다. 25만 자까지 저장할 수 있습니다.");
            if (Object.keys(secretChange).length) ports.secrets.update(id,secretChange);
            store.update(state => {
                const own = state.settings[id] = {...state.settings[id],...checked};
                for (const key of dropped) delete own[key];
            });
            // A trigger began with the values of before. It must not get a new secret for an old address.
            detach(id);
            for (const host of hosts.get(id)?.values() ?? []) host.configure(stored(id));
            // Whoever started a trigger ends it now, or begins again with the new values. Any other one goes on.
            ports.changed(id);
            void ports.settle(id).catch(ports.report);
            const host = serving.get(id);
            // Registered as `<plugin>/<trigger>`.
            if (host) attach(id,host,registry.of(id).map(r => ({kind:r.kind,id:r.id.slice(id.length + 1)})));
        },
        /** Something new works in a container. Its session may be gone when a folder is read the next time. */
        async lookAround() {
            for (const {id} of store.read().plugins) if (find(id)) await exposed(id);
        },
        /** Registers from the last known descriptions first, so nothing is missing while processes start. */
        async start(running: (session: string) => boolean) {
            store.update(state => { state.holds = state.holds.filter(h => !h.holder.startsWith("session:") || running(h.holder.slice(8))); });
            for (const {id,source} of store.read().plugins) if (source.type === "folder") {
                const path = ports.located(id,source.path);
                if (path !== source.path) change(id,e => { e.source = {type:"folder",path}; });
            }
            const enabled = store.read().plugins.filter(e => {
                if (e.enabled && registry.reserved(e.id)) problem(e.id,reserved(e.id),e.active);
                return e.enabled && !registry.reserved(e.id);
            });
            for (const plugin of enabled) {
                const version = versionOf(plugin,plugin.active);
                if (version) try { const host = hostOf(plugin.id,version); register(plugin.id,ports.bind(plugin.id,version,version.contributions,host),host); }
                    catch (error) { problem(plugin.id,error,version.revision); }
                follow(plugin.id);
            }
            await Promise.all(enabled.filter(e => e.wanted || confirmed(e)).map(e => serial(e.id,async () => {
                if (find(e.id)?.enabled) await lasting(e.id,resume(e.id));
            }).catch(error => { if (!(error instanceof CccError)) ports.report(error); /* else recorded as its problem */ })));
        },
        /** Asks no store, which may be unreadable: nothing may keep the server or a plugin running. */
        async stop() {
            ended = true;
            ports.unfollow();
            for (const reading of reads.values()) reading.abort(new PluginError("closing","CCC 서버가 종료되는 중입니다."));
            await Promise.all([...hosts.values()].flatMap(own => [...own.values()].map(host => host.stop())));
        },
        /** The exact version, for work that began with it. */
        pinned(id: string, revision: string) {
            const plugin = find(id), version = plugin?.enabled ? versionOf(plugin,revision) : undefined;
            return version?.ran ? ports.bind(id,version,version.contributions,hostOf(id,version)) : [];
        },
        hold(holder: string, id: string, revision: string) {
            store.update(state => {
                if (!state.plugins.some(e => e.id === id && versionOf(e,revision))) return;
                const held = state.holds.find(h => h.holder === holder && h.plugin === id);
                if (held) held.revision = revision; else state.holds.push({holder,plugin:id,revision});
            });
        },
        release(holder: string) {
            const freed = store.update(state => {
                const mine = state.holds.filter(h => h.holder === holder);
                state.holds = state.holds.filter(h => h.holder !== holder);
                return mine.map(h => h.plugin);
            });
            for (const id of new Set(freed)) void retire(id).then(() => prune(id)).catch(ports.report);
        },
        /** Lasts across reloads and restarts, and ends when the plugin is turned off. */
        watch(id: string, trigger: string, values: unknown, emit: Watch["emit"], signal: AbortSignal) {
            if (signal.aborted) return;
            const watch: Watch = {trigger,settings:values,emit:event => safely(() => emit(event))}, own = watches.get(id) ?? new Set();
            watches.set(id,own.add(watch));
            const plugin = find(id), version = plugin && versionOf(plugin,plugin.active);
            if (version && registry.has(id)) watch.detach = hostOf(id,version).watch(trigger,values,watch.emit);
            signal.addEventListener("abort",() => { own.delete(watch); watch.detach?.(); },{once:true});
        },
        /** A session hears the version that was active when it started. */
        dispatch(fact: Fact) {
            const {plugins,holds} = store.read(), holder = "session:" + fact.session;
            for (const plugin of plugins) {
                const {id} = plugin;
                if (!plugin.enabled || !registry.has(id)) continue;
                const revision = (fact.session && holds.find(h => h.holder === holder && h.plugin === id)?.revision) || plugin.active;
                const version = versionOf(plugin,revision);
                const listeners = version?.contributions.filter(c => c.kind === "sessionListeners") ?? [];
                if (!version || !listeners.length) continue;
                if (fact.type === "session.started" && fact.session) this.hold(holder,id,version.revision);
                for (const listener of listeners) if ((listener.data.events as string[]).includes(fact.type)) hostOf(id,version).deliver(listener.id,fact);
            }
            if (fact.type === "session.ended" && fact.session && holds.some(h => h.holder === holder)) this.release(holder);
        },
        view:() => store.read(),
        isRunning:(id: string) => registry.has(id),
        /** Last lines that this version printed, also if it failed to start. */
        output(id: string, revision: string): string {
            const failed = failures.get(id);
            return hosts.get(id)?.get(revision)?.output() ?? (failed?.revision === revision ? failed.output : "");
        },
        added:(plugin: Installed, version: Version) => added(plugin,version.manifest),
    };
}
export type Lifecycle = ReturnType<typeof createLifecycle>;
