import type { Graph, Unread, WidgetEntry, WidgetInfo } from "../../src/dashboard/domain/index.js";
import type { Blocked } from "../../src/account/domain/index.js";
import { operations } from "../../src/git/domain/words.js";
import { accountProblem, accountsNext } from "../accounts/parts/blocked";
import { usageProblems, type UsageState } from "../accounts/parts/usage";
import { createIntent, startedText, type Intent } from "../app/change";
import { RequestError, type App, type Panel, type Scope } from "../app/contract";
import { explain, register } from "../app/errors";
import { runtimes } from "../app/labels";
import { createReading } from "../app/reading";
import { partly, unreadLine } from "../app/unread";
import { runRow } from "../automation/parts/run";
import { lasting } from "../home/lasting";
import { issueRow, mountIssues } from "../boards/list";
import { drawGraph, stateOf } from "../graph/draw";
import { noticeKinds, noticeTone, type NoticeKind, type NoticeState } from "../inbox/parts/notice";
import { badge, button, empty, h, loading, notice, restFocus, row, setButton, timeText, type Tone, meter } from "../ui";

register("dashboardStart",{disabled:{text:"꺼져 있는 자동화입니다. 자동화 화면에서 켜세요.",next:{label:"자동화 열기",panel:"automation"}}});

export type CatalogWidget = WidgetInfo & {plugin?: string; available: boolean};
export interface Catalog { widgets: CatalogWidget[]; automations: {id: string; title: string; enabled: boolean; project?: string}[]; projects: {id: string; name: string}[];
    /** Views of the plugins that are on. */
    panels?: {id: string; title: string}[] }
type Row = Record<string,string | number | boolean | undefined>;
interface Alarm { id?: string; kind: NoticeKind; state: NoticeState; title: string; at: number; attention: boolean }
interface Quota { provider: string; profile: string; state: UsageState; blocked?: Blocked; windows: {label: string; remaining: number; reset?: number}[] }
type Answer = {rows?: Row[]; /** Of `rows`, when only some of them are there. */ total?: number; unread?: Unread[]; at?: number; warningPercent?: number; checked?: number; failed?: number; notices?: Alarm[];
    /** Something has to be set up before there is anything to read. No failure. */
    setup?: {text: string; action?: {label: string; panel: string}}} & Partial<Graph>;

const text = (value: unknown) => value === undefined ? "" : String(value);
/** Examples have no real time. */
const when = (at: number) => at ? timeText(at) : "예시";
const joined = (...parts: unknown[]) => parts.filter(Boolean).map(String).join(" · ");
const list = (rows: HTMLElement[], none: string) => rows.length ? rows : [empty(none)];

/** Leads out of the widget. It stays in view below long content, away from the border. */
const further = (label: string, open: () => void) => h("div",{class:"dash-further"},button(label,open,{kind:"quiet",data:{key:"further"}}));

const providerName = (provider: string) => provider === "agy" ? runtimes.antigravity : runtimes[provider] ?? "플러그인";
function usageOf({provider,profile,state,blocked,windows}: Quota, warning: number) {
    const name = providerName(provider);
    const meters = windows.map(w => h("div",{class:"dash-meter",tip:w.reset ? timeText(w.reset) + " 초기화" : ""},h("span",{class:"ui-clip"},w.label),
        meter(w.remaining,{low:w.remaining < warning,label:w.label + " 잔여량"}),h("span",{},w.remaining + "%")));
    // The numbers can be older than what is known about the login, so they never stand alone then.
    const problem = blocked && accountProblem(blocked);
    const lookup = state === "ready" ? meters.length ? "" : usageProblems.unsupported[0] : usageProblems[state][0];
    const said = problem ? [h("p",{class:"ui-quiet"},problem.text)] : lookup ? [h("p",{class:"ui-quiet"},lookup)] : [];
    return h("section",{class:"dash-usage"},h("header",{},h("b",{},name),h("span",{class:"ui-quiet ui-clip"},profile),problem && badge(problem.badge,"wait")),
        ...meters,...said);
}

