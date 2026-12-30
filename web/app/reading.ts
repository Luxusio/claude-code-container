import { loading } from "../ui/molecules/empty";
import { restFocus } from "../ui/atoms/rest";
import { notice } from "../ui/molecules/notice";
import type { App, Panel, ServerEvent } from "./contract";
import { explain, usableNext, type Explained } from "./errors";

/** One thing a panel reads and draws. doc/ui/DESIGN__errors-and-parts.md section 7 says how to use it. */
export interface Source<K, T> {
    /** What the panel shows now, for example the project and the filter. While it is undefined nothing is read. */
    of(): K | undefined;
    /** Gets that, and asks for everything with the signal. */
    read(of: K, signal: AbortSignal): Promise<T>;
    /** Gets only answers about what `of` says now. Undefined: nothing is known about that yet, so what is drawn has to go.
     *  An equal answer is not drawn again. It may settle what was open, for example choose the first project. */
    draw(value: T | undefined): void;
    /** An element of the panel that only its readers fill: they say there that they load, or why they could not. Readers with
     *  the same place say one cause once. */
    place: HTMLElement;
    /** What it says while nothing is known, or "" if the panel says it. */
    waiting?: string;
    /** Signals of the server that call for another reading, and which of them are about this panel. */
    events?: string[];
    about?(event: ServerEvent): boolean;
    /** Milliseconds from the end of a reading to the next one. A function is asked after each reading. */
    every?: number | (() => number | undefined);
    /** Called after a failed read updates `failure()` and the shared error board. */
    failed?(error: unknown): void;
}
export interface Reader<T> {
    /** What is drawn. Nothing if the panel turned to something else meanwhile. */
    value(): T | undefined;
    /** Why the last reading failed. */
    failure(): unknown;
    /** Reads now, and never takes an answer that was asked for earlier. Tells whether the present state is drawn. */
    refresh(): Promise<boolean>;
    /** Whether the notice of the failed reading already says what this error would say. */
    says(error: unknown): boolean;
    /** For a write of the panel itself. While it runs, what is known about the thing it was started for stays, and nothing is
     *  read by itself. Something else is read as always. Ends when its effect was read as well. */
    during<R>(run: () => Promise<R>): Promise<R>;
    /** Records a value read outside this reader for the current key so dedup and `value()` stay in sync. */
    know(value: T): void;
}
interface Life { answered(): boolean; sync(): void; show(): void; hide(): void; listen(): () => void }

/** Signals come in bursts. They are gathered for this long, however many follow. */
const gather = 200;

