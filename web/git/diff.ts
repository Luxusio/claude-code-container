import type { DiffResult } from "../../src/git/domain/model";
import { button, h, marked, setButton } from "../ui";
import { VirtualList } from "./list";

interface Line {
    type: "hunk" | "note" | " " | "+" | "-";
    text: string;
    old?: number;
    now?: number;
    /** Position that the server counts with. */
    n?: number;
    hunk: number;
}
export interface DiffActions {
    /** Text for staging or unstaging lines. Without it nothing can be selected. */
    verb?: string;
    apply?(lines: number[]): Promise<void>;
    /** The user wants to say something about a line. Only where lines are not staged. */
    remark?(line: Spot): void;
    /** Something was said about this line. */
    remarked?(line: Spot): boolean;
}
/** A line as it stands in one of the two versions. */
export interface Spot { line: number; removed: boolean; code: string }
/** Undefined for what is no line of the file. */
function spotOf(line?: Line): Spot | undefined {
    const removed = line?.type === "-", n = removed ? line.old : line?.now;
    return line && n !== undefined ? {line:n,removed,code:line.text} : undefined;
}
/** Where the changed lines begin. Before them Git describes the file. */
const firstPart = ({lines}: DiffResult) => lines.findIndex(l => l.startsWith("@@ "));
/** Why no line is shown, although Git lists the file as changed. Undefined if there are lines, or none that could be read. */
export function withoutLines(diff: DiffResult) {
    if (diff.binary || firstPart(diff) >= 0) return undefined;
    if (diff.lines.some(l => /^(new|deleted) file mode /.test(l))) return "빈 파일";
    // Git names two contents only if they differ.
    return diff.lines.length && !diff.lines.some(l => l.startsWith("index ")) ? "내용은 그대로입니다" : "표시할 줄이 없습니다";
}
/** How the ends of the changed lines differ, if they do throughout: the old and the new line look the same then. */
export function lineEnds(diff: DiffResult) {
    const lines = diff.lines.slice(firstPart(diff) + 1), old = new Set<string>(), now = new Set<string>();
    lines.forEach((line,i) => {
        const ends = line[0] === "-" ? old : line[0] === "+" ? now : undefined;
        // The last line of a file can have none.
        if (ends && lines[i + 1]?.[0] !== "\\") ends.add(line.endsWith("\r") ? "CRLF" : "LF");
    });
    const [from] = old, [to] = now;
    return old.size === 1 && now.size === 1 && from !== to ? `줄바꿈 ${from} → ${to}` : undefined;
}
function parse(diff: DiffResult): Line[] {
    const first = firstPart(diff);
    if (first < 0) return [];
    const rows: Line[] = [];
    let old = 0, now = 0, n = 0, hunk = -1, oldEnd = 0, nowEnd = 0;
    for (const line of diff.lines.slice(first)) {
        const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line), type = line[0];
        if (head) {
            old = Number(head[1]);
            now = Number(head[3]);
            oldEnd = old + Number(head[2] ?? 1);
            nowEnd = now + Number(head[4] ?? 1);
            rows.push({type:"hunk",text:line,hunk:++hunk});
        }
        // The head of a second part, for a file that became a link. It is no line of either.
        else if (type !== "\\" && old >= oldEnd && now >= nowEnd) continue;
        else if (type === "+") rows.push({type,text:line.slice(1),now:now++,n:n++,hunk});
        else if (type === "-") rows.push({type,text:line.slice(1),old:old++,n:n++,hunk});
        else if (type === " ") rows.push({type,text:line.slice(1),old:old++,now:now++,n:n++,hunk});
        else rows.push({type:"note",text:"줄 끝에 줄바꿈 없음",hunk});
    }
    return rows;
}
/** All numbered lines of a diff, used to relocate review remarks when uncommitted changes shift line numbers. */
export function spotsOf(diff: DiffResult): Spot[] {
    return parse(diff).flatMap(line => { const spot = spotOf(line); return spot ? [spot] : []; });
}
type Pair = [Line | undefined, Line | undefined] | [Line];
function pairs(lines: Line[]): Pair[] {
    const rows: Pair[] = [];
    for (let i = 0; i < lines.length;) {
        if (lines[i].type !== "-" && lines[i].type !== "+") {
            const l = lines[i++];
            rows.push(l.type === " " ? [l,l] : [l]);
            continue;
        }
        const left: Line[] = [], right: Line[] = [];
        let side = left;
        for (; i < lines.length && ["-","+","note"].includes(lines[i].type); i++) {
            // A note about a missing line end belongs to the line above it. It may be all that differs.
            if (lines[i].type !== "note") side = lines[i].type === "-" ? left : right;
            side.push(lines[i]);
        }
        for (let k = 0; k < Math.max(left.length,right.length); k++) rows.push([left[k],right[k]]);
    }
    return rows;
}
const wide = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/g;
/** Width of a line in letters, about. */
const columns = (text: string) => text.length + (text.match(wide)?.length ?? 0) + (text.match(/\t/g)?.length ?? 0) * 3
    + (text.match(/[\u202a-\u202e\u2066-\u2069]/g)?.length ?? 0) * 6;

