import { createConnection } from "./connection";
import type { App, PanelEntry, Scope } from "./contract";
import { confirm } from "./dialogs";
import type { Dock } from "./dock";
import { h, iconButton, setText } from "./dom";
import { createEvents } from "./events";
import { createHost, type Host } from "./host";
import { runtimes, sessionState } from "./labels";
import { setPage } from "./page";
import { panels } from "./panels";
import { createSidebar } from "./sidebar";
import { createStore } from "./store";
import { createUsage } from "./usage";
import { sessionPanel, workspacePanels } from "./workspace";

// Order of life: connection, then events, then state, then panels. Each part only knows the earlier ones.
const connection = createConnection(location.pathname,document.documentElement.dataset.build ?? "");
const events = createEvents(connection);
const store = createStore(connection,events,error => { if (connection.online()) app.say((error as Error).message,"error"); });

const message = h("span",{id:"status",class:"clip"}), alert = h("div",{id:"alert",hidden:true});
message.setAttribute("role","status");
alert.setAttribute("role","alert");
let quiet = 0;
const app: App = {
    request:connection.request,
    onEvents:events.on,
    open(panel,scope) {
        if (panels.some(p => p.id === panel && p.entry === "page")) return store.show({page:panel});
        if (panel === "settings" || panels.some(p => p.id === panel && p.entry === "settings")) return store.show({page:"settings"});
        if (scope?.project) store.show({project:scope.project,...(scope.session ? {session:scope.session} : {})});
        openTool(panel);
    },
    select({project,session}: Scope) { if (project) store.show({project,...(session ? {session} : {})}); },
    // Never moves the focus: the user may be typing or composing somewhere else.
    say(text,kind = "info") {
        clearTimeout(quiet);
        const target = kind === "error" ? alert : message;
        setText(target,text);
        if (kind === "error") alert.hidden = false;
        quiet = window.setTimeout(() => { setText(target,""); alert.hidden = true; },kind === "error" ? 12000 : 6000);
    },
    confirm,
};
const creating = () => import("../sessions/create");
const failed = (error: unknown) => app.say(error instanceof Error ? error.message : "화면을 불러오지 못했습니다.","error");
const newSession = (project: string, like?: Parameters<Awaited<ReturnType<typeof creating>>["createSession"]>[2]) => void creating().then(m => m.createSession(app,project,like)).catch(failed);
setPage({store,connection,terminal:{request:connection.request,image:connection.image,client:crypto.randomUUID(),ended:() => { /* `session.ended` updates the list */ }},newSession,open:id => openTool(id)});

const sidebar = createSidebar(store,{newProject:() => void creating().then(m => m.createProject(app)).catch(failed),newSession});
const usage = createUsage(app);
const title = h("strong",{class:"clip"}), place = h("small",{class:"clip"});
const tools: PanelEntry[] = [...panels.filter(p => p.entry === "session"),...workspacePanels];
const buttons = new Map(tools.map(t => [t.id,iconButton(t.id,t.title,() => openTool(t.id))]));
for (const [id,button] of buttons) button.dataset.tool = id;
const toolbar = h("nav",{class:"tools",ariaLabel:"세션 도구",hidden:true},...buttons.values(),iconButton("layout","배치 초기화",() => dock?.reset()));
const pageRoot = h("div",{class:"pages"}), dockRoot = h("div",{id:"docks",hidden:true}), welcome = h("div",{class:"empty",hidden:true});
const state = h("i",{class:"dot unknown"}), link = h("span",{class:"clip"},"연결하는 중");
const reload = h("button",{type:"button",class:"plain",hidden:true,onclick:() => location.reload()},"새 버전으로 새로고침");
document.body.append(sidebar.root,h("main",{},
    h("header",{},iconButton("menu","사이드바",() => document.body.classList.toggle("menu")),iconButton("sidebar","사이드바 접기",() => document.body.classList.toggle("compact")),title,place,toolbar),
    alert,h("div",{class:"content"},welcome,pageRoot,dockRoot)),
    h("footer",{},h("span",{class:"line clip"},state,link),reload,message,...usage.nodes));

