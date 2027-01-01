import "./panel.css";
import { RequestError, type App, type PanelModule, type Send } from "../app/contract";
import { explain } from "../app/errors";
import { h, loading, notice, restFocus, tabs } from "../ui";
import { closePopoversIn } from "../ui/molecules/float";
import { connectionsView } from "./connections";
import { issuesView } from "./issues";
import { mappingView } from "./mapping";
import type { Project, State } from "./model";

/** One tab. `update` must leave unsaved input alone. */
export interface View { element: HTMLElement; update(state: State, reconnected?: boolean): void; dirty?(): boolean }
export interface Attempt {
    /** Where a failure is shown. Without it, or when it is gone, the page shows it. */
    place?: HTMLElement;
    /** What the form around `place` is about, for example the draft in it. When the user has turned to another one meanwhile, the page
     *  shows the failure instead, and nothing is offered that would act on the new one. */
    about?(): unknown;
    /** When false at the time of a failure, the request was superseded and its failure is ignored. */
    current?(): boolean;
    /** Only for reading and for requests that carry their ID. */
    again?(): unknown;
    /** Leads to the place for a new token, where the service refused the stored one. */
    login?(): unknown;
    /** Label for the `login` action button; defaults to `"토큰 다시 입력"`. */
    loginLabel?: string;
    /** What tells whether it took effect. By default the state is read again. */
    check?(): unknown;
    /** Receives a closer for a stay-open toast so it can be dismissed on recovery. */
    onTold?(close: () => void): void;
}
/** What only looks. It ends with the panel, so nothing that changes something belongs here. */
type Reading = "integrationState" | "integrationIssues" | "integrationMergeRequests" | "integrationConnectionTest" | "integrationPreview"
    | "integrationRepositories";
export interface Host {
    request<T>(action: Reading, params?: object): Promise<T>;
    change: App["change"];
    /** Changes something and says how it ended, also when the user looks at something else by then. */
    carryOut<T>(about: string, done: string, run: (send: Send) => Promise<T>): Promise<T>;
    /** Runs a user action and shows its failure. Undefined after a failure. */
    act<T>(work: () => Promise<T>, attempt?: Attempt): Promise<T | undefined>;
    /** What the user can correct before anything is sent. */
    wrong(place: HTMLElement, text: string): void;
    reload(): Promise<void>;
    show(tab: Tab): void;
    /** From an issue without a target to the settings that decide it. */
    explain(solution: string[], cycle: string[]): void;
    projects(): Project[];
    say(text: string): void;
    confirm: App["confirm"];
    select(project: string, session: string): void;
    alive(): boolean;
    visible(): boolean;
}
export type Tab = "issues" | "mapping" | "connections";

