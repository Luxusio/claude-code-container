import type { AutomationStep, AutomationTrigger, Contributions, IssueTracker, RepositoryProvider, Setting } from "@ccc/extension-sdk";
import type { ExtensionService } from "../../server/presentation/services.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { Integration } from "../composition/integration.js";
import { IntegrationError, issueKey, type Connection, type ConnectionKind, type Issue, type IssueRecord } from "../domain/index.js";
import { issueMergeInput, mergeInput, stepInput, triggerInput } from "./schemas.js";

const version = "1.0.0";
const connection: Setting = {key:"connection",title:"연결 이름",type:"text",description:"비워 두면 하나뿐인 연결을 사용합니다. 주소와 토큰은 설정의 연동에서 관리합니다."};
const text = {type:"string"}, issueSchema = {type:"object",required:["key","title","url","status","fields"],properties:{key:text,title:text,url:text,status:text,fields:{type:"object"}}};
const mergeSchema = {type:"object",required:["id","url","state","source","target"],properties:{id:text,url:text,state:{enum:["open","merged","closed"]},source:text,target:text}};

/** The reason in the user's words, for the page as well as for other features. */
export async function translated<T>(work: () => Promise<T> | T): Promise<T> {
    try { return await work(); }
    catch (error) {
        if (error instanceof IntegrationError) throw new ServerError(error.code,error.message,error.retryAt === undefined ? undefined : {retryAt:error.retryAt});
        throw error;
    }
}

/** Keeps the feature usable when no extension service exists. Offers the same removal. */
export function localRegistry(): Pick<ExtensionService,"registerBuiltin"> & {list: ExtensionService["list"]} {
    const all = new Map<string,{version: string; contributions: Partial<{[K in keyof Contributions]: Contributions[K][]}>}>();
    return {
        registerBuiltin(id,version,contributions) {
            all.set(id,{version,contributions});
            return () => { all.delete(id); };
        },
        list:kind => [...all].flatMap(([id,{version,contributions}]) => (contributions[kind] ?? []).map(c => ({...c,extension:{id,version}}))) as never,
    };
}

