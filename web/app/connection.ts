import type { Kind } from "../../src/failure/domain/index.js";
import type { Requests } from "./answers";
import { aboutOf, RequestError, type Scope } from "./contract";
import { otherVersion, setOutdated, textOf } from "./errors";

const refused = (code: string, kind: Kind, action?: string) => new RequestError(code,textOf(undefined,code,kind,""),undefined,{kind,action});
/** `main.ts` asks for them soon after the first screen. Without them, a refusal is told by the sentence of its kind. */
const loadTexts = () => import("./messages").catch(() => undefined);
/** An answer that is late by so much makes the page look for the server. Together with that look it stays under ten seconds. */
const lateMs = 4000;
/** So many connections to one server do browsers open. While requests of this page hold them all, a question waits in the browser. */
const maxConnections = 6;
/** So many of them may wait for news, in all windows of this browser together. The others stay free for what the user does, for what panels read,
 *  and for a terminal: that one waits only while the user types there, and every key would come late without its place. */
const maxWaiting = 3, waitsForNews = new Set(["eventList","talkRead"]);
/** A question that found no place to wait comes this much later, and is answered at once. */
const askAgainMs = 1000;
/** A place to wait for news, until the returned function is called. Undefined: other requests, perhaps of other windows, hold them all. */
async function placeToWait(): Promise<(() => void) | undefined> {
    // Only the browser itself knows all windows. An address that it does not trust has no locks.
    const locks = navigator.locks as LockManager | undefined;
    if (!locks) return () => undefined;
    for (let i = 0; i < maxWaiting; i++) {
        const leave = await new Promise<(() => void) | undefined>(got => {
            locks.request("ccc-wait-" + i,{ifAvailable:true},lock => lock ? new Promise<void>(done => { got(done); }) : got(undefined)).catch(() => { got(undefined); });
        });
        if (leave) return leave;
    }
    return undefined;
}
const pause = (ms: number, signal?: AbortSignal) => new Promise<void>(done => {
    const end = () => { clearTimeout(timer); signal?.removeEventListener("abort",end); done(); }, timer = setTimeout(end,ms);
    if (signal?.aborted) end(); else signal?.addEventListener("abort",end);
});
const unconfirmed = (action: string) => {
    const text = "서버의 응답을 받지 못했습니다. 처리되었는지 확인하세요.";
    return new RequestError("unconfirmed",text,undefined,{kind:"unsure",action,original:text});
};
interface Refusal { code?: string; message?: string; details?: unknown; kind?: Kind; incident?: string; uncertain?: boolean }
function refusal(action: string, {code = "invalid",message = "",details,kind,incident,uncertain}: Refusal, about: Scope | undefined) {
    // What panels show that do not know kinds yet.
    const text = otherVersion(code,uncertain) ? textOf(undefined,"page-other","state","") : kind === "defect" ? "CCC 내부 오류가 났습니다. 사용자의 잘못이 아닙니다." + (incident ? " 서버 기록의 번호: " + incident : "")
        : textOf(undefined,code,kind ?? "state",message,(details ?? {}) as Record<string,unknown>);
    return new RequestError(code,text,details,{kind,incident,uncertain,action,about,original:message});
}
const text = new TextEncoder();
const hex = (bytes: Uint8Array) => Array.from(bytes,b => b.toString(16).padStart(2,"0")).join("");
const fromHex = (value: string) => Uint8Array.from(value.match(/../g) ?? [],pair => parseInt(pair,16));
/** The browser cannot read a folder, or a file that is gone by now. In a request that would look like a server that does not answer. */
async function contentOf(file: Blob, action: "file" | "image") {
    try { return await file.arrayBuffer(); }
    catch {
        await loadTexts();
        throw refused(action === "file" ? "attachment-unreadable" : "image-unreadable","input",action);
    }
}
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
    /** The last question may never have left the browser, so its silence says nothing. */
    let stuck = false;
    let open = 0, answered = 0, since = Date.now(), strangers = 0;
    const secret = crypto.subtle.importKey("raw",fromHex(key),"AES-GCM",false,["decrypt"]);
    const tell = (replaced = false) => { for (const listener of [...listeners]) listener({online,replaced,outdated,missing}); };

    /** Every server has another private path. Reloading this page has to ask the present one. */
    function address() { if (location.pathname !== path) history.replaceState(history.state,"",path + location.hash); }
    window.addEventListener("popstate",address);
    // What a panel still saves while the page is left must arrive although nobody reads the answer.
    let leaving = false;
    window.addEventListener("pagehide",() => { leaving = true; });
    window.addEventListener("pageshow",() => { leaving = false; });

    /** Someone else could have taken the port of a stopped server. Only a CCC server of this user can seal its
     *  path for this page, this port and this question. Until then nothing private is sent. */
    async function prove() {
        const full = open >= maxConnections;
        stuck = false;
        const challenge = hex(crypto.getRandomValues(new Uint8Array(32)));
        let response: Response;
        try { response = await fetch("/probe",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({challenge}),signal:AbortSignal.timeout(4000)}); }
        catch (error) { stuck = full && (error as Error).name === "TimeoutError"; return false; }
        if (response.status === 503) return false; // still starting
        let answer: {path: string; instance: string; build: string; happened?: number};
        try {
            const {sealed} = await response.json() as {sealed: string};
            const bytes = Uint8Array.from(atob(sealed),c => c.charCodeAt(0));
            answer = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes.slice(0,12),additionalData:text.encode(challenge + " " + location.host)},await secret,bytes.slice(12)))) as typeof answer;
        } catch { strangers++; return false; }
        const replaced = instance !== "" && instance !== answer.instance, news = !online || replaced || outdated !== (answer.build !== build);
        if (!online || replaced) happened = answer.happened;
        ({path,instance} = answer);
        setOutdated(outdated = answer.build !== build);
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
        if (document.hidden) return; // `visibilitychange` continues
        if (await check()) return;
        const strange = strangers >= 3;
        if (!missing && (strange || Date.now() - since > 30000)) { missing = true; tell(); }
        clearTimeout(timer);
        timer = window.setTimeout(() => void recover(Math.min(delay * 1.6,strange ? 15000 : 3000)),delay);
    }
    function lost() {
        if (!online) return;
        online = false;
        since = Date.now();
        tell();
        void recover(250);
    }
    document.addEventListener("visibilitychange",() => { if (!document.hidden) void look().then(() => { if (!online) void recover(250); }); });

    /** Looks for the server. Undefined: nobody can tell, because the question may not have got out or another request was answered meanwhile. */
    async function look() {
        const from = performance.now();
        if (await check()) return true;
        if (stuck || answered > from) return undefined;
        lost();
        return false;
    }
    /** Resolves only if the server has proven itself just now. */
    async function reachable() {
        let found: boolean | undefined;
        do found = await look(); while (found === undefined);
        if (found) return;
        throw refused("offline","outside");
    }
    /** A tunnel or network can stand still without breaking anything, and then no request ends. So one whose answer is due makes the page look
     *  for the server, again and again until it ends. */
    function watch(due: number) {
        let timer: ReturnType<typeof setTimeout>, over = false;
        async function again() {
            if (online) await look();
            if (!over) timer = setTimeout(() => void again(),lateMs);
        }
        timer = setTimeout(() => void again(),due);
        return () => { over = true; clearTimeout(timer); };
    }
    async function send<T>(action: string, address: string, type: string, body: BodyInit, about: Scope | undefined, signal?: AbortSignal, due?: number): Promise<T> {
        // The browser breaks every open request when the page ends. That says nothing about the server, and nothing can be waited for any more.
        if (leaving) { /* sent as it is */ }
        else if (checking) await checking;
        // An open request breaks when the server ends. Without one, nobody would tell that the port has a new owner.
        else if (online && !open && performance.now() - answered > 1000) await reachable();
        // It may be back since the last look, and a hidden page does not look by itself. Nothing was sent yet, so nothing can arrive twice.
        else if (!online) await check();
        if (!online && !leaving) throw refused("offline","outside",action);
        let response: Response, value: unknown;
        open++;
        const seen = due === undefined ? undefined : watch(due);
        try {
            response = await fetch(path + address,{method:"POST",headers:{"Content-Type":type,"CCC-Build":build},body,signal,keepalive:leaving});
            value = await response.json().catch(error => { if (response.ok || signal?.aborted) throw error; });
        } catch (error) {
            if (signal?.aborted) throw new RequestError("aborted","요청을 취소했습니다.");
            if (error instanceof TypeError || error instanceof SyntaxError) lost();
            throw unconfirmed(action);
        } finally { open--; seen?.(); }
        if (response.ok) { answered = performance.now(); return value as T; }
        // Only a server that does not know this path answers so. It has not processed anything.
        if (response.status === 404 && !value) { lost(); throw refused("offline","outside",action); }
        await loadTexts();
        throw refusal(action,(value ?? {}) as Refusal,about);
    }
    async function ask<T>(action: string, params: object, signal?: AbortSignal) {
        const wait = "wait" in params && typeof params.wait === "number" ? params.wait : 0, isNews = wait > 0 && waitsForNews.has(action), leave = isNews ? await placeToWait() : undefined, isLate = isNews && !leave;
        if (isLate) await pause(askAgainMs,signal);
        try { return await send<T>(action,"/api","application/json",JSON.stringify({...params,...(isLate ? {wait:0} : {}),action}),aboutOf(params),signal,lateMs + (isLate ? 0 : wait)); }
        finally { leave?.(); }
    }
    return {
        start: () => recover(250),
        online: () => online,
        happened:() => happened,
        reachable,
        request:(<T>(action: string, params: object = {}, signal?: AbortSignal) => ask<T>(action,params,signal)) as Requests,
        async image(project: string, session: string, image: Blob) {
            if (image.size > maxImageBytes) {
                await loadTexts();
                throw refused("image-large","input","image");
            }
            return send<{path: string}>("image","/image/" + project + "/" + session,/^image\/[a-z]+$/.test(image.type) ? image.type : "image/png",await contentOf(image,"image"),{project});
        },
        /** CCC keeps it. It goes to an agent along with the words that name it. */
        async file(project: string, name: string, file: Blob, signal?: AbortSignal) {
            if (file.size > maxFileBytes) {
                await loadTexts();
                throw refused("attachment-large","input","file");
            }
            return send<{path: string}>("file","/file/" + project + "/" + encodeURIComponent(name),"application/octet-stream",await contentOf(file,"file"),{project},signal);
        },
        onChange(listener: (change: Change) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}
export type Connection = ReturnType<typeof createConnection>;
