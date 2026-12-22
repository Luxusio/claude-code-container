import type { App } from "../app/contract";
import { page } from "../app/page";
import type { Session } from "../app/store";
import { relations } from "../app/tree";
import { forget, terminalFor } from "../terminal/pool";

const questions = {
    running:{title:"세션을 종료할까요?",text:"이 세션의 프로그램과 그 안에서 실행 중인 작업이 끝납니다. 이 세션이 만든 다른 세션과 작업 파일은 그대로 둡니다.",action:"종료",danger:true},
    unknown:{title:"확인되지 않은 프로세스를 종료할까요?",text:"아직 실행 중이면 종료하고 목록에서 제거합니다. 하위 세션과 작업 파일은 그대로 둡니다.",action:"종료하고 제거",danger:true},
    ended:{title:"목록에서 제거할까요?",text:"이 세션의 출력 기록이 사라집니다. 하위 세션과 작업 파일은 그대로 둡니다.",action:"제거"},
};
/** What goes on although this session ends. */
export function goesOn(session: Session) {
    const {known,work} = relations(page().store.sessions(session.project)), listed = known.get(session.id);
    // The helpers inside the program end with it.
    const count = listed ? work({...listed,subagents:[]}).running : 0;
    return count ? " 하위 작업 " + count + "개는 계속 실행됩니다." : "";
}
/** Ends the program, or removes an ended session from the list. */
export async function stopSession(app: App, session: Session) {
    const question = session.state === "running" || session.state === "unknown" ? questions[session.state] : questions.ended;
    if (!await app.confirm({...question,text:question.text + goesOn(session)})) return false;
    try {
        await terminalFor(session.project,session.id,page().terminal,session.mode !== "pipe").stop();
        forget(session.id);
        return true;
    } catch (error) {
        const {code,message} = error as {code?: string; message: string};
        const listed = async () => { await page().store.loadSessions(session.project); return page().store.session(session.project,session.id)?.state; };
        // Nobody can reach it. Only the user can decide to stop listing it.
        if (code === "unconfirmed" && await listed() === "unknown" && await app.confirm({title:"종료를 확인할 수 없습니다",text:"프로세스가 아직 실행 중일 수 있습니다. 직접 확인한 뒤 목록에서만 제거하세요. CCC는 아무것도 종료하지 않습니다.",action:"목록에서만 제거",danger:true})) {
            const params = {project:session.project,id:session.id}, about = "‘" + session.title + "’ 세션";
            try {
                await app.change({about,done:() => "목록에서 제거했습니다.",run:send => send("sessionForget",params)});
                forget(session.id);
                return true;
            } catch (reason) {
                app.failed(reason);
                return false;
            }
        }
        app.say(message,"error");
        return false;
    }
    finally { await page().store.loadSessions(session.project); }
}
