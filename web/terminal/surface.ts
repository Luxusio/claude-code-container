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

    function draw() {
        if (!view || !session) { note.hidden = true; return; }
        const s = view.status(), live = s.state === "running" || s.state === "connecting";
        const reading = session.mode === "pipe" ? "위임 작업의 출력입니다. 입력할 수 없습니다." : "읽기 전용입니다. 다른 창이 입력권을 가지고 있습니다.";
        const detail = s.state === "lost" || s.state === "unknown" ? sessionState({...session,state:s.state}).detail : undefined;
        setText(text,[!s.connected ? "서버에 연결할 수 없습니다. 셸은 계속 실행됩니다." : "",!live ? words[s.state] + ". " + (detail ?? "") : "",
            s.note,live && s.state === "running" && s.connected && !s.owner ? reading : ""].filter(Boolean).join(" "));
        claim.hidden = !(s.state === "running" && !s.owner && s.connected && session.mode !== "pipe");
        again.hidden = s.connected;
        note.hidden = !text.textContent;
        stage.dataset.state = s.state;
        stage.dataset.owner = String(s.owner);
    }
    claim.onclick = () => void view?.claim().catch(error => app.say((error as Error).message,"error"));
    again.onclick = () => { page().connection.start(); view?.wake(); };
    return {
        nodes:[stage,note],
        show(next: Session | undefined, focus = false) {
            if (next?.id !== session?.id || !next) {
                stop?.();
                view?.setVisible(false);
                view = undefined;
                session = next;
                if (next) {
                    view = terminalFor(next.project,next.id,page().terminal,next.mode !== "pipe");
                    if (view.root.parentNode !== stage) stage.append(view.root);
                    stop = view.onStatus(draw);
                    view.setVisible(visible);
                }
            } else session = next;
            if (next) view?.known(next.state);
            draw();
            if (focus && visible) view?.focus();
        },
        setVisible(next: boolean) { visible = next; view?.setVisible(next); },
        view: () => view,
        dispose() { stop?.(); view?.setVisible(false); view = undefined; session = undefined; },
    };
}
