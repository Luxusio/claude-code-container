import { RequestError, type App, type Send } from "../app/contract";
import { page } from "../app/page";

/** What the user is told wherever they decide about it. */
export const trustMeaning = "자동화가 이 프로젝트에서 AI 세션을 열고, 파일을 바꾸고, 명령을 실행할 수 있습니다. 직접 만들었거나 믿을 수 있는 코드일 때만 허용하세요.";
/** Asks about a project. False: they do not trust it. */
async function allowed(app: App, send: Send, id: string, action: string) {
    const {store} = page(), known = store.project(id);
    const sure = await app.confirm({title:`‘${known?.name ?? "이"}’ 프로젝트에서 자동화를 허용할까요?`,action,
        text:trustMeaning + "\n\n" + (known?.checkouts.map(c => c.path).join("\n") ?? "") + "\n\n프로젝트 화면에서 언제든 되돌릴 수 있습니다."});
    if (!sure) return false;
    await send("projectTrust",{project:id,trusted:true});
    await store.load();
    return true;
}
/** Before a run that the user starts, which would otherwise begin and then wait for this answer. */
export const trusting = async (app: App, send: Send, id: string | undefined) =>
    id === undefined || page().store.project(id)?.trusted || allowed(app,send,id,"허용하고 실행");
/** Turns something on that works in a project. If the user has not decided about the project yet, it asks once and goes on.
 *  Undefined: they do not trust it, so nothing was turned on. */
export async function withTrust<T>(app: App, send: Send, run: () => Promise<T>): Promise<T | undefined> {
    try { return await run(); }
    catch (error) {
        const project = error instanceof RequestError && error.code === "trust-needed" ? (error.details as {project?: string} | undefined)?.project : undefined;
        if (project === undefined) throw error;
        if (!await allowed(app,send,project,"허용하고 켜기")) return undefined;
        return run();
    }
}
