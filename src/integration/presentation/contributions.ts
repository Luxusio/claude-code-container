import type { AutomationStep, AutomationTrigger, Contributions, IssueTracker, RepositoryProvider, Setting } from "@ccc/extension-sdk";
import type { ExtensionService } from "../../server/presentation/services.js";
import type { Integration } from "../composition/integration.js";
import { IntegrationError, issueKey, type ConnectionKind, type Issue } from "../domain/index.js";
import { mergeInput, stepInput, triggerInput } from "./schemas.js";

const version = "1.0.0";
const connection: Setting = {key:"connection",title:"연결 이름",type:"text",description:"비워 두면 하나뿐인 연결을 사용합니다. 주소와 토큰은 설정의 연동에서 관리합니다."};
const text = {type:"string"}, issueSchema = {type:"object",required:["key","title","url","status","fields"],properties:{key:text,title:text,url:text,status:text,fields:{type:"object"}}};
const mergeSchema = {type:"object",required:["id","url","state","source","target"],properties:{id:text,url:text,state:{enum:["open","merged","closed"]},source:text,target:text}};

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
            search:async (settings,query,signal) => (await open(choose(settings.connection,kinds)).search(query,wanted(),200,signal)).issues,
            get:(settings,key,signal) => { const c = choose(settings.connection,kinds); return open(c).get(issueKey(c.kind,key),wanted(),signal); }};
    }
    function provider(id: string, title: string, kinds: ConnectionKind[]): RepositoryProvider {
        return {id,title,settings:[connection],
            search:(settings,query,signal) => open(choose(settings.connection,kinds)).repositories!(query,signal),
            async findMergeRequest(settings,repository,source,signal) {
                const all = await integration.forge(choose(settings.connection,kinds),signal).list(repository,source);
                return all.find(m => m.state === "open") ?? all[0];
            },
            createMergeRequest:(settings,request,signal) => integration.ensure(choose(settings.connection,kinds),request,signal)};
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
        output:{type:"object",required:["issue","state","project","session"],properties:{issue:text,state:text,project:text,session:text}},
        async preview(input) {
            const {issue:key,connection:name} = stepInput.parse(input), c = choose(name);
            return integration.decide(await open(c).get(issueKey(c.kind,key),wanted()));
        },
        // Looks again on every attempt. The issue itself makes the repetition harmless.
        async execute(input,{run}) {
            const {issue:key,connection:name} = stepInput.parse(input);
            const record = await integration.starter.start(choose(name).id,key,"auto");
            if (record.state === "started") return {output:started(record)};
            if (record.state === "failed" || record.state === "dismissed") throw new IntegrationError("refused",record.text ?? record.key + "의 시작을 취소했습니다.");
            const reason = record.reason === "limit" || record.reason === "account" ? "limit" as const : "time" as const;
            return {wait:{reason,key:"integration:" + run + ":" + record.id,question:(record.text ?? "이슈를 준비하고 있습니다.") + (record.reason === "mapping" ? " 설정의 연동에서 매핑을 확인하세요." : ""),
                until:Math.max(record.until ?? 0,integration.now() + 60000)}};
        },
        async reconcile(input) {
            const {issue:key,connection:name} = stepInput.parse(input), c = choose(name);
            const record = integration.starter.find(c.id,issueKey(c.kind,key));
            return record?.state === "started" ? {output:started(record)} : "not-done";
        }};
    const started = (r: {key: string; plan?: {project: string}; session?: string}) => ({issue:r.key,state:"started",project:r.plan!.project,session:r.session!});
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
    const removals = [
        registry.registerBuiltin("jira",version,{issueTrackers:[tracker("jira","Jira",["jira-cloud","jira-server"])]}),
        registry.registerBuiltin("github",version,{issueTrackers:[tracker("github","GitHub Issues",["github"])],repositoryProviders:[provider("github","GitHub",["github"])]}),
        registry.registerBuiltin("gitlab",version,{issueTrackers:[tracker("gitlab","GitLab Issues",["gitlab"])],repositoryProviders:[provider("gitlab","GitLab",["gitlab"])]}),
        registry.registerBuiltin("issue-work",version,{triggers:[trigger],steps:[start,merge]}),
    ];
    return () => { for (const remove of removals) remove(); };
}
