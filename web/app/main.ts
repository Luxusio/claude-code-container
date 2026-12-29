import { attend } from "./attend";
import { createChange } from "./change";
import { tabClient } from "./client";
import { lookForLeft } from "./written";
import { openRows } from "./written-rows";
import { createConnection } from "./connection";
import { RequestError, type App, type PanelEntry, type Scope } from "./contract";
import { explain, placeOfNext, setBuild } from "./errors";
// One by one: the list of all parts would bring every part into the first view. The styles that all parts share come with the page.
import "../ui/atoms/atoms.css";
import "../ui/molecules/molecules.css";
import { button } from "../ui/atoms/button";
import { loading } from "../ui/molecules/empty";
import { icon } from "../ui/atoms/icon";
import { isTyping } from "../ui/organisms/draft";
import { leaveBoxes, leaveDialog } from "../ui/organisms/held";
import { notice } from "../ui/molecules/notice";
import { toast } from "../ui/organisms/toast";
import type { Dock, Toolbar, Usage } from "./screen";
import type { Switch } from "../home/switch";
import { h, iconButton, setText } from "./dom";
import { createEvents } from "./events";
import { createComputers } from "./computers";
import { createHost, type Host } from "./host";
import { isLetter, mac } from "./keys";
import { runtimes, sessionState } from "./labels";
import { load, setPage } from "./page";
import { placeOf } from "./where";
import { panels } from "./panels";
import { ask, prepare } from "./questions";
import { createSidebar } from "./sidebar";
import { firstPlace, remember, remembered } from "./last";
import { createStore, parse, type Session } from "./store";
import type { TaskRow } from "../tasks/words";
import { chooseTheme, startTheme, type Choice } from "./theme";
import { relations } from "./tree";
import { isWithin, joinAround, nameWithin } from "./within";
import { workspacePanels } from "./workspace";
import { setTip } from "../ui/atoms/tip";
import { isComposed } from "../ui/composing";
import { loadMenuBy } from "../ui/context";

startTheme();
// Order of life: connection, then events, then state, then panels. Each part only knows the earlier ones.
const client = await tabClient();
const {key = "",build = ""} = document.documentElement.dataset;
delete document.documentElement.dataset.key;
const findWritten = () => lookForLeft(client,() => openRows(key));
// Before any part of the page shows a place to write.
await findWritten();
window.addEventListener("focus",() => void findWritten());
setBuild(build);
const connection = createConnection({key,build});
const events = createEvents(connection);
/** What the page reads by itself fails again with every poll. That is told once, and taken back when all of it can be read. */
let closeLast: (() => void) | undefined, closeUnread: (() => void) | undefined;
const store = createStore(connection,events,error => {
    if (closeUnread || !connection.online()) return;
    closeLast = undefined;
    app.failed(error);
    closeUnread = closeLast;
});
store.on(() => {
    if (store.failing()) return;
    closeUnread?.();
    closeUnread = undefined;
});

