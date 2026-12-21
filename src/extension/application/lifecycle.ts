import { addedPermissions, checkSetting, confirmed, disposable, ExtensionError, needsReview, versionOf,
    type Installed, type SettingDefinition, type Source, type SourceFile, type State, type Version } from "../domain/index.js";
import type { Host } from "../ports/host.js";
import type { LifecyclePorts, Values } from "../ports/lifecycle.js";
import type { Registry } from "./registry.js";

interface Watch { trigger: string; settings: unknown; emit(event: {id: string; data: unknown}): void; detach?: () => void }
export interface Fact { type: string; project?: string; session?: string; data?: object }
const messageOf = (error: unknown) => error instanceof ExtensionError ? error : new ExtensionError((error as {code?: string}).code ?? "failed",(error as Error)?.message ?? String(error));

/** Install, load, replace, turn off and remove. One change at a time per extension.
 *  A new version becomes active only after its process registered everything. */
export function createLifecycle(ports: LifecyclePorts, registry: Registry) {
    const {store,copies} = ports;
    const hosts = new Map<string,Map<string,Host>>();
    const chains = new Map<string,Promise<unknown>>();
    const watches = new Map<string,Set<Watch>>();
    /** Newest folder content that was looked at, so an unchanged folder does not ask again. */
    const seen = new Map<string,string>();
    let ended = false;

    function serial<T>(extension: string, work: () => Promise<T>): Promise<T> {
        const task = (chains.get(extension) ?? Promise.resolve()).catch(() => undefined).then(() => {
            if (ended) throw new ExtensionError("closing","CCC 서버가 종료되는 중입니다.");
            return work();
        });
        chains.set(extension,task);
        return task;
    }
    const find = (id: string) => store.read().extensions.find(e => e.id === id);
    function need(id: string): Installed {
        return find(id) ?? (() => { throw new ExtensionError("not-found","설치되지 않은 Extension입니다. 목록을 새로고침하세요."); })();
    }
    function needVersion(extension: Installed, revision: string): Version {
        return versionOf(extension,revision) ?? (() => { throw new ExtensionError("not-found","이 버전의 사본이 없습니다. 목록을 새로고침하세요."); })();
    }
    const change = (id: string, edit: (extension: Installed, state: State) => void) => {
        store.update(state => { const extension = state.extensions.find(e => e.id === id); if (extension) edit(extension,state); });
        ports.changed(id);
    };
    const problem = (id: string, error: unknown, revision?: string) => {
        const {code,message} = messageOf(error);
        change(id,e => { e.problem = {code,message,at:ports.now(),...(revision ? {revision} : {})}; });
    };

    // Settings of external and built-in extensions follow the same rules.
    function definitions(id: string): SettingDefinition[] {
        const external = find(id);
        const version = external && (versionOf(external,external.active) ?? confirmed(external));
        return external ? (version?.contributions ?? []).filter(c => c.kind === "settings").map(c => c.data as unknown as SettingDefinition)
            : registry.of(id).filter(r => r.kind === "settings").map(r => r.value as SettingDefinition);
    }
    function settings(id: string): Record<string,unknown> {
        const defaults = Object.fromEntries(definitions(id).filter(d => d.type !== "secret" && d.default !== undefined).map(d => [d.key,d.default]));
        return {...defaults,...store.read().settings[id],...ports.secrets.read(id)};
    }

    function hostOf(id: string, version: Version): Host {
        const own = hosts.get(id) ?? new Map<string,Host>();
        hosts.set(id,own);
        const existing = own.get(version.revision);
        if (existing) return existing;
        const {revision} = version;
        const isActive = () => own.get(revision) === host && registry.has(id) && find(id)?.active === revision;
        const host = ports.open(id,version,settings(id),{
            contributions(items) {
                if (!isActive()) return;
                try { registry.replace(id,ports.bind(id,version,items,host)); }
                catch (error) { return problem(id,error,revision); }
                change(id,e => { const saved = versionOf(e,revision); if (saved) saved.contributions = items; });
            },
            problem(code,message) { if (own.get(revision) === host) problem(id,new ExtensionError(code,message),revision); },
            gaveUp(code,message) {
                if (!isActive()) return;
                registry.remove(id);
                problem(id,new ExtensionError(code,message),revision);
            },
            idle:() => void retire(id).catch(ports.report),
        });
        own.set(revision,host);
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
        const {extensions,holds} = store.read();
        const active = extensions.find(e => e.id === id)?.active;
        const held = holds.filter(h => h.extension === id).map(h => h.revision);
        await Promise.all([...hosts.get(id) ?? []].map(async ([revision,host]) => {
            if (revision !== active && !held.includes(revision) && host.idle()) await drop(id,revision);
        }));
    }
    async function prune(id: string) {
        const {holds} = store.read(), extension = find(id);
        if (!extension) return;
        const old = disposable(extension,[...holds.filter(h => h.extension === id).map(h => h.revision),...hosts.get(id)?.keys() ?? []]);
        if (!old.length) return;
        store.update(state => { const e = state.extensions.find(e => e.id === id); if (e) e.versions = e.versions.filter(v => !old.includes(v.revision)); });
        for (const revision of old) await copies.remove(id,revision);
    }
    function attach(id: string, host: Host, items: {kind: string; id: string}[]) {
        for (const watch of watches.get(id) ?? []) {
            watch.detach?.();
            watch.detach = items.some(i => i.kind === "triggers" && i.id === watch.trigger) ? host.watch(watch.trigger,watch.settings,watch.emit) : undefined;
        }
    }
    async function load(id: string, revision: string) {
        const extension = need(id), version = needVersion(extension,revision), previous = extension.active;
        const replaced = registry.has(id);
        let host: Host | undefined;
        try {
            host = hostOf(id,version);
            const items = await host.start();
            registry.replace(id,ports.bind(id,version,items,host));
            attach(id,host,items);
            host.resident(true);
            change(id,e => {
                const saved = versionOf(e,revision)!;
                Object.assign(saved,{contributions:items,ran:true});
                Object.assign(e,{active:revision,enabled:true});
                if (e.waiting === revision) delete e.waiting;
                delete e.problem;
            });
            // Settings the new version declares for the first time now have defaults.
            host.configure(settings(id));
        } catch (error) {
            if (host && !(replaced && previous === revision)) await drop(id,revision);
            // A failing first version has nothing behind it. A failing later one leaves the earlier one untouched.
            if (previous === revision) { registry.remove(id); await drop(id,revision); }
            problem(id,error,revision);
            throw messageOf(error);
        }
        if (previous && previous !== revision) hosts.get(id)?.get(previous)?.resident(false);
        await retire(id);
        await prune(id);
    }
    /** Stores a candidate. Runs it only if the user already agreed to everything it asks for. */
    async function offer(source: Source, files: SourceFile[], expected?: string) {
        const manifest = ports.parse(files), {id} = manifest;
        if (expected !== undefined && expected !== id) throw new ExtensionError("id-changed","Extension ID가 " + expected + "에서 " + id + "로 바뀌었습니다. 제거한 뒤 다시 연결하세요.");
        const task = async () => {
            const existing = find(id);
            if (!existing && registry.has(id)) throw new ExtensionError("duplicate","기본 기능이 사용하는 ID입니다: " + id);
            const same = !existing || existing.source.type === source.type && (source.type === "file"
                || (source.type === "folder" ? source.path === (existing.source as {path: string}).path : source.url === (existing.source as {url: string}).url));
            if (!same) throw new ExtensionError("duplicate","같은 ID의 Extension이 다른 위치에서 설치되어 있습니다. 먼저 제거하세요: " + id);
            const revision = await copies.save(id,files);
            seen.set(id,revision);
            store.update(state => {
                let e = state.extensions.find(e => e.id === id);
                if (!e) state.extensions.push(e = {id,source,enabled:true,follow:true,versions:[]});
                e.source = source;
                e.follow = true;
                const saved = versionOf(e,revision);
                if (saved) saved.at = ports.now();
                else e.versions.push({revision,manifest,at:ports.now(),approved:false,ran:false,contributions:[]});
            });
            const extension = need(id), version = needVersion(extension,revision);
            if (extension.active === revision && extension.enabled && registry.has(id)) {
                change(id,e => { delete e.waiting; delete e.problem; });
            } else if (!extension.enabled || (!version.approved && needsReview(extension,manifest))) {
                change(id,e => { e.waiting = revision; });
            } else {
                change(id,e => { versionOf(e,revision)!.approved = true; delete e.waiting; });
                await load(id,revision);
            }
            await prune(id);
            follow(id);
            return {extension:id,revision};
        };
        return expected === undefined ? serial(id,task) : task();
    }
    function follow(id: string) {
        const extension = find(id);
        ports.follow(id,extension?.enabled && extension.follow && extension.source.type === "folder" ? extension.source.path : undefined);
    }
    async function quiet(id: string) {
        ports.follow(id,undefined);
        for (const watch of watches.get(id) ?? []) watch.detach?.();
        watches.delete(id);
        registry.remove(id);
        const all = [...hosts.get(id)?.keys() ?? []];
        await Promise.all(all.map(revision => drop(id,revision)));
        hosts.delete(id);
    }

    return {
        definitions,settings,need,
        offer:(source: Source, files: SourceFile[]) => offer(source,files),
        /** Reads the source again. `automatic` ignores content that was already looked at. */
        renew:(id: string, read: (extension: Installed) => Promise<{source: Source; files: SourceFile[]}>, automatic?: {revision(files: SourceFile[]): string}) => serial(id,async () => {
            const extension = need(id);
            if (automatic && !(extension.enabled && extension.follow)) return;
            if (!extension.enabled) throw new ExtensionError("disabled","먼저 Extension을 켜세요.");
            try {
                const {source,files} = await read(extension);
                if (automatic) {
                    const revision = automatic.revision(files);
                    if (seen.get(id) === revision || (!seen.has(id) && extension.active === revision)) return void seen.set(id,revision);
                    seen.set(id,revision);
                }
                await offer(source,files,id);
            } catch (error) {
                // Loading problems are already recorded with their version.
                const now = find(id);
                if (now?.problem?.message !== messageOf(error).message && !(automatic && now?.problem && !registry.has(id))) problem(id,error);
                throw messageOf(error);
            }
        }),
        /** The page repeats what it showed, so nobody confirms a list that changed meanwhile. */
        approve:(id: string, revision: string, shown: string[]) => serial(id,async () => {
            const extension = need(id), version = needVersion(extension,revision), {permissions} = version.manifest;
            if (extension.waiting !== revision || shown.length !== permissions.length || permissions.some(p => !shown.includes(p)))
                throw new ExtensionError("changed","확인하는 동안 새 버전이 도착했습니다. 권한을 다시 확인하세요.");
            change(id,e => { versionOf(e,revision)!.approved = true; delete e.waiting; e.enabled = true; });
            follow(id);
            await load(id,revision);
        }),
        decline:(id: string, revision: string) => serial(id,async () => {
            if (need(id).waiting !== revision) throw new ExtensionError("changed","확인할 버전이 바뀌었습니다. 목록을 새로고침하세요.");
            change(id,e => { delete e.waiting; });
        }),
        enable:(id: string, enabled: boolean) => serial(id,async () => {
            const extension = need(id);
            if (!enabled) {
                change(id,(e,state) => {
                    e.enabled = false;
                    // A session keeps running. Only this extension stops hearing about it.
                    state.holds = state.holds.filter(h => h.extension !== id || !h.holder.startsWith("session:"));
                });
                await quiet(id);
                return ports.changed(id);
            }
            const revision = extension.active ?? confirmed(extension)?.revision;
            change(id,e => { e.enabled = true; });
            follow(id);
            if (revision) await load(id,revision);
        }),
        /** Stays on this version until the user reads the source again. */
        restore:(id: string, revision: string) => serial(id,async () => {
            const extension = need(id), version = needVersion(extension,revision);
            if (!version.approved) {
                change(id,e => { e.waiting = revision; });
                throw new ExtensionError("permission-review","이 버전의 권한을 먼저 확인하세요.");
            }
            await load(id,revision);
            change(id,e => { e.follow = false; });
            follow(id);
        }),
        remove:(id: string) => serial(id,async () => {
            need(id);
            await quiet(id);
            store.update(state => {
                state.extensions = state.extensions.filter(e => e.id !== id);
                state.holds = state.holds.filter(h => h.extension !== id);
                delete state.settings[id];
            });
            ports.secrets.remove(id);
            seen.delete(id);
            await copies.remove(id);
            ports.changed(id);
        }),
        configure(id: string, values: Record<string,unknown>, secrets: Record<string,string | null>) {
            const known = definitions(id);
            const checked: Values = {};
            const definition = (key: string, secret: boolean) => known.find(d => d.key === key && (d.type === "secret") === secret)
                ?? (() => { throw new ExtensionError("setting-invalid","이 버전에 없는 설정입니다: " + key.slice(0,60)); })();
            for (const [key,value] of Object.entries(values)) checked[key] = checkSetting(definition(key,false),value);
            for (const [key,value] of Object.entries(secrets)) { definition(key,true); if (value !== null) checkSetting(definition(key,true),value); }
            if (Object.keys(checked).length) store.update(state => { state.settings[id] = {...state.settings[id],...checked}; });
            if (Object.keys(secrets).length) ports.secrets.update(id,secrets);
            const now = settings(id);
            for (const host of hosts.get(id)?.values() ?? []) host.configure(now);
            ports.changed(id);
        },
        /** Registers from the last known descriptions first, so nothing is missing while processes start. */
        async start(running: (session: string) => boolean) {
            store.update(state => { state.holds = state.holds.filter(h => !h.holder.startsWith("session:") || running(h.holder.slice(8))); });
            const enabled = store.read().extensions.filter(e => e.enabled);
            for (const extension of enabled) {
                const version = versionOf(extension,extension.active);
                if (version) try { registry.replace(extension.id,ports.bind(extension.id,version,version.contributions,hostOf(extension.id,version))); }
                    catch (error) { problem(extension.id,error,version.revision); }
                follow(extension.id);
            }
            await Promise.all(enabled.filter(e => e.active).map(e => serial(e.id,async () => {
                if (find(e.id)?.enabled) await load(e.id,find(e.id)!.active!);
            }).catch(() => undefined /* recorded as its problem */)));
        },
        async stop() {
            ended = true;
            for (const {id} of store.read().extensions) ports.follow(id,undefined);
            await Promise.all([...hosts.values()].flatMap(own => [...own.values()].map(host => host.stop())));
        },
        /** The exact version, for work that began with it. */
        pinned(id: string, revision: string) {
            const extension = find(id), version = extension?.enabled ? versionOf(extension,revision) : undefined;
            return version?.ran ? ports.bind(id,version,version.contributions,hostOf(id,version)) : [];
        },
        hold(holder: string, id: string, revision: string) {
            store.update(state => {
                if (!state.extensions.some(e => e.id === id && versionOf(e,revision))) return;
                const held = state.holds.find(h => h.holder === holder && h.extension === id);
                if (held) held.revision = revision; else state.holds.push({holder,extension:id,revision});
            });
        },
        release(holder: string) {
            const freed = store.update(state => {
                const mine = state.holds.filter(h => h.holder === holder);
                state.holds = state.holds.filter(h => h.holder !== holder);
                return mine.map(h => h.extension);
            });
            for (const id of new Set(freed)) void retire(id).then(() => prune(id)).catch(ports.report);
        },
        /** Lasts across reloads and restarts, and ends when the extension is turned off. */
        watch(id: string, trigger: string, values: unknown, emit: Watch["emit"], signal: AbortSignal) {
            if (signal.aborted) return;
            const watch: Watch = {trigger,settings:values,emit}, own = watches.get(id) ?? new Set();
            watches.set(id,own.add(watch));
            const extension = find(id), version = extension && versionOf(extension,extension.active);
            if (version && registry.has(id)) watch.detach = hostOf(id,version).watch(trigger,values,emit);
            signal.addEventListener("abort",() => { own.delete(watch); watch.detach?.(); },{once:true});
        },
        /** A session hears the version that was active when it started. */
        dispatch(fact: Fact) {
            const {extensions,holds} = store.read(), holder = "session:" + fact.session;
            for (const extension of extensions) {
                const {id} = extension;
                if (!extension.enabled || !registry.has(id)) continue;
                const revision = (fact.session && holds.find(h => h.holder === holder && h.extension === id)?.revision) || extension.active;
                const version = versionOf(extension,revision);
                const listeners = version?.contributions.filter(c => c.kind === "sessionListeners") ?? [];
                if (!version || !listeners.length) continue;
                if (fact.type === "session.started" && fact.session) this.hold(holder,id,version.revision);
                for (const listener of listeners) if ((listener.data.events as string[]).includes(fact.type)) hostOf(id,version).deliver(listener.id,fact);
            }
            if (fact.type === "session.ended" && fact.session && holds.some(h => h.holder === holder)) this.release(holder);
        },
        view:() => store.read(),
        isRunning:(id: string) => registry.has(id),
        hostFor:(id: string, revision: string) => hosts.get(id)?.get(revision),
        added:(extension: Installed, version: Version) => addedPermissions(extension,version.manifest),
    };
}
export type Lifecycle = ReturnType<typeof createLifecycle>;
