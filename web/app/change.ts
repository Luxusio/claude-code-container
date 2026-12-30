import { aboutOf, RequestError, type App, type Change, type ChangeNotice, type Scope, type Send } from "./contract";
import { markTold } from "./errors";
import { fetched, keep, settled } from "./written";

/** Whether it may have been done although no answer says so. Asking again with the same id is safe then, and with another one it is not. */
export const mayBeDone = (error: unknown) => !(error instanceof RequestError) || error.kind === "unsure" || error.uncertain || error.code === "unconfirmed" || error.code === "aborted";
/** The page could not reach the server, so this attempt says nothing about an earlier one. */
const notSent = (error: unknown) => error instanceof RequestError && error.code === "offline";

/** One wish of the user, however often they have to press for it. */
export interface Intent {
    /** Gives the id for the server. It stays the same while nobody knows whether the wish came true, as long as `meaning`, which is everything
     *  that is sent, is the same. After an answer, or for something else, there is a new one. */
    run<T>(meaning: unknown, send: (requestId: string) => Promise<T>): Promise<T>;
    /** Whether the last attempt left it open. */
    open(): boolean;
    /** The server shows that what it began with this id has ended, so pressing again is a new wish. */
    ended(id: string): void;
    /** The meaning of the attempt that an earlier page left open. */
    left(): Promise<unknown>;
}
/** `stays`: after which failures the same is asked for with the same id. The server says "uncertain" about an id whose first attempt nobody
 *  can clear up any more. It has told the user, and would answer that for ever. `name`: words that outlive the page go with the wish, and so must
 *  its id, or they would be sent twice if the page ends before the answer. Of all wishes, only this one has that name. */
export function createIntent(stays = (error: unknown) => mayBeDone(error) && (error as {code?: string}).code !== "uncertain", name?: string): Intent {
    let last: {id: string; key: string} | undefined, isKnown = name === undefined, looking: Promise<void> | undefined;
    const save = () => { if (name !== undefined) keep("wish " + name,last); };
    function look() {
        if (isKnown) return Promise.resolve();
        return looking ??= (async () => {
            last ??= (await fetched("wish " + name)).at(-1) as typeof last;
            isKnown = true;
            save();
        })().finally(() => { looking = undefined; });
    }
    return {
        open:() => last !== undefined,
        ended(id) { if (last?.id === id) { last = undefined; save(); } },
        async left() { await look(); return last && JSON.parse(last.key) as unknown; },
        async run(meaning,send) {
            // Others run in the order in which they were pressed.
            if (!isKnown) await look();
            const key = JSON.stringify(meaning), known = last?.key === key ? last : undefined, mine = known ?? {id:crypto.randomUUID(),key};
            last = mine;
            if (name !== undefined) { save(); await settled(); }
            const end = () => { if (last === mine) { last = undefined; save(); } };
            try {
                const answer = await send(mine.id);
                end();
                return answer;
            } catch (error) {
                if (!stays(error) && !(notSent(error) && known)) end();
                throw error;
            }
        },
    };
}
/** What to say when something runs after a press. `again`: an earlier one was left open, and there is one run for both. */
export const startedText = (again: boolean) => again ? "시작했습니다. 앞서 누른 것과 합쳐 한 번만 실행합니다. 더 실행하려면 다시 누르세요." : "시작했습니다.";
/** The same for a list, in which every thing has wishes of its own. */
export function createIntents(name?: string) {
    const all = new Map<string,Intent>();
    return (thing: string) => {
        const found = all.get(thing) ?? createIntent(undefined,name && name + " " + thing);
        all.set(thing,found);
        return found;
    };
}
/** One step of a wish that needs several. What was done for the same meaning is not done again, so pressing again goes on with the step that failed. */
export function createStep<T>() {
    const intent = createIntent();
    let done: {key: string; value: T} | undefined;
    return async (meaning: unknown, send: (requestId: string) => Promise<T>) => {
        const key = JSON.stringify(meaning);
        if (done?.key !== key) done = {key,value:await intent.run(meaning,send)};
        return done.value;
    };
}

export interface ChangePorts extends Pick<App,"failed" | "say"> {
    send: Send;
    /** Whether `action` only reads, so a lost response after an earlier write means unconfirmed while a later unsent write stays offline. */
    isRead(action: string): boolean;
    /** Automations may not work in a project yet. True: the user has just allowed it. */
    allow(send: Send, refusal: RequestError): Promise<boolean>;
    /** The name of a project, if it is known. */
    projectName(id: string): string | undefined;
    /** Shows it until the user closes it, in place of an earlier one about the same object. */
    tell(content: ChangeNotice, object: string): void;
}
/** Carries out what the user asked for, and tells the end wherever they are by then. Panels get there through their host,
 *  which knows whether they are still there. */
export function createChange({send:request,isRead,allow,failed,say,tell,projectName}: ChangePorts): App["change"] {
    /** Whatever the user started asks for this at most once, and then goes on. */
    const sendOne: Send = async <T>(action: string, params?: object) => {
        try { return await request<T>(action,params); }
        catch (error) {
            if (!(error instanceof RequestError) || error.code !== "trust-needed" || !await allow(request,error)) throw error;
            return request<T>(action,params);
        }
    };
    return async <T>({about,of,shown = () => true,visible = () => true,quiet,done,why,run,go,failedKey,onTold}: Change<T>) => {
        const isQuiet = () => typeof quiet === "function" ? quiet() : !!quiet;
        const unseen = () => !isQuiet() && (!shown() || !visible());
        const named = () => {
            const project = of?.project && projectName(of.project);
            return about + (project ? " (프로젝트 " + project + ")" : "") + ": ";
        };
        let mutated: {action: string; about?: Scope} | undefined;
        const asUnconfirmed = (error: unknown, action?: string) => {
            if (!mutated || !(error instanceof RequestError) || error.code !== "offline") return error;
            const failedAction = action ?? error.action;
            if (!failedAction || !isRead(failedAction)) {
                const prev = typeof error.details === "object" && error.details ? error.details as Record<string,unknown> : undefined;
                if (prev?.partial) return error;
                const details = {...prev,partial:true};
                const text = "앞선 단계는 이미 처리됐지만, CCC 서버와 연결이 끊겨 다음 요청을 보내지 못했습니다. 현재 상태를 확인하세요.";
                return new RequestError("offline",text,details,{kind:error.kind,action:failedAction,about:error.about ?? mutated.about ?? of,original:""});
            }
            const text = "서버의 응답을 받지 못했습니다. 처리되었는지 확인하세요.";
            return new RequestError("unconfirmed",text,error.details,{kind:"unsure",action:mutated.action,about:error.about ?? mutated.about ?? of,original:text});
        };
        const send: Send = async <R>(action: string, params?: object) => {
            try {
                const answer = await sendOne<R>(action,params);
                if (!isRead(action)) mutated = {action,about:params ? aboutOf(params) : undefined};
                return answer;
            } catch (error) {
                throw asUnconfirmed(error,action);
            }
        };
        let value: T;
        try { value = await run(send); }
        catch (error) {
            const final = asUnconfirmed(error);
            if (unseen()) {
                failed(final,{about:named().trimEnd(),why:why?.(final),scope:of,
                    ...(go ? {go} : {}),...(failedKey ? {key:failedKey} : {}),...(onTold ? {onTold} : {})});
                markTold(final);
            }
            throw final;
        }
        const told = unseen(), words = told ? done(value) : undefined;
        if (typeof words === "string") say(named() + words);
        else if (words) tell({...words,text:named() + words.text},named());
        return {value,told};
    };
}
