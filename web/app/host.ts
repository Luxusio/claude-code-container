import { RequestError, type App, type Panel, type PanelEntry, type Scope } from "./contract";
import { h } from "./dom";
import { load as loadPart, page } from "./page";

/** The life of one panel: loaded when first shown, then shown and hidden, finally removed.
 *  A hidden panel gets no events and no new scope. It receives both, once, when it is shown again. */
export function createHost(entry: Pick<PanelEntry,"id" | "load">, root: HTMLElement, app: App, scope: Scope) {
    const life = new AbortController();
    const removals = new Set<() => void>();
    let panel: Panel | undefined, body: HTMLElement | undefined;
    let visible = false, loading = false, wanted = scope, given = "";
    const missed = new Set<(events: never[], gap: boolean) => void>();

    const own: App = {
        ...app,
        async request<T>(action: string, params?: object, signal?: AbortSignal) {
            const answer = await app.request<T>(action,params,signal ? AbortSignal.any([signal,life.signal]) : life.signal);
            if (life.signal.aborted) throw new RequestError("aborted","The panel was closed.");
            return answer;
        },
        onEvents(types, handle) {
            const stop = app.onEvents(types,(events,gap) => { if (visible) handle(events,gap); else missed.add(handle); });
            const remove = () => { stop(); missed.delete(handle); removals.delete(remove); };
            removals.add(remove);
            return remove;
        },
    };
    function sync() {
        if (!panel) return;
        const key = JSON.stringify(wanted);
        if (visible && key !== given) { given = key; panel.setScope?.(wanted); }
        panel.setVisible(visible);
        if (!visible) return;
        const late = [...missed];
        missed.clear();
        for (const handle of late) handle([],true);
    }
    /** Hidden panels wait until they are shown. */
    function whenBack() {
        const stop = page().connection.onChange(({online}) => { if (!online) return; remove(); if (visible) void load(); });
        const remove = () => { stop(); removals.delete(remove); };
        removals.add(remove);
    }
    async function load() {
        if (loading || panel || life.signal.aborted) return;
        loading = true;
        root.replaceChildren(h("p",{class:"empty"},"불러오는 중…"));
        try {
            const module = await loadPart(entry.load);
            if (life.signal.aborted) return;
            body = h("div",{class:"panel-body"});
            root.replaceChildren(body);
            given = JSON.stringify(wanted);
            panel = module.mount(body,own,wanted);
            sync();
        } catch (error) {
            if (life.signal.aborted) return;
            const offline = error instanceof RequestError;
            if (offline) whenBack(); else console.error(error);
            root.replaceChildren(h("div",{class:"empty"},h("p",{},offline ? error.message : "화면을 불러오지 못했습니다. CCC를 업데이트했다면 페이지를 새로고침하세요."),
                h("button",{class:"plain",onclick:() => void load()},"다시 시도")));
        } finally { loading = false; }
    }
    return {
        /** `asked`: the user asked for exactly this, so the panel hears it also after an own change of its place. */
        setScope(next: Scope, asked = false) { wanted = next; if (asked) given = ""; if (visible) sync(); },
        setVisible(next: boolean) {
            if (next === visible) return;
            visible = next;
            if (panel) sync(); else if (visible) void load();
        },
        dirty: () => panel?.dirty?.() ?? false,
        dispose() {
            if (life.signal.aborted) return;
            visible = false;
            life.abort();
            for (const remove of [...removals]) remove();
            panel?.dispose();
            panel = undefined;
            root.replaceChildren();
        },
    };
}
export type Host = ReturnType<typeof createHost>;
