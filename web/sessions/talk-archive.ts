import type { App, Scope } from "../app/contract";
import { register } from "../app/errors";
import { archiveOver, archiveTold } from "./archive-told";
import type { FoundTalk } from "./past";
import { talkName, toolName } from "./parts/state";
import { archiveChanged } from "./talks";

register("conversationArchive",{
    "conversation-gone":"이 대화의 기록이 이미 없습니다. 더 할 일은 없습니다.",
    "conversation-open":"이 대화는 다른 곳에서 열려 있습니다. 먼저 종료한 뒤 보관하세요.",
});
/** Why nothing in CCC goes on with it. Undefined: something does. */
export const whyNotHere = ({id,runtime,app,unopenable}: FoundTalk) => app ? toolName(runtime) + " 앱에서 이어가세요. 앱에서 한 대화는 CCC에서 열 수 없습니다."
    : unopenable ? "업데이트 전에 컨테이너에서 한 대화라서 지금 컨테이너의 " + toolName(runtime) + "에는 없습니다. 이어서 할 일은 새 대화에서 시작하세요. 기록은 이 컴퓨터에 그대로 있" + (runtime === "opencode" ? "고, 터미널에서 opencode export " + id + " 명령으로 꺼낼 수 있습니다." : "습니다.") : undefined;
/** Nothing was opened, and the user hears why. */
export async function showWhyNot(app: App, talk: FoundTalk) {
    await app.confirm({title:talk.app ? toolName(talk.runtime) + " 앱의 대화입니다" : "이어갈 수 없는 대화입니다",text:whyNotHere(talk)!,action:"확인"});
    return true;
}
/** What to say about a conversation after it was archived or brought back. */
export const archiveWords = (archived: boolean, inTool: boolean, tool: string) => archived
    ? inTool ? "보관했습니다. " + tool + "에서도 보관됩니다." : "보관했습니다. CCC 목록에서만 숨기고 " + tool + "에는 그대로 둡니다."
    // The tool may never have heard that it was archived, so nothing is said about it then.
    : inTool ? "보관을 해제했습니다." : "보관을 해제했습니다. CCC 목록에만 반영됩니다.";
/** Archives it, or brings it back. False if that failed, which the user has been told.
 *  It leaves the list that the user looks at, so they hear where it went. `open`: opens it after it came back. */
export async function archiveTalk(app: App, talk: FoundTalk, scope: Scope = {}, open?: () => unknown) {
    const {runtime,environment,profile,id,title} = talk, archived = !talk.archived, about = "‘" + (title ?? toolName(runtime)) + "’ 대화 " + (archived ? "보관" : "보관 해제");
    try {
        const {value,told} = await app.change<{inTool: boolean}>({about,of:scope,
            done:({inTool}) => archiveWords(archived,inTool,toolName(runtime)),
            run:send => send<{inTool: boolean}>("conversationArchive",{runtime,environment,profile,conversation:id,archived})});
        archiveChanged();
        if (told) archiveOver();
        else archiveTold(app,"‘" + talkName(talk) + "’ 대화" + (archived ? "를 " : "의 ") + archiveWords(archived,value.inTool,toolName(runtime)),
            archived ? {undo:() => archiveTalk(app,{...talk,archived:true},scope,open)} : {open});
        return true;
    } catch (error) {
        // Several can be on their way at once.
        app.failed(error,{scope,about:about + ":"});
        return false;
    }
}
