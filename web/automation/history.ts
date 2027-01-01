import type { App } from "../app/contract";
import { explain } from "../app/errors";
import { button, h, loading, notice } from "../ui";
import { keepPlace } from "./focus";
import type { RunDetail, RunSummary } from "./model";
import { runDetail, runList } from "./runs";

export interface HistoryPorts {
    app: App;
    title(operation: string): string;
    startedBy(event: string): string;
    /** The names of steps and events come with the catalog. */
    named(): boolean;
    /** Draws what is chosen now. */
    again(): Promise<void>;
    open(run?: string): void;
    /** Ends when the user presses nothing. */
    released(): Promise<void>;
    failed(error: unknown, actions: Parameters<App["failed"]>[1]): void;
    ask?(): AbortSignal;
}
/** The runs of one rule or of all, or one run, in `body`. */
export function runHistory(body: HTMLElement, {app,title,startedBy,named,again,open,released,failed,ask}: HistoryPorts) {
    const replies = new Map<string,string>();
    /** What is on screen as it was read, so that an unchanged state is not drawn again. */
    let shown = "";
    /** Runs with a request that has no answer yet. */
    const acting = new Set<string>();
    let composing = false, due: (() => void) | undefined;
    const blocked = () => {
        const at = document.activeElement;
        return composing || at instanceof HTMLElement && body.contains(at)
            && (at.matches("input:not([type=checkbox],[type=radio],[type=file]),textarea") || at.isContentEditable || at.ariaExpanded === "true" || !!at.closest(".ui-menu:popover-open"));
    };
    const flush = () => { if (!due || blocked()) return; const next = due; due = undefined; next(); };
    body.addEventListener("compositionstart",() => { composing = true; });
    body.addEventListener("compositionend",() => { composing = false; setTimeout(flush); });
    body.addEventListener("focusout",() => { setTimeout(() => { const at = document.activeElement; if (!(at instanceof HTMLElement) || !body.contains(at)) composing = false; flush(); }); });
    body.addEventListener("click",() => { if (due) setTimeout(flush); });
    body.addEventListener("keydown",event => { if (due && event.key === "Escape") setTimeout(flush); });
    async function draw(rule: string | undefined, run: string | undefined, current: () => boolean, late = false) {
        due = undefined;
        // The rule says only which runs a list has.
        const place = JSON.stringify([run ? undefined : rule,run]), here = () => shown.startsWith(place);
        let back: (() => void) | undefined;
        if (!here()) {
            composing = false;
            back = keepPlace(body);
            body.replaceChildren(loading());
            shown = "";
        }
        try {
            const answer = run ? await app.request<RunDetail>("automationRun",{run})
                : (await app.request<{runs: RunSummary[]}>("automationRuns",{...(rule ? {rule} : {}),limit:100})).runs;
            await released();
            const state = place + JSON.stringify(answer) + named();
            if (!current() || shown === state) return;
            const same = here();
            const render = () => {
                if (!Array.isArray(answer)) {
                    const activeWaits = new Set(answer.endedAt ? [] : answer.steps.flatMap(s => s.activity?.wait ? [answer.id + " " + s.activity.wait.id] : []));
                    const prefix = answer.id + " ";
                    for (const k of replies.keys()) if (k.startsWith(prefix) && !activeWaits.has(k)) replies.delete(k);
                } else {
                    for (const r of answer) if (r.endedAt !== undefined) {
                        const prefix = r.id + " ";
                        for (const k of replies.keys()) if (k.startsWith(prefix)) replies.delete(k);
                    }
                }
                const scroll = same ? body.scrollTop : 0;
                const detailsState = same ? new Map([...body.querySelectorAll<HTMLDetailsElement>("details[data-key]")].map(d => [d.dataset.key!,d.open])) : undefined;
                const act = (r: RunDetail) => async (action: string, params = {}) => {
                    if (acting.has(r.id)) return app.say("이 실행의 앞선 요청이 끝난 뒤 다시 누르세요. 이번에 누른 것은 실행하지 않았습니다.");
                    acting.add(r.id);
                    due = undefined;
                    try {
                        await app.change({about:"‘" + r.name + "’ 실행",shown:here,done:() => "처리했습니다.",
                            run:send => send(action,{run:r.id,...params})});
                        if (action === "automationAnswer") {
                            const {wait,text,choice} = params as {wait?: string; text?: string; choice?: string};
                            if (typeof wait === "string") {
                                const replyKey = r.id + " " + wait;
                                if (choice !== undefined || replies.get(replyKey) === text) replies.delete(replyKey);
                            }
                        }
                        if (here()) await again();
                    } catch (error) {
                        failed(error,{check:again});
                    } finally { acting.delete(r.id); }
                };
                const content = Array.isArray(answer) ? [runList(answer,!rule,startedBy,open)]
                    : runDetail(answer,{app,title,startedBy,replies,act:act(answer),leave:() => open(),ask});
                const restore = back ?? keepPlace(body);
                body.replaceChildren(...content.filter(c => !!c));
                if (detailsState) for (const d of body.querySelectorAll<HTMLDetailsElement>("details[data-key]")) {
                    const was = detailsState.get(d.dataset.key!);
                    if (was !== undefined) d.open = was;
                }
                restore();
                body.scrollTop = scroll;
                shown = state;
            };
            const schedule = () => {
                due = () => {
                    void released().then(() => {
                        if (!current() || shown === state) return;
                        if (blocked()) { schedule(); return; }
                        render();
                    });
                };
            };
            if (same && late && blocked()) { schedule(); return; }
            render();
        } catch (error) {
            if (!current()) return;
            const words = !shown && explain(error);
            if (!words) return failed(error,{again});
            // Nothing else is on screen, so the failure stands where the runs would be.
            const ways = run ? [h("div",{class:"auto-bar"},button("← 목록",() => open(),{kind:"quiet"}))] : [];
            const restore = back ?? keepPlace(body);
            composing = false;
            body.replaceChildren(...ways,notice(words,{again,check:again}));
            restore();
        }
    }
    return {
        /** Something else is in `body` now. */
        forget() { shown = ""; due = undefined; composing = false; },
        shows:() => !!shown,
        /** What is on screen stays until the answer is there, so an update does not flicker. */
        draw,
        dispose() { shown = ""; due = undefined; composing = false; replies.clear(); acting.clear(); },
    };
}