const message = h("span",{id:"status",class:"clip"}), alert = h("div",{id:"alert",hidden:true});
message.setAttribute("role","status");
alert.setAttribute("role","alert");
/** What each of the two shows goes by its own clock. */
const quiet = new Map<HTMLElement,number>();
const app: App = {
    request:connection.request,
    change:change => changing(change),
    onEvents:events.on,
    open(panel,scope) {
        if (panel === "reload") return location.reload();
        if (panel === "install") return void load(() => import("../sessions/install")).then(({askInstall}) => askInstall(app,scope?.tool ?? ""),failed);
        if (panel === "settings" || isPage(panel) && !(scope?.session && tools.some(t => t.id === panel)) || isSetting(panel)) {
            if (scope) {
                pageScopes.set(panel,scope);
                pages.get(isSetting(panel) ? "settings" : panel)?.host.setScope(scope,true);
            }
            return store.show({page:panel});
        }
        const view = store.view(), here = "project" in view ? view : undefined;
        // A panel of the project the user already works in does not close the session.
        if (scope?.project && (scope.project !== here?.project || (scope.session && scope.session !== here.session)))
            store.show({project:scope.project,...(scope.session ? {session:scope.session} : {})});
        openTool(panel,scope);
    },
    select({project,session}: Scope) { if (project) store.show({project,...(session ? {session} : {})}); },
    failed(error,{again,check,about,why,scope} = {}) {
        const shown = explain(error,about,why);
        if (!shown) return;
        const {next} = shown;
        // The same failure does not pile up.
        const made: HTMLElement = notice(shown,{
            again:again && (() => { close(); return again(); }),
            check:check && (() => { close(); return check(); }),
            next:next && {label:next.label,run() {
                // The message can lie in a dialog, and the place where the user can do something is behind it.
                if (!leaveDialog(made)) return;
                close();
                app.open(next.panel,placeOfNext(next,scope));
            }},
        });
        const close = toast(made,{stay:true,key:shown.incident ?? shown.kind + shown.text});
        closeLast = close;
    },
    // Never moves the focus: the user may be typing or composing somewhere else.
    say(text,kind = "info") {
        const target = kind === "error" ? alert : message;
        clearTimeout(quiet.get(target));
        setText(target,text);
        if (kind === "error") alert.hidden = false;
        const time = kind === "error" ? 12000 : 6000;
        const fade = () => {
            // Nobody has seen it yet.
            if (document.hidden) return void quiet.set(target,window.setTimeout(fade,time));
            setText(target,"");
            if (target === alert) alert.hidden = true;
        };
        quiet.set(target,window.setTimeout(fade,time));
    },
    confirm(question) {
        return ask({...question,back:document.activeElement});
    },
    sessionName:(project,session) => store.session(project,session)?.title,
};
const changing = createChange({...app,send:connection.request,allow:async (send,refusal) => (await load(() => import("../automation/trust"))).askTrust(app,send,refusal),projectName:id => store.project(id)?.name,
    tell(content,key) { toast(notice(content),{stay:true,key}); }});
const isPage = (id: string) => panels.some(p => p.id === id && (p.entry === "page" || p.overview)), isSetting = (id: string) => panels.some(p => p.id === id && p.entry === "settings");
const creating = () => load(() => import("../sessions/create"));
const failed = (error: unknown) => app.failed(error);
/** Nobody handled it. An answer of the server keeps its kind, and without a server the footer says so. */
const unhandled = (error: unknown) => { if (!(error instanceof RequestError && error.code === "offline")) app.failed(error); };
window.addEventListener("unhandledrejection",event => unhandled(event.reason));
window.addEventListener("error",event => {
    // The browser only says that it draws the rest a moment later.
    if (!event.message.startsWith("ResizeObserver loop")) unhandled(event.error);
});
let making = false;
/** One dialog at a time. It may still be on its way when the user asks again. */
function create(run: (part: Awaited<ReturnType<typeof creating>>) => Promise<void>) {
    if (making) return;
    making = true;
    void creating().then(run).catch(failed).finally(() => { making = false; });
}
const newProject = (back?: Element | null) => create(m => m.createProject(app,back));
const newSession = (project?: string, like?: Session, back?: Element | null) => create(m => project ? m.createSession(app,project,like,back) : m.createLoose(app,back));
const computers = createComputers(app), inside = isWithin();
setPage({app,store,computers,connection,terminal:{request:connection.request,image:connection.image,client,ended:() => { /* `session.ended` updates the list */ }},newSession,open:id => openTool(id),failed});
loadMenuBy(load);

const sidebar = createSidebar(app,store,{newProject,newSession,
    newThere:computer => void load(() => import("../computers/frame")).then(m => m.newProjectThere(computer),failed)},inside ? undefined : computers);