const changed = (line?: Line) => line?.n !== undefined && line.type !== " " ? [line.n] : [];
const kindOfCell = (line?: Line) => !line ? "empty" : line.type === "note" ? "remark" : line.type === "+" ? "plus" : line.type === "-" ? "minus" : "";

export class DiffView {
    private lines: Line[] = [];
    private rows: Pair[] = [];
    private readonly chosen = new Set<number>();
    private anchor: number | undefined;
    private actions: DiffActions = {};
    private split = false;
    readonly body = h("div",{class:"git-code",tabIndex:0,attrs:{role:"grid","aria-label":"변경 내용"},onkeydown:event => this.key(event)});
    private readonly list = new VirtualList(this.body,20,i => this.draw(i));
    private readonly pick = button("",() => this.actions.apply?.([...this.chosen].sort((a,b) => a - b)));
    readonly bar = h("span",{class:"git-picked",hidden:true},this.pick,button("선택 해제",() => {
        this.chosen.clear();
        this.refresh();
        this.body.focus();
    },{kind:"quiet"}));

    private key(event: KeyboardEvent) {
        if (event.target !== this.body) return;
        const next = this.list.target(event.key);
        if (next !== undefined) this.list.go(next);
        else if (event.key === " " && this.actions.apply) this.toggle(this.numbers(this.list.at),event.shiftKey);
        else if (event.key === "Enter" && this.chosen.size) this.pick.click();
        else if (event.key === "Enter" && this.actions.remark) {
            const spot = this.rows[this.list.at]?.map(spotOf).filter(found => found !== undefined).at(-1);
            if (spot) this.actions.remark(spot);
        }
        else return;
        event.preventDefault();
    }
    /** `again`: the lines of the same file as before, so the user stays at the line that they see. What they have chosen stays as long as no line is another one:
     *  they may choose while the file is being read again. */
    show(diff?: DiffResult, actions: DiffActions = {}, again = false) {
        const {first} = this.list, top = again ? this.rows.findIndex((row,i) => i >= first && row.some(l => l?.now !== undefined)) : -1, seen = this.rows[top]?.find(l => l?.now !== undefined)?.now;
        const before = this.lines;
        this.lines = diff ? parse(diff) : [];
        const {verb,apply,...others} = actions;
        this.actions = {...others,...(diff?.partial ? {verb,apply} : {})};
        const same = again && !!this.actions.apply && before.length === this.lines.length && before.every((l,i) => l.type === this.lines[i].type && l.text === this.lines[i].text);
        if (!same) {
            this.chosen.clear();
            this.anchor = undefined;
            this.list.drop();
        }
        if (seen === undefined) this.list.home();
        this.layout(seen === undefined ? undefined : {top,seen});
    }
    /** Something was said about a line, or taken back. */
    mark() { this.list.reset(); }
    setSplit(split: boolean) {
        this.split = split;
        this.layout();
    }
    private layout(before?: {top: number; seen: number}) {
        this.rows = this.split ? pairs(this.lines) : this.lines.map(l => [l]);
        if (before) {
            const now = this.rows.findIndex(row => row.some(l => l?.now !== undefined && l.now >= before.seen)), by = (now < 0 ? this.rows.length - 1 : now) - before.top;
            this.list.at = Math.max(0,this.list.at + by);
            this.list.move(by);
        }
        let widest = 0;
        for (const l of this.lines) widest = Math.max(widest,columns(l.text));
        this.body.classList.toggle("split",this.split);
        this.list.reset(this.rows.length,this.split ? "" : `calc(${Math.min(widest,20000) + 2}ch + 112px)`);
        this.refresh();
    }
    private numbers(i: number) { return (this.rows[i] ?? []).flatMap(changed); }
    private toggle(numbers: number[], range: boolean) {
        if (!numbers.length) return;
        if (range && this.anchor !== undefined) {
            const from = Math.min(this.anchor,...numbers), to = Math.max(this.anchor,...numbers);
            for (const n of this.lines.flatMap(changed)) if (n >= from && n <= to) this.chosen.add(n);
        } else {
            const on = !numbers.every(n => this.chosen.has(n));
            for (const n of numbers) if (on) this.chosen.add(n); else this.chosen.delete(n);
            this.anchor = numbers[0];
        }
        this.refresh();
    }
    private refresh() {
        this.bar.hidden = !this.chosen.size;
        setButton(this.pick,{label:`선택한 ${this.chosen.size}줄 ${this.actions.verb ?? ""}`});
        this.list.reset();
    }
    private draw(i: number) {
        const pair = this.rows[i], [line] = pair, {apply,verb} = this.actions;
        if (pair.length === 1 && line && (line.type === "hunk" || line.type === "note")) return h("div",{class:line.type === "note" ? "remark" : line.type,attrs:{role:"row"}},
            h("span",{class:"text",attrs:{role:"gridcell"}},...marked(line.text)),
            line.type === "hunk" && apply && h("span",{class:"hunk-act",attrs:{role:"gridcell"}},button("이 부분 " + verb,() => apply(this.lines.filter(l => l.hunk === line.hunk).flatMap(changed)),{kind:"quiet"})));
        return h("div",{attrs:{role:"row"}},...pair.map((l,side) => this.cell(i,l,pair.length === 1 ? [l?.old,l?.now] : [side ? l?.now : l?.old])));
    }
    private cell(i: number, line: Line | undefined, places: (number | undefined)[]) {
        const numbers = changed(line), can = numbers.length > 0 && !!this.actions.apply, chosen = numbers.some(n => this.chosen.has(n));
        const {remark,remarked} = this.actions, spot = remark && spotOf(line), said = !!spot && !!remarked?.(spot);
        const gutter = h("span",{class:["gutter",can && "can",spot && "can talk"].filter(Boolean).join(" "),tip:spot ? said ? "의견 고치기" : "이 줄에 의견 남기기" : ""},...places.map(n => h("i",{},n === undefined ? "" : String(n))));
        if (can) gutter.onclick = event => {
            this.list.at = i;
            this.toggle(numbers,event.shiftKey);
        };
        else if (spot) gutter.onclick = () => {
            this.list.at = i;
            remark(spot);
        };
        const about = {role:"gridcell",...(can ? {"aria-selected":String(chosen)} : {})};
        return h("div",{class:["cell",kindOfCell(line),chosen ? "chosen" : "",said ? "said" : ""].join(" "),attrs:about},
            gutter,h("b",{},line?.type === "+" || line?.type === "-" ? line.type : ""),h("span",{class:"text"},...marked(line?.text ?? "")));
    }
    dispose() { this.list.dispose(); }
}
