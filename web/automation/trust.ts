import type { App, RequestError, Send } from "../app/contract";
import { page } from "../app/page";

/** What the user is told wherever they decide about it. */
export const trustMeaning = "자동화가 이 프로젝트에서 AI 세션을 열고, 파일을 바꾸고, 명령을 실행할 수 있습니다. 직접 만들었거나 믿을 수 있는 코드일 때만 허용하세요.";
/** The server refused something because automations may not work in a project. Asks the user once. True: they may now, so the same request can be sent again. */
export async function askTrust(app: Pick<App,"confirm">, send: Send, refusal: RequestError): Promise<boolean> {
    const project = (refusal.details as {project?: string} | undefined)?.project;
    if (project === undefined) return false;
    const {store} = page(), known = store.project(project);
    const sure = await app.confirm({title:`‘${known?.name ?? "이"}’ 프로젝트에서 자동화를 허용할까요?`,action:"허용하고 계속",
        text:trustMeaning + "\n\n" + (known?.checkouts.map(c => c.path).join("\n") ?? "") + "\n\n프로젝트 화면에서 언제든 되돌릴 수 있습니다."});
    if (!sure) return false;
    await send("projectTrust",{project,trusted:true});
    await store.load();
    return true;
}
