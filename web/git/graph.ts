import type { GraphPage, GraphRow } from "../../src/git/domain/model";
import { el, move, time, VirtualList } from "./dom";

const page = 200, wide = 14, kept = 12;
const colors = ["#8db7fb","#83cba4","#e6be61","#d79af0","#f29c9e","#71d0d8","#c5cc6b","#f0a56b"];
const svg = <K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string,string | number>) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg",tag);
    for (const [key,value] of Object.entries(attributes)) node.setAttribute(key,String(value));
    return node;
};
function lanes(row: GraphRow, height: number, width: number, highlighted: boolean) {
    const x = (lane: number) => 9 + lane * wide, middle = height / 2, node = svg("svg",{width,height,"aria-hidden":"true"});
    // The page gives every other drawing the size of an icon.
    node.style.width = width + "px"; node.style.height = height + "px";
    const path = (d: string, lane: number) => node.append(svg("path",{d,stroke:colors[lane % colors.length],"stroke-width":1.7,fill:"none"}));
    const visible = (lane: number) => x(lane) < width + wide;
    for (const lane of row.through) if (visible(lane)) path(`M${x(lane)} 0V${height}`,lane);
    for (const lane of row.into) if (visible(lane)) path(lane === row.lane ? `M${x(lane)} 0V${middle}` : `M${x(lane)} 0C${x(lane)} ${middle} ${x(row.lane)} 2 ${x(row.lane)} ${middle}`,lane);
    for (const lane of row.out) if (visible(lane)) path(lane === row.lane ? `M${x(lane)} ${middle}V${height}` : `M${x(row.lane)} ${middle}C${x(row.lane)} ${height - 2} ${x(lane)} ${middle} ${x(lane)} ${height}`,lane);
    node.append(svg("circle",{cx:Math.min(x(row.lane),width - 4),cy:middle,r:highlighted ? 5 : 4,fill:row.parents.length > 1 ? "#19191a" : colors[row.lane % colors.length],stroke:colors[row.lane % colors.length],"stroke-width":2}));
    return node;
}
export interface GraphHost {
    load(input: {graph?: string; scope: "all" | "head"; from: number; count: number; locate?: string}): Promise<GraphPage>;
    /** Undefined: the uncommitted changes. */
    select(sha: string | undefined, compareWith: string | undefined, keys: boolean): void;
    menu(row: GraphRow, at: HTMLElement): void;
    failed(error: unknown): void;
}
/** The history as one long list. Pages are loaded when they come into view and dropped again later. */
export class GraphView {
    readonly body = el("div",{class:"git-graph",tabIndex:0,role:"listbox","aria-label":"커밋 그래프"});
    private readonly list = new VirtualList(this.body,26,i => this.draw(i),(from,to) => this.need(from,to));
    private readonly pages = new Map<number,GraphRow[]>();
    private readonly loading = new Set<number>();
    private graph: string | undefined;
    private total = 0;
    private generation = 0;
    private at = 0;
    private lanes = 1;
    selected: string | undefined;
    private other: string | undefined;
    get chosen() { return [this.selected,this.other].filter(sha => sha !== undefined); }
    changes = 0;
    scope: "all" | "head" = "all";
    constructor(private readonly host: GraphHost) {
        this.body.addEventListener("keydown",e => {
            const next = move(e.key,this.at,this.list);
            if (next !== undefined) { this.at = next; this.list.show(next); this.choose(next,false,true); }
            else if (e.key === "Enter") this.choose(this.at);
            else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) { const row = this.get(this.at - 1), at = this.list.row(this.at); if (row && at) this.host.menu(row,at); }
            else return;
            e.preventDefault();
        });
    }
    /** Reads the history again. The selected commit and the place in the list stay. */
    async reload(locate = this.selected, center = false) {
        const mine = ++this.generation, top = this.body.scrollTop, held = this.graph;
        const first = await this.host.load({scope:this.scope,from:0,count:1,...(locate ? {locate} : {})});
        if (mine !== this.generation) return;
        const offset = locate && held && first.at !== undefined ? (first.at + 1 - this.at) * this.list.height : 0;
        this.graph = first.graph; this.total = first.total; this.pages.clear(); this.loading.clear();
        this.list.reset(this.total + 1);
        if (first.at !== undefined) {
            this.at = first.at + 1; this.selected = locate;
            if (center || !held) this.list.show(this.at,true); else { this.body.scrollTop = top + offset; this.redraw(); }
        } else { if (locate) this.selected = undefined; this.at = Math.min(this.at,this.total); this.redraw(); }
        return first;
    }
    clear() { this.generation++; this.graph = undefined; this.total = 0; this.selected = this.other = undefined; this.at = 0; this.lanes = 1; this.pages.clear(); this.loading.clear(); this.body.scrollTop = 0; this.list.reset(0); }
    setChanges(count: number) { this.changes = count; this.redraw(); }
    /** Brings the current line into view. */
    /** Marks one commit, or none, without asking for it. */
    mark(sha: string | undefined) {
        this.selected = sha;
        this.other = undefined;
        this.redraw();
    }
    reveal() { this.list.show(this.at); }
    redraw() { this.list.reset(this.graph === undefined ? 0 : this.total + 1); }
    private get(i: number) { return this.pages.get(Math.floor(i / page))?.[i % page]; }
    private need(from: number, to: number) {
        if (this.graph === undefined || !this.total) return;
        for (let p = Math.max(0,Math.floor((from - 1) / page)); p <= Math.floor(Math.max(0,to - 2) / page) && p * page < this.total; p++) {
            if (this.pages.has(p) || this.loading.has(p)) continue;
            const mine = this.generation;
            this.loading.add(p);
            this.host.load({graph:this.graph,scope:this.scope,from:p * page,count:page}).then(result => {
                if (mine !== this.generation) return;
                this.loading.delete(p);
                // The server was replaced and the history moved on. Start again at the same commit.
                if (result.graph !== this.graph) return void this.reload().catch(this.host.failed);
                this.pages.set(p,result.rows);
                for (const row of result.rows) this.lanes = Math.max(this.lanes,row.lane + 1,...row.through.map(l => l + 1),...row.out.map(l => l + 1));
                for (const key of this.pages.keys()) { if (this.pages.size <= kept) break; if (Math.abs(key - p) > 2) this.pages.delete(key); }
                this.redraw();
            },error => { if (mine === this.generation) { this.loading.delete(p); this.host.failed(error); } });
        }
    }
    private choose(i: number, compare = false, keys = false) {
        this.at = i;
        if (i === 0) { this.selected = this.other = undefined; this.host.select(undefined,undefined,keys); }
        else {
            const row = this.get(i - 1);
            if (!row) return this.redraw();
            if (compare && this.selected && this.selected !== row.sha) { this.other = row.sha; this.host.select(this.selected,row.sha,keys); }
            else { this.selected = row.sha; this.other = undefined; this.host.select(row.sha,undefined,keys); }
        }
        this.redraw();
    }
    private draw(i: number) {
        const width = Math.min(Math.max(1,this.lanes) * wide + 10,Math.max(60,this.body.clientWidth * 0.3));
        if (i === 0) {
            const row = el("div",{role:"option","aria-selected":String(!this.selected),class:"changes" + (this.at === 0 ? " current" : ""),onclick:() => this.choose(0)},
                el("span",{class:"lanes"}),el("span",{class:"subject"},this.changes ? `작업 중인 변경 ${this.changes}개` : "작업 중인 변경 없음"));
            (row.firstChild as HTMLElement).style.width = width + "px";
            return row;
        }
        const data = this.get(i - 1), chosen = data && (data.sha === this.selected || data.sha === this.other);
        const row = el("div",{role:"option","aria-selected":String(chosen ?? false),class:i === this.at ? "current" : ""});
        if (!data) { row.append(el("span",{class:"loading"},"불러오는 중…")); return row; }
        const graph = el("span",{class:"lanes"},lanes(data,this.list.height,width,data.refs.some(r => r.current)));
        const more = el("button",{type:"button",class:"more","aria-label":"커밋 메뉴",tabIndex:-1,onclick:e => { e.stopPropagation(); this.host.menu(data,more); }},"⋯");
        row.append(graph,...data.refs.slice(0,4).map(r => el("span",{class:"ref " + r.kind + (r.current ? " now" : ""),title:r.name},r.name)),
            ...(data.refs.length > 4 ? [el("span",{class:"ref",title:data.refs.map(r => r.name).join("\n")},"+" + (data.refs.length - 4))] : []),
            el("span",{class:"subject",title:data.subject},data.subject || "(제목 없음)"),el("span",{class:"author"},data.author),el("span",{class:"when"},time(data.at)),el("code",{},data.sha.slice(0,8)),more);
        row.onclick = e => this.choose(i,e.metaKey || e.ctrlKey);
        row.oncontextmenu = e => { e.preventDefault(); this.host.menu(data,more); };
        return row;
    }
    dispose() { this.generation++; this.list.dispose(); }
}
