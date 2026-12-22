import type { Graph, WidgetEntry, WidgetInfo } from "../../src/dashboard/domain/index.js";
import { settingValues } from "../../src/extension/domain/index.js";
import { RequestError, type App, type Panel, type Scope } from "../app/contract";
import { explain, register } from "../app/errors";
import { runtimes } from "../app/labels";
import { states, type Status } from "../automation/model";
import { drawGraph, stateOf } from "../graph/draw";
import { noticeKinds, noticeTone, type NoticeKind, type NoticeState } from "../inbox/parts/notice";
import { button, empty, h, loading, notice, row, setButton, timeText, type Tone } from "../ui";
import { showReadingFailure } from "./failure";

register("dashboardStart",{disabled:{text:"꺼져 있는 자동화입니다. 자동화 화면에서 켜세요.",next:{label:"자동화 열기",panel:"automation"}}});

export type CatalogWidget = WidgetInfo & {extension?: string; revision?: string; available: boolean};
export interface Catalog { widgets: CatalogWidget[]; automations: {id: string; title: string; enabled: boolean; project?: string}[]; projects: {id: string; name: string}[];
    /** Panels of extensions that run here. */
    panels?: {id: string; title: string}[] }
type Row = Record<string,string | number | boolean | undefined>;
interface Alarm { kind: NoticeKind; state: NoticeState; title: string; at: number; attention: boolean }
interface Quota { provider: string; profile: string; state: string; windows: {label: string; remaining: number; reset?: number}[] }
type Answer = {rows?: Row[]; at?: number; warningPercent?: number; checked?: number; failed?: number; notices?: Alarm[];
    /** Something has to be set up before there is anything to read. No failure. */
    setup?: {text: string; action?: {label: string; panel: string}}} & Partial<Graph>;

const text = (value: unknown) => value === undefined ? "" : String(value);
/** Examples have no real time. */
const when = (at: number) => at ? timeText(at) : "예시";
const joined = (...parts: unknown[]) => parts.filter(Boolean).map(String).join(" · ");
/** States of an account, no codes of failures. */
const quota = new Map([["login","로그인을 확인하세요"],["failed","조회 실패"],["unsupported","사용량을 제공하지 않음"],["limited","조회가 잠시 제한됨"]]);
const operations: Record<string,string> = {merge:"병합 중",rebase:"리베이스 중","cherry-pick":"체리픽 중",revert:"되돌리는 중"};
const runTones: Record<Status,Tone> = {running:"good",resumed:"good",done:"good",failed:"bad",queued:"off",stopped:"off",cancelled:"off",time:"off",event:"off",
    paused:"wait",answer:"wait",approval:"wait",limit:"wait",unconfirmed:"wait"};
const list = (rows: HTMLElement[], none: string) => rows.length ? rows : [empty(none)];

function usageOf({provider,profile,state,windows}: Quota, warning: number) {
    const name = provider === "agy" ? runtimes.antigravity : runtimes[provider] ?? provider;
    const meters = windows.map(w => h("div",{class:"dash-meter",title:w.reset ? timeText(w.reset) + " 초기화" : ""},h("span",{class:"ui-clip"},w.label),
        h("meter",{min:0,max:100,value:w.remaining,class:w.remaining < warning ? "low" : "",ariaLabel:w.label + " 잔여량"}),h("span",{},w.remaining + "%")));
    return h("section",{class:"dash-usage"},h("header",{},h("b",{},name),h("span",{class:"ui-quiet ui-clip"},profile)),
        ...(meters.length ? meters : [h("p",{class:"ui-quiet"},quota.get(state) ?? "잔여량 미제공")]));
}