/** The CCC around this page hears what the user looks at, and says what they chose in its side bar. */
const around = inside ? joinAround(message => {
    if (message.ccc === "show") { leaveBoxes(); store.show(parse("#" + message.at),true); }
    else if (message.ccc === "name") draw();
    else if (message.ccc === "lost") { lostAround = message.lost; drawLine(); }
    else if (message.ccc === "new-project") newProject();
    else if (message.ccc === "theme" && ["system","dark","light"].includes(message.choice)) chooseTheme(message.choice as Choice);
}) : undefined;
const setTitle = attend(app,store,sidebar.notices);
/** In a frame: the computer of this page, which the side bar around it does not always show. */
const whose = h("span",{class:"whose",hidden:true},icon("monitor"),h("span",{class:"clip"}));
const title = h("strong",{class:"clip"}), place = h("small",{class:"clip"});
const tools: PanelEntry[] = [...panels.filter(p => p.entry === "session"),...workspacePanels];
let toolbar: Toolbar | undefined, usage: Usage | undefined, homes: Switch | undefined, coming = false;
let task: ReturnType<typeof import("./screen").createTaskPlace> | undefined;
let showChanges: ((scope: Scope, visible: boolean) => void) | undefined;
let external: PanelEntry[] = [];
/** Plugins are on per project, so another project has other panels. */
let externalOf: string | undefined;
async function loadExternal() {
    const {project} = store.scope();
    externalOf = project;
    const found = await load(() => import("./screen")).then(m => m.pluginPanels(app,project));
    if (project !== externalOf) return;
    external = found;
    toolbar?.plugins(external);
    dock?.setEntries([...tools,...external]);
}
const pageRoot = h("div",{class:"pages"}), dockRoot = h("div",{id:"docks",hidden:true}),
    dockWait = h("div",{class:"dock-wait",hidden:true},loading("화면을 여는 중"));
const welcome = h("div",{class:"empty",hidden:true}), startRoot = h("div",{class:"page",hidden:true});
const state = h("i",{class:"dot unknown"}), link = h("span",{class:"clip"},"연결하는 중");
const reload = button("새 버전으로 새로고침",() => location.reload());
reload.hidden = true;
const gone = h("div",{hidden:true},"이 주소에서 CCC 서버를 찾을 수 없습니다. 서버가 꺼졌거나 다른 주소에서 실행 중일 수 있습니다. 터미널에서 ccc agent serve를 실행하면 현재 링크가 나옵니다. 저장하지 않은 편집은 이 페이지를 닫기 전에 복사해 두세요.");
gone.setAttribute("role","alert");
const header = h("header",{},iconButton("menu","사이드바",() => around ? around({ccc:"sidebar",over:true}) : document.body.classList.toggle("menu")),
    iconButton("sidebar","사이드바 접기",() => around ? around({ccc:"sidebar",over:false}) : document.body.classList.toggle("compact")),whose,title,place);
/** Only while there is something to say about it: everybody expects a page to be connected. */
const line = h("span",{class:"line clip"},state,link);
let lostAround = false;
const drawLine = () => { line.hidden = connection.online() || lostAround; };
const footer = h("footer",{},line,reload,message);
document.body.classList.toggle("within",inside);
document.body.append(...(inside ? [] : [sidebar.root]),h("main",{},header,
    h("div",{class:"alerts"},gone,alert),h("div",{class:"content"},welcome,startRoot,pageRoot,dockWait,dockRoot)),footer);

