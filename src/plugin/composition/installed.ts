import { join } from "node:path";
import { type Contributed, type Contributions, type StepContext } from "@ccc/plugin-sdk";
import { foreseen } from "../../failure/adapters/incidents.js";
import { CccError } from "../../failure/domain/index.js";
import { requireHelper } from "../../system/adapters/helpers.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { ContributionService } from "../../server/presentation/services.js";
import { foldersOfContainers } from "../../container/adapters/folders-of-containers.js";
import { beginContainerFolders, hadContainer, recordEarlierContainers, touch } from "../../container-folders.js";
import { rememberedFolders } from "../../folder-access.js";
import { listProfiles } from "../../profile.js";
import { featureDirectory } from "../../server/adapters/json-store.js";
import { copies, readCopy, readFolder, revisionOf } from "../adapters/copies.js";
import { coreOperations } from "../adapters/core-operations.js";
import { folderWatches } from "../adapters/folder-watch.js";
import { readRepository } from "../adapters/git-source.js";
import { emptyHost, pluginHost } from "../adapters/host.js";
import { defaultLimits, type Launcher, type Limits } from "../adapters/process.js";
import { placeSkills, removeSkills, type CliPlace } from "../adapters/skill-copies.js";
import { readYaml } from "../adapters/yaml.js";
import { endLeftovers, noteProgram } from "../adapters/leftovers.js";
import { secretStore, stateStore } from "../adapters/state.js";
import { createLifecycle, createRegistry, problemOf, type Lifecycle } from "../application/index.js";
import { admit, checkApi, describeSkill, PluginError, parsePlugin, settingValues, versionOf, writes, type Installed, type SkillEntry, type State, type Version } from "../domain/index.js";
import type { LifecyclePorts, Registration } from "../ports/index.js";
import { shippedNow } from "./kit.js";
import { createServers, type Enabled } from "./servers.js";

export interface PluginOptions {
    launcher?: Launcher;
    limits?: Partial<Limits>;
    /** Whom a project belongs to. */
    space?(project: string): string;
    /** The folders in which containers of the time before can write. Undefined: the engine does not answer. */
    earlierFolders?(): Promise<string[] | undefined>;
}
const minute = 60000;
const timeouts: Record<string,number> = {execute:30 * minute,run:5 * minute,preview:minute,reconcile:minute,createMergeRequest:minute};

