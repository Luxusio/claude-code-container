import { filtersOf, IntegrationError, isStatusKind, issueKey, issueUrl, sameText, validRepository, type Connection, type IntegrationCode, type Issue, type MergeRequest, type ReviewRequest } from "../domain/index.js";
import { httpClient, maxPages, plain, readable, timeOf, wherever, type Call, type HttpOptions } from "./http.js";
import type { Service } from "./service.js";

interface RawIssue { description?: unknown; id?: unknown; moved_to_id?: unknown; iid?: unknown; title?: unknown; state?: unknown; references?: {full?: unknown}; labels?: unknown; milestone?: {title?: unknown} | null; created_at?: unknown; author?: {username?: unknown} | null; assignees?: {id?: unknown; username?: unknown}[] }
interface RawMerge { title?: unknown; author?: {name?: unknown; username?: unknown} | null; references?: {full?: unknown}; changes_count?: unknown; iid?: unknown; state?: unknown; source_branch?: unknown; target_branch?: unknown; source_project_id?: unknown; target_project_id?: unknown }
interface RawProject { id?: unknown; path_with_namespace?: unknown; default_branch?: unknown }
const list = <T>(value: unknown) => (Array.isArray(value) ? value : []) as T[];
const texts = (all: unknown[]) => all.map(v => plain(v,200)).filter(Boolean);
const filters = new Set(["scope","state","labels","milestone","search","assignee_username","author_username","iteration_title","confidential","order_by","sort","due_date","not[labels]","created_after","project"]);

const refusals: ReadonlySet<IntegrationCode> = new Set<IntegrationCode>(["refused","not-found","exists"]);

