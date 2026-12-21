import { RequestError } from "./contract";
import { explain } from "./messages";

const offline = () => new RequestError("offline","CCC 서버에 연결되어 있지 않습니다. 다시 연결하는 중입니다.");
const unconfirmed = () => new RequestError("unconfirmed","서버의 응답을 받지 못했습니다. 처리되었는지 확인하세요.");
const hex = (bytes: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(bytes),b => b.toString(16).padStart(2,"0")).join("");

export interface Change { online: boolean; /** Another server process answers now. */ replaced: boolean; /** It serves a different build of this page. */ outdated: boolean }

/** The only way to the server. A failed request is never sent again from here. */
export function createConnection(path: string, build: string) {
    const listeners = new Set<(change: Change) => void>();
    let online = false, instance = "", outdated = false;
    let checking: Promise<boolean> | undefined;
    const text = new TextEncoder();
    const secret = crypto.subtle.importKey("raw",text.encode(path),{name:"HMAC",hash:"SHA-256"},false,["sign"]);

    /** Someone else could have taken the port of a stopped server. The private address is
     *  sent only after the other side has proven that it knows it already. */
    async function prove() {
        const challenge = hex(crypto.getRandomValues(new Uint8Array(32)));
        try {
            const response = await fetch("/probe",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({challenge}),signal:AbortSignal.timeout(4000)});
            if (!response.ok) return false;
            const answer = await response.json() as {proof: string; instance: string; build: string};
            if (answer.proof !== hex(await crypto.subtle.sign("HMAC",await secret,text.encode(challenge)))) return false;
            const replaced = instance !== "" && instance !== answer.instance;
            instance = answer.instance;
            outdated = answer.build !== build;
            online = true;
            for (const listener of [...listeners]) listener({online,replaced,outdated});
            return true;
        } catch { return false; }
    }
    /** One question at a time. Requests made meanwhile wait for the answer. */
    const check = () => checking ??= prove().finally(() => { checking = undefined; });
    let timer = 0;
    async function recover(delay: number) {
        clearTimeout(timer);
        if (document.hidden) return; // `visibilitychange` continues
        if (!await check()) timer = window.setTimeout(() => void recover(Math.min(delay * 1.6,3000)),delay);
    }
    function lost() {
        if (!online) return;
        online = false;
        for (const listener of [...listeners]) listener({online,replaced:false,outdated});
        void recover(250);
    }
    document.addEventListener("visibilitychange",() => { if (!document.hidden) void check().then(ok => { if (!ok) { lost(); void recover(250); } }); });

    async function send<T>(address: string, type: string, body: BodyInit, signal?: AbortSignal): Promise<T> {
        if (checking) await checking;
        if (!online) throw offline();
        let response: Response, value: unknown;
        try {
            response = await fetch(path + address,{method:"POST",headers:{"Content-Type":type},body,signal});
            value = await response.json();
        } catch (error) {
            if (signal?.aborted) throw new RequestError("aborted","요청을 취소했습니다.");
            if (error instanceof TypeError || error instanceof SyntaxError) lost();
            throw unconfirmed();
        }
        if (response.ok) return value as T;
        const {code = "invalid",message = "",details} = value as {code?: string; message?: string; details?: unknown};
        throw new RequestError(code,explain(code,message),details);
    }
    return {
        start: () => recover(250),
        online: () => online,
        request: <T>(action: string, params: object = {}, signal?: AbortSignal) => send<T>("/api","application/json",JSON.stringify({...params,action}),signal),
        image: (project: string, session: string, image: Blob) => send<{path: string}>("/image/" + project + "/" + session,/^image\/[a-z]+$/.test(image.type) ? image.type : "image/png",image),
        onChange(listener: (change: Change) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}
export type Connection = ReturnType<typeof createConnection>;
