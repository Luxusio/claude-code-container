import { rowLimit } from "../../src/git/domain/limits";
import type { Row, Status } from "../../src/git/domain/model";
import { button, h, icon, iconButton, setButton, setTip } from "../ui";
import type { Target } from "./folder";
import type { Git } from "./git";
import { isPartial, isWork } from "./facts";
import { codeSign, codeWord, pathLine, tree, type Line } from "./files";
import { VirtualList, wantsMenu } from "./list";
import { pathText, split } from "./words";

type Part = "conflict" | "unstaged" | "staged";
type Item = {part: Part; title: string; count: number; open: boolean; act?: {label: string; run(): unknown}} | Line<Row> & {part: Part};
/** What is not staged comes first, as the user works from there to the commit below. */
const parts: [Part,string][] = [["conflict","충돌"],["unstaged","스테이징 안 됨"],["staged","스테이징됨"]];
const keyOf = (item: Item) => "row" in item ? item.row.id : "folder" in item ? item.part + ":" + item.path : item.part;
const partOf = ({layer}: Row): Part => layer === "untracked" ? "unstaged" : layer;
const byPath = (a: Row, b: Row) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

/** Whether the files are shown below their folders. Kept for this browser. */
const wish = "ccc-git-tree";
function wished() {
    try { return localStorage.getItem(wish) === "on"; }
    catch { return false; }
}
function keepWish(on: boolean) {
    try { localStorage.setItem(wish,on ? "on" : "off"); }
    catch { /* It holds until the page is closed. */ }
}

/** The changed files of the folder, by layer, and what is staged of them. */
export class Changes {
    private items: Item[] = [];
    /** IDs of the rows that the user picked for one action. */
    private readonly picked = new Set<string>();
    /** Where the range of the Shift key begins, and what it has picked so far. Another end of it takes its place. */
    private ranged: {from: string; rows: string[]} | undefined;
    /** Closed parts, and closed folders with their part in front. */
    private readonly closed = new Set<string>();
    /** Rows that the user is moving into the stage or out of it. */
    private readonly moving = new Set<string>();
    private folders = wished();
    private readonly title = h("strong");
    private readonly clear = button("선택 해제",() => {
        this.picked.clear();
        this.ranged = undefined;
        this.draw();
        this.body.focus();
    },{kind:"quiet"});
    private readonly partly = h("span",{class:"warn",tip:"종류마다 1,000개까지 표시합니다. 이름을 읽을 수 없는 파일은 제외합니다."},"일부만 표시");
    private readonly stash = button("Stash…",() => this.git.stashes.create(),{kind:"quiet"});
    private readonly shape = iconButton("tree","폴더별로 보기",() => {
        this.folders = !this.folders;
        keepWish(this.folders);
        this.draw();
    });
    /** Beside the history, where the list is one of the things to look at. */
    private readonly closer = iconButton("close","작업 중인 변경 닫기",() => {
        this.git.compare.close();
        this.git.showTab("graph");
        this.git.history.graph.body.focus();
    });
    readonly head = h("div",{class:"git-head git-line"},this.title,this.partly,h("span",{class:"git-space"}),this.clear,this.shape,this.stash,this.closer);
    readonly body = h("div",{tabIndex:0,attrs:{role:"listbox","aria-label":"변경된 파일","aria-multiselectable":"true"},onkeydown:event => this.key(event)});
    private readonly list = new VirtualList(this.body,28,i => this.drawItem(i));
    constructor(private readonly git: Git) {}

