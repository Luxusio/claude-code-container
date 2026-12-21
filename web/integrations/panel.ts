import { RequestError, type PanelModule } from "../app/contract";
import { connectionsView } from "./connections";
import { button, h, styles } from "./dom";
import { issuesView } from "./issues";
import { mappingView } from "./mapping";
import type { Project, State } from "./model";

/** One tab. `update` must leave unsaved input alone. */
export interface View { element: HTMLElement; update(state: State): void; dirty?(): boolean }
export interface Host {
    request<T>(action: string, params?: object): Promise<T>;
    /** Runs a user action, disables its button and shows a refusal. Undefined after a refusal. */
    act<T>(work: () => Promise<T>, source?: HTMLButtonElement): Promise<T | undefined>;
    reload(): Promise<void>;
    show(tab: Tab): void;
    /** From an issue without a target to the settings that decide it. */
    explain(solution: string[], cycle: string[]): void;
    projects(): Project[];
    say(text: string, kind?: "info" | "error"): void;
    confirm(question: {title: string; text: string; action: string; danger?: boolean}): Promise<boolean>;
    select(project: string, session: string): void;
    alive(): boolean;
}
export type Tab = "issues" | "mapping" | "connections";

export const mount: PanelModule["mount"] = (root, app) => {
    styles();
    const ending = new AbortController();
    let visible = false, stale = true, state: State | undefined, projects: Project[] = [], loading: Promise<void> | undefined;
    const alive = () => !ending.signal.aborted;
    const failed = (error: unknown) => { if (alive()) app.say(error instanceof RequestError || error instanceof Error ? error.message : "요청을 처리하지 못했습니다.","error"); };
    const host: Host = {
        request:(action,params) => app.request(action,params,ending.signal),
        async act(work,source) {
            if (source) source.disabled = true;
            try { return await work(); }
            catch (error) { failed(error); }
            finally { if (source) source.disabled = false; }
        },
        async reload() { stale = true; await load(); },
        show,explain(solution,cycle) { show("mapping"); mapping.sample(solution,cycle); },
        projects:() => projects,say:(text,kind) => app.say(text,kind),confirm:q => app.confirm(q),
        select:(project,session) => app.select({project,session}),alive,
    };
    const issues = issuesView(host), mapping = mappingView(host), connections = connectionsView(host);
    const views: Record<Tab,View> = {issues,mapping,connections};
    const names: [Tab,string][] = [["issues","이슈"],["mapping","솔루션 매핑"],["connections","연결"]];
    const tabs = new Map(names.map(([id,name]) => [id,Object.assign(button(name,() => show(id)),{role:"tab"})]));
    const element = h("div",{className:"ccc-integrations"},h("div",{className:"ig-tabs",role:"tablist"},...tabs.values()),...names.map(([id]) => views[id].element));
    function show(tab: Tab) {
        for (const [id,item] of tabs) {
            item.ariaSelected = String(id === tab);
            views[id].element.hidden = id !== tab;
        }
    }
    function load(): Promise<void> {
        if (loading) return loading;
        loading = (async () => {
            while (stale && alive()) {
                stale = false;
                const [next,list] = await Promise.all([host.request<State>("integrationState"),host.request<{projects: Project[]}>("projectList")]);
                if (!alive()) return;
                const first = !state;
                state = next;
                projects = list.projects;
                for (const view of Object.values(views)) view.update(state);
                if (first && !state.connections.length) show("connections");
            }
        })().catch(error => { stale = true; failed(error); }).finally(() => { loading = undefined; });
        return loading;
    }
    show("issues");
    root.replaceChildren(element);
    const stop = app.onEvents(["integration.changed","session.started","session.ended","project.changed"],() => { stale = true; if (visible) void load(); });
    return {
        setVisible(next) { visible = next; if (visible && stale) void load(); },
        dirty:() => Object.values(views).some(view => view.dirty?.()),
        dispose() { ending.abort(); stop(); root.replaceChildren(); },
    };
};
