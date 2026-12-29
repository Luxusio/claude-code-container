import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { CccError } from "../../failure/domain/index.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { ReviewsOf } from "../../server/presentation/services.js";
import { assignments, createMergeCreation, createRoom, createStarter, follow, type Asker, type Proposal, type WatchState } from "../application/index.js";
import { describeCheckout, hasBranch, mergeTarget } from "../adapters/checkout.js";
import { translated } from "../adapters/errors.js";
import { addedKinds, addedService, commonSecrets, declared, placeValues, readSettings, withValues, type AddedKind } from "../adapters/contributed.js";
import { plain, serviceAddress, type HttpOptions } from "../adapters/http.js";
import { service, type Service } from "../adapters/service.js";
import { trustText } from "../../automation/domain/index.js";
import { recordStore, roomStore, secretStore, settingsStore } from "../adapters/store.js";
import { checkMapping, decide, fieldsOf, hostOf, IntegrationError, isPlugin, issueKey, repairOf, repositoryAt, sameHost, sameRepository, serviceOf,
    type BuiltinKind, type Connection, type Issue, type IssueRecord, type MainSession, type Mapping, type NewMergeRequest, type PreparedCheckout,
    type Repair, type StartPlan, type Watch } from "../domain/index.js";
import type { IssuePage, RecordChange } from "../ports/index.js";

/** What the page gets of a connection. Built field by field: a new field of `Connection` stays inside until somebody adds it here. */
export interface ConnectionView extends Pick<Connection,"id" | "kind" | "name" | "baseUrl" | "place" | "email" | "settings"> {
    /** It can be used. */
    token: boolean;
    /** Names of the stored secrets of a plugin. */
    saved?: string[];
    /** Names of those that are stored for the whole plugin and used here. */
    common?: string[];
    /** It has issues. */
    tracks: boolean;
}
/** What the page gets of an issue. The IDs that make a repetition safe and what only the queue needs stay inside. */
const recordFields = ["id","connection","key","earlier","title","origin","state","at","reason","text","until","url","plan","checkouts","bases","onlyNew","session"] as const;
export type RecordView = Pick<IssueRecord,typeof recordFields[number]> & {main?: MainSession};
export interface IntegrationOptions extends HttpOptions {
    tickMs?: number;
    /** Length of a second between two looks at a service. Shorter in tests. */
    watchUnitMs?: number;
}
const mostReviews = 20;
const shown = 200, missing = "이 저장소의 GitHub 또는 GitLab 연결이 없습니다.";
/** The host tells why a connection that exists was not found, for example an alias in the settings of SSH. */
const missingFor = (host: string | undefined) => host === undefined ? missing : missing + " 원격 주소의 서버 이름은 " + plain(host,100) + "입니다. 연결의 주소와 같아야 합니다.";

/** What is watched. The page names a connection by its ID, a rule also by its name or not at all. */
export interface IssueWatch { connection(): Connection; /** In the language of the service. */ query: string | ((at: Connection) => string); everySeconds: number }