const views: Record<string,(answer: Answer, app: App, catalog: Catalog) => Node[]> = {
    recentSessions:({rows = []},app) => list(rows.map(r => {
        const {tone,label} = stateOf(r as never);
        return row({title:joined(r.title,r.projectName),detail:joined(label,r.createdAt && when(Number(r.createdAt))),tone,
            open:() => app.select({project:text(r.project),session:text(r.id)})});
    }),"아직 세션이 없습니다."),
    attention:({notices = []},app) => list(notices.filter(n => n.attention).map(n => row({title:n.title,detail:when(n.at),
        tone:noticeTone(n.kind,n.state),state:noticeKinds[n.kind],open:() => app.open("inbox")})),"확인할 알림이 없습니다."),
    graph:(answer,app,{projects}) => {
        const names = new Map(projects.map(p => [p.id,p.name]));
        const {svg,drawing,layer} = drawGraph(answer as Graph,{kinds:new Set(["created","talks"]),hideEnded:true,search:"",projects:names});
        if (!drawing.nodes.length) return list([],"실행 중인 세션이 없습니다.");
        // As a style: the page gives every svg the size of an icon.
        svg.style.width = drawing.width + "px";
        svg.style.height = drawing.height + "px";
        for (const e of layer.querySelectorAll(".node")) e.setAttribute("tabindex","0");
        const open = (event: Event) => {
            const id = (event.target as Element).closest<SVGGElement>(".node")?.dataset.id, s = answer.sessions?.find(v => v.id === id);
            if (s && !s.external) app.select({project:s.project,session:s.id});
        };
        const canvas = h("div",{class:"graph-canvas",onclick:open,onkeydown:e => { if (e.key === "Enter") open(e); }});
        canvas.append(svg);
        return [canvas,button("세션 관계 모두 보기",() => app.open("graph"),{kind:"quiet"})];
    },
    usage:({rows = [],at,warningPercent = 20}) => rows.length ? [...(rows as unknown as Quota[]).map(r => usageOf(r,warningPercent)),
        ...(at ? [h("p",{class:"ui-quiet dash-foot"},timeText(at) + " 기준")] : [])] : list([],"조회할 계정이 없습니다."),
    changedRepositories:({rows = [],checked = 0,failed = 0},app) => {
        const found = rows.map(r => {
            const folder = r.folder && r.folder !== r.name ? " (" + text(r.folder) + ")" : "";
            const operation = r.operation && (operations[text(r.operation)] ?? text(r.operation));
            return row({title:text(r.name) + folder,detail:joined(r.branch || "분리된 HEAD",operation || "변경 있음"),tone:operation ? "wait" : "off",
                open:() => app.open("git",{project:text(r.project),checkout:text(r.checkout)})});
        });
        const unknown = failed ? [h("p",{class:"ui-quiet dash-foot"},"작업 사본 " + failed + "개는 확인하지 못했습니다.")] : [];
        return [...list(found,checked ? "작업 사본 " + checked + "개에 변경이 없습니다." : "확인할 저장소가 없습니다."),...unknown];
    },
    automationRuns:({rows = []},app) => list(rows.map(r => row({title:text(r.title),detail:joined(states[r.state as Status] ?? r.state,when(Number(r.at))),
        tone:runTones[r.state as Status] ?? "off",open:() => app.open("automation")})),"실행한 기록이 없습니다."),
    issues:({rows = []}) => list(rows.map(r => row({title:text(r.key) + " " + text(r.title),detail:text(r.status),href:text(r.url)})),"표시할 이슈가 없습니다."),
};
interface Trackers { connections: {id: string; name: string; token: boolean}[]; watches: {connection: string; query: string; enabled: boolean}[] }
/** The issue widget exists only for users who connected a tracker. */
export const issuesConnected = (app: App) => app.request<Trackers>("integrationState").then(s => s.connections.some(c => c.token),() => false);
async function readIssues(app: App, entry: WidgetEntry, signal: AbortSignal): Promise<Answer> {
    const {connections,watches} = await app.request<Trackers>("integrationState",{},signal), usable = connections.filter(c => c.token);
    const settings = (entry.settings ?? {}) as {connection?: unknown; query?: unknown}, watch = watches.find(w => w.enabled && usable.some(c => c.id === w.connection));
    const named = settings.connection ? usable.find(c => c.id === settings.connection || c.name === settings.connection) : usable.find(c => c.id === watch?.connection) ?? usable[0];
    if (!named) return {setup:{text:settings.connection ? "이름이 같은 이슈 연결이 없습니다. 연동 설정을 확인하세요." : "연동 설정에서 이슈 서비스를 연결하세요.",
        action:{label:"연동 설정 열기",panel:"integrations"}}};
    const query = typeof settings.query === "string" && settings.query.trim() || (watches.find(w => w.enabled && w.connection === named.id)?.query ?? "");
    if (!query) return {setup:{text:"위젯 설정에서 이슈 조건을 입력하세요."}};
    const {issues} = await app.request<{issues: Row[]}>("integrationIssues",{connection:named.id,query},signal);
    return {rows:issues.slice(0,Number(entry.limit) || 20).map(({key,title,url,status}) => ({key,title,url,status}))};
}
/** What an extension returns has no fixed form. Lists become rows, everything else plain text. */
function general(value: unknown): Node[] {
    const rows = Array.isArray(value) ? value : Array.isArray((value as {rows?: unknown[]} | null)?.rows) ? (value as {rows: unknown[]}).rows : undefined;
    if (!rows) return typeof value === "object" && value ? [h("pre",{class:"dash-text"},JSON.stringify(value,null,2).slice(0,4000))]
        : [value === undefined || value === null ? empty("표시할 내용이 없습니다.") : h("p",{class:"dash-text"},text(value))];
    return list(rows.slice(0,100).map(r => {
        const [first,...rest] = typeof r === "object" && r ? Object.values(r).filter(v => ["string","number","boolean"].includes(typeof v)).map(String) : [String(r)];
        return row({title:(first ?? "").slice(0,300),detail:rest.join(" · ").slice(0,300)});
    }),"표시할 내용이 없습니다.");
}
/** Shown while editing and in previews. No request is sent for them. */
const samples: Record<string,Answer> = {
    recentSessions:{rows:[{title:"로그인 개발",projectName:"예시 프로젝트",state:"running"},{title:"변경 검토",projectName:"예시 프로젝트",state:"exited"}]},
    attention:{notices:[{kind:"question",state:"open",title:"답변을 기다립니다",at:0,attention:true}]},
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
const tell = (body: HTMLElement, value: string) => { body.replaceChildren(empty(value)); return still; };

function actionButton(body: HTMLElement, app: App, entry: WidgetEntry, catalog: Catalog, sample: boolean): Content {
    const id = typeof entry.automationId === "string" ? entry.automationId : undefined, rule = catalog.automations.find(a => a.id === id);
    const unusable = !id ? "편집에서 실행할 자동화를 고르세요." : !rule ? "이 컴퓨터에 없는 자동화입니다." : rule.enabled ? "" : "꺼져 있는 자동화입니다.";
    // Without a list nobody can tell whether the rule exists, so the server decides.
    const blocked = !sample && (rule || !id || catalog.automations.length > 0) ? unusable : "";
    let request = "";
    const state = h("span",{class:"ui-quiet",attrs:{role:"status"}},unusable);
    async function start() {
        state.textContent = "시작하는 중";
        // Pressing again after a lost response asks for the same run, not for a second one.
        request ||= crypto.randomUUID();
        try {
            await app.request("dashboardStart",{automation:id,requestId:request});
            state.textContent = "시작했습니다. " + timeText(Date.now());
            request = "";
        } catch (error) {
            const open = error instanceof RequestError && (error.kind === "unsure" || error.uncertain || error.code === "offline" || error.code === "aborted");
            if (!open) request = "";
            state.textContent = open ? "시작됐는지 확인하지 못했습니다. 다시 누르면 같은 실행을 요청합니다." : "시작하지 못했습니다.";
            app.failed(error,{check:() => app.open("automation")});
        }
    }
    const run = button(rule?.title ?? "실행",start,{icon:"automation"});
    setButton(run,{blocked});
    body.replaceChildren(h("div",{class:"dash-action"},run,state));
    return still;
}
function extensionPage(body: HTMLElement, app: App, extension: string, page: string, scope: Scope, settings?: Record<string,unknown>): Content {
    let panel: Panel | undefined, visible = false, gone = false;
    import("../extensions/frame").then(({mountExtensionPage}) => {
        if (gone) return;
        body.replaceChildren();
        panel = mountExtensionPage(body,app,{extension,page,scope,settings});
        panel.setVisible(visible);
    }).catch(error => {
        const shown = gone ? undefined : explain(error);
        if (shown) body.replaceChildren(notice(shown));
    });
    body.replaceChildren(loading());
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
    if (!widget) return tell(body,"이 컴퓨터에 없는 위젯입니다. 설정은 그대로 보관합니다.");
    if ("automation" in widget.source) return actionButton(body,app,entry,catalog,sample);
    if ("page" in widget.source) return sample || !widget.extension ? tell(body,"확장의 위젯입니다. 저장한 뒤 표시됩니다.") : extensionPage(body,app,widget.extension,widget.source.page,scope,valuesOf(widget,entry));
    const {query} = widget.source, own = widget.extension, view = own ? (answer: Answer) => general((answer as {value?: unknown}).value) : views[query];
    if (own && sample) return tell(body,"확장의 위젯입니다. 저장한 뒤 표시됩니다.");
    if (!view) return tell(body,"지원하지 않는 조회입니다: " + query);
    if (sample) { body.replaceChildren(...view(samples[query] ?? {},app,catalog)); return still; }
    if (!widget.available) return tell(body,query === "issues" ? "연동 설정에서 이슈 서비스를 연결하면 표시됩니다." : "지금은 사용할 수 없습니다.");

    let visible = false, timer = 0, soon = 0, last = "", abort: AbortController | undefined, current = scope;
    if (typeof entry.project === "string" && !catalog.projects.some(p => p.id === entry.project))
        return tell(body,"보관했거나 이 컴퓨터에 없는 프로젝트입니다. 프로젝트를 복원하거나 편집에서 다른 범위를 고르세요.");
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
            if (now === last) return;
            const top = body.scrollTop, left = body.querySelector(".graph-canvas")?.scrollLeft, {setup} = answer, {action} = setup ?? {};
            last = now;
            body.replaceChildren(...(setup ? [empty(setup.text,action ? {action:{label:action.label,run:() => app.open(action.panel)}} : {})]
                : view(answer,app,catalog)));
            body.scrollTop = top;
            // The drawing of the relations scrolls sideways by itself.
            if (left) body.querySelector(".graph-canvas")?.scrollTo({left});
        } catch (error) {
            if (mine.signal.aborted) return;
            last = "";
            showReadingFailure(body,app,error,read);
        } finally {
            if (visible && !mine.signal.aborted) timer = window.setTimeout(() => void read(),own ? 60000 : intervals[query]);
        }
    }
    const unwatch = (own ? [] : events[query]).length ? app.onEvents(events[query],() => { clearTimeout(soon); if (visible) soon = window.setTimeout(() => void read(),300); }) : () => {};
    body.replaceChildren(loading());
    const stop = () => { abort?.abort(); clearTimeout(timer); clearTimeout(soon); };
    return {
        setVisible(next) { if (next === visible) return; visible = next; if (visible) void read(); else stop(); },
        setScope(next) { const before = project(); current = next; if (project() !== before && visible) void read(); },
        dispose() { visible = false; stop(); unwatch(); body.replaceChildren(); },
    };
}
