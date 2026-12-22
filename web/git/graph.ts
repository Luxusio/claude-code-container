import type { GraphPage, GraphRow } from "../../src/git/domain/model";
import { h, iconButton } from "../ui";
import type { Choice, Choices } from "./choices";
import type { Git } from "./git";
import { VirtualList, wantsMenu } from "./list";
import { short, when } from "./words";

const page = 200, wide = 14, kept = 12, colors = 8, refsShown = 4;
const colorOf = (lane: number) => `var(--lane-${lane % colors + 1})`;
const svg = <K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string,string | number>) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg",tag);
    for (const [key,value] of Object.entries(attributes)) node.setAttribute(key,String(value));
    return node;
};
/** The lines that pass by, end in and leave one commit. */
function lanes(row: GraphRow, height: number, width: number, highlighted: boolean) {
    const x = (lane: number) => 9 + lane * wide, own = x(row.lane), middle = height / 2, node = svg("svg",{width,height,"aria-hidden":"true"});
    const path = (lane: number, d: string) => {
        if (x(lane) < width + wide) node.append(svg("path",{d,stroke:colorOf(lane),"stroke-width":1.7,fill:"none"}));
    };
    for (const lane of row.through) path(lane,`M${x(lane)} 0V${height}`);
    for (const lane of row.into) path(lane,lane === row.lane ? `M${own} 0V${middle}` : `M${x(lane)} 0C${x(lane)} ${middle} ${own} 2 ${own} ${middle}`);
    for (const lane of row.out) path(lane,lane === row.lane ? `M${own} ${middle}V${height}`
        : `M${own} ${middle}C${own} ${height - 2} ${x(lane)} ${middle} ${x(lane)} ${height}`);
    node.append(svg("circle",{cx:Math.min(own,width - 4),cy:middle,r:highlighted ? 5 : 4,fill:row.parents.length > 1 ? "var(--bg)" : colorOf(row.lane),
        stroke:colorOf(row.lane),"stroke-width":2}));
    return node;
}
export interface GraphHost {
    load(input: {graph?: string; scope: "all" | "head"; from: number; count: number; locate?: string}): Promise<GraphPage>;
    /** Undefined: the uncommitted changes. */
    select(sha: string | undefined, compareWith: string | undefined, keys: boolean): void;
    choices: Choices;
    menu(row: GraphRow, at: HTMLElement): void;
    attempt: Git["attempt"];
    /** The server was replaced and the history moved on. */
    replaced(): void;
    /** The commit that was sought is on no line. */
    absent(): void;
}
/** The history as one long list. Pages are loaded when they come into view and dropped again later. */
export class GraphView {
    readonly body = h("div",{class:"git-graph",tabIndex:0,attrs:{role:"listbox","aria-label":"커밋 그래프","aria-multiselectable":"true"},
        onkeydown:event => this.key(event)});
    private readonly list = new VirtualList(this.body,28,i => this.draw(i),(from,to) => this.need(from,to));
    private readonly pages = new Map<number,GraphRow[]>();
    private readonly loading = new Set<number>();
    /** The lines of the commits of this history that were read so far. They stay known when their page is dropped. */
    private readonly lines = new Map<string,number>();
    private graph: string | undefined;
    private total = 0;
    private lanes = 1;
    private other: string | undefined;
    selected: string | undefined;
    /** The selected commit was chosen elsewhere, and its line is not known yet. Any reading of the history finds it. */
    private sought = false;
    changes = 0;
    scope: "all" | "head" = "all";
    constructor(private readonly host: GraphHost) {}
    /** The selected commit, and the one it is compared with. */
    get chosen() { return [this.selected,this.other].filter(sha => sha !== undefined); }
    /** The commit that was chosen last. The place in the list goes with it. */
    private get last() { return this.other ?? this.selected; }

