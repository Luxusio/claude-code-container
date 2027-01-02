import { folderName, h, icon, iconButton, keepFocus } from "./dom";
import "./activity.css";
import type { App } from "./contract";
import type { Computer, Computers } from "./computers";
import { homeOf, keyOf, placeOfCheckout } from "./family";
import { shortcut } from "./keys";
import { sessionWords } from "../../src/agent/domain/index.js";
import { found } from "./labels";
import { createLooked } from "./looked";
import { panels } from "./panels";
import { holds } from "./search";
import type { Project, Session, Store } from "./store";
import { put as isPut, relations, waits as waiting, workShown, type Row } from "./tree";
import { renameSession } from "../sessions/name";
import { createTalks, foldLine, keepOrder, olderWords } from "../sessions/talks";
import { skeleton } from "../ui/molecules/empty";
import { contextMenu } from "../ui/context";
import { load } from "./page";
import { orphansRow, sessionRow as drawRow, tellTimes } from "../sessions/parts/session";
import { setTip } from "../ui/atoms/tip";
import { input } from "../ui/atoms/input";
import { bare } from "../ui/atoms/bare";

/** The first view does without it. */
const menus = () => load(() => import("../sessions/menu"));
const nothing = {read:"＋ 버튼으로 첫 프로젝트를 만드세요.",failed:"프로젝트 목록을 읽지 못했습니다. 자동으로 다시 읽습니다."};

