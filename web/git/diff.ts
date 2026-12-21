import type { DiffResult } from "../../src/git/domain/model";
import { button, el, move, VirtualList } from "./dom";

interface Line { type: "hunk" | "note" | " " | "+" | "-"; text: string; old?: number; now?: number; /** Position that the server counts with. */ n?: number; hunk: number }
export interface DiffActions {
    /** Text for staging or unstaging lines. Without it nothing can be selected. */
    verb?: string;
    apply?(lines: number[]): void;
}
function parse(diff: DiffResult): Line[] {
    const first = diff.lines.findIndex(l => l.startsWith("@@ "));
    if (first < 0) return diff.lines.map(text => ({type:"note",text,hunk:-1}));
    const rows: Line[] = [];
    let old = 0, now = 0, n = 0, hunk = -1;
    for (const line of diff.lines.slice(first)) {
        const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line), type = line[0];
        if (head) { old = Number(head[1]); now = Number(head[2]); rows.push({type:"hunk",text:line,hunk:++hunk}); }
        else if (type === "+") rows.push({type,text:line.slice(1),now:now++,n:n++,hunk});
        else if (type === "-") rows.push({type,text:line.slice(1),old:old++,n:n++,hunk});
        else if (type === " ") rows.push({type,text:line.slice(1),old:old++,now:now++,n:n++,hunk});
        else rows.push({type:"note",text:"줄 끝에 줄바꿈 없음",hunk});
    }
    return rows;
}
type Pair = [Line | undefined, Line | undefined] | [Line];
function pairs(lines: Line[]): Pair[] {
    const rows: Pair[] = [];
    for (let i = 0; i < lines.length;) {
        if (lines[i].type !== "-" && lines[i].type !== "+") { const l = lines[i++]; rows.push(l.type === " " ? [l,l] : [l]); continue; }
        const left: Line[] = [], right: Line[] = [];
        // A note about a missing line end belongs to the line above it.
        while (i < lines.length && (lines[i].type === "-" || lines[i].type === "+" || lines[i].type === "note")) { const l = lines[i++]; if (l.type === "-") left.push(l); else if (l.type === "+") right.push(l); }
        for (let k = 0; k < Math.max(left.length,right.length); k++) rows.push([left[k],right[k]]);
    }
    return rows;
}
const wide = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/g;
const columns = (text: string) => text.length + (text.match(wide)?.length ?? 0) + (text.match(/\t/g)?.length ?? 0) * 3;

export class DiffView {
    private lines: Line[] = [];
    private rows: Pair[] = [];
    private readonly chosen = new Set<number>();
    private at = 0;
    private anchor: number | undefined;
    private actions: DiffActions = {};
    private readonly body = el("div",{class:"git-code",tabIndex:0,"aria-label":"변경 내용",role:"grid"});
    private readonly list = new VirtualList(this.body,20,i => this.draw(i));
    private readonly pick = button("",() => this.actions.apply?.([...this.chosen].sort((a,b) => a - b)),{class:"primary"});
    readonly bar = el("span",{class:"git-pick",hidden:true},this.pick,button("선택 해제",() => { this.chosen.clear(); this.refresh(); }));
    constructor(readonly root: HTMLElement, public split: boolean) {
        root.append(this.body);
        this.body.addEventListener("keydown",e => {
            const next = move(e.key,this.at,this.list);
            if (next !== undefined) { this.at = next; this.list.show(next); this.refresh(); }
            else if (e.key === " " && this.actions.apply) this.toggle(this.numbers(this.at),e.shiftKey);
            else if (e.key === "Enter" && this.chosen.size) this.pick.click();
            else return;
            e.preventDefault();
        });
    }
    show(diff: DiffResult | undefined, actions: DiffActions = {}) {
        this.lines = diff ? parse(diff) : [];
        this.actions = diff?.partial ? actions : {};
        this.chosen.clear(); this.at = 0; this.anchor = undefined;
        this.body.scrollTo(0,0);
        this.layout();
    }
    setSplit(split: boolean) { this.split = split; this.layout(); }
    private layout() {
        this.rows = this.split ? pairs(this.lines) : this.lines.map(l => [l]);
        let widest = 0;
        for (const l of this.lines) widest = Math.max(widest,columns(l.text));
        this.body.classList.toggle("split",this.split);
        this.list.reset(this.rows.length,this.split ? "" : `calc(${Math.min(widest,20000) + 2}ch + 112px)`);
        this.refresh();
    }
    private numbers(i: number) { return (this.rows[i] ?? []).flatMap(l => l && l.n !== undefined && l.type !== " " ? [l.n] : []); }
    private toggle(numbers: number[], range: boolean) {
        if (!numbers.length) return;
        if (range && this.anchor !== undefined) {
            const [from,to] = [Math.min(this.anchor,...numbers),Math.max(this.anchor,...numbers)];
            for (const l of this.lines) if (l.n !== undefined && l.type !== " " && l.n >= from && l.n <= to) this.chosen.add(l.n);
        } else {
            const on = !numbers.every(n => this.chosen.has(n));
            for (const n of numbers) if (on) this.chosen.add(n); else this.chosen.delete(n);
            this.anchor = numbers[0];
        }
        this.refresh();
    }
    private refresh() {
        this.bar.hidden = !this.chosen.size;
        this.pick.textContent = `선택한 ${this.chosen.size}줄 ${this.actions.verb ?? ""}`;
        this.list.reset(this.rows.length,(this.body.firstElementChild as HTMLElement).style.minWidth);
    }
    private draw(i: number) {
        const pair = this.rows[i], [line] = pair, row = el("div",{role:"row",class:i === this.at ? "current" : ""});
        if (pair.length === 1 && line && (line.type === "hunk" || line.type === "note")) {
            row.classList.add(line.type); row.append(el("span",{class:"text"},line.text));
            if (line.type === "hunk" && this.actions.apply) row.append(button("이 부분 " + this.actions.verb,() =>
                this.actions.apply!(this.lines.flatMap(l => l.hunk === line.hunk && l.n !== undefined && l.type !== " " ? [l.n] : []))));
            return row;
        }
        for (const [side,l] of pair.entries()) {
            const cell = el("div",{class:"cell " + (l ? {"+":"plus","-":"minus"}[l.type as string] ?? "" : "empty"),role:"gridcell"});
            const numbers = l?.n !== undefined && l.type !== " " ? [l.n] : [];
            if (numbers.length && this.chosen.has(numbers[0])) cell.classList.add("chosen");
            const number = pair.length === 1 ? [l?.old,l?.now] : [side ? l?.now : l?.old];
            const gutter = el("span",{class:"gutter" + (numbers.length && this.actions.apply ? " can" : "")},...number.map(v => el("i",{},v === undefined ? "" : String(v))));
            if (numbers.length && this.actions.apply) gutter.onclick = e => { this.at = i; this.toggle(numbers,e.shiftKey); };
            cell.append(gutter,el("b",{},l && l.type !== " " ? l.type : ""),el("span",{class:"text"},l?.text ?? ""));
            row.append(cell);
        }
        return row;
    }
    dispose() { this.list.dispose(); }
}