export function register(registry: Pick<ExtensionService,"registerBuiltin">, integration: Integration) {
    const {choose,open,wanted} = integration;
    function tracker(id: string, title: string, kinds: ConnectionKind[]): IssueTracker {
        return {id,title,settings:[connection],
            search:(settings,query,signal) => translated(async () => { const c = choose(settings.connection,kinds); return (await open(c).search(query,wanted(c.id),200,signal)).issues; }),
            get:(settings,key,signal) => translated(() => { const c = choose(settings.connection,kinds); return open(c).get(issueKey(c.kind,key),wanted(c.id),signal); })};
    }
    /** One entry per connection, so a search that names only the provider knows which one is meant. */
    function providers(id: "github" | "gitlab", title: string): RepositoryProvider[] {
        let all: Connection[] = [];
        // Unreadable settings must not keep the server from starting.
        try { all = integration.config().connections.filter(c => c.kind === id); } catch (error) { integration.report(error); }
        const make = (own: string, name: string, find: (name: unknown) => Connection): RepositoryProvider => ({id:own,title:name,settings:[connection],
            search:(settings,query,signal) => translated(() => open(find(settings.connection)).repositories!(query,signal)),
            findMergeRequest:(settings,repository,source,signal) => translated(async () => {
                const found = await integration.forge(find(settings.connection),signal).list(repository,source);
                return found.find(m => m.state === "open") ?? found[0];
            }),
            createMergeRequest:(settings,request,signal) => translated(() => integration.ensure(find(settings.connection),request,signal))});
        return all.length < 2 ? [make(id,title,name => choose(name,[id]))] : all.map(c => make(id + ":" + c.id,title + " (" + c.name + ")",() => choose(c.id,[id])));
    }
    const trigger: AutomationTrigger = {id:"issue.assigned",title:"이슈 할당",
        settings:[connection,{key:"query",title:"조건 (JQL 또는 검색식)",type:"text"},{key:"everySeconds",title:"확인 간격 (초)",type:"number",default:300}],
        output:{type:"object",required:["issue","connection"],properties:{issue:issueSchema,connection:text}},
        watch(settings,emit,signal) {
            const {connection:name,query,everySeconds} = triggerInput.parse(settings);
            const c = choose(name);
            let me: string | undefined;
            const pass = integration.assignments((issue: Issue) => integration.eventId(c,me,issue),event => emit({id:event.id,data:{issue:event.data,connection:c.id}}));
            void integration.watchIssues(c.id,query,everySeconds,signal,async page => {
                me ??= (await open(c).me(signal)).id;
                pass(page);
            },() => undefined).catch(integration.report);
        }};
    const start: AutomationStep = {id:"issue.start",title:"이슈 개발 시작",effect:"write",
        input:{type:"object",required:["issue"],properties:{issue:{...text,description:"이슈 키. 예: {{issue.key}}"},connection:text}},
        output:{type:"object",required:["issue","state","project","session"],properties:{issue:text,state:text,project:text,session:text,
            checkouts:{type:"array",items:{type:"object",required:["checkout"],properties:{checkout:text,branch:text,base:text}}}}},
        async preview(input) {
            const {issue:key,connection:name} = stepInput.parse(input), c = choose(name);
            return integration.decide(await open(c).get(issueKey(c.kind,key),wanted(c.id)),c.id);
        },
        // Looks again on every attempt. The issue itself makes the repetition harmless.
        async execute(input,{signal}) {
            const {issue:key,connection:name} = stepInput.parse(input);
            const record = await integration.starter.start(choose(name).id,key,"auto",undefined,signal);
            if (record.state === "started") return {output:started(record)};
            // Another run that wanted the same issue was cancelled while both waited for it.
            if (record.withdrawn) return {wait:{reason:"time",key:eventKey(record),question:"이슈를 다시 준비합니다.",until:integration.now() + 1000}};
            if (record.state === "failed" || record.state === "dismissed") throw new IntegrationError("refused",record.text ?? record.key + "의 시작을 취소했습니다.");
            const reason = record.reason === "limit" || record.reason === "account" ? "limit" as const : "time" as const;
            const cause = record.reason === "limit" ? "places" as const : record.reason === "account" ? "account" as const : record.reason === "mapping" || record.reason === "copy" ? "setup" as const : undefined;
            return {wait:{reason,...(cause ? {cause} : {}),key:eventKey(record),question:(record.text ?? "이슈를 준비하고 있습니다.") + (record.reason === "mapping" ? " 설정의 연동에서 매핑을 확인하세요." : ""),
                // The events of the issue wake the run at once. This is for a mapping that somebody corrected in the tracker or repository.
                until:Math.max(record.until ?? 0,integration.now() + (cause === "setup" ? 300000 : 60000))}};
        },
        /** Without this the queue would start the issue later, although the user stopped the run. */
        async cancel(input) {
            const {issue:key,connection:name} = stepInput.parse(input);
            let asked: Connection[];
            // The connection may be gone, together with its queue, or have another name now. A run that still wants the same issue asks for it again.
            try { asked = [choose(name)]; } catch { asked = integration.config().connections.filter(c => { try { return issueKey(c.kind,key); } catch { return false; } }); }
            for (const c of asked) await integration.starter.withdraw(c.id,issueKey(c.kind,key));
        },
        async reconcile(input) {
            const {issue:key,connection:name} = stepInput.parse(input), c = choose(name);
            const record = integration.starter.find(c.id,issueKey(c.kind,key));
            return record?.state === "started" ? {output:started(record)} : "not-done";
        }};
    const eventKey = (r: IssueRecord) => "integration.issue:" + r.id;
    const started = (r: IssueRecord) => ({issue:r.key,state:"started",project:r.plan!.project,session:r.session!,
        checkouts:(r.checkouts ?? []).map(({checkout,branch,base}) => ({checkout,...(branch ? {branch} : {}),...(base ? {base} : {})}))});
    const merge: AutomationStep = {id:"merge-request.create",title:"병합 요청 만들기",effect:"write",
        input:{type:"object",required:["repository","source","target","title"],properties:{repository:text,source:text,target:text,title:text,body:text,connection:text}},output:mergeSchema,
        async execute(input,{requestId}) {
            const {connection:name,...request} = mergeInput.parse(input);
            return {output:await integration.mergeRequest(requestId,choose(name,["github","gitlab"]),request)};
        },
        async reconcile(input) {
            const {connection:name,...request} = mergeInput.parse(input);
            const found = await integration.findCreated(choose(name,["github","gitlab"]),request);
            return typeof found === "object" ? {output:found.result} : found;
        }};
    const proposed = (input: unknown) => {
        const {connection:name,issue,...rest} = issueMergeInput.parse(input), c = choose(name), key = issueKey(c.kind,issue);
        return {title:rest.title ?? key,body:rest.body,all:() => integration.proposals(c,key)};
    };
    /** Repositories and branches come from the start of the issue, so a rule does not repeat the mapping. */
    const mergeAll: AutomationStep = {id:"issue.merge-requests",title:"이슈의 병합 요청 만들기",effect:"write",
        input:{type:"object",required:["issue"],properties:{issue:{...text,description:"이슈 키. 예: {{issue.key}}"},title:text,body:text,connection:text}},
        output:{type:"object",required:["requests","skipped"],properties:{requests:{type:"array",items:mergeSchema},skipped:{type:"array",items:{type:"object",required:["checkout","note"],properties:{checkout:text,note:text}}}}},
        preview:async input => ({repositories:(await proposed(input).all()).map(({checkout,...p}) => "note" in p ? {checkout,note:p.note} : {checkout,repository:p.repository,source:p.source,target:p.target})}),
        // An open request for the same branches is looked up first, so a repetition adds nothing.
        async execute(input,{signal}) {
            const {title,body,all} = proposed(input), requests = [], skipped: {checkout: string; note: string}[] = [];
            for (const p of await all()) {
                if ("note" in p) { skipped.push({checkout:p.checkout,note:p.note!}); continue; }
                const {checkout,connection:at,...where} = p;
                try { requests.push({...await integration.ensure(at,{...where,title,body},signal),repository:where.repository,checkout}); }
                catch (error) {
                    // A repository without a pushed change must not stop the others.
                    if (!(error instanceof IntegrationError) || !["exists","refused","not-found"].includes(error.code)) throw error;
                    skipped.push({checkout,note:error.message});
                }
            }
            if (!requests.length) throw new IntegrationError("refused","병합 요청을 만들지 못했습니다. " + [...new Set(skipped.map(s => s.note))].join(" "));
            return {output:{requests,skipped}};
        },
        async reconcile(input) {
            const {title,body,all} = proposed(input), requests = [], skipped: {checkout: string; note: string}[] = [];
            for (const p of await all()) {
                if ("note" in p) { skipped.push({checkout:p.checkout,note:p.note!}); continue; }
                const {checkout,connection:at,...where} = p, found = await integration.findCreated(at,{...where,title,body});
                if (typeof found !== "object") return found;
                requests.push({...found.result,repository:where.repository,checkout});
            }
            return requests.length ? {output:{requests,skipped}} : "not-done";
        }};
    const git = ["github","gitlab"] as const, titles = {github:"GitHub",gitlab:"GitLab"};
    const offered = new Map<string,{names: string; remove(): void}>();
    /** Again after the connections changed. An unchanged list stays registered. */
    function offer() {
        for (const id of git) {
            const repositoryProviders = providers(id,titles[id]), names = JSON.stringify(repositoryProviders.map(p => [p.id,p.title])), known = offered.get(id);
            if (known?.names === names) continue;
            known?.remove();
            offered.set(id,{names,remove:registry.registerBuiltin(id,version,{issueTrackers:[tracker(id,titles[id] + " Issues",[id])],repositoryProviders})});
        }
    }
    offer();
    integration.onConnections(offer);
    const removals = [
        registry.registerBuiltin("jira",version,{issueTrackers:[tracker("jira","Jira",["jira-cloud","jira-server"])]}),
        registry.registerBuiltin("issue-work",version,{triggers:[trigger],steps:[start,mergeAll,merge]}),
    ];
    return () => { for (const {remove} of offered.values()) remove(); for (const remove of removals) remove(); };
}