const views: Record<string,(answer: Answer, app: App, catalog: Catalog) => Node[]> = {
    recentSessions:({rows = [],unread},app) => list(rows.map(r => {
        const {tone,label} = stateOf(r as never);
        return row({title:text(r.title),stacked:true,detail:joined(label,r.projectName,r.createdAt && when(Number(r.createdAt))),tone,data:{key:"session:" + text(r.id)},
            open:() => app.select({project:text(r.project),session:text(r.id)})});
    }),unread ? "읽은 프로젝트에는 아직 세션이 없습니다." : "아직 세션이 없습니다."),
    attention:({notices = []},app) => list(notices.filter(n => n.attention).map(n => row({title:n.title,detail:when(n.at),
        tone:noticeTone(n.kind,n.state),state:noticeKinds[n.kind],data:{key:"notice:" + text(n.id)},open:() => app.open("inbox")})),"확인할 알림이 없습니다."),
    graph:(answer,app,{projects}) => {
        const names = new Map(projects.map(p => [p.id,p.name]));
        const {svg,drawing,layer} = drawGraph(answer as Graph,{kinds:new Set(["created","talks"]),hideEnded:true,search:"",projects:names});
        if (!drawing.nodes.length) return list([],answer.unread ? "읽은 프로젝트에는 실행 중인 세션이 없습니다." : "실행 중인 세션이 없습니다.");
        // As a style: the page gives every svg the size of an icon.
        svg.style.width = drawing.width + "px";
        svg.style.height = drawing.height + "px";
        const sessions = new Map((answer.sessions ?? []).map(s => [s.id,s]));
        for (const e of layer.querySelectorAll<SVGGElement>(".node")) {
            const s = sessions.get(e.dataset.id ?? "");
            e.removeAttribute("aria-pressed");
            if (s && !s.external) {
                e.setAttribute("tabindex","0");
                e.dataset.key = "node:" + e.dataset.id;
            } else {
                e.removeAttribute("role");
                e.removeAttribute("tabindex");
                e.style.cursor = "default";
            }
        }
        const open = (event: Event) => {
            const id = (event.target as Element).closest<SVGGElement>(".node")?.dataset.id, s = id ? sessions.get(id) : undefined;
            if (s && !s.external) app.select({project:s.project,session:s.id});
        };
        const canvas = h("div",{class:"graph-canvas",onclick:open,onkeydown:e => {
            const id = (e.target as Element).closest<SVGGElement>(".node")?.dataset.id, s = id ? sessions.get(id) : undefined;
            if ((e.key === "Enter" || e.key === " ") && s && !s.external) { e.preventDefault(); open(e); }
        }});
        canvas.append(svg);
        return [canvas,further("세션 관계 모두 보기",() => app.open("graph"))];
    },
    usage:({rows = [],at,warningPercent = 20},app) => rows.length ? [...(rows as unknown as Quota[]).map(r => usageOf(r,warningPercent)),
        ...(at ? [h("p",{class:"ui-quiet dash-foot"},timeText(at) + " 기준")] : []),
        ...(rows.some(r => r.blocked) ? [further(accountsNext.label,() => app.open(accountsNext.panel))] : [])] : list([],"조회할 계정이 없습니다."),
    changedRepositories:({rows = [],total = rows.length,checked = 0,failed = 0},app) => {
        const found = rows.map(r => {
            const folder = r.folder && r.folder !== r.name ? " (" + text(r.folder) + ")" : "";
            const op = text(r.operation), operation = op ? (operations[op as keyof typeof operations] ? operations[op as keyof typeof operations] + " 중" : "Git 작업 중") : "";
            return row({title:text(r.name) + folder,detail:joined(r.branch || "분리된 HEAD",operation || "변경 있음"),tone:operation ? "wait" : "off",data:{key:"checkout:" + text(r.checkout)},
                open:() => app.open("git",{project:text(r.project),checkout:text(r.checkout)})});
        });
        if (!found.length && !checked && failed) return [empty("작업 사본 " + failed + "개를 확인하지 못했습니다.")];
        const others = total > rows.length ? [h("p",{class:"ui-quiet dash-foot"},"변경이 있는 저장소가 " + (total - rows.length) + "개 더 있습니다.")] : [];
        const unknown = failed ? [h("p",{class:"ui-quiet dash-foot"},"작업 사본 " + failed + "개는 확인하지 못했습니다.")] : [];
        return [...list(found,checked ? "작업 사본 " + checked + "개에 변경이 없습니다." : "확인할 저장소가 없습니다."),...others,...unknown];
    },
    automationRuns:({rows = []},app) => list(rows.map(r => {
        const made = runRow({title:text(r.title),status:text(r.state),at:Number(r.at),open:() => app.open("automation")});
        made.querySelector<HTMLElement>(".ui-row-main")!.dataset.key = "run:" + text(r.id);
        return made;
    }),
        "실행한 기록이 없습니다."),
    issues:({rows = []}) => rows.map(r => issueRow({key:text(r.key),title:text(r.title),status:text(r.status),url:""},{label:"개발 시작"})),
};
/** What a small widget says, for those that can be said with one number. */
const figures: Record<string,(answer: Answer) => {value: string; caption: string; part?: number} | undefined> = {
    recentSessions:({rows = [],unread}) => ({value:String(rows.length),caption:partly("최근 세션",unread)}),
    attention:({notices = []}) => ({value:String(notices.filter(n => n.attention).length),caption:"확인할 알림"}),
    changedRepositories:({rows = [],total = rows.length,checked = 0,failed = 0}) =>
        !total && !checked && failed ? undefined : {value:String(total),caption:failed ? "변경이 있는 저장소 · 일부 확인 못 함" : "변경이 있는 저장소"},
    usage({rows = []}) {
        const list = rows as unknown as Quota[], blocked = list.filter(r => r.blocked);
        if (blocked.length) {
            const badges = new Set(blocked.map(r => accountProblem(r.blocked!).badge));
            const caption = blocked.length === 1
                ? joined(providerName(blocked[0].provider),accountProblem(blocked[0].blocked!).badge)
                : badges.size === 1 ? [...badges][0] : "확인할 계정";
            return {value:String(blocked.length),caption};
        }
        const least = list.flatMap(r => r.windows.map(w => ({...w,provider:r.provider}))).sort((a,b) => a.remaining - b.remaining)[0];
        return least && {value:least.remaining + "%",caption:joined(providerName(least.provider),least.label),part:least.remaining / 100};
    },
};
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
    automationRuns:["automation.*"],usage:[],
};
const intervals: Record<string,number> = {recentSessions:15000,graph:8000,changedRepositories:30000,automationRuns:30000,usage:300000,attention:60000};

