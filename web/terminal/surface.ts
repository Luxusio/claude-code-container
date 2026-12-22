import type { App } from "../app/contract";
import { h, setText } from "../app/dom";
import { sessionState } from "../app/labels";
import { page } from "../app/page";
import type { Session } from "../app/store";
import { terminalFor } from "./pool";
import type { TerminalView } from "./terminal";

const words = {connecting:"연결하는 중",running:"실행 중",exited:"종료됨",lost:"연결 유실",unknown:"상태 미확인",gone:"목록에서 제거된 세션"};

/** Shows one terminal at a time, with its state and the way to get the input right. */
export function createSurface(app: App) {
    const stage = h("div",{class:"stage"});
    const text = h("span",{}), claim = h("button",{type:"button",data:{action:"claim"}},"입력권 가져오기"), again = h("button",{type:"button",data:{action:"reconnect"}},"다시 연결");
    const note = h("div",{class:"note",hidden:true},text,claim,again);
    note.setAttribute("role","status");
    let session: Session | undefined, view: TerminalView | undefined, stop: (() => void) | undefined, visible = false;

    /** The pool may have removed the view meanwhile, and another surface may show it now. */
    const held = () => !!view && !view.disposed() && view.root.parentNode === stage;
    function attach(next: Session) {
        if (held()) return;
        stop?.();
        view = terminalFor(next.project,next.id,page().terminal,next.mode !== "pipe");
        stage.append(view.root);
        view.root.hidden = false;
        stop = view.onStatus(draw);
        view.known(next.state);
        view.setVisible(true);
    }
    function detach() {
        stop?.();
        if (held()) { view!.root.hidden = true; view!.setVisible(false); }
        stop = view = undefined;
    }
    function draw() {
        if (!view || !session) { note.hidden = true; return; }
        const s = view.status(), live = s.state === "running" || s.state === "connecting";
        const reading = session.mode === "pipe" ? "위임 작업의 출력입니다. 입력할 수 없습니다." : "읽기 전용입니다. 이 창에는 아직 입력권이 없습니다. 다른 창에서 입력하고 있을 수 있습니다.";
        const detail = s.state === "lost" || s.state === "unknown" ? sessionState({...session,state:s.state}).detail : undefined;
        setText(text,[s.state === "lost" ? "" : s.trouble,!live ? words[s.state] + ". " + (detail ?? "") : "",
            s.note,live && s.state === "running" && s.connected && !s.owner ? reading : ""].filter(Boolean).join(" "));
        claim.hidden = !(s.state === "running" && !s.owner && s.connected && session.mode !== "pipe");
        again.hidden = s.connected;
        note.hidden = !text.textContent;
        stage.dataset.state = s.state;
        stage.dataset.owner = String(s.owner);
    }
    claim.onclick = () => void view?.claim().catch(error => app.say((error as Error).message,"error"));
    again.onclick = () => { void page().connection.start(); view?.wake(); };
    return {
        nodes:[stage,note],
        show(next: Session | undefined, focus = false) {
            if (next?.id !== session?.id) detach();
            session = next;
            // A hidden surface holds nothing. It takes the view when it is shown.
            if (next && visible) attach(next);
            if (next && held()) view!.known(next.state);
            draw();
            if (focus && visible) view?.focus();
        },
        setVisible(next: boolean) {
            visible = next;
            if (next && session) attach(session);
            if (held()) view!.setVisible(next);
            draw();
        },
        dispose() { detach(); session = undefined; },
    };
}
