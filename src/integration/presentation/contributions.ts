import type { AutomationStep, AutomationTrigger, Contributions, IssueTracker, RepositoryProvider, Setting, StepContext } from "@ccc/extension-sdk";
import type { ExtensionService } from "../../server/presentation/services.js";
import { translated } from "../adapters/errors.js";
import { silence } from "../application/index.js";
import type { Integration } from "../composition/integration.js";
import { IntegrationError, isExtension, issueKey, repairOf, type Connection, type ConnectionKind, type IntegrationCode, type Issue, type IssueRecord, type Repair } from "../domain/index.js";
import { issueMergeInput, mergeInput, stepInput, triggerInput } from "./schemas.js";

const version = "1.0.0";
/** After these nobody knows yet what is true, neither at the service nor about open sessions (`in-use`). */
const undecided: ReadonlySet<IntegrationCode> = new Set<IntegrationCode>([...silence,"failed","in-use"]);
const connection: Setting = {key:"connection",title:"연결 이름",type:"text",description:"비워 두면 하나뿐인 연결을 사용합니다. 주소와 토큰은 설정의 연동에서 관리합니다."};
/** Every field has a title, because the editor shows it to the user. */
const text = (title: string, more: object = {}) => ({type:"string",title,...more});
const issueSchema = {type:"object",title:"이슈",required:["key","title","url","status","fields"],properties:{key:text("이슈 키"),title:text("제목"),url:text("주소"),status:text("상태"),fields:{type:"object",title:"필드"}}};
const branches = {source:text("작업 브랜치"),target:text("대상 브랜치")}, checkout = text("작업 폴더");
const mergeSchema = {type:"object",title:"병합 요청",required:["id","url","state","source","target"],properties:{id:text("번호"),url:text("주소"),state:{enum:["open","merged","closed"],title:"상태"},...branches}};
const issueInput = text("이슈 키",{description:"예: {{issue.key}}"}), connectionInput = text("연결 이름",{description:"비워 두면 하나뿐인 연결을 사용합니다."}), written = {title:text("제목"),body:text("본문")};

/** Keeps the feature usable when no extension service exists. Offers the same removal. */
export function localRegistry(): Pick<ExtensionService,"registerBuiltin" | "list" | "changed" | "settings"> {
    const all = new Map<string,{version: string; contributions: Partial<{[K in keyof Contributions]: Contributions[K][]}>}>();
    return {
        registerBuiltin(id,version,contributions) {
            all.set(id,{version,contributions});
            return () => { all.delete(id); };
        },
        changed:() => () => undefined,
        settings:() => ({}),
        list:kind => [...all].flatMap(([id,{version,contributions}]) => (contributions[kind] ?? []).map(c => ({...c,extension:{id,version}}))) as never,
    };
}