/** GitLab has no query language. The user writes the filters of its issue list: scope=assigned_to_me&state=opened */
function parse(query: string): Record<string,string> {
    const result: Record<string,string> = {};
    for (const [name,value] of filtersOf(query)) {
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
            milestone:texts([raw.milestone?.title]),assignee:texts(list<{username?: unknown}>(raw.assignees).map(a => a?.username)),reporter:texts([raw.author?.username])},...timeOf(raw.created_at)};
    }
    const at = (repository: string) => {
        if (!validRepository("gitlab",repository)) throw new IntegrationError("invalid","프로젝트는 그룹/이름 형식입니다.");
        return repository;
    };
    /** `work` gets the path that the project has now. */
    const inside = async <T>(repository: string, signal: AbortSignal | undefined, work: (project: string) => Promise<T>) => wherever(at(repository),async () => {
        const {value} = await call({path:"/projects/{0}",segments:[repository],moved:/^\/projects\/\d+$/,signal});
        return at(plain((value as RawProject)?.path_with_namespace));
    },work);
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
    /** GitLab names people by a number in its requests. */
    async function personOf(login: string, signal?: AbortSignal) {
        const {value} = await call({path:"/users",query:{username:login},signal}), [found] = list<{id?: unknown; username?: unknown}>(value);
        if (typeof found?.id !== "number") throw new IntegrationError("refused","GitLab에서 찾을 수 없는 사람입니다: " + plain(login,100));
        return found.id;
    }
    return {
        me,
        changes:signal => {
            const ask = (key: string, more = "", request: Partial<Call> = {}) => {
                const [project,iid] = issueKey("gitlab",key).split("#");
                return inside(project,signal,now => call({...request,path:"/projects/{0}/issues/{1}" + more,segments:[now,iid],signal}));
            };
            const change = (key: string, body: object) => ask(key,"",{method:"PUT",body,write:true});
            return {
                /** GitLab knows only open and closed. Any other word becomes a label. */
                async status(key, wanted) {
                    const word = wanted.trim(), state = isStatusKind(word) ? word === "done" ? "closed" : "opened" : /^(open(ed)?|closed)$/i.test(word) ? word.toLowerCase() === "closed" ? "closed" : "opened" : undefined;
                    if (state === undefined) await change(key,{add_labels:word});
                    else if (((await ask(key)).value as RawIssue)?.state !== state) await change(key,{state_event:state === "closed" ? "close" : "reopen"});
                    return state ?? word;
                },
                async assign(key, person) {
                    const login = person?.trim() || (await me(signal)).id;
                    const id = await personOf(login,signal), assigned = (raw: unknown) => list<{id?: unknown}>((raw as RawIssue)?.assignees).map(a => a?.id), now = assigned((await ask(key)).value);
                    if (now.includes(id)) return login;
                    // GitLab replaces the whole list. An edition that allows only one person takes the first.
                    if (!assigned((await change(key,{assignee_ids:[id,...now]})).value).includes(id))
                        throw new IntegrationError("refused","GitLab에서 이 이슈의 담당자가 될 수 없는 사람입니다: " + plain(login,100));
                    return login;
                },
                async text(key) { const text = ((await ask(key)).value as RawIssue)?.description; return typeof text === "string" ? text : ""; },
                async comment(key, body) { await ask(key,"/notes",{body:{body},write:true}); },
                async commented(key, body, since) {
                    const {id} = await me(signal), {value} = await ask(key,"/notes",{query:{sort:"desc",order_by:"created_at",per_page:"100"}});
                    return list<{author?: {username?: unknown}; body?: unknown; created_at?: unknown}>(value).some(c =>
                        c.author?.username === id && (timeOf(c.created_at).created ?? 0) >= since && typeof c.body === "string" && sameText(c.body,body));
                },
            };
        },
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
            const {project,...wanted} = parse(query), issues = new Map<string,Issue>();
            for (let page = "1", count = 1;; count++) {
                const {value,headers} = await call({path:project ? "/projects/{0}/issues" : "/issues",segments:project ? [at(project)] : [],query:{...wanted,per_page:"100",page},signal});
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
        mayWrite:(repository, signal) => inside(repository,signal,async now => {
            const {value} = await call({path:"/projects/{0}",segments:[now],signal});
            const {project_access:own,group_access:group} = (value as {permissions?: Record<string,{access_level?: unknown} | null>})?.permissions ?? {};
            // From this level on, a member may push.
            return [own,group].some(a => Number(a?.access_level) >= 30);
        }),
        mergeRequests:signal => ({
            list:(repository, source, target) => inside(repository,signal,async now => {
                const {value} = await call({path:"/projects/{0}/merge_requests",segments:[now],query:{source_branch:source,target_branch:target,state:"all",order_by:"created_at",sort:"desc",per_page:"100"},signal});
                // Anybody may propose a branch of the same name from a fork.
                return list<RawMerge>(value).filter(raw => raw?.source_project_id === raw?.target_project_id).map(raw => merge(now,raw)).filter(m => m.source === source && (target === undefined || m.target === target));
            }),
            create:({repository,source,target,title,body}) => inside(repository,signal,async now =>
                merge(now,(await call({path:"/projects/{0}/merge_requests",segments:[now],body:{source_branch:source,target_branch:target,title,description:body},write:true,signal})).value as RawMerge)),
            review:(repository, id, people) => inside(repository,signal,async now => {
                const request = {path:"/projects/{0}/merge_requests/{1}",segments:[now,id],signal};
                const wanted = await Promise.all(people.map(p => personOf(p,signal)));
                // GitLab replaces the whole list, and somebody may have asked others already.
                const reviewersOf = (raw: unknown) => list<{id?: unknown}>((raw as {reviewers?: unknown})?.reviewers).flatMap(r => typeof r?.id === "number" ? [r.id] : []);
                const asked = reviewersOf((await call(request)).value);
                const reviewer_ids = [...new Set([...asked,...wanted])];
                if (reviewer_ids.length === asked.length) return;
                // GitLab leaves out whoever it does not take, without a word. An edition that allows only one person takes the first.
                const taken = reviewersOf((await call({...request,method:"PUT",body:{reviewer_ids},write:true})).value), left = people.filter((_p,i) => !taken.includes(wanted[i]));
                if (left.length) throw new IntegrationError("refused","GitLab이 받지 않은 사람: " + left.map(p => plain(p,100)).join(", ") + ". 이 GitLab에서 리뷰어를 여러 명 지정할 수 있는지, 프로젝트의 구성원인지 확인하세요.");
            }),
        }),
    };
}
