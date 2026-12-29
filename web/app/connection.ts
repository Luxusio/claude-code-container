import type { Kind } from "../../src/failure/domain/index.js";
import type { Requests } from "./answers";
import { aboutOf, RequestError, type Scope } from "./contract";
import { textOf } from "./errors";

const refused = (code: string, kind: Kind, action?: string, about?: Scope, details?: unknown) =>
    new RequestError(code,textOf(undefined,code,kind,"",(details ?? {}) as Record<string,unknown>),details,{kind,action,about});
/** Without them, a refusal is told by the sentence of its kind. */
const loadTexts = () => import("./messages").catch(() => undefined);
const unconfirmed = (action: string, about?: Scope) => {
    const text = "서버의 응답을 받지 못했습니다. 처리되었는지 확인하세요.";
    return new RequestError("unconfirmed",text,undefined,{kind:"unsure",action,about,original:text});
};
interface Refusal { code?: string; message?: string; details?: unknown; kind?: Kind; incident?: string; uncertain?: boolean }
function refusal(action: string, {code = "invalid",message = "",details,kind,incident,uncertain}: Refusal, about: Scope | undefined) {
    // What panels show that do not know kinds yet.
    const text = kind === "defect" ? "CCC 내부 오류가 났습니다. 사용자의 잘못이 아닙니다." + (incident ? " 서버 기록의 번호: " + incident : "")
        : textOf(undefined,code,kind ?? "state",message,(details ?? {}) as Record<string,unknown>);
    return new RequestError(code,text,details,{kind,incident,uncertain,action,about,original:message});
}
const text = new TextEncoder();
const hex = (bytes: Uint8Array) => Array.from(bytes,b => b.toString(16).padStart(2,"0")).join("");
const fromHex = (value: string) => Uint8Array.from(value.match(/../g) ?? [],pair => parseInt(pair,16));
export const maxImageBytes = 20 * 1024 * 1024;
export const maxFileBytes = 30 * 1024 * 1024;

export interface Change { online: boolean; /** Another server process answers now. */ replaced: boolean; /** It serves a different build of this page. */ outdated: boolean;
    /** Nobody, or another program, answers here for some time. The server may have a new address. */ missing: boolean }

