import { IntegrationError, issueKey, issueUrl, validRepository, type Connection, type IntegrationCode, type Issue, type MergeRequest, type ReviewRequest } from "../domain/index.js";
import { httpClient, maxPages, plain, readable, type HttpOptions } from "./http.js";
import type { Service } from "./service.js";

interface RawIssue { id?: unknown; moved_to_id?: unknown; iid?: unknown; title?: unknown; state?: unknown; references?: {full?: unknown}; labels?: unknown; milestone?: {title?: unknown} | null; assignees?: {username?: unknown}[] }
interface RawMerge { title?: unknown; author?: {name?: unknown; username?: unknown} | null; references?: {full?: unknown}; changes_count?: unknown; iid?: unknown; state?: unknown; source_branch?: unknown; target_branch?: unknown }
interface RawProject { id?: unknown; path_with_namespace?: unknown; default_branch?: unknown }
const list = <T>(value: unknown) => (Array.isArray(value) ? value : []) as T[];
const texts = (all: unknown[]) => all.map(v => plain(v,200)).filter(Boolean);
const filters = new Set(["scope","state","labels","milestone","search","assignee_username","author_username","iteration_title","confidential","order_by","sort","due_date","not[labels]"]);

const refusals: ReadonlySet<IntegrationCode> = new Set<IntegrationCode>(["refused","not-found","exists"]);

/** GitLab has no query language. The user writes the filters of its issue list: scope=assigned_to_me&state=opened */
function parse(query: string) {
    const result: Record<string,string> = {};
    for (const [name,value] of new URLSearchParams(query.trim().replace(/^\?/,""))) {
        if (!filters.has(name)) throw new IntegrationError("invalid","GitLab 조건에 쓸 수 없는 이름입니다: " + plain(name,40));
        result[name] = value;
    }
    return {scope:"assigned_to_me",state:"opened",...result};
}

