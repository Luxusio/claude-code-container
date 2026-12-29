import { setTimeout as delay } from "node:timers/promises";
import { withoutLogin } from "../../automation/domain/index.js";
import { IntegrationError, type Connection } from "../domain/index.js";

/** The address of a built-in service, for the rules that tell what an address is. */
export const builtinAddress = {key:"baseUrl",type:"text",address:true} as const;
const loopback = new Set(["127.0.0.1","[::1]","localhost"]);
/** The only addresses a token is ever sent to. */
export function serviceAddress(value: string) {
    const refused = (message: string) => new IntegrationError("invalid",message,undefined,"baseUrl");
    const login = withoutLogin(builtinAddress,value) !== undefined;
    let url: URL;
    try { url = new URL(value.trim()); }
    catch { throw refused(login ? "주소에 로그인 정보를 넣지 마세요." : "https://로 시작하는 주소를 입력하세요."); }
    if (login || url.search || url.hash) throw refused("주소에 로그인 정보나 매개변수를 넣지 마세요.");
    if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback.has(url.hostname))) throw refused("https 주소만 사용할 수 있습니다.");
    return url.origin + url.pathname.replace(/\/+$/,"");
}

export interface Call {
    /** Fixed path of the service API. Values from outside belong in `segments` or `query`. */
    path: string;
    segments?: string[];
    query?: Record<string,string | undefined>;
    body?: unknown;
    /** With a body it is POST unless named here. */
    method?: "PUT" | "PATCH";
    /** A lost answer to a write is `unconfirmed`. */
    write?: boolean;
    /** Path of the same thing at another place. Only such a redirect is followed, once and within the configured address. */
    moved?: RegExp;
    signal?: AbortSignal;
}
export interface HttpOptions { timeoutMs?: number; /** For all pages of one search. */ searchMs?: number; now?: () => number; shortWaitMs?: number; /** Ends all calls, also between two attempts. */ signal?: AbortSignal }
/** A service may announce pages without end. */
export const maxPages = 20;
/** One unreadable entry must not hide the others. */
export function readable<T>(read: () => T): T[] {
    try { return [read()]; }
    catch (error) { if (error instanceof IntegrationError && error.code === "invalid") return []; throw error; }
}
const maxBytes = 8 * 1024 * 1024;

/** Untrusted text for display: no control or direction characters, limited length. */
export const plain = (value: unknown, length = 500) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]+/g," ").trim().slice(0,length);

/** A time of a service. Nothing if it cannot be read. */
export function timeOf(value: unknown): {created?: number} {
    const at = typeof value === "string" ? Date.parse(value) : NaN;
    return Number.isNaN(at) ? {} : {created:at};
}

/** Text of a field, whatever its type: version, option, user, cascade, list or plain value. */
export function values(value: unknown): string[] {
    if (value === null || value === undefined) return [];
    if (Array.isArray(value)) return value.flatMap(values);
    if (typeof value === "object") {
        const v = value as Record<string,unknown>;
        return values(v.value ?? v.name ?? v.accountId ?? v.key);
    }
    const text = plain(value);
    return text ? [text] : [];
}

