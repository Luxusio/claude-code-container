import { RequestError, type App, type Panel, type PanelEntry, type Scope } from "./contract";
import { button } from "../ui/atoms/button";
import { h } from "../ui/element";
import { loading as loadingPart } from "../ui/molecules/empty";
import { notice } from "../ui/molecules/notice";
import { explain } from "./errors";
import { hold } from "./keyboard";
import { load as loadPart, page } from "./page";
import { staysDark } from "./panels";

/** Whether the page shows what `of` names. */
/** What else a scope names, for example the profile of a container, says where a next step leads. No page shows it as its place. */
const within = (of: Scope, now: Scope) => (["project","checkout","session"] as const).every(key => !(key in of) || of[key] === now[key]);

/** A panel is shown in one piece, when it has read what it shows. After `quiet` milliseconds it says that it reads, and after `limit` it is
 *  shown as far as it is, because one slow part must not hide the others for ever. */
const quiet = 400, limit = 3000;

/** The life of one panel: loaded when first shown, then shown and hidden, finally removed.
 *  An error inside of it is reported and stays inside. The panel keeps what the user wrote there.
 *  A hidden panel gets no events and no new scope. It receives both, once, when it is shown again.
 *  What it reads ends with it. What it changes goes on, and the page tells the end if the panel cannot. */
export function createHost(entry: Pick<PanelEntry,"id" | "load">, root: HTMLElement, app: App, scope: Scope) {
    if (staysDark.has(entry.id)) root.classList.add("theme-dark");
    const life = new AbortController();
    const removals = new Set<() => void>();
    let panel: Panel | undefined, body: HTMLElement | undefined;
    /** `visible` is also false while the user looks at another tab of the browser, but then they come back to this panel. */
    let visible = false, inFront = false, loading = false, explicit = false, wanted = scope, given = "";
    let settled!: () => void;
    const ready = new Promise<void>(done => { settled = done; });
    const missed = new Set<(events: never[], gap: boolean) => void>();

    function safely(run: () => void) {
        try { run(); }
        catch (error) { app.failed(error); }
    }
    const own: App = {
        ...app,
        async request<T>(action: string, params?: object, signal?: AbortSignal) {
            const answer = await app.request<T>(action,params,signal ? AbortSignal.any([signal,life.signal]) : life.signal);
            if (life.signal.aborted) throw new RequestError("aborted","The panel was closed.");
            return answer;
        },
        change({shown = () => within(change.of ?? {},wanted),visible:outer = () => true,...change}) {
            return app.change({...change,
                shown:() => !life.signal.aborted && shown(),
                visible:() => inFront && outer()});
        },
        onEvents(types, react) {
            const handle: typeof react = (events,gap) => safely(() => react(events,gap));
            const stop = app.onEvents(types,(events,gap) => { if (visible) handle(events,gap); else missed.add(handle); });
            const remove = () => { stop(); missed.delete(handle); removals.delete(remove); };
            removals.add(remove);
            return remove;
        },
    };
    function sync() {
        if (!panel) return;
        const {setScope,setVisible} = panel, key = JSON.stringify(wanted);
        if (visible && key !== given) { given = key; explicit = false; safely(() => setScope?.call(panel,wanted)); }
        else if (visible) explicit = false;
        safely(() => setVisible.call(panel,visible));
        if (!visible) return;
        const late = [...missed];
        missed.clear();
        for (const handle of late) handle([],true);
    }
    let stopBack: (() => void) | undefined;
    /** Hidden panels wait until they are shown. */
    function whenBack() {
        stopBack?.();
        const stop = page().connection.onChange(({online}) => { if (!online) return; remove(); if (visible) void load(); });
        const remove = () => { stop(); removals.delete(remove); if (stopBack === remove) stopBack = undefined; };
        stopBack = remove;
        removals.add(remove);
    }
    async function load() {
        if (loading || panel || life.signal.aborted) return;
        loading = true;
        const again = root.contains(document.activeElement);
        root.replaceChildren(loadingPart());
        if (again) hold(root);
        try {
            const module = await loadPart(entry.load);
            if (life.signal.aborted) return;
            body = h("div",{class:"panel-body"});
            root.replaceChildren(body);
            given = JSON.stringify(wanted);
            explicit = false;
            panel = module.mount(body,own,wanted);
            // Out of sight it already has its size, so nothing moves when it appears.
            const drawn = body, waiting = h("div",{class:"settling-note"},loadingPart());
            let say: ReturnType<typeof setTimeout> | undefined, ceiling: ReturnType<typeof setTimeout> | undefined;
            const stopTimers = () => {
                clearTimeout(say);
                clearTimeout(ceiling);
                say = ceiling = undefined;
                removals.delete(stopTimers);
            };
            const show = () => {
                stopTimers();
                waiting.remove();
                drawn.classList.remove("settling");
                settled();
            };
            if (panel.ready) {
                body.classList.add("settling");
                say = setTimeout(() => { if (!life.signal.aborted) root.append(waiting); },quiet);
                removals.add(stopTimers);
                void Promise.race([panel.ready,new Promise<void>(done => { ceiling = setTimeout(done,limit); })]).then(show,show);
            } else show();
            sync();
        } catch (error) {
            if (life.signal.aborted) return;
            // What a panel started before it failed must not go on.
            for (const remove of [...removals]) remove();
            settled();
            if (error instanceof RequestError && error.code === "offline") whenBack();
            const shown = explain(error);
            root.replaceChildren(...(shown ? [h("div",{class:"panel-failed"},notice(shown),h("div",{class:"ui-actions"},button("다시 열기",() => load())))] : []));
        } finally { loading = false; }
    }
    return {
        /** When the panel can be looked at for the first time. */
        ready,
        /** `asked`: the user asked for exactly this, so the panel hears it also after an own change of its place. */
        setScope(next: Scope, asked = false) {
            if (!asked && explicit) return;
            wanted = next;
            if (asked) { given = ""; explicit = true; }
            if (visible) sync();
        },
        setVisible(next: boolean) {
            if (!document.hidden) { inFront = next; if (!next) explicit = false; }
            if (next === visible) return;
            visible = next;
            if (panel) sync(); else if (visible) void load();
        },
        enlarged(large: boolean) { safely(() => panel?.enlarged?.(large)); },
        dirty: () => panel?.dirty?.() ?? false,
        unsaved: () => panel?.unsaved?.() ?? [],
        beforeClose: () => panel?.beforeClose?.(),
        closeQuestion: () => panel?.closeQuestion?.(),
        dispose() {
            if (life.signal.aborted) return;
            visible = false;
            life.abort();
            for (const remove of [...removals]) remove();
            settled();
            safely(() => panel?.dispose());
            panel = undefined;
            root.replaceChildren();
        },
    };
}
export type Host = ReturnType<typeof createHost>;
