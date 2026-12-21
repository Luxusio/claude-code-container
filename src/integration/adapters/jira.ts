import { IntegrationError, issueKey, issueUrl, type Connection, type Issue } from "../domain/index.js";
import { httpClient, maxPages, plain, readable, type HttpOptions } from "./http.js";
import type { Service } from "./service.js";

interface RawIssue { key?: unknown; fields?: Record<string,unknown> }
const always = ["summary","status","assignee","fixVersions","labels"];
const fieldsMs = 10 * 60000;

/** Text of a field, whatever its type: version, option, user, cascade, list or plain value. */
function values(value: unknown): string[] {
    if (value === null || value === undefined) return [];
    if (Array.isArray(value)) return value.flatMap(values);
    if (typeof value === "object") {
        const v = value as Record<string,unknown>;
        return values(v.value ?? v.name ?? v.accountId ?? v.key);
    }
    const text = plain(value);
    return text ? [text] : [];
}

export function jira(connection: Connection, token: () => string, options?: HttpOptions): Service {
    const cloud = connection.kind === "jira-cloud";
    const api = "/rest/api/" + (cloud ? "3" : "2");
    const call = httpClient(connection,connection.baseUrl,() => ({"X-Atlassian-Token":"no-check",
        Authorization:cloud ? "Basic " + Buffer.from((connection.email ?? "") + ":" + token()).toString("base64") : "Bearer " + token()}),options);
    let known: {at: number; list: {id: string; name: string}[]} | undefined;
    const now = options?.now ?? Date.now;

    /** Custom fields have generated IDs. The user writes the name shown in Jira. */
    async function resolve(wanted: string[], signal?: AbortSignal) {
        const custom = wanted.filter(w => !always.includes(w) && !/^customfield_\d+$/.test(w));
        if (custom.length && (!known || now() - known.at > fieldsMs)) {
            const {value} = await call({path:api + "/field",signal});
            known = {at:now(),list:(Array.isArray(value) ? value : []).flatMap((f: {id?: unknown; name?: unknown}) =>
                typeof f?.id === "string" && /^[\w-]{1,100}$/.test(f.id) && typeof f.name === "string" ? [{id:f.id,name:f.name}] : [])};
        }
        return new Map(wanted.map(w => [w,custom.includes(w)
            ? known!.list.filter(f => f.id === w || f.name.trim().toLowerCase() === w.trim().toLowerCase()).map(f => f.id) : [w]]));
    }
    function issue(raw: RawIssue, ids: Map<string,string[]>): Issue {
        const key = issueKey(connection.kind,raw?.key), f = raw.fields ?? {};
        const assignee = f.assignee as {accountId?: unknown; name?: unknown; key?: unknown} | null | undefined;
        return {key,url:issueUrl(connection,key),title:plain(f.summary),status:plain((f.status as {name?: unknown} | undefined)?.name,100),
            // Several fields may share a name. Different values then count as ambiguous.
            fields:{fixVersions:values(f.fixVersions),labels:values(f.labels),
                ...Object.fromEntries([...ids].map(([name,list]) => [name,[...new Set(list.flatMap(id => values(f[id])))]])),
                assignee:assignee ? values(assignee.accountId ?? assignee.name ?? assignee.key) : []}};
    }
    const asked = (ids: Map<string,string[]>) => [...new Set([...always,...[...ids.values()].flat()])];
    return {
        async me(signal) {
            const {value} = await call({path:api + "/myself",signal});
            const me = value as {accountId?: unknown; name?: unknown; key?: unknown; displayName?: unknown};
            const [id] = values(me?.accountId ?? me?.name ?? me?.key);
            if (!id) throw new IntegrationError("refused","Jira 계정을 확인할 수 없습니다.");
            return {id,name:plain(me.displayName,100) || id};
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
                if (!more || issues.size >= max || issues.size === before || count >= maxPages) return {issues:[...issues.values()],complete:!more};
            }
        },
        async get(key, wanted, signal) {
            const ids = await resolve(wanted,signal);
            const {value} = await call({path:api + "/issue/{0}",segments:[issueKey(connection.kind,key)],query:{fields:asked(ids).join(",")},signal});
            return issue(value as RawIssue,ids);
        },
    };
}
