import type { Graph, WidgetEntry, WidgetInfo } from "../../src/dashboard/domain/index.js";
import { settingValues } from "../../src/extension/domain/index.js";
import { RequestError, type App, type Panel, type Scope } from "../app/contract";
import { states } from "../automation/model";
import { drawGraph, runtimes, stateOf } from "../graph/draw";
import { button, h, message, when } from "./dom";

export type CatalogWidget = WidgetInfo & {extension?: string; revision?: string; available: boolean};
export interface Catalog { widgets: CatalogWidget[]; automations: {id: string; title: string; enabled: boolean; project?: string}[]; projects: {id: string; name: string}[];
    /** Panels of extensions that run here. */
    panels?: {id: string; title: string}[] }
type Row = Record<string,string | number | boolean | undefined>;
type Answer = {rows?: Row[]; at?: number; checked?: number; failed?: number; notices?: Row[]} & Partial<Graph>;

const text = (value: unknown) => value === undefined ? "" : String(value);
const row = (dot: string, title: string, detail: string, open?: () => void) => {
    const content = [h("i",{class:"dash-dot " + dot}),h("span",{class:"dash-clip"},title),h("span",{class:"dash-quiet"},detail)];
    return open ? h("button",{type:"button",class:"dash-row",onclick:open},...content) : h("div",{class:"dash-row"},...content);
};
const quota: Record<string,string> = {login:"로그인을 확인하세요",failed:"조회 실패",unsupported:"사용량을 제공하지 않음",limited:"조회가 잠시 제한됨"};
const operations: Record<string,string> = {merge:"병합 중",rebase:"리베이스 중","cherry-pick":"체리픽 중",revert:"되돌리는 중"};
const list = (rows: HTMLElement[], none: string) => rows.length ? rows : [h("p",{class:"dash-empty"},none)];

