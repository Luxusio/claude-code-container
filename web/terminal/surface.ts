import type { App } from "../app/contract";
import { sessionState } from "../app/labels";
import { page } from "../app/page";
import type { Session } from "../app/store";
import { h, notice, restFocus, type NoticeContent, type NoticeStep } from "../ui";
import { listsHooks, openingQuestion, type Opening } from "./opening";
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
        const noOutput = !!s.empty || s.connected === false;
        const tool = mark === "failed" && environment === "local" && runtime !== "shell"
            ? (noOutput ? "" : " 먼저 위 출력의 오류 내용을 확인하세요.") + " 시작하자마자 끝났다면 계정 및 설정 > AI 도구에서 실행 파일과 버전을 확인하고, 필요하면 해당 도구를 직접 업데이트하거나 다시 설치하세요." : "";
        if (s.state === "exited") return {kind:"info",text:label + (noOutput ? "." : ". 출력은 그대로 볼 수 있습니다.") + tool};
        return {kind:"state",title:label,text};
    }
    if (s.state === "running" && s.connected && s.answered && (session.mode === "pipe" || !s.owner)) return {kind:"info",text:readOnly[session.mode === "pipe" ? "pipe" : "pty"]};
}

/** Shows one terminal at a time, with its state and the way to get the input right. */
/** `sent`: the user has finished the line they were typing. `opened`: they have answered what the CLI asked before it began. `reviews`: to see its hooks first. */
export function createSurface(app: App, sent: () => void = () => undefined, opened: (session: string, reviews: boolean) => void = () => undefined) {
    const explained = h("div",{class:"opening",hidden:true,
        // It names keys for the terminal, so a click on it must not take them away. Its text can still be selected.
        onclick() { if (getSelection()?.isCollapsed !== false && held()) view!.focus(); }});
    const stage = h("div",{class:"stage"},explained);
    const note = h("div",{class:"note",hidden:true});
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

    let question: Opening | undefined, looking = 0, lastEnd = 0;
    const liveState = (state: TerminalStatus["state"]) => state === "running" || state === "connecting";
    const stopLooking = () => { clearTimeout(looking); looking = 0; };
    function place(end = lastEnd) {
        lastEnd = end;
        if (!question || explained.hidden || stage.clientHeight <= 0) return;
        // Right below the question, so that nothing on the screen moves or is covered while there is room. Without room it covers
        // the question, which it explains, and not the answers at the end of it.
        // The empty row between them is the first to go.
        const last = stage.clientHeight - explained.offsetHeight - 8;
        explained.style.top = (last < end + 12 ? 0 : Math.min(end + 34,last)) + "px";
    }
    function explain(next: Opening | undefined, end = 0) {
        if (next?.name !== question?.name) explained.replaceChildren(...(next ? [notice({kind:"info",title:next.title,text:next.text})] : []));
        question = next;
        explained.hidden = !next;
        if (next) place(end);
        else { lastEnd = 0; explained.style.top = ""; }
    }
    const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => {
        if (!visible || !question || explained.hidden || !held()) return;
        const {text,end} = view!.screen();
        place(text.trim() ? end : lastEnd);
        look();
    });
    sizes?.observe(stage);
    /** A program that prints all the time does not keep this from happening, nor make it happen all the time. */
    function look(again = false, blank = false) {
        if (!visible || !session || !held() || !liveState(view!.status().state)) return;
        looking ||= window.setTimeout(() => {
            looking = 0;
            if (!visible) return;
            if (!session || !held() || !liveState(view!.status().state)) { explain(undefined); return; }
            const {text,end} = view!.screen(), next = openingQuestion(session.refs.runtime,text), reviews = listsHooks(text);
            // Between two screens there can be nothing for a moment.
            if (question && !text.trim() && !blank) { look(again,true); return; }
            const answered = question && !next;
            // Codex shows its start for a moment before its list of hooks as well. Only what stays tells that the conversation begins.
            if (answered && !reviews && !again) { explained.hidden = true; look(true); return; }
            explain(next,end);
            if (answered) opened(session.id,reviews);
        },again && !blank ? 1000 : 150);
    }

    /** The pool may have removed the view meanwhile, and another surface may show it now. */
    const held = () => !!view && !view.disposed() && view.root.parentNode === stage;
    function attach(next: Session) {
        if (held()) return;
        stop?.();
        view = terminalFor(next.project,next.id,page().terminal,next.mode !== "pipe");
        stage.append(view.root);
        view.root.hidden = false;
        const ends = [view.onStatus(draw),view.onSent(sent),view.onPrinted(() => { look(); })];
        stop = () => { for (const end of ends) end(); };
        view.known(next.state);
        view.setVisible(true);
        look();
    }
    function detach() {
        stopLooking();
        explain(undefined);
        stop?.();
        if (held()) { view!.root.hidden = true; view!.setVisible(false); }
        stop = view = undefined;
        told = "";
    }
    function draw() {
        if (!view || !session) { note.hidden = true; note.replaceChildren(); told = ""; return; }
        const s = view.status(), state = standing(s,session), lines: [NoticeContent,NoticeStep?][] = [];
        if (s.trouble && s.state !== "lost") lines.push([s.trouble,again]);
        if (state) lines.push(s.state === "running" && session.mode !== "pipe" ? [state,claim] : [state]);
        if (s.note) lines.push([s.note]);
        // Built anew only for other content, so the focus and a button that is busy stay.
        const now = JSON.stringify([session.id,lines]);
        if (now !== told) {
            const active = document.activeElement;
            const pressed = note.contains(active);
            const action = pressed && active instanceof HTMLElement ? active.dataset.action : undefined;
            note.replaceChildren(...lines.map(([content,next]) => notice(content,{next},{strip:true})));
            note.hidden = !lines.length;
            if (pressed) {
                const same = action ? note.querySelector<HTMLElement>(`[data-action="${CSS.escape(action)}"]`) : null;
                if (same) same.focus({preventScroll:true});
                // The button that the user pressed is gone with what it was about, and the terminal is what it was for.
                else view.focus();
            }
        } else note.hidden = !lines.length;
        told = now;
        if (!liveState(s.state)) { stopLooking(); explain(undefined); }
        stage.dataset.state = s.state;
        stage.dataset.owner = String(s.owner);
    }
    return {
        nodes:[stage,note],
        show(next: Session | undefined, focus = false) {
            // The terminal that the user types in has ended and left its place to another one.
            const typed = held() && view!.root.contains(document.activeElement), begun = typed && view!.begun(), before = view;
            if (next?.id !== session?.id) detach();
            session = next;
            // A hidden surface holds nothing. It takes the view when it is shown.
            if (next && visible) attach(next);
            if (next && held()) view!.known(next.state);
            draw();
            if (!visible) return;
            // The rest of a line that was begun there, and its Enter, are not meant for the other one.
            if (begun && !focus && view && view !== before) restFocus(stage);
            else if (focus || typed) view?.focus();
        },
        /** Whether the user is in the middle of a line in this session. */
        typing:(id: string) => session?.id === id && held() && view!.typing(),
        /** Whether the CLI asks something that has to be answered before its conversation begins. */
        asks:(id: string) => session?.id === id && held() && question !== undefined && view!.status().state === "running",
        setVisible(next: boolean) {
            visible = next;
            if (!next) stopLooking();
            else if (session) attach(session);
            if (held()) view!.setVisible(next);
            draw();
            if (next && held()) look();
        },
        dispose() { sizes?.disconnect(); detach(); session = undefined; },
    };
}
