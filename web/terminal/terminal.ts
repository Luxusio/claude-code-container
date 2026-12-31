import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import "@xterm/xterm/css/xterm.css";
import "./terminal.css";
import { openTabs } from "../app/client";
import type { App, RequestError } from "../app/contract";
import { isLetter, windows } from "../app/keys";
import { ask } from "../app/questions";
import { onTheme } from "../app/theme";
import { h, type NoticeContent } from "../ui";
import { automaticAnswer, createInput, droppedPath, isImage, lineAfter, pastedContent, pastedText, type Line } from "./input";
import { inputProblem, isAway, readProblem } from "./texts";
import { terminalTheme } from "./theme";

export interface TerminalTarget { project: string; id: string }
type State = "running" | "exited" | "lost" | "unknown";
interface Size { cols: number; rows: number }
interface Output { data: string; cursor: number; gap: boolean; missing?: {from: number; to: number};
    /** Gives an empty terminal what it looked like before `data`. */
    picture?: Size & {output: string; above: number};
    /** Sizes that the program printed for, each from a place in `data` on, and the end of the output now. An earlier owner tells neither. */
    sizes?: (Size & {at: number})[]; end?: number;
    /** Build of the Windows whose console the program runs in. That console repaints the screen itself when the size changes. */
    console?: number; owner: boolean; exited: boolean; state: State; cols: number; rows: number; lease?: number; sequence?: number }
export interface TerminalStatus { state: State | "gone" | "connecting"; owner: boolean; connected: boolean;
    /** The server has said whether this window may type. Before, `owner` says nothing about other windows. */
    answered: boolean;
    /** Why nothing is known now. */ trouble?: NoticeContent;
    /** What happened to the last input or to the output. */ note?: NoticeContent;
    /** Nothing of the output is there any more. */ empty?: boolean }
export interface TerminalPorts {
    request: App["request"];
    image(project: string, session: string, image: Blob): Promise<{path: string}>;
    /** One browser tab holds the input right under this ID. */
    client: string;
    ended(): void;
}
const notNow = (text: string): NoticeContent => ({kind:"state",text});
/** Only the process that holds the terminals has their output. */
const outputGone = "이 세션의 출력은 더 이상 남아 있지 않습니다";
/** How often a window asks for an input that another one may have left. */
const askEvery = 4000;
/** A program chose the text of the link, so the user sees where it leads. xterm would ask in English, and its way to open a page fails in the desktop app. */
async function openLink(address: string, signal: AbortSignal) {
    let href: string;
    try { ({href} = new URL(address)); }
    catch { return; }
    if (await ask({title:"링크를 열까요?",text:"터미널의 프로그램이 표시한 주소입니다.\n" + href,action:"열기",signal}).catch(() => false)) window.open(href,"_blank","noopener,noreferrer");
}
const wait = (ms: number) => new Promise<void>(done => setTimeout(done,ms));

