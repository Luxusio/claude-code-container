import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { CccError } from "../../failure/domain/index.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import { assignments, createMergeCreation, createStarter, follow, type Asker, type Proposal, type WatchState } from "../application/index.js";
import { describeCheckout, hasBranch, mergeTarget } from "../adapters/checkout.js";
import { translated } from "../adapters/errors.js";
import { decided, digest, isClosed, pastWithout, scrubbed, settingsWithLogin } from "../adapters/disclosure.js";
import { addedKinds, addedService, leadOf, placeValues, readSettings, sameLead, type AddedKind } from "../adapters/extension.js";
import { serviceAddress, type HttpOptions } from "../adapters/http.js";
import { service, type Service } from "../adapters/service.js";
import { recordStore, secretStore, settingsStore } from "../adapters/store.js";
import { accountText, assignmentId, checkMapping, decide, fieldsOf, IntegrationError, isExtension, issueId, issueKey, repairOf, repositoryAt,
    sameHost, sameRepository, serviceName, serviceNameIn, settingsThen, type BuiltinKind, type Connection, type Issue, type IssueRecord, type MainSession,
    type Mapping, type NewMergeRequest, type Past, type PreparedCheckout, type Repair, type StartPlan, type Watch } from "../domain/index.js";
import type { IssuePage, RecordChange } from "../ports/index.js";

/** What the page gets of a connection. Built field by field: a new field of `Connection` stays inside until somebody adds it here. */
export interface ConnectionView extends Pick<Connection,"id" | "kind" | "name" | "baseUrl" | "place" | "email" | "settings"> {
    /** It can be used. */
    token: boolean;
    /** Names of the stored secrets of an extension. */
    saved?: string[];
    /** It has issues. */
    tracks: boolean;
    /** Fields whose stored address holds a login, by the names of refused fields. `settings` has the address without it. */
    login?: string[];
    /** Why its issues cannot follow what the extension declares now. Only the user can end this. */
    problem?: string;
}
/** What the page gets of an issue. The IDs that make a repetition safe and what only the queue needs stay inside. */
const recordFields = ["id","connection","key","earlier","title","origin","state","at","reason","text","until","url","plan","checkouts","bases","onlyNew","session"] as const;
export type RecordView = Pick<IssueRecord,typeof recordFields[number]> & {main?: MainSession};
export interface IntegrationOptions extends HttpOptions {
    tickMs?: number;
    /** Length of a second between two looks at a service. Shorter in tests. */
    watchUnitMs?: number;
}
const shown = 200, missing = "이 저장소의 GitHub 또는 GitLab 연결이 없습니다.";

/** What is watched. The page names a connection by its ID, a rule also by its name or not at all. */
export interface IssueWatch { connection(): Connection; query: string; everySeconds: number }

