import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { FeatureContext } from "../../server/presentation/feature.js";
import { assignments, createStarter, ensureMergeRequest, findCreated, follow } from "../application/index.js";
import { describeCheckout, hasBranch, mergeTarget } from "../adapters/checkout.js";
import { serviceAddress, type HttpOptions } from "../adapters/http.js";
import { service, type Service } from "../adapters/service.js";
import { recordStore, secretStore, settingsStore } from "../adapters/store.js";
import { assignmentId, checkMapping, decide, fieldsOf, IntegrationError, issueKey, repositoryAt, type Connection, type ConnectionKind, type Issue, type IssueRecord,
    type MainSession, type Mapping, type NewMergeRequest, type PreparedCheckout, type StartPlan, type Watch } from "../domain/index.js";
import type { RecordChange } from "../ports/index.js";

export interface IntegrationOptions extends HttpOptions { tickMs?: number; watchUnitMs?: number }
const shown = 200;

/** Connects trackers, mapping and the services of this server. Idle until the user configures something. */
export function createIntegration(context: FeatureContext, options: IntegrationOptions = {}) {
    const {projects,sessions,services,events,operations,report} = context;
    const settings = settingsStore(), records = recordStore(), secrets = secretStore();
    const client = randomUUID(), ending = new AbortController();
    /** Everything that uses a connection as it is now. Ends when its address or token changes. */
    const lives = new Map<string,AbortController>(), cache = new Map<string,Service>();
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
    /** Extensions and rules name a connection by name or ID. One alone needs no name. */
    function choose(name: unknown, kinds?: ConnectionKind[]) {
        const all = settings.read().connections.filter(c => !kinds || kinds.includes(c.kind));
        const wanted = typeof name === "string" ? name.trim() : "";
        const found = wanted ? all.filter(c => c.id === wanted || c.name === wanted) : all;
        if (found.length !== 1) throw new IntegrationError("not-configured",all.length ? "사용할 연결의 이름을 지정하세요." : "연동 설정에서 먼저 연결하세요.");
        return found[0];
    }
    function open(c: Connection): Service {
        const known = cache.get(c.id);
        if (known) return known;
        const made = service(c,() => {
            const token = secrets.read(c);
            if (!token) throw new IntegrationError("not-configured",c.name + "의 토큰을 저장하세요.");
            return token;
        },{...options,signal:life(c.id)});
        cache.set(c.id,made);
        return made;
    }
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
    const waitsForPlace = new Map<string,string>();
    function notify(changes: RecordChange[]) {
        changed();
        for (const {before,after} of changes) try {
            const r = after ?? before!, key = "integration:" + r.id, project = r.plan?.project;
            // Runs of automations that wait for this issue look again.
            if (after && after.state !== before?.state && after.state !== "waiting" && after.state !== "starting")
                events.publish({type:"integration.issue",...(project ? {project} : {}),data:{id:after.id,issue:after.key,state:after.state}});
            if (after && needsUser(after)) {
                if (before?.state !== after.state || before.reason !== after.reason || before.text !== after.text)
                    services.inbox?.raise({key,kind:after.state === "failed" ? "failed" : "question",title:after.key + (after.state === "failed" ? " 시작 실패" : " 시작 대기"),
                        text:(after.text ?? "") + " 설정의 연동에서 확인하세요.",source:{feature:"integration",id:after.id},...(project ? {project} : {})});
            } else if (after?.state !== "starting" && (needsUser(before) || before?.state === "starting")) services.inbox?.close(key);
            if (!project) continue;
            // One notice for all issues that wait for the same thing.
            const shared = "integration:environment:" + project;
            if (after?.reason === "environment") {
                if (waitsForPlace.get(project) !== after.text) services.inbox?.raise({key:shared,kind:"question",title:"자동 시작 대기",text:after.text + " 준비되면 대기 중인 이슈를 시작합니다.",source:{feature:"integration",id:after.id},project});
                waitsForPlace.set(project,after.text ?? "");
            } else if ((before?.reason === "environment" || after?.state === "started") && after?.state !== "starting"
                && !records.read().some(r => r.reason === "environment" && r.plan?.project === project)) { waitsForPlace.delete(project); services.inbox?.close(shared); }
        } catch (error) { report(error); }
    }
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
        connected:(project,checkout) => projects.list(true).find(p => p.id === project)?.checkouts.some(c => c.id === checkout && c.state === "ready") === true,
        async continued(plan,branch) {
            const known = (await repositories(plan.project)).repositories;
            const found = await Promise.all(plan.repositories.map(async ({repository}) => {
                const [checkout] = known.find(r => r.id === repository)?.checkouts ?? [];
                return checkout !== undefined && await hasBranch(folder(plan.project,checkout),branch) ? [repository] : [];
            }));
            return found.flat();
        },
        open:async (requestId,plan,[checkout,...others],prompt) => (await sessions.start({project:plan.project,checkout,...(others.length ? {checkouts:others} : {}),environment:plan.environment,runtime:plan.runtime,
            profile:plan.profile,client,cols:120,rows:32,requestId,...(prompt === undefined ? {} : {prompt})})).id,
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
    const running = new Map<string,{meaning: string; end: AbortController}>();
    const status = new Map<string,{at: number; count?: number; complete?: boolean; error?: string; nextAt?: number}>();
    function watchAll() {
        const all = ending.signal.aborted ? [] : settings.read().watches.filter(w => w.enabled);
        for (const [id,{meaning,end}] of running) if (!all.some(w => JSON.stringify(w) === meaning)) { end.abort(); running.delete(id); status.delete(id); }
        for (const w of all) if (!running.has(w.id)) {
            const end = new AbortController();
            running.set(w.id,{meaning:JSON.stringify(w),end});
            void watchIssues(w.connection,w.query,w.everySeconds,end.signal,async page => {
                const before = status.get(w.id);
                status.set(w.id,{at:Date.now(),count:page.issues.length,complete:page.complete});
                if (before?.count !== page.issues.length || before.error) changed();
                if (w.autoStart) await starter.offer(w.connection,w.id,page);
            },(error,nextAt) => {
                status.set(w.id,{at:Date.now(),error:error instanceof IntegrationError ? error.message : "확인하지 못했습니다.",nextAt});
                if (!(error instanceof IntegrationError)) report(error);
                changed();
            }).catch(report);
        }
    }
    const look = (force = false) => void starter.pump(force).catch(report);
    const stopEvents = events.subscribe(e => { if (e.type === "session.ended" && !ending.signal.aborted) look(); });
    let tick: NodeJS.Timeout | undefined;

    /** The configured service that hosts this folder, with the branch that is checked out. */
    async function hosted(project: string, checkout: string) {
        const {remote,branch} = await describeCheckout(projects.resolve(project,checkout).cwd);
        for (const c of settings.read().connections) {
            const repository = remote && secrets.has(c) ? repositoryAt(c,remote) : undefined;
            if (repository) return {branch,connection:c,repository};
        }
        return {branch};
    }
    function recordOf(id: string) {
        const found = records.read().find(r => r.id === id);
        if (!found) throw new IntegrationError("not-found","이슈 기록이 없습니다.");
        return found;
    }
    const forge = (c: Connection, signal?: AbortSignal) => {
        const found = open(c).mergeRequests?.(signal);
        if (!found) throw new IntegrationError("unsupported",c.name + "에는 병합 요청이 없습니다.");
        return found;
    };
    const mergeRequest = (requestId: string, c: Connection, request: NewMergeRequest) => operations.run(requestId,JSON.stringify(["merge-request",c.baseUrl,request.repository,request.source,request.target]),
        () => ensureMergeRequest(forge(c),request,ms => delay(ms)),() => findCreated(forge(c),request));

    return {
        connection,choose,open,wanted,repositories,starter,watchIssues,mergeRequest,forge,
        ensure:(c: Connection, request: NewMergeRequest, signal: AbortSignal) => ensureMergeRequest(forge(c,signal),request,ms => pause(ms,signal)),
        findCreated:(c: Connection, request: NewMergeRequest) => findCreated(forge(c),request),
        config:() => settings.read(),
        eventId:(c: Connection, me: string | undefined, issue: Issue) => assignmentId(c,issue,me),
        assignments,report,now:Date.now,
        decide:(issue: Issue, connection: string) => decide(settings.read().mapping,issue,connection),
        async state() {
            const {connections,watches,limit,mapping,revision} = settings.read();
            return {connections:connections.map(c => ({...c,token:secrets.has(c)})),limit,mapping,revision,
                watches:watches.map(w => ({...w,status:status.get(w.id)})),records:(await starter.overview()).map(view)};
        },
        view,
        async saveConnection(input: Omit<Connection,"id"> & {id?: string}) {
            const next: Connection = {...input,id:input.id ?? randomUUID(),baseUrl:serviceAddress(input.baseUrl)};
            if (next.kind === "jira-cloud" && !next.email) throw new IntegrationError("invalid","Jira Cloud에는 계정 이메일이 필요합니다.");
            const before = settings.read().connections.find(c => c.id === next.id);
            if (input.id && !before) throw new IntegrationError("not-found","연결이 없습니다.");
            const commit = () => settings.update(s => {
                if (s.connections.some(c => c.id !== next.id && c.name === next.name)) throw new IntegrationError("invalid","같은 이름의 연결이 있습니다.");
                const at = s.connections.findIndex(c => c.id === next.id);
                if (at < 0) s.connections.push(next); else s.connections[at] = next;
            });
            if (before) await starter.move(before,next,commit); else commit();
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
            changed();
        },
        /** `address`: what the user saw next to the token field. Another page may have changed it since. */
        setToken(id: string, token?: string, address?: string) {
            const c = connection(id);
            if (token !== undefined && (address === undefined || serviceAddress(address) !== c.baseUrl)) throw new IntegrationError("changed","연결의 주소가 바뀌었습니다. 주소를 확인한 뒤 토큰을 다시 입력하세요.");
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
                    const {branch,connection:at,repository} = await hosted(record.plan!.project,c.checkout);
                    const source = branch ?? c.branch;
                    if (!at) return {...base,source,note:"이 저장소의 GitHub 또는 GitLab 연결이 없습니다."};
                    if (!source) return {...base,repository,note:"브랜치에 있지 않습니다."};
                    if (source === c.base) return {...base,source,repository,note:"기준 브랜치에서 작업 중이라 병합 요청이 없습니다."};
                    return {...base,source,repository,connection:at.id,service:at.name,kind:at.kind,requests:await forge(at).list(repository,source)};
                } catch (error) { return {...base,note:error instanceof Error ? error.message : "확인하지 못했습니다."}; }
            }));
        },
        async createMerge(input: {id: string; checkout: string; connection: string; repository: string; source: string; target: string; title: string; body: string; requestId: string}) {
            const record = recordOf(input.id);
            if (!record.checkouts?.some(c => c.checkout === input.checkout)) throw new IntegrationError("not-found","이 이슈의 작업 폴더가 아닙니다.");
            const {branch,connection:at,repository} = await hosted(record.plan!.project,input.checkout);
            if (!at) throw new IntegrationError("not-configured","이 저장소의 GitHub 또는 GitLab 연결이 없습니다.");
            if (branch !== input.source) throw new IntegrationError("changed","작업 폴더의 브랜치가 바뀌었습니다. 다시 확인하세요.");
            // Whoever works in the folder can change its remote. Only the repository that the user saw is used.
            if (at.id !== input.connection || repository !== input.repository) throw new IntegrationError("changed","작업 폴더의 원격 저장소가 " + repository + "(으)로 바뀌었습니다. 다시 확인하세요.");
            const {source,target,title,body} = input;
            return mergeRequest(input.requestId,at,{repository,source,target,title,body});
        },
        /** What a finished issue can propose for merging, folder by folder. `note` says why one is left out. */
        async proposals(c: Connection, key: string) {
            const record = starter.find(c.id,key);
            if (!record?.checkouts?.length) throw new IntegrationError("not-found",key + "로 시작한 작업이 없습니다.");
            return Promise.all(record.checkouts.map(async ({checkout,base:target}) => {
                const {branch:source,connection:at,repository} = await hosted(record.plan!.project,checkout);
                const note = !at ? "이 저장소의 GitHub 또는 GitLab 연결이 없습니다." : !source ? "브랜치에 있지 않습니다." : !target ? "매핑에 대상 브랜치가 없습니다."
                    : source === target ? "기준 브랜치에서 작업 중입니다." : undefined;
                return note === undefined ? {checkout,connection:at!,repository:repository!,source:source!,target:target!} : {checkout,note};
            }));
        },
        onConnections(listener: () => void) { contributed = listener; },
        start() {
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
            watchAll();
        },
    };
    /** Without the IDs that make a repetition safe. They are of no use to the page. */
    function view({prepareId:_prepare,startId:_start,existing:_existing,...record}: IssueRecord & {main?: MainSession}) { return record; }
}
export type Integration = ReturnType<typeof createIntegration>;
