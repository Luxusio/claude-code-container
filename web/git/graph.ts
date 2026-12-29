import type { GraphPage, GraphRow } from "../../src/git/domain/model";
import { h, icon, iconButton, skeleton } from "../ui";
import type { Choice, Choices } from "./choices";
import type { Git } from "./git";
import { VirtualList, wantsMenu } from "./list";
import { short, when } from "./words";

const page = 200, wide = 20, kept = 12, colors = 8, size = 8.5;
/** From this width on the names of branches have a column of their own. The style sheet has the same number. */
const roomy = 560;
const colorOf = (lane: number) => `var(--lane-${lane % colors + 1})`;
const svg = <K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string,string | number>) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg",tag);
    for (const [key,value] of Object.entries(attributes)) node.setAttribute(key,String(value));
    return node;
};
const x = (lane: number) => 13 + lane * wide;
/** The uncommitted changes: an empty circle, and the line from there to the present commit. */
function work(height: number, width: number, leads: boolean) {
    const node = svg("svg",{width,height,"aria-hidden":"true"}), middle = height / 2;
    node.append(svg("circle",{cx:x(0),cy:middle,r:size,class:"work"}));
    if (leads) node.append(svg("path",{d:`M${x(0)} ${middle + size}V${height}`,class:"work"}));
    return node;
}
/** The lines that pass by, end in and leave one commit. `above`: the first lane still waits for the present commit here, and has a
 *  line only if there are uncommitted changes. */
function lanes(row: GraphRow, height: number, width: number, above: "" | "empty" | "work") {
    const own = x(row.lane), middle = height / 2, node = svg("svg",{width,height,"aria-hidden":"true"}), color = colorOf(row.lane);
    const path = (lane: number, d: string, into = false) => {
        const waits = lane === 0 && above && into;
        if (x(lane) >= width + wide || (waits && above === "empty")) return;
        node.append(svg("path",waits ? {d,class:"work"} : {d,stroke:colorOf(lane),"stroke-width":2,fill:"none"}));
    };
    if (row.refs.length) node.append(svg("path",{d:`M0 ${middle}H${own}`,stroke:color,class:"link"}));
    for (const lane of row.through) path(lane,`M${x(lane)} 0V${height}`,true);
    for (const lane of row.into) path(lane,lane === row.lane ? `M${own} 0V${middle}` : `M${x(lane)} 0C${x(lane)} ${middle} ${own} 2 ${own} ${middle}`,true);
    for (const lane of row.out) path(lane,lane === row.lane ? `M${own} ${middle}V${height}`
        : `M${own} ${middle}C${own} ${height - 2} ${x(lane)} ${middle} ${x(lane)} ${height}`);
    const cx = Math.min(own,width - size - 2);
    if (row.refs.some(r => r.kind === "stash")) node.append(svg("rect",{x:cx - 7,y:middle - 7,width:14,height:14,rx:3,class:"box",stroke:color}));
    else if (row.parents.length > 1) node.append(svg("circle",{cx,cy:middle,r:4.5,fill:color}));
    else {
        const letter = svg("text",{x:cx,y:middle,"text-anchor":"middle","dominant-baseline":"central"});
        letter.textContent = [...row.author.trim()][0]?.toUpperCase() ?? "";
        node.append(svg("circle",{cx,cy:middle,r:size,fill:color}),letter);
    }
    if (row.refs.some(r => r.current)) node.append(svg("circle",{cx,cy:middle,r:size + 2.500,fill:"none",stroke:color,"stroke-width":1.500}));
    return node;
}
export interface GraphHost {
    load(input: {graph?: string; scope: "all" | "head"; from: number; count: number; locate?: string}): Promise<GraphPage>;
    /** Undefined: the uncommitted changes. */
    select(sha: string | undefined, compareWith: string | undefined, keys: boolean): void;
    choices: Choices;
    menu(row: GraphRow, at: HTMLElement): void;
    /** The names beside a commit, `most` of them. */
    labels(refs: GraphRow["refs"], most: number): Node[];
    /** Changed files of the folder. `more`: at least so many. */
    changes(): {edited: number; added: number; removed: number; more: boolean};
    /** The uncommitted changes are shown beside the history. */
    working(): boolean;
    attempt: Git["attempt"];
    /** The server was replaced and the history moved on. */
    replaced(): void;
    /** The commit that was sought is on no line. */
    absent(): void;
    /** The history is being read again already. */
    reading(): boolean;
}
/** The history as one long list. Pages are loaded when they come into view and dropped again later. */
export class GraphView {
    readonly body = h("div",{class:"git-graph",tabIndex:0,attrs:{role:"listbox","aria-label":"커밋 그래프","aria-multiselectable":"true"},
        onkeydown:event => this.key(event)});
    private readonly list = new VirtualList(this.body,28,i => this.draw(i),(from,to) => this.need(from,to));
    private readonly pages = new Map<number,GraphRow[]>();
    private readonly loading = new Set<number>();
    /** The lines of the commits of this history that were read so far. They stay known when their page is dropped.
     *  Undefined: this history does not have the commit. */
    private readonly lines = new Map<string,number | undefined>();
    private graph: string | undefined;
    private total = 0;
    private lanes = 1;
    private other: string | undefined;
    selected: string | undefined;
    /** The selected commit was chosen elsewhere and has to come into view. The next answer about its line does it. */
    private sought = false;
    /** The user went to the line at the cursor before its commit was read. It is chosen as soon as it is there. */
    private going: {compare: boolean; keys: boolean} | undefined;
    /** The question for the line of the selected commit that is on its way. */
    private asked: Choice | undefined;
    /** The line where the present commit begins to use the first lane. */
    private work: number | undefined;
    /** Drawn for this room. */
    private broad = false;
    private readonly room = new ResizeObserver(() => { if (this.broad !== this.body.clientWidth >= roomy && this.body.clientWidth) this.redraw(); });
    scope: "all" | "head" = "all";
    constructor(private readonly host: GraphHost) { this.room.observe(this.body); }
    /** The selected commit, and the one it is compared with. */
    get chosen() { return [this.selected,this.other].filter(sha => sha !== undefined); }
    /** The commit that was chosen last. The place in the list goes with it. */
    private get last() { return this.other ?? this.selected; }
    /** The cursor belongs to the selected commit, and its line in this history was not read yet. */
    private get unplaced() { return this.last !== undefined && !this.going && !this.lines.has(this.last); }