/** Codes of a certificate that is not trusted. The connection ends before the request goes out. */
const distrusted = /^(CERT_|ERR_TLS_CERT_|UNABLE_TO_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$)/;
interface Cause { code?: unknown; syscall?: unknown; errors?: unknown; cause?: unknown; message?: unknown; hostname?: unknown; port?: unknown }
const causeOf = (error: unknown) => (error as {cause?: unknown} | undefined)?.cause as Cause | undefined;
/** What a proxy on the way answered in place of a connection. */
function proxyStatus(error: unknown) {
    let at = causeOf(error);
    for (let depth = 0; at && depth < 5; depth++, at = causeOf(at)) {
        const status = /^Proxy response \((\d+)\)/.exec(typeof at.message === "string" ? at.message : "")?.[1];
        if (status) return Number(status);
    }
}
/** Git and curl know them, Node.js does not. */
const ranges = () => /\/\d/.test(process.env.NO_PROXY ?? process.env.no_proxy ?? "") ? " 회사 안의 주소라면 NO_PROXY에 범위(10.0.0.0/8) 대신 그 주소를 그대로 적고 CCC를 다시 시작하세요." : "";
/** What the way to the service needs, such as the network of a company. Undefined: the error does not say it. */
function passage(name: string, error: unknown, url: URL) {
    const status = proxyStatus(error), cause = causeOf(error), code = typeof cause?.code === "string" ? cause.code : "";
    const first = Array.isArray(cause?.errors) && cause.errors.length ? cause.errors[0] as Cause : cause;
    if (status === 407) return "프록시가 로그인을 요구해 " + name + "에 연결하지 못했습니다. HTTPS_PROXY에 http://사용자:비밀번호@프록시주소:포트 형식으로 넣고 CCC를 다시 시작하세요.";
    if (status && status >= 500) return "프록시가 " + name + "에 연결하지 못했습니다. 연결의 주소를 확인하고, 맞다면 잠시 뒤 다시 시도하세요.";
    if (status) return "프록시가 " + name + "(으)로 가는 연결을 막았습니다. 네트워크 관리자에게 이 주소를 열어 달라고 요청하세요." + ranges();
    if (code === "CERT_HAS_EXPIRED" || code === "ERR_TLS_CERT_ALTNAME_INVALID") return name + "의 인증서가 만료되었거나 다른 주소의 것입니다. 연결의 주소를 확인하고, 맞다면 그 서버의 관리자에게 알리세요.";
    if (distrusted.test(code)) return name + "의 인증서를 확인할 수 없습니다. 회사 인증서 파일의 경로를 NODE_EXTRA_CA_CERTS에 넣고 CCC를 다시 시작하세요.";
    // It looked for another name or port than that of the service, so for the proxy.
    if (first?.syscall === "getaddrinfo" && typeof first.hostname === "string" && first.hostname !== url.hostname
        || first?.syscall === "connect" && typeof first.port === "number" && first.port !== Number(url.port || (url.protocol === "https:" ? 443 : 80)))
        return "프록시에 연결할 수 없어 " + name + "에 연결하지 못했습니다. 네트워크 연결과 HTTPS_PROXY의 주소를 확인하세요. 주소를 바꿨다면 CCC를 다시 시작하세요.";
}
/** Whether no connection came about, so that the service cannot have got the request. */
function neverSent(error: unknown) {
    if (proxyStatus(error)) return true;
    const cause = causeOf(error);
    // One for each address of the name.
    const all = Array.isArray(cause?.errors) && cause.errors.length ? cause.errors as Cause[] : [cause];
    return all.every(c => c?.syscall === "connect" || c?.syscall === "getaddrinfo" || c?.code === "UND_ERR_CONNECT_TIMEOUT" || typeof c?.code === "string" && distrusted.test(c.code));
}
function retryTime(headers: Headers, now: number) {
    const after = headers.get("retry-after");
    if (after && /^\d+$/.test(after.trim())) return now + Number(after) * 1000;
    const date = after ? Date.parse(after) : NaN;
    if (!Number.isNaN(date)) return date;
    // While requests are left, another limit holds. This time says nothing about that one.
    if (Number(headers.get("x-ratelimit-remaining") ?? 0) > 0) return undefined;
    const reset = headers.get("x-ratelimit-reset") ?? headers.get("ratelimit-reset");
    if (reset && /^\d+$/.test(reset)) return Number(reset) * 1000;
}
async function text(response: Response) {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
        size += (chunk as Uint8Array).length;
        if (size > maxBytes) throw new IntegrationError("failed","응답이 너무 큽니다.");
        chunks.push(chunk as Uint8Array);
    }
    return Buffer.concat(chunks).toString("utf8");
}
/** What a service says about a refusal: a text, a list, or texts by the name of a field, one in the other. */
function reasons(value: unknown, field = ""): string[] {
    if (typeof value === "string") return value.trim() ? [field && field !== "base" ? field + ": " + value : value] : [];
    if (Array.isArray(value)) return value.flatMap(v => reasons(v,field));
    if (typeof value !== "object" || value === null) return [];
    const {message,field:at,code} = value as {message?: unknown; field?: unknown; code?: unknown};
    if (typeof message === "string") return [message];
    // GitHub names only the field.
    if (at === "head" && code === "invalid") return ["작업 브랜치가 원격 저장소에 없습니다. 브랜치를 먼저 push하세요."];
    if (typeof code === "string") return [typeof at === "string" ? at + ": " + code : code];
    return Object.entries(value).flatMap(([name,v]) => reasons(v,name));
}
/** Why the service refused. Shown as text, for example an error in a JQL query. */
function reason(body: string) {
    try {
        const value = JSON.parse(body) as {message?: unknown; errorMessages?: unknown; errors?: unknown};
        return plain([value.errorMessages,value.message,value.errors].flatMap(v => reasons(v)).join(" "),300);
    } catch { return ""; }
}

