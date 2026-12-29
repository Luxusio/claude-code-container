import type { App } from "../app/contract";
import { sessionState } from "../app/labels";
import { page } from "../app/page";
import type { Options, Session } from "../app/store";
import { h, notice, type NoticeContent, type NoticeStep } from "../ui";
import { listsHooks, openingQuestion, wantsHooks, type Opening } from "./opening";
import { movedCodex } from "./moved";
import { terminalFor } from "./pool";
import type { TerminalStatus, TerminalView } from "./terminal";

const readOnly = {pipe:"위임 작업의 출력입니다. 입력할 수 없습니다.",
    pty:"다른 창에서 입력 중일 수 있어 여기서는 보기만 합니다."};
/** Why nothing can be typed, besides a failure. Nothing while the terminal works. `screen`: what the program wrote last. */
export function standing(s: TerminalStatus, session: Session, screen = "", options: Pick<Options,"codexFolder" | "platform"> = {}): NoticeContent | undefined {
    if (s.state === "gone") return {kind:"info",text:"목록에서 제거된 세션입니다."};
    if (s.state === "exited" || s.state === "lost" || s.state === "unknown") {
        const {label,text,mark} = sessionState({...session,state:s.state}), {environment,runtime} = session.refs;
        const failed = mark === "failed" && environment === "local", moved = failed && runtime === "codex" && movedCodex(screen,session.id,options);
        if (moved) return {kind:"info",title:label,...moved};
        // An old or damaged tool ends with words of its own, and a new session would end the same way.
        const tool = failed && runtime !== "shell"
            ? " 시작하자마자 끝났다면 계정 및 설정의 AI 도구에서 버전을 확인하고, 그 도구를 업데이트하거나 다시 설치하세요." : "";
        if (s.state === "exited") return {kind:"info",text:label + (s.empty ? "." : ". 출력은 그대로 볼 수 있습니다.") + tool};
        return {kind:"state",title:label,text};
    }
    if (s.state === "running" && s.connected && s.answered && !s.owner) return {kind:"info",text:readOnly[session.mode === "pipe" ? "pipe" : "pty"]};
}

/** Shows one terminal at a time, with its state and the way to get the input right. */
/** `sent`: the user has finished the line they were typing. `opened`: they have answered what the CLI asked before it began. `reviews`: to see its hooks first. */
export function createSurface(app: App, sent: () => void = () => undefined, opened: (session: string, reviews: boolean) => void = () => undefined) {
    const explained = h("div",{class:"opening",hidden:true,attrs:{"aria-live":"polite"},
        // It names keys for the terminal, so a click on it must not take them away. Its text can still be selected.
        onclick() { if (getSelection()?.isCollapsed !== false && held()) view!.focus(); }});
    const stage = h("div",{class:"stage"},explained);
    // Seen before the terminal takes the key.
    stage.addEventListener("keydown",({key}) => { if (question?.name === "hooks" && held()) awaitsList = wantsHooks(key,view!.screen().text) ?? awaitsList; },true);
    const note = h("div",{class:"note",hidden:true,attrs:{"aria-live":"polite"}});
    const claim: NoticeStep = {label:"여기서 입력하기",data:{action:"claim"},run:take};
    /** The user may look at another session when the answer arrives, so a failure names the one it is about. */
    async function take() {
        const about = session?.title;
        try { await view?.claim(); }
        catch (error) { app.failed(error,{about:about && "‘" + about + "’ 세션에 입력하기:"}); }
    }
    const again: NoticeStep = {label:"다시 연결",data:{action:"reconnect"},run() { void page().connection.start(); view?.wake(); }};
    const copies = (command: string): NoticeStep => ({label:"명령 복사",run:() => navigator.clipboard.writeText(command)
        .then(() => { app.say("명령을 복사했습니다."); },() => { app.say("복사하지 못했습니다. 명령을 끌어서 고른 뒤 복사하세요.","error"); })});
    let told = "";
    let session: Session | undefined, view: TerminalView | undefined, stop: (() => void) | undefined, visible = false;

    let question: Opening | undefined, looking = 0, /** The user has chosen to see the hooks first. */ awaitsList = false;
    /** `line`: height of a line of the screen. */
    function explain(next: Opening | undefined, end = 0, line = 0) {
        if (next?.text !== question?.text) explained.replaceChildren(...(next ? [notice({kind:"info",title:next.title,text:next.text})] : []));
        question = next;
        if (!next) awaitsList = false;
        explained.hidden = !next;
        // Right below the question, or above it if it has no room below, so that nothing on the screen moves or is covered while there is room.
        if (next) {
            const {offsetHeight:height} = explained, room = stage.clientHeight - height - 8, above = (next.from === undefined ? end - 170 : next.from * line) - height;
            // In a low window it covers something either way, and then as little as it can.
            const isAbove = next.isLow || next.from !== undefined && end + 34 > room && -above < end - room;
            explained.style.top = Math.max(0,isAbove ? above : Math.min(end + 34,room)) + "px";
        }
    }
    /** A program that prints all the time does not keep this from happening, nor make it happen all the time. */
    function look(again = false) {
        looking ||= window.setTimeout(() => {
            looking = 0;
            if (!session || !held()) return;
            const {text,end} = view!.screen(), next = openingQuestion(session.refs.runtime,text), reviews = listsHooks(text);
            // Between two screens there can be nothing for a moment.
            if (question && !text.trim()) return;
            const answered = question && !next;
            // Codex shows its start before its list of hooks as well, on a busy computer for seconds. Otherwise what stays tells that the conversation begins.
            if (answered && !reviews && (awaitsList || !again)) { explained.hidden = true; look(true); return; }
            explain(next,end,end / text.trimEnd().split("\n").length);
            if (answered) opened(session.id,reviews);
        },again ? 1000 : 150);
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
        clearTimeout(looking);
        looking = 0;
        explain(undefined);
        stop?.();
        if (held()) { view!.root.hidden = true; view!.setVisible(false); }
        stop = view = undefined;
    }
    function draw() {
        if (!view || !session) { note.hidden = true; return; }
        const s = view.status(), state = standing(s,session,s.state === "exited" ? view.screen().text : "",page().store.options()), lines: [NoticeContent,NoticeStep?][] = [];
        if (s.trouble && s.state !== "lost") lines.push([s.trouble,again]);
        if (state) lines.push(s.state === "running" && session.mode !== "pipe" ? [state,claim] : state.output ? [state,copies(state.output)] : [state]);
        if (s.note) lines.push([s.note]);
        // Built anew only for other content, so the focus and a button that is busy stay.
        const now = JSON.stringify(lines);
        if (now !== told) note.replaceChildren(...lines.map(([content,next]) => notice(content,{next},{strip:true})));
        told = now;
        note.hidden = !lines.length;
        if (s.state !== "running" && s.state !== "connecting") explain(undefined);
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
        /** Whether the CLI asks something that has to be answered before its conversation begins. Claude tells by itself when it takes words, and may do so while it still asks. */
        asks:(id: string) => session?.id === id && session.refs.runtime === "codex" && held() && question !== undefined && view!.status().state === "running",
        setVisible(next: boolean) {
            visible = next;
            if (next && session) attach(session);
            if (held()) view!.setVisible(next);
            draw();
        },
        dispose() { detach(); session = undefined; },
    };
}