const views: Record<string,(answer: Answer, app: App, catalog: Catalog) => Node[]> = {
    recentSessions:({rows = []},app) => list(rows.map(r => {
        const state = stateOf(r as never);
        return row(state.tone,text(r.title) + " · " + text(r.projectName),state.label + (r.createdAt ? " · " + when(Number(r.createdAt)) : ""),() => app.select({project:text(r.project),session:text(r.id)}));
    }),"아직 세션이 없습니다."),
    attention:({notices = []},app) => list(notices.filter(n => n.attention).map(n => row(text(n.kind),text(n.title),when(Number(n.at)),() => app.open("inbox"))),"확인할 알림이 없습니다."),
    graph:(answer,app,{projects}) => {
        const {svg,drawing,layer} = drawGraph(answer as Graph,{kinds:new Set(["created","talks"]),hideEnded:true,search:"",projects:new Map(projects.map(p => [p.id,p.name]))});
        if (!drawing.nodes.length) return list([],"실행 중인 세션이 없습니다.");
        svg.style.width = Math.max(280,drawing.width * .8) + "px";
        svg.style.height = "auto";
        for (const e of layer.querySelectorAll(".node")) e.setAttribute("tabindex","0");
        const open = (event: Event) => {
            const id = (event.target as Element).closest<SVGGElement>(".node")?.dataset.id, s = answer.sessions?.find(v => v.id === id);
            if (s && !s.external) app.select({project:s.project,session:s.id});
        };
        return [h("div",{class:"dash-canvas",onclick:open,onkeydown:e => { if (e.key === "Enter") open(e); }},svg as unknown as Node),button("그래프 전체 보기",() => app.open("graph"))];
    },
    usage:({rows = [],at}) => [...list((rows as unknown as {provider: string; profile: string; state: string; windows: {label: string; remaining: number; reset?: number}[]}[]).map(r =>
        h("section",{},h("div",{class:"dash-row"},h("b",{},r.provider === "agy" ? "Antigravity" : runtimes[r.provider] ?? r.provider),h("span",{class:"dash-quiet"},r.profile)),
            ...(r.windows.length ? r.windows.map(w => h("div",{class:"dash-meter",title:w.reset ? when(w.reset) + " 초기화" : ""},h("span",{class:"dash-clip"},w.label),h("meter",{min:0,max:100,low:20,optimum:100,value:w.remaining}),h("span",{},w.remaining + "%")))
                : [h("p",{class:"dash-empty"},quota[r.state] ?? "잔여량 미제공")]))),"조회할 계정이 없습니다."),h("p",{class:"dash-empty"},at ? when(at) + " 기준" : "")],
    changedRepositories:({rows = [],checked = 0,failed = 0},app) => [...list(rows.map(r => row(r.operation ? "conflict" : "waiting",text(r.name) + (r.folder && r.folder !== r.name ? " (" + text(r.folder) + ")" : ""),
        (r.branch ? text(r.branch) : "분리된 HEAD") + " · " + (r.operation ? operations[text(r.operation)] ?? text(r.operation) : "변경 있음"),() => app.open("git",{project:text(r.project),checkout:text(r.checkout)}))),
        checked ? "작업 사본 " + checked + "개에 변경이 없습니다." : "확인할 저장소가 없습니다."),failed ? h("p",{class:"dash-empty dash-warning"},"작업 사본 " + failed + "개는 확인하지 못했습니다.") : ""].filter((n): n is HTMLElement => n !== ""),
    automationRuns:({rows = []},app) => list(rows.map(r => row(text(r.state),text(r.title),((states as Record<string,string>)[text(r.state)] ?? text(r.state)) + " · " + when(Number(r.at)),() => app.open("automation"))),"실행한 기록이 없습니다."),
    issues:({rows = []}) => list(rows.map(r => {
        const url = /^https?:\/\//i.test(text(r.url)) ? text(r.url) : undefined, content = [h("b",{},text(r.key)),h("span",{class:"dash-clip"},text(r.title)),h("span",{class:"dash-quiet"},text(r.status))];
        return url ? h("a",{class:"dash-row",href:url,target:"_blank",rel:"noopener noreferrer"},...content) : h("div",{class:"dash-row"},...content);
    }),"표시할 이슈가 없습니다."),
};
interface Trackers { connections: {id: string; name: string; token: boolean}[]; watches: {connection: string; query: string; enabled: boolean}[] }
/** The issue widget exists only for users who connected a tracker. */
export const issuesConnected = (app: App) => app.request<Trackers>("integrationState").then(s => s.connections.some(c => c.token),() => false);
async function readIssues(app: App, entry: WidgetEntry, signal: AbortSignal): Promise<Answer> {
    const {connections,watches} = await app.request<Trackers>("integrationState",{},signal), usable = connections.filter(c => c.token);
    const settings = (entry.settings ?? {}) as {connection?: unknown; query?: unknown}, watch = watches.find(w => w.enabled && usable.some(c => c.id === w.connection));
    const named = settings.connection ? usable.find(c => c.id === settings.connection || c.name === settings.connection) : usable.find(c => c.id === watch?.connection) ?? usable[0];
    if (!named) throw new RequestError("not-configured",settings.connection ? "이름이 같은 이슈 연결이 없습니다. 연동 설정을 확인하세요." : "연동 설정에서 이슈 서비스를 연결하세요.");
    const query = typeof settings.query === "string" && settings.query.trim() || (watches.find(w => w.enabled && w.connection === named.id)?.query ?? "");
    if (!query) throw new RequestError("not-configured","위젯 설정에서 이슈 조건을 입력하세요.");
    const {issues} = await app.request<{issues: Row[]}>("integrationIssues",{connection:named.id,query},signal);
    return {rows:issues.slice(0,Number(entry.limit) || 20).map(({key,title,url,status}) => ({key,title,url,status}))};
}
/** What an extension returns has no fixed form. Lists become rows, everything else plain text. */
function general(value: unknown): Node[] {
    const rows = Array.isArray(value) ? value : Array.isArray((value as {rows?: unknown[]} | null)?.rows) ? (value as {rows: unknown[]}).rows : undefined;
    if (!rows) return [h("p",{class:"dash-empty"},typeof value === "object" && value ? JSON.stringify(value,null,2).slice(0,4000) : text(value ?? "표시할 내용이 없습니다."))];
    return list(rows.slice(0,100).map(r => {
        const [first,...rest] = typeof r === "object" && r ? Object.values(r).filter(v => ["string","number","boolean"].includes(typeof v)).map(String) : [String(r)];
        return h("div",{class:"dash-row"},h("span",{class:"dash-clip"},(first ?? "").slice(0,300)),h("span",{class:"dash-quiet"},rest.join(" · ").slice(0,300)));
    }),"표시할 내용이 없습니다.");
}
/** Shown while editing and in previews. No request is sent for them. */
const samples: Record<string,Answer> = {
    recentSessions:{rows:[{title:"로그인 개발",projectName:"예시 프로젝트",state:"running"},{title:"변경 검토",projectName:"예시 프로젝트",state:"exited"}]},
    attention:{notices:[{kind:"question",title:"답변을 기다립니다",at:0,attention:true}]},
    graph:{sessions:["로그인 개발","변경 검토","대안 구현"].map((title,i) => ({id:"example-" + i,project:"p",title,runtime:i ? "codex" : "claude",state:"running" as const,completed:false,external:false})),checkouts:[],
        edges:[{kind:"created",from:"example-0",to:"example-1"},{kind:"created",from:"example-0",to:"example-2"}]},
    usage:{rows:[{provider:"claude",profile:"예시",state:"ready",windows:[{label:"5시간",remaining:62},{label:"7일",remaining:81}]} as unknown as Row]},
    changedRepositories:{rows:[{name:"예시 저장소",branch:"feature/login"}],checked:3},
    automationRuns:{rows:[{title:"예시 자동화",state:"done",at:0}]},
    issues:{rows:[{key:"EX-1",title:"예시 이슈",status:"진행 중"}]},
};
const events: Record<string,string[]> = {
    recentSessions:["session.*","project.*","agent.*"],attention:["inbox.changed"],
    graph:["session.*","project.*","agent.*"],changedRepositories:["git.*","repository.*","project.*","session.ended"],
    automationRuns:["automation.*"],usage:[],issues:["integration.changed"],
};
const intervals: Record<string,number> = {recentSessions:15000,graph:8000,changedRepositories:30000,automationRuns:30000,usage:300000,issues:300000,attention:60000};