export interface Content { setVisible(visible: boolean): void; setScope(scope: Scope): void; dispose(): void }
const still: Content = {setVisible() {},setScope() {},dispose() {}};
const tell = (body: HTMLElement, value: string) => { body.replaceChildren(empty(value)); return still; };

const uncertainStart = "시작됐는지 확인하지 못했습니다. 다시 누르면 같은 실행을 요청합니다.";
const actionIntents = new Map<string,{intent: Intent; running: boolean; listeners: Set<(text: string) => void>}>();

function actionButton(body: HTMLElement, app: App, entry: WidgetEntry, catalog: Catalog, sample: boolean, home: string | undefined): Content {
    const id = typeof entry.automationId === "string" ? entry.automationId : undefined, rule = catalog.automations.find(a => a.id === id);
    // Without a list nobody can tell whether the rule exists, so the server decides.
    const unusable = !id ? "편집에서 실행할 자동화를 고르세요." : !rule ? (catalog.automations.length > 0 ? "이 컴퓨터에 없는 자동화입니다." : "") : rule.enabled ? "" : "꺼져 있는 자동화입니다.";
    const blocked = !sample ? unusable : "";
    const actionKey = `${home ?? ""}:${entry.id}:${id ?? ""}`;
    const existing = !sample ? actionIntents.get(actionKey) : undefined;
    const state = h("span",{class:"ui-quiet",attrs:{role:"status"}},unusable || (existing?.running ? "시작하는 중" : existing?.intent.open() ? uncertainStart : ""));
    let disposed = false;
    const sync = (text: string) => { if (!disposed) state.textContent = text; };
    existing?.listeners.add(sync);
    let activeEntry = existing;
    const notify = (rec: NonNullable<typeof activeEntry>, text: string) => {
        for (const fn of [...rec.listeners]) fn(text);
    };
    async function start() {
        if (sample || disposed) return;
        let rec = actionIntents.get(actionKey);
        if (!rec) {
            rec = {intent:createIntent(),running:false,listeners:new Set()};
            actionIntents.set(actionKey,rec);
        }
        activeEntry = rec;
        rec.listeners.add(sync);
        const again = rec.intent.open();
        rec.running = true;
        notify(rec,"시작하는 중");
        try {
            await app.change({about:"자동화 ‘" + (rule?.title ?? "이름 모름") + "’",done:() => startedText(again),
                shown:() => !disposed,
                run:send => rec.intent.run("",requestId => send("dashboardStart",{automation:id,requestId}))});
            rec.running = false;
            notify(rec,again ? startedText(again) : "시작했습니다. " + timeText(Date.now()));
            if (!rec.intent.open() && actionIntents.get(actionKey) === rec) actionIntents.delete(actionKey);
        } catch (error) {
            rec.running = false;
            const open = rec.intent.open();
            notify(rec,open ? uncertainStart : "시작하지 못했습니다.");
            if (!open && actionIntents.get(actionKey) === rec) actionIntents.delete(actionKey);
            if (disposed) return;
            app.failed(error,{check:() => app.open("automation")});
        }
    }
    const run = button(rule?.title ?? "실행",sample ? undefined : start,{icon:"automation",...(sample ? {} : {data:{key:"action:" + actionKey}})});
    setButton(run,{blocked});
    body.replaceChildren(h("div",{class:"dash-action"},run,state));
    return {...still,dispose() { disposed = true; activeEntry?.listeners.delete(sync); }};
}
/** A view of a plugin works for one project: the chosen one, the one the user is in, or the only one there is. */
function pluginView(body: HTMLElement, app: App, choice: {plugin: string; view: string; title: string}, {project,projects}: {project?: string; projects: Catalog["projects"]}, scope: Scope, configure?: () => void): Content {
    let panel: Panel | undefined, visible = false, gone = false;
    const only = projects.length === 1 ? projects[0].id : undefined, at = (current: Scope) => ({project:project ?? current.project ?? only});
    const hint = empty("위젯의 설정에서 프로젝트를 고르면 표시됩니다.",configure ? {action:{label:"프로젝트 고르기",run:configure}} : {}), root = h("div",{class:"dash-view"});
    const place = () => {
        const active = document.activeElement, hadFocus = !!active && body.contains(active);
        const showRoot = at(scope).project !== undefined;
        hint.hidden = showRoot;
        root.hidden = !showRoot;
        const nowActive = document.activeElement;
        if (hadFocus && (!nowActive || nowActive === document.body || !body.contains(nowActive) || (nowActive instanceof HTMLElement && !nowActive.checkVisibility()))) {
            restFocus(showRoot ? root : hint);
        }
    };
    import("../plugins/view").then(({mountPluginView}) => {
        if (gone) return;
        root.replaceChildren();
        panel = mountPluginView(root,app,choice,at(scope));
        panel.setVisible(visible);
    }).catch(error => {
        const shown = gone ? undefined : explain(error);
        if (shown) root.replaceChildren(notice(shown));
    });
    root.replaceChildren(loading());
    place();
    body.replaceChildren(hint,root);
    return {setVisible(next) { visible = next; panel?.setVisible(next); },setScope(next) { scope = next; place(); panel?.setScope?.(at(next)); },
        dispose() { gone = true; panel?.dispose(); body.replaceChildren(); }};
}

