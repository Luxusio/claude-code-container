import type { EdgeKind, Graph } from "../../src/dashboard/domain/index.js";
import { area, button, h, message } from "../dashboard/dom";
import type { App, Panel, PanelModule, Scope } from "../app/contract";
import { drawGraph, runtimes, stateOf } from "./draw";

const relations: [EdgeKind, string][] = [["created","생성"],["talks","통신"],["uses","작업 사본"]];

export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, first: Scope): Panel => {
    area(root);
    let scope = first, visible = false, timer = 0, abort: AbortController | undefined, last = "", selected = "", zoom = 1, fitted = false;
    let graph: Graph = {sessions:[],checkouts:[],edges:[]};
    let projects = new Map<string,string>(), drawn: ReturnType<typeof drawGraph> | undefined;
    const kinds = new Set<EdgeKind>(["created","talks"]);
    const canvas = h("div",{class:"dash-canvas"}), side = h("div",{class:"dash-side",hidden:true,ariaLabel:"선택한 항목",attrs:{role:"complementary"}}), note = h("p",{class:"dash-empty"},"불러오는 중…");
    const search = h("input",{type:"search",placeholder:"세션, 프로젝트, 폴더 찾기",ariaLabel:"그래프에서 찾기",oninput:() => draw()});
    const project = h("select",{ariaLabel:"프로젝트",onchange:() => { fitted = false; void read(); }});
    const ended = h("input",{type:"checkbox",onchange:() => { fitted = false; draw(); }}), count = h("span",{class:"dash-quiet",attrs:{role:"status"}});
    const toggles = relations.map(([kind,label]) => {
        const b = h("button",{type:"button",class:"dash-button",ariaPressed:String(kinds.has(kind)),onclick:() => {
            if (!kinds.delete(kind)) kinds.add(kind);
            b.ariaPressed = String(kinds.has(kind));
            draw();
        }},h("i",{class:"dash-line " + kind}),label);
        return b;
    });
    root.replaceChildren(h("div",{class:"dash-bar"},project,search,...toggles,h("label",{class:"dash-quiet"},ended," 끝난 세션 표시"),count,
        h("span",{class:"dash-space"}),button("−",() => scale(zoom / 1.25)),button("+",() => scale(zoom * 1.25)),button("맞춤",fit)),h("div",{class:"dash-graph"},canvas,side));

    function scale(next: number, x = canvas.clientWidth / 2, y = canvas.clientHeight / 2) {
        if (!drawn) return;
        const before = zoom;
        zoom = Math.max(.2,Math.min(2.5,next));
        // As a style: the page gives every svg the size of an icon, and that wins over attributes.
        drawn.svg.style.width = drawn.drawing.width * zoom + "px";
        drawn.svg.style.height = drawn.drawing.height * zoom + "px";
        canvas.scrollLeft = (canvas.scrollLeft + x) * zoom / before - x;
        canvas.scrollTop = (canvas.scrollTop + y) * zoom / before - y;
    }
    /** Fits the width. Smaller than half size nobody can read the names. */
    function fit() { if (drawn && canvas.clientWidth) { scale(Math.max(.5,Math.min(1,(canvas.clientWidth - 4) / (drawn.drawing.width || 1)))); fitted = true; } }
    const nodes = () => [...canvas.querySelectorAll<SVGGElement>(".node")];
    const find = (id: string) => canvas.querySelector<SVGGElement>('.node[data-id="' + CSS.escape(id) + '"]');

    function draw() {
        const focused = document.activeElement?.closest?.(".node")?.getAttribute("data-id");
        drawn = drawGraph(graph,{kinds,hideEnded:!ended.checked,search:search.value,projects});
        const {drawing} = drawn;
        count.textContent = "세션 " + (graph.sessions.length - drawing.hidden) + "개" + (drawing.hidden ? " · 숨김 " + drawing.hidden + "개" : "");
        if (!drawing.nodes.length) {
            note.textContent = graph.sessions.length ? "조건에 맞는 세션이 없습니다. 끝난 세션을 표시하거나 검색어를 지우세요." : "아직 세션이 없습니다. 세션을 시작하면 생성 관계가 여기에 나타납니다.";
            canvas.replaceChildren(note);
        } else canvas.replaceChildren(drawn.svg);
        if (fitted) scale(zoom); else fit();
        select(find(selected) ? selected : "");
        if (focused) find(focused)?.focus();
    }
    function select(id: string) {
        selected = id;
        if (!drawn) return;
        const near = new Set([id]);
        for (const e of canvas.querySelectorAll<SVGPathElement>(".edge")) {
            const {from,to} = e.dataset, hit = Boolean(id) && (from === id || to === id);
            e.classList.toggle("near",hit);
            if (hit) near.add(from!).add(to!);
        }
        drawn.layer.classList.toggle("picked",Boolean(id));
        for (const [i,n] of nodes().entries()) {
            const own = n.dataset.id!;
            n.classList.toggle("selected",own === id);
            n.classList.toggle("near",near.has(own));
            n.setAttribute("tabindex",own === id || !id && i === 0 ? "0" : "-1");
        }
        details();
    }
    const name = (id: string) => { const s = graph.sessions.find(v => v.id === id); return s ? s.title + " " + id.slice(0,7) : graph.checkouts.find(c => c.id === id)?.name ?? id.slice(0,7); };
    function related(title: string, ids: string[]) {
        return ids.length > 0 && h("div",{},h("h3",{class:"dash-quiet"},title),...ids.map(id => h("button",{type:"button",class:"dash-row",onclick:() => { select(id); find(id)?.scrollIntoView({block:"nearest",inline:"nearest"}); }},h("span",{class:"dash-clip"},name(id)))));
    }
    function details() {
        const session = graph.sessions.find(s => s.id === selected), checkout = graph.checkouts.find(c => c.id === selected);
        side.hidden = !session && !checkout;
        const pick = (kind: EdgeKind, from: "from" | "to", silent = false) => graph.edges.filter(e => e.kind === kind && Boolean(e.silent) === silent && e[from] === selected).map(e => e[from === "from" ? "to" : "from"]);
        if (checkout) side.replaceChildren(h("h3",{},checkout.name),h("p",{class:"dash-quiet"},checkout.path || "프로젝트에서 연결을 끊었습니다."),
            h("dl",{},h("dt",{},"저장소"),h("dd",{},checkout.repository ?? "확인되지 않음")),related("이 폴더를 쓰는 세션",pick("uses","to")) || "");
        if (!session) return;
        const target = {project:session.project,session:session.id};
        side.replaceChildren(h("h3",{},session.title),h("dl",{},h("dt",{},"상태"),h("dd",{},stateOf(session).label),h("dt",{},"런타임"),h("dd",{},runtimes[session.runtime] ?? "Extension · " + session.runtime),
            h("dt",{},"프로젝트"),h("dd",{},projects.get(session.project) ?? "")),
            session.external ? h("p",{class:"dash-quiet"},session.state === "running" ? "다른 터미널에서 연 세션입니다. 화면은 그 터미널에만 있습니다." : "끝난 세션입니다. 출력은 더 이상 보관하지 않습니다.") : button("세션 열기",() => app.select(target),"dash-button main"),
            related("만든 세션",pick("created","to")) || "",related("여기서 만든 세션",pick("created","from")) || "",
            related("메시지를 주고받은 세션",[...pick("talks","from"),...pick("talks","to")]) || "",related("메시지 연결됨 (주고받은 기록 없음)",[...pick("talks","from",true),...pick("talks","to",true)]) || "",related("작업 사본",pick("uses","from")) || "",
            session.subagents?.length ? h("div",{},h("h3",{class:"dash-quiet"},"CLI가 알린 보조 에이전트"),...session.subagents.map(a => h("div",{class:"dash-row"},h("i",{class:"dash-dot " + a.state}),h("span",{class:"dash-clip"},a.type || "보조 에이전트"),h("span",{class:"dash-quiet"},a.state === "running" ? "실행 중" : "끝남")))) : "");
    }
    canvas.onclick = event => select((event.target as Element).closest<SVGGElement>(".node")?.dataset.id ?? "");
    canvas.ondblclick = event => {
        const session = graph.sessions.find(s => s.id === (event.target as Element).closest<SVGGElement>(".node")?.dataset.id);
        if (session && !session.external) app.select({project:session.project,session:session.id});
    };
    canvas.onkeydown = event => {
        const current = (event.target as Element).closest<SVGGElement>(".node"), id = current?.dataset.id;
        if (!current || !id) return;
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); return select(id); }
        if (event.key === "Escape") return select("");
        const [dx,dy] = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key] ?? [0,0], here = drawn?.drawing.nodes.find(n => n.id === id);
        if (!here || !dx && !dy) return;
        event.preventDefault();
        const next = drawn!.drawing.nodes.map(n => ({n,along:(n.x - here.x) * dx + (n.y - here.y) * dy,off:Math.abs((n.x - here.x) * dy) + Math.abs((n.y - here.y) * dx)}))
            .filter(c => c.along > 0).sort((a,b) => a.along + a.off * 2 - b.along - b.off * 2)[0]?.n;
        if (next) { select(next.id); find(next.id)?.focus(); }
    };
    canvas.addEventListener("wheel",event => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        const r = canvas.getBoundingClientRect();
        scale(zoom * Math.exp(-event.deltaY / 200),event.clientX - r.left,event.clientY - r.top);
    },{passive:false});

    async function read() {
        clearTimeout(timer);
        abort?.abort();
        if (!visible) return;
        const mine = abort = new AbortController();
        try {
            const {projects:list} = await app.request<{projects: {id: string; name: string}[]}>("projectList",{},mine.signal);
            const names = new Map(list.map(p => [p.id,p.name]));
            if (JSON.stringify([...names]) !== JSON.stringify([...projects]) || !project.options.length) {
                const wanted = project.options.length ? project.value : scope.project ?? "";
                projects = names;
                project.replaceChildren(h("option",{value:""},"모든 프로젝트"),...list.map(p => h("option",{value:p.id},p.name)));
                project.value = names.has(wanted) ? wanted : "";
                last = "";
            }
            const next = await app.request<Graph>("dashboardQuery",{query:"graph",...(project.value ? {project:project.value} : {})},mine.signal);
            if (mine.signal.aborted) return;
            const now = JSON.stringify(next);
            if (now !== last) { last = now; graph = next; draw(); }
        } catch (error) {
            if (mine.signal.aborted) return;
            if (last) app.say(message(error),"error"); else { note.textContent = message(error); canvas.replaceChildren(note); }
        }
        // Links between agents and their helpers change without an event.
        if (visible && !mine.signal.aborted) timer = window.setTimeout(() => void read(),5000);
    }
    const unwatch = app.onEvents(["session.*","project.*","agent.*"],() => { if (visible) void read(); });
    return {
        setVisible(next) { if (next === visible) return; visible = next; if (visible) void read(); else { abort?.abort(); clearTimeout(timer); } },
        setScope(next) { if (next.project && next.project !== scope.project && projects.has(next.project)) { project.value = next.project; fitted = false; if (visible) void read(); } scope = next; },
        dispose() { visible = false; abort?.abort(); clearTimeout(timer); unwatch(); root.replaceChildren(); root.classList.remove("dash-root"); },
    };
};
