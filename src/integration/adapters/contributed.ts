import { createHash } from "node:crypto";
import type { Contributed, IssueTracker, RepositoryProvider, Setting } from "@ccc/plugin-sdk";
import { leadingValues, leadsElsewhere, webAddress, withoutLogin } from "../../automation/domain/index.js";
import type { ContributionService } from "../../server/presentation/services.js";
import { IntegrationError, issueKey, type Connection, type PluginKind, type IntegrationCode, type Issue,
    type MergeRequest, type Source } from "../domain/index.js";
import { plain, readable, values, type HttpOptions } from "./http.js";
import type { Service } from "./service.js";

type Value = string | number | boolean;
/** A tracker and a repository provider with the same ID are one service with one set of values. */
export interface AddedKind { kind: PluginKind; plugin: string; title: string; settings: Setting[]; tracker?: Contributed<IssueTracker>; provider?: Contributed<RepositoryProvider> }

const fits = ({type,choices}: Setting, value: unknown): value is Value => type === "number" ? typeof value === "number" && Number.isFinite(value) : type === "boolean" ? typeof value === "boolean"
    : typeof value === "string" && value.length <= 8000 && (type !== "choice" || choices?.includes(value) === true);

/** What installed plugins add. Read again on every use, because a plugin can be updated or turned off at any time. */
export function addedKinds(plugins: Pick<ContributionService,"list"> | undefined): AddedKind[] {
    const all = new Map<string,AddedKind>(), own = plugins?.list("settings") ?? [];
    /** The plugin may say only once what its setting means. */
    function marked(setting: Setting, plugin: string): Setting {
        const address = setting.address ?? own.find(s => s.plugin.id === plugin && s.key === setting.key)?.address;
        return address === undefined ? setting : {...setting,address};
    }
    function add(name: "tracker" | "provider", items: Contributed<IssueTracker | RepositoryProvider>[]) {
        // Only an installed plugin has a revision. The built-in entries stand for connections themselves.
        for (const item of items) if (item.plugin.revision) {
            const known = all.get(item.id) ?? {kind:item.id as PluginKind,plugin:item.plugin.id,title:item.title,settings:[]};
            const added = item.settings.filter(s => !known.settings.some(k => k.key === s.key)).map(s => marked(s,item.plugin.id));
            all.set(item.id,{...known,[name]:item,settings:[...known.settings,...added]});
        }
    }
    add("tracker",plugins?.list("issueTrackers") ?? []);
    add("provider",plugins?.list("repositoryProviders") ?? []);
    return [...all.values()];
}
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
/** Where these settings lead, as far as the plugin tells now: its web addresses, and what else decides it, such as a host name
 *  or a marked site. The secrets are bound to both. A login in an address is no part of it. */
export function leadOf({settings}: AddedKind, entered: Record<string,Value> = {}): Pick<Connection,"baseUrl" | "place" | "service"> {
    const web = settings.filter(s => webAddress(s,entered[s.key]) !== undefined), others = settings.filter(s => !web.includes(s));
    const text = (values: [string,string][]) => values.length ? JSON.stringify(values) : undefined;
    const baseUrl = web.map(s => webAddress(s,entered[s.key])).join(" "), certain = text(leadingValues(others,entered,true));
    return {baseUrl,place:text(leadingValues(others,entered)),service:baseUrl || certain ? digest(JSON.stringify([baseUrl,certain])) : undefined};
}
/** What the plugin declares now decides where a connection leads and which of its values are secrets.
 *  `became`: those that were an ordinary setting until now. Only values that were declared as such are ever stored in `settings`. */
export function declared(kind: AddedKind, c: Connection): {connection: Connection; became: Record<string,string>} {
    const isSecret = (key: string) => kind.settings.some(s => s.key === key && s.type === "secret");
    const open = (all: Record<string,Value>) => Object.fromEntries(Object.entries(all).filter(([key]) => !isSecret(key)));
    const became = Object.fromEntries(Object.entries(c.settings ?? {}).flatMap(([key,value]) => isSecret(key) && value !== "" ? [[key,String(value)]] : []));
    const settings = open(c.settings ?? {}), past = c.past?.map(p => ({...p,settings:open(p.settings)}));
    return {connection:{...c,settings,past,...leadOf(kind,settings),repositories:kind.provider !== undefined},became};
}
/** What the user made of a connection. Its assignments keep their name while it leads to the same service, and get it back with that service. */
export function withValues(kind: AddedKind, next: Connection, before: Connection | undefined): Connection {
    const {connection} = declared(kind,next), {id,settings = {},service} = connection;
    const known: Source[] = before?.kind !== next.kind ? [] : [{source:before.source ?? id,settings:before.settings ?? {}},...before.past ?? []];
    const same = known.find(k => leadOf(kind,k.settings).service === service);
    // All values, because nobody knows whether one that is not marked names the service too.
    const values = JSON.stringify(Object.entries(settings).sort(([a],[b]) => a < b ? -1 : 1));
    const source = same?.source ?? (service === undefined ? id : digest(values)), past = known.filter(k => k.source !== source);
    return {...connection,source,past:past.length ? past : undefined};
}
/** The values that the user entered, checked. */
export function readSettings(kind: AddedKind, entered: Record<string,Value>) {
    const kept: Record<string,Value> = {};
    for (const setting of kind.settings) {
        const value = entered[setting.key];
        if (value === undefined || setting.type === "secret") continue;
        const refused = (message: string) => new IntegrationError("invalid",message,undefined,"settings." + setting.key);
        if (!fits(setting,value)) throw refused(setting.title + " 값을 확인하세요.");
        if (withoutLogin(setting,value) !== undefined) throw refused("주소에 로그인 정보를 넣지 마세요.");
        kept[setting.key] = value;
    }
    return kept;
}
type Values = Readonly<Record<string,unknown>>;
/** What a service gets: the values of the connection, then those saved for the whole plugin, then the defaults. */
const given = (settings: Setting[], own: Values, shared: Values) =>
    Object.fromEntries(settings.flatMap(s => { const value = [own[s.key],shared[s.key],s.default].find(v => fits(s,v)); return value === undefined ? [] : [[s.key,value]]; }));
