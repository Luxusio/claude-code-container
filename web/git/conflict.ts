import type { Conflict, ConflictSide } from "../../src/git/domain/model";
import { button, h, marked, restFocus, textarea } from "../ui";

export interface Block { from: number; to: number; ours: string[]; base?: string[]; theirs: string[]; /** It has the line between the sides more than once, so nobody can tell where one ends. */ unclear?: true }
/** Conflict blocks that Git wrote into the file. */
export function blocks(text: string, size = 7): Block[] {
    const marks = (sign: string, end = "( |$)") => new RegExp(`^${sign}{${size}}${end}`), start = marks("<"), common = marks("\\|"), middle = marks("=","$"), last = marks(">");
    const found: Block[] = [];
    let open: Block | undefined, part: string[] = [];
    text.split("\n").forEach((line,i) => {
        if (start.test(line)) { open = {from:i,to:i,ours:[],theirs:[]}; part = open.ours; }
        else if (open && common.test(line)) {
            // The common version stands once, and before the line between the sides.
            if (part !== open.ours) open.unclear = true;
            part = open.base = [];
        }
        else if (open && middle.test(line)) {
            if (part === open.theirs) open.unclear = true;
            part = open.theirs;
        }
        else if (open && last.test(line)) { found.push({...open,to:i}); open = undefined; }
        else if (open) part.push(line);
    });
    return found;
}
export function choose(text: string, block: Block, take: "ours" | "theirs" | "both") {
    const lines = text.split("\n"), next = take === "ours" ? block.ours : take === "theirs" ? block.theirs : [...block.ours,...block.theirs];
    lines.splice(block.from,block.to - block.from + 1,...next);
    return lines.join("\n");
}
export type Resolution = {choice: "ours" | "theirs" | "file" | "delete"; markers?: boolean} | {choice: "content"; content: string; markers?: boolean};

const lineHeight = 18;
/** One file with a conflict: its three sides, and the result that the user puts together. */
export class ConflictView {
    private original = "";
    private data: Conflict | undefined;
    private readonly text = textarea({label:"해결한 결과",code:true,oninput:() => this.count()});
    private readonly note = h("span",{class:"ui-quiet",attrs:{role:"status"}});
    private readonly choices = h("div",{class:"git-blocks",ariaLabel:"남은 충돌",attrs:{role:"group"}});
    private readonly title = h("strong",{},"결과");
    private readonly resetButton = button("처음 상태로",() => this.put(0,this.text.value.length,this.original),{kind:"quiet"});
    private readonly saveButton = button("이 내용으로 해결",() => this.save());
    constructor(readonly root: HTMLElement, private readonly resolve: (conflict: Conflict, how: Resolution) => Promise<void>, private readonly changed: () => void) {}
    get dirty() { return this.data !== undefined && this.data.result.editable && this.text.value !== this.original; }
    get editable() { return this.data?.result.editable ?? false; }
    get edit() { return {path:this.data!.path,seen:this.data!.seen,text:this.text.value}; }
    set edit({text}) {
        this.text.value = text;
        this.count();
    }
    get id() { return this.data?.id; }

