import type { NoticeContent } from "../ui/molecules/notice";
import { RequestError, type App, type Change, type Send } from "./contract";
import { markTold } from "./errors";

/** Whether it may have been done although no answer says so. Asking again with the same id is safe then, and with another one it is not. */
export const mayBeDone = (error: unknown) => !(error instanceof RequestError) || error.kind === "unsure" || error.uncertain || error.code === "aborted";
/** The page could not reach the server, so this attempt says nothing about an earlier one. */
const notSent = (error: unknown) => error instanceof RequestError && error.code === "offline";

/** One wish of the user, however often they have to press for it. */
export interface Intent {
    /** Gives the id for the server. It stays the same while nobody knows whether the wish came true, as long as `meaning`, which is everything
     *  that is sent, is the same. After an answer, or for something else, there is a new one. */
    run<T>(meaning: unknown, send: (requestId: string) => Promise<T>): Promise<T>;
    /** Whether the last attempt left it open. */
    open(): boolean;
}
export function createIntent(): Intent {
    let last: {id: string; key: string} | undefined;
    return {
        open:() => last !== undefined,
        async run(meaning,send) {
            const key = JSON.stringify(meaning), known = last?.key === key ? last : undefined, mine = known ?? {id:crypto.randomUUID(),key};
            last = mine;
            const end = () => { if (last === mine) last = undefined; };
            try {
                const answer = await send(mine.id);
                end();
                return answer;
            } catch (error) {
                if (!mayBeDone(error) && !(notSent(error) && known)) end();
                throw error;
            }
        },
    };
}

export interface ChangePorts extends Pick<App,"failed" | "say"> {
    send: Send;
    /** Automations may not work in a project yet. True: the user has just allowed it. */
    allow(send: Send, refusal: RequestError): Promise<boolean>;
    /** The name of a project, if it is known. */
    projectName(id: string): string | undefined;
    /** Shows it until the user closes it, in place of an earlier one about the same object. */
    tell(content: NoticeContent, object: string): void;
}
/** Carries out what the user asked for, and tells the end wherever they are by then. Panels get there through their host,
 *  which knows whether they are still there. */
export function createChange({send:request,allow,failed,say,tell,projectName}: ChangePorts): App["change"] {
    /** Whatever the user started asks for this at most once, and then goes on. */
    const send: Send = async <T>(action: string, params?: object) => {
        try { return await request<T>(action,params); }
        catch (error) {
            if (!(error instanceof RequestError) || error.code !== "trust-needed" || !await allow(request,error)) throw error;
            return request<T>(action,params);
        }
    };
    return async <T>({about,of,shown = () => true,visible = () => true,done,why,run}: Change<T>) => {
        const unseen = () => !shown() || !visible();
        const named = () => {
            const project = of?.project && projectName(of.project);
            return about + (project ? " (프로젝트 " + project + ")" : "") + ": ";
        };
        let value: T;
        try { value = await run(send); }
        catch (error) {
            if (unseen()) {
                failed(error,{about:named().trimEnd(),why:why?.(error),scope:of});
                markTold(error);
            }
            throw error;
        }
        const told = unseen(), words = told ? done(value) : undefined;
        if (typeof words === "string") say(named() + words);
        else if (words) tell({...words,text:named() + words.text},named());
        return {value,told};
    };
}