export interface Content { setVisible(visible: boolean): void; setScope(scope: Scope): void; dispose(): void }
const still: Content = {setVisible() {},setScope() {},dispose() {}};
const notice = (body: HTMLElement, value: string) => { body.replaceChildren(h("p",{class:"dash-empty"},value)); return still; };

function actionButton(body: HTMLElement, app: App, entry: WidgetEntry, catalog: Catalog, sample: boolean): Content {
    const id = typeof entry.automationId === "string" ? entry.automationId : undefined, rule = catalog.automations.find(a => a.id === id);
    let request = "";
    const state = h("span",{class:"dash-quiet",attrs:{role:"status"}});
    const run = button(rule?.title ?? "실행",() => void (async () => {
        run.disabled = true;
        state.textContent = "시작하는 중…";
        // Pressing again after a lost response asks for the same run, not for a second one.
        request ||= crypto.randomUUID();
        try { await app.request("dashboardStart",{automation:id,requestId:request}); state.textContent = "시작했습니다. " + when(Date.now()); request = ""; }
        catch (error) {
            const {code} = error as {code?: string};
            state.textContent = message(error);
            if (code && !["offline","aborted","network","unconfirmed"].includes(code)) request = "";
        } finally { run.disabled = false; }
    })(),"dash-button main");
    run.disabled = sample || !id || rule?.enabled === false || !rule && catalog.automations.length > 0;
    if (!id) state.textContent = "편집에서 실행할 자동화를 고르세요.";
    else if (!rule) state.textContent = "이 컴퓨터에 없는 자동화입니다.";
    else if (!rule.enabled) state.textContent = "꺼져 있는 자동화입니다.";
    body.replaceChildren(h("div",{class:"dash-row"},run,state));
    return still;
}
function extensionPage(body: HTMLElement, app: App, extension: string, page: string, scope: Scope, settings?: Record<string,unknown>): Content {
    let panel: Panel | undefined, visible = false, gone = false;
    import("../extensions/frame").then(({mountExtensionPage}) => {
        if (gone) return;
        body.replaceChildren();
        panel = mountExtensionPage(body,app,{extension,page,scope,settings});
        panel.setVisible(visible);
    }).catch(() => { if (!gone) notice(body,"Extension 화면을 표시할 수 없습니다."); });
    notice(body,"불러오는 중…");
    return {setVisible(next) { visible = next; panel?.setVisible(next); },setScope(next) { scope = next; panel?.setScope?.(next); },dispose() { gone = true; panel?.dispose(); body.replaceChildren(); }};
}

