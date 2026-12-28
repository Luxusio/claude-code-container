import type { AutomationStep, AutomationTrigger, Contributions, IssueTracker, RepositoryProvider, Setting, StepContext } from "@ccc/plugin-sdk";
import type { ContributionService } from "../../server/presentation/services.js";
import { translated } from "../adapters/errors.js";
import { silence, type Batch, type Proposal } from "../application/index.js";
import type { Service } from "../adapters/service.js";
import type { Integration } from "../composition/integration.js";
import { assignmentId, createdQuery, creationId, IntegrationError, isPlugin, issueKey, needsRepair, repairOf, type Connection, type ConnectionKind, type IntegrationCode,
    type IssueRecord, type MergeRequest, type Repair } from "../domain/index.js";
import { assignInput, commentInput, createdInput, issueMergeInput, mergeInput, readInput, roomInput, statusInput, stepInput, triggerInput } from "./schemas.js";

const version = "1.0.0";
/** After these nobody knows yet what is true, neither at the service nor about open sessions (`in-use`). */
const undecided: ReadonlySet<IntegrationCode> = new Set<IntegrationCode>([...silence,"failed","in-use"]);
/** So long a step goes on asking a service that answers with something unusable. */
const patience = 3600000;
type Attempt = Pick<StepContext,"run" | "step">;
const connection: Setting = {key:"connection",title:"연결 이름",type:"text",description:"비워 두면 하나뿐인 연결을 사용합니다. 주소와 토큰은 설정의 연동에서 관리합니다."};
/** Every field has a title, because the editor shows it to the user. */
const text = (title: string, more: object = {}) => ({type:"string",title,...more});
const issueSchema = {type:"object",title:"이슈",required:["key","title","url","status","fields"],properties:{key:text("이슈 키"),title:text("제목"),url:text("주소"),status:text("상태"),fields:{type:"object",title:"필드"}}};
const branches = {source:text("작업 브랜치"),target:text("대상 브랜치")}, checkout = text("작업 폴더"),
    reviewers = {type:"array",title:"리뷰어",description:"GitHub나 GitLab의 사용자 이름입니다.",maxItems:20,items:{type:"string",minLength:1,maxLength:200}}, noted = {note:text("알릴 점")};
const mergeSchema = {type:"object",title:"병합 요청",required:["id","url","state","source","target"],properties:{id:text("번호"),url:text("주소"),state:{enum:["open","merged","closed"],title:"상태"},...branches,...noted}};
const issueInput = text("이슈 키",{description:"예: {{issue.key}}"}), connectionInput = text("연결 이름",{description:"비워 두면 하나뿐인 연결을 사용합니다."}), written = {title:text("제목"),body:text("본문")};

/** Keeps the feature usable when no plugin service exists. Offers the same removal. */
export function localRegistry(): Pick<ContributionService,"registerBuiltin" | "list" | "changed" | "settings"> {
    const all = new Map<string,{version: string; contributions: Partial<{[K in keyof Contributions]: Contributions[K][]}>}>();
    return {
        registerBuiltin(id,version,contributions) {
            all.set(id,{version,contributions});
            return () => { all.delete(id); };
        },
        changed:() => () => undefined,
        settings:() => ({}),
        list:kind => [...all].flatMap(([id,{version,contributions}]) => (contributions[kind] ?? []).map(c => ({...c,plugin:{id,version}}))) as never,
    };
}

