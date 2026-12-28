import { IntegrationError, isStatusKind, issueKey, issueUrl, sameText, validRepository, type Connection, type Issue, type MergeRequest, type ReviewRequest } from "../domain/index.js";
import { httpClient, plain, readable, timeOf, wherever, type Call, type HttpOptions } from "./http.js";
import type { Service } from "./service.js";

interface RawIssue { body?: unknown; number?: unknown; title?: unknown; state?: unknown; repository_url?: unknown; labels?: unknown; milestone?: {title?: unknown} | null; created_at?: unknown; comments?: unknown; assignees?: {login?: unknown}[]; user?: {login?: unknown} | null; pull_request?: unknown }
interface RawEnd { ref?: unknown; repo?: {id?: unknown} | null }
interface RawPull { number?: unknown; state?: unknown; merged_at?: unknown; head?: RawEnd; base?: RawEnd }
interface RawRepository { id?: unknown; full_name?: unknown; default_branch?: unknown }
const list = <T>(value: unknown) => (Array.isArray(value) ? value : []) as T[];
const texts = (all: unknown[]) => all.map(v => plain(v,200)).filter(Boolean);

export function github(connection: Connection, token: () => string, options?: HttpOptions): Service & Required<Pick<Service,"me">> {
    const {baseUrl} = connection;
    const call = httpClient(connection,baseUrl === "https://github.com" ? "https://api.github.com" : baseUrl + "/api/v3",
        () => ({Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28",Authorization:"Bearer " + token()}),options);
    function issue(raw: RawIssue, repository?: string): Issue {
        const name = repository ?? plain(raw?.repository_url).split("/").slice(-2).join("/");
        const key = issueKey("github",name + "#" + raw?.number);
        return {key,url:issueUrl(connection,key),title:plain(raw.title),status:plain(raw.state,100),fields:{repository:[name],
            labels:texts(list<{name?: unknown} | string>(raw.labels).map(l => typeof l === "string" ? l : l?.name)),
            milestone:texts([raw.milestone?.title]),assignee:texts(list<{login?: unknown}>(raw.assignees).map(a => a?.login)),reporter:texts([raw.user?.login])},...timeOf(raw.created_at)};
    }
    const at = (repository: string) => {
        if (!validRepository("github",repository)) throw new IntegrationError("invalid","저장소는 소유자/이름 형식입니다.");
        return repository.split("/");
    };
    /** `work` gets the owner and the name that the repository has now. */
    const inside = <T>(repository: string, signal: AbortSignal | undefined, work: (at: string[], repository: string) => Promise<T>) => wherever(repository,async () => {
        const {value} = await call({path:"/repos/{0}/{1}",segments:at(repository),moved:/^\/repositories\/\d+$/,signal});
        return at(plain((value as RawRepository)?.full_name)).join("/");
    },now => work(at(now),now));
    function pull(repository: string, raw: RawPull): MergeRequest {
        if (typeof raw?.number !== "number") throw new IntegrationError("unconfirmed","만든 결과를 읽지 못했습니다.");
        return {id:String(raw.number),url:baseUrl + "/" + repository + "/pull/" + raw.number,state:raw.merged_at ? "merged" : raw.state === "open" ? "open" : "closed",
            source:plain(raw.head?.ref),target:plain(raw.base?.ref)};
    }
    async function me(signal?: AbortSignal) {
        const [login] = texts([((await call({path:"/user",signal})).value as {login?: unknown})?.login]);
        if (!login) throw new IntegrationError("refused","GitHub 계정을 확인할 수 없습니다.");
        return {id:login,name:login};
    }
    async function get(key: string, signal?: AbortSignal) {
        const [repository,number] = issueKey("github",key).split("#");
        const raw = (await call({path:"/repos/{0}/{1}/issues/{2}",segments:[...at(repository),number],moved:/^\/repositories\/\d+\/issues\/\d+$/,signal})).value as RawIssue;
        // After a transfer or a new name of the repository the answer tells where the issue is now.
        return issue(raw,raw?.repository_url ? undefined : repository);
    }
    return {
        me,
        changes:signal => {
            const ask = (key: string, more = "", request: Partial<Call> = {}) => {
                return wherever(issueKey("github",key),async () => (await get(key,signal)).key,now => {
                    const [repository,number] = now.split("#");
                    return call({...request,path:"/repos/{0}/{1}/issues/{2}" + more,segments:[...at(repository),number],signal});
                });
            };
            const read = async (key: string) => (await ask(key)).value as RawIssue;
            return {
                /** GitHub knows only open and closed. Any other word becomes a label. */
                async status(key, wanted) {
                    const word = wanted.trim(), state = isStatusKind(word) ? word === "done" ? "closed" : "open" : /^(open|closed)$/i.test(word) ? word.toLowerCase() : undefined;
                    if (state === undefined) await ask(key,"/labels",{body:{labels:[word]},write:true});
                    else if ((await read(key)).state !== state) await ask(key,"",{method:"PATCH",body:{state},write:true});
                    return state ?? word;
                },
                async assign(key, person) {
                    const login = person?.trim() || (await me(signal)).id;
                    const {value} = await ask(key,"/assignees",{body:{assignees:[login]},write:true});
                    // GitHub leaves out whoever may not be assigned, without a word.
                    if (!list<{login?: unknown}>((value as RawIssue)?.assignees).some(a => String(a?.login).toLowerCase() === login.toLowerCase()))
                        throw new IntegrationError("refused","GitHub에서 이 이슈의 담당자가 될 수 없는 사람입니다: " + plain(login,100));
                    return login;
                },
                async text(key) { const text = (await read(key)).body; return typeof text === "string" ? text : ""; },
                async comment(key, body) { await ask(key,"/comments",{body:{body},write:true}); },
                async commented(key, body, since) {
                    const {id} = await me(signal);
                    for (let page = 1; page <= 10; page++) {
                        const {value} = await ask(key,"/comments",{query:{since:new Date(since).toISOString(),per_page:"100",page:String(page)}});
                        const all = list<{user?: {login?: unknown}; body?: unknown; created_at?: unknown}>(value);
                        if (all.some(c => c.user?.login === id && (timeOf(c.created_at).created ?? 0) >= since && typeof c.body === "string" && sameText(c.body,body))) return true;
                        if (all.length < 100) break;
                    }
                    return false;
                },
            };
        },
        async search(query, _fields, max, signal) {
            const q = /(^|\s)(is|type):(issue|pr|pull-request)(\s|$)/i.test(query) ? query : (query + " is:issue").trim();
            const issues = new Map<string,Issue>();
            for (let page = 1;; page++) {
                const {value} = await call({path:"/search/issues",query:{q,per_page:"100",page:String(page)},signal});
                const answer = value as {items?: unknown; total_count?: unknown; incomplete_results?: unknown}, items = list<RawIssue>(answer?.items);
                for (const i of items.flatMap(raw => raw?.pull_request ? [] : readable(() => issue(raw)))) issues.set(i.key,i);
                const more = items.length > 0 && page * 100 < Number(answer?.total_count ?? 0);
                if (!more || issues.size >= max || page >= 10) return {issues:[...issues.values()].slice(0,max),
                    complete:!more && issues.size <= max && answer?.incomplete_results !== true};
            }
        },
        get:(key, _fields, signal) => get(key,signal),
        async reviews(max, signal) {
            const {value} = await call({path:"/search/issues",query:{q:"is:pr is:open archived:false review-requested:@me",per_page:String(max)},signal});
            return Promise.all(list<RawIssue>((value as {items?: unknown})?.items).slice(0,max).flatMap(raw => {
                const repository = plain(raw?.repository_url).split("/").slice(-2).join("/"), {number} = raw ?? {};
                return typeof number === "number" && validRepository("github",repository) ? [{raw,repository,number}] : [];
            }).map(async ({raw,repository,number}): Promise<ReviewRequest> => {
                const [owner,name] = at(repository);
                // The search does not tell it. The request is listed without it, too.
                const files = await call({path:"/repos/{0}/{1}/pulls/{2}",segments:[owner,name,String(number)],signal}).then(a => (a.value as {changed_files?: unknown})?.changed_files,() => undefined);
                return {repository,number,title:plain(raw.title),author:plain(raw.user?.login,100),url:baseUrl + "/" + repository + "/pull/" + number,...(typeof files === "number" ? {files} : {})};
            }));
        },
        async repositories(query, signal) {
            const {value} = await call(query.trim() ? {path:"/search/repositories",query:{q:query,per_page:"100"},signal} : {path:"/user/repos",query:{sort:"updated",per_page:"100"},signal});
            const items = query.trim() ? list<RawRepository>((value as {items?: unknown})?.items) : list<RawRepository>(value);
            return items.flatMap(r => {
                const name = plain(r?.full_name);
                return validRepository("github",name) ? [{id:String(r.id),name,cloneUrl:baseUrl + "/" + name + ".git",defaultBranch:plain(r.default_branch),url:baseUrl + "/" + name}] : [];
            });
        },
        async mayWrite(repository, signal) {
            const {value} = await call({path:"/repos/{0}/{1}",segments:at(repository),moved:/^\/repositories\/\d+$/,signal});
            return (value as {permissions?: {push?: unknown}})?.permissions?.push === true;
        },
        mergeRequests:signal => ({
            list:(repository, source, target) => inside(repository,signal,async (at,now) => {
                const {value} = await call({path:"/repos/{0}/{1}/pulls",segments:at,query:{head:at[0] + ":" + source,base:target,state:"all",sort:"created",direction:"desc",per_page:"100"},signal});
                // Some servers ignore a filter they do not understand. Anybody may propose a branch of the same name from a fork.
                return list<RawPull>(value).filter(raw => raw?.head?.repo?.id === raw?.base?.repo?.id).map(raw => pull(now,raw)).filter(p => p.source === source && (target === undefined || p.target === target));
            }),
            create:({repository,source,target,title,body}) => inside(repository,signal,async (at,now) =>
                pull(now,(await call({path:"/repos/{0}/{1}/pulls",segments:at,body:{title,body,head:source,base:target},write:true,signal})).value as RawPull)),
            async review(repository, id, people) {
                await inside(repository,signal,at => call({path:"/repos/{0}/{1}/pulls/{2}/requested_reviewers",segments:[...at,id],body:{reviewers:people},write:true,signal}));
            },
        }),
    };
}