/** Fills one widget of the document `home`. `sample` shows example data and sends nothing. */
export function mountWidget(body: HTMLElement, app: App, entry: WidgetEntry, catalog: Catalog, scope: Scope, sample: boolean, home: string | undefined, hear?: (figure: ReturnType<typeof figures[string]>) => void, configure?: () => void): Content {
    const widget = catalog.widgets.find(w => w.id === entry.type);
    if (!widget) return tell(body,"이 컴퓨터에 없는 위젯입니다. 설정은 그대로 보관합니다.");
    if ("automation" in widget.source) return actionButton(body,app,entry,catalog,sample,home);
    if ("applet" in widget.source) return tell(body,"앱은 홈에서 쓸 수 있습니다.");
    const {source,plugin,title} = widget;
    if ("view" in source) {
        if (sample || !plugin) return tell(body,"플러그인의 화면입니다. 저장한 뒤 표시됩니다.");
        if (!widget.available) {
            body.replaceChildren(empty("플러그인이 꺼져 있습니다. 설정에서 켜면 다시 표시됩니다.",{action:{label:"플러그인 설정",run:() => app.open("plugins")}}));
            return still;
        }
        if (typeof entry.project === "string" && !catalog.projects.some(p => p.id === entry.project)) {
            body.replaceChildren(empty("보관했거나 이 컴퓨터에 없는 프로젝트입니다. 프로젝트를 복원하거나 설정에서 다른 프로젝트를 고르세요.",configure ? {action:{label:"프로젝트 고르기",run:configure}} : {}));
            return still;
        }
        return pluginView(body,app,{plugin,view:source.view,title},{project:typeof entry.project === "string" ? entry.project : undefined,projects:catalog.projects},scope,configure);
    }
    const {query} = source, view = views[query];
    if (!view) return tell(body,"지원하지 않는 조회입니다: " + query);
    if (sample) { body.replaceChildren(...view(samples[query] ?? {},app,catalog)); return still; }
    if (!widget.available) return tell(body,query === "issues" ? "연동 설정에서 이슈 서비스를 연결하면 표시됩니다." : "지금은 사용할 수 없습니다.");

    if (typeof entry.project === "string" && !catalog.projects.some(p => p.id === entry.project))
        return tell(body,"보관했거나 이 컴퓨터에 없는 프로젝트입니다. 프로젝트를 복원하거나 편집에서 다른 범위를 고르세요.");
    if (query === "issues") return mountIssues(body,app,entry,catalog,home);
    let current = scope;
    const problem = h("div"), content = h("div",{class:"dash-content"}), missing = unreadLine(app), reading = createReading(app);
    function ask(at: {project?: string}, signal: AbortSignal): Promise<Answer> {
        if (query === "attention") return app.request("inboxList",at,signal);
        return app.request<Answer>("dashboardQuery",{query,...at,...(entry.limit ? {limit:entry.limit} : {})},signal);
    }
    let known: Answer | undefined;
    // A widget has the focus itself when what the user pressed in it is gone.
    const drawn = lasting(content,body,() => {
        if (!known) return content.replaceChildren();
        const scrollBox = body.closest<HTMLElement>(".tile-body") ?? body;
        const top = scrollBox.scrollTop, left = content.querySelector(".graph-canvas")?.scrollLeft, {setup} = known, {action} = setup ?? {};
        content.replaceChildren(...(setup ? [empty(setup.text,action ? {action:{label:action.label,run:() => app.open(action.panel)}} : {})]
            : view(known,app,catalog)));
        scrollBox.scrollTop = top;
        // The drawing of the relations scrolls sideways by itself.
        if (left) content.querySelector(".graph-canvas")?.scrollTo({left});
    });
    reading.reader({place:problem,events:events[query],every:intervals[query],read:ask,
        of() {
            const project = typeof entry.project === "string" ? entry.project : entry.scope === "project" ? current.project : undefined;
            return project ? {project} : {};
        },
        draw(answer) {
            hear?.(answer && !answer.setup ? figures[query]?.(answer) : undefined);
            missing.show(answer?.unread);
            known = answer;
            if (answer || content.isConnected) drawn.late(); else drawn.now();
        }});
    body.replaceChildren(problem,missing.root,content);
    return reading.panel({setScope(next) { current = next; },dispose() { body.replaceChildren(); }});
}
