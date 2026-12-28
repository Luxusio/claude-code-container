import { IntegrationError, isStatusKind, issueKey, issueUrl, sameText, type Connection, type Issue, type StatusKind } from "../domain/index.js";
import { httpClient, maxPages, plain, readable, timeOf, values, type Call, type HttpOptions } from "./http.js";
import type { Service } from "./service.js";

interface RawIssue { key?: unknown; fields?: Record<string,unknown> }
const always = ["summary","status","assignee","reporter","created","fixVersions","labels"];
/** Each status of Jira belongs to one of these, whatever the project calls it. */
const categories: Record<StatusKind,string> = {open:"new",progress:"indeterminate",done:"done"};
interface RawStatus { name?: unknown; statusCategory?: {key?: unknown} }
interface RawPerson { accountId?: unknown; name?: unknown; key?: unknown }
interface RawNode { type?: unknown; text?: unknown; content?: unknown; attrs?: {text?: unknown; url?: unknown; shortName?: unknown} }
/** These hold words. Every other part of a document that holds something holds parts like these. */
const lines: ReadonlySet<unknown> = new Set(["paragraph","heading","codeBlock","taskItem","decisionItem","caption","blockCard","embedCard"]);
/** The text of a description or comment. Jira Cloud answers with a document. */
function said(body: unknown): string {
    if (typeof body === "string") return body;
    function read({type,text,content,attrs}: RawNode): string {
        if (type === "hardBreak") return "\n";
        const own = Array.isArray(content) ? (content as (RawNode | null)[]).map(node => read(node ?? {})).join("") : [text,attrs?.text,attrs?.url,attrs?.shortName].find(t => typeof t === "string") as string | undefined ?? "";
        return lines.has(type) ? own + "\n" : own;
    }
    return read((body ?? {}) as RawNode).replace(/\n$/,"");
}
const fieldsMs = 10 * 60000;