    show(data: Conflict | undefined) {
        this.data = data;
        this.root.replaceChildren();
        if (!data) return;
        // A text field only knows LF. A file that uses CRLF throughout gets it back when it is saved.
        this.text.value = (data.result.text ?? "").replaceAll("\r\n","\n");
        this.original = this.text.value;
        const rebase = data.ours.label.startsWith("새 기준"), {editable} = data.result;
        this.root.append(h("div",{class:"git-sides"},this.side("공통",data.base),
            this.side(rebase ? "기준 쪽" : "현재 쪽",data.ours,"ours"),this.side(rebase ? "내 커밋" : "가져온 쪽",data.theirs,"theirs")));
        const asIs = button("편집기에서 고친 파일 그대로 사용",() => this.resolve(data,{choice:"file"}));
        this.root.append(h("div",{class:"git-line"},this.title,this.note,editable && this.saveButton,editable && this.resetButton,asIs));
        if (editable) this.root.append(this.choices,this.text);
        else this.root.append(h("p",{},"이 파일은 여기서 편집할 수 없습니다. 위에서 한쪽을 고르거나, 편집기에서 고친 뒤 위 버튼을 누르세요."));
        this.count();
    }
    private side(title: string, value: ConflictSide, how?: "ours" | "theirs") {
        const data = this.data!, nothing = value.binary ? "바이너리 파일" : value.tooLarge ? "너무 큰 파일" : "이쪽에는 파일이 없습니다.";
        return h("section",{class:"side"},h("h4",{tip:value.label},title + " · " + value.label),
            value.text === undefined ? h("pre",{tabIndex:0},nothing) : this.lines(value.text,how ? data.base.text : undefined),
            how && button(value.exists ? "이쪽 전체 사용" : "파일 삭제로 해결",() => this.resolve(data,{choice:how})));
    }
    /** Lines that the common version does not have are marked, and the first of them is in view. */
    private lines(text: string, base?: string) {
        const node = h("pre",{tabIndex:0}), rows = text.split("\n"), known = base === undefined ? undefined : new Set(base.split("\n"));
        if (rows.at(-1) === "") rows.pop();
        let first = -1, plain: string[] = [];
        const flush = () => {
            if (plain.length) node.append(h("span",{},...marked(plain.join("\n") + "\n")));
            plain = [];
        };
        rows.forEach((line,i) => {
            if (!known || known.has(line)) {
                plain.push(line);
                return;
            }
            if (first < 0) first = i;
            flush();
            node.append(h("mark",{},...marked(line + "\n")));
        });
        flush();
        if (first > 2) requestAnimationFrame(() => { node.scrollTop = (first - 2) * lineHeight; });
        return node;
    }
    /** Where the work on it begins. No button: the key that solved the file before can come a second time. */
    focus() { if (this.title.isConnected) restFocus(this.choices.isConnected && this.choices.childElementCount ? this.choices : this.title); }
    private save() {
        const {data} = this;
        if (!data) return undefined;
        const text = this.text.value;
        return this.resolve(data,{choice:"content",content:data.result.crlf ? text.replaceAll("\n","\r\n") : text});
    }
    private count() {
        const editable = this.data?.result.editable ?? false;
        const list = editable ? blocks(this.text.value,this.data?.markers) : [];
        this.note.textContent = !editable ? "" : list.length ? `남은 충돌 ${list.length}곳` : "남은 충돌 표시 없음";
        this.resetButton.hidden = !this.dirty;
        if (this.data) this.changed();
        this.choices.replaceChildren(...list.slice(0,100).map((block,i) => this.choice(block,i)));
    }
    /** As if the user had typed it, so that the browser can take it back. */
    private put(from: number, to: number, text: string) {
        const all = this.text.value, next = all.slice(0,from) + text + all.slice(to);
        this.text.focus();
        this.text.setSelectionRange(from,to);
        // There is no other way that keeps what can be undone.
        document.execCommand(text ? "insertText" : "delete",false,text);
        if (this.text.value !== next) this.text.value = next;
        this.count();
    }
    private choice(block: Block, i: number) {
        const take = (how: "ours" | "theirs" | "both") => {
            const old = this.text.value, next = choose(old,block,how), rest = old.split("\n").slice(block.to + 1).join("\n").length;
            const from = Math.min(old.split("\n").slice(0,block.from).join("\n").length,next.length), to = Math.max(from,old.length - rest);
            this.put(from,to,next.slice(from,next.length - rest));
            this.focus();
        };
        const look = () => {
            const at = this.text.value.split("\n").slice(0,block.from).join("\n").length;
            this.text.focus();
            this.text.setSelectionRange(at,at);
            this.text.scrollTop = Math.max(0,block.from - 2) * lineHeight;
        };
        return h("div",{class:"git-line"},h("span",{},`${i + 1}. ${block.from + 1}번째 줄`),...(block.unclear ? [h("span",{class:"ui-quiet"},"내용에도 " + "=".repeat(this.data?.markers ?? 7) + " 줄이 있어 둘로 나눌 수 없습니다. 아래에서 직접 고치세요.")] : [button("위쪽 사용",() => take("ours")),
            button("아래쪽 사용",() => take("theirs")),button("둘 다",() => take("both"))]),button("보기",look,{kind:"quiet"}));
    }
}
