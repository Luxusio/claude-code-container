import type { App } from "../app/contract";
import { page } from "../app/page";
import type { Session } from "../app/store";
import type { MenuItem } from "../ui";
import { forkBlocked, forkSession } from "./fork";
import { stopLabel, stopSession } from "./stop";

const archiving = "완료한 세션으로 표시하고 목록에서 접습니다. 실행 중이면 계속 실행됩니다. 세션 기록은 프로젝트마다 16개까지입니다. "
    + "가득 차면 보관하지 않은 끝난 세션부터 제거하고, 보관한 세션은 직접 제거할 때까지 목록에 둡니다. 보관해도 출력은 저장하지 않습니다. "
    + "실행 중인 세션이 하나도 없이 30분이 지나거나 컴퓨터를 다시 시작하면 출력은 사라집니다.";

async function complete(app: App, s: Session, completed: boolean) {
    const of = {project:s.project,session:s.id}, done = () => completed ? "완료로 표시했습니다." : "다시 목록에 표시했습니다.";
    try { await app.change({about:"‘" + s.title + "’ 세션",of,done,run:send => send("sessionComplete",{project:s.project,id:s.id,completed})}); }
    catch (error) { app.failed(error); }
    await page().store.loadSessions(s.project);
}
async function stop(app: App, s: Session) {
    const {store} = page();
    if (!await stopSession(app,s)) return;
    const view = store.view();
    if (!("session" in view) || view.session !== s.id) return;
    // The user goes on where the removed session came from.
    app.select({project:s.project,...(s.parent && store.session(s.project,s.parent) ? {session:s.parent} : {})});
}
/** What can be done with a session itself. The last one ends something. */
export function sessionMenu(app: App, s: Session): MenuItem[] {
    const own = s.source === "ccc", item = (label: string, action: string, run: () => unknown, rest: Partial<MenuItem> = {}): MenuItem => ({label,run,data:{action},...rest});
    return [
        ...(own && s.fork ? [item("포크","fork",() => void forkSession(app,s),{blocked:forkBlocked(s)})] : []),
        ...(own ? [item(s.completed ? "보관 해제" : "보관","archive",() => complete(app,s,!s.completed),{title:archiving})] : []),
        ...(own || s.state !== "running" ? [item(stopLabel(s),"stop",() => void stop(app,s),{danger:true})] : []),
    ];
}