export function register(registry: Pick<ContributionService,"registerBuiltin">, integration: Integration) {
    const {choose,open,wanted,tracks,hosts,creation,beforeLook} = integration;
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
            if (!repositories) throw new IntegrationError("not-configured",c.name + " 연결의 플러그인이 꺼져 있습니다. 설정의 플러그인에서 확인하세요.");
            return repositories(query,signal);
        }),
        findMergeRequest:(settings,repository,source,signal) => translated(async () => {
            const found = await integration.forge(find(settings.connection),signal).list(repository,source);
            return found.find(m => m.state === "open") ?? found[0];
        }),
        createMergeRequest:(settings,request,signal) => translated(() =>
            creation.ensure(find(settings.connection),request,undefined,beforeLook(signal),signal))});
    const each = (all: Connection[], title: (c: Connection) => string) => all.map(c => make(c.kind + ":" + c.id,title(c),() => choose(c.id,() => true)));
    /** One entry per connection, so a search that names only the provider knows which one is meant. */
    function providers(id: "github" | "gitlab", title: string): RepositoryProvider[] {
        const all = connections(of(id));
        return all.length < 2 ? [make(id,title,name => choose(name,of(id)))] : each(all,c => title + " (" + c.name + ")");
    }
    const trigger: AutomationTrigger = {id:"issue.assigned",title:"이슈 할당",
        settings:[connection,{key:"query",title:"조건 (JQL 또는 검색식)",type:"text"},{key:"everySeconds",title:"확인 간격 (초)",type:"number",default:300}],
        output:{type:"object",required:["issue","connection"],properties:{issue:issueSchema,connection:text("연결")}},
        async past(settings,limit,signal) {
            const {connection:name,query} = triggerInput.parse(settings), at = choose(name,tracks);
            const service = open(at), me = (await service.me?.(signal))?.id, {issues} = await service.search(query,wanted(at.id),limit,signal);
            // The same ID as below, so that one that already came is not shown twice.
            return issues.map(issue => ({id:assignmentId(at,issue,me),data:{issue,connection:at.id},...(issue.created === undefined ? {} : {at:issue.created})}));
        },
        watch(settings,emit,signal,told) {
            const given = triggerInput.safeParse(settings);
            if (!given.success) throw new IntegrationError("invalid","시작 조건의 설정을 확인하세요. 확인 간격은 30초부터 86400초까지입니다.");
            const {connection:name,query,everySeconds} = given.data, fresh = integration.assignments();
            /** Whose name `me` is. A corrected connection or a new token is another service. */
            let service: Service | undefined, me: string | undefined;
            void integration.watchIssues({connection:() => choose(name,tracks),query,everySeconds},signal,async (at,page) => {
                const now = open(at);
                if (now !== service) {
                    me = (await now.me?.(signal))?.id;
                    service = now;
                }
                for (const {id,issue} of fresh(page,issue => assignmentId(at,issue,me))) emit({id,data:{issue,connection:at.id}});
            },({error}) => {
                if (error !== undefined && !(error instanceof IntegrationError)) integration.report(error);
                const message = error instanceof IntegrationError ? error.message : "이슈를 확인하지 못했습니다.";
                told?.(error === undefined ? undefined : {message,user:needsRepair(error)});
            }).catch(integration.report);
        }};
    const created: AutomationTrigger = {id:"issue.created",title:"새 이슈 등록",
        settings:[connection,{key:"place",title:"프로젝트 또는 저장소",type:"text",description:"Jira는 프로젝트 키, GitHub와 GitLab은 저장소 이름입니다."},
            {key:"query",title:"추가 조건",type:"text",description:"비워 두면 새 이슈 모두에서 시작합니다. Jira는 JQL 조건만, GitHub는 검색식, GitLab은 labels=bug 같은 필터를 적으세요."},{key:"everySeconds",title:"확인 간격 (초)",type:"number",default:300}],
        output:{type:"object",required:["issue","connection"],properties:{issue:issueSchema,connection:text("연결")}},
        async past(settings,limit,signal) {
            const {connection:name,place,query} = createdInput.parse(settings), at = choose(name,tracks);
            const {issues} = await open(at).search(createdQuery(at,place,query,integration.now(),ms => new Date(ms).toISOString()),wanted(at.id),limit,signal);
            return issues.map(issue => ({id:creationId(at,issue),data:{issue,connection:at.id},...(issue.created === undefined ? {} : {at:issue.created})}));
        },
        watch(settings,emit,signal,told) {
            const given = createdInput.safeParse(settings);
            if (!given.success) throw new IntegrationError("invalid","시작 조건의 설정을 확인하세요. 확인 간격은 30초부터 86400초까지입니다.");
            const {connection:name,place,query,everySeconds} = given.data, fresh = integration.assignments();
            void integration.watchIssues({connection:() => choose(name,tracks),query:at => createdQuery(at,place,query,integration.now(),ms => new Date(ms).toISOString()),everySeconds},signal,async (at,page) => {
                // The first of several should also start first.
                for (const {id,issue} of fresh(page,issue => creationId(at,issue)).reverse()) emit({id,data:{issue,connection:at.id},...(issue.created === undefined ? {} : {at:issue.created})});
            },({error}) => {
                if (error !== undefined && !(error instanceof IntegrationError)) integration.report(error);
                told?.(error === undefined ? undefined : {message:error instanceof IntegrationError ? error.message : "새 이슈를 확인하지 못했습니다.",user:needsRepair(error)});
            }).catch(integration.report);
        }};
    /** Answers that nobody can use, by step: since when they come, and the latest. */
    const useless = new Map<string,{since: number; last: number}>();
    /** One such answer may be a passing fault of the service. If they go on, waiting helps nobody, and the user has to see the message.
     *  After an hour without one, for example because the run was paused, it counts anew. */
    function isLasting({run,step}: Attempt) {
        const now = integration.now(), key = run + "|" + step;
        for (const [other,{last}] of useless) if (now - last > patience) useless.delete(other);
        const since = useless.get(key)?.since ?? now;
        useless.set(key,{since,last:now});
        if (now - since < patience) return false;
        return useless.delete(key);
    }
    /** Without a clear answer of the service nothing is decided, and trying again adds nothing twice. So the run looks again instead of ending. */
    function later(error: unknown, at: Attempt, c?: Connection) {
        if (!(error instanceof IntegrationError) || !undecided.has(error.code) || error.code === "failed" && isLasting(at)) throw error;
        // Only the user can end these, so they have to be told.
        return repair("integration:" + at.run + (c ? ":" + c.id : ""),error.message,repairOf(error.code),error.retryAt);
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
        async execute(input,context) {
            const {issue:key,connection:name} = stepInput.parse(input), c = choose(name,tracks);
            let record: IssueRecord;
            try { record = await integration.starter.start(c.id,key,"auto",undefined,context.signal); } catch (error) { return later(error,context,c); }
            if (record.state === "started") return {output:started(record)};
            // Another run that wanted the same issue was cancelled while both waited for it. This one asks again.
            if (record.withdrawn) return {wait:{reason:"time" as const,key:eventKey(record),question:"이슈를 다시 준비합니다.",until:integration.now() + 1000}};
            if (record.repair) return repair(eventKey(record),record.text ?? "",record.repair,record.until);
            if (record.state === "failed" || record.state === "dismissed") throw new IntegrationError("refused",record.text ?? record.key + "의 시작을 취소했습니다.");
            const reason = record.reason === "limit" || record.reason === "account" || record.reason === "trust" ? "limit" as const : "time" as const;
            const lacks = record.account === undefined || record.account === "limit" ? "account" as const : "login" as const;
            const cause = record.reason === "limit" ? "places" as const : record.reason === "trust" ? "trust" as const : record.reason === "account" ? lacks
                : record.reason === "mapping" || record.reason === "copy" ? "setup" as const : undefined;
            const question = (record.text ?? "이슈를 준비하고 있습니다.") + (record.reason === "mapping" ? " 설정의 연동에서 매핑을 확인하세요." : "");
            return {wait:{reason,...(cause ? {cause} : {}),...(record.account ? {account:record.account} : {}),key:eventKey(record),question,
                // The events of the issue wake the run at once. This is for a mapping that somebody corrected in the tracker or repository.
                until:Math.max(record.until ?? 0,integration.now() + (cause === "setup" ? 300000 : 60000))}};
        },
        /** Without this the queue would start the issue later, although the user stopped the run. */
        async cancel(input) {
            const {issue:key,connection:name} = stepInput.parse(input), {starter} = integration;
            // Only an ID still means the same connection. A name may belong to another one now, so then the key alone tells what is in the queue.
            // Another run that still wants one of these issues asks for it again.
            const exact = integration.config().connections.find(c => c.id === name);
            for (const {id} of starter.open(key,exact?.id)) await starter.withdraw(id);
        },
        async reconcile(input) {
            const {issue:key,connection:name} = stepInput.parse(input), c = choose(name,tracks);
            const record = await integration.starter.find(c.id,issueKey(c.kind,key));
            return record?.state === "started" ? {output:started(record)} : "not-done";
        }};
    const started = (r: IssueRecord) => ({issue:r.key,state:"started",project:r.plan!.project,session:r.session!,
        checkouts:(r.checkouts ?? []).map(({checkout,branch,base}) => ({checkout,...(branch ? {branch} : {}),...(base ? {base} : {})}))});
    function changing(input: {issue: string; connection?: string}, signal?: AbortSignal) {
        const c = choose(input.connection,tracks), key = issueKey(c.kind,input.issue), changes = open(c).changes?.(signal);
        if (!changes) throw new IntegrationError("unsupported",c.name + "의 이슈는 CCC에서 바꿀 수 없습니다.");
        return {c,key,changes};
    }
    /** A change whose answer was lost is `unconfirmed`, and that ends the wait. After everything that `later` accepts nothing was done yet. */
    async function patient(at: Attempt, c: Connection, work: () => Promise<unknown>) {
        try { return {output:await work()}; } catch (error) { return later(error,at,c); }
    }
    const longest = 20000;
    const read: AutomationStep = {id:"issue.read",title:"이슈 내용 읽기",effect:"read",
        input:{type:"object",additionalProperties:false,required:["issue"],properties:{issue:issueInput,connection:connectionInput}},
        output:{type:"object",required:["issue","text","shortened","untrusted"],properties:{issue:text("이슈 키"),text:text("이슈 내용 (이슈를 쓴 사람의 글, 확인되지 않음)"),shortened:{type:"boolean",title:"내용의 뒷부분이 잘림"},untrusted:{type:"boolean",title:"확인되지 않은 글"}}},
        async execute(input,context) {
            const {c,key,changes} = changing(readInput.parse(input),context.signal);
            return patient(context,c,async () => { const all = (await changes.text(key)).trim(); return {issue:key,text:all.slice(0,longest),shortened:all.length > longest,untrusted:true}; });
        }};
    const setStatus: AutomationStep = {id:"issue.status",title:"이슈 상태 바꾸기",effect:"write",
        input:{type:"object",additionalProperties:false,required:["issue","status"],properties:{issue:issueInput,status:text("상태",{description:"진행 중은 progress, 완료는 done, 열림은 open입니다. 서비스에 있는 상태 이름도 쓸 수 있습니다. GitHub와 GitLab에서 다른 이름은 라벨이 됩니다."}),connection:connectionInput}},
        output:{type:"object",required:["issue","status"],properties:{issue:text("이슈 키"),status:text("바뀐 상태")}},
        async preview(input) { const {status,...given} = statusInput.parse(input); return {issue:changing(given).key,status}; },
        async execute(input,context) {
            const {status,...given} = statusInput.parse(input), {c,key,changes} = changing(given,context.signal);
            return patient(context,c,async () => ({issue:key,status:await changes.status(key,status)}));
        },
        // It looks first and says the same thing twice at most.
        reconcile:async () => "not-done"};
    const assign: AutomationStep = {id:"issue.assign",title:"이슈 담당자 정하기",effect:"write",
        input:{type:"object",additionalProperties:false,required:["issue"],properties:{issue:issueInput,person:text("담당자",{description:"비워 두면 연결한 계정입니다."}),connection:connectionInput}},
        output:{type:"object",required:["issue","person"],properties:{issue:text("이슈 키"),person:text("담당자")}},
        async preview(input) { const {person,...given} = assignInput.parse(input); return {issue:changing(given).key,person:person || "연결한 계정"}; },
        async execute(input,context) {
            const {person,...given} = assignInput.parse(input), {c,key,changes} = changing(given,context.signal);
            return patient(context,c,async () => ({issue:key,person:await changes.assign(key,person || undefined)}));
        },
        reconcile:async () => "not-done"};
    /** A clock of a service may be behind this one. */
    const skew = 5 * 60000;
    const comment: AutomationStep = {id:"issue.comment",title:"이슈에 댓글 쓰기",effect:"write",
        input:{type:"object",additionalProperties:false,required:["issue","text"],properties:{issue:issueInput,text:text("댓글"),connection:connectionInput}},
        output:{type:"object",required:["issue"],properties:{issue:text("이슈 키")}},
        async preview(input) { const {text:body,...given} = commentInput.parse(input); return {issue:changing(given).key,text:body}; },
        async execute(input,context) {
            const {text:body,...given} = commentInput.parse(input), {c,key,changes} = changing(given,context.signal);
            return patient(context,c,async () => { await changes.comment(key,body); return {issue:key}; });
        },
        /** Never sent again by itself: a second comment is worse than a question. */
        async reconcile(input,context) {
            const {text:body,...given} = commentInput.parse(input), {key,changes} = changing(given,context.signal);
            const {event} = context as StepContext & {event?: {at: number}};
            return await changes.commented(key,body,(event?.at ?? 0) - skew) ? {output:{issue:key}} : undefined;
        }};
    const wait: AutomationStep = {id:"merge-request.room",title:"열린 병합 요청이 줄 때까지 기다리기",effect:"read",
        input:{type:"object",additionalProperties:false,required:["most"],properties:{most:{type:"integer",title:"한꺼번에 둘 병합 요청 수",description:"이 자동화가 만들어 리뷰를 기다리는 병합 요청이 이보다 적을 때 다음으로 갑니다.",minimum:1,maximum:100}}},
        output:{type:"object",required:["open"],properties:{open:{type:"integer",title:"기다리는 병합 요청 수"}}},
        async execute(input,{run}) {
            const {most} = roomInput.parse(input), rule = integration.ruleOf(run);
            if (rule === undefined) throw new IntegrationError("refused","자동화 실행에서만 쓸 수 있습니다.");
            const {open:now,entered} = await integration.room.enter(rule,run,most);
            return entered ? {output:{open:now}} : {wait:{reason:"time" as const,cause:"places" as const,key:"merge-request.room:" + rule,question:`리뷰를 기다리는 병합 요청이 ${now}개라 다음 작업을 잠시 멈췄습니다.`,until:integration.now() + 300000}};
        }};
    const asker = ({run,step,requestId}: StepContext) => ({by:run + "|" + step,requestId});
    async function wantedMerge(input: unknown, {project}: StepContext) {
        const {connection:name,reviewers:people,checkout,repository,source,...rest} = mergeInput.parse(input);
        if (checkout === undefined) return {c:choose(name,hosts),people,request:{...rest,repository:repository!,source:source!}};
        const at = await integration.placeOf(project,checkout,name);
        return {c:at.connection,people,request:{...rest,repository:repository ?? at.repository,source:source ?? at.branch}};
    }
    const merge: AutomationStep = {id:"merge-request.create",title:"병합 요청 만들기",effect:"write",
        input:{type:"object",required:["target","title"],properties:{checkout:text("작업 폴더",{description:"저장소와 작업 브랜치를 이 폴더에서 찾습니다."}),repository:text("저장소",{description:"작업 폴더가 없을 때 필요합니다. 예: 그룹/이름"}),source:text("작업 브랜치",{description:"작업 폴더가 없을 때 필요합니다."}),target:branches.target,...written,reviewers,connection:connectionInput}},output:mergeSchema,
        async execute(input,context) {
            const {signal} = context;
            let wish: Awaited<ReturnType<typeof wantedMerge>>;
            try { wish = await wantedMerge(input,context); } catch (error) { return later(error,context); }
            const {c,people,request} = wish;
            // An open request for the same branches is looked up first, so a repetition adds nothing.
            return patient(context,c,async () => finished(context,c,request.repository,await creation.ensure(c,request,asker(context),beforeLook(signal),signal),people));
        },
        async reconcile(input,context) {
            const {c,people,request} = await wantedMerge(input,context);
            const found = await creation.find(c,request,asker(context));
            return typeof found === "object" ? {output:await finished(context,c,request.repository,found.result,people)} : found;
        }};
    /** What follows once a merge request exists. */
    async function finished<T extends MergeRequest>({run,signal}: StepContext, c: Connection, repository: string, made: T, people: string[] | undefined): Promise<T & {note?: string}> {
        integration.room.made(run,[{connection:c.id,repository,id:made.id,source:made.source,target:made.target}]);
        return made.state === "open" ? {...made,...await integration.askReviewers(c,repository,made,people,signal)} : made;
    }
    const proposed = (input: unknown) => {
        const {connection:name,issue,...rest} = issueMergeInput.parse(input), c = choose(name,tracks), key = issueKey(c.kind,issue);
        return {c,title:rest.title ?? key,body:rest.body,people:rest.reviewers,all:() => integration.proposals(c,key)};
    };
    async function followed(context: StepContext, proposals: Proposal[], requests: Batch["requests"], people: string[] | undefined) {
        const all: Batch["requests"] = [];
        for (const r of requests) {
            const from = proposals.find(p => p.checkout === r.checkout);
            all.push(from && "connection" in from ? await finished(context,from.connection,r.repository,r,people) : r);
        }
        return all;
    }
    /** Repositories and branches come from the start of the issue, so a rule does not repeat the mapping. */
    const mergeAll: AutomationStep = {id:"issue.merge-requests",title:"이슈의 병합 요청 만들기",effect:"write",
        input:{type:"object",required:["issue"],properties:{issue:issueInput,...written,reviewers,connection:connectionInput}},
        output:{type:"object",required:["requests","skipped"],properties:{requests:{type:"array",title:"병합 요청",items:mergeSchema},skipped:{type:"array",title:"건너뛴 폴더",items:{type:"object",required:["checkout","note"],properties:{checkout,note:text("이유")}}}}},
        preview:async input => ({repositories:(await proposed(input).all()).map(({checkout,...p}) => "note" in p ? {checkout,note:p.note} : {checkout,repository:p.repository,source:p.source,target:p.target})}),
        // An open request for the same branches is looked up first, so a repetition adds nothing.
        async execute(input,context) {
            const {c,title,body,people,all} = proposed(input), {signal} = context, proposals = await all();
            const {held,off,requests,skipped}: Batch = await creation.createAll(asker(context),proposals,{title,body},beforeLook(signal),signal);
            if (held) return later(held.error,context,held.at ?? c);
            // It may have nothing to do with this issue, so it is only waited for when nothing else could be done.
            if (!requests.length && off) return later(off,context,c);
            if (!requests.length) throw new IntegrationError("refused","병합 요청을 만들지 못했습니다. " + [...new Set(skipped.map(s => s.note))].join(" "));
            return {output:{requests:await followed(context,proposals,requests,people),skipped}};
        },
        async reconcile(input,context) {
            const {title,body,people,all} = proposed(input), proposals = await all();
            const found = await creation.findAll(asker(context),proposals,{title,body});
            return found === "not-done" ? found : {output:{...found,requests:await followed(context,proposals,found.requests,people)}};
        }};
    const git = ["github","gitlab"] as const, titles = {github:"GitHub",gitlab:"GitLab"};
    const offered = new Map<string,{names: string; remove(): void}>();
    let offering = false;
    /** Again after the connections or plugins changed. An unchanged list stays registered. */
    function offer() {
        // A registration tells everybody that the list changed, this function included.
        if (offering) return;
        offering = true;
        try {
            const extended = each(connections(c => isPlugin(c.kind) && hosts(c)),c => {
                // The plugin itself is in the list too. It does not know the address and token of the connection.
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
        registry.registerBuiltin("issue-work",version,{triggers:[trigger,created],steps:[start,read,setStatus,assign,comment,wait,mergeAll,merge]}),
    ];
    return () => { for (const {remove} of offered.values()) remove(); for (const remove of removals) remove(); };
}