export function createInstalled(context: Pick<FeatureContext,"projects" | "sessions" | "services" | "events" | "report">, {launcher,space = () => "personal",earlierFolders = foldersOfContainers,...options}: PluginOptions = {}) {
    const {events,report} = context;
    const registry = createRegistry(report), secrets = secretStore(), carryOut = coreOperations(context,(...call) => servers.call(...call));
    const limits = {...defaultLimits,...options.limits};

    const failure = (error: unknown) => problemOf(error,foreseen);
    /** A plugin hears about an error in CCC only what its card would show. The state of CCC is no business of a plugin,
     *  and the original message names the file. */
    const refused = (error: unknown): never => {
        const ofState = error instanceof CccError && ["state-unreadable","state-newer"].includes(error.code);
        if (error instanceof CccError && !ofState) throw error;
        report(error);
        const {code,message} = failure(error);
        throw new PluginError(code,message);
    };

    const listed = (plugin: string, {manifest,revision}: Version, kind: string, id: string, value: object): Registration =>
        ({kind,id:plugin + "/" + id,value:{...value,id:plugin + "/" + id,plugin:{id:plugin,version:manifest.version,revision}}});
    /** Rules and connections ask what the settings mean, so the declared ones are listed next to what the plugin registered. */
    const bind: LifecyclePorts["bind"] = (plugin,version,items,host) => [...version.manifest.settings.map(s => listed(plugin,version,"settings",s.key,s)),...items.map(({kind,id,data,methods}) => {
        const functions = Object.fromEntries(methods.map(method => [method,method === "watch"
            ? (settings: unknown, emit: (event: {id: string; data: unknown; at?: number}) => void, signal: AbortSignal) => lifecycle.watch(plugin,id,settings,emit,signal)
            : (...args: unknown[]) => {
                const last = args.at(-1) as AbortSignal | StepContext | undefined;
                const signal = last instanceof AbortSignal ? last : last && typeof last === "object" && (last as StepContext).signal instanceof AbortSignal ? (last as StepContext).signal : undefined;
                // A step sees the settings of its plugin. Values of the step itself win.
                const sent = kind === "steps" ? args.map(a => a === last && signal ? {...last,settings:{...lifecycle.settings(plugin,version.revision),...(last as StepContext).settings}} : a) : args;
                const write = writes({kind,data},method), answer = host.invoke({kind,id,method,args:sent,signal,timeout:timeouts[method],write});
                // A write that finished without an answer is done. Whoever reads its result must not take it for a failure.
                // A merge request has no such default: its address is the result.
                return write && kind !== "repositoryProviders" ? answer.then(value => value && typeof value === "object" ? value : {}) : answer;
            }]));
        return listed(plugin,version,kind,id,{...data,...functions});
    })];
    /** Everything of a version leaves with its copy. */
    const stored: LifecyclePorts["copies"] = {save:(...version) => copies.save(...version),async remove(id,revision) {
        await removeSkills(id,revision === undefined ? await copies.revisions(id) : [revision],listProfiles());
        await copies.remove(id,revision);
    }};
    /** Before anything of a version runs. A later CCC may no longer offer what the plugin was made for. */
    async function verified(id: string, revision: string) {
        const files = await copies.verify(id,revision);
        checkApi(files);
        return files;
    }
    /** `state`: read once for all plugins, because every request of a session asks for them. */
    function enabledOne(id: string, state: State = lifecycle.view()): Enabled | undefined {
        const installed = state.plugins.find(e => e.id === id), version = installed?.enabled && registry.has(id) ? versionOf(installed,installed.active) : undefined;
        if (!version) return undefined;
        const {revision,manifest:plugin} = version, wanted = plugin.settings.filter(s => s.env);
        const values = wanted.length ? settingValues(wanted,state.settings[id] ?? {},wanted.some(s => s.type === "secret") ? secrets.read(id) : {}) : {};
        return {plugin,revision,root:copies.directory(id,revision),verify:() => verified(id,revision),secrets:() => Object.values(secrets.read(id)),
            env:Object.fromEntries(plugin.settings.flatMap(({key,env}) => env && values[key] !== undefined ? [[env,String(values[key])]] : []))};
    }
    /** The plugins that are on in a project. */
    const enabled = (project?: string) => {
        const state = lifecycle.view();
        return state.plugins.filter(e => e.projects === "all" || project !== undefined && e.projects.includes(project)).flatMap(e => enabledOne(e.id,state) ?? []);
    };
    const servers = createServers({enabled,space,data:() => join(featureDirectory("plugins"),"data"),ready:endLeftovers().catch(report),started:pid => noteProgram(pid,report),report,
        changed:(plugin,uri) => events.publish({type:"plugin.state",data:{plugin,uri}}),
        failed:(plugin,revision,error) => lifecycle.failed(plugin,revision,error)});
    const folders = folderWatches(id => void renew(id,true).catch(() => undefined /* recorded as its problem, for example that the folder is gone */));
    // A plugin that is connected from now on needs no guess about the time before.
    try { beginContainerFolders(); } catch (error) { report(error); }
    /** The containers of the time before are asked once. An engine that is silent is not asked again for every change of a file. */
    let asking: {at: number; done: Promise<boolean>} | undefined;
    const earlier = () => {
        if (!asking || Date.now() - asking.at > minute / 2) asking = {at:Date.now(),done:recordEarlierContainers(earlierFolders)};
        return asking.done;
    };
    async function contained(path: string, from: number) {
        try {
            const asked = await earlier(), known = hadContainer(path,from);
            if (known) return true;
            // Sessions of an earlier version, which wrote nothing down.
            for (const {id,checkouts} of context.projects.list(true)) {
                // The user can also open other folders for the container of a project.
                const near = checkouts.filter(c => touch(c.path,path) || rememberedFolders(c.path).some(f => !f.readonly && touch(f.path,path))).map(c => c.id);
                if (near.length && (await context.sessions.list(id)).sessions.some(({refs}) => "environment" in refs && refs.environment === "docker" && refs.checkouts.some(c => near.includes(c)))) return true;
            }
            return asked ? known : undefined;
        } catch (error) { report(error); return undefined; }
    }
    const lifecycle: Lifecycle = createLifecycle({
        store:stateStore(),secrets,copies:stored,parse:files => parsePlugin(files,process.platform),bind,report,foreseen,now:Date.now,restart:limits.restart,later:(ms,run) => { setTimeout(run,ms).unref(); },
        open(id,version,settings,hostEvents) {
            const {revision,manifest} = version, {main} = manifest;
            // Skills, servers and views need no process of CCC. Their copy is checked all the same.
            if (main === undefined) return emptyHost(async () => { await verified(id,revision); });
            return pluginHost({id,data:copies.data(id),version:manifest.version,directory:copies.directory(id,revision),main,definitions:manifest.settings,settings,limits,launcher,events:hostEvents,
                secrets:() => Object.values(secrets.read(id)),
                async prepare() {
                    await requireHelper("plugin");
                    await verified(id,revision);
                    await copies.prepareData(id);
                },
                admit:items => admit(manifest,items),
                call:(operation,input) => carryOut(manifest,operation,input).catch(refused),failure,report});
        },
        async settle(id) {
            const state = lifecycle.view();
            await servers.settle(id,enabledOne(id,state),state.plugins.find(e => e.id === id)?.projects);
        },
        follow:folders.follow,located:shippedNow,contained,unfollow:folders.end,
        changed:id => events.publish({type:"plugin.changed",data:{plugin:id,running:registry.has(id)}}),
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
        throw new PluginError("unsupported","패키지 파일로 설치했습니다. 새 파일을 선택하세요.");
    }
    const renew = (id: string, automatic = false) => lifecycle.renew(id,read,automatic ? {revision:revisionOf} : undefined);

    const service: ContributionService = {
        list:kind => registry.list(kind) as Contributed<Contributions[typeof kind]>[],
        get(kind,id,revision) {
            const current = registry.get(kind,id) as Contributed<Contributions[typeof kind]> | undefined;
            if (!revision || !id.includes("/") || current?.plugin.revision === revision) return current;
            return lifecycle.pinned(id.split("/")[0],revision).find(r => r.kind === kind && r.id === id)?.value as typeof current;
        },
        registerBuiltin(id,version,contributions) {
            return registry.builtin(id,Object.entries(contributions).flatMap(([kind,items]) => (items as {id?: string; key?: string}[]).map(item => {
                const own = item.id ?? item.key!;
                return {kind,id:own,value:{...item,id:own,plugin:{id,version}}};
            })));
        },
        changed:registry.changed,
        hold:lifecycle.hold,release:lifecycle.release,settings:id => lifecycle.settings(id),
    };
    const lookAround = () => void lifecycle.lookAround().catch(report);
    const ended = new AbortController();
    const unsubscribe = events.subscribe(event => {
        // The built-in listeners below hear it also while the state cannot be read.
        try { lifecycle.dispatch(event); } catch (error) { report(error); }
        if (event.type === "session.started" || event.type === "environment.chosen") lookAround();
        for (const listener of service.list("sessionListeners")) if (!listener.plugin.revision && listener.events.includes(event.type))
            void Promise.resolve().then(() => listener.handle(event,ended.signal)).catch(report);
    });
    return {service,registry,lifecycle,lookAround,renew,servers,enabled,enabledOne,
        /** Every skill of the plugins that are on in this project. One that cannot be read is left out, and the card says why. */
        async skillList(project?: string): Promise<SkillEntry[]> {
            const found: SkillEntry[] = [];
            for (const {plugin,revision} of enabled(project)) for (const skill of plugin.skills) try {
                found.push(describeSkill(plugin.name,skill,await readCopy(plugin.name,revision,"skills/" + skill + "/SKILL.md"),readYaml));
            } catch (error) { lifecycle.failed(plugin.name,revision,error); }
            return found;
        },
        /** Hands the skills of this project to a CLI that is about to start, and keeps their files until the session ends. */
        async skills(project: string, session: string, place: CliPlace): Promise<string[]> {
            const names: string[] = [];
            for (const {plugin,revision} of enabled(project)) if (plugin.skills.length) try {
                names.push(await placeSkills(place,plugin,revision,await verified(plugin.name,revision)));
                lifecycle.hold("session:" + session,plugin.name,revision);
            } catch (error) { lifecycle.failed(plugin.name,revision,error); } // The session starts without them. The card says why.
            return names;
        },
        async stop() {
            unsubscribe();
            ended.abort();
            await Promise.all([lifecycle.stop(),servers.stop()]);
        }};
}
export type InstalledPlugins = ReturnType<typeof createInstalled>;