/** Everything one panel reads. The panel that `panel` returns starts and stops it, so nothing is read without that. */
export function createReading(app: App) {
    const readers: (Life & Pick<Reader<unknown>,"refresh">)[] = [], boards = new Map<HTMLElement,ReturnType<typeof createBoard>>();
    let settled!: () => void;
    const ready = new Promise<void>(done => { settled = done; });
    /** One answer can decide what another reader is about, so this is asked after each of them. */
    function look() { if (readers.every(r => r.answered())) settled(); }
    let visible = false, state: "building" | "used" | "gone" = "building";

    /** To be called after what an `of` answers has changed. What was drawn for something else goes at once. */
    function moved() {
        if (state !== "gone") for (const r of readers) r.sync();
    }

    function reader<K, T>({of,read,draw,place,waiting,events = [],about,every,failed}: Source<K,T>): Reader<T> {
        if (state !== "building") throw new Error("A reader has to exist before the panel.");
        let key: string | null | undefined = null, known: {value: T; text: string} | undefined, failure: {error: unknown} | undefined;
        let running: AbortController | undefined, due = true, queued = false, drawing = false;
        /** What the running writes of the panel are about. */
        const held: (string | null | undefined)[] = [];
        let timer: ReturnType<typeof setTimeout> | undefined, at = 0;
        let asking: ((current: boolean) => void)[] = [];
        const board = boards.get(place) ?? createBoard(place,app), say = board(() => refresh());
        boards.set(place,board);
        const keyNow = () => JSON.stringify(of()) as string | undefined;

        function tell() {
            say(failure?.error,!known && key !== undefined && waiting !== "" ? waiting ?? "불러오는 중" : undefined);
        }
        function answer(current: boolean) {
            const waiting = asking;
            asking = [];
            for (const done of waiting) done(current);
        }
        function drop() {
            running?.abort();
            running = undefined;
        }
        function wait() {
            clearTimeout(timer);
            timer = undefined;
        }
        /** The earliest time wins, so a stream of signals cannot put a reading off for ever. */
        function later(milliseconds: number) {
            const then = Date.now() + milliseconds;
            if (timer !== undefined && at <= then) return;
            wait();
            at = then;
            timer = setTimeout(() => {
                timer = undefined;
                due = true;
                go();
            },milliseconds);
        }
        /** The answer that is being drawn is also about what the drawing chooses. */
        const value = () => known && (drawing || keyNow() === key) ? known.value : undefined;
        function sync() {
            if (drawing) return;
            const next = keyNow();
            if (next === key) return;
            key = next;
            known = failure = undefined;
            drop();
            due = true;
            draw(undefined);
            tell();
            go();
        }
        /** What happens at the same moment (shown, another project, missed signals) is one reading. */
        function go() {
            if (queued) return;
            queued = true;
            queueMicrotask(() => {
                queued = false;
                const writing = known !== undefined && held.includes(key) && !asking.length;
                if (!visible || running || !due || writing) return;
                due = false;
                wait();
                const wanted = of();
                if (wanted === undefined) { look(); answer(true); } else void load(wanted);
            });
        }
        function accept(answer: T) {
            const text = JSON.stringify(answer), same = known !== undefined && known.text === text;
            known = {value:answer,text};
            failure = undefined;
            if (same) return;
            drawing = true;
            try { draw(answer); }
            catch (error) {
                known = undefined;
                failure = {error};
            }
            drawing = false;
            key = keyNow();
        }
        async function load(wanted: K) {
            const mine = running = new AbortController();
            let outcome: {value: T} | {error: unknown};
            try { outcome = {value:await read(wanted,mine.signal)}; }
            catch (error) { outcome = {error}; }
            if (mine.signal.aborted) return;
            running = undefined;
            // The panel turned to something else and did not say so.
            if (keyNow() !== key) return moved();
            if ("value" in outcome) accept(outcome.value); else failure = outcome;
            tell();
            if (!("value" in outcome)) failed?.(outcome.error);
            answer(!failure);
            // The answer may have settled what the other readers are about.
            moved();
            look();
            const pause = typeof every === "function" ? every() : every;
            if (due) go(); else if (visible && pause !== undefined) later(pause);
        }
        function refresh(): Promise<boolean> {
            due = true;
            if (!visible) return Promise.resolve(false);
            return new Promise(done => {
                asking.push(done);
                sync();
                drop();
                go();
            });
        }
        async function during<R>(run: () => Promise<R>): Promise<R> {
            const about = keyNow();
            held.push(about);
            try { return await run(); }
            finally {
                held.splice(held.indexOf(about),1);
                const effect = refresh();
                // The end of this write does not wait for what the panel turned to meanwhile.
                if (keyNow() === about) await effect;
            }
        }
        readers.push({sync,refresh,answered:() => known !== undefined || failure !== undefined || keyNow() === undefined,
            show() {
                due = true;
                sync();
                go();
            },
            hide() {
                drop();
                wait();
                answer(false);
            },
            listen:() => app.onEvents(events,(list,gap) => {
                if (visible && (gap || !about || list.some(about))) later(gather);
            }),
        });
        function know(answer: T) {
            if (keyNow() !== key) return;
            known = {value:answer,text:JSON.stringify(answer)};
            failure = undefined;
            tell();
        }
        return {refresh,during,value,failure:() => failure?.error,says(error) {
            const own = failure && explain(failure.error), other = explain(error);
            return own !== undefined && other !== undefined && wordsOf(own) === wordsOf(other);
        },know};
    }

    return {
        reader, moved,
        /** Reads everything of the panel now. */
        refresh: async () => (await Promise.all(readers.map(r => r.refresh()))).every(Boolean),
        /** The panel for the page, with what else it does. Nothing is read before the page shows it, or after it was hidden or removed. */
        panel({setVisible,setScope,dispose,...rest}: Partial<Panel>): Panel & Required<Pick<Panel,"setScope">> {
            if (state !== "building") throw new Error("A panel has one life.");
            state = "used";
            const stops = readers.map(r => r.listen());
            if (!readers.length) settled();
            return {
                ready,
                ...rest,
                setVisible(next) {
                    if (next === visible || state === "gone") return;
                    visible = next;
                    setVisible?.(next);
                    for (const r of readers) if (next) r.show(); else r.hide();
                },
                setScope(scope) {
                    setScope?.(scope);
                    moved();
                },
                dispose() {
                    if (state === "gone") return;
                    state = "gone";
                    visible = false;
                    for (const r of readers) r.hide();
                    for (const stop of stops) stop();
                    dispose?.();
                },
            };
        },
    };
}

