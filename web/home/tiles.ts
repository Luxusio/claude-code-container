import "../ui/tokens/work-tokens.css";
import "./tiles.css";
import "./icons";
import { addWidget, updateWidget, type DashboardDocument, type WidgetEntry } from "../../src/dashboard/domain/index.js";
import { RequestError, type App, type Panel, type PanelEntry, type PanelModule, type Send } from "../app/contract";
import { appletKind, appletOf, applets as readApplets, createSave, forgetApplet, knownApplet, shownApplets, widgetType, type Applet } from "../applet/model";
import type { Making } from "../applet/make";
import { keepPut } from "../app/dom";
import { createHost, type Host } from "../app/host";
import { load } from "../app/page";
import { createReading } from "../app/reading";
import { mountAssistant } from "../assistant/panel";
import type { Catalog } from "../dashboard/widgets";
import { issuesConnected } from "../integrations/model";
import { button, iconButton } from "../ui/atoms/button";
import { icon } from "../ui/atoms/icon";
import { h } from "../ui/element";
import type { MenuItem } from "../ui/molecules/menu";
import { glide } from "../ui/motion";
import { homes as shared } from "./homes";
import { fitting, partKinds, standard, widgetKind, type Kind } from "./kinds";
import { hiddenTiles, settingsOf, tilesOf, widgetOf, widgetTile, withoutTile, withTiles, type Figure, type Size, type Tell } from "./order";
import { mount as mountPlan } from "./plan";
import { ring } from "./ring";
import { mount as mountReviews } from "./reviews";
import { mount as mountTodo } from "./todo";
import { mountWork } from "./work";
import { bare } from "../ui/atoms/bare";
import { restFocus } from "../ui/atoms/rest";
import { lateDrawing, lateKeyOf } from "../ui/organisms/late";

type Mount = (root: HTMLElement, app: App, scope: Parameters<PanelModule["mount"]>[2], tell: Tell) => Panel;
/** One tile on screen. `key` says what it was made from, so it is made anew only when that changed. */
export interface Shown { id: string; key: string; home?: string; title: string; kind: Kind; entry?: WidgetEntry; element: HTMLElement; host: Host; size: Size;
    /** Makes it anew, because what it shows was changed somewhere else. That waits for what the user types or presses in it. */
    renew(): void }
const drawing = () => import("../dashboard/live");
const placed = {small:[1,1],medium:[2,1],large:[2,2]} as const;

/** 홈: the place to write to the main agent, and below it the tiles that the user chose. A tile is used where it stands, and a small one
 *  opens in place. Each reads for itself, so one that fails leaves the others. */
