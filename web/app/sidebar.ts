import { h, icon, iconButton } from "./dom";
import { noticeSwitch } from "./attention";
import type { App } from "./contract";
import { field, form } from "./dialogs";
import { found, nameOf, runtimes, sessionState } from "./labels";
import { panels } from "./panels";
import type { Project, Session, Store } from "./store";
import type { Row } from "./tree";

const nothing = {read:"＋ 버튼으로 작업할 폴더를 연결하세요.",loading:"프로젝트를 불러오는 중입니다.",failed:"프로젝트 목록을 읽지 못했습니다. 자동으로 다시 읽습니다."};

export function createSidebar(app: App, store: Store, actions: {newProject(): void; newSession(project: string): void}) {
    const search = h("input",{type:"search",placeholder:"프로젝트 · 세션 검색",ariaLabel:"검색",oninput:() => draw()});
    const pages = panels.filter(p => p.entry === "page").sort((a,b) => Number(b.id === "inbox") - Number(a.id === "inbox"))
        .map(p => h("button",{type:"button",data:{key:"v:" + p.id},onclick:() => go({page:p.id})},icon(p.id),h("span",{class:"clip"},p.title)));
    const badge = h("span",{class:"count",hidden:true});
    pages.find(b => b.dataset.key === "v:inbox")?.append(badge);
    const tree = h("nav",{class:"tree",ariaLabel:"프로젝트와 세션"});
    const settings = h("button",{type:"button",id:"settings",data:{key:"v:settings"},onclick:() => go({page:"settings"})},icon("account"),"계정 및 설정");
    const root = h("aside",{},h("div",{class:"brand"},icon("brand"),"CCC"),h("label",{class:"filter"},icon("search"),search,h("kbd",{},"⌘ K")),
        ...pages,h("div",{class:"group"},h("span",{},"프로젝트"),iconButton("plus","프로젝트 추가",() => actions.newProject())),tree,
        h("div",{class:"account-nav"},settings,noticeSwitch(app,store)));
    const open = new Set<string>();
    let drawn = "";

    function go(view: Parameters<Store["show"]>[0]) {
        document.body.classList.remove("menu");
        store.show(view);
    }
    async function rename(s: Session) {
        const {name} = nameOf(s), input = h("input",{type:"text",maxLength:200,value:name});
        await form({title:"세션 이름",action:"저장",body:[field("이름",input,"비우면 자동으로 붙은 이름으로 돌아갑니다.")],async submit() {
            if (input.value.trim() === name) return;
            await app.request("sessionRename",{project:s.project,session:s.id,title:input.value});
            await store.loadSessions(s.project);
        }});
        // The list was drawn anew meanwhile, so the row that opened the dialog is another element now.
        tree.querySelector<HTMLElement>(`[data-key="s:${s.id}"]`)?.focus();
    }
    /** The second part of a row: what the user has to know first, else the tool. */
    function besides(s: Session, tool?: string) {
        const {tone,mark,label} = sessionState(s);
        if (mark === "waiting" || mark === "ready") return h("small",{class:mark},label);
        if (s.source === "external") return h("small",{},tone === "running" ? "외부 터미널" : "끝난 세션");
        return tone === "running" ? tool && h("small",{},tool) : h("small",{},label);
    }
    function sessionRow(project: string, row: Row<Session>) {
        const s = row.session;
        const indent = "padding-left:" + (24 + 14 * Math.min(row.depth,8)) + "px";
        if (!s) {
            const gone = h("div",{class:"gone",title:"이 세션을 만든 부모는 종료 후 목록에서 제거되었습니다."},"제거된 세션");
            gone.style.cssText = indent;
            return gone;
        }
        const {mark,label} = sessionState(s), {name,tool} = nameOf(s);
        const button = h("button",{type:"button",class:"session",title:[name,tool,label].filter(Boolean).join(" · "),
            data:{key:"s:" + s.id,project},onclick:() => go({project,session:s.id})},
            h("i",{class:"dot " + mark}),h("i",{class:"logo " + (Object.hasOwn(runtimes,s.refs.runtime) ? s.refs.runtime : "extension")}),
            h("span",{class:"names"},h("span",{class:"clip"},name),besides(s,tool)),
            s.agent?.queued ? h("span",{class:"count",title:"이 에이전트에 전달을 기다리는 메시지 " + s.agent.queued + "개"},String(s.agent.queued)) : undefined);
        button.style.cssText = indent;
        button.setAttribute("aria-level",String(row.depth + 2));
        // The color of a dot says nothing to a screen reader.
        button.ariaLabel = [name,tool,label].filter(Boolean).join(", ");
        const edit = () => void rename(s);
        button.ondblclick = edit;
        button.onkeydown = event => { if (event.key === "F2") { event.preventDefault(); edit(); } };
        const pencil = iconButton("edit","세션 이름 바꾸기 (F2)",edit);
        // Keeps the focus when the list is drawn anew.
        pencil.dataset.key = "e:" + s.id;
        return h("div",{class:"session-row"},button,pencil);
    }
    function folded(key: string, title: string, rows: HTMLElement[]) {
        if (!rows.length) return [];
        const shown = open.has(key);
        const toggle = h("button",{type:"button",class:"archive",data:{key:"a:" + key},onclick:() => { if (shown) open.delete(key); else open.add(key); draw(); }},(shown ? "▾ " : "▸ ") + title + " " + rows.length);
        toggle.setAttribute("aria-expanded",String(shown));
        return shown ? [toggle,...rows] : [toggle];
    }
    function projectRows(p: Project, query: string) {
        const matches = (s?: Session) => !query || p.name.toLowerCase().includes(query) || !!s && found(s,query);
        const {active,archived} = store.rows(p.id);
        // A match keeps the rows it is nested in.
        const kept = new Set<Row<Session>>();
        active.forEach((row,index) => {
            if (!matches(row.session)) return;
            for (let i = index, depth = row.depth + 1; i >= 0 && depth > 0; i--) if (active[i].depth < depth) { kept.add(active[i]); depth = active[i].depth; }
        });
        const rows = active.filter(row => kept.has(row)), old = archived.filter(row => matches(row.session));
        if (query && !rows.length && !old.length && !p.name.toLowerCase().includes(query)) return [];
        const ready = p.checkouts.some(c => c.state === "ready");
        return [h("div",{class:"project"},h("button",{type:"button",title:p.checkouts.map(c => c.path).join("\n"),data:{key:"p:" + p.id},onclick:() => go({project:p.id})},
            icon("folder"),h("span",{class:"clip"},p.name),ready ? undefined : h("small",{class:"warn"},"폴더 없음"),
            store.listed(p.id) === "failed" && h("small",{class:"warn",title:"세션 목록을 읽지 못했습니다. 보이지 않는 세션이 실행 중일 수 있습니다."},"세션 미확인")),
            iconButton("plus",p.name + "에 새 세션",() => actions.newSession(p.id))),
            ...rows.map(row => sessionRow(p.id,row)),...folded(p.id,"보관한 세션",old.map(row => sessionRow(p.id,row)))];
    }
    /** A click needs the same element from its beginning to its end, and under the pointer. Until then the list stays as it is. */
    let pressed = false, letGo = 0;
    function press() {
        clearTimeout(letGo);
        pressed = true;
    }
    function release() {
        clearTimeout(letGo);
        if (!pressed) return;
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
    function draw() {
        if (pressed) return;
        const view = store.view(), selected = "page" in view ? "v:" + (panels.some(p => p.id === view.page && p.entry === "settings") ? "settings" : view.page) : view.session ? "s:" + view.session : "p:" + view.project;
        const query = search.value.trim().toLowerCase();
        const state = JSON.stringify([selected,query,[...open],store.listed(),store.projects().map(p => [p,store.listed(p.id),store.sessions(p.id)])]);
        if (state === drawn) return;
        drawn = state;
        const focused = document.activeElement instanceof HTMLElement && tree.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
        const projects = store.projects(), hidden = projects.filter(p => p.archived);
        const list = projects.filter(p => !p.archived).flatMap(p => projectRows(p,query));
        tree.replaceChildren(...list,...folded("projects","보관한 프로젝트",hidden.filter(p => p.name.toLowerCase().includes(query)).map(p =>
            h("button",{type:"button",class:"session",data:{key:"p:" + p.id},onclick:() => { go({project:p.id}); void store.loadSessions(p.id); }},icon("folder"),h("span",{class:"clip"},p.name)))));
        if (!list.length) tree.append(h("p",{class:"empty"},projects.length && query ? "찾는 프로젝트나 세션이 없습니다." : nothing[store.listed()]));
        for (const button of root.querySelectorAll<HTMLElement>("[data-key]")) if (button.dataset.key === selected) button.setAttribute("aria-current","page"); else button.removeAttribute("aria-current");
        if (focused) tree.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
    }
    store.on(draw);
    draw();
    return {root,attention(count: number) { badge.textContent = String(count); badge.hidden = !count; badge.title = "확인할 알림 " + count + "개"; },find() { document.body.classList.remove("compact"); document.body.classList.add("menu"); search.focus(); search.select(); }};
}