export function gitlab(connection: Connection, token: () => string, options?: HttpOptions): Service & Required<Pick<Service,"me">> {
    const {baseUrl} = connection;
    const call = httpClient(connection,baseUrl + "/api/v4",() => ({"PRIVATE-TOKEN":token()}),options);
    function issue(raw: RawIssue): Issue {
        const key = issueKey("gitlab",raw?.references?.full);
        return {key,...(typeof raw.id === "number" ? {uid:String(raw.id)} : {}),...(typeof raw.moved_to_id === "number" ? {movedTo:String(raw.moved_to_id)} : {}),url:issueUrl(connection,key),title:plain(raw.title),status:plain(raw.state,100),fields:{repository:[key.split("#")[0]],labels:texts(list(raw.labels)),
            milestone:texts([raw.milestone?.title]),assignee:texts(list<{username?: unknown}>(raw.assignees).map(a => a?.username))}};
    }
    const at = (repository: string) => {
        if (!validRepository("gitlab",repository)) throw new IntegrationError("invalid","프로젝트는 그룹/이름 형식입니다.");
        return repository;
    };
    function merge(repository: string, raw: RawMerge): MergeRequest {
        if (typeof raw?.iid !== "number") throw new IntegrationError("unconfirmed","만든 결과를 읽지 못했습니다.");
        return {id:String(raw.iid),url:baseUrl + "/" + repository + "/-/merge_requests/" + raw.iid,state:raw.state === "merged" ? "merged" : raw.state === "opened" || raw.state === "locked" ? "open" : "closed",
            source:plain(raw.source_branch),target:plain(raw.target_branch)};
    }
    async function me(signal?: AbortSignal) {
        const user = (await call({path:"/user",signal})).value as {username?: unknown; name?: unknown};
        const [id] = texts([user?.username]);
        if (!id) throw new IntegrationError("refused","GitLab 계정을 확인할 수 없습니다.");
        return {id,name:plain(user.name,100) || id};
    }
    return {
        me,
        async reviews(max, signal) {
            const {value} = await call({path:"/merge_requests",query:{scope:"all",state:"opened",reviewer_username:(await me(signal)).id,per_page:String(max)},signal});
            return Promise.all(list<RawMerge>(value).slice(0,max).flatMap(raw => {
                const repository = plain(raw?.references?.full).replace(/!\d+$/,""), {iid} = raw ?? {};
                return typeof iid === "number" && validRepository("gitlab",repository) ? [{raw,repository,number:iid}] : [];
            }).map(async ({raw,repository,number}): Promise<ReviewRequest> => {
                // The list does not tell it. Above a thousand it is a text with a plus.
                const count = await call({path:"/projects/{0}/merge_requests/{1}",segments:[repository,String(number)],signal}).then(a => Number((a.value as RawMerge)?.changes_count),() => NaN);
                return {repository,number,title:plain(raw.title),author:plain(raw.author?.name,100) || plain(raw.author?.username,100),url:baseUrl + "/" + repository + "/-/merge_requests/" + number,
                    ...(Number.isInteger(count) ? {files:count} : {})};
            }));
        },
        async search(query, _fields, max, signal) {
            const wanted = parse(query), issues = new Map<string,Issue>();
            for (let page = "1", count = 1;; count++) {
                const {value,headers} = await call({path:"/issues",query:{...wanted,per_page:"100",page},signal});
                const before = issues.size;
                for (const i of list<RawIssue>(value).flatMap(raw => readable(() => issue(raw)))) issues.set(i.key,i);
                // The total is missing for large lists, the next page is always given.
                const next = headers.get("x-next-page") ?? "", more = /^\d+$/.test(next) && Number(next) > Number(page);
                if (!more || issues.size >= max || issues.size === before || count >= maxPages) 
                    // A moved issue leaves a closed one behind. The other one stands for both.
                    return {issues:[...issues.values()].filter(i => i.movedTo === undefined).slice(0,max),complete:!more && issues.size <= max};
                page = next;
            }
        },
        async get(key, _fields, signal) {
            const [project,iid] = issueKey("gitlab",key).split("#");
            let raw = (await call({path:"/projects/{0}/issues/{1}",segments:[at(project),iid],moved:/^\/projects\/\d+\/issues\/\d+$/,signal})).value as RawIssue;
            // A moved issue names only the global ID of its successor, which GitLab gives to nobody but administrators. The title moves along.
            for (let i = 0; i < 5 && typeof raw?.moved_to_id === "number"; i++) {
                const found = await call({path:"/issues",query:{scope:"all",in:"title",search:plain(raw.title),order_by:"updated_at",per_page:"100"},signal}).catch((error: unknown) => {
                    // A refused search says nothing about the issue. That it was moved is known already.
                    if (error instanceof IntegrationError && refusals.has(error.code)) return undefined;
                    throw error;
                });
                const next = list<RawIssue>(found?.value).find(r => r?.id === raw.moved_to_id);
                if (!next) break;
                raw = next;
            }
            return issue(raw);
        },
        async repositories(query, signal) {
            const {value} = await call({path:"/projects",query:{membership:"true",simple:"true",order_by:"last_activity_at",per_page:"100",search:query.trim() || undefined},signal});
            return list<RawProject>(value).flatMap(p => {
                const name = plain(p?.path_with_namespace);
                return validRepository("gitlab",name) ? [{id:String(p.id),name,cloneUrl:baseUrl + "/" + name + ".git",defaultBranch:plain(p.default_branch),url:baseUrl + "/" + name}] : [];
            });
        },
        mergeRequests:signal => ({
            async list(repository, source, target) {
                const {value} = await call({path:"/projects/{0}/merge_requests",segments:[at(repository)],query:{source_branch:source,target_branch:target,state:"all",order_by:"created_at",sort:"desc",per_page:"100"},signal});
                return list<RawMerge>(value).map(raw => merge(repository,raw)).filter(m => m.source === source && (target === undefined || m.target === target));
            },
            async create({repository,source,target,title,body}) {
                return merge(repository,(await call({path:"/projects/{0}/merge_requests",segments:[at(repository)],body:{source_branch:source,target_branch:target,title,description:body},write:true,signal})).value as RawMerge);
            },
        }),
    };
}