/** Pages stay loaded after the first visit, hidden and silent. */
const pageScopes = new Map<string,Scope>();
const pages = new Map<string,{root: HTMLElement; host: Host}>();
const settings: Pick<PanelEntry,"id" | "load"> = {id:"settings",load:() => import("./settings")};
let chosen = -1, dock: Dock | undefined, loadingDock: Promise<void> | undefined, pending: [id: string, scope?: Scope][] = [], visits = 0;
/** In a narrow window the side bar covers what the user has just chosen. */
const uncover = () => { document.body.classList.remove("menu"); };
function openTool(id: string, scope?: Scope) {
    if ("page" in store.view()) return;
    uncover();
    if (dock) dock.open(id,scope && {...store.scope(),...scope}); else pending.push([id,scope]);
}
function loadDock() {
    // Known before the saved arrangement is read. Without them the page works as usual.
    loadingDock ??= Promise.all([load(() => import("./screen")),loadExternal().catch(() => undefined)]).then(async ([screen]) => {
        const bar = toolbar ??= screen.createToolbar(tools,{open:id => openTool(id),reset:() => dock?.reset(),session() {
            const {project,session} = store.scope(), s = store.session(project,session);
            const p = store.project(project);
            return s ? screen.sessionMenu(app,s) : p && !session ? screen.projectMenu(app,p) : [];
        }});
        bar.plugins(external);
        bar.root.prepend(screen.createTalkToggle());
        header.append((task ??= screen.createTaskPlace(app)).root,bar.root);
        if (!usage) footer.append(...(usage = screen.createUsage(app)).nodes);
        const made = screen.mountDock(dockRoot,app,[...tools,...external],id => { bar.front(id); drawNews(); });
        // The saved arrangement comes before the first drawing. Without it the default is used.
        await made.restore().catch(() => app.say("저장한 화면 배치를 읽지 못해 기본 배치를 사용합니다."));
        dock = made;
        if (!inside) screen.followMarked(document.querySelector(".tree")!);
        void loadFinder().catch(() => undefined);
        showChanges = screen.watchChanges(app,bar.changes);
        draw();
    }).catch(error => { loadingDock = undefined; failed(error); });
}
const lists = {read:"이 프로젝트를 찾을 수 없습니다. 왼쪽 목록에서 선택하세요.",failed:"프로젝트 목록을 읽지 못했습니다. 자동으로 다시 읽습니다."};
/** Sessions that got a message from another session since the user last saw their messages. */
const news = new Set<string>();
function drawNews() {
    const {session} = store.scope();
    if (session && document.querySelector('.dock-panel[data-panel="messages"]')?.checkVisibility()) news.delete(session);
    toolbar?.news(!!session && news.has(session));
}
events.on(["message.changed"],list => {
    for (const e of list) if (e.session && e.data?.state === "queued" && e.data.from !== "operator") news.add(e.session);
    drawNews();
});