export function jira(connection: Connection, token: () => string, options?: HttpOptions): Service & Required<Pick<Service,"me">> {
    const cloud = connection.kind === "jira-cloud";
    const api = "/rest/api/" + (cloud ? "3" : "2");
    const ask = httpClient(connection,connection.baseUrl,() => ({"X-Atlassian-Token":"no-check",
        Authorization:cloud ? "Basic " + Buffer.from((connection.email ?? "") + ":" + token()).toString("base64") : "Bearer " + token()}),options);
    const whoami = (signal?: AbortSignal) => ask({path:api + "/myself",signal});
    /** Without a valid sign-in Jira hides an issue instead of refusing it. So nothing counts as gone before the account is sure. */
    const call = (request: Call) => ask(request).catch(async (error: unknown) => {
        if (error instanceof IntegrationError && error.code === "not-found") await whoami(request.signal);
        throw error;
    });
    let known: {at: number; list: {id: string; name: string}[]} | undefined;
    const now = options?.now ?? Date.now;

    /** Custom fields have generated IDs. The user writes the name shown in Jira. */
    async function resolve(wanted: string[], signal?: AbortSignal) {
        const custom = wanted.filter(w => !always.includes(w) && !/^customfield_\d+$/.test(w));
        if (custom.length && (!known || now() - known.at > fieldsMs)) {
            const {value} = await call({path:api + "/field",signal});
            // To a login that it does not know, Jira answers with the few fields that anybody may see. Kept, that list would hide the
            // others also after the login is right again. This request is refused then.
            await me(signal);
            known = {at:now(),list:(Array.isArray(value) ? value : []).flatMap((f: {id?: unknown; name?: unknown}) =>
                typeof f?.id === "string" && /^[\w-]{1,100}$/.test(f.id) && typeof f.name === "string" ? [{id:f.id,name:f.name}] : [])};
        }
        return new Map(wanted.map(w => [w,custom.includes(w)
            ? known!.list.filter(f => f.id === w || f.name.trim().toLowerCase() === w.trim().toLowerCase()).map(f => f.id) : [w]]));
    }
    function issue(raw: RawIssue, ids: Map<string,string[]>): Issue {
        const key = issueKey(connection.kind,raw?.key), f = raw.fields ?? {};
        const person = (value: unknown) => { const p = value as RawPerson | null | undefined; return p ? values(p.accountId ?? p.name ?? p.key) : []; };
        return {key,url:issueUrl(connection,key),title:plain(f.summary),status:plain((f.status as {name?: unknown} | undefined)?.name,100),
            // Several fields may share a name. Different values then count as ambiguous.
            fields:{fixVersions:values(f.fixVersions),labels:values(f.labels),
                ...Object.fromEntries([...ids].map(([name,list]) => [name,[...new Set(list.flatMap(id => values(f[id])))]])),
                assignee:person(f.assignee),reporter:person(f.reporter)},...timeOf(f.created)};
    }
    /** Jira Cloud wants a document instead of text. */
    const written = (body: string) => !cloud ? body : {type:"doc",version:1,content:body.split("\n").map(line => ({type:"paragraph",
        content:line.split(/(https?:\/\/[^\s<>"']+)/).filter(Boolean).map(text => ({type:"text",text,...(/^https?:\/\//.test(text) && URL.canParse(text) ? {marks:[{type:"link",attrs:{href:text}}]} : {})}))}))};
    const asked = (ids: Map<string,string[]>) => [...new Set([...always,...[...ids.values()].flat()])];
    async function me(signal?: AbortSignal) {
        const {value} = await whoami(signal);
        const own = value as RawPerson & {displayName?: unknown}, [id] = values(own?.accountId ?? own?.name ?? own?.key);
        if (!id) throw new IntegrationError("refused","Jira 계정을 확인할 수 없습니다.");
        return {id,name:plain(own.displayName,100) || id};
    }
    /** A person by what a user knows: the e-mail address, the login or the name. */
    async function personOf(text: string, signal?: AbortSignal) {
        const {value} = await call({path:api + "/user/search",query:cloud ? {query:text,maxResults:"100"} : {username:text,maxResults:"100"},signal});
        const all = (Array.isArray(value) ? value : []) as (RawPerson & {displayName?: unknown; emailAddress?: unknown})[];
        const exact = all.filter(p => [p.accountId,p.name,p.displayName,p.emailAddress].some(v => typeof v === "string" && v.toLowerCase() === text.toLowerCase()));
        // Jira finds parts of a name too. Only an address that it found but does not show is as good as the exact one.
        const found = exact.length || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) || all.length !== 1 || all[0].emailAddress ? exact : all;
        const [id] = found.length === 1 ? values(found[0].accountId ?? found[0].name ?? found[0].key) : [];
        const near = all.slice(0,3).map(p => plain(p.displayName,100) || plain(p.name,100)).filter(Boolean).join(", ");
        if (!id) throw new IntegrationError("refused",(found.length ? "이름이 같은 사람이 여럿입니다: " : "Jira에서 찾을 수 없는 사람입니다: ") + plain(text,100)
            + (found.length ? ". 이메일이나 로그인 이름을 적으세요." : near ? ". 이름 전체를 적으세요. 비슷한 사람: " + near : ""));
        return id;
    }
    return {
        me,
        changes:signal => {
            const path = api + "/issue/{0}", segments = (key: string) => [issueKey(connection.kind,key)];
            return {
                async status(key, wanted) {
                    const fits = (s: RawStatus | undefined) => isStatusKind(wanted) ? s?.statusCategory?.key === categories[wanted] : plain(s?.name,100).toLowerCase() === wanted.trim().toLowerCase();
                    const read = async () => ((await call({path,segments:segments(key),query:{fields:"status"},signal})).value as RawIssue)?.fields?.status as RawStatus | undefined;
                    const now = await read();
                    if (fits(now)) return plain(now?.name,100);
                    const {value} = await call({path:path + "/transitions",segments:segments(key),signal});
                    const ways = ((value as {transitions?: unknown})?.transitions ?? []) as {id?: unknown; name?: unknown; to?: RawStatus}[];
                    const way = ways.find(t => fits(t.to)) ?? ways.find(t => !isStatusKind(wanted) && plain(t.name,100).toLowerCase() === wanted.trim().toLowerCase());
                    if (!way) throw new IntegrationError("refused","이 이슈를 지금 상태에서 바로 바꿀 수 없습니다. 바꿀 수 있는 상태: " + (ways.map(t => plain(t.to?.name,100)).filter(Boolean).join(", ") || "없음"));
                    await call({path:path + "/transitions",segments:segments(key),body:{transition:{id:way.id}},write:true,signal});
                    return plain(way.to?.name,100) || plain((await read())?.name,100);
                },
                async assign(key, person) {
                    const id = person ? await personOf(person,signal) : (await me(signal)).id;
                    await call({path:path + "/assignee",segments:segments(key),method:"PUT",body:cloud ? {accountId:id} : {name:id},write:true,signal});
                    return id;
                },
                async text(key) { return said(((await call({path,segments:segments(key),query:{fields:"description"},signal})).value as RawIssue)?.fields?.description); },
                async comment(key, body) { await call({path:path + "/comment",segments:segments(key),body:{body:written(body)},write:true,signal}); },
                async commented(key, body, since) {
                    const {id} = await me(signal), {value} = await call({path:path + "/comment",segments:segments(key),query:{orderBy:"-created",maxResults:"100"},signal});
                    return (((value as {comments?: unknown})?.comments ?? []) as {author?: RawPerson; body?: unknown; created?: unknown}[]).some(c =>
                        values(c.author?.accountId ?? c.author?.name ?? c.author?.key).includes(id) && (timeOf(c.created).created ?? 0) >= since && sameText(said(c.body),body));
                },
            };
        },
        async search(jql, wanted, max, signal) {
            const ids = await resolve(wanted,signal), fields = asked(ids);
            const issues = new Map<string,Issue>();
            let next: string | undefined, startAt = 0;
            for (let count = 1;; count++) {
                const maxResults = Math.min(100,max - issues.size);
                const {value} = await call({path:api + (cloud ? "/search/jql" : "/search"),signal,
                    body:{jql,fields,maxResults,...(cloud ? next ? {nextPageToken:next} : {} : {startAt})}});
                const page = value as {issues?: RawIssue[]; nextPageToken?: unknown; isLast?: unknown; total?: unknown};
                const list = Array.isArray(page?.issues) ? page.issues : [];
                const before = issues.size;
                for (const i of list.flatMap(raw => readable(() => issue(raw,ids)))) issues.set(i.key,i);
                startAt += list.length;
                next = typeof page?.nextPageToken === "string" && page.isLast !== true ? page.nextPageToken : undefined;
                const more = list.length > 0 && (cloud ? next !== undefined : startAt < Number(page?.total ?? 0));
                if (more && issues.size < max && issues.size > before && count < maxPages) continue;
                // Whatever is missing in a complete answer leaves the queue. A stranger gets a shorter one, too.
                if (!more) await whoami(signal);
                return {issues:[...issues.values()],complete:!more};
            }
        },
        async get(key, wanted, signal) {
            const ids = await resolve(wanted,signal);
            const {value} = await call({path:api + "/issue/{0}",segments:[issueKey(connection.kind,key)],query:{fields:asked(ids).join(",")},signal});
            return issue(value as RawIssue,ids);
        },
    };
}
