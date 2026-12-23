import type { NoticeContent } from "../ui/molecules/notice";
import { RequestError, type App, type Change, type Send } from "./contract";
import { markTold } from "./errors";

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