interface Told { shown?: Explained; waiting?: string; again(): unknown }
const wordsOf = ({kind,title,text,incident}: Explained) => JSON.stringify([kind,title,text,incident]);
const keyOf = ({shown,waiting = ""}: Told) => shown ? wordsOf(shown) : waiting;

/** Says in `place` why something could not be read, or that it loads. Reading again is always safe. */
function createBoard(place: HTMLElement, app: App) {
    const all: Told[] = [], made = new Map<string,HTMLElement>();
    function make(key: string, {shown,waiting}: Told) {
        if (!shown) return loading(waiting);
        const {next} = shown, again = () => Promise.all(all.filter(t => keyOf(t) === key).map(t => t.again()));
        const step = next ? {label:next.label,run:() => app.open(next.panel,next.scope)} : {label:"다시 읽기",run:again};
        return notice(shown,{again,check:again,...(next || shown.kind === "state" && !shown.retryable ? {next:step} : {})});
    }
    function draw() {
        const wanted = new Map(all.map(t => [keyOf(t),t]));
        wanted.delete("");
        const used = [...place.querySelectorAll("button")].find(b => b === document.activeElement), focused = used?.textContent;
        for (const [key,element] of made) if (!wanted.has(key)) {
            element.remove();
            made.delete(key);
        }
        // It is read again all the time. The same notice stays, with the focus, and is not read out again.
        let restored = false;
        for (const [key,told] of wanted) if (!made.has(key)) {
            const element = make(key,told);
            made.set(key,element);
            place.append(element);
            // A defect gets a new number each time. Its notice is new, but the user is still at the same button.
            if (focused && !used!.isConnected && !restored) {
                const match = [...element.querySelectorAll("button")].find(b => b.textContent === focused);
                if (match) { match.focus(); restored = true; }
            }
        }
        place.hidden = !made.size;
        // It could be read, so the button that asked for that is gone. The keys go to the panel, whose content is there now.
        if (!used || used.isConnected || document.activeElement !== document.body) return;
        const root = place.closest<HTMLElement>(".panel-body") ?? place.parentElement;
        const rest = root && ([...root.querySelectorAll<HTMLElement>("h1,h2,h3")].find(e => e.checkVisibility()) ?? root);
        if (rest) restFocus(rest);
    }
    return (again: () => unknown) => {
        const told: Told = {again};
        all.push(told);
        return (error: unknown, waiting?: string) => {
            const raw = error === undefined ? undefined : explain(error);
            told.shown = raw && usableNext(raw,error);
            told.waiting = waiting;
            draw();
        };
    };
}
