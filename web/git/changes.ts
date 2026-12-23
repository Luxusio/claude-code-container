import type { Row } from "../../src/git/domain/model";
import { button, h, iconButton, setButton } from "../ui";
import type { Git } from "./git";
import { VirtualList } from "./list";
import { layers, pathText, split } from "./words";

type Item = {title: string; count: number; act?: {label: string; rows: Row[]}} | {row: Row};

/** The changed files of the folder, by layer, and what is staged of them. */
export class Changes {
    private items: Item[] = [];
    /** IDs of the rows that the user picked for one action. */
    private readonly picked = new Set<string>();
    private readonly title = h("strong");
    private readonly clear = button("선택 해제",() => {
        this.picked.clear();
        this.draw();
        this.body.focus();
    },{kind:"quiet"});
    private readonly partly = h("span",{class:"warn",title:"종류마다 1,000개까지 표시합니다. 읽을 수 없는 이름과 안에 있는 다른 저장소는 제외합니다."},"일부만 표시");
    private readonly stash = button("Stash…",() => this.git.stashes.create(),{kind:"quiet"});
    readonly head = h("div",{class:"git-head git-line"},this.title,this.partly,h("span",{class:"git-space"}),this.clear,this.stash);
    readonly body = h("div",{tabIndex:0,attrs:{role:"listbox","aria-label":"변경된 파일","aria-multiselectable":"true"},onkeydown:event => this.key(event)});
    private readonly list = new VirtualList(this.body,28,i => this.drawItem(i));
    constructor(private readonly git: Git) {}

    get chosen() { return this.git.folder.status?.changes.filter(r => this.picked.has(r.id)) ?? []; }
    reset() {
        this.picked.clear();
        this.list.home();
    }
    /** Files that are no longer changed cannot stay picked. */
    keep(rows: Row[]) {
        const present = new Set(rows.map(r => r.id));
        for (const id of this.picked) if (!present.has(id)) this.picked.delete(id);
    }
    draw() {
        const {status} = this.git.folder, all = status?.changes ?? [];
        this.title.textContent = !status ? "" : all.length ? "작업 중인 변경" : "변경된 파일이 없습니다";
        this.partly.hidden = !status?.truncated;
        this.clear.hidden = !this.picked.size;
        this.stash.hidden = !all.length && !status?.truncated;
        setButton(this.stash,{blocked:this.git.folder.blocked});
        this.items = layers.flatMap(([layer,title]): Item[] => {
            const rows = all.filter(r => r.layer === layer), chosen = rows.filter(r => this.picked.has(r.id));
            if (!rows.length) return [];
            const label = (chosen.length ? `선택 ${chosen.length}개 ` : "모두 ") + (layer === "staged" ? "해제" : "스테이징");
            const act = layer === "conflict" ? {} : {act:{label,rows:chosen.length ? chosen : rows}};
            return [{title,count:rows.length,...act},...rows.map(row => ({row}))];
        });
        this.list.reset(this.items.length);
    }
    private drawItem(i: number) {
        const item = this.items[i], {blocked} = this.git.folder;
        if (!("row" in item)) return h("div",{class:"git-group"},h("span",{class:"name"},`${item.title} ${item.count}`),
            item.act && button(item.act.label,() => this.stage(item.act!.rows),{kind:"quiet",blocked}));
        const {row} = item, staged = row.layer === "staged", {folder,name} = split(row.path);
        const move = iconButton(staged ? "minus" : "plus",staged ? "스테이징 해제" : "스테이징",event => {
            event.stopPropagation();
            return this.stage([row]);
        },{blocked});
        move.classList.add("more");
        move.tabIndex = -1;
        return h("div",{title:pathText(row),attrs:{role:"option","aria-selected":String(this.picked.has(row.id) || this.git.compare.showsRow(row.id))},
            onclick:event => this.press(event,i,row)},
        h("b",{data:{code:row.code}},row.code),h("span",{class:"name"},name),h("span",{class:"sub"},(row.submodule ? "서브모듈 " : "") + folder),
        row.layer !== "conflict" && move);
    }
    private press(event: MouseEvent, i: number, row: Row) {
        if (event.shiftKey) return this.range(i);
        this.list.at = i;
        if (event.metaKey || event.ctrlKey) {
            if (!this.picked.delete(row.id)) this.picked.add(row.id);
            this.draw();
            return;
        }
        this.picked.clear();
        this.git.compare.openRow(row);
    }
    private range(to: number) {
        const from = this.list.at;
        for (const item of this.items.slice(Math.min(from,to),Math.max(from,to) + 1)) if ("row" in item) this.picked.add(item.row.id);
        this.list.at = to;
        this.draw();
    }
    private key(event: KeyboardEvent) {
        if (event.target !== this.body) return;
        const next = this.list.target(event.key), item = this.items[this.list.at], row = item && "row" in item ? item.row : undefined;
        if (next !== undefined) {
            if (event.shiftKey) this.range(next);
            this.list.go(next);
        } else if (event.key === "Enter") {
            if (row) this.git.compare.openRow(row);
        } else if (event.key === " ") void this.stage(this.picked.size ? this.chosen : row ? [row] : []);
        else return;
        event.preventDefault();
    }
    private async stage(rows: Row[]) {
        const usable = this.git.folder.locked() ? [] : rows.filter(r => r.layer !== "conflict"), here = this.git.choices.now("folder");
        // Of a file that is picked with both of its parts, the rest is staged too. Taking out the first part would change the second.
        const whole = new Set(usable.filter(r => r.layer !== "staged").map(r => r.path));
        const steps = (["unstage","stage"] as const).flatMap(kind => {
            const some = usable.filter(r => kind === "unstage" ? r.layer === "staged" && !whole.has(r.path) : r.layer !== "staged");
            return some.length ? [{request:{kind,files:some.map(r => r.id)},seen:Object.fromEntries(some.map(r => [r.id,r.seen]))}] : [];
        });
        if (steps.length && !await this.git.runAll(steps)) return;
        // What is picked now belongs to another folder.
        if (!here()) return;
        this.picked.clear();
        this.draw();
    }
    dispose() { this.list.dispose(); }
}
