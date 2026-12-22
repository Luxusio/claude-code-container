import type { App, Send } from "../app/contract";
import { explain } from "../app/errors";
import { page } from "../app/page";
import type { Session } from "../app/store";
import { relations } from "../app/tree";
import { sessionState } from "./parts/state";
import { forget, terminalFor } from "../terminal/pool";

/** Whether 종료 can reach a program. An external session has no terminal here. */
const open = ({state,source}: Session) => state === "running" || (state === "unknown" && source !== "external");
/** 종료 keeps the session in the list. Only 제거 deletes something for good. */
export const stopLabel = (session: Session) => open(session) ? "종료" : "제거";

const limit = "세션 기록은 프로젝트마다 16개까지입니다. 가득 차면 새 세션을 열 때 보관하지 않은 세션 중 끝난 지 가장 오래된 것이 제거됩니다.";
function question(session: Session) {
    const {refs:{runtime},state} = session;
    if (session.source === "external") {
        const doubt = state === "unknown" ? sessionState(session).text + " CCC는 아무것도 종료하지 않습니다. 직접 확인한 뒤 제거하세요. " : "";
        const text = doubt + "출력은 이미 없습니다. 하위 세션과 작업 파일은 그대로 두며, 제거는 되돌릴 수 없습니다.";
        return {title:"목록에서 제거할까요?",text,action:"제거",danger:true};
    }
    const agent = ["claude","codex","antigravity"].includes(runtime);
    const kept = "끝난 세션으로 목록에 남아 출력을 다시 볼 수 있" + (agent ? "고, CLI가 대화를 알려 준 경우 이어갈 수 있습니다." : "습니다.") + " 없애려면 끝난 뒤 제거를 누르세요. " + limit;
    if (state === "running") return {title:"세션을 종료할까요?",text:"이 세션의 프로그램과 그 안에서 실행 중인 작업이 끝납니다. 이 세션이 만든 다른 세션과 작업 파일은 그대로 둡니다. " + kept,action:"종료",danger:true};
    if (state === "unknown") {
        const text = "아직 실행 중이면 종료합니다. 하위 세션과 작업 파일은 그대로 두고, 이 세션은 끝난 세션으로 목록에 남습니다. " + limit;
        return {title:"확인되지 않은 프로세스를 종료할까요?",text,action:"종료",danger:true};
    }
    return {title:"세션을 완전히 제거할까요?",text:"이 세션의 출력" + (agent ? "과 여기서 대화를 이어가는 버튼이" : "이") + " 사라지며 되돌릴 수 없습니다. 하위 세션과 작업 파일은 그대로 둡니다.",action:"제거",danger:true};
}
/** What does not end with this session. Whether work of unknown state still runs is not claimed. */
export function goesOn(session: Session) {
    const {known,work} = relations(page().store.sessions(session.project)), listed = known.get(session.id);
    // The helpers inside the program end with it.
    const count = listed ? work({...listed,subagents:[]}).running : 0;
    return count ? " 하위 작업 " + count + "개는 함께 종료되지 않습니다." : "";
}
/** Ends the program, or removes an ended session for good. True if the session is no longer listed. */
export async function stopSession(app: App, session: Session) {
    const {project,id} = session;
    const asked = question(session);
    if (!await app.confirm({...asked,text:asked.text + goesOn(session)})) return false;
    // Always with the name: the user may look at another session by then, in the same panel.
    const about = "‘" + session.title + "’ 세션 " + asked.action;
    /** The list tells how it went well. Only a failure has to reach a user who went on. */
    const change = (run: (send: Send) => Promise<unknown>) => app.change({about,done:() => undefined,run});
    const failed = (reason: unknown) => {
        app.failed(reason,{about:about + ":"});
        return false;
    };
    const remove = async () => {
        await change(async send => {
            try { await send("sessionForget",{project,id}); }
            catch (error) { if ((error as {code?: string}).code !== "not-found") throw error; }
        });
        forget(id);
        return true;
    };
    try {
        if (!open(session)) return await remove();
        await change(() => terminalFor(project,id,page().terminal,session.mode !== "pipe").stop());
        return false;
    } catch (error) {
        // The page has told it, and a question about it does not open over something else.
        if (!explain(error)) return false;
        const {code} = error as {code?: string};
        const listed = async () => { await page().store.loadSessions(project); return page().store.session(project,id)?.state; };
        // Nobody can reach it. Only the user can decide to stop listing it.
        const text = "‘" + session.title + "’의 프로세스가 아직 실행 중일 수 있습니다."
            + " 직접 확인한 뒤 목록에서만 제거하세요. CCC는 아무것도 종료하지 않습니다.";
        const alone = {title:"종료를 확인할 수 없습니다",text,action:"목록에서만 제거",danger:true};
        if (code === "unconfirmed" && await listed() === "unknown" && await app.confirm(alone)) {
            try { return await remove(); }
            catch (reason) { return failed(reason); }
        }
        return failed(error);
    }
    finally { await page().store.loadSessions(project); }
}
