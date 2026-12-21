import type { Conflict, ConflictSide } from "../../src/git/domain/model";
import { button, el } from "./dom";

export interface Block { from: number; to: number; ours: string[]; base?: string[]; theirs: string[] }
/** Conflict blocks that Git wrote into the file. */
export function blocks(text: string): Block[] {
    const found: Block[] = [];
    let open: Block | undefined, part: string[] = [];
    text.split("\n").forEach((line,i) => {
        if (/^<{7}( |$)/.test(line)) { open = {from:i,to:i,ours:[],theirs:[]}; part = open.ours; }
        else if (open && /^\|{7}( |$)/.test(line)) part = open.base = [];
        else if (open && /^={7}$/.test(line)) part = open.theirs;
        else if (open && /^>{7}( |$)/.test(line)) { found.push({...open,to:i}); open = undefined; }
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

export class ConflictView {
    private original = "";
    private data: Conflict | undefined;
    private readonly text = el("textarea",{"aria-label":"해결한 결과",oninput:() => this.count()});
    private readonly note = el("span",{class:"note"});
    private readonly choices = el("div",{class:"git-blocks"});
    private readonly saveButton = button("이 내용으로 해결",() => this.save(),{class:"primary"});
    constructor(readonly root: HTMLElement, private readonly resolve: (conflict: Conflict, how: Resolution) => void) {}
    get dirty() { return this.data !== undefined && this.data.result.editable && this.text.value !== this.original; }
    get edit() { return {seen:this.data!.seen,text:this.text.value}; }
    set edit({text}) { this.text.value = text; this.count(); }
    get id() { return this.data?.id; }
    show(data: Conflict | undefined) {
        this.data = data;
        this.root.replaceChildren();
        if (!data) return;
        // A text field only knows LF. A file that uses CRLF throughout gets it back when it is saved.
        this.original = this.text.value = (data.result.text ?? "").replaceAll("\r\n","\n");
        this.original = this.text.value;
        const side = (title: string, value: ConflictSide, how?: "ours" | "theirs") => el("section",{class:"side"},el("h4",{title:value.label},title + " · " + value.label),
            value.text !== undefined ? this.lines(value.text,how ? data.base.text : undefined) : el("pre",{tabIndex:0},(value.binary ? "바이너리 파일" : value.tooLarge ? "너무 큰 파일" : "이쪽에는 파일이 없습니다.")),
            ...(how ? [button(value.exists ? "이쪽 전체 사용" : "파일 삭제로 해결",() => this.resolve(data,{choice:how}))] : []));
        const rebase = data.ours.label.startsWith("새 기준");
        this.root.append(el("div",{class:"git-sides"},side("공통",data.base),side(rebase ? "기준 쪽" : "현재 쪽",data.ours,"ours"),side(rebase ? "내 커밋" : "가져온 쪽",data.theirs,"theirs")));
        const actions = el("div",{class:"git-line"},el("strong",{},"결과"),this.note);
        if (data.result.editable) { actions.append(this.saveButton); this.root.append(actions,this.choices,this.text); }
        else this.root.append(actions,el("p",{},"이 파일은 여기서 편집할 수 없습니다. 위에서 한쪽을 고르거나, 편집기에서 고친 뒤 아래 버튼을 누르세요."));
        actions.append(button("편집기에서 고친 파일 그대로 사용",() => this.resolve(data,{choice:"file"})));
        this.count();
    }
    /** Lines that the common version does not have are marked, and the first of them is in view. */
    private lines(text: string, base?: string) {
        const node = el("pre",{tabIndex:0}), rows = text.split("\n");
        if (rows.at(-1) === "") rows.pop();
        const known = base === undefined ? undefined : new Set(base.split("\n"));
        let first = -1, plain: string[] = [];
        const flush = () => { if (plain.length) node.append(el("span",{},plain.join("\n") + "\n")); plain = []; };
        rows.forEach((row,i) => {
            if (!known || known.has(row)) { plain.push(row); return; }
            if (first < 0) first = i;
            flush(); node.append(el("mark",{},row + "\n"));
        });
        flush();
        if (first > 2) requestAnimationFrame(() => { node.scrollTop = (first - 2) * 18; });
        return node;
    }
    private save() {
        const {data} = this;
        if (data) this.resolve(data,{choice:"content",content:data.result.crlf ? this.text.value.replaceAll("\n","\r\n") : this.text.value});
    }
    private count() {
        const list = blocks(this.text.value);
        this.note.textContent = this.data?.result.editable ? list.length ? `남은 충돌 ${list.length}곳` : "남은 충돌 표시 없음" : "";
        this.choices.replaceChildren(...list.slice(0,100).map((block,i) => {
            const take = (how: "ours" | "theirs" | "both") => { this.text.value = choose(this.text.value,block,how); this.count(); };
            return el("div",{class:"git-line"},el("span",{},`${i + 1}. ${block.from + 1}번째 줄`),button("위쪽 사용",() => take("ours")),button("아래쪽 사용",() => take("theirs")),button("둘 다",() => take("both")),
                button("보기",() => { const at = this.text.value.split("\n").slice(0,block.from).join("\n").length; this.text.focus(); this.text.setSelectionRange(at,at); this.text.scrollTop = Math.max(0,block.from - 2) * 18; }));
        }));
    }
}
