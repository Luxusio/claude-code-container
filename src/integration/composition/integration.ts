import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { FeatureContext } from "../../server/presentation/feature.js";
import { assignments, createStarter, ensureMergeRequest, findCreated, follow } from "../application/index.js";
import { describeCheckout, hasBranch, mergeTarget } from "../adapters/checkout.js";
import { translated } from "../adapters/errors.js";
import { addedKinds, addedService, placeValues, readSettings } from "../adapters/extension.js";
import { serviceAddress, type HttpOptions } from "../adapters/http.js";
import { service, type Service } from "../adapters/service.js";
import { recordStore, secretStore, settingsStore } from "../adapters/store.js";
import { accountText, assignmentId, checkMapping, decide, fieldsOf, IntegrationError, isExtension, issueKey, repairOf, repositoryAt, sameHost, sameRepository, type BuiltinKind, type Connection, type Issue, type IssueRecord,
    type MainSession, type Mapping, type MergeRequest, type NewMergeRequest, type PreparedCheckout, type Repair, type StartPlan, type Watch } from "../domain/index.js";
import type { RecordChange } from "../ports/index.js";

export interface IntegrationOptions extends HttpOptions { tickMs?: number; watchUnitMs?: number }
const shown = 200, missing = "이 저장소의 GitHub 또는 GitLab 연결이 없습니다.";
/** `by` stays the same when a run or the page asks again. A new `requestId` is a new attempt that the user wanted. */
export interface Asker { by: string; requestId: string }
export type Proposal = {checkout: string} & ({connection: Connection; repository: string; source: string; target: string} | {note: string; error?: IntegrationError; off?: IntegrationError});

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
    /** Also wakes the watches of this connection, so a new token is used at once. */
    function renew(id: string) { cache.delete(id); lives.get(id)?.abort(); lives.delete(id); }
    const pause = (milliseconds: number, signal: AbortSignal) => delay(milliseconds,undefined,{signal,ref:false}).then(() => undefined,() => undefined);

    function connection(id: string) {
        const found = settings.read().connections.find(c => c.id === id);
        if (!found) throw new IntegrationError("not-configured","연결이 없습니다. 연동 설정에서 확인하세요.");
        return found;
    }
    const turnedOff = (c: Connection) => new IntegrationError("not-configured",c.name + " 연결의 Extension이 꺼져 있습니다. 설정의 Extension에서 확인하세요.");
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
            if (!connected.some(c => c.id === repository)) throw Object.assign(new Error("Unknown repository."),{code:"unknown-repository"});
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
            profile:plan.profile,client,cols:120,rows:32,requestId,title,...(prompt === undefined ? {} : {prompt:{text:prompt,mode:"terminal"}})}).catch((error: unknown) => {
                if ((error as {code?: string}).code !== "environment-not-ready") throw error;
                throw Object.assign(new Error((error as Error).message),{code:"environment-not-ready",details:{path:folder(plan.project,checkout)}});
            })).id,
        // An agent on this computer uses the login of the computer. No CCC profile tells its limit.
        capacity:async plan => plan.runtime === "shell" || plan.environment === "local" || !services.accounts ? {available:true} : services.accounts.capacity(plan.profile,plan.runtime),
        describe:error => ({code:(error as {code?: string}).code,message:((error as Error).message ?? "").slice(0,500),details:(error as {details?: unknown}).details}),
        changed:notify,ended:() => ending.signal.aborted,report,now:Date.now,id:randomUUID,
    });

    const unit = options.watchUnitMs ?? 1000;
    /** One loop, used by the page's watches and by the automation trigger. */
    function watchIssues(c: string, query: string, everySeconds: number, signal: AbortSignal, found: (page: Awaited<ReturnType<Service["search"]>>) => Promise<void> | void, failed: (error: unknown, at: number) => void) {
        let current = signal;
        return follow({everySeconds:everySeconds * unit / 1000},{found,failed,
            search() { current = AbortSignal.any([signal,life(c)]); return open(connection(c)).search(query,wanted(c),shown,signal); },
            wait:milliseconds => pause(milliseconds,current),ended:() => signal.aborted,retryAt:error => error instanceof IntegrationError ? error.retryAt : undefined,now:Date.now,random:Math.random});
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
            void watchIssues(w.connection,w.query,w.everySeconds,end.signal,async page => {
                const before = status.get(w.id);
                watched(w);
                status.set(w.id,{at:Date.now(),count:page.issues.length,complete:page.complete});
                if (before?.count !== page.issues.length || before.error) changed();
                if (w.autoStart) await starter.offer(w.connection,w.id,page);
            },(error,nextAt) => {
                watched(w,error);
                status.set(w.id,{at:Date.now(),error:error instanceof IntegrationError ? error.message : "확인하지 못했습니다.",nextAt});
                if (!(error instanceof IntegrationError)) report(error);
                changed();
            }).catch(report);
        }
    }
    const look = (force = false) => void starter.pump(force).catch(report);
    const stopEvents = events.subscribe(e => { if (e.type === "session.ended" && !ending.signal.aborted) look(); });
    let tick: NodeJS.Timeout | undefined, stopExtensions: (() => void) | undefined, usable = new Set<string>(), offered = "";
    /** An extension was installed, updated or turned off. Its connections come and go with it. */
    function extensionsChanged() {
        if (ending.signal.aborted) return;
        const kinds = addedKinds(services.extensions), now = JSON.stringify(kinds);
        if (now === offered) return;
        offered = now;
        const own = settings.read().connections.filter(c => kinds.some(k => k.kind === c.kind)).map(c => c.id), back = own.filter(id => !usable.has(id));
        usable = new Set(own);
        // Known also while the extension is off.
        const offers = (c: Connection) => { const kind = kinds.find(k => k.kind === c.kind); return kind ? kind.provider !== undefined : c.repositories; };
        if (settings.read().connections.some(c => c.repositories !== offers(c))) settings.update(s => { for (const c of s.connections) c.repositories = offers(c); });
        contributed();
        // Their watches would otherwise rest until the pause after the last failure is over.
        for (const id of back) renew(id);
        if (back.length) look(true);
        changed();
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
        const found = records.read().find(r => r.id === id);
        if (!found) throw new IntegrationError("not-found","이슈 기록이 없습니다.");
        return found;
    }
    const forge = (c: Connection, signal?: AbortSignal) => {
        if (isExtension(c.kind) && !added(c)) throw turnedOff(c);
        const found = open(c).mergeRequests?.(signal);
        if (!found) throw new IntegrationError("unsupported",c.name + "에는 병합 요청이 없습니다.");
        return found;
    };
    const branches = ({repository,source,target}: NewMergeRequest) => JSON.stringify([repository,source,target]);
    /** The user may correct where a connection leads, also in the settings of its extension. A list from one place says nothing about another one. */
    function placeOf(c: Connection) {
        const kind = isExtension(c.kind) ? added(c) : undefined;
        return JSON.stringify([c.baseUrl,kind ? placeValues(c,kind,services.extensions!) : null]);
    }
    /** Creations of this server without a clear answer. `by`: who sent it. `before`: what was listed at `place` then. `told`: who knows that it is unclear, and under which request ID.
     *  `over`: it holds nobody else back any more, and stays only for the answer to those in `told`. `found`: that answer, if somebody else saw it first. */
    interface Unclear { connection: string; address: string; place: string; branches: string; by?: string; before?: string[]; told: Map<string,string>; over?: boolean; found?: MergeRequest }
    const unclear = new Set<Unclear>(), turns = new Map<string,Promise<unknown>>();
    /** Two connections may lead to the same service. */
    const related = (c: Connection, request: NewMergeRequest) => [...unclear].filter(u => u.branches === branches(request) && (u.connection === c.id || u.address !== "" && u.address === c.baseUrl));
    /** The one that `asker` was told about, or else the one that holds everybody back. */
    function unclearOf(c: Connection, request: NewMergeRequest, asker: Asker | undefined) {
        const all = related(c,request);
        return all.find(u => asker && u.told.has(asker.by)) ?? all.find(u => !u.over);
    }
    function forget(u: Unclear, asker: Asker | undefined) {
        if (asker) u.told.delete(asker.by);
        if (!u.told.size) unclear.delete(u);
    }
    /** `asker` goes on with something newer. The others still get the answer to what they asked about. */
    function passed(c: Connection, request: NewMergeRequest, asker: Asker | undefined) { for (const u of related(c,request)) { u.over = true; forget(u,asker); } }
    async function attempt(c: Connection, request: NewMergeRequest, asker: Asker | undefined, wait: (milliseconds: number) => Promise<void>, signal?: AbortSignal) {
        signal?.throwIfAborted();
        let known = unclearOf(c,request,asker), before = asker && known?.told.get(asker.by);
        // Who was told and comes with a new request ID decided to send it again. That says nothing about a later one of somebody else.
        if (known && before !== undefined && before !== asker!.requestId) {
            const decided = known;
            forget(decided,asker);
            known = unclearOf(c,request,asker);
            if (known === decided) known = undefined;
            before = undefined;
        }
        if (known) {
            const found = await created(c,request,known);
            // A merged or closed one answers only who asked for it. Others have new work.
            if (typeof found === "object" && (found.result.state === "open" || before !== undefined)) return found.result;
            if (typeof found === "object") { known.found = found.result; passed(c,request,asker); }
            // GitHub and GitLab refuse a second open request themselves.
            else if (isExtension(c.kind)) {
                if (asker) known.told.set(asker.by,asker.requestId);
                throw new IntegrationError("unconfirmed","같은 병합 요청을 이미 보냈고 결과를 아직 알 수 없습니다. 원격 저장소를 확인하세요.");
            }
        }
        const place = placeOf(c), at = forge(c,signal);
        let sent: {before?: string[]} | undefined;
        try {
            const made = await ensureMergeRequest({create:at.create,async list(...asked) {
                const all = await at.list(...asked);
                // The settings of an extension may change while the answer is awaited. A closed one at the new place may be an old one.
                return placeOf(c) === place ? all : all.filter(m => m.state === "open");
            }},request,wait,before => { sent = {before}; });
            passed(c,request,asker);
            return made;
        } catch (error) {
            if (sent && error instanceof IntegrationError && error.code === "unconfirmed") {
                passed(c,request,asker);
                unclear.add({connection:c.id,address:c.baseUrl,place,branches:branches(request),by:asker?.by,...sent,told:new Map(asker ? [[asker.by,asker.requestId]] : [])});
            }
            throw error;
        }
    }
    /** One after the other for the same branches. Two at once would both find nothing and both create. */
    function ensure(c: Connection, request: NewMergeRequest, asker: Asker | undefined, wait: (milliseconds: number) => Promise<void>, signal?: AbortSignal) {
        const key = branches(request), made = (turns.get(key) ?? Promise.resolve()).then(() => attempt(c,request,asker,wait,signal));
        const turn = made.then(() => undefined,() => undefined).then(() => { if (turns.get(key) === turn) turns.delete(key); });
        turns.set(key,turn);
        return made;
    }
    /** GitHub and GitLab refuse a second open request themselves, so after a restart theirs may be sent again. Nobody knows that of an extension. */
    async function created(c: Connection, request: NewMergeRequest, known: Unclear | undefined): ReturnType<typeof findCreated> {
        const here = known?.place === placeOf(c) ? known : undefined;
        return here?.found ? {result:here.found} : findCreated(forge(c),request,!isExtension(c.kind) && !known,here?.before);
    }
    /** For the question of a run. It also says when somebody else sent the request. */
    async function findFor(c: Connection, request: NewMergeRequest, asker: Asker): ReturnType<typeof findCreated> {
        const known = unclearOf(c,request,asker), found = await created(c,request,known);
        if (!found && known && known.by !== asker.by) throw new IntegrationError("unconfirmed","같은 병합 요청을 다른 실행이나 화면에서 먼저 보냈고 그 결과를 아직 모릅니다.");
        return found;
    }
    /** The store of operations understands only translated errors. It keeps an unclear outcome open and looks again under the same ID.
     *  `check` runs before anything is sent. It says nothing about an earlier attempt, so that one is looked up first. */
    const mergeRequest = ({requestId,by}: Asker, c: Connection, request: NewMergeRequest, check?: () => Promise<void>) => operations.run(requestId,JSON.stringify(["merge-request",c.id,branches(request)]),
        () => translated(async () => { await check?.(); return ensure(c,request,{requestId,by},ms => delay(ms)); }),
        () => translated(async () => {
            const unknown = "병합 요청이 만들어졌는지 아직 알 수 없습니다. ";
            const found = await created(c,request,unclearOf(c,request,{requestId,by})).catch((error: unknown) => {
                if (!(error instanceof IntegrationError)) report(error);
                throw new IntegrationError("unconfirmed",unknown + (error instanceof IntegrationError ? error.message : "원격 저장소를 확인하지 못했습니다."));
            });
            if (!found) throw new IntegrationError("unconfirmed",unknown + "원격 저장소에 없으면 이 이슈의 병합 요청을 닫았다가 다시 열어 새로 만드세요.");
            return found;
        }));

    return {
        connection,choose,tracks,hosts,titleOf:(c: Connection) => added(c)?.title,open,wanted,repositories,starter,watchIssues,mergeRequest,forge,
        ensure:(c: Connection, request: NewMergeRequest, signal: AbortSignal, asker?: Asker) => ensure(c,request,asker,ms => pause(ms,signal),signal),findCreated:findFor,
        config:() => settings.read(),
        eventId:(c: Connection, me: string | undefined, issue: Issue) => assignmentId(c,issue,me),
        assignments,report,now:Date.now,
        decide:(issue: Issue, connection: string) => decide(settings.read().mapping,issue,connection),
        async state() {
            const {connections,watches,limit,mapping,revision} = settings.read(), kinds = addedKinds(services.extensions);
            return {connections:connections.map(c => isExtension(c.kind) ? {...c,token:kinds.some(k => k.kind === c.kind),saved:Object.keys(ownSecrets(c)),tracks:tracks(c)} : {...c,token:secrets.has(c),tracks:true}),
                kinds:kinds.map(({kind,title,settings}) => ({kind,title,settings:settings.map(s => s.type === "secret" ? {...s,default:undefined} : s)})),limit,mapping,revision,
                watches:watches.map(w => ({...w,status:status.get(w.id)})),records:(await starter.overview()).map(view)};
        },
        view,
        async saveConnection({settings:entered,...input}: Omit<Connection,"id"> & {id?: string}) {
            const next: Connection = {...input,id:input.id ?? randomUUID()};
            if (isExtension(next.kind)) {
                const kind = added(next);
                if (!kind) throw new IntegrationError("not-configured","이 연결의 Extension이 꺼져 있습니다. 설정의 Extension에서 켠 뒤 저장하세요.");
                const values = readSettings(kind,entered ?? {});
                next.settings = values.settings;
                next.baseUrl = values.address;
                next.repositories = kind.provider !== undefined;
                delete next.email;
            } else next.baseUrl = serviceAddress(input.baseUrl);
            if (next.kind === "jira-cloud" && !next.email) throw new IntegrationError("invalid","Jira Cloud에는 계정 이메일이 필요합니다.");
            const before = settings.read().connections.find(c => c.id === next.id);
            if (input.id && !before) throw new IntegrationError("not-found","연결이 없습니다.");
            const commit = () => settings.update(s => {
                if (s.connections.some(c => c.id !== next.id && c.name === next.name)) throw new IntegrationError("invalid","같은 이름의 연결이 있습니다.");
                const at = s.connections.findIndex(c => c.id === next.id);
                if (at < 0) s.connections.push(next); else s.connections[at] = next;
            });
            if (before) await starter.move(before,next,commit); else { commit(); await starter.adopt([next]); }
            // The token of another address is of no use any more.
            if (!secrets.has(next)) secrets.remove(next.id);
            renew(next.id);
            contributed();
            look(true);
            changed();
            return next;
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
            changed();
        },
        /** `address`: what the user saw next to the token field. Another page may have changed it since. */
        setToken(id: string, entered?: string | Record<string,string>, address?: string) {
            const c = connection(id), extended = isExtension(c.kind);
            let token = typeof entered === "string" ? entered : undefined;
            if (entered !== undefined && extended !== (typeof entered === "object")) throw new IntegrationError("invalid","이 연결에 맞지 않는 값입니다.");
            if (typeof entered === "object") {
                if (Object.keys(entered).some(key => !added(c)?.settings.some(s => s.key === key && s.type === "secret"))) throw new IntegrationError("invalid","이 연결에 없는 비밀값입니다.");
                token = JSON.stringify({...ownSecrets(c),...entered});
            }
            if (token !== undefined && (address === undefined || (extended ? address : serviceAddress(address)) !== c.baseUrl)) throw new IntegrationError("changed","연결의 주소가 바뀌었습니다. 주소를 확인한 뒤 토큰을 다시 입력하세요.");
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
            tick = setInterval(() => look(),options.tickMs ?? 30000);
            tick.unref();
            starter.recover();
        },
        stop() {
            ending.abort();
            clearInterval(tick);
            stopEvents();
            stopExtensions?.();
            watchAll();
        },
    };
    /** Without the IDs that make a repetition safe. They are of no use to the page. */
    function view({prepareId:_prepare,startId:_start,existing:_existing,...record}: IssueRecord & {main?: MainSession}) { return record; }
}
export type Integration = ReturnType<typeof createIntegration>;
