import type { App } from "../app/contract";
import { page } from "../app/page";
import type { Session } from "../app/store";
import { forget, terminalFor } from "../terminal/pool";

const questions = {
    running:{title:"세션을 종료할까요?",text:"이 세션의 프로그램과 그 안에서 실행 중인 작업이 끝납니다. 이 세션이 만든 다른 세션과 작업 파일은 그대로 둡니다.",action:"종료",danger:true},
    unknown:{title:"확인되지 않은 프로세스를 종료할까요?",text:"아직 실행 중이면 종료하고 목록에서 제거합니다. 하위 세션과 작업 파일은 그대로 둡니다.",action:"종료하고 제거",danger:true},
    ended:{title:"목록에서 제거할까요?",text:"이 세션의 출력 기록이 사라집니다. 하위 세션과 작업 파일은 그대로 둡니다.",action:"제거"},
};
/** Ends the program, or removes an ended session from the list. */
export async function stopSession(app: App, session: Session) {
    const question = session.state === "running" || session.state === "unknown" ? questions[session.state] : questions.ended;
    if (!await app.confirm(question)) return false;
    try {
        await terminalFor(session.project,session.id,page().terminal,session.mode !== "pipe").stop();
        forget(session.id);
        return true;
    } catch (error) { app.say((error as Error).message,"error"); return false; }
    finally { await page().store.loadSessions(session.project); }
}
