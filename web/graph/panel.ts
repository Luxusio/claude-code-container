import "./panel.css";
import type { EdgeKind, Graph } from "../../src/dashboard/domain/index.js";
import type { App, Panel, PanelModule, Scope } from "../app/contract";
import { runtimes } from "../app/labels";
import { showReadingFailure } from "../dashboard/failure";
import { button, dot, empty, h, iconButton, input, loading, row, select, setButton, setOptions, toggle, type Child } from "../ui";
import { drawGraph, stateOf } from "./draw";

const relations: [EdgeKind, string][] = [["created","생성"],["talks","통신"],["uses","작업 사본"]];
const everyProject = {value:"",label:"모든 프로젝트"};

export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, first: Scope): Panel => {
    let scope = first, visible = false, timer = 0, abort: AbortController | undefined, last = "", selected = "", zoom = 1, showEnded = false, told = false;
    /** The project whose relations were read last, "" for all. Undefined while there is nothing to draw. */
    let shownFor: string | undefined;
    let graph: Graph = {sessions:[],checkouts:[],edges:[]};
    let projects: Map<string,string> | undefined, drawn: ReturnType<typeof drawGraph> | undefined;
    const kinds = new Set<EdgeKind>(["created","talks"]);
    const canvas = h("div",{class:"graph-canvas"},loading());
    const side = h("div",{class:"graph-side",hidden:true,ariaLabel:"선택한 항목",attrs:{role:"complementary"}});
    const search = input({type:"search",placeholder:"세션, 프로젝트, 폴더 찾기",label:"세션 관계에서 찾기",oninput:() => draw()});
    const project = select([everyProject],{label:"프로젝트",onchange:() => void read(true)});
    const ended = toggle("끝난 세션 표시",{onchange(on) { showEnded = on; draw(); }});
    const count = h("span",{class:"ui-quiet",attrs:{role:"status"}});
    const filters = relations.map(([kind,label]) => {
        const made: HTMLButtonElement = button(label,() => {
            if (!kinds.delete(kind)) kinds.add(kind);
            setButton(made,{pressed:kinds.has(kind)});
            draw();
        },{pressed:kinds.has(kind)});
        // The line explains the drawing at the same time.
        made.prepend(h("i",{class:"graph-line " + kind,attrs:{"aria-hidden":"true"}}));
        return made;
    });
    const zooms = h("div",{class:"graph-zoom"},iconButton("minus","축소",() => scale(zoom / 1.25)),iconButton("plus","확대",() => scale(zoom * 1.25)),
        iconButton("fit","너비에 맞추기",fit));
    root.replaceChildren(h("div",{class:"graph"},
        h("div",{class:"graph-bar"},project,search,h("div",{attrs:{role:"group","aria-label":"표시할 관계"}},...filters),ended,count,zooms),
        h("div",{class:"graph-body"},canvas,side)));

    function size({svg,drawing}: ReturnType<typeof drawGraph>) {
        // As a style: the page gives every svg the size of an icon, and that wins over attributes.
        svg.style.width = drawing.width * zoom + "px";
        svg.style.height = drawing.height * zoom + "px";
    }
    function scale(next: number, x = canvas.clientWidth / 2, y = canvas.clientHeight / 2) {
        if (!drawn) return;
        const before = zoom;
        zoom = Math.max(.2,Math.min(2.5,next));
        size(drawn);
        canvas.scrollLeft = (canvas.scrollLeft + x) * zoom / before - x;
        canvas.scrollTop = (canvas.scrollTop + y) * zoom / before - y;
    }
    /** Only when asked for: the drawing starts in a size in which the names can be read, and is scrolled. */
    function fit() {
        if (drawn && canvas.clientWidth) scale(Math.max(.5,Math.min(1,(canvas.clientWidth - 4) / (drawn.drawing.width || 1))));
    }
    const nodes = () => [...canvas.querySelectorAll<SVGGElement>(".node")];
    const find = (id: string) => canvas.querySelector<SVGGElement>('.node[data-id="' + CSS.escape(id) + '"]');

    /** Why the drawing is empty, with the way to change that. */
    function nothing(some: boolean) {
        if (!some) return empty("세션을 시작하면 세션끼리의 관계가 여기에 나타납니다.",{title:"아직 세션이 없습니다"});
        if (search.value.trim()) return empty("찾는 말에 맞는 세션이 없습니다.",{action:{label:"찾는 말 지우기",run() {
            search.value = "";
            draw();
            search.focus();
        }}});
        return empty("실행 중인 세션이 없습니다.",{action:{label:"끝난 세션 표시",run() { ended.querySelector("input")!.click(); }}});
    }
    function draw() {
        // Until something was read, the loading state or the failure stays.
        if (shownFor === undefined) return;
        const focused = document.activeElement?.closest?.(".node")?.getAttribute("data-id");
        const {scrollLeft,scrollTop} = canvas;
        drawn = drawGraph(graph,{kinds,hideEnded:!showEnded,search:search.value,projects:projects ?? new Map()});
        const {drawing} = drawn, {hidden} = drawing, all = graph.sessions.length;
        const shown = "세션 " + (all - hidden) + "개" + (hidden ? " · 숨김 " + hidden + "개" : "");
        if (count.textContent !== shown) count.textContent = shown;
        size(drawn);
        canvas.replaceChildren(drawing.nodes.length ? drawn.svg : nothing(all > 0));
        choose(find(selected) ? selected : "");
        if (focused) find(focused)?.focus({preventScroll:true});
        canvas.scrollTo(scrollLeft,scrollTop);
    }
    function choose(id: string) {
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
        drawSide();
    }
    const nameOf = (id: string) => {
        const session = graph.sessions.find(v => v.id === id);
        return session ? session.title + " " + id.slice(0,7) : graph.checkouts.find(c => c.id === id)?.name ?? id.slice(0,7);
    };
    function related(title: string, ids: string[]) {
        return ids.length > 0 && h("div",{},h("h3",{},title),...ids.map(id => row({title:nameOf(id),
            open() { choose(id); find(id)?.scrollIntoView({block:"nearest",inline:"nearest"}); }})));
    }
    function drawSide() {
        const session = graph.sessions.find(s => s.id === selected), checkout = graph.checkouts.find(c => c.id === selected);
        side.hidden = !session && !checkout;
        const close = iconButton("close","선택 해제",() => { const id = selected; choose(""); find(id)?.focus(); });
        const facts = (...lines: [string, Child][]) => h("dl",{},...lines.flatMap(([label,value]) => [h("dt",{},label),h("dd",{},value)]));
        const helpers = (session?.subagents ?? []).map(a => {
            const running = a.state === "running";
            return row({title:a.type || "보조 에이전트",tone:running ? "good" : "off",detail:running ? "실행 중" : "끝남"});
        });
        const pick = (kind: EdgeKind, from: "from" | "to", silent = false) => graph.edges
            .filter(e => e.kind === kind && Boolean(e.silent) === silent && e[from] === selected).map(e => e[from === "from" ? "to" : "from"]);
        const content: Child[] = [];
        if (checkout) content.push(h("header",{},h("h2",{},checkout.name),close),
            facts(["저장소",checkout.repository ?? "확인되지 않음"],["위치",checkout.path || "프로젝트에서 연결을 끊었습니다."]),
            related("이 폴더를 쓰는 세션",pick("uses","to")));
        if (session) {
            const {tone,label} = stateOf(session);
            const elsewhere = session.state === "running" ? "다른 터미널에서 연 세션입니다. 화면은 그 터미널에만 있습니다."
                : "끝난 세션입니다. 출력은 더 이상 보관하지 않습니다.";
            content.push(h("header",{},h("h2",{},session.title),close),
                facts(["상태",h("span",{class:"graph-state"},dot(tone),label)],["도구",runtimes[session.runtime] ?? "확장 · " + session.runtime],
                    ["프로젝트",projects?.get(session.project)]),
                session.external ? h("p",{class:"ui-quiet"},elsewhere)
                    : button("세션 열기",() => app.select({project:session.project,session:session.id}),{kind:"main"}),
                related("만든 세션",pick("created","to")),related("여기서 만든 세션",pick("created","from")),
                related("메시지를 주고받은 세션",[...pick("talks","from"),...pick("talks","to")]),
                related("메시지 연결됨 (주고받은 기록 없음)",[...pick("talks","from",true),...pick("talks","to",true)]),
                related("작업 사본",pick("uses","from")),
                helpers.length > 0 && h("div",{},h("h3",{},"CLI가 알린 보조 에이전트"),...helpers));
        }
        side.replaceChildren(...content.filter((c): c is Node => c instanceof Node));
    }
    canvas.onclick = event => choose((event.target as Element).closest<SVGGElement>(".node")?.dataset.id ?? "");
    canvas.ondblclick = event => {
        const session = graph.sessions.find(s => s.id === (event.target as Element).closest<SVGGElement>(".node")?.dataset.id);
        if (session && !session.external) app.select({project:session.project,session:session.id});
    };
    canvas.onkeydown = event => {
        const current = (event.target as Element).closest<SVGGElement>(".node"), id = current?.dataset.id;
        if (!current || !id) return;
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); return choose(id); }
        if (event.key === "Escape") return choose("");
        const [dx,dy] = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key] ?? [0,0], here = drawn?.drawing.nodes.find(n => n.id === id);
        if (!here || !dx && !dy) return;
        event.preventDefault();
        const next = drawn!.drawing.nodes.map(n => ({n,along:(n.x - here.x) * dx + (n.y - here.y) * dy,off:Math.abs((n.x - here.x) * dy) + Math.abs((n.y - here.y) * dx)}))
            .filter(c => c.along > 0).sort((a,b) => a.along + a.off * 2 - b.along - b.off * 2)[0]?.n;
        if (next) { choose(next.id); find(next.id)?.focus(); }
    };
    canvas.addEventListener("wheel",event => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        const r = canvas.getBoundingClientRect();
        scale(zoom * Math.exp(-event.deltaY / 200),event.clientX - r.left,event.clientY - r.top);
    },{passive:false});

    /** Nothing on the screen may belong to another project than the chosen one. */
    function clear() {
        shownFor = drawn = undefined;
        last = selected = count.textContent = "";
        side.hidden = true;
    }
    /** `asked` by the user, who then hears about a failure again. */
    async function read(asked = false) {
        clearTimeout(timer);
        abort?.abort();
        if (!visible) return;
        if (asked) told = false;
        const mine = abort = new AbortController();
        try {
            const {projects:list} = await app.request<{projects: {id: string; name: string}[]}>("projectList",{},mine.signal);
            const names = new Map(list.map(p => [p.id,p.name]));
            if (!projects || JSON.stringify([...names]) !== JSON.stringify([...projects])) {
                // The first list decides about the project the user comes from.
                const wanted = projects ? project.value : scope.project;
                projects = names;
                setOptions(project,[everyProject,...list.map(p => ({value:p.id,label:p.name}))],wanted);
                last = "";
            }
            const next = await app.request<Graph>("dashboardQuery",{query:"graph",...(project.value ? {project:project.value} : {})},mine.signal);
            if (mine.signal.aborted) return;
            told = false;
            const now = JSON.stringify(next);
            if (shownFor !== project.value) {
                shownFor = project.value;
                last = "";
                canvas.scrollTo(0,0);
            }
            if (now !== last) { last = now; graph = next; draw(); }
        } catch (error) {
            if (mine.signal.aborted) return;
            const again = () => read(true);
            if (shownFor !== project.value) {
                clear();
                showReadingFailure(canvas,app,error,again);
            } else if (!told) {
                // It is read again all the time. Told once is enough.
                told = true;
                app.failed(error,{again});
            }
        }
        // Links between agents and their helpers change without an event.
        if (visible && !mine.signal.aborted) timer = window.setTimeout(() => void read(),5000);
    }
    const unwatch = app.onEvents(["session.*","project.*","agent.*"],() => { if (visible) void read(); });
    return {
        setVisible(next) { if (next === visible) return; visible = next; if (visible) void read(); else { abort?.abort(); clearTimeout(timer); } },
        setScope(next) {
            const moved = next.project && next.project !== scope.project && projects?.has(next.project);
            scope = next;
            if (!moved) return;
            project.value = next.project!;
            if (visible) void read(true);
        },
        dispose() { visible = false; abort?.abort(); clearTimeout(timer); unwatch(); root.replaceChildren(); },
    };
};