/** Connects trackers, mapping and the services of this server. Idle until the user configures something. */
export function createIntegration(context: FeatureContext, options: IntegrationOptions = {}) {
    const {projects,sessions,services,events,operations,report} = context;
    const settings = settingsStore(), records = recordStore(), secrets = secretStore();
    const ending = new AbortController();
    /** Everything that uses a connection as it is now. Ends when its address or token changes. */
    const lives = new Map<string,AbortController>(), cache = new Map<string,{of: string; service: Service}>();
    function life(id: string) {
        const known = lives.get(id) ?? new AbortController();
        lives.set(id,known);
        return known.signal;
    }
    /** Ends with the next change of any connection. */
    let unchanged = new AbortController();
    /** Also wakes the watches of this connection and those without one, so a new token or connection is used at once. */
    function renew(id: string) {
        cache.delete(id);
        lives.get(id)?.abort();
        lives.delete(id);
        unchanged.abort();
        unchanged = new AbortController();
    }
    const pause = (milliseconds: number, signal: AbortSignal) => delay(milliseconds,undefined,{signal,ref:false}).then(() => undefined,() => undefined);
    const unit = options.watchUnitMs ?? 1000;
    /** Before the next look for a merge request whose creation had no answer. */
    const beforeLook = (signal?: AbortSignal) => (milliseconds: number) =>
        signal ? pause(milliseconds * unit / 1000,signal) : delay(milliseconds * unit / 1000);

    function connection(id: string) {
        const found = settings.read().connections.find(c => c.id === id);
        if (!found) throw new IntegrationError("not-configured","연결이 없습니다. 연동 설정에서 확인하세요.");
        return found;
    }
    const turnedOff = (c: Connection) => new IntegrationError("not-configured",c.name + " 연결의 플러그인이 꺼져 있습니다. 설정의 플러그인에서 확인하세요.");
    const noToken = (c: Connection) => new IntegrationError("not-configured",c.name + "의 토큰을 저장하세요.");
    const added = (c: Connection) => addedKinds(services.contributions).find(k => k.kind === c.kind);
    /** A connection whose plugin is turned off keeps its place, so nothing silently uses another one. */
    const tracks = (c: Connection) => { const kind = isPlugin(c.kind) ? added(c) : undefined; return !kind || kind.tracker !== undefined; };
    const hosts = (c: Connection) => isPlugin(c.kind) ? added(c)?.provider !== undefined : !c.kind.startsWith("jira");
    /** Plugins and rules name a connection by name or ID. One alone needs no name. */
    function choose(name: unknown, fit: (c: Connection) => boolean) {
        const all = settings.read().connections.filter(fit);
        const wanted = typeof name === "string" ? name.trim() : "";
        const found = wanted ? all.filter(c => c.id === wanted || c.name === wanted) : all;
        if (wanted && !found.length && all.length) throw new IntegrationError("not-configured","고른 연결이 없습니다. 지웠거나 이름을 바꿨을 수 있습니다. 다른 연결을 고르세요.");
        if (found.length !== 1) throw new IntegrationError("not-configured",all.length ? "사용할 연결의 이름을 지정하세요." : "연동 설정에서 먼저 연결하세요.");
        return found[0];
    }
    function open(c: Connection): Service {
        if (isPlugin(c.kind)) return addedService(c,{kind:() => added(c),shared:id => services.contributions?.settings(id) ?? {},secrets:() => ownSecrets(c)},{...options,signal:life(c.id)});
        // Whoever still holds the connection as it was before a change must not decide what the others get.
        const known = cache.get(c.id), of = JSON.stringify(c);
        if (known?.of === of) return known.service;
        const made = service(c as Connection & {kind: BuiltinKind},() => {
            const token = secrets.read(c);
            if (!token) throw noToken(c);
            return token;
        },{...options,signal:life(c.id)});
        cache.set(c.id,{of,service:made});
        return made;
    }
    /** A plugin may ask for several secrets. They are kept as one value. */
    const ownSecrets = (c: Connection) => JSON.parse(secrets.read(c) ?? "{}") as Record<string,string>;
    const wanted = (c: string, mapping = settings.read().mapping) => { const {solutionField,cycleField} = fieldsOf(mapping,c); return [solutionField,cycleField]; };
    const changed = () => events.publish({type:"integration.changed"});
    /** The only place that builds what the page gets of a connection. */
    function shownConnection(c: Connection): ConnectionView {
        const {id,kind,name,baseUrl,place,email,settings} = c;
        if (!isPlugin(kind)) return {id,kind,name,baseUrl,...(email === undefined ? {} : {email}),token:secrets.has(c),tracks:true};
        const own = added(c);
        return {id,kind,name,baseUrl,...(place === undefined ? {} : {place}),settings,
            token:own !== undefined,saved:Object.keys(ownSecrets(c)),common:own ? commonSecrets(c,own,services.contributions?.settings(own.plugin) ?? {}) : [],tracks:tracks(c)};
    }

    async function repositories(project: string): Promise<{fork: boolean; repositories: {id: string; name: string; checkouts: string[]}[]}> {
        if (services.repositories) return {fork:true,repositories:services.repositories.list(project)};
        const found = projects.list(true).find(p => p.id === project);
        return {fork:false,repositories:(found?.checkouts ?? []).map(c => ({id:c.id,name:basename(c.path),checkouts:[c.id]}))};
    }
    const folder = (project: string, checkout: string) => projects.resolve(project,checkout).cwd;
    async function prepare(requestId: string, plan: StartPlan, branch: string, existing: string[]): Promise<PreparedCheckout[]> {
        const bases = new Map(plan.repositories.map(r => [r.repository,r.base]));
        const finished = ({repository,checkout,branch}: PreparedCheckout) => {
            const base = bases.get(repository);
            return (base === undefined ? Promise.resolve(undefined) : mergeTarget(folder(plan.project,checkout),base))
                .then(target => ({repository,checkout,...(branch ? {branch} : {}),...(target ? {base:target} : {})}));
        };
        if (services.repositories) {
            // A shared folder keeps its own branch. There the base only says where the work goes back to.
            const {checkouts} = await services.repositories.prepare({requestId,project:plan.project,repositories:plan.repositories.map(({repository,mode,base}) =>
                mode === "shared" ? {repository,mode} : {repository,mode,branch,...(base === undefined || existing.includes(repository) ? {} : {base})})});
            return Promise.all(checkouts.map(finished));
        }
        const connected = (await repositories(plan.project)).repositories;
        return Promise.all(plan.repositories.map(({repository}) => {
            if (!connected.some(c => c.id === repository)) throw new CccError("unknown-repository","Unknown repository.");
            return finished({repository,checkout:repository});
        }));
    }
    const needsUser = (r: IssueRecord | undefined) => r?.state === "failed" || r?.reason === "mapping" || r?.reason === "copy" || r?.reason === "unconfirmed";
    /** What the user was told last. A new attempt with the same result is no news. */
    const told = new Map<string,string>(), notReady = new Map<string,Set<string>>();
    /** What an issue waited for before it was tried. Runs that wait for it still say so. */
    const waited = new Map<string,string>(), waits = (r: IssueRecord | undefined) => r?.state === "waiting" || r?.state === "starting" && r.reason !== undefined;
    const said = (r: IssueRecord) => JSON.stringify([r.state,r.reason,r.text]);
    const repairKey = (c: string, repair: Repair) => "integration:connection:" + c + ":" + repair;
    /** Issues that wait for the same connection, or for the same thing in a project, share a notice. An automation tells about the account and connection of its own issues itself. */
    function shared(r: IssueRecord | undefined) {
        const own = r?.origin === "manual" || r?.watch !== undefined;
        if (r?.reason === "service") return r.repair && own ? repairKey(r.connection,r.repair) : undefined;
        if (r?.reason === "trust") return own && r.plan ? "integration:trust:" + r.plan.project : undefined;
        return r?.plan && (r.reason === "environment" || r.reason === "account" && own) ? "integration:" + r.reason + ":" + r.plan.project + ":" + (r.text ?? "").slice(0,300) : undefined;
    }
    /** `id` waits for `name`, or for nothing any more. The first one that waits raises the notice, the last one closes it. */
    function attend(id: string, name?: string, raise?: () => unknown) {
        for (const [known,ids] of notReady) if (known !== name) {
            ids.delete(id);
            if (!ids.size) { notReady.delete(known); services.inbox?.close(known); }
        }
        if (name === undefined) return;
        if (!notReady.has(name)) raise?.();
        notReady.set(name,(notReady.get(name) ?? new Set()).add(id));
    }
    function askRepair(c: string, repair: Repair, text: string, id: string) {
        const name = settings.read().connections.find(x => x.id === c)?.name ?? "이슈 서비스";
        services.inbox?.raise({key:repairKey(c,repair),kind:"question",title:name + " 연결 확인 필요",text:text + (/[.!?]$/.test(text) ? "" : ".") + " 해결하면 이어서 진행합니다.",source:{feature:"integration",id}});
    }
    function remember(r: IssueRecord) {
        if (needsUser(r)) told.set("integration:" + r.id,said(r));
        const common = shared(r);
        if (common) attend(r.id,common);
    }
    function notify(changes: RecordChange[]) {
        changed();
        for (const {before,after,asked,moved:gone} of changes) try {
            const r = after ?? before!, key = "integration:" + r.id, project = r.plan?.project;
            // Runs of automations that wait for this issue look again. It goes on in another record or under another key.
            const moved = gone || before && after && before.key !== after.key;
            // Also when it waits for something else now. What a run found out itself is no news for runs.
            if (before && waits(before)) waited.set(r.id,said(before));
            const other = before && after && waits(after) && !asked && waited.get(r.id) !== said(after);
            if (after?.state !== "waiting" && after?.state !== "starting") waited.delete(r.id);
            if (moved || other || after && after.state !== before?.state && after.state !== "waiting" && after.state !== "starting")
                events.publish({type:"integration.issue",...(project ? {project} : {}),data:{id:r.id,issue:r.key,state:moved ? "moved" : r.state}});
            // Being tried again. The outcome says what has changed.
            if (after?.state === "starting" && after.reason === undefined) continue;
            if (after && needsUser(after)) {
                if (told.get(key) !== said(after) && (!before || said(before) !== said(after)))
                    services.inbox?.raise({key,kind:after.state === "failed" ? "failed" : "question",title:after.key + (after.state === "failed" ? " 시작 실패" : " 시작 대기"),
                        text:(after.text ?? "") + " 설정의 연동에서 확인하세요.",source:{feature:"integration",id:after.id},...(project ? {project} : {})});
            } else if (told.delete(key) || needsUser(before) || before?.state === "starting") services.inbox?.close(key);
            const common = shared(after);
            attend(r.id,common,() => after!.reason === "service" ? askRepair(after!.connection,after!.repair!,after!.text ?? "",after!.id)
                : services.inbox?.raise({key:common!,kind:after!.account === "limit" ? "limit" : "question",title:"이슈 시작 대기",
                    text:after!.text + (after!.reason === "trust" ? "" : " 준비되면 대기 중인 이슈를 시작합니다."),source:{feature:"integration",id:after!.id},project}));
            if (after) remember(after);
        } catch (error) { report(error); }
    }
    /** While its drive does not answer, the work in a folder is not lost, so nobody begins it again elsewhere. */
    const connected = (project: string, checkout: string) => projects.list(true).find(p => p.id === project)?.checkouts.some(c => c.id === checkout && (c.state === "ready" || c.state === "away")) === true;
    const untrusted = (id: string) => {
        const found = projects.list(true).find(p => p.id === id);
        return found && !found.trusted ? trustText(found.name) + " 프로젝트 화면에서 허용하면 이어서 진행합니다." : undefined;
    };
    const starter = createStarter({
        trackers:{connection,get:(id,key) => { const c = connection(id); return open(c).get(issueKey(c.kind,key),wanted(id),ending.signal); }},
        records,config:() => settings.read(),prepare,
        async sessions(project) {
            if (!projects.list(true).some(p => p.id === project)) return [];
            try {
                return (await sessions.list(project)).sessions.map(s => ({id:s.id,...("requestId" in s && typeof s.requestId === "string" ? {requestId:s.requestId} : {}),
                    state:s.state === "exited" || s.state === "lost" ? "ended" as const : "completed" in s && s.completed ? "completed" as const : "running" as const}));
            } catch { return undefined; }
        },
        connected,untrusted,
        elsewhere:async issues => issues.length && await services.board?.working?.(issues) || new Set<string>(),
        async continued(plan,branch) {
            const known = (await repositories(plan.project)).repositories;
            const checkouts: PreparedCheckout[] = [], existing: string[] = [];
            for (const {repository,mode,base} of plan.repositories) if (mode === "fork") {
                const ready = (known.find(r => r.id === repository)?.checkouts ?? []).filter(c => connected(plan.project,c));
                const looks = await Promise.allSettled(ready.map(async c => describeCheckout(folder(plan.project,c))));
                const at = ready[looks.findIndex(look => look.status === "fulfilled" && look.value.branch === branch)];
                if (at !== undefined) {
                    const target = base === undefined ? undefined : await mergeTarget(folder(plan.project,at),base);
                    checkouts.push({repository,checkout:at,branch,...(target ? {base:target} : {})});
                    continue;
                }
                // The branch may be in a folder that could not be read.
                const unread = looks.find(look => look.status === "rejected");
                if (unread) throw unread.reason;
                if (ready.length && await hasBranch(folder(plan.project,ready[0]),branch)) existing.push(repository);
            }
            return {checkouts,existing};
        },
        open:async (requestId,plan,[checkout,...others],prompt,title) => (await sessions.start({project:plan.project,checkout,...(others.length ? {checkouts:others} : {}),environment:plan.environment,runtime:plan.runtime,
            profile:plan.profile,origin:"automation",cols:120,rows:32,requestId,title,...(prompt === undefined ? {} : {prompt:{text:prompt,mode:"terminal"}})}).catch((error: unknown) => {
                if ((error as {code?: string}).code !== "environment-not-ready") throw error;
                throw new CccError("environment-not-ready",(error as Error).message,{details:{path:folder(plan.project,checkout)}});
            })).id,
        // An agent on this computer uses the login of the computer. No CCC profile tells its limit.
        capacity:async plan => plan.runtime === "shell" || plan.environment === "local" || !services.accounts ? {available:true} : services.accounts.capacity(plan.profile,plan.runtime),
        describe:error => ({code:(error as {code?: string}).code,message:((error as Error).message ?? "").slice(0,500),details:(error as {details?: unknown}).details}),
        changed:notify,ended:() => ending.signal.aborted,report,now:Date.now,id:randomUUID,
    });

    /** Who is asked to look at it. The merge request exists already, so a refusal is told and does not fail the step. */
    async function askReviewers(c: Connection, repository: string, {id}: {id: string}, people: string[] | undefined, signal?: AbortSignal): Promise<{note?: string}> {
        if (!people?.length) return {};
        const none = (why: string) => ({note:"리뷰어를 지정하지 못했습니다: " + why});
        try {
            const service = forge(c,signal);
            if (!service.review) return none(c.name + "에서는 지정할 수 없습니다.");
            await service.review(repository,id,people);
            return {};
        } catch (error) {
            if (!(error instanceof IntegrationError)) throw error;
            return none(error.message);
        }
    }
    const rooms = roomStore(), room = createRoom({read:() => rooms.read(),update:change => rooms.update(change),
        async state({connection:at,repository,id,source}) {
            // Nobody can answer for a connection that was removed, or for a repository that is gone.
            if (!settings.read().connections.some(c => c.id === at)) return "gone";
            // Its target may be another one by now.
            try { return (await forge(connection(at)).list(repository,source)).find(m => m.id === id)?.state ?? "gone"; }
            catch (error) {
                if (error instanceof IntegrationError && error.code === "not-found") return "gone";
                if (!(error instanceof IntegrationError)) report(error);
                return undefined;
            }
        },
        working(run) { const now = services.automations?.look?.(run); return !!now && !now.ended && now.status !== "failed"; }});

    /** The only watch of issues, for the page and for the trigger of automations. */
    function watchIssues(watch: IssueWatch, signal: AbortSignal, found: (at: Connection, page: IssuePage) => Promise<void>, told: (state: WatchState) => void) {
        let current = signal;
        return follow({everySeconds:watch.everySeconds * unit / 1000},{told,
            found,
            connect() {
                current = AbortSignal.any([signal,unchanged.signal]);
                const at = watch.connection();
                current = AbortSignal.any([signal,life(at.id)]);
                return at;
            },
            search:at => open(at).search(typeof watch.query === "string" ? watch.query : watch.query(at),wanted(at.id),shown,signal),
            wait:milliseconds => pause(milliseconds,current),ended:() => signal.aborted,
            retryAt:error => error instanceof IntegrationError ? error.retryAt : undefined,now:Date.now,random:Math.random});
    }
    let contributed = () => undefined as void;
    /** A watch that nobody can continue without the user is told like an issue that waits for the same connection. */
    function watched(w: Watch, error?: unknown) {
        try {
            const id = "watch:" + w.id, repair = error instanceof IntegrationError ? repairOf(error.code) : undefined;
            if (repair) return attend(id,repairKey(w.connection,repair),() => askRepair(w.connection,repair,(error as Error).message,w.id));
            if (error !== undefined) return;
            attend(id);
            // An earlier server may have left its notice open.
            if (status.get(w.id)?.count === undefined) for (const r of ["login","setup"] as const) if (!notReady.has(repairKey(w.connection,r))) services.inbox?.close(repairKey(w.connection,r));
        } catch (failure) { report(failure); }
    }
    const running = new Map<string,{meaning: string; end: AbortController}>();
    const status = new Map<string,{at: number; count?: number; complete?: boolean; error?: string; nextAt?: number}>();
    function watchAll() {
        const all = ending.signal.aborted ? [] : settings.read().watches.filter(w => w.enabled);
        for (const [id,{meaning,end}] of running) if (!all.some(w => JSON.stringify(w) === meaning)) {
            end.abort();
            running.delete(id);
            status.delete(id);
            // The next server goes on with the notices of this one.
            if (!ending.signal.aborted) try { attend("watch:" + id); } catch (error) { report(error); }
        }
        for (const w of all) if (!running.has(w.id)) {
            const end = new AbortController();
            running.set(w.id,{meaning:JSON.stringify(w),end});
            const started = async (at: Connection, page: IssuePage) => { if (w.autoStart) await starter.offer(at.id,w.id,page); };
            void watchIssues({...w,connection:() => connection(w.connection)},end.signal,started,({error,...state}) => {
                const before = status.get(w.id);
                watched(w,error);
                if (error === undefined) status.set(w.id,state);
                else status.set(w.id,{at:state.at,nextAt:state.nextAt,error:error instanceof IntegrationError ? error.message : "확인하지 못했습니다."});
                if (error !== undefined && !(error instanceof IntegrationError)) report(error);
                if (error !== undefined || before?.count !== state.count || before?.error) changed();
            }).catch(report);
        }
    }
    const look = (force = false) => void starter.pump(force).catch(report);
    const stopEvents = events.subscribe(e => {
        if (e.type === "session.ended" && !ending.signal.aborted) look();
        if (e.type === "project.changed" && !ending.signal.aborted
            && records.read().some(r => r.state === "waiting" && r.reason === "trust" && r.plan && untrusted(r.plan.project) === undefined)) look(true);
        // Its settings may have changed. The list of contributions says nothing about that.
        if (e.type === "plugin.changed") pluginsChanged();
    });
    let tick: NodeJS.Timeout | undefined, stopPlugins: (() => void) | undefined, usable = new Map<string,string>(), offered = "";
    /** A plugin was installed, updated, turned off or got new settings. Its connections come and go with it. */
    function pluginsChanged() {
        if (ending.signal.aborted) return;
        const kinds = addedKinds(services.contributions), saved = new Map(kinds.map(k => [k.kind as string,JSON.stringify(services.contributions?.settings(k.plugin) ?? {})]));
        const now = JSON.stringify([kinds,[...saved]]);
        if (now === offered) return;
        offered = now;
        redeclare(new Map(kinds.map(k => [k.kind,k])));
        // They are back, or work with other values of the plugin now.
        const back = settings.read().connections.filter(c => saved.has(c.kind) && usable.get(c.kind) !== saved.get(c.kind)).map(c => c.id);
        usable = saved;
        contributed();
        // Their watches would otherwise rest until the pause after the last failure is over.
        for (const id of back) renew(id);
        if (back.length) look(true);
        changed();
    }

    /** An update of a plugin may declare other secrets or addresses. Its connections follow at once, before anything looks for a token.
     *  Their own secrets go along, because no value changed. */
    function redeclare(kinds: Map<Connection["kind"],AddedKind>) {
        const {connections} = settings.read(), next = (c: Connection) => declared(kinds.get(c.kind)!,c);
        const isOutdated = (c: Connection) => kinds.has(c.kind) && JSON.stringify(next(c).connection) !== JSON.stringify(c);
        const changed = connections.filter(isOutdated).map(c => next(c).connection);
        if (!changed.length) return;
        settings.update(s => {
            s.connections = s.connections.map(before => {
                if (!isOutdated(before)) return before;
                const {connection:now,became} = next(before);
                // Written first, and found again after a crash in between. What was entered as a secret counts more.
                const own = {...became,...JSON.parse(secrets.read(before) ?? secrets.read(now) ?? "{}") as Record<string,string>};
                if (Object.keys(own).length) secrets.set(now,JSON.stringify(own));
                return now;
            });
        });
        // One may lead to the service of a removed connection now.
        for (const c of changed) starter.adopt(c);
    }

    /** The configured service that hosts this folder, with the branch that is checked out. A connection that cannot be used now is not a missing one.
     *  `off`: none was found, but one is turned off or gives no answer, and nobody knows whether it hosts the folder.
     *  Several may lead to one service with different accounts. `first` goes before the others if it hosts the folder. `chosen`: the user named it, so no other account takes its place. */
    async function hosted(project: string, checkout: string, first?: string, chosen = false): Promise<{branch?: string; connection?: Connection; repository?: string; /** The server of a remote without a connection. */ host?: string; off?: IntegrationError}> {
        const {remote,branch} = await describeCheckout(projects.resolve(project,checkout).cwd);
        const all = [...settings.read().connections].sort((a,b) => Number(b.id === first) - Number(a.id === first));
        const fit = all.flatMap(c => {
            const repository = remote && secrets.has(c) ? repositoryAt(c,remote) : undefined;
            return repository ? [{connection:c,repository}] : [];
        });
        if (fit.length) return {branch,...chosen && fit[0].connection.id === first ? fit[0] : await reaching(fit)};
        // Only the plugin knows how its addresses look, so it is asked for the repository.
        const silent: {c: Connection; error: IntegrationError}[] = [];
        for (const c of remote ? all.filter(c => isPlugin(c.kind) && hosts(c)) : []) try {
            const found = (await open(c).repositories!(remote!.replace(/\/+$/,"").replace(/\.git$/,"").split(/[/:]/).at(-1)!)).find(r => sameRepository(r.cloneUrl,remote!));
            if (found) return {branch,connection:c,repository:found.name};
        } catch (error) {
            if (!(error instanceof IntegrationError)) throw error;
            silent.push({c,error});
        }
        const locked = remote ? all.find(c => !secrets.has(c) && repositoryAt(c,remote)) : undefined;
        if (locked) throw noToken(locked);
        if (remote) silent.push(...all.filter(c => isPlugin(c.kind) && !added(c) && c.repositories !== false).map(c => ({c,error:turnedOff(c)})));
        // At the same computer as the repository, so it is most likely the one.
        const sure = silent.find(({c}) => c.baseUrl.split(" ").some(a => sameHost(a,remote!)));
        if (sure) throw sure.error;
        return {branch,host:remote && hostOf(remote),...(silent.length ? {off:silent[0].error} : {})};
    }
    /** Of several accounts at one service: the first that may write to the repository, or else the first that sees it. */
    async function reaching(all: {connection: Connection; repository: string}[]) {
        let seeing: typeof all[number] | undefined;
        if (all.length > 1) for (const at of all) try {
            if (await open(at.connection).mayWrite!(at.repository)) return at;
            seeing ??= at;
        } catch (error) {
            if (!(error instanceof IntegrationError)) throw error;
            // Without a clear answer no other account takes its place. Its next question tells the user why.
            if (error.code !== "not-found" && error.code !== "refused") return seeing ?? at;
        }
        return seeing ?? all[0];
    }
    /** What waits for the review of the user, everywhere. Contacts each service once, and a few times more for what its list leaves out. */
    async function reviews(): Promise<ReviewsOf[]> {
        const wanted = settings.read().connections.filter(c => (c.kind === "github" || c.kind === "gitlab") && secrets.has(c));
        if (!wanted.length) return [];
        const folders = (await Promise.all(projects.list().filter(p => !p.loose).flatMap(p => p.checkouts.filter(c => c.state === "ready").map(async c =>
            ({project:p.id,remote:(await describeCheckout(c.path).catch(() => ({remote:undefined}))).remote}))))).filter(f => f.remote !== undefined);
        return Promise.all(wanted.map(async c => {
            const own = {connection:c.id,name:c.name,from:"review " + c.baseUrl + " "};
            try {
                return {...own,reviews:(await open(c).reviews!(mostReviews)).map(({number,...r}) => {
                    const mark = (c.kind === "gitlab" ? "!" : "#") + number, project = folders.find(f => repositoryAt(c,f.remote!)?.toLowerCase() === r.repository.toLowerCase())?.project;
                    return {...r,mark,item:own.from + r.repository.toLowerCase() + mark,...(project ? {project} : {})};
                })};
            } catch (error) {
                if (!(error instanceof IntegrationError)) throw error;
                return {...own,failed:error.message,reviews:[]};
            }
        }));
    }
    function recordOf(id: string) {
        const found = records.read().find(r => r.id === id);
        if (!found) throw new IntegrationError("not-found","이슈 기록이 없습니다.");
        return found;
    }
    const forge = (c: Connection, signal?: AbortSignal) => {
        if (isPlugin(c.kind) && !added(c)) throw turnedOff(c);
        const found = open(c).mergeRequests?.(signal);
        if (!found) throw new IntegrationError("unsupported",c.name + "에는 병합 요청이 없습니다.");
        return found;
    };
    const creation = createMergeCreation({connection,forge,refusesSecond:c => !isPlugin(c.kind),place(c) {
        const kind = isPlugin(c.kind) ? added(c) : undefined;
        return JSON.stringify([c.baseUrl,kind ? placeValues(c,kind,services.contributions!) : null]);
    }});
    /** The store of operations understands only translated errors. It keeps an unclear outcome open and looks again under the same ID.
     *  `check` runs before anything is sent. It says nothing about an earlier attempt, so that one is looked up first. */
    const mergeRequest = (asker: Asker, c: Connection, request: NewMergeRequest, check?: () => Promise<void>) => operations.run(
        asker.requestId,JSON.stringify(["merge-request",c.id,JSON.stringify([request.repository,request.source,request.target])]),
        () => translated(async () => {
            await check?.();
            return creation.ensure(c,request,asker,beforeLook());
        }),
        () => translated(async () => {
            const unknown = "병합 요청이 만들어졌는지 아직 알 수 없습니다. ";
            const found = await creation.look(c,request,asker).catch((error: unknown) => {
                if (!(error instanceof IntegrationError)) report(error);
                throw new IntegrationError("unconfirmed",unknown + (error instanceof IntegrationError ? error.message : "원격 저장소를 확인하지 못했습니다."));
            });
            if (!found) throw new IntegrationError("unconfirmed",unknown + "원격 저장소에 없으면 이 이슈의 병합 요청을 닫았다가 다시 열어 새로 만드세요.");
            return found;
        }));

    return {
        connection,choose,tracks,hosts,titleOf:(c: Connection) => added(c)?.title,open,wanted,repositories,reviews,starter,watchIssues,mergeRequest,forge,
        creation,beforeLook,room,askReviewers,ruleOf:(run: string) => services.automations?.look?.(run)?.rule,
        config:() => settings.read(),
        assignments,report,now:() => Date.now(),
        decide:(issue: Issue, connection: string) => decide(settings.read().mapping,issue,connection),
        async state() {
            const {connections,watches,limit,mapping,revision} = settings.read(), kinds = addedKinds(services.contributions);
            return {connections:connections.map(shownConnection),
                kinds:kinds.map(({kind,title,settings}) => ({kind,title,settings:settings.map(s => s.type === "secret" ? {...s,default:undefined} : s)})),limit,mapping,revision,
                watches:watches.map(w => ({...w,status:status.get(w.id)})),records:(await starter.overview()).map(view)};
        },
        view,
        dismiss:async (id: string) => view(await starter.dismiss(id)),
        async saveConnection({settings:entered,...input}: Omit<Connection,"id"> & {id?: string}) {
            const next: Connection = {...input,id:input.id ?? randomUUID()}, before = settings.read().connections.find(c => c.id === next.id);
            if (isPlugin(next.kind)) {
                const kind = added(next);
                if (!kind) throw new IntegrationError("not-configured","이 연결의 플러그인이 꺼져 있습니다. 설정의 플러그인에서 켠 뒤 저장하세요.");
                delete next.email;
                Object.assign(next,withValues(kind,{...next,settings:readSettings(kind,entered ?? {})},before));
            } else next.baseUrl = serviceAddress(input.baseUrl);
            if (next.kind === "jira-cloud" && !next.email) throw new IntegrationError("invalid","Jira Cloud에는 계정 이메일이 필요합니다.");
            if (input.id && !before) throw new IntegrationError("not-found","연결이 없습니다.");
            const family = ({kind}: Connection) => isPlugin(kind) ? kind : kind.split("-")[0];
            if (before && family(before) !== family(next) && records.read().some(r => r.connection === next.id))
                throw new IntegrationError("invalid","이슈 기록이 있는 연결은 다른 서비스로 바꿀 수 없습니다. 연결을 새로 추가하세요.");
            settings.update(s => {
                if (s.connections.some(c => c.id !== next.id && c.name === next.name)) throw new IntegrationError("invalid","같은 이름의 연결이 있습니다.");
                const at = s.connections.findIndex(c => c.id === next.id);
                if (at < 0) s.connections.push(next); else s.connections[at] = next;
            });
            starter.adopt(next);
            // The token of another address is of no use any more.
            if (!secrets.has(next)) secrets.remove(next.id);
            renew(next.id);
            contributed();
            look(true);
            changed();
            return shownConnection(next);
        },
        async removeConnection(id: string) {
            const removed = connection(id), heir = settings.read().connections.find(c => c.id !== id && serviceOf(c) === serviceOf(removed));
            await starter.forget(removed,() => settings.update(s => {
                s.connections = s.connections.filter(c => c.id !== id);
                s.watches = s.watches.filter(w => w.connection !== id);
            }));
            // Another connection to the same service goes on with the merge requests that wait for a review.
            if (heir && rooms.read().some(p => p.made.some(m => m.connection === id))) rooms.update(places => {
                for (const {made} of places) for (const m of made) if (m.connection === id) m.connection = heir.id;
            });
            secrets.remove(id);
            renew(id);
            watchAll();
            contributed();
            changed();
        },
        /** `address` and `place`: what the user saw next to the token field. Another page may have changed it since. */
        setToken(id: string, entered?: string | Record<string,string>, address?: string, place?: string) {
            const c = connection(id), extended = isPlugin(c.kind);
            let token = typeof entered === "string" ? entered : undefined;
            if (entered !== undefined && extended !== (typeof entered === "object")) throw new IntegrationError("invalid","이 연결에 맞지 않는 값입니다.");
            if (typeof entered === "object") {
                if (Object.keys(entered).some(key => !added(c)?.settings.some(s => s.key === key && s.type === "secret"))) throw new IntegrationError("invalid","이 연결에 없는 비밀값입니다.");
                token = JSON.stringify({...ownSecrets(c),...entered});
            }
            const meant = address !== undefined && (extended ? address : serviceAddress(address)) === c.baseUrl && place === c.place;
            if (token !== undefined && !meant)
                throw new IntegrationError("changed","연결의 주소가 바뀌었습니다. 주소를 확인한 뒤 토큰을 다시 입력하세요.");
            if (token === undefined) secrets.remove(id); else secrets.set(c,token);
            renew(id);
            if (token) look(true);
            changed();
        },
        async saveWatch(input: Omit<Watch,"id"> & {id?: string}) {
            connection(input.connection);
            const next: Watch = {...input,id:input.id ?? randomUUID()};
            settings.update(s => {
                const at = s.watches.findIndex(w => w.id === next.id);
                if (at < 0) s.watches.push(next); else s.watches[at] = next;
            });
            watchAll();
            await starter.prune();
            changed();
            return next;
        },
        async removeWatch(id: string) {
            settings.update(s => { s.watches = s.watches.filter(w => w.id !== id); });
            watchAll();
            await starter.prune();
            changed();
        },
        saveMapping(mapping: Mapping, revision: number) {
            checkMapping(mapping);
            const saved = settings.update(s => {
                if (s.revision !== revision) throw new IntegrationError("changed","다른 화면에서 매핑을 바꿨습니다. 다시 불러온 뒤 저장하세요.");
                s.mapping = mapping;
                return ++s.revision;
            });
            look(true);
            changed();
            return {revision:saved};
        },
        saveLimit(limit: number) { settings.update(s => { s.limit = limit; }); look(true); changed(); },
        async links(id: string) {
            const record = recordOf(id);
            return Promise.all((record.checkouts ?? []).map(async c => {
                const base = {checkout:c.checkout,target:c.base};
                try {
                    const {branch,connection:at,repository,host,off} = await hosted(record.plan!.project,c.checkout,record.connection);
                    const source = branch ?? c.branch;
                    if (!at || !repository) return {...base,source,note:off?.message ?? missingFor(host)};
                    if (!source) return {...base,repository,note:"브랜치에 있지 않습니다."};
                    if (source === c.base) return {...base,source,repository,note:"기준 브랜치에서 작업 중이라 병합 요청이 없습니다."};
                    return {...base,source,repository,connection:at.id,service:at.name,kind:at.kind,requests:await forge(at).list(repository,source)};
                } catch (error) { return {...base,note:error instanceof Error ? error.message : "확인하지 못했습니다."}; }
            }));
        },
        async createMerge(input: {id: string; checkout: string; connection: string; repository: string; source: string; target: string; title: string; body: string; requestId: string}) {
            const record = recordOf(input.id);
            if (!record.checkouts?.some(c => c.checkout === input.checkout)) throw new IntegrationError("not-found","이 이슈의 작업 폴더가 아닙니다.");
            const {requestId,repository,source,target,title,body} = input;
            return mergeRequest({requestId,by:"page"},connection(input.connection),{repository,source,target,title,body},async () => {
                const {branch,connection:at,repository:now,host,off} = await hosted(record.plan!.project,input.checkout,input.connection,true);
                if (!at) throw off ?? new IntegrationError("not-configured",missingFor(host));
                if (branch !== source) throw new IntegrationError("changed","작업 폴더의 브랜치가 바뀌었습니다. 다시 확인하세요.");
                // Whoever works in the folder can change its remote. Only the repository that the user saw is used.
                if (at.id !== input.connection || now !== repository) throw new IntegrationError("changed","작업 폴더의 원격 저장소가 " + now + "(으)로 바뀌었습니다. 다시 확인하세요.");
            });
        },
        /** The repository of a folder at its service, and the branch that is checked out. `name`: the connection to use, if the user named one. */
        async placeOf(project: string | undefined, checkout: string, name?: string): Promise<{connection: Connection; repository: string; branch: string}> {
            if (project === undefined) throw new IntegrationError("refused","프로젝트가 있는 실행에서만 작업 폴더를 쓸 수 있습니다.");
            const named = name?.trim() ? choose(name,() => true) : undefined;
            const {connection:at,repository,branch,host,off} = await hosted(project,checkout,named?.id,true);
            if (!at || !repository) throw off ?? new IntegrationError("refused",missingFor(host));
            // One that has only issues can say no more than where the issue is.
            if (named && at.id !== named.id && (hosts(named) || isPlugin(named.kind) && !added(named))) throw secrets.has(named) || isPlugin(named.kind)
                ? new IntegrationError("refused",named.name + " 연결로는 이 작업 폴더의 원격 저장소를 쓸 수 없습니다. 연결 이름을 비우거나 고치세요.") : noToken(named);
            if (!branch) throw new IntegrationError("refused","브랜치에 있지 않습니다.");
            return {connection:at,repository,branch};
        },
        /** What a finished issue can propose for merging, folder by folder. `note` says why one is left out, `error` why nobody can tell now.
         *  `off`: a connection that cannot be used now could still be the missing one. */
        async proposals(c: Connection, key: string): Promise<Proposal[]> {
            const record = await starter.find(c.id,key);
            if (!record?.checkouts?.length) throw new IntegrationError("not-found",key + "로 시작한 작업이 없습니다.");
            return Promise.all(record.checkouts.map(async ({checkout,base:target}) => {
                try {
                    const {branch:source,connection:at,repository,host,off} = await hosted(record.plan!.project,checkout,c.id);
                    if (!at && off) return {checkout,note:missing + " " + off.message,off};
                    const note = !at ? missingFor(host) : !source ? "브랜치에 있지 않습니다." : !target ? "매핑에 대상 브랜치가 없습니다."
                        : source === target ? "기준 브랜치에서 작업 중입니다." : undefined;
                    return note === undefined ? {checkout,connection:at!,repository:repository!,source:source!,target:target!} : {checkout,note};
                } catch (error) {
                    // One repository must not hold back the others.
                    if (error instanceof IntegrationError) return {checkout,note:error.message,error};
                    throw error;
                }
            }));
        },
        onConnections(listener: () => void) { contributed = listener; },
        /** Reads something harmless with the connection. The name of the account, if the service tells it. */
        async test(id: string) {
            const c = connection(id), made = open(c);
            if (made.me) return (await made.me()).name;
            if (tracks(c)) await made.search("",wanted(id),1); else await made.repositories?.("");
        },
        start() {
            for (const r of records.read()) remember(r);
            pluginsChanged();
            stopPlugins = services.contributions?.changed(pluginsChanged);
            watchAll();
            tick = setInterval(look,options.tickMs ?? 30000);
            tick.unref();
            starter.recover();
        },
        stop() {
            ending.abort();
            clearInterval(tick);
            stopEvents();
            stopPlugins?.();
            watchAll();
        },
    };
    function view(record: IssueRecord & {main?: MainSession}): RecordView {
        const shown = Object.fromEntries(recordFields.filter(f => record[f] !== undefined).map(f => [f,record[f]])) as unknown as RecordView;
        return {...shown,...(record.main === undefined ? {} : {main:record.main})};
    }
}
export type Integration = ReturnType<typeof createIntegration>;