/** Everything that may decide where the service of this connection is, also what only the plugin itself reads.
 *  A secret says nothing about that, and a number or a switch only if the plugin marks it. */
const names = (s: {type: string; address?: boolean}) => s.type !== "secret" && (s.address === true || !["number","boolean"].includes(s.type));
export function placeValues({settings: own = {}}: Connection, kind: AddedKind, plugins: Pick<ContributionService,"list" | "settings">): Values {
    const saved = plugins.settings(kind.plugin), shared = Object.fromEntries(plugins.list("settings").filter(s => s.plugin.id === kind.plugin && names(s)).map(s => [s.key,saved[s.key]]));
    return {...shared,...given(kind.settings.filter(names),own,shared)};
}

/** What was saved for the whole plugin. Its secrets belong to its own address, so a connection with another one needs its own.
 *  `withheld`: the secrets that this connection does not get. */
function sharedWith({settings: own = {}}: Connection, kind: AddedKind, shared: Values): {values: Values; withheld: string[]} {
    if (!leadsElsewhere(kind.settings,shared,own)) return {values:shared,withheld:[]};
    const withheld = kind.settings.filter(s => s.type === "secret" && shared[s.key]).map(s => s.key);
    return {values:Object.fromEntries(Object.entries(shared).filter(([key]) => !withheld.includes(key))),withheld};
}

/** The secrets that this connection takes from the settings of the plugin. */
export const commonSecrets = (connection: Connection, kind: AddedKind, shared: Values) => {
    const {values} = sharedWith(connection,kind,shared);
    return kind.settings.filter(s => s.type === "secret" && values[s.key]).map(s => s.key);
};

/** Only a web address, without a login. It is shown as a link and may become part of a start command. */
function address(value: unknown) {
    try {
        const url = new URL(typeof value === "string" ? value : "");
        return ["https:","http:"].includes(url.protocol) && !url.username && !url.password && url.href.length <= 1000 ? url.href : "";
    } catch { return ""; }
}
const codes = new Set<string>(["not-found","login","limited","refused","unreachable","exists","unconfirmed","invalid","failed"] satisfies IntegrationCode[]);
/** After these nobody knows whether a write was carried out. */
const lost: ReadonlySet<IntegrationCode> = new Set<IntegrationCode>(["failed","unreachable","changed"]);
/** Reported by CCC because the process of the plugin did not answer. */
const silent = new Set(["timeout","cancelled","busy","plugin-stopped","closing","crashed","hang","flood","protocol","activation-failed","activation-timeout","integrity"]);