export function register(registry: Pick<ExtensionService,"registerBuiltin">, integration: Integration) {
    const {choose,open,wanted,tracks,hosts} = integration;
    const of = (...kinds: ConnectionKind[]) => (c: Connection) => kinds.includes(c.kind);
    function tracker(id: string, title: string, kinds: ConnectionKind[]): IssueTracker {
        const fit = of(...kinds);
        return {id,title,settings:[connection],
            search:(settings,query,signal) => translated(async () => { const c = choose(settings.connection,fit); return (await open(c).search(query,wanted(c.id),200,signal)).issues; }),
            get:(settings,key,signal) => translated(() => { const c = choose(settings.connection,fit); return open(c).get(issueKey(c.kind,key),wanted(c.id),signal); })};
    }
    function connections(fit: (c: Connection) => boolean) {
        // Unreadable settings must not keep the server from starting.
        try { return integration.config().connections.filter(fit); } catch (error) { integration.report(error); return []; }
    }
    /** A provider that stands for a connection, with its settings and token. */
    const make = (own: string, name: string, find: (name: unknown) => Connection): RepositoryProvider => ({id:own,title:name,settings:[connection],
        search:(settings,query,signal) => translated(() => {
            const c = find(settings.connection), {repositories} = open(c);
            if (!repositories) throw new IntegrationError("not-configured",c.name + " 연결의 Extension이 꺼져 있습니다. 설정의 Extension에서 확인하세요.");
            return repositories(query,signal);
        }),
        findMergeRequest:(settings,repository,source,signal) => translated(async () => {
            const found = await integration.forge(find(settings.connection),signal).list(repository,source);
            return found.find(m => m.state === "open") ?? found[0];
        }),
        createMergeRequest:(settings,request,signal) => translated(() => integration.ensure(find(settings.connection),request,signal))});
    const each = (all: Connection[], title: (c: Connection) => string) => all.map(c => make(c.kind + ":" + c.id,title(c),() => choose(c.id,() => true)));
    /** One entry per connection, so a search that names only the provider knows which one is meant. */
    function providers(id: "github" | "gitlab", title: string): RepositoryProvider[] {
        const all = connections(of(id));
        return all.length < 2 ? [make(id,title,name => choose(name,of(id)))] : each(all,c => title + " (" + c.name + ")");
    }
    const trigger: AutomationTrigger = {id:"issue.assigned",title:"이슈 할당",
        settings:[connection,{key:"query",title:"조건 (JQL 또는 검색식)",type:"text"},{key:"everySeconds",title:"확인 간격 (초)",type:"number",default:300}],
        output:{type:"object",required:["issue","connection"],properties:{issue:issueSchema,connection:text("연결")}},
        watch(settings,emit,signal) {
            const {connection:name,query,everySeconds} = triggerInput.parse(settings);
            const c = choose(name,tracks);
            let me: string | undefined;
            const pass = integration.assignments((issue: Issue) => integration.eventId(c,me,issue),event => emit({id:event.id,data:{issue:event.data,connection:c.id}}));
            void integration.watchIssues(c.id,query,everySeconds,signal,async page => {
                me ??= (await open(c).me?.(signal))?.id;
                pass(page);
            },() => undefined).catch(integration.report);
        }};
    /** Without a clear answer of the service nothing is decided, and trying again adds nothing twice. So the run looks again instead of ending. */
    function later(error: unknown, run: string, c: Connection) {
        if (!(error instanceof IntegrationError) || !undecided.has(error.code)) throw error;
        // Only the user can end these, so they have to be told.
        return repair("integration:" + run + ":" + c.id,error.message,repairOf(error.code),error.retryAt);
    }
    const repair = (key: string, question: string, cause: Repair | undefined, until = 0) =>
        ({wait:{reason:cause ? "limit" as const : "time" as const,...(cause ? {cause} : {}),key,question,until:Math.max(until,integration.now() + 60000)}});
    /** The integration publishes this event whenever the issue is no longer waiting, so a run that waits with this key looks again at once. */
    const eventKey = (r: IssueRecord) => "integration.issue:" + r.id;
    const start: AutomationStep = {id:"issue.start",title:"이슈 개발 시작",effect:"write",
        input:{type:"object",required:["issue"],properties:{issue:issueInput,connection:connectionInput}},
        output:{type:"object",required:["issue","state","project","session"],properties:{issue:text("이슈 키"),state:text("상태"),project:text("프로젝트"),session:text("세션"),
            checkouts:{type:"array",title:"작업 폴더",items:{type:"object",required:["checkout"],properties:{checkout,branch:text("브랜치"),base:text("기준 브랜치")}}}}},
        async preview(input) {
            const {issue:key,connection:name} = stepInput.parse(input), c = choose(name,tracks);
            return integration.decide(await open(c).get(issueKey(c.kind,key),wanted(c.id)),c.id);
        },
        // Looks again on every attempt. The issue itself makes the repetition harmless.
        async execute(input,{run,signal}) {
            const {issue:key,connection:name} = stepInput.parse(input), c = choose(name,tracks);
            let record: IssueRecord;
            try { record = await integration.starter.start(c.id,key,"auto",undefined,signal); } catch (error) { return later(error,run,c); }
            if (record.state === "started") return {output:started(record)};
            // Another run that wanted the same issue was cancelled while both waited for it. This one asks again.
            if (record.withdrawn) return {wait:{reason:"time" as const,key:eventKey(record),question:"이슈를 다시 준비합니다.",until:integration.now() + 1000}};
            if (record.repair) return repair(eventKey(record),record.text ?? "",record.repair,record.until);
            if (record.state === "failed" || record.state === "dismissed") throw new IntegrationError("refused",record.text ?? record.key + "의 시작을 취소했습니다.");
            const reason = record.reason === "limit" || record.reason === "account" ? "limit" as const : "time" as const;
            const cause = record.reason === "limit" ? "places" as const : record.reason === "account" ? "account" as const : record.reason === "mapping" || record.reason === "copy" ? "setup" as const : undefined;
            return {wait:{reason,...(cause ? {cause} : {}),key:eventKey(record),question:(record.text ?? "이슈를 준비하고 있습니다.") + (record.reason === "mapping" ? " 설정의 연동에서 매핑을 확인하세요." : ""),
                // The events of the issue wake the run at once. This is for a mapping that somebody corrected in the tracker or repository.
                until:Math.max(record.until ?? 0,integration.now() + (cause === "setup" ? 300000 : 60000))}};
        },
        /** Without this the queue would start the issue later, although the user stopped the run. */
        async cancel(input) {
            const {issue:key,connection:name} = stepInput.parse(input), {starter} = integration;
            // Only an ID still means the same connection. A name may belong to another one now, so then the key alone tells what is in the queue.
            // Another run that still wants one of these issues asks for it again.
            const exact = integration.config().connections.find(c => c.id === name);
            for (const {id,key:own} of starter.open(key)) if (!exact || starter.find(exact.id,own)?.id === id) await starter.withdraw(id);
        },
        async reconcile(input) {
            const {issue:key,connection:name} = stepInput.parse(input), c = choose(name,tracks);
            const record = integration.starter.find(c.id,issueKey(c.kind,key));
            return record?.state === "started" ? {output:started(record)} : "not-done";
        }};
    const started = (r: IssueRecord) => ({issue:r.key,state:"started",project:r.plan!.project,session:r.session!,
        checkouts:(r.checkouts ?? []).map(({checkout,branch,base}) => ({checkout,...(branch ? {branch} : {}),...(base ? {base} : {})}))});
    const asker = ({run,step,requestId}: StepContext) => ({by:run + "|" + step,requestId});
    const merge: AutomationStep = {id:"merge-request.create",title:"병합 요청 만들기",effect:"write",
        input:{type:"object",required:["repository","source","target","title"],properties:{repository:text("저장소",{description:"예: 그룹/이름"}),...branches,...written,connection:connectionInput}},output:mergeSchema,
        async execute(input,context) {
            const {connection:name,...request} = mergeInput.parse(input);
            return {output:await integration.mergeRequest(asker(context),choose(name,hosts),request)};
        },
        async reconcile(input,context) {
            const {connection:name,...request} = mergeInput.parse(input);
            const found = await integration.findCreated(choose(name,hosts),request,asker(context));
            return typeof found === "object" ? {output:found.result} : found;
        }};
    const proposed = (input: unknown) => {
        const {connection:name,issue,...rest} = issueMergeInput.parse(input), c = choose(name,tracks), key = issueKey(c.kind,issue);
        return {c,title:rest.title ?? key,body:rest.body,all:() => integration.proposals(c,key)};
    };
    /** Attempts of this server whose result is uncertain: what was sent without an answer, by folder. The user may correct the connection meanwhile, so only its ID is kept. */
    const sent = new Map<string,Map<string,{connection: string; repository: string; source: string; target: string}>>();
    /** Repositories and branches come from the start of the issue, so a rule does not repeat the mapping. */
    const mergeAll: AutomationStep = {id:"issue.merge-requests",title:"이슈의 병합 요청 만들기",effect:"write",
        input:{type:"object",required:["issue"],properties:{issue:issueInput,...written,connection:connectionInput}},
        output:{type:"object",required:["requests","skipped"],properties:{requests:{type:"array",title:"병합 요청",items:mergeSchema},skipped:{type:"array",title:"건너뛴 폴더",items:{type:"object",required:["checkout","note"],properties:{checkout,note:text("이유")}}}}},
        preview:async input => ({repositories:(await proposed(input).all()).map(({checkout,...p}) => "note" in p ? {checkout,note:p.note} : {checkout,repository:p.repository,source:p.source,target:p.target})}),
        // An open request for the same branches is looked up first, so a repetition adds nothing.
        async execute(input,context) {
            const {signal,run,requestId} = context, open: NonNullable<ReturnType<typeof sent.get>> = new Map();
            sent.delete(requestId);
            const {c,title,body,all} = proposed(input), requests = [], skipped: {checkout: string; note: string}[] = [];
            /** What keeps a folder waiting. The others go first. */
            let held: {error: unknown; at: Connection} | undefined, off: IntegrationError | undefined, unclear: IntegrationError | undefined;
            for (const p of await all()) {
                signal.throwIfAborted();
                if ("note" in p) {
                    if (p.error) held ??= {error:p.error,at:c}; else skipped.push({checkout:p.checkout,note:p.note});
                    off ??= p.off;
                    continue;
                }
                const {checkout,connection:at,...where} = p;
                try { requests.push({...await integration.ensure(at,{...where,title,body},signal,asker(context)),repository:where.repository,checkout}); }
                catch (error) {
                    // A repository without a pushed change must not stop the others.
                    if (error instanceof IntegrationError && error.code === "unconfirmed") { unclear ??= error; open.set(checkout,{connection:at.id,...where}); }
                    else if (!(error instanceof IntegrationError) || !["exists","refused","not-found"].includes(error.code)) held ??= {error,at};
                    else skipped.push({checkout,note:error.message});
                }
            }
            // First of all: a run that only waited would come back and send it again.
            if (unclear) { sent.set(requestId,open); throw unclear; }
            if (held) return later(held.error,run,held.at);
            // It may have nothing to do with this issue, so it is only waited for when nothing else could be done.
            if (!requests.length && off) return later(off,run,c);
            if (!requests.length) throw new IntegrationError("refused","병합 요청을 만들지 못했습니다. " + [...new Set(skipped.map(s => s.note))].join(" "));
            return {output:{requests,skipped}};
        },
        async reconcile(input,context) {
            const {requestId} = context;
            const {title,body,all} = proposed(input), requests = [], skipped: {checkout: string; note: string}[] = [], unknown: string[] = [];
            // After a restart nobody knows what was sent. Then every folder without a clear answer counts.
            const open = sent.get(requestId);
            let missing = false;
            for (const now of await all()) {
                const own = open?.get(now.checkout), p = own ?? now;
                if ("note" in p) {
                    // The request may have gone through this connection.
                    if (!open && (p.error || p.off)) unknown.push(p.note);
                    else if (p.error) missing = true; else skipped.push({checkout:p.checkout,note:p.note});
                    continue;
                }
                const {checkout} = now, {repository,source,target} = p, where = {repository,source,target};
                let found: Awaited<ReturnType<typeof integration.findCreated>>, reason = "";
                try { found = await integration.findCreated(typeof p.connection === "string" ? integration.connection(p.connection) : p.connection,{...where,title,body},asker(context)); }
                catch (error) { if (!(error instanceof IntegrationError)) throw error; reason = " " + error.message; }
                if (typeof found === "object") requests.push({...found.result,repository:where.repository,checkout});
                else if (open ? own : found === undefined) unknown.push(where.repository + " (" + where.source + " → " + where.target + ")" + reason);
                else missing = true;
            }
            // One is enough: running the step again would send its request again.
            if (unknown.length) throw new IntegrationError("unconfirmed","결과를 모르는 병합 요청: " + unknown.join(", "));
            if (!requests.length || missing) return "not-done";
            sent.delete(requestId);
            return {output:{requests,skipped}};
        }};
    const git = ["github","gitlab"] as const, titles = {github:"GitHub",gitlab:"GitLab"};
    const offered = new Map<string,{names: string; remove(): void}>();
    let offering = false;
    /** Again after the connections or extensions changed. An unchanged list stays registered. */
    function offer() {
        // A registration tells everybody that the list changed, this function included.
        if (offering) return;
        offering = true;
        try {
            const extended = each(connections(c => isExtension(c.kind) && hosts(c)),c => {
                // The extension itself is in the list too. It does not know the address and token of the connection.
                const title = integration.titleOf(c) ?? c.name;
                return title + (c.name === title ? " (연동)" : " (" + c.name + ")");
            });
            for (const [id,repositoryProviders,issueTrackers] of [...git.map(id => [id,providers(id,titles[id]),[tracker(id,titles[id] + " Issues",[id])]] as const),["connected-repositories",extended,[]] as const]) {
                const names = JSON.stringify(repositoryProviders.map(p => [p.id,p.title])), known = offered.get(id);
                if (known?.names === names) continue;
                known?.remove();
                offered.set(id,{names,remove:repositoryProviders.length ? registry.registerBuiltin(id,version,{issueTrackers:[...issueTrackers],repositoryProviders}) : () => undefined});
            }
        } finally { offering = false; }
    }
    offer();
    integration.onConnections(offer);
    const removals = [
        registry.registerBuiltin("jira",version,{issueTrackers:[tracker("jira","Jira",["jira-cloud","jira-server"])]}),
        registry.registerBuiltin("issue-work",version,{triggers:[trigger],steps:[start,mergeAll,merge]}),
    ];
    return () => { for (const {remove} of offered.values()) remove(); for (const remove of removals) remove(); };
}
