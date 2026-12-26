import type { App, Scope } from "../app/contract";
import { register } from "../app/errors";
import type { FoundTalk } from "./past";
import { toolName } from "./parts/state";

register("conversationArchive",{
    "conversation-gone":"이 대화의 기록이 더 이상 없습니다.",
    "conversation-open":"이 대화는 다른 곳에서 열려 있습니다. 먼저 종료한 뒤 보관하세요.",
});
export const inApp = (runtime: string) => toolName(runtime) + " 앱에서 이어가세요. 앱에서 한 대화는 CCC에서 열 수 없습니다.";
/** Nothing was opened, and the user hears why. */
export async function showInApp(app: App, {runtime}: FoundTalk) {
    await app.confirm({title:toolName(runtime) + " 앱의 대화입니다",text:inApp(runtime),action:"확인"});
    return true;
}
/** What to say about a conversation after it was archived or brought back. */
export const archiveWords = (archived: boolean, inTool: boolean, tool: string) => archived
    ? inTool ? "보관했습니다. " + tool + "에도 반영했습니다." : "CCC 목록에서 보관했습니다. " + tool + "에는 반영되지 않습니다."
    : inTool ? "보관을 해제했습니다. " + tool + "에도 반영했습니다." : "보관을 해제했습니다. CCC 목록에만 반영됩니다.";
/** Archives it, or brings it back. False if that failed, which the user has been told. */
export async function archiveTalk(app: App, talk: FoundTalk, scope: Scope = {}) {
    const {runtime,environment,profile,id,title} = talk, archived = !talk.archived;
    try {
        await app.change({about:"‘" + (title ?? toolName(runtime)) + "’ 대화 " + (archived ? "보관" : "보관 해제"),of:scope,
            done:({inTool}) => archiveWords(archived,inTool,toolName(runtime)),
            run:send => send<{inTool: boolean}>("conversationArchive",{runtime,environment,profile,conversation:id,archived})});
        return true;
    } catch (error) { app.failed(error,{scope}); return false; }
}