/** Jira names a refused sign-in in this header, and may still answer like to a stranger, who sees nothing. */
const refusedLogin = /AUTHENTICATED_FAILED|AUTHENTICATION_DENIED/;
/** GitHub names its second limit, for many requests at once, only in the text. */
const limitWords = /\brate limit|\babuse detection/i;

/** Does something in a repository, wherever it is now. A service answers a request for the earlier name of a renamed or moved one with a
 *  redirect, and may refuse a change. It has done nothing then, so the same is asked again with the present name. */
export async function wherever<T>(repository: string, present: () => Promise<string>, work: (repository: string) => Promise<T>): Promise<T> {
    try { return await work(repository); }
    catch (error) {
        const code = error instanceof IntegrationError ? error.code : undefined;
        if (code !== "redirected" && code !== "refused") throw error;
        const name = await present().catch((other: unknown) => { throw code === "redirected" ? other : error; });
        if (name.toLowerCase() === repository.toLowerCase()) throw error;
        return work(name);
    }
}

/** Requests to one configured service. Errors never contain the address, headers or token. */
export function httpClient(connection: Connection, api: string, headers: () => Record<string,string>, options: HttpOptions = {}) {
    const {timeoutMs = 15000,now = Date.now,shortWaitMs = 5000} = options;
    const root = serviceAddress(api);
    let blockedUntil = 0;
    /** Path of a redirect that stays within the configured address. */
    function within(location: string | null, from: URL) {
        const href = location && URL.canParse(location,from) ? new URL(location,from).href : "";
        return href.startsWith(root + "/") ? href.slice(root.length) : undefined;
    }
    async function once(call: Call): Promise<{value: unknown; headers: Headers}> {
        const {path,segments = [],query = {},body,write} = call;
        const signals = [call.signal,options.signal].filter(s => s !== undefined);
        const stopped = () => options.signal?.aborted ? new IntegrationError("changed",connection.name + "의 연결 설정이 바뀌어 요청을 중단했습니다.") : undefined;
        if (stopped()) throw stopped();
        if (segments.some(s => !s || s === "." || s === "..")) throw new IntegrationError("invalid","잘못된 이름입니다.");
        const url = new URL(root + path.replace(/\{(\d)\}/g,(_all,n: string) => encodeURIComponent(segments[Number(n)])));
        if (url.href !== root && !url.href.startsWith(root + "/")) throw new IntegrationError("invalid","설정한 주소 밖으로 요청할 수 없습니다.");
        for (const [name,value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(name,value);
        if (blockedUntil > now()) throw limited(blockedUntil);
        const authorization = headers();
        const timeout = AbortSignal.timeout(timeoutMs);
        let response: Response, content: string;
        const late = signals.some(s => s.aborted);
        try {
            response = await fetch(url,{method:body === undefined ? "GET" : call.method ?? "POST",redirect:"manual",signal:AbortSignal.any([...signals,timeout]),
                headers:{Accept:"application/json","User-Agent":"ccc",...(body === undefined ? {} : {"Content-Type":"application/json"}),...authorization},
                ...(body === undefined ? {} : {body:JSON.stringify(body)})});
            content = await text(response);
        } catch (error) {
            if (error instanceof IntegrationError && !write) throw error;
            if (write && !late && !neverSent(error)) throw new IntegrationError("unconfirmed","응답을 받지 못해 결과를 알 수 없습니다.");
            if (stopped()) throw stopped();
            throw new IntegrationError("unreachable",timeout.aborted || (call.signal?.reason as Error | undefined)?.name === "TimeoutError" ? connection.name + "의 응답이 늦어 중단했습니다." : passage(connection.name,error,url) ?? connection.name + "에 연결할 수 없습니다. 연결의 주소와 네트워크를 확인하세요.");
        }
        const {status} = response;
        const next = status >= 300 && status < 400 && call.moved && !write ? within(response.headers.get("location"),url) : undefined;
        if (next && call.moved!.test(next)) return once({...call,path:next,segments:[],moved:undefined});
        if (status >= 300 && status < 400) throw new IntegrationError("redirected",connection.name + "에서 다른 주소로 이동시킵니다. 연결 주소를 확인하세요.");
        if (status === 429 || (status === 403 && (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after") || limitWords.test(reason(content))))) {
            blockedUntil = Math.min(Math.max(retryTime(response.headers,now()) ?? now() + 60000,now()),now() + 6 * 3600000);
            throw limited(blockedUntil);
        }
        // A change that was carried out stays carried out, whoever it was done as.
        if (status === 401 || !(write && response.ok) && refusedLogin.test(response.headers.get("x-seraph-loginreason") ?? "")) throw new IntegrationError("login",connection.name + "의 토큰이 거부되었습니다. 토큰을 확인하세요.");
        // The token works, but not for this issue or repository.
        if (status === 403) throw new IntegrationError("refused",connection.name + "에서 볼 권한이 없습니다. 토큰의 권한을 확인하세요.");
        if (status === 404 || status === 410) throw new IntegrationError("not-found",connection.name + "에서 찾을 수 없거나 볼 권한이 없습니다.");
        // Such an error of one address is no clear answer, but the others may work.
        if (status >= 500 || status === 408) throw write ? new IntegrationError("unconfirmed","서버 오류로 결과를 알 수 없습니다.") : new IntegrationError(status > 501 && status < 505 ? "unreachable" : "failed",connection.name + "에서 오류가 발생했습니다 (" + status + ").");
        if (!response.ok) throw new IntegrationError(write && (status === 409 || status === 422) ? "exists" : "refused",connection.name + ": " + (reason(content) || "요청을 거부했습니다 (" + status + ")."));
        // Some services answer a change with nothing.
        if (write && !content.trim()) return {value:undefined,headers:response.headers};
        try { return {value:JSON.parse(content) as unknown,headers:response.headers}; }
        catch { throw write ? new IntegrationError("unconfirmed","응답을 읽지 못해 결과를 알 수 없습니다.") : new IntegrationError("failed",connection.name + "의 응답을 읽을 수 없습니다. 주소를 확인하세요."); }
    }
    const limited = (until: number) => new IntegrationError("limited",connection.name + "의 요청 한도에 도달했습니다. " + new Date(until).toLocaleTimeString("ko-KR",{hour12:false}) + " 이후 다시 시도하세요.",until);
    return async (call: Call) => {
        for (let attempt = 0;; attempt++) try { return await once(call); }
        catch (error) {
            // A short pause that the service asked for. A 429 means that nothing was done, so a write may repeat too.
            const pause = error instanceof IntegrationError && error.code === "limited" ? error.retryAt! - now() : Infinity;
            if (attempt >= 2 || pause > shortWaitMs) throw error;
            await delay(Math.max(pause,0) + 20,undefined,{signal:AbortSignal.any([call.signal,options.signal].filter(s => s !== undefined))}).catch(() => { throw error; });
        }
    };
}
export type Http = ReturnType<typeof httpClient>;