    get chosen() { return this.git.folder.status?.changes.filter(r => this.picked.has(r.id)) ?? []; }
    reset() {
        this.picked.clear();
        this.ranged = undefined;
        this.closed.clear();
        this.list.home();
    }
    /** Files that are no longer changed cannot stay picked. */
    keep(rows: Row[]) {
        const present = new Set(rows.map(r => r.id));
        for (const id of this.picked) if (!present.has(id)) this.picked.delete(id);
    }
    draw() {
        if (this.list.late(() => this.draw())) return;
        const {status} = this.git.folder, all = status?.changes ?? [];
        this.title.textContent = !status ? "" : all.length ? `변경된 파일 ${this.git.folder.changes}${isPartial(status) ? "+" : ""}개` : "변경된 파일이 없습니다";
        this.partly.hidden = !status || !isPartial(status);
        this.closer.hidden = this.git.full;
        this.clear.hidden = !this.picked.size;
        this.shape.hidden = !all.length;
        setButton(this.shape,{pressed:this.folders});
        this.stash.hidden = !this.git.full || !all.length && !(status && isPartial(status));
        setButton(this.stash,{blocked:this.git.folder.blocked});
        if (!this.git.full) {
            const rows = [...all].sort(byPath), lines: Line<Row>[] = this.folders ? tree(rows,path => this.closed.has("unstaged:" + path)) : rows.map(row => ({row,depth:0}));
            this.items = lines.map(line => ({part:"unstaged",...line}));
            return this.show();
        }
        this.items = !all.length ? [] : parts.flatMap(([part,title]): Item[] => {
            const rows = all.filter(r => partOf(r) === part).sort(byPath), chosen = rows.filter(r => this.picked.has(r.id));
            if (part === "conflict" && !rows.length) return [];
            const label = (chosen.length ? `선택 ${chosen.length}개 ` : "모두 ") + (part === "staged" ? "해제" : "스테이징");
            const works = rows.some(isWork), wanted = (r: Row) => partOf(r) === part && (!works || isWork(r));
            const act = part === "conflict" || !rows.length ? {} : {act:{label,run:() => chosen.length ? this.stage(chosen) : this.stageAll(wanted,part === "staged" ? "스테이징 해제" : "스테이징")}}, open = !this.closed.has(part);
            const lines: Line<Row>[] = !open ? [] : this.folders ? tree(rows,path => this.closed.has(part + ":" + path)) : rows.map(row => ({row,depth:0}));
            return [{part,title,count:rows.length,open,...act},...lines.map(line => ({part,...line}))];
        });
        this.show();
    }
    private show() {
        const prefix = (this.git.folder.checkout ?? "") + ":";
        this.list.keep(this.items.map(keyOf),key => this.moving.has(prefix + key));
        this.list.reset(this.items.length);
    }
    private drawItem(i: number) {
        const item = this.items[i];
        if ("row" in item) return this.drawFile(i,item.row,item.depth);
        const line = h("div",{attrs:{role:"option","aria-selected":"false"},onclick:() => {
            this.list.at = i;
            this.toggle(item);
        }},icon(item.open ? "open" : "closed"));
        if ("folder" in item) {
            line.className = "git-folder";
            line.setAttribute("aria-label",`${item.folder}, ${item.open ? "펼쳐짐" : "접힘"}`);
            setTip(line,item.path);
            line.style.paddingLeft = this.indent(item.depth);
            line.append(h("span",{class:"name"},item.folder));
            const movable = item.rows.filter(r => r.layer !== "conflict");
            if (item.part !== "conflict" && movable.length) line.append(this.mover(item.part,movable));
            return line;
        }
        line.className = "git-group";
        line.setAttribute("aria-label",`${item.title} ${item.count}, ${item.open ? "펼쳐짐" : "접힘"}`);
        line.append(h("span",{class:"name"},`${item.title} ${item.count}`));
        if (item.act) {
            const {label,run} = item.act, all = button(label,event => {
                event.stopPropagation();
                return run();
            },{blocked:this.git.folder.blocked});
            all.classList.add(item.part === "staged" ? "git-unstage" : "git-stage");
            all.tabIndex = -1;
            line.append(all);
        }
        return line;
    }
    private drawFile(i: number, row: Row, depth: number) {
        const line = h("div",{tip:codeWord(row.code) + ": " + pathText(row),
            attrs:{role:"option","aria-selected":String(this.picked.has(row.id) || this.git.compare.showsRow(row.id))},
            onclick:event => this.press(event,i,row),
            oncontextmenu:event => {
                event.preventDefault();
                this.menu(row,line);
            }},
        codeSign(row.code),pathLine(this.folders ? split(row.path).name : row.path),row.submodule && h("span",{class:"sub"},"서브모듈"),
        row.behind && h("span",{class:"sub",tip:"이 폴더는 저장소에 기록된 것보다 이전 상태입니다. 터미널에서 git submodule update를 실행하면 맞춰집니다."},"업데이트 전"),
        !this.git.full && this.twice(row) && h("span",{class:"sub"},row.layer === "staged" ? "먼저 바뀐 부분" : "그 뒤에 바뀐 부분"),
        row.layer !== "conflict" && this.mover(partOf(row),[row]));
        if (this.folders) line.style.paddingLeft = this.indent(depth);
        return line;
    }
    /** Git holds an earlier change of this file apart from the present one. */
    private twice(row: Row) { return row.layer !== "conflict" && !!this.git.folder.status?.changes.some(r => r !== row && r.path === row.path); }
    /** Deep folders must not push the names out of the list. */
    private indent(depth: number) { return 20 + 12 * Math.min(depth,8) + "px"; }
    private mover(part: Part, rows: Row[]) {
        if (!this.git.full) {
            const back = iconButton("undo",rows.length > 1 ? "이 폴더의 변경 되돌리기" : "이 파일의 변경 되돌리기",event => {
                event.stopPropagation();
                return this.git.stashes.takeBack(rows);
            },{blocked:this.git.folder.blocked});
            back.classList.add("more");
            back.tabIndex = -1;
            return back;
        }
        const move = button(part === "staged" ? "스테이징 해제" : "스테이징",event => {
            event.stopPropagation();
            return this.stage(rows);
        },{blocked:this.git.folder.blocked});
        move.classList.add("more",part === "staged" ? "git-unstage" : "git-stage");
        move.tabIndex = -1;
        return move;
    }
    /** The menu of one of the picked files is about all of them. */
    private menu(row: Row, at: HTMLElement) {
        const rows = this.picked.has(row.id) ? this.chosen : [row], usable = rows.filter(r => r.layer !== "conflict"), many = usable.length > 1 ? `파일 ${usable.length}개 ` : "";
        const same = usable.filter(r => partOf(r) === partOf(row)), sameMany = same.length > 1 ? `파일 ${same.length}개 ` : "";
        if (this.git.folder.locked()) return;
        this.git.menu(at,[
            ...(row.layer === "conflict" || !usable.length ? [] : !this.git.full ? [{label:many + "변경 되돌리기",run:() => this.git.stashes.takeBack(usable)}] : [{label:sameMany + (row.layer === "staged" ? "스테이징 해제" : "스테이징"),run:() => this.stage(same)},
                {label:many + "변경 되돌리기",run:() => this.git.stashes.takeBack(usable)},
                {label:many + "stash에 넣기…",run:() => this.git.stashes.create(usable)}]),
            {label:"변경 내용 보기",run:() => this.git.compare.openRow(row)},
            {label:"경로 복사",run:() => { const text = rows.map(r => r.path).join("\n"); return navigator.clipboard.writeText(text).catch(() => this.git.message.say(text)); }},
        ]);
    }
    private toggle(item: Exclude<Item,{row: Row}>) {
        const key = keyOf(item);
        if (!this.closed.delete(key)) this.closed.add(key);
        this.draw();
    }
    private press(event: MouseEvent, i: number, row: Row) {
        if (event.shiftKey) return this.range(i);
        this.list.at = i;
        this.ranged = undefined;
        if (event.metaKey || event.ctrlKey) {
            if (!this.picked.delete(row.id)) this.picked.add(row.id);
            this.draw();
            return;
        }
        this.picked.clear();
        // The lines of the file take room from this list.
        this.list.want("near");
        void this.git.compare.openRow(row);
    }
    private range(to: number) {
        const {ranged} = this, known = ranged ? this.items.findIndex(item => keyOf(item) === ranged.from) : -1, from = known < 0 ? this.list.current ?? to : known;
        if (known >= 0) for (const id of ranged!.rows) this.picked.delete(id);
        const rows = this.items.slice(Math.min(from,to),Math.max(from,to) + 1).flatMap(item => "row" in item && !this.picked.has(item.row.id) ? [item.row.id] : []);
        for (const id of rows) this.picked.add(id);
        this.ranged = this.items[from] && {from:keyOf(this.items[from]),rows};
        this.list.at = to;
        this.draw();
    }
    private key(event: KeyboardEvent) {
        if (event.target !== this.body) return;
        const next = this.list.target(event.key), {current} = this.list, item = current === undefined ? undefined : this.items[current], row = item && "row" in item ? item.row : undefined;
        if (next !== undefined) {
            if (event.shiftKey) this.range(next); else this.ranged = undefined;
            this.list.go(next);
        } else if (event.key === "Enter") {
            if (row) void this.git.compare.openRow(row);
            else if (item && !("row" in item)) this.toggle(item);
        } else if (event.key === " " && this.git.full) {
            if (this.picked.size) void this.stage(this.chosen);
            else if (row) void this.stage([row]);
            else if (item && "folder" in item) void this.stage(item.rows);
            else if (item && "act" in item && item.act) void item.act.run();
        }
        else if (wantsMenu(event) && row && this.list.row(current!)) this.menu(row,this.list.row(current!)!);
        else return;
        event.preventDefault();
    }
    /** All of these files, also those that the list has no room for: they move up as soon as the ones before them are done. */
    private async stageAll(wanted: (row: Row) => boolean, what: string) {
        const target = this.git.folder.target(), here = this.git.choices.now("folder"), done = new Set<string>();
        if (!target) return;
        let prev: Status | undefined;
        for (let more = true; more;) {
            // The panel can be hidden (or the browser tab hidden, pausing poll) or showing another folder by now, so read the target directly.
            const now = done.size && (!this.git.folder.visible || this.git.folder.status === prev) || !this.git.folder.isAt(target)
                ? await this.git.folder.now(target).catch(error => { this.git.failed(error,target,what); return undefined; })
                : this.git.folder.status;
            const rows = now?.changes.filter(r => wanted(r) && !done.has(r.id)) ?? [];
            prev = now;
            if (!rows.length || !await this.stage(rows,target,now,here)) return;
            for (const {id} of rows) done.add(id);
            const layers = new Set(rows.map(r => r.layer));
            more = [...layers].some(layer => now!.changes.filter(r => r.layer === layer).length >= rowLimit);
        }
    }
    /** Whether it was done. */
    private async stage(rows: Row[], target = this.git.folder.target(), status?: Status, here = this.git.choices.now("folder")) {
        if (!target) return false;
        const current = status ?? (this.git.folder.isAt(target) ? this.git.folder.status : undefined);
        const usable = this.git.folder.locked(current) ? [] : rows.filter(r => r.layer !== "conflict"), key = (id: string) => target.checkout + ":" + id;
        // Of a file that is picked with both of its parts, the rest is staged too. Taking out the first part would change the second.
        const whole = new Set(usable.filter(r => r.layer !== "staged").map(r => r.path));
        const steps = (["unstage","stage"] as const).flatMap(kind => {
            const some = usable.filter(r => kind === "unstage" ? r.layer === "staged" && !whole.has(r.path) : r.layer !== "staged");
            return some.length ? [{request:{kind,files:some.map(r => r.id)},seen:Object.fromEntries(some.map(r => [r.id,r.seen]))}] : [];
        });
        for (const {id} of usable) this.moving.add(key(id));
        try { if (steps.length && !await this.git.runAll(steps,{target,before:current})) return false; }
        finally { for (const {id} of usable) this.moving.delete(key(id)); }
        // What is picked now belongs to another folder.
        if (here() && this.git.folder.isAt(target)) {
            this.picked.clear();
            this.ranged = undefined;
            this.draw();
        }
        return steps.length > 0;
    }
    dispose() { this.list.dispose(); }
}