/** The dialog shows the default of a missing value as in effect, so the widget gets it too. Also for a value that does not fit. */
function valuesOf(widget: CatalogWidget, entry: WidgetEntry): Record<string,unknown> {
    const saved = (entry.settings ?? {}) as Record<string,unknown>, declared = new Set(widget.settings.map(s => s.key));
    const others = Object.entries(saved).filter(([key]) => !declared.has(key));
    return {...Object.fromEntries(others),...settingValues(widget.settings,saved,{})};
}

/** Fills one widget. `sample` shows example data and sends nothing. */
export function mountWidget(body: HTMLElement, app: App, entry: WidgetEntry, catalog: Catalog, scope: Scope, sample: boolean): Content {
    const widget = catalog.widgets.find(w => w.id === entry.type);
    if (!widget) return notice(body,"이 컴퓨터에 없는 위젯입니다. 설정은 그대로 보관합니다.");
    if ("automation" in widget.source) return actionButton(body,app,entry,catalog,sample);
    if ("page" in widget.source) return sample || !widget.extension ? notice(body,"Extension 위젯입니다. 저장한 뒤 표시됩니다.") : extensionPage(body,app,widget.extension,widget.source.page,scope,valuesOf(widget,entry));
    const {query} = widget.source, own = widget.extension, view = own ? (answer: Answer) => general((answer as {value?: unknown}).value) : views[query];
    if (own && sample) return notice(body,"Extension 위젯입니다. 저장한 뒤 표시됩니다.");
    if (!view) return notice(body,"지원하지 않는 조회입니다: " + query);
    if (sample) { body.replaceChildren(...view(samples[query] ?? {},app,catalog)); return still; }
    if (!widget.available) return notice(body,query === "issues" ? "연동 설정에서 이슈 서비스를 연결하면 표시됩니다." : "지금은 사용할 수 없습니다.");

    let visible = false, timer = 0, soon = 0, last = "", abort: AbortController | undefined, current = scope;
    const project = () => typeof entry.project === "string" ? entry.project : entry.scope === "project" ? current.project : undefined;
    async function read() {
        clearTimeout(timer); clearTimeout(soon);
        abort?.abort();
        if (!visible) return;
        const mine = abort = new AbortController(), at = project();
        try {
            const answer = own ? await app.request<Answer>("extensionQuery",{extension:own,revision:widget!.revision,query,parameters:{...(at ? {project:at} : {}),settings:valuesOf(widget!,entry)}},mine.signal)
                : query === "issues" ? await readIssues(app,entry,mine.signal) : query === "attention" ? await app.request<Answer>("inboxList",at ? {project:at} : {},mine.signal)
                : await app.request<Answer>("dashboardQuery",{query,...(at ? {project:at} : {}),...(entry.limit ? {limit:entry.limit} : {})},mine.signal);
            if (mine.signal.aborted) return;
            const now = JSON.stringify(answer);
            if (now !== last) { const top = body.scrollTop; last = now; body.replaceChildren(...view(answer,app,catalog)); body.scrollTop = top; }
        } catch (error) {
            if (mine.signal.aborted) return;
            last = "";
            body.replaceChildren(h("p",{class:"dash-empty"},message(error)),button("다시 시도",() => void read()));
        }
        if (visible && !mine.signal.aborted) timer = window.setTimeout(() => void read(),own ? 60000 : intervals[query]);
    }
    const unwatch = (own ? [] : events[query]).length ? app.onEvents(events[query],() => { clearTimeout(soon); if (visible) soon = window.setTimeout(() => void read(),300); }) : () => {};
    notice(body,"불러오는 중…");
    const stop = () => { abort?.abort(); clearTimeout(timer); clearTimeout(soon); };
    return {
        setVisible(next) { if (next === visible) return; visible = next; if (visible) void read(); else stop(); },
        setScope(next) { const before = project(); current = next; if (project() !== before && visible) void read(); },
        dispose() { visible = false; stop(); unwatch(); body.replaceChildren(); },
    };
}