export const mount: PanelModule["mount"] = (root, app) => {
    const ending = new AbortController();
    let visible = false, stale = true, reconnected = false, reposChanged = false, state: State | undefined, projects: Project[] = [], reading: Promise<void> | undefined, closeLoadError: (() => void) | undefined;
    const alive = () => !ending.signal.aborted;
    const restOf = (place: HTMLElement) => place.closest<HTMLElement>(".ig-item,.ig-card,[data-key]") ?? place.parentElement ?? place;
    function focusLabelIn(place: HTMLElement): string | undefined {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement)) return undefined;
        const inside = place.contains(active);
        if (!inside) return undefined;
        return active.tagName === "BUTTON" ? active.textContent?.trim() || "" : "";
    }
    function restoreInPlace(place: HTMLElement, label: string) {
        const buttons = [...place.querySelectorAll<HTMLButtonElement>("button")];
        const same = label ? buttons.find(b => b.textContent?.trim() === label) : undefined;
        const target = same ?? buttons[0];
        if (target) target.focus({preventScroll:true});
        else restFocus(place);
    }
    function isPlaceHidden(place: HTMLElement) {
        return !visible || !place.isConnected || !!place.closest?.("[hidden]")
            || Object.values(views).some(v => v.element.hidden && v.element.contains(place))
            || content.hidden && content.contains(place);
    }
    function failed(error: unknown, {place,again,check = reload,login,loginLabel,onTold}: Attempt = {}, remembered?: string) {
        if (!alive()) return;
        if (!place || isPlaceHidden(place)) return app.failed(error,{again,check,...(onTold ? {onTold} : {})});
        const shown = explain(error), next = shown?.next, renew = error instanceof RequestError && error.code === "login" && (login ?? (() => show("connections")));
        if (!shown) return;
        const inPlace = focusLabelIn(place);
        const rest = restOf(place);
        const atRest = remembered !== undefined && (document.activeElement === rest || document.activeElement === document.body);
        const focusLabel = inPlace ?? (atRest ? remembered : undefined);
        place.replaceChildren(notice(shown,{again,check,next:renew ? {label:loginLabel ?? "토큰 다시 입력",run:renew} : next && {label:next.label,run:() => app.open(next.panel,next.scope)}}));
        if (focusLabel !== undefined) restoreInPlace(place,focusLabel);
    }
    async function reload() { stale = true; await load(); }
    const host: Host = {
        request:(action,params) => app.request(action,params,ending.signal),
        change:asked => app.change(asked),
        async carryOut(about,done,run) {
            const {value,told} = await app.change({about,done:() => done,run});
            if (!told) app.say(done);
            return value;
        },
        async act(work,attempt) {
            const place = attempt?.place;
            const remembered = place ? focusLabelIn(place) : undefined;
            const rest = place ? restOf(place) : undefined;
            if (place) {
                place.replaceChildren();
                if (remembered !== undefined && rest?.isConnected) restFocus(rest);
            }
            const about = attempt?.about?.();
            try { return await work(); }
            catch (error) {
                if (attempt?.current?.() === false) return;
                const same = attempt?.about?.() === about;
                failed(error,same ? attempt : {},same ? remembered : undefined);
            }
        },
        wrong:(place,text) => place.replaceChildren(notice({kind:"input",text})),
        reload,show,explain(solution,cycle) { show("mapping"); mapping.sample(solution,cycle); },
        projects:() => projects,say:text => app.say(text),confirm:q => app.confirm({signal:ending.signal,...q}),
        select:(project,session) => app.select({project,session}),alive,visible:() => visible,
    };
    const issues = issuesView(host), mapping = mappingView(host), connections = connectionsView(host);
    const views: Record<Tab,View> = {issues,mapping,connections};
    const status = h("div",{},loading()), content = h("div",{hidden:true},...Object.values(views).map(view => view.element));
    const bar = tabs("연동",[{id:"issues",label:"이슈"},{id:"mapping",label:"솔루션 매핑"},{id:"connections",label:"연결"}],
        {panel:content,onselect:id => show(id as Tab)});
    function show(tab: Tab) {
        const from = Object.values(views).find(view => view.element.contains(document.activeElement));
        if (views[tab].element.hidden) closePopoversIn(root);
        bar.select(tab);
        for (const [id,view] of Object.entries(views)) view.element.hidden = id !== tab;
        // What led here is hidden now.
        if (from && from !== views[tab]) restFocus(views[tab].element);
    }
    function load(): Promise<void> {
        if (reading) return reading;
        let hadReconnect = false, hadRepos = false;
        reading = (async () => {
            while (stale && alive()) {
                const wasReconnected = reconnected, wasRepos = reposChanged;
                hadReconnect ||= wasReconnected;
                hadRepos ||= wasRepos;
                stale = false;
                reconnected = false;
                reposChanged = false;
                const [next,list] = await Promise.all([host.request<State>("integrationState"),app.request("projectList",{},ending.signal)]);
                if (!alive()) return;
                const first = !state;
                state = next;
                projects = list.projects.filter(p => !p.loose);
                closeLoadError?.();
                closeLoadError = undefined;
                const hadStatusFocus = status.contains(document.activeElement);
                status.replaceChildren();
                content.hidden = false;
                if (wasRepos) mapping.invalidateRepositories();
                for (const view of Object.values(views)) view.update(state,wasReconnected);
                hadReconnect = false;
                hadRepos = false;
                if (first && !state.connections.length) show("connections");
                if (hadStatusFocus && visible) {
                    const activeView = Object.values(views).find(view => !view.element.hidden);
                    if (activeView) restFocus(activeView.element);
                }
            }
        })().catch(error => {
            stale = true;
            if (hadReconnect) reconnected = true;
            if (hadRepos) reposChanged = true;
            failed(error,{again:reload,onTold:close => { closeLoadError?.(); closeLoadError = close; },...(state ? {} : {place:status})});
        }).finally(() => { reading = undefined; });
        return reading;
    }
    show("issues");
    root.replaceChildren(h("div",{class:"ccc-integrations"},bar.root,status,content));
    const stop = app.onEvents(["integration.changed","session.started","session.ended","project.changed","repository.changed"],(events,gap) => {
        stale = true;
        if (gap) reconnected = true;
        if (gap || events.some(e => e.type === "repository.changed")) reposChanged = true;
        if (visible) void load();
    });
    return {
        setVisible(next) { visible = next; if (!next) closePopoversIn(root); if (visible && stale) void load(); },
        dirty:() => Object.values(views).some(view => view.dirty?.()),
        dispose() { visible = false; closePopoversIn(root); closeLoadError?.(); closeLoadError = undefined; ending.abort(); stop(); root.replaceChildren(); },
    };
};