/** Pages stay loaded after the first visit, hidden and silent. */
const pages = new Map<string,{root: HTMLElement; host: Host}>();
const settings: Pick<PanelEntry,"id" | "load"> = {id:"settings",load:() => import("./settings")};
let dock: Dock | undefined, loadingDock: Promise<void> | undefined, pending: string[] = [], visits = 0;
function openTool(id: string) {
    if ("page" in store.view()) return;
    if (dock) dock.open(id); else pending.push(id);
}
function loadDock() {
    loadingDock ??= import("./dock").then(module => {
        dock = module.mountDock(dockRoot,app,tools,id => { for (const [tool,button] of buttons) button.setAttribute("aria-pressed",String(tool === id)); });
        draw();
    }).catch(error => { loadingDock = undefined; failed(error); });
}
function draw() {
    const view = store.view(), isPage = "page" in view;
    const project = isPage ? undefined : store.project(view.project), session = isPage ? undefined : store.session(view.project,view.session);
    const entry = isPage ? view.page === "settings" ? {title:"계정 및 설정"} : panels.find(p => p.id === view.page && p.entry === "page") : undefined;
    const heading = isPage ? entry?.title ?? "" : session ? session.source === "external" ? runtimes[session.refs.runtime] : session.title : project?.name ?? "";
    setText(title,heading);
    setText(place,session && project ? project.name : "");
    document.title = "CCC" + (heading ? " · " + heading : "") + (session && sessionState(session).tone === "unknown" ? " · 미확인" : "");
    if (isPage && !entry) return store.show({page:"inbox"});
    const missing = !isPage && store.ready() && !project;
    welcome.hidden = isPage || !missing;
    if (missing) welcome.textContent = "이 프로젝트를 찾을 수 없습니다. 왼쪽 목록에서 선택하세요.";
    const usable = !isPage && !!project;
    toolbar.hidden = dockRoot.hidden = !usable;
    buttons.get("terminal")!.hidden = !session;
    pageRoot.hidden = !isPage;
    if (isPage && !pages.has(view.page)) {
        const root = h("div",{class:"page",data:{page:view.page}});
        pageRoot.append(root);
        pages.set(view.page,{root,host:createHost(view.page === "settings" ? settings : panels.find(p => p.id === view.page)!,root,app,{})});
    }
    for (const [id,{root,host}] of pages) {
        const shown = isPage && id === view.page;
        root.hidden = !shown;
        host.setVisible(shown && !document.hidden);
    }
    if (!usable) dock?.hide();
    else if (!dock) loadDock();
    else {
        dock.show(store.scope());
        // A choice in the side bar brings the session to the front, also when a file covered it.
        if (visits !== store.visits()) { visits = store.visits(); dock.open(sessionPanel.id); }
        for (const id of pending.splice(0)) dock.open(id);
    }
    usage.show(session?.project,session?.id,session?.refs.runtime);
}
store.on(draw);
document.addEventListener("visibilitychange",draw);
connection.onChange(({online,replaced,outdated}) => {
    state.className = "dot " + (online ? "running" : "failed");
    setText(link,online ? "연결됨" : "서버 연결 끊김 · 다시 연결하는 중");
    reload.hidden = !outdated;
    if (!online) return;
    if (!store.ready() || replaced) void store.load();
    if (replaced) app.say("CCC 서버에 다시 연결했습니다.");
});
document.addEventListener("keydown",event => {
    if (event.isComposing || (event.target as Element).closest?.(".term-screen,.cm-editor,dialog")) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); sidebar.find(); }
    if (event.key === "Escape") document.body.classList.remove("menu");
});
document.querySelector(".content")!.addEventListener("pointerdown",() => document.body.classList.remove("menu"));
window.addEventListener("beforeunload",event => { if (dock?.dirty() || [...pages.values()].some(p => p.host.dirty())) event.preventDefault(); });

draw();
await connection.start();
events.start();
await store.loadOptions().catch(() => undefined);
