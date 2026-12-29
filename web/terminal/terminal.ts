import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import "@xterm/xterm/css/xterm.css";
import "./terminal.css";
import { resizeLikeConsole } from "../../src/terminal/domain/index.js";
import { openTabs } from "../app/client";
import type { App, RequestError } from "../app/contract";
import { isLetter, mac, windows } from "../app/keys";
import { ask } from "../app/questions";
import { onTheme } from "../app/theme";
import { openPage } from "../app/within";
import { h, type NoticeContent } from "../ui";
import { automaticAnswer, byWord, createInput, droppedPath, isImage, lineAfter, movedMouse, pastedContent, pastedText, type Line } from "./input";
import { inputProblem, readProblem, withDropped } from "./texts";
import { terminalTheme } from "./theme";

export interface TerminalTarget { project: string; id: string }
type State = "running" | "exited" | "lost" | "unknown";
interface Size { cols: number; rows: number }
interface Output { data: string; cursor: number; gap: boolean; missing?: {from: number; to: number};
    /** Gives an empty terminal what it looked like before `data`. */
    picture?: Size & {output: string; above: number};
    /** Sizes that the program printed for, each from a place in `data` on, and the end of the output now. An earlier owner tells neither. */
    sizes?: (Size & {at: number})[]; end?: number;
    /** Build of the Windows whose console the program runs in. See `resizeLikeConsole`. */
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
    const {href} = new URL(address);
    if (await ask({title:"링크를 열까요?",text:"터미널의 프로그램이 표시한 주소입니다.\n" + href,action:"열기",signal})) openPage(href);
}
const wait = (ms: number) => new Promise<void>(done => setTimeout(done,ms));

