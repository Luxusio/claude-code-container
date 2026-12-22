import { h, icon, iconButton } from "./dom";
import { runtimes, sessionState } from "./labels";
import { panels } from "./panels";
import type { Project, Session, Store } from "./store";
import type { Row } from "./tree";

const nothing = {read:"＋ 버튼으로 작업할 폴더를 연결하세요.",loading:"프로젝트를 불러오는 중입니다.",failed:"프로젝트 목록을 읽지 못했습니다. 자동으로 다시 읽습니다."};

export function createSidebar(store: Store, actions: {newProject(): void; newSession(project: string): void}) {
    const search = h("input",{type:"search",placeholder:"프로젝트 · 세션 검색",ariaLabel:"검색",oninput:() => draw()});
    const pages = panels.filter(p => p.entry === "page").sort((a,b) => Number(b.id === "inbox") - Number(a.id === "inbox"))
        .map(p => h("button",{type:"button",data:{key:"v:" + p.id},onclick:() => go({page:p.id})},icon(p.id),h("span",{class:"clip"},p.title)));
    const badge = h("span",{class:"count",hidden:true});
    pages.find(b => b.dataset.key === "v:inbox")?.append(badge);
    const tree = h("nav",{class:"tree",ariaLabel:"프로젝트와 세션"});
    const settings = h("button",{type:"button",id:"settings",data:{key:"v:settings"},onclick:() => go({page:"settings"})},icon("account"),"계정 및 설정");
    const root = h("aside",{},h("div",{class:"brand"},icon("brand"),"CCC"),h("label",{class:"filter"},icon("search"),search,h("kbd",{},"⌘ K")),
        ...pages,h("div",{class:"group"},h("span",{},"프로젝트"),iconButton("plus","프로젝트 추가",actions.newProject)),tree,h("div",{class:"account-nav"},settings));
    const open = new Set<string>();
    let drawn = "";

    function go(view: Parameters<Store["show"]>[0]) {
        document.body.classList.remove("menu");
        store.show(view);
    }
    function sessionRow(project: string, row: Row<Session>) {
        const s = row.session;
        const indent = "padding-left:" + (24 + 14 * Math.min(row.depth,8)) + "px";
        if (!s) {
            const gone = h("div",{class:"gone",title:"이 세션을 만든 부모는 종료 후 목록에서 제거되었습니다."},"제거된 세션");
            gone.style.cssText = indent;
            return gone;
        }
        const {tone,label} = sessionState(s);
        const button = h("button",{type:"button",class:"session",title:s.title + " · " + label,data:{key:"s:" + s.id,project},onclick:() => go({project,session:s.id})},
            h("i",{class:"dot " + tone}),h("i",{class:"logo " + (Object.hasOwn(runtimes,s.refs.runtime) ? s.refs.runtime : "extension")}),h("span",{class:"clip"},s.source === "external" ? runtimes[s.refs.runtime] + (tone === "running" ? " · 외부 터미널" : " · 끝난 세션") : s.title),
            tone === "running" ? undefined : h("small",{},label),
            s.agent?.queued ? h("span",{class:"count",title:"이 에이전트에 전달을 기다리는 메시지 " + s.agent.queued + "개"},String(s.agent.queued)) : undefined);
        button.style.cssText = indent;
        button.setAttribute("aria-level",String(row.depth + 2));
        return button;
    }
    function section(key: string, title: string, rows: HTMLElement[]) {
        if (!rows.length) return [];
        const shown = open.has(key);
        const toggle = h("button",{type:"button",class:"archive",data:{key:"a:" + key},onclick:() => { if (shown) open.delete(key); else open.add(key); draw(); }},(shown ? "▾ " : "▸ ") + title + " " + rows.length);
        toggle.setAttribute("aria-expanded",String(shown));
        return shown ? [toggle,...rows] : [toggle];
    }
    function projectRows(p: Project, query: string) {
        const matches = (s?: Session) => !query || p.name.toLowerCase().includes(query) || !!s && (s.title + " " + (runtimes[s.refs.runtime] ?? "Extension") + " " + s.id).toLowerCase().includes(query);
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
            ...rows.map(row => sessionRow(p.id,row)),...section(p.id,"보관한 세션",old.map(row => sessionRow(p.id,row)))];
    }
    function draw() {
        const view = store.view(), selected = "page" in view ? "v:" + (panels.some(p => p.id === view.page && p.entry === "settings") ? "settings" : view.page) : view.session ? "s:" + view.session : "p:" + view.project;
        const query = search.value.trim().toLowerCase();
        const state = JSON.stringify([selected,query,[...open],store.listed(),store.projects().map(p => [p,store.listed(p.id),store.sessions(p.id)])]);
        if (state === drawn) return;
        drawn = state;
        const focused = document.activeElement instanceof HTMLElement && tree.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
        const projects = store.projects(), hidden = projects.filter(p => p.archived);
        const list = projects.filter(p => !p.archived).flatMap(p => projectRows(p,query));
        tree.replaceChildren(...list,...section("projects","보관한 프로젝트",hidden.filter(p => p.name.toLowerCase().includes(query)).map(p =>
            h("button",{type:"button",class:"session",data:{key:"p:" + p.id},onclick:() => { go({project:p.id}); void store.loadSessions(p.id); }},icon("folder"),h("span",{class:"clip"},p.name)))));
        if (!list.length) tree.append(h("p",{class:"empty"},projects.length && query ? "찾는 프로젝트나 세션이 없습니다." : nothing[store.listed()]));
        for (const button of root.querySelectorAll<HTMLElement>("[data-key]")) if (button.dataset.key === selected) button.setAttribute("aria-current","page"); else button.removeAttribute("aria-current");
        if (focused) tree.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
    }
    store.on(draw);
    draw();
    return {root,attention(count: number) { badge.textContent = String(count); badge.hidden = !count; badge.title = "확인할 알림 " + count + "개"; },find() { document.body.classList.remove("compact"); document.body.classList.add("menu"); search.focus(); search.select(); }};
}