export const mount: PanelModule["mount"] = (root, app, scope) => {
    const homes = shared(), reading = createReading(app), problem = h("div");
    /** Sessions that a tile already shows with what they work on. */
    const covered = new Map<string,Set<string>>(), all = () => new Set([...covered.values()].flatMap(s => [...s]));
    const tiles = new Map<string,Shown>();
    let applets: Applet[] = [];
    const appletFor = (entry: WidgetEntry) => { const id = appletOf(entry); return applets.find(a => a.id === id) ?? knownApplet(id); };
    let catalog: Catalog | undefined, talking = false, visible = false, disposed = false, inRenew = false, opened = "", draft: DashboardDocument | undefined, looked = "";
    let editingAbort: AbortController | undefined;
    const closed = new AbortController();
    /** The user wants to arrange a page that is still being read. */
    let asked = false;
    let assistant: ReturnType<typeof mountAssistant> | undefined;
    const talk = h("section",{class:"tiles-talk",data:{part:"assistant"}}), board = h("div",{class:"tiles-board"});
    const page = h("div",{class:"tiles"},problem,talk,board);
    root.replaceChildren(page);
    const talkHost = createHost({id:"home-assistant",load:async () => ({mount(root,app) {
        assistant = mountAssistant(root,app,{open() { turn(true); root.querySelector<HTMLTextAreaElement>(".talk-write textarea")?.focus(); },back() { turn(false); }});
        assistant.setAside(!talking,true);
        return assistant;
    }})},talk,app,scope);
    function turn(on: boolean) {
        talking = on;
        assistant?.setAside(!on,true);
        draw();
    }

    const own = () => { const home = homes.current(); return home?.builtin ? undefined : home?.doc; };
    const current = () => draft ?? own();
    function cover(by: string, sessions: string[]) {
        const before = covered.get(by) ?? new Set();
        if (sessions.length === before.size && sessions.every(s => before.has(s))) return;
        covered.set(by,new Set(sessions));
        if (!disposed) for (const id of ["notices","work"]) tiles.get(id)?.host.setScope(scope,true);
    }
    async function runChunk<T>(part: () => Promise<T>, act: (mod: T) => unknown) {
        try { const mod = await load(part); if (!disposed) await act(mod); }
        catch (error) { if (!disposed) app.failed(error); }
    }
    const invite = () => h("div",{class:"tile-invite"},h("p",{},"Jira, GitHub, GitLab의 할 일을 버튼 하나로 시작합니다."),
        button("목록 만들기",() => runChunk(() => import("../boards/form"),({editBoard}) => editBoard(app,undefined,undefined,closed.signal)),{data:{key:"make-board"}}));
    const parts: Record<string,() => Promise<Mount>> = {
        async notices() {
            const {mountNotices} = await import("../inbox/panel");
            return (root,app,_scope,tell) => mountNotices(root,app,{
                sessions:true,
                count:(number,_sessions,_visible,shown) => tell(shown ? {value:String(number),caption:"확인할 일"} : undefined),
                // The conversation asks this itself, and a list its own issues.
                shows:n => homes.shows(n.project) && !(n.feature === "assistant" && talking) && !(n.session && covers("widget:").has(n.session)),
                names:n => n.feature === "assistant" ? {title:"메인 에이전트",detail:""} : undefined,
                key:() => JSON.stringify([homes.key(),talking,[...covers("widget:")]]),
            });
        },
        work:async () => (root,app,_scope,tell) => mountWork(root,app,all,tell),
        plan:async () => (root,app,_scope,tell) => mountPlan(root,app,tell),
        todo:async () => (root,app,_scope,tell) => mountTodo(root,app,tell),
        reviews:async () => (root,app,_scope,tell) => mountReviews(root,app,sessions => cover("reviews",sessions),tell),
        issues:async () => root => { root.replaceChildren(invite()); return {setVisible() {},dispose() { root.replaceChildren(); }}; },
    };
    const covers = (start: string) => new Set([...covered].filter(([by]) => by.startsWith(start)).flatMap(([,s]) => [...s]));
    async function configureWidget(entry: WidgetEntry, home: string | undefined) {
        let askWidget: typeof import("../dashboard/widget-form").askWidget;
        let applyWidgetChange: typeof import("../dashboard/widget-form").applyWidgetChange;
        try { ({askWidget,applyWidgetChange} = await load(() => import("../dashboard/widget-form"))); }
        catch (error) { if (!disposed) app.failed(error); return; }
        if (disposed || !catalog) return;
        const next = await askWidget(entry,catalog,home ?? "",{inHome:true,signal:closed.signal});
        if (!next || disposed) return;
        const missing = () => new RequestError("not-found","이 위젯은 그 사이 삭제되었습니다.",undefined,{kind:"state"});
        if (draft) {
            if (!draft.widgets.some(w => w.id === entry.id)) { app.failed(missing()); return; }
            draft = applyWidgetChange(draft,entry.id,next);
            draw();
            return;
        }
        try {
            await app.change({about:"위젯",done:() => "저장했습니다.",run:send => homes.save(send,doc => {
                if (!doc.widgets.some(w => w.id === entry.id)) throw missing();
                return applyWidgetChange(doc,entry.id,next);
            },home)});
        } catch (error) { if (!disposed) app.failed(error); }
    }
    const widget = (entry: WidgetEntry, known: Catalog, home: string | undefined) => async (): Promise<Mount> => {
        if (entry.type === "ccc.issues") {
            const {mountStage} = await import("../boards/stage"), id = widgetTile(entry.id);
            return (root,app,_scope,tell) => mountStage(root,app,entry,known,{home,projects:() => catalog?.projects ?? [],covers:sessions => cover(id,sessions),
                // A small tile has room for one thing, and what waits for the user is only asked here.
                counts:(open,asked) => tell(asked ? {value:String(asked),caption:"확인할 일"} : open === undefined ? undefined : {value:String(open),caption:"시작할 이슈"})});
        }
        if (entry.type === widgetType) return appletIn(entry,home);
        const {mountWidget} = await drawing();
        return (root,app,scope,tell) => mountWidget(root,app,entry,known,scope,false,home,tell,() => void configureWidget(entry,home));
    };

    /** An app, one that is still being designed, or the place of one that is gone. */
    async function appletIn(entry: WidgetEntry, home: string | undefined): Promise<Mount> {
        const id = widgetTile(entry.id), applet = appletFor(entry), {making} = (entry.settings ?? {}) as {making?: Making};
        const without = (doc: DashboardDocument) => withoutTile(doc,tilesOf(doc,partsOf(doc),sizeOf),id);
        async function take() { try { await app.change({about:"홈",done:() => undefined,run:send => homes.save(send,without,home)}); } catch (error) { if (!disposed) app.failed(error); } if (!disposed) draw(); }
        const replace = (send: Send, settings: object) => homes.save(send,doc => {
            if (!doc.widgets.some(w => w.id === entry.id)) throw new RequestError("not-found","이 위젯은 그 사이 삭제되었습니다.",undefined,{kind:"state"});
            return updateWidget(doc,entry.id,{settings});
        },home);
        if (!applet && making) {
            const {mountMaking} = await import("../applet/make");
            return (root,app) => mountMaking(root,app,making,{replace,remove:take});
        }
        if (!applet) return root => { root.replaceChildren(h("div",{class:"tile-invite"},h("p",{},"삭제된 앱입니다."),button("위젯 빼기",take))); return {setVisible() {},dispose() { root.replaceChildren(); }}; };
        let current = applet;
        const ended = new AbortController(), tileSignal = AbortSignal.any([closed.signal,ended.signal]);
        const {mountApplet} = await import("../applet/widget");
        const cleared = (doc: DashboardDocument) => doc.widgets.filter(w => w.type === widgetType && appletOf(w) === current.id)
            .reduce((left,w) => withoutTile(left,tilesOf(left,partsOf(left),sizeOf),widgetTile(w.id)),doc);
        async function remove() {
            if (!await app.confirm({title:"앱을 삭제할까요?",text:"‘" + current.name + "’ 앱을 모든 홈에서 삭제합니다. 되돌릴 수 없습니다. 홈에서만 빼려면 홈 편집에서 빼세요.",action:"삭제",danger:true,signal:tileSignal}) || tileSignal.aborted) return;
            try {
                await app.change({
                    about:"앱 ‘" + current.name + "’",
                    done:() => "삭제했습니다.",
                    async run(send) {
                        await send("appletRemove",{id:current.id});
                        forgetApplet(current.id);
                        applets = applets.filter(a => a.id !== current.id);
                        const targets = homes.all().filter(h => shownApplets(h.doc).has(current.id)).map(h => h.id);
                        const errors: unknown[] = [];
                        for (const homeId of targets) {
                            try { await homes.save(send,cleared,homeId); }
                            catch (error) {
                                if (error instanceof RequestError && error.code === "not-found") continue;
                                errors.push(error);
                            }
                        }
                        if (errors.length) throw errors[0];
                    },
                });
            } catch (error) { if (!disposed) app.failed(error); }
            if (!disposed) draw();
        }
        const edit = () => runChunk(() => import("../applet/edit"),({editApplet}) => {
            if (tileSignal.aborted) return;
            const latest = appletFor(entry);
            if (latest && latest.revision > current.revision) current = latest;
            const {name,icon,action,project,runtime,work,inputs,id,revision} = current, saving = createSave({id,revision});
            return editApplet(app,{name,icon,...(action ? {action} : {}),project,runtime,work,inputs},{title:"앱 설정",about:id,action:"저장",open:true,signal:tileSignal,
                save:draft => app.change({about:"앱 ‘" + draft.name + "’",done:() => "저장했습니다.",async run(send) {
                    const saved = await saving(send,draft);
                    const {action:_oldAction,...base} = current;
                    current = {...base,...draft,...saved,enabled:saved.enabled ?? current.enabled};
                }})});
        });
        return (root,app,_scope,tell) => {
            const mounted = mountApplet(root,app,current,{open:() => open(id),covers:sessions => cover(id,sessions),edit:() => void edit(),remove:() => void remove(),tell});
            return {...mounted,dispose() { ended.abort(); mounted.dispose(); }};
        };
    }

    function make(id: string, key: string, kind: Kind, get: () => Promise<Mount>, entry?: WidgetEntry, home?: string): Shown {
        const place = h("div",{class:"tile-body"}), figure = h("div",{class:"tile-figure"});
        const own = partKinds[id] && id !== "issues" || entry?.type === "ccc.issues" || entry?.type === widgetType;
        const element = h("section",{class:"tile",data:{part:id},attrs:{"aria-label":kind.title}},h("span",{class:"tile-icon",data:{tint:kind.tint}},icon(kind.icon)),
            // These have a heading of their own, with what can be done there.
            !own && h("header",{},h("h2",{},kind.title)),id === "notices" && h("header",{},h("h2",{},kind.title)),place,figure,
            bare({class:"tile-open",ariaLabel:kind.title + " 펼치기",data:{key:"open"},onclick:() => open(id)}));
        const close = iconButton("close","접기",() => open(""),{data:{key:"close"}});
        close.classList.add("tile-close");
        element.append(close);
        let told = "";
        const tell = (now: Figure | undefined) => {
            const next = JSON.stringify(now);
            if (next === told) return;
            told = next;
            element.toggleAttribute("data-said",!!now);
            figure.replaceChildren(...(!now ? [] : now.part === undefined ? [h("b",{},now.value),h("span",{},now.caption)] : [ring(now.part,{value:now.value}),h("span",{},now.caption)]));
        };
        const load: PanelEntry["load"] = async () => { const mount = await get(); return {mount:(root,app,scope) => mount(root,app,scope,tell)}; };
        let waitingPrompt: Element | undefined;
        const late = lateDrawing(element,() => {
            if (disposed) return;
            const openPrompt = document.querySelector("dialog[open]");
            if (openPrompt) {
                if (waitingPrompt !== openPrompt) {
                    waitingPrompt = openPrompt;
                    openPrompt.addEventListener("close",() => { if (waitingPrompt === openPrompt) waitingPrompt = undefined; late.late(); },{once:true});
                }
                return;
            }
            draw(id);
        });
        return {id,key,home,title:kind.title,kind,element,size:kind.size,renew:late.late,...(entry ? {entry} : {}),host:createHost({id:"home-" + id,load},place,app,scope)};
    }
    function open(id: string) {
        const before = opened;
        glide([...tiles.values()].map(t => t.element),() => {
            opened = id;
            draw();
            // Before it begins to move, because then it is still seen in its old place.
            if (id) tiles.get(id)?.element.scrollIntoView({block:"nearest",behavior:"smooth"});
        });
        const tile = tiles.get(id || before)?.element;
        // An app has a button of its own that opens it.
        const target = [...tile?.querySelectorAll<HTMLElement>(id ? ".tile-close" : ".tile-open,[data-expand]") ?? []].find(e => e.checkVisibility());
        if (target) target.focus({preventScroll:true});
        else if (tile?.isConnected) restFocus(tile);
    }
    /** The way to the first list of issues ends where there is one. */
    const partsOf = (doc: DashboardDocument | undefined) => standard.filter(t => t.id !== "issues" || !doc?.widgets.some(w => w.type === "ccc.issues"));
    /** How large a widget is if the user did not say. */
    const sizeOf = (type: string) => widgetKind(type).size;
    /** What stands on the board now. A widget waits for the list of what there is. */
    function wanted() {
        const doc = current();
        return tilesOf(doc,partsOf(doc),sizeOf).filter(t => partKinds[t.id] || catalog);
    }
    function kindOf(entry: WidgetEntry): Kind {
        const applet = entry.type === widgetType && appletFor(entry);
        if (applet) return appletKind(applet);
        const title = typeof entry.title === "string" && entry.title || catalog?.widgets.find(w => w.id === entry.type)?.title || "위젯";
        return {...widgetKind(entry.type),title};
    }
    /** What was given last changes with every run, and the tile knows it already. */
    const plain = (applet: Applet | undefined) => applet && {...applet,values:undefined};
    /** A tile that was made anew gets the focus back that the former one had, once it is there and nothing else has it: the same control, or else the tile. */
    function back({element,host}: Shown, key: string | undefined) {
        void host.ready.then(() => {
            if (!element.isConnected || document.activeElement !== document.body) return;
            const same = key === undefined ? undefined : [...element.querySelectorAll<HTMLElement>("[data-key]")].find(e => e.dataset.key === key && e.checkVisibility() && !e.closest("[inert]"));
            if (same) same.focus({preventScroll:true}); else restFocus(element);
        });
    }
    /** What the user types or scrolls in a tile survives, because the tile only moves. `changed`: something was changed elsewhere, so a tile
     *  that has to be made anew decides itself when, and only the one with this ID is due. */
    function draw(changed?: string) {
        if (disposed) return;
        const doc = current(), list = wanted(), ids = new Set(list.map(t => t.id)), place = [...board.children].findIndex(e => e.contains(document.activeElement));
        const homeId = draft ? draft.id : homes.current()?.id, toRenew: Shown[] = [];
        let restored = false;
        if (!ids.has(opened) || draft) opened = "";
        for (const [i,{id,size}] of list.entries()) {
            const entry = doc?.widgets.find(w => w.id === widgetOf(id)), kind = entry ? kindOf(entry) : partKinds[id];
            const info = entry && catalog!.widgets.find(w => w.id === entry.type);
            const projectsKey = entry && entry.type !== widgetType
                ? (info && "query" in info.source && info.source.query === "graph"
                    ? catalog!.projects
                    : typeof entry.project === "string"
                        ? catalog!.projects.some(p => p.id === entry.project)
                        : info && "view" in info.source
                            ? (catalog!.projects.length === 1 ? catalog!.projects[0].id : catalog!.projects.length > 0)
                            : false)
                : false;
            const autoKey = entry && typeof entry.automationId === "string"
                ? (catalog!.automations.find(a => a.id === entry.automationId) ?? catalog!.automations.length > 0)
                : false;
            const key = entry ? JSON.stringify([homeId,{...entry,rect:0},info,autoKey,projectsKey,entry.type === widgetType && plain(appletFor(entry))]) : "";
            let tile = tiles.get(id);
            let focused = false, at: string | undefined;
            if (tile && tile.key !== key && changed !== undefined && changed !== id && tile.home === homeId) {
                if (!inRenew) toRenew.push(tile);
            }
            else if (tile && tile.key !== key) {
                const {activeElement} = document;
                if (focused = tile.element.contains(activeElement)) at = lateKeyOf(tile.element,activeElement);
                remove(tile);
                tile = undefined;
            }
            if (!tile) tiles.set(id,tile = make(id,key,kind,entry ? widget(entry,catalog!,homeId) : parts[id],entry,homeId));
            if (focused) { restored = true; back(tile,at); }
            tile.size = fitting(size,kind);
            tile.element.dataset.size = opened === id ? "large" : tile.size;
            tile.element.toggleAttribute("data-open",opened === id);
            if (board.children[i] !== tile.element) keepPut(board,tile.element,board.children[i] ?? null);
        }
        for (const tile of [...tiles.values()]) if (!ids.has(tile.id)) remove(tile);
        // The tile that took the place of one that is gone gets the focus, but none of its buttons.
        const next = !restored && place >= 0 && document.activeElement === document.body ? list[Math.min(place,list.length - 1)] : undefined;
        if (next) back(tiles.get(next.id)!,undefined);
        else if (!restored && place >= 0 && document.activeElement === document.body) restFocus(page);
        const inTalk = !!document.activeElement && talk.contains(document.activeElement);
        talk.hidden = settingsOf(doc).hidden.includes("assistant") && !talking;
        board.hidden = talking;
        if (inTalk && talk.hidden && (!document.activeElement || document.activeElement === document.body || !talk.checkVisibility())) {
            const first = list[0] && tiles.get(list[0].id)?.element;
            restFocus(first && first.checkVisibility() ? first : page);
        }
        page.toggleAttribute("data-talking",talking);
        show();
        const now = JSON.stringify([homes.key(),talking]);
        if (now !== looked) {
            looked = now;
            for (const {host} of tiles.values()) host.setScope(scope,true);
        }
        if (toRenew.length) {
            inRenew = true;
            try { for (const t of toRenew) if (tiles.get(t.id) === t) t.renew(); }
            finally { inRenew = false; }
        }
    }
    function remove(tile: Shown) {
        tiles.delete(tile.id);
        tile.host.dispose();
        tile.element.remove();
        cover(tile.id,[]);
    }
    function show() {
        talkHost.setVisible(visible && !talk.hidden);
        for (const {host} of tiles.values()) host.setVisible(visible && !talking);
    }
    const reader = reading.reader({of:() => homes.key(),place:problem,waiting:"",events:["dashboard.changed","project.changed","automation.rules","plugin.changed","integration.changed","applet.changed"],
        async read(_all,signal) {
            const [catalog,applets] = await Promise.all([app.request<Catalog>("dashboardCatalog",{},signal),readApplets(app,signal),homes.load(signal)]);
            const issues = catalog.widgets.find(w => w.id === "ccc.issues");
            if (issues?.available) issues.available = await issuesConnected(app,signal);
            return {catalog,applets,doc:own()};
        },
        draw(now) { if (now) { ({catalog,applets} = now); draw(""); if (asked) void edit(); } }});

    /** Another tile. While the user arranges the page it waits with everything else for 완료. */
    async function put(change: (doc: DashboardDocument) => DashboardDocument, id: (doc: DashboardDocument) => string) {
        turn(false);
        let shown = "";
        const made = (doc: DashboardDocument) => { const next = change(doc); shown = id(next); return next; };
        if (draft) { draft = made(draft); draw(); }
        else {
            try { await app.change({about:"홈",done:() => "추가했습니다.",run:send => homes.save(send,made)}); }
            catch (error) { return app.failed(error); }
            draw();
        }
        const element = tiles.get(shown)?.element;
        element?.scrollIntoView({block:"nearest",behavior:"smooth"});
        element?.classList.add("tile-new");
        element?.addEventListener("animationend",() => element.classList.remove("tile-new"),{once:true});
    }
    /** At the end, with everything else as it stands. */
    const last = (doc: DashboardDocument, id: string, size: Size) =>
        withTiles(doc,[...tilesOf(doc,partsOf(doc),type => widgetKind(type).size).filter(t => t.id !== id),{id,size}]);
    function additions(): MenuItem[] {
        const doc = current(), hidden = hiddenTiles(doc), hasList = doc?.widgets.some(w => w.type === "ccc.issues");
        const back = hidden.flatMap((id): MenuItem[] => {
            if (id === "assistant") return [{label:"메인 에이전트",icon:"messages",run:() => put(d => ({...d,home:{...d.home as object | undefined,hidden:settingsOf(d).hidden.filter(h => h !== id)}}),() => id)}];
            const entry = doc?.widgets.find(w => w.id === widgetOf(id)), kind = entry ? kindOf(entry) : id === "issues" ? undefined : partKinds[id];
            return kind ? [{label:kind.title,icon:kind.icon,run:() => put(d => last(d,id,kind.size),() => id)}] : [];
        });
        const offered = (catalog?.widgets ?? []).filter(w => w.available && !(w.id === "ccc.issues" && draft)), one = !hasList && !draft && !offered.some(w => w.id === "ccc.issues");
        const kept = applets.filter(a => !shownApplets(doc).has(a.id) && homes.shows(a.project));
        const make = () => runChunk(() => import("../applet/make"),async ({makeApplet}) => { turn(false); await makeApplet(app,"",closed.signal); if (!disposed) draw(); });
        const again = (a: Applet) => put(d => { const next = addWidget(d,widgetType,[6,3]), id = next.widgets.at(-1)!.id; return last(updateWidget(next,id,{settings:{applet:a.id}}),widgetTile(id),"medium"); },d => widgetTile(d.widgets.at(-1)!.id));
        return [...(draft ? [] : [{label:"앱 만들기",icon:"spark",data:{action:"make-applet"},run:make}]),...kept.map((a): MenuItem => ({label:a.name,icon:a.icon,data:{applet:a.id},run:() => again(a)})),...back,...(one ? [{label:"이슈",icon:"issues",run:() => runChunk(() => import("../boards/form"),({editBoard}) => editBoard(app,undefined,undefined,closed.signal))}] : []),
            ...offered.map((w): MenuItem => ({label:w.title,icon:widgetKind(w.id).icon,data:{widget:w.id},async run() {
                if (w.id === "ccc.issues") return runChunk(() => import("../boards/form"),({editBoard}) => editBoard(app,undefined,undefined,closed.signal));
                const newest = (doc: DashboardDocument) => widgetTile(doc.widgets.at(-1)!.id);
                const pin = "view" in w.source && catalog!.projects.length === 1 ? {project:catalog!.projects[0].id} : undefined;
                await put(doc => {
                    let next = addWidget(doc,w.id,[...placed[widgetKind(w.id).size]].map(n => n * 3) as [number, number]);
                    const id = next.widgets.at(-1)!.id;
                    if (pin) next = updateWidget(next,id,pin);
                    return last(next,widgetTile(id),widgetKind(w.id).size);
                },newest);
            }}))];
    }
    let shownHome = homes.current()?.id;
    const stop = homes.on(() => {
        const switched = homes.current()?.id !== shownHome;
        if (switched && !draft) { talking = false; assistant?.setAside(true,true); opened = ""; }
        shownHome = homes.current()?.id;
        draw(switched && !draft ? undefined : "");
    });
    async function edit() {
        if (draft || disposed || editingAbort) return;
        if (!catalog) { asked = true; return; }
        asked = false;
        const abort = editingAbort = new AbortController();
        homes.lock(true,abort);
        turn(false);
        talk.inert = true;
        try {
            const {editTiles} = await load(() => import("./arrange"));
            if (disposed || abort.signal.aborted) return;
            const chosen = homes.current()!;
            // The standard widgets repeat what the page shows anyway, so an own page begins without them.
            draft = chosen.builtin ? {...chosen.doc,title:"내 홈",widgets:[]} : chosen.doc;
            draw();
            await editTiles({app,page,board,chosen,catalog:() => catalog!,signal:abort.signal,tiles:() => wanted().map(t => tiles.get(t.id)!),doc:() => draft!,change(next) { draft = next; draw(); }});
        } catch (error) { if (!disposed) app.failed(error); }
        finally {
            if (editingAbort === abort) editingAbort = undefined;
            draft = undefined;
            talk.inert = false;
            homes.lock(false,abort);
            if (!disposed) draw();
        }
    }
    page.addEventListener("keydown",event => {
        if (event.key === "Escape" && opened && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229
            && !document.querySelector('[popover]:not([popover=manual]):popover-open')) open("");
    });
    homes.editor(() => void edit());
    homes.offer(additions);
    draw();
    const panel = reading.panel({
        setVisible(next) { visible = next; show(); },
        dirty:() => page.dataset.changed === "true" || talkHost.dirty() || [...tiles.values()].some(({host}) => host.dirty()),
        dispose() {
            disposed = true;
            visible = false;
            if (editingAbort) homes.lock(false,editingAbort);
            editingAbort?.abort();
            closed.abort();
            stop();
            homes.editor(undefined);
            homes.offer(undefined);
            talkHost.dispose();
            for (const tile of [...tiles.values()]) remove(tile);
            root.replaceChildren();
        },
    });
    return {...panel,ready:panel.ready!.then(() => Promise.all([talkHost.ready,...[...tiles.values()].map(t => t.host.ready)])),
        setScope(next) { scope = next; panel.setScope(next); talkHost.setScope(next); for (const {host} of tiles.values()) host.setScope(next); }};
};