/** One terminal on screen. It can be hidden, moved and removed without touching the process. */
export function openTerminal(target: TerminalTarget, ports: TerminalPorts, interactive: boolean) {
    const root = h("div",{class:"term-screen",hidden:true});
    /** Ends when the terminal is hidden, and its question with it. */
    let looking = new AbortController();
    const term = new Terminal({allowProposedApi:true,disableStdin:true,scrollback:5000,convertEol:!interactive,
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
    let failure = "";
    /** The note that the last input is being checked. */
    let checking: NoticeContent | undefined;
    /** The user chose this terminal before the page had room for it. It takes the keyboard then, if they are still where they were. */
    let chosen: {from: Element | null} | undefined;
    let visible = false, disposed = false, opened = false, drawing = false, reading = false, drained = false, replaying = true;
    /** What the session list said last. */
    let listed: State | undefined;
    let asked = 0, asking = false, unsent: Line = false;
    /** What xterm sends next is the place of the cursor, and no key. */
    let cursorAsked = false;
    /** The end of the output when this page began to follow it or had fallen behind. What is before it was printed earlier, for other sizes. */
    let goal = 0, following = false;
    let cursor = 0, sentSize = "", resizing = false, resized = false, timer = 0, frame = 0, abort: AbortController | undefined;
    const {project,id} = target, holder = {project,id,client:ports.client};

    /** Until the server has answered, nobody knows whether this window may type. People type at once all the same, and the end of a line without its beginning would be another command. */
    const opening = ({state}: TerminalStatus) => state === "connecting" || state === "running", awaited = (s: TerminalStatus) => interactive && !s.answered && s.connected && opening(s);
    const early: (() => void)[] = [];
    const unconnected = notNow("연결하는 동안 입력한 것은 이 세션에 전달하지 않았습니다. 연결된 뒤 다시 입력하세요.");
    /** Keys, pastes and pictures all come through here, so none of them overtakes another. */
    function inTurn(step: () => void) { if (awaited(status)) early.push(step); else step(); }
    /** Nobody looks any more. What waited must not run when the user comes back later. */
    function forget() { if (early.splice(0).length) tell({note:unconnected}); }

    const takes = (s = status) => s.owner && s.state === "running";
    function tell(change: Partial<TerminalStatus>) {
        const next = {...status,...change};
        const steps = awaited(next) ? [] : early.splice(0);
        if (steps.length && !takes(next) && opening(next) && !change.note) next.note = unconnected;
        if (JSON.stringify(next) === JSON.stringify(status)) return;
        status = next;
        // Switching this off would drop a syllable that is still being composed, so change it only when needed.
        const locked = !interactive || !awaited(status) && (!status.owner || status.state !== "running");
        if (term.options.disableStdin !== locked) term.options.disableStdin = locked;
        root.classList.toggle("fixed",locked);
        for (const listener of [...listeners]) listener();
        if (!takes(next)) return;
        for (const [at,step] of steps.entries()) {
            step();
            // A step takes the last note away. One that leaves its own was not taken, and nothing behind it may go.
            if (!status.note) continue;
            if (at + 1 < steps.length) tell({note:withDropped(status.note)});
            return;
        }
    }
    const input = createInput({
        send:(data,lease,sequence,bytes) => ports.request("sessionInput",{...holder,data,lease,sequence,...(bytes ? {bytes} : {})}),
        image:async image => droppedPath((await ports.image(project,id,image)).path,term.modes.bracketedPasteMode),
        // Programs collect a paste for a moment. Two images in one collection would become one text.
        settle:(ms = 400) => wait(ms),
        problem(kind,error,behind) {
            tell({note:inputProblem(kind,error,behind)});
            if (kind === "unknown") checking = status.note;
        },
        ask:() => { abort?.abort(); schedule(0); },
    });
    term.onData(key => {
        const data = mac ? byWord(key) : key;
        // A composition without a text ends with an empty input. The server refuses that, and the keys behind it would be lost with it.
        if (!data) return;
        const tellsCursor = cursorAsked;
        cursorAsked = false;
        if (tellsCursor || automaticAnswer(data)) {
            // While old output is replayed, xterm answers old questions of the program. Nobody waits for that.
            // A program that prints without pause keeps this state, so keys must still get through.
            if (status.owner && !replaying) input.report(data);
            return;
        }
        if (!status.owner && !awaited(status)) return;
        inTurn(() => {
            if (status.note) tell({note:undefined});
            const before = unsent;
            unsent = lineAfter(unsent,data);
            if (before && !unsent) for (const listener of [...sent]) listener();
            input.push(data);
        });
    });
    // Programs that know only the old way to hear of the mouse get its place as bytes. Text would make two of a byte for a column behind the 95th.
    term.onBinary(data => {
        if (!status.owner) return;
        // eslint-disable-next-line no-control-regex
        const bytes = /[^\x00-\x7f]/.test(data) || undefined;
        if (movedMouse(data)) return input.report(data,bytes);
        inTurn(() => {
            if (status.note) tell({note:undefined});
            input.push(data,bytes);
        });
    });
    // The question about the cursor. Its answer looks like a key, so an old question is not even asked, and xterm answers a new one right after this.
    for (const prefix of ["","?"]) term.parser.registerCsiHandler({...(prefix ? {prefix} : {}),final:"n"},([about]) => {
        cursorAsked = !replaying && about === 6 && !term.options.disableStdin;
        return replaying;
    });
    const refused = () => { tell({note:notNow("실행 중이고 이 창에서 입력하는 세션에만 붙여넣을 수 있습니다.")}); };
    /** Pictures reach the program as a path, in the order of the user. Other files have no such way here. */
    function give(files: readonly Blob[]) {
        const images = files.filter(isImage);
        tell({note:images.length < files.length ? notNow("터미널에는 그림만 넣을 수 있습니다. 다른 파일은 대화로 보기에서 첨부하거나 파일의 경로를 입력하세요.") : undefined});
        for (const image of images) input.push(image);
    }
    /** Ctrl+Shift+V, the paste key of terminals, is "paste as plain text" to a browser: the event says nothing of a picture. */
    async function untold() {
        try { return await Promise.all((await navigator.clipboard.read()).flatMap(item => { const type = item.types.find(t => t.startsWith("image/")); return type === undefined ? [] : [item.getType(type)]; })); }
        catch { return undefined; } // The clipboard is empty, or the user does not let the page read it.
    }
    root.addEventListener("paste",event => {
        const files = Array.from(event.clipboardData?.files ?? []), content = pastedContent(event.clipboardData?.getData("text/plain") ?? "",files);
        event.preventDefault();
        event.stopPropagation();
        if (!takes() && !awaited(status)) return refused();
        if ("images" in content) return inTurn(() => { give(content.images); });
        const text = pastedText(content.text);
        // How a paste is marked is known only once the output is there.
        if (text) return inTurn(() => { term.paste(text); });
        if (files.length) return inTurn(() => { give(files); });
        // The browser is asked at once, while it knows that the user wants it.
        const images = untold();
        inTurn(() => { give([]); input.push(images); });
    },true);
    root.addEventListener("dragover",event => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); });
    root.addEventListener("drop",event => {
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (!files.length) return;
        event.preventDefault();
        if (!takes() && !awaited(status)) return refused();
        term.focus();
        inTurn(() => { give(files); });
    });
    /** Ctrl+C copies what is selected and otherwise reaches the program, as in other terminals of Windows. Ctrl+V pastes.
     *  The browser does both if xterm leaves the key alone. */
    function edits(event: KeyboardEvent) {
        if (!windows || !event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return false;
        if (isLetter(event,"v")) return true;
        if (!isLetter(event,"c") || !term.hasSelection()) return false;
        // The next Ctrl+C is meant for the program again.
        if (event.type === "keydown") root.addEventListener("copy",() => { setTimeout(() => term.clearSelection(),0); },{once:true});
        return true;
    }
    // On a Mac only Option can select while a program takes the mouse. Otherwise it goes on selecting columns, and a click moves the cursor
    // with arrow keys. Such a program would take those for its own.
    root.addEventListener("mousedown",() => {
        const taken = term.modes.mouseTrackingMode !== "none";
        term.options.macOptionClickForcesSelection = taken;
        term.options.altClickMovesCursor = !taken;
    },true);

    // xterm reads a completed syllable a moment later from its input field.
    let completed = false;
    root.addEventListener("compositionend",() => { completed = true; },true);
    root.addEventListener("compositionend",() => { setTimeout(() => { completed = false; },0); });
    // Text that follows without a key, for example from dictation, is in the field by then too. xterm would also send it by itself, and first.
    root.addEventListener("input",event => { if (completed && (event as InputEvent).inputType === "insertText") event.stopPropagation(); },true);
    // A key of the input method that begins no composition, such as a digit, leaves its text in the field. xterm would read that a moment later too, but on
    // a busy computer that moment comes after the syllable that the key began: the syllable would be sent from here and once more as completed.
    let compositions = 0;
    root.addEventListener("compositionstart",() => { compositions++; },true);
    function readsLater(event: KeyboardEvent) {
        if (event.type !== "keydown" || event.keyCode !== 229 || event.isComposing || completed) return false;
        const field = event.target as HTMLTextAreaElement, before = field.value, count = compositions;
        setTimeout(() => {
            if (count !== compositions) return;
            const after = field.value, text = after.length > before.length ? after.replace(before,"") : after.length < before.length ? "\x7f" : after === before ? "" : after;
            if (text) term.input(text);
        },0);
        return true;
    }
    // xterm takes a modifier for the end of the composition, sends the syllable, and sends it again when it really ends. It knows Shift, Ctrl and Alt, but not ⌘.
    term.attachCustomKeyEventHandler(event => !(event.isComposing && event.key === "Meta") && !edits(event) && !readsLater(event));
    // For any other key xterm sends the syllable at once.
    root.addEventListener("keydown",event => { if (![16,17,18,20,229].includes(event.keyCode)) completed = false; },true);
    // Leaving the terminal completes an open syllable too, but empties the field at once. Put the text back until it was read.
    root.addEventListener("blur",event => {
        const field = event.target as HTMLTextAreaElement, {value} = field;
        if (!completed || !value) return;
        field.addEventListener("focusout",() => { field.value = value; setTimeout(() => { if (document.activeElement !== field) field.value = ""; },0); },{once:true});
    },true);

    const placed = () => visible && !disposed && !document.hidden && root.clientHeight > 0 && root.clientWidth > 0;
    /** xterm pauses while it is hidden and learns only a frame later that it is shown. Resized before that, it keeps the old
     *  height and no longer follows the output. This observer looks at the same element and is called right after the one of xterm. */
    const seen = new IntersectionObserver(entries => { drawing = entries.at(-1)!.isIntersecting; if (drawing) wake(); else { following = false; forget(); } });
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
        if (!shown() || resizing || cursor < goal || !status.owner || status.state !== "running" || lease === undefined) return;
        const size = fitted();
        if (!size) return;
        sized(size);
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
        if (size) sized({cols:term.cols,rows:size.rows});
    }
    /** In pixels from the top. */
    const endOf = (rows: number) => rows * (root.querySelector(".xterm-screen")?.clientHeight ?? 0) / term.rows;
    /** A window that only watches can be lower than the rows of the one that types. Then empty rows at the end go out of sight first, or a short output would
     *  stand above an empty window. */
    function place() {
        const screen = root.querySelector<HTMLElement>(".xterm"), {active} = term.buffer;
        if (!screen) return;
        const over = screen.offsetHeight - root.clientHeight;
        let used = term.rows;
        if (over > 0 && active.type === "normal") while (used > active.cursorY + 1 && !active.getLine(active.baseY + used - 1)?.translateToString(true).trim()) used--;
        screen.style.marginBottom = over > 0 && used < term.rows ? -Math.min(over,Math.floor(screen.offsetHeight - endOf(used))) + "px" : "";
    }
    term.onRender(place);
    function schedule(delay: number) {
        clearTimeout(timer);
        if (shown() && !drained) timer = window.setTimeout(() => void read(),delay);
    }
    /** Takes the input if the window that had it is gone. It moves no focus: the user may be typing somewhere else. */
    async function inherit() {
        if (!interactive || asking || Date.now() - asked < askEvery) return;
        if (status.owner || status.state !== "running" || !status.connected || !document.hasFocus()) return;
        asking = true;
        asked = Date.now();
        try {
            const {lease} = await ports.request<{lease: number}>("sessionClaim",{...holder,open:await openTabs()});
            if (disposed) return;
            input.claimed(lease,false);
            // What was not sent before this stays said: the user did not ask for this claim.
            tell({owner:true,answered:true});
            void resize();
        } catch { /* Somebody has it. The button stays. */ }
        finally { asking = false; }
    }
    function sized({cols,rows}: Size) {
        if (term.cols === cols && term.rows === rows) return;
        if (term.options.windowsPty?.backend) resizeLikeConsole(term,cols,rows);
        else term.resize(cols,rows);
    }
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
                if (input.settle(doubt,answer) && status.note === checking) tell({note:undefined});
                return;
            }
            const focused = document.hasFocus();
            // Hiding the terminal meanwhile takes this back.
            late = !following;
            following = true;
            // Ask again at once while it is not known who may type. What was printed while nobody looked comes without waiting, or what follows would pass for old too.
            const settled = status.state !== "connecting" && status.connected && (!status.owner || input.lease() !== undefined);
            const output = await ports.request<Output>("sessionRead",{...holder,after:cursor,wait:focused && settled && !late ? 5000 : 0},own.signal);
            if (disposed) return;
            // An answer from before a claim or a failed input says nothing about the input right now.
            const current = mark === input.mark();
            if (output.owner && output.lease !== undefined) input.accept(mark,output.lease,output.sequence ?? 0);
            else input.revoke(mark);
            tell({connected:true,trouble:undefined,...(current ? {owner:output.owner} : {}),...(status.state === "connecting" ? {state:output.state} : {})});
            const {picture,sizes = [],end,console:build} = output;
            if (build !== undefined && term.options.windowsPty?.buildNumber !== build) {
                term.options.windowsPty = {backend:"conpty",buildNumber:build};
                term.options.reflowCursorLine = true;
            }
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
                    // Nothing on the screen is missing. The oldest rows are, so the place to say it is above them, out of the way.
                    term.reset();
                    sized(picture);
                    await write((picture.above ? line : "") + picture.output);
                } else {
                    // Styles set by the missing part must not colour what follows.
                    await write("\x1b[!p\x1b[0m\r\n" + line);
                    tell({note:{kind:"info",text:range + "."}});
                }
                root.dataset.missing = String(lost);
            }
            // A window that types has its own size already, and the program follows it.
            if (output.data) await print(output.data,!status.owner || cursor < goal ? sizes : []);
            if (output.data) for (const listener of [...printed]) listener();
            cursor = output.cursor;
            if (end === undefined ? output.data.length < 60000 : cursor >= goal) replaying = false;
            if (sizes.length && !status.owner && cursor >= goal) sized(output);
            if (output.exited) {
                drained = true;
                input.revoke(input.mark());
                tell({state:output.state === "running" ? "exited" : output.state});
                settle();
                ports.ended();
                return;
            }
            void resize();
            if (status.owner) tell({answered:true});
            else void inherit().then(() => { if (!disposed && !asking) tell({answered:true}); });
            if (!output.data && !focused) delay = 1000;
            else if (!output.data) delay = 40;
        } catch (error) {
            if (late || !own.signal.aborted) following = false;
            if (disposed || own.signal.aborted) return;
            const {code} = error as RequestError;
            if (code === "not-found" || code === "owner-absent") {
                drained = true;
                const note: NoticeContent | undefined = code === "owner-absent" && !cursor ? {kind:"info",text:outputGone + "."} : undefined;
                tell({state:code === "not-found" ? "gone" : listed && listed !== "running" ? listed : "lost",owner:false,connected:true,trouble:undefined,...(note ? {note,empty:true} : {})});
                // What became of the last input says more than the missing output.
                input.revoke(input.mark());
                ports.ended();
                return;
            }
            // The server may answer although the process that holds the terminal does not.
            const known = code === "unconfirmed" ? "offline" : code;
            if (status.connected || known !== failure) tell({connected:false,trouble:readProblem(error)});
            failure = known;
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
        if (!placed()) { following = false; forget(); return abort?.abort(); }
        if (!opened) { term.open(root); opened = true; seen.observe(root.querySelector(".xterm-screen")!); }
        if (chosen) {
            if (document.activeElement === chosen.from || document.activeElement === document.body) term.focus();
            chosen = undefined;
        }
        if (drained) settle();
        place();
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
            return {text:lines.join("\n"),end:endOf(lines.reduce((last,l,i) => l.trim() ? i + 1 : last,0))};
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
        typing: () => early.length > 0 || unsent === true && status.state === "running",
        /** The keyboard follows only a user who is still where they asked for it. */
        async claim() {
            const from = document.activeElement;
            const {lease} = await ports.request<{lease: number}>("sessionClaim",holder);
            input.claimed(lease);
            tell({owner:true,answered:true,note:undefined});
            void resize();
            // The button they pressed is gone by now, and then nothing has the focus.
            const now = document.activeElement, stayed = now === from || now === document.body || !now;
            if (stayed && placed()) term.focus();
        },
        /** Claims first, so stopping also works from a window that only watches. */
        async stop() {
            // Another window can have taken the input without this one having heard of it yet.
            const {lease} = await ports.request<{lease: number}>("sessionClaim",holder);
            input.claimed(lease);
            tell({owner:true,answered:true,note:undefined});
            await ports.request("sessionStop",{...holder,lease});
        },
        /** What the session list knows, for example after the process that held the terminal died. */
        known(state: State) {
            listed = state;
            // A session that has ended never runs again, and a removed one never comes back. So the list is older than the read.
            const older = drained && (state === "running" || status.state === "gone");
            if (older) return;
            if (status.state === "connecting" || drained || state === "lost" || state === "unknown") tell({state});
        },
        /** Input or images that still have to be sent. */
        busy: () => input.busy(),
        disposed: () => disposed,
        dispose() {
            disposed = true;
            looking.abort();
            clearTimeout(timer);
            cancelAnimationFrame(frame);
            abort?.abort();
            observer.disconnect();
            offTheme();
            seen.disconnect();
            listeners.clear();
            printed.clear();
            term.dispose();
            root.remove();
        },
    };
}
export type TerminalView = ReturnType<typeof openTerminal>;