    private key(event: KeyboardEvent) {
        if (event.target !== this.body) return;
        const next = this.list.target(event.key), {at} = this.list;
        if (next !== undefined) {
            this.list.show(next);
            this.choose(next,false,true);
        } else if (event.key === "Enter") this.choose(at);
        else if (wantsMenu(event)) {
            const row = this.get(at - 1), line = this.list.row(at);
            if (row && line) this.host.menu(row,line);
        } else return;
        event.preventDefault();
    }
    /** There is a history to draw, even if it is an old one. */
    get known() { return this.graph !== undefined; }
    /** Reads the history again. The selected commit and the place in the list stay. */
    async reload(current: Choice): Promise<GraphPage | undefined> {
        const held = this.graph, locate = this.last;
        const first = await this.host.load({scope:this.scope,from:0,count:1,...(locate ? {locate} : {})});
        if (!current()) return;
        // Another commit was chosen meanwhile. Its line in this history is needed as well.
        if (this.last && this.last !== locate) return this.reload(current);
        const {list} = this, line = first.at === undefined ? undefined : first.at + 1;
        // Now, because the user may have scrolled meanwhile.
        const top = this.body.scrollTop, before = locate && this.lines.get(locate);
        // Rows of the former history do not fit into this one.
        this.host.choices.change("graph");
        this.graph = first.graph;
        this.total = first.total;
        this.forget();
        if (locate && line) this.lines.set(locate,line);
        list.reset(this.total + 1);
        // Nothing is chosen any more.
        if (this.last !== locate) return first;
        const {sought} = this;
        this.sought = false;
        // A commit without a line stays selected: its details are shown or on their way.
        if (line) {
            list.at = line;
            if (sought || !held) list.show(line,true);
            // Only the way of one and the same commit tells how far the lines moved.
            else if (before) this.body.scrollTop = top + (line - before) * list.height;
        } else if (sought) this.host.absent();
        this.redraw();
        return first;
    }
    private forget() {
        this.pages.clear();
        this.loading.clear();
        this.lines.clear();
    }
    /** What is selected stays. */
    clear() {
        this.host.choices.change("graph");
        this.graph = undefined;
        this.total = 0;
        this.lanes = 1;
        this.forget();
        this.list.at = 0;
        this.body.scrollTop = 0;
        this.list.reset(0);
    }
    setChanges(count: number) {
        this.changes = count;
        this.redraw();
    }
    /** Marks one commit, two that are compared, or none. Only `Detail` decides which. The keys go on from there. */
    mark(sha?: string, other?: string) {
        const before = this.last;
        this.selected = sha;
        this.other = other;
        // Turning to the commit that was found does not end the way to its line.
        if (this.last !== before) this.sought = false;
        const line = this.last && this.lines.get(this.last);
        if (line) this.list.at = line;
        this.redraw();
    }
    /** The selected commit was chosen elsewhere. The next reading brings it into view. */
    seek() { this.sought = true; }
    /** Brings the current line into view. */
    reveal() { this.list.show(this.list.at); }
    redraw() { this.list.reset(this.graph === undefined ? 0 : this.total + 1); }

    private get(i: number) { return this.pages.get(Math.floor(i / page))?.[i % page]; }
    private need(from: number, to: number) {
        if (this.graph === undefined || !this.total) return;
        const last = Math.floor(Math.max(0,to - 2) / page);
        for (let p = Math.max(0,Math.floor((from - 1) / page)); p <= last && p * page < this.total; p++)
            if (!this.pages.has(p) && !this.loading.has(p)) void this.load(p);
    }
    private async load(p: number): Promise<void> {
        const choice = this.host.choices.now("graph");
        this.loading.add(p);
        const read = await this.host.attempt("commits " + p,async current => {
            const {graph,rows} = await this.host.load({graph:this.graph,scope:this.scope,from:p * page,count:page});
            if (!current()) return;
            this.loading.delete(p);
            if (graph !== this.graph) return this.host.replaced();
            this.pages.set(p,rows);
            rows.forEach((row,i) => this.lines.set(row.sha,p * page + i + 1));
            for (const row of rows) this.lanes = Math.max(this.lanes,row.lane + 1,...row.through.map(l => l + 1),...row.out.map(l => l + 1));
            for (const key of this.pages.keys()) {
                if (this.pages.size <= kept) break;
                if (Math.abs(key - p) > 2) this.pages.delete(key);
            }
            this.redraw();
        },{again:() => this.load(p),choice});
        if (!read) this.loading.delete(p);
    }
    private choose(i: number, compare = false, keys = false) {
        this.list.at = i;
        const sha = i ? this.get(i - 1)?.sha : undefined;
        // A line that is still being loaded is nothing to choose yet.
        if (i && !sha) return this.redraw();
        // It was chosen here, so it is in view.
        this.sought = false;
        if (compare && sha && this.selected && this.selected !== sha) this.host.select(this.selected,sha,keys);
        else this.host.select(sha,undefined,keys);
    }
    private draw(i: number) {
        const width = Math.min(Math.max(1,this.lanes) * wide + 10,Math.max(60,this.body.clientWidth * 0.3)), data = this.get(i - 1);
        const space = h("span",{class:"lanes"});
        space.style.width = width + "px";
        if (i === 0) return h("div",{class:"changes",attrs:{role:"option","aria-selected":String(!this.selected)},onclick:() => this.choose(0)},
            space,h("span",{class:"subject"},this.changes ? `작업 중인 변경 ${this.changes}개` : "작업 중인 변경 없음"));
        if (!data) return h("div",{attrs:{role:"option","aria-selected":"false"}},h("span",{class:"loading"},"불러오는 중…"));
        const {refs} = data, more = iconButton("more","커밋 메뉴",event => {
            event.stopPropagation();
            this.host.menu(data,more);
        });
        more.classList.add("more");
        more.tabIndex = -1;
        space.append(lanes(data,this.list.height,width,refs.some(r => r.current)));
        return h("div",{attrs:{role:"option","aria-selected":String(this.chosen.includes(data.sha))},
            onclick:event => this.choose(i,event.metaKey || event.ctrlKey),
            oncontextmenu:event => {
                event.preventDefault();
                this.host.menu(data,more);
            }},
        space,...refs.slice(0,refsShown).map(r => h("span",{class:"ref " + r.kind + (r.current ? " now" : ""),title:r.name},r.name)),
        refs.length > refsShown && h("span",{class:"ref",title:refs.map(r => r.name).join("\n")},"+" + (refs.length - refsShown)),
        h("span",{class:"subject",title:data.subject},data.subject || "(제목 없음)"),h("span",{class:"author"},data.author),
        h("span",{class:"when"},when(data.at)),h("code",{},short(data.sha)),more);
    }
    dispose() { this.list.dispose(); }
}
