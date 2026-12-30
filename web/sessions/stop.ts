import type { App, Send } from "../app/contract";
import { explain } from "../app/errors";
import { page } from "../app/page";
import type { Session } from "../app/store";
import { relations } from "../app/tree";
import { notice, toast } from "../ui";
import { archived } from "../app/tree";
import { sessionState } from "./parts/state";
import { forget, terminalFor } from "../terminal/pool";

/** Every project calls its main conversation the same, so the project is named as well. */
function nameOf({project,title}: Session) {
    const of = page().store.project(project);
    return (of && !of.loose ? of.name + " 프로젝트의 " : "") + "‘" + title + "’ 세션";
}
/** As long as the server lets a closed session go on, less the time that the click needs to arrive. */
const closingTime = 28000;
/** Whether 종료 can reach a program. An external session has no terminal here. */
const open = ({state,source}: Session) => state === "running" || (state === "unknown" && source !== "external");
/** 종료 keeps the session in the list. Only 제거 deletes something for good. */
export const stopLabel = (session: Session) => open(session) ? "종료" : "제거";

const limit = "보관하지 않은 세션 기록은 프로젝트마다 16개까지입니다. 가득 차면 새 세션을 열 때 그중 끝난 지 가장 오래된 것이 제거됩니다.";
function question(session: Session) {
    const {refs:{runtime},state} = session;
    if (session.source === "external") {
        const doubt = state === "unknown" ? sessionState(session).text + " CCC는 아무것도 종료하지 않습니다. 직접 확인한 뒤 제거하세요. " : "";
        const text = doubt + "출력은 이미 없습니다. 하위 세션과 작업 파일은 그대로 두며, 제거는 되돌릴 수 없습니다.";
        return {title:"목록에서 제거할까요?",text,action:"제거",danger:true};
    }
    const agent = ["claude","codex","antigravity"].includes(runtime);
    const kept = "끝난 세션으로 목록에 남아 출력을 다시 볼 수 있" + (agent ? "고, AI 도구가 대화를 알려 준 경우 이어갈 수 있습니다." : "습니다.") + " 없애려면 끝난 뒤 제거를 누르세요. " + limit;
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
const extraShells = (session: Session) => relations(page().store.sessions(session.project)).shells(session.id);
/** A session of the user's list is closed: it leaves the list, and its program ends a little later. */
export const closes = (session: Session) => session.source === "ccc" && session.mode !== "pipe" && session.state !== "unknown" && !archived(session);
export const reopens = (session: Session) => session.closed !== undefined && session.state === "running";
const reopening = new Set<string>();
/** Opens a reopened session, keeping extra shells in their parent's terminal panel instead of replacing the main view. */
function openReopened(app: App, project: string, id: string) {
    const all = page().store.sessions(project), live = all.find(s => s.id === id), parent = live?.parent;
    if (parent && relations(all).shells(parent).some(s => s.id === id)) return app.open("terminal",{project,session:parent});
    app.select({project,session:id});
}
export async function reopenSession(app: App, session: Session, {stay = false}: {stay?: boolean} = {}) {
    if (reopening.has(session.id)) return;
    reopening.add(session.id);
    const {project,id} = session, {store} = page(), before = store.visits();
    const why = (error: unknown) => (error as {code?: string}).code === "exited" ? "그사이 종료되었습니다. 왼쪽에서 이름을 검색하면 지난 세션에 나옵니다." : undefined;
    try {
        // Its shells were closed at the same moment.
        const now = store.sessions(project), at = now.find(s => s.id === id)?.closed ?? session.closed;
        const along = now.filter(s => s.parent === id && s.closed !== undefined && s.closed === at).map(s => s.id);
        const owner = session.parent && session.origin === "user" && session.refs.runtime === "shell" && !session.pinned
            && now.some(s => s.id === session.parent) && !now.some(s => s.parent === id) ? session.parent : id;
        const {told} = await app.change({about:nameOf(session) + " 되살리기",of:{project,session:owner},shown:() => store.visits() === before,why,
            done:() => ({kind:"info",text:"되살렸습니다.",next:{label:"열기",run:() => openReopened(app,project,id)}}),
            async run(send) {
                await send("sessionReopen",{project,id,along});
                await store.loadSessions(project);
            }});
        if (!stay && !told && store.visits() === before) openReopened(app,project,id);
    } catch (error) {
        app.failed(error,{why:why(error)});
        await store.loadSessions(project);
    } finally {
        reopening.delete(id);
    }
}
/** Asks only where something could be lost: it works, waits for an answer or has a result that nobody has seen. True if it was closed. */
export async function closeSession(app: App, session: Session) {
    const {project,id} = session, name = nameOf(session), shells = extraShells(session);
    const along = shells.length ? "터미널 " + shells.length + "개" : "";
    const busy = [session,...shells].find(s => s.state === "running" && ["working","waiting","ready"].includes(sessionState(s).mark));
    if (busy) {
        const text = (busy === session ? "지금" : "터미널 ‘" + busy.title + "’의") + " 상태는 ‘" + sessionState(busy).label + "’입니다. 닫으면 30초 뒤에 프로그램이 끝나고, 그 전에는 되살릴 수 있습니다. 그 뒤에는 왼쪽에서 이름을 검색하면 지난 세션에 나옵니다." + (along ? " " + along + "도 함께 닫습니다." : "") + goesOn(session);
        if (!await app.confirm({title:"세션을 닫을까요?",text,action:"닫기",danger:true})) return false;
    }
    try {
        await app.change({about:name + " 닫기",done:() => undefined,run:send => send("sessionClose",{project,id,along:shells.map(s => s.id)})});
    } catch (error) {
        app.failed(error,{about:name + " 닫기:"});
        return false;
    } finally { await page().store.loadSessions(project); }
    if (session.state !== "running" && !along) return true;
    const {store} = page(), targets = [id,...shells.map(s => s.id)];
    const liveTargets = () => targets.map(tid => store.session(project,tid));
    const stillClosing = () => liveTargets().some(s => s !== undefined && s.state === "running" && s.closed !== undefined);
    const initial = liveTargets();
    if (initial.some(Boolean) && !initial.some(s => s?.state === "running")) return true;
    let timer: ReturnType<typeof setTimeout> | undefined, off: (() => void) | undefined;
    const cleanup = () => {
        if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
        off?.();
        off = undefined;
    };
    const dismiss = () => { cleanup(); close(); };
    const close = toast(notice({kind:"info",text:name + "을 " + (along && along + "와 함께 ") + "닫았습니다."},
        {next:{label:"되살리기",data:{action:"reopen"},run() { dismiss(); return reopenSession(app,session); }}}),{stay:true,key:"closed " + id,onClose:cleanup});
    let sawAny = initial.some(Boolean), sawClosed = stillClosing();
    off = store.on?.(() => {
        const live = liveTargets();
        if (live.some(Boolean)) sawAny = true;
        if (sawAny && !live.some(s => s !== undefined && s.state === "running")) dismiss();
        else if (stillClosing()) sawClosed = true;
        else if (sawClosed) dismiss();
    });
    timer = setTimeout(dismiss,closingTime);
    return true;
}
/** Ends the program, or removes an ended session for good. True if the session is no longer listed. */
export async function stopSession(app: App, session: Session) {
    const {project,id} = session;
    const asked = question(session);
    const shells = extraShells(session).length;
    if (!await app.confirm({...asked,text:asked.text + goesOn(session) + (shells ? " 터미널 " + shells + "개도 계속 실행됩니다." : "")})) return false;
    const before = page().store.visits();
    const left = () => page().store.visits() !== before || typeof document !== "undefined" && !!document.querySelector?.("dialog[open]");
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
        if (code === "unconfirmed" && !left() && await listed() === "unknown" && !left() && await app.confirm({...alone,sudden:true})) {
            try { return await remove(); }
            catch (reason) { return failed(reason); }
        }
        return failed(error);
    }
    finally { await page().store.loadSessions(project); }
}