/** Connects trackers, mapping and the services of this server. Idle until the user configures something. */
export function createIntegration(context: FeatureContext, options: IntegrationOptions = {}) {
    const {projects,sessions,services,events,operations,report} = context;
    const settings = settingsStore(), records = recordStore(), secrets = secretStore();
    const client = randomUUID(), ending = new AbortController();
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
    const turnedOff = (c: Connection) => new IntegrationError("not-configured",c.name + " 연결의 확장이 꺼져 있습니다. 설정의 확장에서 확인하세요.");
    const noToken = (c: Connection) => new IntegrationError("not-configured",c.name + "의 토큰을 저장하세요.");
    const added = (c: Connection) => addedKinds(services.extensions).find(k => k.kind === c.kind);
    /** A connection whose extension is turned off keeps its place, so nothing silently uses another one. */
    const tracks = (c: Connection) => { const kind = isExtension(c.kind) ? added(c) : undefined; return !kind || kind.tracker !== undefined; };
    const hosts = (c: Connection) => isExtension(c.kind) ? added(c)?.provider !== undefined : !c.kind.startsWith("jira");
    /** Extensions and rules name a connection by name or ID. One alone needs no name. */
    function choose(name: unknown, fit: (c: Connection) => boolean) {
        const all = settings.read().connections.filter(fit);
        const wanted = typeof name === "string" ? name.trim() : "";
        const found = wanted ? all.filter(c => c.id === wanted || c.name === wanted) : all;
        if (found.length !== 1) throw new IntegrationError("not-configured",all.length ? "사용할 연결의 이름을 지정하세요." : "연동 설정에서 먼저 연결하세요.");
        return found[0];
    }
    function open(c: Connection): Service {
        if (isExtension(c.kind)) return addedService(c,{kind:() => added(c),shared:id => services.extensions?.settings(id) ?? {},secrets:() => ownSecrets(c)},{...options,signal:life(c.id)});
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
    /** An extension may ask for several secrets. They are kept as one value. */
    const ownSecrets = (c: Connection) => JSON.parse(secrets.read(c) ?? "{}") as Record<string,string>;
    const wanted = (c: string, mapping = settings.read().mapping) => { const {solutionField,cycleField} = fieldsOf(mapping,c); return [solutionField,cycleField]; };
    const changed = () => events.publish({type:"integration.changed"});
    /** What the page knows an issue by. The ID itself holds the address of the service. */
    const pageId = digest;
    /** Why the issues of a connection did not follow at the last look. */
    const refusals = new Map<string,string>();
    /** The only place that builds what the page gets of a connection. It goes by what was decided when the values were stored. */
    function shownConnection(c: Connection): ConnectionView {
        const {id,name,shown} = c, {baseUrl,place} = c.moving ?? c, problem = c.moving && refusals.get(id);
        if (!isExtension(c.kind)) return {id,kind:c.kind,name,baseUrl,...(c.email === undefined ? {} : {email:c.email}),token:secrets.has(c),tracks:true};
        const usable = {token:added(c) !== undefined,saved:Object.keys(ownSecrets(c)),tracks:tracks(c)};
        const login = settingsWithLogin(c).map(key => "settings." + key);
        // The addresses are made of the settings.
        if (!shown) return {id,kind:c.kind,name,baseUrl:"",settings:{},...usable};
        const more = {...(login.length ? {login} : {}),...(problem ? {problem} : {})};
        return {id,kind:c.kind,name,baseUrl,...(place === undefined ? {} : {place}),settings:shown,...usable,...more};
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
    const said = (r: IssueRecord) => JSON.stringify([r.state,r.reason,r.text]), limited = accountText("limit");
    const repairKey = (c: string, repair: Repair) => "integration:connection:" + c + ":" + repair;
    /** Issues that wait for the same connection, or for the same thing in a project, share a notice. An automation tells about the account and connection of its own issues itself. */
    function shared(r: IssueRecord | undefined) {
        const own = r?.origin === "manual" || r?.watch !== undefined;
        if (r?.reason === "service") return r.repair && own ? repairKey(r.connection,r.repair) : undefined;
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
        for (const {before,after,asked} of changes) try {
            const r = after ?? before!, key = "integration:" + r.id, project = r.plan?.project;
            // Runs of automations that wait for this issue look again. A moved one goes on under another ID.
            const moved = !after && changes.some(c => c.after?.connection === r.connection && [c.after.key,...(c.after.earlier ?? [])].includes(r.key));
            // Also when it waits for something else now. What a run found out itself is no news for runs.
            if (before && waits(before)) waited.set(r.id,said(before));
            const other = before && after && waits(after) && !asked && waited.get(r.id) !== said(after);
            if (after?.state !== "waiting" && after?.state !== "starting") waited.delete(r.id);
            if (moved || other || after && after.state !== before?.state && after.state !== "waiting" && after.state !== "starting")
                events.publish({type:"integration.issue",...(project ? {project} : {}),data:{id:pageId(r.id),issue:r.key,state:moved ? "moved" : r.state}});
            // Being tried again. The outcome says what has changed.
            if (after?.state === "starting" && after.reason === undefined) continue;
            if (after && needsUser(after)) {
                if (told.get(key) !== said(after) && (!before || said(before) !== said(after)))
                    services.inbox?.raise({key,kind:after.state === "failed" ? "failed" : "question",title:after.key + (after.state === "failed" ? " 시작 실패" : " 시작 대기"),
                        text:(after.text ?? "") + " 설정의 연동에서 확인하세요.",source:{feature:"integration",id:after.id},...(project ? {project} : {})});
            } else if (told.delete(key) || needsUser(before) || before?.state === "starting") services.inbox?.close(key);
            const common = shared(after);
            attend(r.id,common,() => after!.reason === "service" ? askRepair(after!.connection,after!.repair!,after!.text ?? "",after!.id)
                : services.inbox?.raise({key:common!,kind:after!.text === limited ? "limit" : "question",title:"이슈 시작 대기",text:after!.text === limited ? limited : after!.text + " 준비되면 대기 중인 이슈를 시작합니다.",source:{feature:"integration",id:after!.id},project}));
            if (after) remember(after);
        } catch (error) { report(error); }
    }
    const connected = (project: string, checkout: string) => projects.list(true).find(p => p.id === project)?.checkouts.some(c => c.id === checkout && c.state === "ready") === true;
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
        connected,
        async continued(plan,branch) {
            const known = (await repositories(plan.project)).repositories;
            const checkouts: PreparedCheckout[] = [], existing: string[] = [];
            for (const {repository,mode,base} of plan.repositories) if (mode === "fork") {
                const ready = (known.find(r => r.id === repository)?.checkouts ?? []).filter(c => connected(plan.project,c));
                const branches = await Promise.all(ready.map(async c => (await describeCheckout(folder(plan.project,c))).branch)), at = ready[branches.indexOf(branch)];
                if (at !== undefined) {
                    const target = base === undefined ? undefined : await mergeTarget(folder(plan.project,at),base);
                    checkouts.push({repository,checkout:at,branch,...(target ? {base:target} : {})});
                } else if (ready.length && await hasBranch(folder(plan.project,ready[0]),branch)) existing.push(repository);
            }
            return {checkouts,existing};
        },
        open:async (requestId,plan,[checkout,...others],prompt,title) => (await sessions.start({project:plan.project,checkout,...(others.length ? {checkouts:others} : {}),environment:plan.environment,runtime:plan.runtime,
            profile:plan.profile,origin:"automation",client,cols:120,rows:32,requestId,title,...(prompt === undefined ? {} : {prompt:{text:prompt,mode:"terminal"}})}).catch((error: unknown) => {
                if ((error as {code?: string}).code !== "environment-not-ready") throw error;
                throw new CccError("environment-not-ready",(error as Error).message,{details:{path:folder(plan.project,checkout)}});
            })).id,
        // An agent on this computer uses the login of the computer. No CCC profile tells its limit.
        capacity:async plan => plan.runtime === "shell" || plan.environment === "local" || !services.accounts ? {available:true} : services.accounts.capacity(plan.profile,plan.runtime),
        describe:error => ({code:(error as {code?: string}).code,message:((error as Error).message ?? "").slice(0,500),details:(error as {details?: unknown}).details}),
        changed:notify,ended:() => ending.signal.aborted,report,now:Date.now,id:randomUUID,
    });

    /** The only watch of issues, for the page and for the trigger of automations. */
    function watchIssues(watch: IssueWatch, signal: AbortSignal, found: (at: Connection, page: IssuePage) => Promise<void>, told: (state: WatchState) => void) {
        let current = signal;
        return follow({everySeconds:watch.everySeconds * unit / 1000},{told,
            // While the service was asked, an update may have changed how its events are named.
            found:(at,page) => found(connection(at.id),page),
            connect() {
                current = AbortSignal.any([signal,unchanged.signal]);
                const at = watch.connection();
                current = AbortSignal.any([signal,life(at.id)]);
                return at;
            },
            search:at => open(at).search(watch.query,wanted(at.id),shown,signal),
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
        // Its settings may have changed. The list of contributions says nothing about that.
        if (e.type === "extension.changed") extensionsChanged();
    });
    let tick: NodeJS.Timeout | undefined, stopExtensions: (() => void) | undefined, usable = new Map<string,string>(), offered = "", leads = Promise.resolve();
    /** An extension was installed, updated, turned off or got new settings. Its connections come and go with it. */
    function extensionsChanged() {
        if (ending.signal.aborted) return;
        const kinds = addedKinds(services.extensions), saved = new Map(kinds.map(k => [k.kind as string,JSON.stringify(services.extensions?.settings(k.extension) ?? {})]));
        const now = JSON.stringify([kinds,[...saved]]);
        if (now === offered) return;
        offered = now;
        // An earlier CCC drops the place of a connection, and its token does not fit without it. Only the place it was entered for counts.
        // Before anything looks for a token, also the watches that start next.
        const placed = (c: Connection) => {
            const kind = kinds.find(k => k.kind === c.kind);
            const place = kind && c.place === undefined && !secrets.has(c) ? leadOf(kind,c.settings).place : undefined;
            return place !== undefined && secrets.has({...c,place}) ? place : undefined;
        };
        if (settings.read().connections.some(placed)) settings.update(s => { for (const c of s.connections) c.place ??= placed(c); });
        redecide(kinds);
        leads = refreshLeads().catch(report);
        // They are back, or work with other values of the extension now.
        const back = settings.read().connections.filter(c => saved.has(c.kind) && usable.get(c.kind) !== saved.get(c.kind)).map(c => c.id);
        usable = saved;
        // Known also while the extension is off.
        const offers = (c: Connection) => { const kind = kinds.find(k => k.kind === c.kind); return kind ? kind.provider !== undefined : c.repositories; };
        if (settings.read().connections.some(c => c.repositories !== offers(c))) settings.update(s => { for (const c of s.connections) c.repositories = offers(c); });
        contributed();
        // Their watches would otherwise rest until the pause after the last failure is over.
        for (const id of back) renew(id);
        if (back.length) look(true);
        changed();
    }

    const kindIn = (kinds: AddedKind[]) => (kind: Connection["kind"]) => kinds.find(k => k.kind === kind);
    /** Its secrets go along, with those that were an ordinary setting until now. One that was entered as a secret counts more. */
    function keepSecrets(before: Connection, next: Connection, became: Record<string,string>) {
        const own = {...became,...ownSecrets(before)};
        if (Object.keys(own).length) secrets.set(next,JSON.stringify(own));
    }
    /** What the extensions declare decides at once which values stay in the settings and which ones the page gets. */
    function redecide(kinds: AddedKind[]) {
        const kindOf = kindIn(kinds);
        function next(c: Connection): {connection: Connection; became?: Record<string,string>} {
            const past = c.past?.map(p => scrubbed(p,c,kindOf)), kind = kindOf(c.kind);
            if (!kind) return {connection:{...c,past}};
            const {connection:now,became} = decided(kind,c);
            if (sameLead(c,now)) return {connection:{...now,past},became};
            // The addresses follow together with the issues, see `refreshLeads`. The values are decided now, whether that works or not.
            const {settings:values,shown,baseUrl,place} = now;
            const moving = {baseUrl,place,...(isClosed(c,kindOf) ? {closed:true} : {})};
            return {connection:{...c,settings:values,shown,moving,past},became};
        }
        if (settings.read().connections.every(c => JSON.stringify(next(c).connection) === JSON.stringify(c))) return;
        settings.update(s => {
            s.connections = s.connections.map(c => {
                const {connection:now,became = {}} = next(c);
                // Written first, so that a crash in between loses nothing.
                if (Object.keys(became).length) keepSecrets(c,now,became);
                return now;
            });
        });
    }

    /** An update of an extension may mark further settings. Its connections, their secrets and their issues follow, although no value changed.
     *  While an issue is being started this waits for the next look. */
    async function refreshLeads() {
        const kindOf = kindIn(addedKinds(services.extensions));
        let some = false;
        for (const before of settings.read().connections) {
            const kind = kindOf(before.kind);
            if (!kind || ending.signal.aborted) continue;
            const {connection:now,became} = decided(kind,before);
            if (sameLead(before,now)) continue;
            const next = {...now,past:pastWithout(before,now,kindOf)};
            try {
                await starter.move(before,next,() => settings.update(s => {
                    const at = s.connections.findIndex(c => JSON.stringify(c) === JSON.stringify(before));
                    if (at < 0) throw new IntegrationError("changed","연결이 그 사이 바뀌었습니다.");
                    keepSecrets(before,next,became);
                    s.connections[at] = next;
                }));
                refusals.delete(before.id);
                some = true;
            } catch (error) {
                if (!(error instanceof IntegrationError)) report(error);
                // Anything else passes by itself.
                else if (error.code === "invalid" && refusals.get(before.id) !== error.message) {
                    refusals.set(before.id,error.message);
                    some = true;
                }
            }
        }
        if (some) changed();
    }

    /** The configured service that hosts this folder, with the branch that is checked out. A connection that cannot be used now is not a missing one.
     *  `off`: none was found, but one is turned off or gives no answer, and nobody knows whether it hosts the folder. */
    async function hosted(project: string, checkout: string): Promise<{branch?: string; connection?: Connection; repository?: string; off?: IntegrationError}> {
        const {remote,branch} = await describeCheckout(projects.resolve(project,checkout).cwd), all = settings.read().connections;
        for (const c of all) {
            const repository = remote && secrets.has(c) ? repositoryAt(c,remote) : undefined;
            if (repository) return {branch,connection:c,repository};
        }
        // Only the extension knows how its addresses look, so it is asked for the repository.
        const silent: {c: Connection; error: IntegrationError}[] = [];
        for (const c of remote ? all.filter(c => isExtension(c.kind) && hosts(c)) : []) try {
            const found = (await open(c).repositories!(remote!.replace(/\/+$/,"").replace(/\.git$/,"").split(/[/:]/).at(-1)!)).find(r => sameRepository(r.cloneUrl,remote!));
            if (found) return {branch,connection:c,repository:found.name};
        } catch (error) {
            if (!(error instanceof IntegrationError)) throw error;
            silent.push({c,error});
        }
        const locked = remote ? all.find(c => !secrets.has(c) && repositoryAt(c,remote)) : undefined;
        if (locked) throw noToken(locked);
        if (remote) silent.push(...all.filter(c => isExtension(c.kind) && !added(c) && c.repositories !== false).map(c => ({c,error:turnedOff(c)})));
        // At the same computer as the repository, so it is most likely the one.
        const sure = silent.find(({c}) => c.baseUrl.split(" ").some(a => sameHost(a,remote!)));
        if (sure) throw sure.error;
        return {branch,...(silent.length ? {off:silent[0].error} : {})};
    }
    function recordOf(id: string) {
        const found = records.read().find(r => pageId(r.id) === id);
        if (!found) throw new IntegrationError("not-found","이슈 기록이 없습니다.");
        return found;
    }
    const forge = (c: Connection, signal?: AbortSignal) => {
        if (isExtension(c.kind) && !added(c)) throw turnedOff(c);
        const found = open(c).mergeRequests?.(signal);
        if (!found) throw new IntegrationError("unsupported",c.name + "에는 병합 요청이 없습니다.");
        return found;
    };
    const creation = createMergeCreation({connection,forge,refusesSecond:c => !isExtension(c.kind),place(c) {
        const kind = isExtension(c.kind) ? added(c) : undefined;
        return JSON.stringify([c.baseUrl,kind ? placeValues(c,kind,services.extensions!) : null]);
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

    /** An address that must not be kept is not written into a new event either, so its runs and rules never get it. */
    function eventId(c: Connection, me: string | undefined, issue: Issue) {
        return assignmentId(c.moving?.closed ? {...c,baseUrl:digest(serviceName(c)),service:undefined} : c,issue,me);
    }
    return {
        connection,choose,tracks,hosts,titleOf:(c: Connection) => added(c)?.title,open,wanted,repositories,starter,watchIssues,mergeRequest,forge,
        creation,beforeLook,
        config:() => settings.read(),pageId,
        eventId,
        /** What the event of this assignment was called before. Two services may have shared that name, so the connection of a run decides.
         *  The extension of today tells which earlier settings meant the same service. */
        earlierEvents(c: Connection, me: string | undefined, issue: Issue) {
            const kind = added(c);
            if (!kind) return undefined;
            const today = (id: string, values: Connection["settings"]) => issueId({id,kind:c.kind,...leadOf(kind,values)},issue.key);
            const wanted = today(c.id,c.settings);
            const same = (at: Connection, past: Past) => today(at.id,settingsThen(at,past,c)) === wanted;
            const then = (at: Connection, {baseUrl,service,name}: Past) => assignmentId({...at,kind:c.kind,baseUrl:name ?? baseUrl,service},issue,me);
            /** The ID holds either the hash or, from an earlier CCC, what the hash was made of. */
            const isNamed = (id: string, name: string) => {
                const told = serviceNameIn(id,c.kind,issue,me);
                return told !== undefined && (told === name || digest(told) === name);
            };
            const wasAt = (at: Connection, past: Past, id: string) => isNamed(id,past.name ?? digest(serviceName(past) || at.id));
            const ofKind = (at: Connection) => (at.past ?? []).filter(p => p.kind === c.kind);
            const meant = ofKind(c).filter(p => same(c,p)), hashed = meant.filter(p => p.name !== undefined);
            const ids = new Set([...meant.map(p => then(c,p)),assignmentId(c,issue,me)]);
            ids.delete(eventId(c,me,issue));
            if (!ids.size && !hashed.length) return undefined;
            /** An issue of another service may have had that ID as well. The connection of the run decides. */
            const sameService = (id: string, data: unknown) => {
                const from = (data as {connection?: unknown} | null)?.connection, at = settings.read().connections.find(x => x.id === from);
                const present: Past[] = at?.kind === c.kind ? [{kind:at.kind,baseUrl:at.baseUrl,service:at.service,settings:{}}] : [];
                const possible = at ? [...ofKind(at),...present].filter(p => wasAt(at,p,id)) : [];
                // Nobody knows what a removed connection led to. Work that is done twice would be worse.
                return !at || !possible.length || possible.some(p => same(at,p));
            };
            return {ids:[...ids],same:sameService,
                ...(hashed.length ? {was:(id: string, data: unknown) => hashed.some(p => isNamed(id,p.name!)) && sameService(id,data)} : {})};
        },
        assignments,report,now:Date.now,
        decide:(issue: Issue, connection: string) => decide(settings.read().mapping,issue,connection),
        async state() {
            const {connections,watches,limit,mapping,revision} = settings.read(), kinds = addedKinds(services.extensions);
            return {connections:connections.map(shownConnection),
                kinds:kinds.map(({kind,title,settings}) => ({kind,title,settings:settings.map(s => s.type === "secret" ? {...s,default:undefined} : s)})),limit,mapping,revision,
                watches:watches.map(w => ({...w,status:status.get(w.id)})),records:(await starter.overview()).map(view)};
        },
        view,
        issueIdOf:(c: Connection, key: string) => pageId(issueId(c,key)),
        dismiss:async (id: string) => view(await starter.dismiss(recordOf(id).id)),
        async saveConnection({settings:entered,...input}: Omit<Connection,"id"> & {id?: string}) {
            const next: Connection = {...input,id:input.id ?? randomUUID()};
            const before = settings.read().connections.find(c => c.id === next.id);
            let kept: string | undefined, elsewhere = false;
            if (isExtension(next.kind)) {
                const kind = added(next);
                if (!kind) throw new IntegrationError("not-configured","이 연결의 확장이 꺼져 있습니다. 설정의 확장에서 켠 뒤 저장하세요.");
                Object.assign(next,decided(kind,{...next,settings:readSettings(kind,entered ?? {})}).connection);
                // The extension may have marked further settings since the secrets were saved, so their binding does not tell
                // whether something changed. They stay only while all values stay.
                elsewhere = before?.kind !== next.kind || !sameLead(leadOf(kind,before.settings),next);
                if (before && !elsewhere) kept = secrets.read(before);
                next.repositories = kind.provider !== undefined;
                delete next.email;
            } else next.baseUrl = serviceAddress(input.baseUrl);
            if (next.kind === "jira-cloud" && !next.email) throw new IntegrationError("invalid","Jira Cloud에는 계정 이메일이 필요합니다.");
            if (input.id && !before) throw new IntegrationError("not-found","연결이 없습니다.");
            if (before) next.past = pastWithout(before,next,kindIn(addedKinds(services.extensions)));
            const commit = () => settings.update(s => {
                if (s.connections.some(c => c.id !== next.id && c.name === next.name)) throw new IntegrationError("invalid","같은 이름의 연결이 있습니다.");
                // Nothing refuses the change any more, and nobody may use them with the new values.
                if (elsewhere && secrets.has(next)) secrets.remove(next.id);
                const at = s.connections.findIndex(c => c.id === next.id);
                if (at < 0) s.connections.push(next); else s.connections[at] = next;
            });
            if (before) await starter.move(before,next,commit); else { commit(); await starter.adopt([next]); }
            // The token of another address is of no use any more.
            if (!secrets.has(next)) {
                if (kept === undefined) secrets.remove(next.id);
                else secrets.set(next,kept);
            }
            renew(next.id);
            contributed();
            look(true);
            changed();
            return shownConnection(next);
        },
        async removeConnection(id: string) {
            connection(id);
            secrets.remove(id);
            settings.update(s => { s.connections = s.connections.filter(c => c.id !== id); s.watches = s.watches.filter(w => w.connection !== id); });
            renew(id);
            watchAll();
            contributed();
            await starter.forget(id);
            await starter.adopt(settings.read().connections);
            // It may have been the one that held up another connection.
            await refreshLeads();
            changed();
        },
        /** `address` and `place`: what the user saw next to the token field. Another page may have changed it since. */
        setToken(id: string, entered?: string | Record<string,string>, address?: string, place?: string) {
            const c = connection(id), extended = isExtension(c.kind);
            let token = typeof entered === "string" ? entered : undefined;
            if (entered !== undefined && extended !== (typeof entered === "object")) throw new IntegrationError("invalid","이 연결에 맞지 않는 값입니다.");
            if (typeof entered === "object") {
                if (Object.keys(entered).some(key => !added(c)?.settings.some(s => s.key === key && s.type === "secret"))) throw new IntegrationError("invalid","이 연결에 없는 비밀값입니다.");
                token = JSON.stringify({...ownSecrets(c),...entered});
            }
            const now = c.moving ?? c;
            const meant = address !== undefined && (extended ? address : serviceAddress(address)) === now.baseUrl && place === now.place;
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
                    const {branch,connection:at,repository,off} = await hosted(record.plan!.project,c.checkout);
                    const source = branch ?? c.branch;
                    if (!at || !repository) return {...base,source,note:off?.message ?? missing};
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
                const {branch,connection:at,repository:now,off} = await hosted(record.plan!.project,input.checkout);
                if (!at) throw off ?? new IntegrationError("not-configured",missing);
                if (branch !== source) throw new IntegrationError("changed","작업 폴더의 브랜치가 바뀌었습니다. 다시 확인하세요.");
                // Whoever works in the folder can change its remote. Only the repository that the user saw is used.
                if (at.id !== input.connection || now !== repository) throw new IntegrationError("changed","작업 폴더의 원격 저장소가 " + now + "(으)로 바뀌었습니다. 다시 확인하세요.");
            });
        },
        /** What a finished issue can propose for merging, folder by folder. `note` says why one is left out, `error` why nobody can tell now.
         *  `off`: a connection that cannot be used now could still be the missing one. */
        async proposals(c: Connection, key: string): Promise<Proposal[]> {
            const record = starter.find(c.id,key);
            if (!record?.checkouts?.length) throw new IntegrationError("not-found",key + "로 시작한 작업이 없습니다.");
            return Promise.all(record.checkouts.map(async ({checkout,base:target}) => {
                try {
                    const {branch:source,connection:at,repository,off} = await hosted(record.plan!.project,checkout);
                    if (!at && off) return {checkout,note:missing + " " + off.message,off};
                    const note = !at ? missing : !source ? "브랜치에 있지 않습니다." : !target ? "매핑에 대상 브랜치가 없습니다."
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
            extensionsChanged();
            stopExtensions = services.extensions?.changed(extensionsChanged);
            // An earlier server may have ended in the middle of a change of an address.
            for (const c of settings.read().connections) starter.align(c);
            watchAll();
            tick = setInterval(() => {
                look();
                void refreshLeads().catch(report);
            },options.tickMs ?? 30000);
            tick.unref();
            // A start under way would hold up the names that its issue and its events get now.
            void leads.then(() => { if (!ending.signal.aborted) starter.recover(); }).catch(report);
        },
        stop() {
            ending.abort();
            clearInterval(tick);
            stopEvents();
            stopExtensions?.();
            watchAll();
        },
    };
    function view(record: IssueRecord & {main?: MainSession}): RecordView {
        const shown = Object.fromEntries(recordFields.filter(f => record[f] !== undefined).map(f => [f,record[f]])) as unknown as RecordView;
        return {...shown,id:pageId(record.id),...(record.main === undefined ? {} : {main:record.main})};
    }
}
export type Integration = ReturnType<typeof createIntegration>;