/** One terminal on screen. It can be hidden, moved and removed without touching the process. */
export function openTerminal(target: TerminalTarget, ports: TerminalPorts, interactive: boolean) {
    const root = h("div",{class:"term-screen",hidden:true});
    /** Ends when the terminal is hidden, and its question with it. */
    let looking = new AbortController();
    const term = new Terminal({allowProposedApi:true,disableStdin:!interactive,scrollback:5000,convertEol:!interactive,
        fontFamily:'"SFMono-Regular", Menlo, Consolas, "D2Coding", "Malgun Gothic", monospace',fontSize:13,lineHeight:1.2,
        // Programs choose their colors for a black or a white terminal. Text stays readable in both themes.
        theme:terminalTheme(),minimumContrastRatio:4.5,
        // xterm passes only http and https on.
        linkHandler:{activate:(_event,address) => { void openLink(address,looking.signal); }}});
    const offTheme = onTheme(() => {
        const next = terminalTheme();
        if (JSON.stringify(next) !== JSON.stringify(term.options.theme)) term.options.theme = next;
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    // Programs count an emoji as two columns. Counted as one, everything behind it on the line is out of place.
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";
    const listeners = new Set<() => void>(), sent = new Set<() => void>(), printed = new Set<() => void>();
    let status: TerminalStatus = {state:"connecting",owner:false,connected:true,answered:false};
    /** Code of the failure that is shown. The same one again brings no news. */
    let failure = "", lastError: unknown;
    /** The note that the last input is being checked, or that input was blocked while offline. */
    let checking: NoticeContent | undefined, offlineNote: NoticeContent | undefined;
    let pendingChecking = false, pendingOffline = false;
    /** The user chose this terminal before the page had room for it. It takes the keyboard then, if they are still where they were. */
    let chosen: {from: Element | null} | undefined;
    let visible = false, disposed = false, opened = false, drawing = false, reading = false, drained = false, replaying = true;
    /** What the session list said last. */
    let listed: State | undefined;
    let asked = 0, asking = false, claiming = 0, claimTurn = 0, unsent: Line = false;
    /** What xterm sends next is the place of the cursor, and no key. */
    let cursorAsked = false;
    /** The end of the output when this page began to follow it or had fallen behind. What is before it was printed earlier, for other sizes. */
    let goal = 0, following = false;
    let cursor = 0, hasOutput = false, sentSize = "", resizing = false, resized = false, timer = 0, frame = 0, abort: AbortController | undefined;
    const {project,id} = target, holder = {project,id,client:ports.client};

    /** Stands only until the server has answered or the session is known to be over. */
    const early = notNow("아직 연결하는 중이라 입력을 받지 않았습니다. 화면이 나온 뒤 다시 입력하세요.");
    const earlyPaste = notNow("아직 연결하는 중이라 붙여넣거나 파일을 넣을 수 없습니다. 화면이 나온 뒤 다시 시도하세요.");
    const pipeOnly = notNow("위임 작업의 출력입니다. 입력할 수 없습니다.");
    const pipePaste = notNow("입력할 수 없는 출력 전용 세션에는 붙여넣을 수 없습니다.");
    const watchPaste = notNow("실행 중이고 이 창에서 입력하는 세션에만 붙여넣을 수 있습니다.");
    const awaited = ({state,answered}: TerminalStatus) => !answered && ["connecting","running"].includes(state);
    const inputNote = (note?: NoticeContent) => !!note && (note === checking || note === offlineNote || note.text === inputProblem("undelivered")?.text || note.text === inputProblem("undecided")?.text);
    /** Keys wait for the first answer and go to the program then, or what follows would arrive there without its beginning. Without a server nothing waits. */
    const waits = (s: TerminalStatus) => interactive && s.connected && awaited(s);
    const types = (s: TerminalStatus) => interactive && s.owner && s.state === "running" || waits(s);

    function tell(change: Partial<TerminalStatus>) {
        if (disposed) return;
        const next = {...status,...change};
        const earlyPipePaste = next.note === pipePaste && status.note === pipePaste && awaited(status);
        const staleWatchPaste = next.note === watchPaste && (next.owner || status.note === watchPaste && next.state !== status.state && next.state !== "running");
        if ((next.note === early || next.note === earlyPaste) && (!awaited(next) || !next.connected)
            || (next.note === pipeOnly || earlyPipePaste) && !awaited(next)
            || staleWatchPaste) next.note = undefined;
        if (JSON.stringify(next) === JSON.stringify(status)) return;
        status = next;
        // Switching this off would drop a syllable that is still being composed, so change it only when needed.
        const locked = !types(status);
        if (term.options.disableStdin !== locked) term.options.disableStdin = locked;
        root.classList.toggle("fixed",!interactive || !status.owner || status.state !== "running");
        for (const listener of [...listeners]) listener();
    }
    const input = createInput({
        send:(data,lease,sequence) => ports.request("sessionInput",{...holder,data,lease,sequence}),
        image:async image => droppedPath((await ports.image(project,id,image)).path,term.modes.bracketedPasteMode),
        // Programs collect a paste for a moment. Two images in one collection would become one text.
        settle:(ms = 400) => wait(ms),
        problem(kind,error) {
            const note = inputProblem(kind,error);
            tell({note});
            pendingChecking = kind === "unknown";
            checking = pendingChecking ? status.note : undefined;
            pendingOffline = kind === "offline";
            offlineNote = pendingOffline ? status.note : undefined;
        },
        ask:() => { abort?.abort(); schedule(0); },
    });
    term.onData(data => {
        // A composition without a text ends with an empty input. The server refuses that, and the keys behind it would be lost with it.
        if (!data || !types(status)) return;
        const tellsCursor = cursorAsked;
        cursorAsked = false;
        if (tellsCursor || automaticAnswer(data)) {
            // While old output is replayed, xterm answers old questions of the program. Nobody waits for that.
            // A program that prints without pause keeps this state, so keys must still get through.
            if (!replaying && interactive && status.owner) input.report(data);
            return;
        }
        const previousNote = status.note;
        if (!input.push(data)) return;
        pendingOffline = false;
        offlineNote = undefined;
        if (previousNote && status.note === previousNote) tell({note:undefined});
        const before = unsent;
        unsent = lineAfter(unsent,data);
        if (before && !unsent) for (const listener of [...sent]) listener();
    });
    // The question about the cursor. Its answer looks like a key, so an old question is not even asked, and xterm answers a new one right after this.
    for (const prefix of ["","?"]) term.parser.registerCsiHandler({...(prefix ? {prefix} : {}),final:"n"},([about]) => {
        cursorAsked = !replaying && about === 6 && !term.options.disableStdin;
        return replaying;
    });
    const rowHeight = () => (root.querySelector(".xterm-screen")?.clientHeight ?? 0) / term.rows;
    const takes = () => interactive && status.owner && status.state === "running";
    const refused = () => {
        if (!interactive) return tell({note:pipePaste});
        if (awaited(status)) { if (status.connected) tell({note:earlyPaste}); return; }
        tell({note:watchPaste});
    };
    /** Pictures reach the program as a path, in the order of the user. Other files have no such way here. */
    function give(files: readonly Blob[]) {
        const images = files.filter(isImage);
        if (images.length < files.length) {
            if (!pendingChecking) tell({note:notNow("터미널에는 그림만 넣을 수 있습니다. 다른 파일은 파일의 경로를 입력하세요. AI와 하는 대화라면 대화로 보기에서 첨부할 수도 있습니다.")});
        } else if (!pendingChecking && !pendingOffline) {
            tell({note:undefined});
        }
        for (const image of images) input.push(image);
    }
    /** Ctrl+Shift+V, the paste key of terminals, is "paste as plain text" to a browser: the event says nothing of a picture. */
    async function pasteUntold() {
        if (disposed || !visible) return;
        const {signal} = looking;
        let images: Blob[];
        try { images = await Promise.all((await navigator.clipboard.read()).flatMap(item => { const type = item.types.find(t => t.startsWith("image/")); return type === undefined ? [] : [item.getType(type)]; })); }
        catch { return; } // The clipboard is empty, or the user does not let the page read it.
        if (disposed || !visible || signal.aborted || !images.length) return;
        if (takes()) give(images); else refused();
    }
    root.addEventListener("paste",event => {
        const files = Array.from(event.clipboardData?.files ?? []), content = pastedContent(event.clipboardData?.getData("text/plain") ?? "",files);
        event.preventDefault();
        event.stopPropagation();
        if (!takes()) return refused();
        if ("images" in content) return give(files);
        const text = pastedText(content.text);
        if (text) term.paste(text);
        else if (files.length) give(files);
        else void pasteUntold();
    },true);
    root.addEventListener("dragover",event => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); });
    root.addEventListener("drop",event => {
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (!files.length) return;
        event.preventDefault();
        if (!takes()) return refused();
        term.focus();
        give(files);
    });
    /** Ctrl+C copies what is selected and otherwise reaches the program, as in other terminals of Windows. Ctrl+V pastes.
     *  The browser does both if xterm leaves the key alone. */
    function edits(event: KeyboardEvent) {
        if (!windows || !event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return false;
        if (isLetter(event,"v")) return true;
        if (!isLetter(event,"c") || !term.hasSelection()) return false;
        // The next Ctrl+C is meant for the program again.
        if (event.type === "keydown") root.addEventListener("copy",() => { setTimeout(() => { if (!disposed) term.clearSelection(); },0); },{once:true});
        return true;
    }
    // On a Mac only Option can select while a program takes the mouse. Otherwise it goes on selecting columns, and a click moves the cursor
    // with arrow keys. Such a program would take those for its own.
    root.addEventListener("mousedown",() => {
        const taken = term.modes.mouseTrackingMode !== "none";
        term.options.macOptionClickForcesSelection = taken;
        term.options.altClickMovesCursor = !taken;
    },true);
    // xterm follows a wheel, but no finger.
    let finger: {x: number; y: number; moved: boolean} | undefined;
    root.addEventListener("touchstart",({touches}) => { finger = touches.length === 1 ? {x:touches[0].clientX,y:touches[0].clientY,moved:false} : undefined; },{passive:true});
    root.addEventListener("touchmove",event => {
        if (!finger || event.touches.length !== 1) return;
        const {clientX,clientY} = event.touches[0], back = clientY > finger.y;
        // Its first way counts to the end. Sideways the browser moves lines that are wider than the window.
        if (!finger.moved) {
            const dx = Math.abs(clientX - finger.x), dy = Math.abs(clientY - finger.y);
            if (Math.max(dx,dy) < 6) return;
            if (root.classList.contains("fixed") && root.scrollWidth > root.clientWidth + 1 && dx > dy) { finger = undefined; return; }
            finger.moved = true;
        }
        // A window that only watches can show less than all rows. The browser moves those, and its place counts from the end.
        const hidden = root.classList.contains("fixed") ? root.scrollHeight - root.clientHeight : 0;
        if (hidden > 1 && (back ? hidden + root.scrollTop > 1 : root.scrollTop < -1)) { finger.y = clientY; return; }
        event.preventDefault();
        const height = rowHeight(), rows = height ? Math.trunc((clientY - finger.y) / height) : 0;
        if (!rows) return;
        finger.y += rows * height;
        if (term.buffer.active.type === "normal" && term.modes.mouseTrackingMode === "none") return term.scrollLines(-rows);
        // The program scrolls by itself, and xterm tells it as it does for a wheel.
        for (let n = Math.abs(rows); n > 0; n--) root.querySelector(".xterm-screen")!.dispatchEvent(new WheelEvent("wheel",
            {deltaY:-Math.sign(rows),deltaMode:WheelEvent.DOM_DELTA_LINE,clientX,clientY,bubbles:true,cancelable:true}));
    },{passive:false});
    // Every other state in which keys are not taken has its own note.
    root.addEventListener("keydown",event => {
        const writes = (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) || event.key === "Enter";
        if (writes && awaited(status) && status.connected && !types(status)) tell({note:interactive ? early : pipeOnly});
    },true);

    // xterm puts selected text into its input field, for the menu of the right mouse button. What an input method writes there replaces that text,
    // and xterm, which looks behind it, would miss the first syllable or take a digit for Backspace.
    root.addEventListener("keydown",event => {
        const field = event.target;
        if (event.keyCode === 229 && !event.isComposing && field instanceof HTMLTextAreaElement && field.selectionStart !== field.selectionEnd) field.value = "";
    },true);
    // xterm reads a completed syllable a moment later from its input field.
    let completed = false, composed: ReturnType<typeof setTimeout> | undefined;
    const clearCompleted = () => { clearTimeout(composed); composed = undefined; completed = false; };
    root.addEventListener("compositionend",() => { clearTimeout(composed); completed = true; composed = setTimeout(clearCompleted,0); },true);
    // Text that follows without a key, for example from dictation, is in the field by then too. xterm would also send it by itself, and first.
    root.addEventListener("input",event => { if (completed && (event as InputEvent).inputType === "insertText") event.stopPropagation(); },true);
    // xterm takes a modifier for the end of the composition, sends the syllable, and sends it again when it really ends. It knows Shift, Ctrl and Alt, but not ⌘,
    // nor the keys of a Korean keyboard for the language and for Hanja.
    term.attachCustomKeyEventHandler(event => !(event.isComposing && ["Meta","HangulMode","HanjaMode"].includes(event.key)) && !edits(event));
    // For any other key xterm sends the syllable at once.
    root.addEventListener("keydown",event => { if (![16,17,18,20,229].includes(event.keyCode)) clearCompleted(); },true);
    // Leaving the terminal completes an open syllable too, but empties the field at once. Put the text back until it was read.
    root.addEventListener("blur",event => {
        const field = event.target as HTMLTextAreaElement, {value} = field;
        if (!completed || !value) return;
        field.addEventListener("focusout",() => { field.value = value; setTimeout(() => { if (!disposed && document.activeElement !== field) field.value = ""; },0); },{once:true});
    },true);

    const placed = () => visible && !disposed && !document.hidden && root.clientHeight > 0 && root.clientWidth > 0;
    /** xterm pauses while it is hidden and learns only a frame later that it is shown. Resized before that, it keeps the old
     *  height and no longer follows the output. This observer looks at the same element and is called right after the one of xterm. */
    const seen = new IntersectionObserver(entries => { drawing = entries.at(-1)!.isIntersecting; if (drawing) wake(); else following = false; });
    const shown = () => placed() && drawing;
    function fitted() {
        const size = fit.proposeDimensions();
        if (!size || !Number.isFinite(size.cols) || !Number.isFinite(size.rows)) return undefined;
        return {cols:Math.max(2,Math.min(500,size.cols)),rows:Math.max(2,Math.min(250,size.rows))};
    }
    async function resize() {
        const lease = input.lease();
        // The size at the end counts, so it is looked at once more.
        if (resizing) resized = true;
        if (!interactive || !shown() || resizing || cursor < goal || !status.owner || status.state !== "running" || lease === undefined) return;
        const size = fitted();
        if (!size) return;
        if (term.cols !== size.cols || term.rows !== size.rows) term.resize(size.cols,size.rows);
        const key = lease + ":" + size.cols + "x" + size.rows;
        if (key === sentSize) return;
        resizing = true;
        try { await ports.request("sessionResize",{...holder,...size,lease}); sentSize = key; }
        catch { /* The next read reports who holds the terminal now. */ }
        finally { resizing = false; }
        if (!resized) return;
        resized = false;
        void resize();
    }
    /** No process has a size to keep any more. Empty rows at the end go first, so a note takes no room from the output.
     *  The full screen of a program would lose rows for good; that one stays as it is and can be scrolled. */
    function settle() {
        if (!shown() || term.buffer.active.type !== "normal") return;
        const size = fitted();
        if (size && size.rows !== term.rows) term.resize(term.cols,size.rows);
    }
    function schedule(delay: number) {
        clearTimeout(timer);
        if (shown() && !drained) timer = window.setTimeout(() => void read(),delay);
    }
    function claimedNote() {
        const wasChecking = pendingChecking;
        pendingChecking = false; checking = undefined;
        const wasOffline = pendingOffline;
        pendingOffline = false; offlineNote = undefined;
        return wasChecking ? inputProblem("undecided") : wasOffline ? inputProblem("undelivered") : (status.note === early || status.note === earlyPaste || status.note === watchPaste) ? undefined : status.note;
    }
    /** Takes the input if the window that had it is gone. It moves no focus: the user may be typing somewhere else. */
    async function inherit(): Promise<boolean> {
        if (!interactive) return true;
        if (asking || claiming > 0 || !status.connected || !placed()) return false;
        if (Date.now() - asked < askEvery || status.owner || status.state !== "running") return true;
        if (!document.hasFocus() && !(awaited(status) && input.busy())) return true;
        asking = true;
        const turn = ++claimTurn;
        try {
            const open = await openTabs();
            if (disposed || drained || claiming > 0 || turn !== claimTurn || !status.connected || !placed()) return false;
            if (status.owner || status.state !== "running") return true;
            asked = Date.now();
            const {lease} = await ports.request<{lease: number}>("sessionClaim",{...holder,open});
            if (disposed || drained || claiming > 0 || turn !== claimTurn) return false;
            input.claimed(lease);
            tell({owner:true,answered:true,note:claimedNote()});
            void resize();
            return true;
        } catch (error) {
            if (disposed || drained || turn !== claimTurn) return false;
            if (isAway(error)) { asked = 0; unread(error); return false; }
            // Otherwise somebody has it. The button stays.
            return true;
        }
        finally { asking = false; }
    }
    function sized({cols,rows}: Size) { if (term.cols !== cols || term.rows !== rows) term.resize(cols,rows); }
    /** Lines are where the program put them only if the terminal had the same size then. */
    async function print(data: string, sizes: (Size & {at: number})[]) {
        let from = 0;
        for (const size of sizes) {
            if (size.at > from) await write(data.slice(from,size.at));
            from = Math.max(from,size.at);
            if (disposed) return;
            sized(size);
        }
        if (from < data.length) await write(data.slice(from));
    }
    const write = (data: string) => new Promise<void>(done => term.write(data,done));
    function clearUnsent() {
        if (!unsent) return;
        unsent = false;
        for (const listener of [...sent]) listener();
    }
    /** What was typed before the first answer may not arrive at a time when nobody expects it any more. */
    function forgo() {
        if (!awaited(status) || !input.busy()) return;
        input.revoke(input.mark());
        clearUnsent();
    }
    function unread(error: unknown) {
        forgo();
        // The server may answer although the process that holds the terminal does not.
        const ended = status.state === "exited" || listed === "exited";
        const known = (isAway(error) ? "offline" : (error as RequestError).code) + (ended ? ":ended" : "");
        lastError = error;
        if (status.connected || known !== failure) tell({connected:false,trouble:readProblem(error,ended)});
        failure = known;
    }
    async function read() {
        if (reading || drained || !shown()) return;
        reading = true;
        let delay = 0, late = false;
        const mark = input.mark(), own = abort = new AbortController();
        try {
            const doubt = input.doubt();
            if (doubt) {
                const {lease,sequence} = doubt;
                const answer = await ports.request<{lease?: number; arrived?: boolean}>("sessionFence",{...holder,lease,sequence},own.signal);
                if (disposed) return;
                // Any other note is about something else, and stays.
                if (input.settle(doubt,answer)) {
                    const prev = checking;
                    pendingChecking = false; checking = undefined;
                    if (prev && status.note === prev) tell({note:undefined});
                }
                return;
            }
            const focused = document.hasFocus();
            // Hiding the terminal meanwhile takes this back.
            late = !following;
            following = true;
            // Ask again at once while it is not known who may type. What was printed while nobody looked comes without waiting, or what follows would pass for old too.
            const settled = status.answered && status.state !== "connecting" && status.connected && (!status.owner || input.lease() !== undefined);
            const output = await ports.request<Output>("sessionRead",{...holder,after:cursor,wait:focused && settled && !late ? 5000 : 0},own.signal);
            if (disposed) return;
            // An answer from before a claim or a failed input says nothing about the input right now.
            const current = mark === input.mark();
            if (interactive && !output.exited && output.owner && output.lease !== undefined) input.accept(mark,output.lease,output.sequence ?? 0);
            else if (status.answered) input.revoke(mark);
            const dropOffline = pendingOffline;
            if (dropOffline) { pendingOffline = false; offlineNote = undefined; }
            failure = "";
            lastError = undefined;
            tell({connected:true,trouble:undefined,...(dropOffline ? {note:inputProblem("undelivered")} : {}),...(current ? {owner:interactive && output.owner} : {}),...(status.state === "connecting" || status.state === "unknown" || status.state === "lost" ? {state:output.exited && output.state === "running" ? "exited" : output.state} : {})});
            if (!output.exited && waits(status)) input.awaiting();
            const {picture,sizes = [],end,console:build} = output;
            if (build !== undefined && term.options.windowsPty?.buildNumber !== build) term.options.windowsPty = {backend:"conpty",buildNumber:build};
            if (output.gap || late) {
                replaying = true;
                if (end !== undefined) goal = end;
            }
            if (!sizes.length && !status.owner) sized(output);
            if (output.gap) {
                const lost = output.missing ? output.missing.to - output.missing.from : 0;
                const range = lost > 0 ? "출력 " + lost.toLocaleString("ko-KR") + "자(" + output.missing!.from.toLocaleString("ko-KR") + "–" + output.missing!.to.toLocaleString("ko-KR") + ")가 보관 한도를 넘어 빠졌습니다"
                    : cursor ? "이전 출력은 이 화면에만 남아 있습니다" : outputGone;
                const line = "\x1b[33m── " + range + " ──\x1b[0m\r\n";
                if (picture) {
                    hasOutput = true;
                    // Nothing on the screen is missing. The oldest rows are, so the place to say it is above them, out of the way.
                    term.reset();
                    sized(picture);
                    await write((picture.above ? line : "") + picture.output);
                    if (disposed) return;
                } else {
                    // Styles set by the missing part must not colour what follows.
                    await write("\x1b[!p\x1b[0m\r\n" + line);
                    if (disposed) return;
                    if (lost > 0) hasOutput = true;
                    const isEmpty = !lost && !cursor && !output.data;
                    tell({...(inputNote(status.note) ? {} : {note:{kind:"info",text:range + "."}}),...(isEmpty ? {empty:true} : {})});
                }
                root.dataset.missing = String(lost);
            }
            // A window that types has its own size already, and the program follows it.
            if (output.data) {
                hasOutput = true;
                if (status.empty) tell({empty:false});
                await print(output.data,!status.owner || cursor < goal ? sizes : []);
                if (disposed) return;
                for (const listener of [...printed]) listener();
            }
            cursor = output.cursor;
            if (cursor > 0) hasOutput = true;
            if (end === undefined ? output.data.length < 60000 : cursor >= goal) replaying = false;
            if (sizes.length && !status.owner && cursor >= goal) sized(output);
            if (output.exited) {
                drained = true;
                input.revoke(input.mark());
                tell({state:output.state === "running" ? "exited" : output.state,...(!hasOutput ? {empty:true} : {})});
                clearUnsent();
                settle();
                ports.ended();
                return;
            }
            void resize();
            if (status.owner) tell({answered:true});
            else void inherit().then(settled => {
                if (!settled || disposed || drained || asking || claiming > 0 || !status.connected) return;
                const revoking = !status.owner;
                if (revoking) input.revoke(input.mark());
                tell({answered:true});
                if (revoking) clearUnsent();
            });
            if (!output.data && !focused) delay = 1000;
            else if (!output.data) delay = 40;
        } catch (error) {
            if (late || !own.signal.aborted) following = false;
            if (disposed || own.signal.aborted) return;
            const {code} = error as RequestError;
            if (code === "not-found" || code === "owner-absent") {
                drained = true;
                const dropOffline = pendingOffline;
                if (dropOffline) { pendingOffline = false; offlineNote = undefined; }
                const isEmpty = code === "owner-absent" && !cursor;
                const note: NoticeContent | undefined = dropOffline ? inputProblem("undelivered") : isEmpty && !inputNote(status.note) ? {kind:"info",text:outputGone + "."} : undefined;
                failure = "";
                lastError = undefined;
                tell({state:code === "not-found" ? "gone" : listed && listed !== "running" ? listed : "lost",owner:false,connected:true,trouble:undefined,...(note ? {note} : {}),...(isEmpty ? {empty:true} : {})});
                // What became of the last input says more than the missing output.
                input.revoke(input.mark());
                clearUnsent();
                ports.ended();
                return;
            }
            unread(error);
            delay = 1500;
        } finally {
            reading = false;
            if (abort === own) abort = undefined;
            if (!disposed) schedule(delay);
        }
    }
    function wake() {
        cancelAnimationFrame(frame);
        clearTimeout(timer);
        if (!placed()) { following = false; forgo(); return abort?.abort(); }
        if (waits(status)) input.awaiting();
        if (!opened) { term.open(root); opened = true; seen.observe(root.querySelector(".xterm-screen")!); }
        if (chosen) {
            const now = document.activeElement;
            if (now === chosen.from || now === document.body || now instanceof HTMLElement && now.hasAttribute("data-hold") && now.contains(root)) term.focus();
            chosen = undefined;
        }
        if (drained) settle();
        void resize();
        void read();
    }
    const observer = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(wake); });
    observer.observe(root);
    return {
        root, target,
        status: () => status,
        /** The line that was being typed has gone to the program, or the user dropped it. */
        onSent(listener: () => void) { sent.add(listener); return () => { sent.delete(listener); }; },
        /** The program has printed something. */
        onPrinted(listener: () => void) { printed.add(listener); return () => { printed.delete(listener); }; },
        /** What is on the screen now, and where its last line ends, in pixels from the top. */
        screen() {
            const {active} = term.buffer, lines = Array.from({length:term.rows},(_,i) => active.getLine(active.baseY + i)?.translateToString(true) ?? "");
            return {text:lines.join("\n"),end:lines.reduce((last,l,i) => l.trim() ? i + 1 : last,0) * rowHeight()};
        },
        onStatus(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        /** Only stops reading and drawing. Hiding the element is up to its owner, because that takes the keyboard focus. */
        setVisible(next: boolean) {
            if (!next) looking.abort();
            else if (looking.signal.aborted) looking = new AbortController();
            visible = next;
            if (!next) chosen = undefined;
            wake();
        },
        wake,
        focus() { if (opened && placed()) term.focus(); else chosen = {from:document.activeElement}; },
        /** A line was begun here and not handed over. */
        typing: () => unsent === true && status.state === "running",
        /** The same for a program that may have ended meanwhile. Its first syllable can still be open, and a digit counts too. */
        begun: () => unsent !== false || !!root.querySelector(".composition-view.active"),
        /** The keyboard follows only a user who is still where they asked for it. */
        async claim() {
            if (!interactive) return;
            const from = document.activeElement, turn = ++claimTurn;
            claiming++;
            let lease: number;
            try { ({lease} = await ports.request<{lease: number}>("sessionClaim",holder)); }
            catch (error) {
                if (!isAway(error)) throw error;
                // It has ended or was removed meanwhile, and nobody reads it any more.
                if (disposed || drained) return;
                // The next read tells whether it arrived. Until then the terminal itself says that the server is away.
                unread(error);
                abort?.abort();
                schedule(0);
                return;
            } finally { claiming--; }
            if (disposed || drained || turn !== claimTurn) return;
            input.claimed(lease);
            tell({owner:true,answered:true,note:claimedNote()});
            void resize();
            // The button they pressed is gone by now, and then nothing has the focus.
            const now = document.activeElement, stayed = now === from || now === document.body || !now;
            if (stayed && placed()) term.focus();
        },
        /** Claims first, so stopping also works from a window that only watches. */
        async stop() {
            // Another window can have taken the input without this one having heard of it yet.
            const turn = ++claimTurn;
            claiming++;
            let lease: number;
            try { ({lease} = await ports.request<{lease: number}>("sessionClaim",holder)); }
            finally { claiming--; }
            if (interactive && !disposed && !drained && turn === claimTurn) {
                input.claimed(lease);
                tell({owner:true,answered:true,note:claimedNote()});
            }
            await ports.request("sessionStop",{...holder,lease});
        },
        /** What the session list knows, for example after the process that held the terminal died. */
        known(state: State) {
            listed = state;
            // A session that has ended never runs again, and a removed one never comes back. So the list is older than the read.
            const older = drained && (state === "running" || status.state === "gone");
            if (older) return;
            const swap = state === "exited" && !status.connected && isAway(lastError) && failure === "offline";
            if (swap) failure = "offline:ended";
            const move = status.state === "connecting" || drained || state === "lost" || state === "unknown" || state === "running" && (status.state === "unknown" || status.state === "lost");
            if (move || swap) tell({...(move ? {state} : {}),...(swap ? {trouble:readProblem(lastError,true)} : {})});
        },
        /** Input or images that still have to be sent. */
        busy: () => input.busy(),
        disposed: () => disposed,
        dispose() {
            disposed = true;
            looking.abort();
            clearCompleted();
            clearTimeout(timer);
            cancelAnimationFrame(frame);
            abort?.abort();
            input.dispose();
            observer.disconnect();
            offTheme();
            seen.disconnect();
            listeners.clear();
            sent.clear();
            printed.clear();
            term.dispose();
            root.remove();
        },
    };
}
export type TerminalView = ReturnType<typeof openTerminal>;