/** The only way to the server. A failed request is never sent again from here. `key` stays in this closure. */
export function createConnection({key,build}: {key: string; build: string}) {
    const listeners = new Set<(change: Change) => void>();
    let path = location.pathname, online = false, instance = "", outdated = false, missing = false;
    let checking: Promise<boolean> | undefined;
    /** Number of the last event when the server was found, which is before anything was read from it. */
    let happened: number | undefined;
    /** Actions whose lost response means only that the server is away, refreshed on every `/probe`. */
    let reads = new Set<string>();
    let open = 0, answered = 0, since = Date.now(), strangers = 0;
    const secret = crypto.subtle.importKey("raw",fromHex(key),"AES-GCM",false,["decrypt"]);
    const tell = (replaced = false) => { for (const listener of [...listeners]) listener({online,replaced,outdated,missing}); };

    /** Every server has another private path. Reloading this page has to ask the present one. */
    function address() { if (location.pathname !== path) history.replaceState(history.state,"",path + location.hash); }
    window.addEventListener("popstate",address);
    // What a panel still saves while the page is left must arrive although nobody reads the answer.
    let leaving = false, stopped = false;
    const onHide = () => { leaving = true; }, onShow = () => { leaving = false; };
    window.addEventListener("pagehide",onHide);
    window.addEventListener("pageshow",onShow);

    /** Someone else could have taken the port of a stopped server. Only a CCC server of this user can seal its
     *  path for this page, this port and this question. Until then nothing private is sent. */
    async function prove() {
        const challenge = hex(crypto.getRandomValues(new Uint8Array(32)));
        let response: Response;
        try { response = await fetch("/probe",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({challenge}),signal:AbortSignal.timeout(4000)}); }
        catch { return false; }
        if (response.status === 503) return false; // still starting
        let answer: {path: string; instance: string; build: string; happened?: number; reads?: string[]};
        try {
            const {sealed} = await response.json() as {sealed: string};
            const bytes = Uint8Array.from(atob(sealed),c => c.charCodeAt(0));
            answer = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes.slice(0,12),additionalData:text.encode(challenge + " " + location.host)},await secret,bytes.slice(12)))) as typeof answer;
        } catch { strangers++; return false; }
        const replaced = instance !== "" && instance !== answer.instance, news = !online || replaced || outdated !== (answer.build !== build);
        if (!online || replaced) happened = answer.happened;
        reads = new Set(Array.isArray(answer.reads) ? answer.reads : []);
        ({path,instance} = answer);
        outdated = answer.build !== build;
        online = true;
        missing = false;
        strangers = 0;
        answered = performance.now();
        address();
        if (news) tell(replaced);
        return true;
    }
    /** One question at a time. Requests made meanwhile wait for the answer. */
    const check = () => checking ??= prove().finally(() => { checking = undefined; });
    let timer = 0;
    async function recover(delay: number) {
        clearTimeout(timer);
        if (stopped || document.hidden) return; // `visibilitychange` continues
        if (await check() || stopped) return;
        const strange = strangers >= 3;
        if (!missing && (strange || Date.now() - since > 30000)) { missing = true; tell(); }
        clearTimeout(timer);
        timer = window.setTimeout(() => void recover(Math.min(delay * 1.6,strange ? 15000 : 3000)),delay);
    }
    function lost() {
        if (!online || stopped) return;
        online = false;
        since = Date.now();
        tell();
        void recover(250);
    }
    const onVisibility = () => { if (!stopped && !document.hidden) void check().then(ok => { if (!ok && !stopped) { lost(); void recover(250); } }); };
    document.addEventListener("visibilitychange",onVisibility);

    const offline = (action?: string, about?: Scope) =>
        refused("offline","outside",action,about,action !== undefined && reads.has(action) ? {read:true} : undefined);
    /** Resolves only if the server has proven itself just now. */
    async function reachable(action?: string, about?: Scope) {
        if (await check()) return;
        lost();
        throw offline(action,about);
    }
    async function send<T>(action: string, address: string, type: string, body: BodyInit, about: Scope | undefined, signal?: AbortSignal): Promise<T> {
        // The browser breaks every open request when the page ends. That says nothing about the server, and nothing can be waited for any more.
        if (leaving) { /* sent as it is */ }
        else if (checking) await checking;
        // An open request breaks when the server ends. Without one, nobody would tell that the port has a new owner.
        else if (online && !open && performance.now() - answered > 1000) await reachable(action,about);
        // It may be back since the last look, and a hidden page does not look by itself. Nothing was sent yet, so nothing can arrive twice.
        else if (!online) await check();
        if (!online && !leaving) throw offline(action,about);
        let response: Response, value: unknown;
        open++;
        try {
            response = await fetch(path + address,{method:"POST",headers:{"Content-Type":type},body,signal,keepalive:leaving});
            value = await response.json().catch(error => { if (response.ok || signal?.aborted) throw error; });
        } catch (error) {
            if (signal?.aborted) throw new RequestError("aborted","요청을 취소했습니다.");
            if (error instanceof TypeError || error instanceof SyntaxError) lost();
            throw reads.has(action) ? offline(action,about) : unconfirmed(action,about);
        } finally { open--; }
        if (response.ok) { answered = performance.now(); return value as T; }
        // Only a server that does not know this path answers so. It has not processed anything.
        if (response.status === 404 && !value) { lost(); throw offline(action,about); }
        await loadTexts();
        throw refusal(action,(value ?? {}) as Refusal,about);
    }
    return {
        start: () => recover(250),
        stop() {
            stopped = true;
            clearTimeout(timer);
            listeners.clear();
            window.removeEventListener?.("popstate",address);
            window.removeEventListener?.("pagehide",onHide);
            window.removeEventListener?.("pageshow",onShow);
            document.removeEventListener?.("visibilitychange",onVisibility);
        },
        online: () => online,
        isRead: (action: string) => reads.has(action),
        happened:() => happened,
        reachable:() => reachable(),
        request:(<T>(action: string, params: object = {}, signal?: AbortSignal) => send<T>(action,"/api","application/json",
            JSON.stringify({...params,action}),aboutOf(params),signal)) as Requests,
        async image(project: string, session: string, image: Blob) {
            if (image.size > maxImageBytes) {
                await loadTexts();
                throw refused("image-large","input","image");
            }
            return send<{path: string}>("image","/image/" + project + "/" + session,/^image\/[a-z]+$/.test(image.type) ? image.type : "image/png",image,{project});
        },
        /** CCC keeps it. It goes to an agent along with the words that name it. */
        async file(project: string, name: string, file: Blob, signal?: AbortSignal) {
            if (file.size > maxFileBytes) {
                await loadTexts();
                throw refused("attachment-large","input","file");
            }
            return send<{path: string}>("file","/file/" + project + "/" + encodeURIComponent(name),"application/octet-stream",file,{project},signal);
        },
        onChange(listener: (change: Change) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}
export type Connection = ReturnType<typeof createConnection>;
