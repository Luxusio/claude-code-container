import type { App } from "../app/contract";
import { explain } from "../app/errors";
import { button, h, loading, notice } from "../ui";
import type { RunDetail, RunSummary } from "./model";
import { runDetail, runList } from "./runs";

export interface HistoryPorts {
    app: App;
    title(operation: string): string;
    startedBy(event: string): string;
    /** The names of steps and events come with the catalog. */
    named(): boolean;
    once(act: () => Promise<unknown>): Promise<unknown>;
    /** Draws what is chosen now. */
    again(): Promise<void>;
    open(run?: string): void;
    failed(error: unknown, actions: {again(): unknown}): void;
}
/** The runs of one rule or of all, or one run, in `body`. */
export function runHistory(body: HTMLElement, {app,title,startedBy,named,once,again,open,failed}: HistoryPorts) {
    const replies = new Map<string,string>();
    /** What is on screen as it was read, so that an unchanged state is not drawn again. */
    let shown = "";
    return {
        /** Something else is in `body` now. */
        forget() { shown = ""; },
        shows:() => !!shown,
        /** What is on screen stays until the answer is there, so an update does not flicker. */
        async draw(rule: string | undefined, run: string | undefined, current: () => boolean) {
            const place = JSON.stringify([rule,run]);
            if (!shown.startsWith(place)) {
                body.replaceChildren(loading());
                shown = "";
            }
            try {
                const answer = run ? await app.request<RunDetail>("automationRun",{run})
                    : (await app.request<{runs: RunSummary[]}>("automationRuns",{...(rule ? {rule} : {}),limit:100})).runs;
                const state = place + JSON.stringify(answer) + named();
                if (!current() || shown === state) return;
                const same = shown.startsWith(place), scroll = same ? body.scrollTop : 0;
                const opened = same ? [...body.querySelectorAll<HTMLElement>("details[open]")].map(d => d.dataset.key) : [];
                const act = (action: string, params = {}) => once(async () => { await app.request(action,{run,...params}); await again(); });
                const content = Array.isArray(answer) ? [runList(answer,!rule,startedBy,open)]
                    : runDetail(answer,{app,title,startedBy,replies,act,leave:() => open()});
                body.replaceChildren(...content.filter(c => !!c));
                for (const d of body.querySelectorAll("details")) if (opened.includes(d.dataset.key ?? "")) d.open = true;
                body.scrollTop = scroll;
                shown = state;
            } catch (error) {
                if (!current()) return;
                const words = !shown && explain(error);
                if (!words) return failed(error,{again});
                // Nothing else is on screen, so the failure stands where the runs would be.
                const back = run ? [h("div",{class:"auto-bar"},button("← 목록",() => open(),{kind:"quiet"}))] : [];
                body.replaceChildren(...back,notice(words,{again,check:again}));
            }
        },
    };
}