export interface AddedPorts {
    kind(): AddedKind | undefined;
    /** Saved for the whole plugin, with defaults. */
    shared(plugin: string): Values;
    secrets(): Record<string,string>;
}
/** A service of a plugin behind the same interface as the built-in ones. Its answers are as untrusted as those of an outside service. */
export function addedService(connection: Connection, ports: AddedPorts, {timeoutMs = 30000,signal:life}: HttpOptions = {}): Service {
    async function ask<T>(work: (kind: AddedKind, settings: Values, signal: AbortSignal) => Promise<T>, signal?: AbortSignal, limit = timeoutMs): Promise<T> {
        const kind = ports.kind();
        if (!kind) throw new IntegrationError("not-configured",connection.name + " 연결의 플러그인이 꺼져 있습니다. 설정의 플러그인에서 확인하세요.");
        const secrets = ports.secrets();
        const {values:shared,withheld} = sharedWith(connection,kind,ports.shared(kind.plugin));
        const own = Object.fromEntries(kind.settings.map(({key,type}) => [key,type === "secret" ? secrets[key] : connection.settings?.[key]]));
        const settings = given(kind.settings,own,shared);
        const missing = kind.settings.filter(s => withheld.includes(s.key) && !secrets[s.key]).map(s => s.title);
        const hint = !missing.length ? "" : " 연결의 주소가 플러그인 설정과 달라 플러그인에 저장한 비밀 값을 쓰지 않았습니다. 이 연결에 저장하세요: " + missing.join(", ");
        try { return await work(kind,settings,AbortSignal.any([signal,life,AbortSignal.timeout(limit)].filter(s => s !== undefined))); }
        catch (error) {
            if (error instanceof IntegrationError) throw error;
            const {code = "",message = "",retryAt} = error as {code?: string; message?: string; retryAt?: unknown};
            // The plugin may write a login in any form, for example encoded, so nothing of its text is passed on.
            // Those of the whole plugin are not checked for a login.
            const text = kind.settings.some(s => withoutLogin(s,settings[s.key]) !== undefined)
                ? "주소에 로그인 정보가 들어 있어 플러그인이 알린 오류 내용은 표시하지 않습니다. 주소에서 로그인 정보를 빼고 저장하세요."
                : plain(Object.values(secrets).filter(s => s.length >= 4).reduce((all,s) => all.replaceAll(s,"***"),String(message)),300);
            if (code === "unconfirmed") throw new IntegrationError("unconfirmed","응답을 받지 못해 결과를 알 수 없습니다.");
            if (life?.aborted) throw new IntegrationError("changed",connection.name + "의 연결 설정이 바뀌어 요청을 중단했습니다.");
            // Without a code nobody knows what the plugin found.
            throw new IntegrationError(silent.has(code) ? "unreachable" : codes.has(code) ? code as IntegrationCode : "failed",connection.name + ": " + (text || "요청을 처리하지 못했습니다.") + hint,typeof retryAt === "number" ? retryAt : undefined);
        }
    }
    function issue(value: unknown): Issue {
        const raw = (value ?? {}) as Record<string,unknown>, fields = raw.fields && typeof raw.fields === "object" ? Object.entries(raw.fields) : [];
        return {key:issueKey(connection.kind,raw.key),url:address(raw.url),title:plain(raw.title),status:plain(raw.status,100),
            fields:Object.fromEntries(fields.slice(0,200).map(([name,field]) => [plain(name,200),values(field).slice(0,100)]))};
    }
    const rows = (value: unknown) => {
        if (!Array.isArray(value)) throw new IntegrationError("refused",connection.name + "의 응답을 읽을 수 없습니다.");
        return value as unknown[];
    };
    function merge(value: unknown): MergeRequest {
        const raw = (value ?? {}) as Record<string,unknown>, id = plain(raw.id,100), {state} = raw;
        if (!id || (state !== "open" && state !== "merged" && state !== "closed")) throw new IntegrationError("unconfirmed","결과를 읽지 못했습니다.");
        return {id,url:address(raw.url),state,source:plain(raw.source),target:plain(raw.target)};
    }
    const {provider} = ports.kind() ?? {};
    return {
        async search(query, _fields, max, signal) {
            const found = rows(await ask(({tracker},settings,s) => {
                if (!tracker) throw new IntegrationError("unsupported",connection.name + "에는 이슈가 없습니다.");
                return tracker.search(settings,query,s);
            },signal));
            const issues = found.slice(0,max).flatMap(raw => readable(() => issue(raw)));
            if (found.length && !issues.length) throw new IntegrationError("refused",connection.name + "의 이슈 키를 쓸 수 없습니다. 영문, 숫자와 . _ - / #만 쓸 수 있습니다.");
            // The contract has no pages: the answer is everything the plugin found.
            return {issues,complete:found.length <= max};
        },
        get:async (key, _fields, signal) => issue(await ask(({tracker},settings,s) => {
            if (!tracker) throw new IntegrationError("unsupported",connection.name + "에는 이슈가 없습니다.");
            return tracker.get(settings,issueKey(connection.kind,key),s);
        },signal)),
        ...(provider ? {
            repositories:async (query: string, signal?: AbortSignal) => rows(await ask(({provider:p},settings,s) => p!.search(settings,query,s),signal)).slice(0,200).flatMap(value => {
                const r = (value ?? {}) as Record<string,unknown>, name = plain(r.name), cloneUrl = plain(r.cloneUrl,2048);
                return name && cloneUrl ? [{id:plain(r.id) || name,name,cloneUrl,defaultBranch:plain(r.defaultBranch),url:address(r.url)}] : [];
            }),
        } : {}),
        // Without a way to look first, a lost answer could end in a second merge request.
        ...(provider?.findMergeRequest ? {mergeRequests:(signal?: AbortSignal) => ({
            async list(repository: string, source: string) {
                const found = await ask(({provider:p},settings,s) => p!.findMergeRequest!(settings,repository,source,s),signal);
                return found ? [merge(found)] : [];
            },
            create:async request => {
                if (!provider.createMergeRequest) throw new IntegrationError("unsupported",connection.name + "에서는 병합 요청을 만들 수 없습니다.");
                return merge(await ask(({provider:p},settings,s) => p!.createMergeRequest!(settings,request,s),signal,60000).catch((error: unknown) => {
                    // Without a clear refusal it may have been created. It is looked up and not sent again.
                    throw error instanceof IntegrationError && lost.has(error.code) ? new IntegrationError("unconfirmed",error.message) : error;
                }));
            },
        })} satisfies Pick<Service,"mergeRequests"> : {}),
    };
}