    private key(event: KeyboardEvent) {
        if (event.target !== this.body) return;
        const {at,lost} = this.list, next = this.list.target(event.key);
        if (next !== undefined) {
            this.list.go(next);
            this.choose(next,false,true);
        } else if (this.list.waits(event.key)) void this.find();
        // There is no commit at the cursor that could be opened.
        else if (lost) return;
        else if (event.key === "Enter") this.choose(at);
        else if (wantsMenu(event)) {
            const row = this.get(at - 1), line = this.list.row(at);
            if (row && line) this.host.menu(row,line);
        } else return;
        event.preventDefault();
    }
    /** There is a history to draw, even if it is an old one. */
    get known() { return this.graph !== undefined; }
    /** Reads the history again and draws it, whatever the user chose meanwhile. The selected commit and the place in the list stay. */
    async reload(current: Choice): Promise<GraphPage | undefined> {
        // Without a selected commit the first line in view tells how far the lines moved.
        const {list} = this, locate = this.last ?? this.get(list.first - 1)?.sha;
        const first = await this.host.load({scope:this.scope,from:0,count:1,...(locate ? {locate} : {})});
        if (!current()) return;
        const line = first.at === undefined ? undefined : first.at + 1, before = locate && this.lines.get(locate);
        // The user is on the way to the last line, whichever commit that is. Its end tells then how far the lines moved.
        const toEnd = this.going && list.at === this.total, longer = first.total - this.total;
        // Nobody has seen its place yet.
        if (!this.known && this.last) list.want("middle");
        // Rows of the former history do not fit into this one.
        this.host.choices.change("graph");
        this.graph = first.graph;
        this.total = first.total;
        this.work = first.work;
        this.forget();
        if (!this.total) this.going = undefined;
        // Otherwise only the way of one and the same commit tells it.
        if (toEnd) {
            list.move(longer);
            list.at = this.total;
        } else if (line && before) {
            list.move(line - before);
            // The first line is no commit and stays where it is.
            if (list.at) list.at = Math.max(1,list.at + line - before);
        }
        if (locate) this.lines.set(locate,line);
        // The cursor stays where the user went, also if the commit there is not known yet.
        if (locate && locate === this.last && !this.going) this.place();
        this.redraw();
        // Its page is wanted even if the user scrolled on.
        if (this.going) this.need(list.at,list.at + 1);
        return first;
    }
    /** Asks for the line of the selected commit in the history that is drawn, if nothing told it yet. */
    async find(): Promise<void> {
        const sha = this.last;
        if (!sha || !this.known || !this.unplaced || this.asked?.() || this.host.reading()) return;
        const same = this.host.choices.now("graph");
        let mine: Choice | undefined;
        await this.host.attempt("line",async current => {
            this.asked = mine = current;
            const {graph,at} = await this.host.load({graph:this.graph,scope:this.scope,from:0,count:1,locate:sha});
            if (!current()) return;
            if (graph !== this.graph) return this.outdated();
            // The commits around it came first, or the user went on.
            if (!this.unplaced) return;
            this.lines.set(sha,at === undefined ? undefined : at + 1);
            this.place();
            this.redraw();
        },{again:() => this.find(),choice:() => same() && this.last === sha});
        if (this.asked === mine) this.asked = undefined;
    }
    /** The line of the selected commit is known, or that it has none. Such a commit stays selected: its details are shown or on their way. */
    private place() {
        const {list,sought} = this, line = this.last && this.lines.get(this.last);
        this.sought = false;
        if (line) {
            list.at = line;
            if (sought) list.want("middle");
        } else {
            list.stay();
            if (sought) this.host.absent();
        }
    }
    /** The server has only a newer history. What was asked about the drawn one does not count any more. */
    private outdated() {
        this.host.choices.change("graph");
        this.host.replaced();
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
        this.going = undefined;
        this.forget();
        this.list.home();
        this.redraw();
    }
    /** Marks one commit, two that are compared, or none. Only `Detail` decides which. The keys go on from there. */
    mark(sha?: string, other?: string) {
        const before = this.last;
        this.selected = sha;
        this.other = other;
        this.going = undefined;
        // Turning to the commit that was found does not end the way to its line.
        if (this.last !== before) {
            this.sought = false;
            this.list.stay();
        }
        const line = this.last && this.lines.get(this.last);
        if (line) this.list.at = line;
        this.redraw();
    }
    /** The selected commit was chosen elsewhere. */
    seek() { this.sought = true; }
    /** Brings the current line into view. */
    reveal() {
        this.list.want("near");
        this.list.draw();
    }
    redraw() {
        this.broad = this.body.clientWidth >= roomy;
        this.list.lost = this.unplaced;
        this.list.reset(this.known ? this.total + 1 : 0);
    }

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
            if (graph !== this.graph) return this.outdated();
            const {unplaced} = this;
            // The former history may have had more lanes.
            if (!this.pages.size) this.lanes = 1;
            this.pages.set(p,rows);
            rows.forEach((row,i) => this.lines.set(row.sha,p * page + i + 1));
            for (const row of rows) this.lanes = Math.max(this.lanes,row.lane + 1,...row.through.map(l => l + 1),...row.out.map(l => l + 1));
            for (const key of this.pages.keys()) {
                if (this.pages.size <= kept) break;
                if (Math.abs(key - p) > 2) this.pages.delete(key);
            }
            // The commit that the cursor belongs to was among them.
            if (unplaced && !this.unplaced) this.place();
            this.redraw();
            const {going} = this;
            if (going && this.get(this.list.at - 1)) this.choose(this.list.at,going.compare,going.keys);
        },{again:() => this.load(p),choice});
        if (!read) this.loading.delete(p);
    }
    private choose(i: number, compare = false, keys = false) {
        this.list.at = i;
        const sha = i ? this.get(i - 1)?.sha : undefined;
        // It was chosen here, so it is in view.
        this.sought = false;
        if (i && !sha) {
            this.going = {compare,keys};
            return this.redraw();
        }
        this.select(sha,compare,keys);
    }
    /** A click. The history may have moved on while the user held the button, and its commits are on other lines then. */
    private pick(sha: string, compare: boolean) {
        const line = this.lines.get(sha);
        if (line) this.list.at = line;
        this.sought = false;
        this.select(sha,compare);
    }
    private select(sha: string | undefined, compare: boolean, keys = false) {
        if (compare && sha && this.selected && this.selected !== sha) this.host.select(this.selected,sha,keys);
        else this.host.select(sha,undefined,keys);
    }
    private draw(i: number) {
        const width = Math.min(Math.max(1,this.lanes) * wide + 7,Math.max(60,this.body.clientWidth * 0.3)), data = this.get(i - 1);
        const space = h("span",{class:"lanes"});
        space.style.width = width + "px";
        const {edited,added,removed,more:isMore} = this.host.changes(), changes = edited + added + removed;
        if (i === 0) {
            if (changes) space.append(work(this.list.height,width,this.work !== undefined));
            const atLeast = isMore ? "+" : "", count = (sign: string, name: string, n: number) => n > 0 && h("span",{class:"git-sign",data:{sign},tip:`${name} ${n}${atLeast}개`},icon(sign),n + atLeast);
            return h("div",{class:"changes",attrs:{role:"option","aria-selected":String(!this.selected && this.host.working())},onclick:() => this.choose(0)},h("span",{class:"labels"}),
                space,h("span",{class:"subject"},changes ? `작업 중인 변경 ${changes}${atLeast}개` : "작업 중인 변경 없음"),
                count("edit","수정한 파일",edited),count("plus","새 파일",added),count("minus","삭제한 파일",removed));
        }
        if (!data) return h("div",{attrs:{role:"option","aria-selected":"false"}},skeleton("rows",1));
        const {refs} = data, more = iconButton("more","커밋 메뉴",event => {
            event.stopPropagation();
            this.host.menu(data,more);
        });
        more.classList.add("more");
        more.tabIndex = -1;
        space.append(lanes(data,this.list.height,width,this.work === undefined || i - 1 > this.work ? "" : changes ? "work" : "empty"));
        return h("div",{class:refs.some(r => r.kind === "stash") ? "kept" : "",attrs:{role:"option","aria-selected":String(this.chosen.includes(data.sha))},
            onclick:event => this.pick(data.sha,event.metaKey || event.ctrlKey),
            oncontextmenu:event => {
                event.preventDefault();
                this.host.menu(data,more);
            }},
        h("span",{class:"labels"},...this.host.labels(refs,this.broad ? 1 : 2)),space,
        h("span",{class:"subject",tip:data.subject},data.subject || "(제목 없음)"),h("span",{class:"author"},data.author),
        h("span",{class:"when"},when(data.at)),h("code",{},short(data.sha)),more);
    }
    dispose() {
        this.room.disconnect();
        this.list.dispose();
    }
}
