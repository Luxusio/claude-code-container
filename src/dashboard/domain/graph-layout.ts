import type { EdgeKind, Graph, GraphCheckout } from "./graph.js";

type Session = Graph["sessions"][number];
export interface GraphView { kinds: ReadonlySet<EdgeKind>; hideEnded: boolean; search: string; projects: ReadonlyMap<string,string>; /** The session the drawing is about. It stays also after its end. */ own?: string }
export interface Placed { id: string; x: number; y: number; session?: Session; checkout?: GraphCheckout; /** Shown only because a visible session came from it. */ faint: boolean }
export interface Drawing { nodes: Placed[]; edges: {kind: EdgeKind; from: Placed; to: Placed; silent?: true}[]; headers: {text: string; x: number; y: number}[]; width: number; height: number; hidden: number }
export const node = {width:176,height:48};
export const edgeBend = 46;
const gap = {x:40,y:12,tree:22,project:46,edge:16};

/** Trees of the creation relation, packed into columns so that hundreds of sessions stay on a few screens. */
export function layoutGraph(graph: Graph, view: GraphView): Drawing {
    const sessions = new Map(graph.sessions.map(s => [s.id,s])), parents = new Map<string,string>();
    for (const e of graph.edges) if (e.kind === "created" && sessions.has(e.from) && sessions.has(e.to)) parents.set(e.to,e.from);
    const words = view.search.trim().toLowerCase();
    const names = new Map(graph.checkouts.map(c => [c.id,(c.name + " " + (c.repository ?? "")).toLowerCase()])), uses = new Map<string,string[]>();
    for (const e of graph.edges) if (e.kind === "uses") uses.set(e.from,[...uses.get(e.from) ?? [],e.to]);
    const wanted = (s: Session) => (!view.hideEnded || s.id === view.own || s.state !== "exited" && s.state !== "lost")
        && (!words || (s.title + " " + s.id + " " + (view.projects.get(s.project) ?? "") + " " + (uses.get(s.id) ?? []).map(c => names.get(c)).join(" ")).toLowerCase().includes(words));
    const shown = new Map<string,boolean>();
    for (const s of graph.sessions) if (wanted(s)) {
        shown.set(s.id,true);
        for (let id = parents.get(s.id), n = 0; id && !shown.has(id) && n < 1000; id = parents.get(id), n++) shown.set(id,false);
    }
    const children = new Map<string,string[]>(), roots: string[] = [];
    for (const id of sessions.keys()) if (shown.has(id)) {
        const parent = parents.get(id);
        if (parent && shown.has(parent)) children.set(parent,[...children.get(parent) ?? [],id]); else roots.push(id);
    }
    const nodes = new Map<string,Placed>(), headers: Drawing["headers"] = [];
    const put = (id: string, x: number, y: number) => nodes.set(id,{id,x,y,session:sessions.get(id),faint:shown.get(id) === false});
    /** Offsets of one tree. A parent stands beside its first child. */
    function tree(root: string) {
        const places: {id: string; depth: number; row: number}[] = [], seen = new Set<string>();
        let rows = 0, depth = 0;
        const visit = (id: string, level: number) => {
            if (seen.has(id)) return;
            seen.add(id);
            places.push({id,depth:level,row:rows});
            depth = Math.max(depth,level);
            const next = (children.get(id) ?? []).filter(c => !seen.has(c));
            if (!next.length) rows++; else for (const c of next) visit(c,level + 1);
        };
        visit(root,0);
        return {places,width:(depth + 1) * (node.width + gap.x) - gap.x,height:rows * (node.height + gap.y) - gap.y};
    }
    let top = gap.edge, width = 0;
    // A loop in damaged data has no root. Its sessions are drawn as well.
    const reached = new Set<string>(), mark = (id: string) => { if (!reached.has(id)) { reached.add(id); children.get(id)?.forEach(mark); } };
    roots.forEach(mark);
    for (const id of shown.keys()) if (!reached.has(id)) { roots.push(id); mark(id); }
    const placed = new Set<string>();
    for (const project of new Set(graph.sessions.map(s => s.project))) {
        const trees = roots.filter(id => sessions.get(id)!.project === project).map(tree)
            .map(t => ({...t,places:t.places.filter(p => !placed.has(p.id) && placed.add(p.id))})).filter(t => t.places.length);
        if (!trees.length) continue;
        headers.push({text:view.projects.get(project) ?? "프로젝트",x:gap.edge,y:top + 14});
        const start = top + 28, area = trees.reduce((sum,t) => sum + (t.width + gap.x) * (t.height + gap.tree),0);
        const limit = Math.max(...trees.map(t => t.height),Math.sqrt(area) * .75);
        let x = gap.edge, y = 0, column = 0, bottom = 0;
        for (const t of trees) {
            if (y && y + t.height > limit) { x += column + gap.x; y = column = 0; }
            for (const p of t.places) put(p.id,x + p.depth * (node.width + gap.x),start + y + p.row * (node.height + gap.y));
            y += t.height + gap.tree;
            column = Math.max(column,t.width);
            bottom = Math.max(bottom,y - gap.tree);
        }
        let right = x + column;
        if (view.kinds.has("uses")) {
            const band = new Set(trees.flatMap(t => t.places.map(p => p.id)));
            const used = graph.checkouts.filter(c => !nodes.has(c.id) && graph.edges.some(e => e.kind === "uses" && e.to === c.id && band.has(e.from)));
            const step = Math.max(node.height + gap.y,bottom / (used.length || 1));
            for (const [i,c] of used.entries()) nodes.set(c.id,{id:c.id,x:right + gap.x * 2,y:start + i * step,checkout:c,faint:false});
            if (used.length) { right += gap.x * 2 + node.width; bottom = Math.max(bottom,(used.length - 1) * step + node.height); }
        }
        width = Math.max(width,right);
        top = start + bottom + gap.project;
    }
    const edges = graph.edges.flatMap(e => {
        const from = nodes.get(e.from), to = nodes.get(e.to);
        return view.kinds.has(e.kind) && from && to ? [{...e,from,to}] : [];
    });
    // Non-beside curved edges bow left of their endpoints; reserve room so column-0 curves never clip past x=0.
    let minX = gap.edge;
    for (const {from,to} of edges) {
        if (to.x > from.x + node.width) continue;
        const x2 = to.x + node.width > from.x ? to.x : to.x + node.width;
        minX = Math.min(minX,Math.min(from.x,x2) - edgeBend * .75);
    }
    const shift = Math.ceil(Math.max(0,gap.edge - minX));
    if (shift) {
        for (const n of nodes.values()) n.x += shift;
        for (const h of headers) h.x += shift;
        width += shift;
    }
    return {nodes:[...nodes.values()],edges,headers,width:width + gap.edge,height:Math.max(0,top - gap.project + gap.edge),hidden:graph.sessions.length - [...shown.values()].filter(Boolean).length};
}