let attention = 0, started = false;
/** Without an address the page opens where the user was. The list of that project tells whether the session is still there. */
function openLast() {
    const last = remembered(), state = last.project ? store.listed(last.project) : "read";
    if (state === "loading" && store.project(last.project)) return;
    const found = firstPlace(last,store.projects(),id => state === "failed" && last.session ? [{id:last.session}] : store.sessions(id));
    // In place of the empty address, so that going back leaves the page instead of coming here again.
    if (found) location.replace("#p/" + [found.project,found.session].filter(Boolean).join("/"));
}
function drawStart(shown: boolean) {
    startRoot.hidden = !shown;
    if (shown === started) return;
    started = shown;
    if (!shown) return startRoot.replaceChildren();
    load(() => import("./start")).then(m => {
        if (started) m.mountStart(startRoot,app,{open:path => creating().then(c => c.openProject(app,path)),newSession:() => newSession()});
    }).catch(error => { started = false; failed(error); }); // the next drawing tries again
}
function draw() {
    const view = store.view(), choice = store.visits();
    if (chosen !== choice) uncover();
    chosen = choice;
    around?.({ccc:"shown",at:location.hash.slice(1)});
    document.body.classList.toggle("far","page" in view && view.computer !== undefined);
    const asked = "page" in view ? view.page : undefined;
    const known = store.known(), empty = known && store.projects().every(p => p.archived || p.loose && store.known(p.id) && !store.sessions(p.id).length), fresh = store.isFresh();
    // Nothing to do here yet, and no notice either: the start screen says more than an empty list.
    const starting = empty && asked === "home" && (!attention || fresh);
    const opening = fresh && !empty && asked === "home";
    drawStart(starting);
    if (opening && known) openLast();
    const page = starting || opening ? undefined : asked;
    const project = "project" in view ? store.project(view.project) : undefined, session = "project" in view ? store.session(view.project,view.session) : undefined;
    // All settings sections are one page.
    const shownPage = page !== undefined && isSetting(page) ? "settings" : page;
    const entry = shownPage === "settings" ? {title:"계정 및 설정"} : panels.find(p => p.id === shownPage && isPage(p.id));
    const other = "page" in view && view.computer ? computers.find(view.computer)?.name : undefined;
    const pageName = other ?? (starting ? "시작하기" : page !== undefined ? (page === "home" && store.home().title || entry?.title) ?? "" : undefined);
    const sessionName = session?.source === "external" ? runtimes[session.refs.runtime] : session?.title;
    const state = session && sessionState(session);
    const heading = pageName ?? sessionName ?? (project?.loose ? "최근" : project?.name) ?? "";
    setText(title,heading);
    whose.hidden = !nameWithin();
    setText(whose.lastElementChild!,nameWithin());
    const inHome = page === "home" || page === "tasks";
    title.hidden = inHome && !!homes;
    homes?.show(inHome);
    if (inHome && !homes && !coming) {
        coming = true;
        load(() => import("../home/switch")).then(m => { title.before((homes = m.mountSwitch(app)).root); draw(); }).catch(error => { coming = false; failed(error); });
    }
    const at = session && project ? placeOf(session,project) : {text:"",title:""};
    setText(place,at.text);
    setTip(place,at.title);
    setTitle("CCC" + (heading ? " · " + heading : "") + (state?.life === "unknown" ? " · " + state.label : ""));
    if (page !== undefined && !entry) return store.show({page:"home"},true);
    // Which folder a session works in is known only with its list, so its panels wait for it.
    const unread = !!project && "session" in view && store.listed(project.id) === "loading";
    const usable = !!project && !unread;
    welcome.hidden = page !== undefined || usable || starting;
    const reading = unread || opening && known || store.listed() === "loading", why = reading ? unread ? "세션 목록을 불러오는 중" : "프로젝트를 불러오는 중" : lists[store.listed() as "read" | "failed"];
    // The same words stay, so that the time they have been there counts.
    if (!welcome.hidden && welcome.textContent !== why) welcome.replaceChildren(reading ? loading(why) : why);
    dockRoot.hidden = !usable;
    dockWait.hidden = !usable || !!dock;
    if (toolbar) toolbar.root.hidden = !usable;
    toolbar?.session(!!session);
    task?.show(session,usable && !document.hidden);
    toolbar?.related(!!session && !!project && relations(store.sessions(project.id)).related(session));
    if (usable && "project" in view && (session || !view.session)) remember(view);
    pageRoot.hidden = page === undefined;
    if (shownPage !== undefined && !pages.has(shownPage)) {
        const root = h("div",{class:"page",data:{page:shownPage}});
        pageRoot.append(root);
        pages.set(shownPage,{root,host:createHost(shownPage === "settings" ? settings : panels.find(p => p.id === shownPage)!,root,app,pageScopes.get(page!) ?? {})});
    }
    for (const [id,{root,host}] of pages) {
        const shown = id === shownPage;
        root.hidden = !shown;
        if (shown) host.setScope(pageScopes.get(page!) ?? {});
        host.setVisible(shown && !document.hidden);
    }
    if (!usable) dock?.hide();
    else if (!dock) loadDock();
    else {
        const front = visits !== store.visits();
        visits = store.visits();
        dock.show(store.scope(),front);
        if (store.scope().project !== externalOf) void loadExternal().catch(() => undefined);
        for (const [id,scope] of pending.splice(0)) dock.open(id,scope && {...store.scope(),...scope});
    }
    showChanges?.(store.scope(),usable && !document.hidden);
    drawNews();
    usage?.show(session?.project,session?.id,session && Object.hasOwn(runtimes,session.refs.runtime) ? session.refs.runtime : undefined);
}
store.on(draw);
computers.on(draw);
/** Notices that wait for the user. The list itself belongs to the Inbox. */
const readAttention = () => void app.request("inboxList").then(answer => {
    attention = answer.attention;
    sidebar.attention(attention);
    draw();
}).catch(() => undefined);
/** An agent that cannot go on without an answer has ended its turn, so its session alone does not show it. */
const readWaiting = () => void app.request("taskList").then(({tasks}) => {
    sidebar.waiting(tasks.filter(t => t.shown.state === "attention" && t.shown.why !== "ended").map(t => t.project));
}).catch(() => undefined);
events.on(["inbox.changed"],readAttention);
events.on(["inbox.changed","task.changed","agent.activity","session.ended"],readWaiting);
events.on(["plugin.changed"],() => { if (dock) void loadExternal().catch(() => undefined); });
document.addEventListener("visibilitychange",draw);
connection.onChange(({online,replaced,outdated,missing}) => {
    drawLine();
    state.className = "dot failed";
    setText(link,"서버 연결 끊김 · 다시 연결하는 중");
    // Panels that show something of the server dim it by this.
    document.documentElement.toggleAttribute("data-offline",!online);
    gone.hidden = !missing || inside;
    reload.hidden = !outdated;
    if (!online) return;
    if (!dock) draw(); // it could not be loaded without the server
    if (!store.ready() || replaced) { void store.load(); void store.loadOptions().catch(() => undefined); readAttention(); readWaiting(); if (!inside) void computers.read(); }
    if (replaced && !inside) app.say("CCC 서버에 다시 연결했습니다.");
});
type Finder = typeof import("./commands");
let finder: Finder | undefined;
/** Not part of the first screen, but there before the user can work in a session. */
const loadFinder = () => load(() => import("./commands")).then(m => finder = m);
document.addEventListener("keydown",event => {
    if (document.querySelector("dialog[open]")) return;
    const typing = (event.target as Element).closest?.(".term-screen,.cm-editor,.live-keys");
    // Shells, editors and an app on the live screen use Ctrl+K themselves. The command key is free there too. Without one, Ctrl+Shift+P opens the list from everywhere.
    if (!event.altKey && (event.shiftKey ? !mac && event.ctrlKey && isLetter(event,"p") : (event.metaKey || event.ctrlKey && !typing) && isLetter(event,"k"))) {
        event.preventDefault();
        event.stopPropagation();
        const back = document.activeElement;
        // What is typed before the list is there must not reach a terminal. This also completes an open syllable, which stays there.
        if (back instanceof HTMLElement) back.blur();
        const inSession = !!toolbar && !toolbar.root.hidden, offered = tools.filter(t => toolbar?.offers(t.id));
        const open = (m: Finder) => m.openCommands([...m.sessionCommands(store,(project,back) => newSession(project,undefined,back)),
            ...m.computerCommands(computers.all(),store),
            ...m.pageCommands(store,{...(inSession ? {tools:offered,external} : {tools:[],external:[]}),openTool,newProject})],sidebar.talks(),back);
        // At once if it can be. Then the first letters are not lost.
        if (finder) open(finder); else loadFinder().then(open).catch(failed);
    }
    if (event.key === "Escape" && !typing && !isComposed(event)) uncover();
},true);
document.querySelector(".content")!.addEventListener("pointerdown",uncover);
// A file that is let go where nothing takes it would be opened by the browser, in a new tab or in place of this page. The code editor takes one.
document.addEventListener("dragover",event => {
    if (event.defaultPrevented || (event.target as Element).closest?.(".cm-editor") || !event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "none";
});
document.addEventListener("drop",event => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); });
window.addEventListener("beforeunload",event => { if (isTyping() || dock?.dirty() || [...pages.values()].some(p => p.host.dirty())) event.preventDefault(); });

draw();
await connection.start();
events.start();
around?.({ccc:"ready"});
// What answers the user comes with their first move, or by itself soon after the first screen. So a click opens its question at once,
// also when the server is away by then. The texts for refusals come along: after an update the server has them under another name.
const first = new AbortController(), ready = () => {
    first.abort();
    clearTimeout(soon);
    void prepare().catch(() => undefined);
    void load(() => import("./messages")).catch(() => undefined); // the first refusal tries again
}, soon = setTimeout(ready,2000);
for (const type of ["pointermove","pointerdown","keydown"]) window.addEventListener(type,ready,{capture:true,passive:true,signal:first.signal});
