import "./panel.css";
import { helperWords } from "../../src/agent/domain/index.js";
import { around, type EdgeKind, type Graph, type Unread } from "../../src/dashboard/domain/index.js";
import type { App, Panel, PanelModule, Scope } from "../app/contract";
import { runtimes } from "../app/labels";
import { createReading } from "../app/reading";
import { unreadLine } from "../app/unread";
import { button, dot, empty, h, iconButton, input, lateDrawing, restFocus, row, select, setButton, setOptions, toggle, type Child } from "../ui";
import { closePopoverSilently } from "../ui/molecules/float";
import { drawGraph, stateOf } from "./draw";
import "../app/icons";
import "./icons";

const relations: [EdgeKind, string][] = [["created","생성"],["talks","통신"],["uses","작업 사본"]];
const everyProject = {value:"",label:"모든 프로젝트"};
/** The choice that stands for one session and what belongs to it. Beside it are the IDs of projects. */
const only = (session: string) => "session:" + session;

export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, first: Scope): Panel => {
    let selected = "", zoom = 1, showEnded = false;
    /** The session this panel lies below, if it does. */
    let own = first.session;
    /** That session, a chosen project, or "" for all. The first list decides whether the project the user comes from is there. */
    let chosen = own ? only(own) : first.project ?? "", asked = first.project;
    const aboutOwn = () => own !== undefined && chosen === only(own);
    let unread: Unread[] = [];
    let graph: Graph = {sessions:[],checkouts:[],edges:[]};
    let projects: Map<string,string> | undefined, drawn: ReturnType<typeof drawGraph> | undefined;
    const kinds = new Set<EdgeKind>(["created","talks"]);
    const canvas = h("div",{class:"graph-canvas"}), problem = h("div"), missing = unreadLine(app);
    const side = h("div",{class:"graph-side",hidden:true,ariaLabel:"선택한 항목",attrs:{role:"complementary"}});
    const search = input({type:"search",placeholder:"세션, 프로젝트, 폴더 찾기",label:"세션 관계에서 찾기",oninput:() => drawing.now()});
    const project = select([everyProject],{label:"보여 줄 범위",onchange:turnTo,onclose:() => flushOffer()});
    const ended = toggle("끝난 세션 표시",{onchange(on) { showEnded = on; drawing.now(); }});
    const count = h("span",{class:"ui-quiet",attrs:{role:"status"}});
    const filters = relations.map(([kind,label]) => {
        const made: HTMLButtonElement = button(label,() => {
            if (!kinds.delete(kind)) kinds.add(kind);
            setButton(made,{pressed:kinds.has(kind)});
            drawing.now();
        },{pressed:kinds.has(kind)});
        // The line explains the drawing at the same time.
        made.prepend(h("i",{class:"graph-line " + kind,attrs:{"aria-hidden":"true"}}));
        return made;
    });
    const zooms = h("div",{class:"graph-zoom"},iconButton("minus","축소",() => scale(zoom / 1.25)),iconButton("plus","확대",() => scale(zoom * 1.25)),
        iconButton("fit","너비에 맞추기",fit));
    root.replaceChildren(h("div",{class:"graph"},
        h("div",{class:"graph-bar"},project,search,h("div",{attrs:{role:"group","aria-label":"표시할 관계"}},...filters),ended,count,zooms),problem,missing.root,
        h("div",{class:"graph-body"},canvas,side)));
    /** News that came while the user held something here. Drawn anew, it would never get the click. */
    const body = canvas.parentElement!;
    let disposed = false;
    const drawing = lateDrawing(body,() => { if (!disposed) draw(); });
    const selectBusy = () => project.getAttribute("aria-expanded") === "true";
    let pendingOffer = false;
    const flushOffer = () => {
        if (disposed || !pendingOffer || selectBusy()) return;
        pendingOffer = false;
        offer(chosen);
    };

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
        if (!some && unread.length) return empty("읽은 프로젝트에는 아직 세션이 없습니다.");
        if (!some) return empty("세션을 시작하면 세션끼리의 관계가 여기에 나타납니다.",{title:"아직 세션이 없습니다"});
        if (search.value.trim()) return empty("찾는 말에 맞는 세션이 없습니다.",{action:{label:"찾는 말 지우기",run() {
            search.value = "";
            drawing.now();
            search.focus();
        }}});
        return empty("실행 중인 세션이 없습니다.",{action:{label:"끝난 세션 표시",run() { ended.querySelector("input")!.click(); }}});
    }
    function draw() {
        if (disposed || !relationsOf.value()) return;
        const at = document.activeElement, inCanvas = !!at && canvas.contains(at);
        const focused = at?.closest?.(".node")?.getAttribute("data-id");
        const {scrollLeft,scrollTop} = canvas;
        drawn = drawGraph(graph,{kinds,hideEnded:!showEnded,search:search.value,projects:projects ?? new Map(),...(aboutOwn() ? {own} : {})});
        const {drawing} = drawn, {hidden} = drawing, all = graph.sessions.length;
        const shown = "세션 " + (all - hidden) + "개" + (hidden ? " · 숨김 " + hidden + "개" : "");
        if (count.textContent !== shown) count.textContent = shown;
        size(drawn);
        canvas.replaceChildren(drawing.nodes.length ? drawn.svg : nothing(all > 0));
        if (aboutOwn() && all === 1 && drawing.nodes.length)
            canvas.append(h("p",{class:"graph-alone"},"아직 이어진 세션이 없습니다. 이 세션이 다른 세션을 만들거나 메시지를 주고받으면 여기에 나타납니다."));
        choose(find(selected) ? selected : "");
        const again = focused && find(focused), now = document.activeElement;
        if (again) again.focus({preventScroll:true});
        else if (focused || inCanvas && (!now || now === document.body || !now.isConnected)) restFocus(canvas);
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
            const own = n.dataset.id!, picked = own === id;
            n.classList.toggle("selected",picked);
            n.setAttribute("aria-pressed",String(picked));
            n.classList.toggle("near",near.has(own));
            n.setAttribute("tabindex",picked || !id && i === 0 ? "0" : "-1");
        }
        drawSide();
    }
    const nameOf = (id: string) => {
        const session = graph.sessions.find(v => v.id === id);
        return session ? session.title + " " + id.slice(0,7) : graph.checkouts.find(c => c.id === id)?.name ?? id.slice(0,7);
    };
    function related(title: string, ids: string[]) {
        return ids.length > 0 && h("div",{},h("h3",{},title),...ids.map(id => row({title:nameOf(id),data:{key:`rel ${title} ${id}`},
            open() { const node = find(id); if (!node) return; choose(id); node.focus({preventScroll:true}); node.scrollIntoView({block:"nearest",inline:"nearest"}); }})));
    }
    function drawSide() {
        const session = graph.sessions.find(s => s.id === selected), checkout = graph.checkouts.find(c => c.id === selected);
        side.hidden = !session && !checkout;
        const close = iconButton("close","선택 해제",() => { const id = selected; choose(""); const node = find(id); if (node) node.focus(); else restFocus(canvas); },{data:{key:"close"}});
        const facts = (...lines: [string, Child][]) => h("dl",{},...lines.flatMap(([label,value]) => [h("dt",{},label),h("dd",{},value)]));
        const helpers = (session?.subagents ?? []).map(a => {
            const {tone,label} = helperWords(a);
            return row({title:a.type || "보조 에이전트",tone,detail:label});
        });
        const visible = new Set(drawn?.drawing.nodes.map(n => n.id));
        const pick = (kind: EdgeKind, from: "from" | "to", silent = false) => graph.edges
            .filter(e => e.kind === kind && Boolean(e.silent) === silent && e[from] === selected).map(e => e[from === "from" ? "to" : "from"]).filter(id => visible.has(id));
        const content: Child[] = [];
        if (checkout) content.push(h("header",{},h("h2",{},checkout.name),close),
            facts(["저장소",checkout.repository ?? "확인되지 않음"],["위치",checkout.path || "프로젝트에서 연결을 끊었습니다."]),
            related("이 폴더를 쓰는 세션",pick("uses","to")));
        if (session) {
            const {tone,label,text} = stateOf(session);
            content.push(h("header",{},h("h2",{},session.title),close),
                facts(["상태",h("span",{class:"graph-state"},dot(tone),label)],["도구",Object.hasOwn(runtimes,session.runtime) ? runtimes[session.runtime] : "플러그인"],
                    ["프로젝트",projects?.get(session.project)]),
                session.external ? h("p",{class:"ui-quiet"},text)
                    : session.id !== own && button("세션 열기",() => app.select({project:session.project,session:session.id}),{kind:"main",data:{key:"open"}}),
                related("만든 세션",pick("created","to")),related("여기서 만든 세션",pick("created","from")),
                related("메시지를 주고받은 세션",[...new Set([...pick("talks","from"),...pick("talks","to")])]),
                related("메시지 연결됨 (주고받은 기록 없음)",[...new Set([...pick("talks","from",true),...pick("talks","to",true)])]),
                related("작업 사본",pick("uses","from")),
                helpers.length > 0 && h("div",{},h("h3",{},"AI 도구가 알린 보조 에이전트"),...helpers));
        }
        const wordsOf = (e: Element) => e.getAttribute("aria-label") ?? e.textContent, at = document.activeElement, pressed = at && side.contains(at) ? wordsOf(at) : undefined;
        side.replaceChildren(...content.filter((c): c is Node => c instanceof Node));
        // The keys stay on the same button when something about the session has changed.
        if (pressed === undefined) return;
        const same = [...side.querySelectorAll("button")].find(e => wordsOf(e) === pressed);
        if (same) same.focus({preventScroll:true}); else restFocus(side.querySelector("h2") ?? canvas);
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
        if (event.key === "Escape" && selected) { event.preventDefault(); event.stopPropagation(); return choose(""); }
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

    const reading = createReading(app), relationsOf = reading.reader({of:() => chosen,place:problem,events:["session.*","project.*","agent.*"],
        // Links between agents and their helpers change without an event.
        every:5000,
        async read(wanted,signal) {
            const {projects} = await app.request("projectList",{},signal);
            const session = own !== undefined && wanted === only(own) ? own : undefined;
            const from = session !== undefined || projects.some(p => p.id === wanted) ? wanted : "";
            // Sessions of different projects can talk to each other, so those of one session are looked for everywhere.
            const graph = await app.request<Graph & {unread?: Unread[]}>("dashboardQuery",{query:"graph",...(from && session === undefined ? {project:from} : {})},signal);
            return {projects,from,unread:graph.unread ?? [],graph:session === undefined ? graph : around(graph,session)};
        },
        draw(now) {
            missing.show(unread = now?.unread ?? []);
            if (!now) {
                const at = document.activeElement, held = !!at && (canvas.contains(at) || side.contains(at));
                // Another project is another drawing. It starts at its beginning.
                drawn = undefined;
                selected = count.textContent = "";
                side.hidden = true;
                canvas.replaceChildren();
                if (held) restFocus(canvas);
                return;
            }
            const names = new Map(now.projects.map(p => [p.id,p.name]));
            const changed = !projects || JSON.stringify([...names]) !== JSON.stringify([...projects]);
            projects = names;
            chosen = now.from;
            if (changed || now.from !== project.value || pendingOffer) {
                if (selectBusy()) pendingOffer = true;
                else offer(now.from);
            }
            graph = now.graph;
            drawing.late();
        }});
    function offer(value: string) {
        pendingOffer = false;
        setOptions(project,[...(own ? [{value:only(own),label:"이 세션"}] : []),everyProject,...[...projects ?? []].map(([value,label]) => ({value,label}))],value);
    }
    function turnTo(next: string) {
        if (next.startsWith("session:") && next !== (own ? only(own) : "")) return;
        chosen = next;
        reading.moved();
    }
    function closeProject() {
        const popover = project.popoverTargetElement as HTMLElement | null;
        if (popover?.matches?.(":popover-open")) closePopoverSilently(popover);
        project.setAttribute("aria-expanded","false");
    }
    return reading.panel({
        setVisible(visible) { if (!visible) closeProject(); },
        setScope({project:next,session}) {
            if (session !== own) {
                // Whoever looks at more than one session goes on with that.
                const follows = own === undefined || aboutOwn();
                own = session;
                if (follows) asked = next;
                const turned = follows ? session ? only(session) : next ?? "" : chosen;
                chosen = turned;
                if (selectBusy()) pendingOffer = true;
                else offer(turned);
                if (!follows && selected) drawSide();
                return turnTo(turned);
            }
            if (session) return;
            if (!next || next === asked) return;
            if (projects && !projects.has(next)) return;
            asked = next;
            chosen = next;
            if (selectBusy()) pendingOffer = true;
            else project.value = next;
            turnTo(next);
        },
        dispose() { disposed = true; closeProject(); root.replaceChildren(); },
    });
};