export function createSidebar(app: App, store: Store, actions: {newProject(back: Element): void; newSession(project?: string): void; newThere(computer: string): void}, computers?: Computers) {
    const search = input({bare:true,type:"search",placeholder:"프로젝트 · 스레드 검색",label:"검색",oninput:() => draw()});
    const pages = panels.filter(p => p.entry === "page" && !p.within && !p.hidden)
        .map(p => bare({data:{key:"v:" + p.id},onclick:() => store.show({page:p.id})},icon(p.id),h("span",{class:"clip"},p.title)));
    const badge = h("span",{class:"count",hidden:true});
    pages.find(b => b.dataset.key === "v:home")?.append(badge);
    const tree = h("nav",{class:"tree",ariaLabel:"프로젝트"});
    const settings = bare({id:"settings",data:{key:"v:settings"},onclick:() => store.show({page:"settings"})},icon("account"),h("span",{class:"clip"},"계정 및 설정"));
    const notices = h("div",{class:"notices"});
    const addProject = iconButton("plus","프로젝트 만들기",() => actions.newProject(addProject));
    /** Stands still above the list. With other computers every one has its own heading, and this one goes into the list. */
    const own = h("div",{class:"group"},h("span",{},"프로젝트"),addProject);
    const root = h("aside",{},h("div",{class:"brand"},icon("brand"),"CCC",notices),h("label",{class:"filter"},icon("search"),search,h("kbd",{},shortcut("K"))),
        ...pages,own,tree,settings);
    const open = new Set<string>(), talks = createTalks(app,() => draw());
    const ordered = keepOrder(), looked = createLooked(store);
    let drawn = "", asking = new Set<string>();

    async function rename(s: Session) {
        await renameSession(app,s);
        // The list was drawn anew meanwhile, so the row that opened the dialog is another element now.
        tree.querySelector<HTMLElement>(`[data-key="s:${s.id}"]`)?.focus();
    }
    function sessionRow(project: string, {session:s,depth,work}: Row<Session>) {
        if (!s) return [orphansRow(work)];
        const open = () => store.show({project,session:s.id});
        const own = store.project(project), place = placeOfCheckout(own,s.refs.cwdRef);
        return drawRow(s,{depth,work,project,place,alone:!!own?.loose,open,rename:() => void rename(s),openWork() { workShown.set(s.id,true); open(); },menu:async () => (await menus()).sessionMenu(app,s)});
    }
    function folded(key: string, title: string, rows: HTMLElement[], count: number) {
        if (!rows.length) return [];
        const shown = open.has(key);
        const toggle = foldLine("a:" + key,title + " " + count + "개",shown,() => { if (shown) open.delete(key); else open.add(key); draw(); });
        return shown ? [toggle,...rows] : [toggle];
    }
    /** Sessions of a project that the search leaves: those in use, those that are over, and those that the user archived. */
    function sessionsOf(p: Project, query: string) {
        const named = !p.loose && holds(p.name,query);
        const matches = (s?: Session) => !query || named || !!s && found(s,query);
        const {active,archived} = store.rows(p.id);
        // A match keeps the rows it is nested in.
        const kept = new Set<Row<Session>>();
        active.forEach((row,index) => {
            if (!matches(row.session)) return;
            for (let i = index, depth = row.depth + 1; i >= 0 && depth > 0; i--) if (active[i].depth < depth) { kept.add(active[i]); depth = active[i].depth; }
        });
        const rows = active.filter(row => kept.has(row)), done = archived.filter(row => matches(row.session)), past = done.filter(row => !isPut(row.session)), away = query ? done.filter(row => isPut(row.session)) : [];
        if (query) {
            // The work of agents is not in the list, but whoever looks for it finds it.
            const {listed} = relations(store.sessions(p.id)), there = new Set([...active,...archived].map(row => row.id));
            for (const s of store.sessions(p.id)) if (!listed(s) && !there.has(s.id) && found(s,query)) rows.push({session:s,id:s.id,depth:0,work:{running:0,waiting:0}});
        }
        // A conversation that was taken up again stands where it goes on, if the search leaves that one as well.
        const shown = new Set([...rows,...past,...away].map(row => row.id)), old = past.filter(row => !row.session?.goesOnIn || !shown.has(row.session.goesOnIn));
        return {rows,old,away,named};
    }
    /** Sessions without a project, the newest first. Whatever waits for the user stays above. */
    function recentRows(projects: Project[], query: string) {
        const parts = projects.map(p => ({p,...sessionsOf(p,query)})).reverse(), waits = (row: Row<Session>) => row.work.waiting > 0 || !!row.session && waiting(row.session);
        const sorted = [...parts.filter(part => part.rows.some(waits)),...parts.filter(part => !part.rows.some(waits))];
        const rows = sorted.flatMap(({p,rows}) => rows.flatMap(row => sessionRow(p.id,row))), old = parts.flatMap(({p,old}) => old.map(row => ({p,row})));
        const lost = projects.some(p => store.listed(p.id) === "failed");
        return [h("div",{class:"group"},h("span",{},"최근"),lost && h("small",{class:"warn",tip:"세션 목록을 읽지 못했습니다. 보이지 않는 세션이 실행 중일 수 있습니다."},"세션 미확인"),
            iconButton("plus","프로젝트 없이 새 세션",() => actions.newSession())),
            ...rows,...talks.loose(query),...folded("recent","지난 세션",old.flatMap(({p,row}) => sessionRow(p.id,row)),old.length)];
    }
    /** Sessions of projects that stand together: a project, and those that were made for other working trees of its repository. */
    function partsOf(all: Project[], query: string) {
        const parts = all.map(p => ({p,...sessionsOf(p,query)}));
        return {active:parts.flatMap(({p,rows}) => rows.flatMap(row => sessionRow(p.id,row))),old:parts.flatMap(({p,old}) => old.map(row => ({p,row})))};
    }
    const past = (key: string, old: {p: Project; row: Row<Session>}[]) => folded(key,"지난 세션",old.flatMap(({p,row}) => sessionRow(p.id,row)),old.length);
    /** What goes on in a project, for whoever looks at another one. */
    function stateOf(projects: Project[]) {
        const all = projects.flatMap(p => store.sessions(p.id)), news = looked.news(projects);
        const mark = projects.some(p => asking.has(p.id)) || all.some(waiting) ? "waiting" : news === "failed" ? news : all.some(s => s.state === "running" && !s.completed && s.activity?.state === "working") ? "working" : news;
        const label = mark && sessionWords({state:"running",activity:mark}).label;
        return mark && h("i",{class:"dot " + mark,tip:label,attrs:{role:"img","aria-label":label!}});
    }
    /** Its conversations stand beside its main one, on its page. Here they only come up in a search.
     *  `trees`: projects of its other working trees. `known`: every project that is listed. */
    function projectRows(p: Project, trees: Project[], known: Project[], query: string) {
        const named = sessionsOf(p,query).named, {active,old} = partsOf(query ? [p,...trees] : [],query);
        const before = query ? talks.of(p,known,query,named) : [];
        if (query && !active.length && !old.length && !before.length && !named) return [];
        const ready = p.checkouts.some(c => c.state === "ready"), path = p.checkouts[0]?.path ?? "", isTwice = known.some(o => o !== p && o.name === p.name);
        return [contextMenu(h("div",{class:"project"},bare({tip:p.checkouts.map(c => c.path).join("\n"),data:{key:"p:" + p.id},onclick:() => store.show({project:p.id})},
            icon("folder"),h("span",{class:"clip"},p.name),isTwice && h("small",{class:"clip"},folderName(path.slice(0,-folderName(path).length))),ready ? undefined : h("small",{class:"warn"},p.checkouts.some(c => c.state === "away") ? "드라이브 응답 없음" : "폴더 없음"),
            store.listed(p.id) === "failed" && h("small",{class:"warn",tip:"세션 목록을 읽지 못했습니다. 보이지 않는 세션이 실행 중일 수 있습니다."},"세션 미확인"),
            stateOf([p,...trees]))),async () => [{label:"새 스레드",data:{action:"new"},run:() => actions.newSession(p.id)},...(await menus()).projectMenu(app,p)]),
            ...active,...before,...past(p.id,old)];
    }
    /** A click needs the same element from its beginning to its end, and under the pointer. Until then the list stays as it is.
     *  So does a double click. The first one opens the session, whose line below would move the rows before the second. */
    let pressed = false, letGo = 0;
    /** The longest time between two clicks that systems take for a double click by default. */
    const twice = 500;
    function press() {
        clearTimeout(letGo);
        pressed = true;
    }
    function release(event?: MouseEvent) {
        clearTimeout(letGo);
        if (!pressed) return;
        if (event?.detail === 1 && (event.target as Element).closest?.(".session")) {
            mark();
            letGo = window.setTimeout(release,twice);
            return;
        }
        pressed = false;
        draw();
    }
    tree.addEventListener("pointerdown",event => { if (event.button === 0) press(); });
    tree.addEventListener("keydown",event => { if (event.key === " ") press(); });
    window.addEventListener("click",release);
    // The click comes right after these, if it comes at all. A menu or another window can take the end of a press away.
    for (const end of ["pointerup","pointercancel","keyup","contextmenu","blur"]) window.addEventListener(end,() => {
        clearTimeout(letGo);
        letGo = window.setTimeout(release);
    });
    /** The entry of the sidebar that leads to a page. */
    const entryOf = (page: string) => { const p = panels.find(p => p.id === page); return p?.entry === "settings" ? "settings" : p?.within ?? page; };
    const chosen = (view = store.view()) => "page" in view ? view.computer ? "c:" + view.computer + ":" + (view.at ?? "") : "v:" + entryOf(view.page) : view.session ? "s:" + view.session : "p:" + view.project;
    /** Marks what is open. */
    function mark() {
        const view = store.view(), selected = chosen(view);
        for (const button of root.querySelectorAll<HTMLElement>("[data-key]")) if (button.dataset.key === selected) button.setAttribute("aria-current","page"); else button.removeAttribute("aria-current");
        // The work of an agent has no row of its own. The one that leads to it is marked instead.
        const line = (key: string) => tree.querySelector(`[data-key="${CSS.escape(key)}"]`);
        if ("page" in view && view.computer && !line(selected)) {
            // A conversation of a project has no line of its own there.
            const [kind,project] = (view.at ?? "").split("/");
            if (kind === "p") line("c:" + view.computer + ":p/" + project)?.setAttribute("aria-current","true");
        }
        if ("project" in view && !line(selected)) {
            // A project that was made for another working tree has no line of its own either.
            const own = store.project(view.project), home = own && keyOf(homeOf(own,store.projects()));
            const at = view.session && line("s:" + relations(store.sessions(view.project)).row(view.session)) || line("p:" + view.project) || home && line(home);
            if (at) at.setAttribute("aria-current","true");
        }
    }
    /** A folder that was connected is a project now, and a conversation that was opened is the session that is shown. */
    function became(key: string) {
        if (talks.opened(key)) return chosen();
        const path = /^[fn]:/.test(key) ? key.slice(2) : undefined, project = path !== undefined && store.projects().find(p => p.checkouts.some(c => c.path === path));
        return project ? "p:" + project.id : undefined;
    }
    function draw() {
        looked.look();
        if (pressed) return;
        const query = search.value.trim();
        const state = JSON.stringify([chosen(),computers?.name(),computers?.all(),query,store.home().elsewhere,[...open],[...asking],talks.state(),store.listed(),store.projects().map(p => [p,store.listed(p.id),looked.news([p]),store.sessions(p.id)])]);
        // A click marks its row before the list is drawn. Going back at once needs no new list, but the mark has to go back too.
        if (state === drawn) return mark();
        drawn = state;
        // Until everything that belongs into the list is known, the rows would only move.
        const waits = store.listed() === "loading" || store.listed() === "read" && !talks.settled();
        if (waits) return tree.replaceChildren(skeleton("tree"));
        keepFocus(tree,search,() => { fill(query); },{became});
    }
    const markOf = (mark: string | undefined) => { const label = mark && sessionWords({state:"running",activity:mark as "working"}).label; return mark && h("i",{class:"dot " + mark,tip:label,attrs:{role:"img","aria-label":label!}}); };
    /** One computer with its projects, as that one tells them. */
    function computerRows({id,name,state,projects,recent}: Computer, query: string) {
        const show = (at: string) => () => store.show({page:"computer",computer:id,at}), away = state === "away" || state === "removed" || state === "connecting" && !projects.length;
        // What it did last says nothing about now.
        const line = (at: string, label: string, sign: string, mark?: string, missing?: true) => bare({data:{key:"c:" + id + ":" + at},onclick:show(at)},icon(sign),h("span",{class:"clip"},label),
            missing && h("small",{class:"warn"},"폴더 없음"),!away && markOf(mark));
        const rows = [...projects.filter(p => holds(p.name,query)).map(p => h("div",{class:"project"},line("p/" + p.id,p.name,"folder",p.mark,p.missing))),
            ...recent.filter(s => holds(s.title,query)).map(s => h("div",{class:"project"},line("p/" + s.project + "/" + s.id,s.title,"messages",s.mark)))];
        if (query && !rows.length) return [];
        const add = iconButton("plus",name + "에 프로젝트 만들기",() => actions.newThere(id));
        add.disabled = state !== "connected";
        return [h("div",{class:"far" + (away ? " away" : "")},contextMenu(h("div",{class:"group"},icon("monitor"),bare({class:"clip",data:{key:"c:" + id + ":"},onclick:show("")},name),(state === "away" || state === "removed") && h("small",{},state === "away" ? "연결 안 됨" : "연결 해제됨"),add),
            () => [{label:name + " 설정",run:show("v/settings")},{label:"컴퓨터 연결 관리",run:() => store.show({page:"computers"})}]),...rows)];
    }
    function fill(query: string) {
        const others = computers?.all() ?? [];
        own.hidden = others.length > 0;
        const projects = store.projects().filter(p => !p.loose), loose = store.projects().filter(p => p.loose && !p.archived), hidden = projects.filter(p => p.archived);
        // Whoever searches means everything.
        const elsewhere = query ? [] : store.home().elsewhere, seen = projects.filter(p => !p.archived && !elsewhere.includes(p.id));
        const homes = seen.map(p => ({p,home:homeOf(p,seen)})), treesFor = (own: Project) => homes.filter(({p,home}) => p !== own && "project" in home && home.project === own).map(({p}) => p);
        const list = homes.flatMap(({p,home}) => "project" in home && home.project === p ? [{path:p.checkouts[0]?.path ?? p.id,rows:projectRows(p,treesFor(p),seen,query)}] : []).filter(b => b.rows.length);
        // The user opened only another working tree. Its sessions stand with the folder of the repository all the same.
        const held = new Map<string,HTMLElement[]>();
        for (const path of new Set(homes.flatMap(({home}) => "path" in home ? [home.path] : []))) {
            const {active,old} = partsOf(homes.flatMap(({p,home}) => "path" in home && home.path === path ? [p] : []),query);
            held.set(path,[...active,...past(path,old)]);
        }
        const {blocks,more} = talks.projects(query,projects,actions.newSession,held), all = [...list,...blocks];
        // A search shows a part of them, and says nothing about their places.
        const near = (query ? all : ordered(all)).flatMap(b => b.rows), far = others.flatMap(c => computerRows(c,query));
        const heading = others.length && (!query || near.length) ? [h("div",{class:"group"},icon("laptop"),h("span",{class:"clip"},computers!.name()),iconButton("plus","프로젝트 만들기",event => actions.newProject(event.currentTarget as Element)))] : [];
        tree.replaceChildren(...far,...heading,...near);
        if (more) tree.append(more);
        // What is archived stands in the settings. Whoever searches finds it here too.
        const put = query ? [...hidden.filter(p => holds(p.name,query)).map(p =>
            contextMenu(bare({class:"session",data:{key:"p:" + p.id},onclick:() => { store.show({project:p.id}); void store.loadSessions(p.id); }},icon("folder"),h("span",{class:"clip"},p.name)),
                async () => (await menus()).projectMenu(app,p))),
            ...store.projects().filter(p => !p.archived).flatMap(p => sessionsOf(p,query).away.flatMap(row => sessionRow(p.id,row))),...talks.archived(query)] : [];
        // Its heading is always there.
        const recent = recentRows(loose,query);
        if (!all.length && !(query && far.length) && !put.length && !(query && recent.length > 1)) tree.append(h("p",{class:"empty"},query ? "찾는 프로젝트나 세션이 없습니다." : nothing[store.listed() as "read" | "failed"]));
        tree.append(...recent);
        if (put.length) tree.append(h("div",{class:"group"},h("span",{},"보관")),...put);
        if (query && talks.older()) tree.append(h("p",{class:"empty"},olderWords));
        const missing = talks.warning();
        if (missing) tree.append(h("p",{class:"empty"},missing));
        mark();
    }
    computers?.on(() => draw());
    store.on(() => {
        draw();
        // Before the first list nobody knows which folders are projects.
        if (store.listed() === "read") talks.follow(JSON.stringify(store.projects().flatMap(p => p.checkouts.map(c => c.path))));
    });
    draw();
    setInterval(() => void talks.read(),talks.every);
    document.addEventListener("visibilitychange",() => { draw(); void talks.read(); });
    setInterval(() => { if (!document.hidden) tellTimes(tree); },30_000);
    document.addEventListener("visibilitychange",() => tellTimes(tree));
    function attention(count: number) {
        badge.textContent = String(count);
        badge.hidden = !count;
        setTip(badge,"확인할 알림 " + count + "개");
    }
    function waits(projects: string[]) {
        asking = new Set(projects);
        draw();
    }
    return {root,waiting:waits,/** Stands beside the name of the app. */ notices,attention,/** Conversations of before, as in a search here. */ talks:() => talks.commands(store.projects()),find() { document.body.classList.remove("compact"); document.body.classList.add("menu"); search.focus(); search.select(); }};
}
