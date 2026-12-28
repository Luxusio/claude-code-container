import type { App } from "../app/contract";
import { sessionState } from "../app/labels";
import { page } from "../app/page";
import type { Session } from "../app/store";
import { h, notice, type NoticeContent, type NoticeStep } from "../ui";
import { terminalFor } from "./pool";
import type { TerminalStatus, TerminalView } from "./terminal";

const readOnly = {pipe:"위임 작업의 출력입니다. 입력할 수 없습니다.",
    pty:"다른 창에서 입력 중일 수 있어 여기서는 보기만 합니다."};
/** Why nothing can be typed, besides a failure. Nothing while the terminal works. */
export function standing(s: TerminalStatus, session: Session): NoticeContent | undefined {
    if (s.state === "gone") return {kind:"info",text:"목록에서 제거된 세션입니다."};
    if (s.state === "exited" || s.state === "lost" || s.state === "unknown") {
        const {label,text,mark} = sessionState({...session,state:s.state}), {environment,runtime} = session.refs;
        // An old or damaged tool ends with words of its own, and a new session would end the same way.
        const tool = mark === "failed" && environment === "local" && runtime !== "shell"
            ? " 시작하자마자 끝났다면 계정 및 설정의 AI 도구에서 버전을 확인하고, 그 도구를 업데이트하거나 다시 설치하세요." : "";
        if (s.state === "exited") return {kind:"info",text:label + ". 출력은 그대로 볼 수 있습니다." + tool};
        return {kind:"state",title:label,text};
    }
    if (s.state === "running" && s.connected && s.answered && !s.owner) return {kind:"info",text:readOnly[session.mode === "pipe" ? "pipe" : "pty"]};
}

/** Shows one terminal at a time, with its state and the way to get the input right. */
/** `sent`: the user has finished the line they were typing. */
export function createSurface(app: App, sent: () => void = () => undefined) {
    const stage = h("div",{class:"stage"});
    const note = h("div",{class:"note",hidden:true,attrs:{"aria-live":"polite"}});
    const claim: NoticeStep = {label:"여기서 입력하기",data:{action:"claim"},run:take};
    /** The user may look at another session when the answer arrives, so a failure names the one it is about. */
    async function take() {
        const about = session?.title;
        try { await view?.claim(); }
        catch (error) { app.failed(error,{about:about && "‘" + about + "’ 세션에 입력하기:"}); }
    }
    const again: NoticeStep = {label:"다시 연결",data:{action:"reconnect"},run() { void page().connection.start(); view?.wake(); }};
    let told = "";
    let session: Session | undefined, view: TerminalView | undefined, stop: (() => void) | undefined, visible = false;

    /** The pool may have removed the view meanwhile, and another surface may show it now. */
    const held = () => !!view && !view.disposed() && view.root.parentNode === stage;
    function attach(next: Session) {
        if (held()) return;
        stop?.();
        view = terminalFor(next.project,next.id,page().terminal,next.mode !== "pipe");
        stage.append(view.root);
        view.root.hidden = false;
        const ends = [view.onStatus(draw),view.onSent(sent)];
        stop = () => { for (const end of ends) end(); };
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
        const s = view.status(), state = standing(s,session), lines: [NoticeContent,NoticeStep?][] = [];
        if (s.trouble && s.state !== "lost") lines.push([s.trouble,again]);
        if (state) lines.push(s.state === "running" && session.mode !== "pipe" ? [state,claim] : [state]);
        if (s.note) lines.push([s.note]);
        // Built anew only for other content, so the focus and a button that is busy stay.
        const now = JSON.stringify(lines);
        if (now !== told) note.replaceChildren(...lines.map(([content,next]) => notice(content,{next},{strip:true})));
        told = now;
        note.hidden = !lines.length;
        stage.dataset.state = s.state;
        stage.dataset.owner = String(s.owner);
    }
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
        /** Whether the user is in the middle of a line in this session. */
        typing:(id: string) => session?.id === id && held() && view!.typing(),
        setVisible(next: boolean) {
            visible = next;
            if (next && session) attach(session);
            if (held()) view!.setVisible(next);
            draw();
        },
        dispose() { detach(); session = undefined; },
    };
}
