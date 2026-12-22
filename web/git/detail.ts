import type { CommitDetail, FileChange } from "../../src/git/domain/model";
import { button, h, iconButton, select } from "../ui";
import type { Git } from "./git";
import { VirtualList } from "./list";
import { pathText, short, split, when } from "./words";

interface Chosen { picked: string; commit?: CommitDetail; from?: string; to: string; files: FileChange[]; truncated: boolean }

/** The chosen commit, or two commits that are compared: what is known about them and the files that differ. */
export class Detail {
    private shown: Chosen | undefined;
    /** A chosen commit is still being read. */
    private awaited = false;
    /** Number of the last choice. What was read for an earlier one is dropped. */
    private choices = 0;
    private timer = 0;
    private readonly head = h("div",{class:"git-head git-line"});
    private readonly box = h("div",{class:"git-detail"});
    private readonly fileBody = h("div",{tabIndex:0,attrs:{role:"listbox","aria-label":"커밋에서 바뀐 파일"},onkeydown:event => this.key(event)});
    private readonly files = new VirtualList(this.fileBody,28,i => this.drawFile(i));
    readonly root = h("section",{class:"git-chosen",ariaLabel:"커밋 상세"},this.head,this.box,this.fileBody);
    constructor(private readonly git: Git) {}

    /** The list of commits calls this. Moving with the keys only loads the commit where the user stops. */
    choose(sha: string | undefined, other: string | undefined, keys: boolean) {
        clearTimeout(this.timer);
        this.choices++;
        // Now, because the user may be somewhere else when the answer comes.
        this.git.showTab("graph");
        this.awaited = sha !== undefined;
        const go = () => {
            if (sha) void this.load(sha,other);
            // Moving over the first line, the working changes, does not leave the list.
            else if (keys) this.close();
            else this.git.history.toChanges();
        };
        if (keys) this.timer = window.setTimeout(go,150); else go();
    }
    /** A commit was chosen elsewhere. It is read as soon as the history was, if nothing else was chosen by then: the answer tells. */
    expect(sha: string) {
        clearTimeout(this.timer);
        this.awaited = true;
        return this.chosen(sha);
    }
    /** Tells later whether this is still the last choice, and was not left. */
    private chosen(sha: string) {
        const here = this.git.folder.here(), mine = ++this.choices;
        return () => here() && mine === this.choices && this.git.history.graph.selected === sha;
    }
    /** The user works on the changes, so a commit that is still being read must not come between. */
    leave() {
        if (!this.awaited) return;
        clearTimeout(this.timer);
        this.awaited = false;
        this.git.message.done("commit");
        this.git.history.graph.mark(this.shown?.picked);
    }
    async load(sha: string, other?: string, parent?: string) {
        // The same commit may have been chosen again since, with another one to compare or for another parent.
        const here = this.git.folder.here(), current = this.chosen(sha), mine = this.choices;
        this.awaited = true;
        const read = await this.git.attempt("commit",async () => {
            const next = other ? await this.between(sha,other) : await this.one(sha,parent);
            if (!current()) return;
            this.awaited = false;
            this.shown = next;
            this.files.at = 0;
            // Beside the changes the lines of a file stay in view.
            if (this.git.main.dataset.tab === "graph" || this.git.compare.showsCommit()) this.git.compare.close();
            this.draw();
        },{again:() => this.load(sha,other,parent),wanted:current});
        // Cut off by hiding the panel, it is read again later.
        if (!read && this.git.folder.visible && here() && mine === this.choices) this.awaited = false;
    }
    private async between(from: string, to: string): Promise<Chosen> {
        return {picked:from,from,to,...await this.git.folder.read<{files: FileChange[]; truncated: boolean}>("gitCompare",{from,to})};
    }
    private async one(sha: string, parent?: string): Promise<Chosen> {
        const commit = await this.git.folder.read<CommitDetail>("gitCommitDetail",{commit:sha,...(parent ? {parent} : {})});
        return {picked:sha,commit,from:parent ?? commit.parents[0],to:sha,files:commit.files,truncated:commit.truncated};
    }
    /** "커밋 1234abcd", for the lines of one of its files. */
    get title() {
        const d = this.shown;
        return !d ? "" : d.commit ? "커밋 " + short(d.commit.sha) : `비교 ${short(d.from)} → ${short(d.to)}`;
    }
    private draw() {
        const d = this.shown!, c = d.commit;
        this.git.main.classList.add("chosen");
        this.head.replaceChildren(h("strong",{},this.title),h("span",{class:"ui-quiet"},`파일 ${d.files.length}${d.truncated ? "+" : ""}`),
            h("span",{class:"git-space"}),
            iconButton("close","커밋 상세 닫기",() => {
                this.close();
                this.git.history.graph.body.focus();
            }));
        this.box.replaceChildren(...(c ? this.about(d,c) : [h("p",{class:"ui-quiet"},"Ctrl 또는 ⌘를 누르고 선택한 두 커밋을 비교합니다.")]));
        this.files.reset(d.files.length);
        // The list may be lower now.
        this.git.history.graph.reveal();
    }
    private about(d: Chosen, c: CommitDetail): Node[] {
        const merge = c.parents.length > 1, stash = merge && /^(WIP on|On) /.test(c.subject);
        const parents = select(c.parents.map((p,i) => ({value:p,label:`부모 ${i + 1} · ${short(p)}`})),{label:"비교할 부모",value:d.from,
            onchange:parent => void this.load(d.to,undefined,parent)});
        return [
            h("strong",{},c.subject),
            ...(c.body ? [h("pre",{},c.body)] : []),
            h("p",{class:"ui-quiet"},`${c.author} <${c.email}> · ${when(c.at)}`),
            ...(c.committer !== c.author ? [h("p",{class:"ui-quiet"},"커밋한 사람 " + c.committer)] : []),
            h("code",{},c.sha),
            h("div",{class:"git-line"},button("여기서 새 브랜치",() => this.git.branchActions.create(c.sha)),
                stash && button("Stash로 적용",() => this.git.stashes.apply(c.sha))),
            ...(merge ? [h("div",{class:"git-line"},h("span",{},"비교 기준"),parents)] : []),
        ];
    }
    private drawFile(i: number) {
        const file = this.shown!.files[i], {folder,name} = split(file.path);
        return h("div",{title:pathText(file),attrs:{role:"option","aria-selected":String(this.git.compare.showsFile(file))},onclick:() => this.open(i)},
            h("b",{data:{code:file.code}},file.code),h("span",{class:"name"},name),h("span",{class:"sub"},folder));
    }
    private key(event: KeyboardEvent) {
        const next = this.files.target(event.key);
        if (next !== undefined) this.files.go(next);
        else if (event.key === "Enter") this.open(this.files.at);
        else return;
        event.preventDefault();
    }
    private open(i: number) {
        const d = this.shown, file = d?.files[i];
        if (!d || !file) return;
        this.files.at = i;
        this.git.compare.openFile({kind:"commit",from:d.from,to:d.to,file});
        this.redraw();
        this.files.show(i);
        this.git.history.graph.reveal();
    }
    /** Which file is open has changed. */
    redraw() { if (this.shown) this.files.reset(this.shown.files.length); }
    close() {
        this.shown = undefined;
        this.git.message.done("commit");
        this.git.main.classList.remove("chosen");
        // Lines of a commit would look like changes of the present file.
        if (this.git.compare.showsCommit()) this.git.compare.close(); else this.git.changes.draw();
        this.git.history.graph.mark(undefined);
    }
    reset() {
        clearTimeout(this.timer);
        this.awaited = false;
        this.close();
    }
    dispose() {
        clearTimeout(this.timer);
        this.files.dispose();
    }
}
