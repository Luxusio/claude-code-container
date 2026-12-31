import type { CommitDetail, FileChange } from "../../src/git/domain/model";
import { mac } from "../app/keys";
import { button, h, iconButton, restFocus, select, type Select } from "../ui";
import type { Choice } from "./choices";
import { codeSign, pathLine } from "./files";
import type { Git } from "./git";
import { VirtualList } from "./list";
import { pathText, short, when } from "./words";

/** A commit, compared with one of its parents or with another commit. */
interface Pick { sha: string; other?: string; parent?: string }
interface Chosen extends Pick { commit?: CommitDetail; from?: string; to: string; files: FileChange[]; truncated: boolean }

/** The chosen commit, or two commits that are compared: what is known about them and the files that differ. */
export class Detail {
    private shown: Chosen | undefined;
    /** The commit that is marked could not be read. */
    private missed: (() => unknown) | undefined;
    private readonly head = h("div",{class:"git-head git-line"});
    private readonly box = h("div",{class:"git-detail"});
    private readonly fileBody = h("div",{tabIndex:0,attrs:{role:"listbox","aria-label":"커밋에서 바뀐 파일"},onkeydown:event => this.key(event)});
    private readonly files = new VirtualList(this.fileBody,28,i => this.drawFile(i));
    readonly root = h("section",{class:"git-chosen",ariaLabel:"커밋 상세"},this.head,this.box,this.fileBody);
    constructor(private readonly git: Git) {}

    /** The user turned to this in the history, or to nothing. Whatever was on its way before is not shown any more. */
    private take(sha?: string, other?: string) {
        this.git.history.graph.mark(sha,other);
        return this.git.choices.change("commit");
    }
    /** The list of commits calls this. Moving with the keys only loads the commit where the user stops. */
    choose(sha: string | undefined, other: string | undefined, keys: boolean) {
        // Now, because the user may be somewhere else when the answer comes.
        this.git.showTab("graph");
        const choice = this.take(sha,other);
        const go = () => {
            if (sha) void this.read({sha,other},choice);
            // Moving over the first line, the working changes, does not leave the list.
            else if (keys) this.close();
            else this.git.history.toChanges();
        };
        if (keys) window.setTimeout(() => { if (choice()) go(); },150); else go();
    }
    pick(wanted: Pick) { return this.read(wanted,this.take(wanted.sha,wanted.other)); }
    /** The user went on to something else. What is still being read or looked for must not come between, so the line of what
     *  is shown is selected again. */
    leave() {
        const choice = this.take(this.shown?.sha,this.shown?.other);
        void this.git.history.graph.find();
        return choice;
    }
    /** Reads what could not be read before, while it is still the one that is marked. */
    async again() { await this.missed?.(); }
    private async read(wanted: Pick, choice: Choice, repeat = false) {
        const {git} = this;
        this.missed = undefined;
        const read = await git.attempt("commit",async current => {
            const next = wanted.other ? await this.between(wanted.sha,wanted.other) : await this.one(wanted);
            if (!current()) return;
            this.shown = next;
            this.files.home();
            // Beside the changes the lines of a file stay in view.
            if (git.main.dataset.tab === "graph" || git.compare.showsCommit()) git.compare.close();
            this.draw();
        },{choice,repeat,again:() => this.read(wanted,choice)});
        if (!read) this.missed = () => { if (choice()) return this.read(wanted,choice,true); };
    }
    private async between(from: string, to: string): Promise<Chosen> {
        return {sha:from,other:to,from,to,...await this.git.folder.read<{files: FileChange[]; truncated: boolean}>("gitCompare",{from,to})};
    }
    private async one({sha,parent}: Pick): Promise<Chosen> {
        const commit = await this.git.folder.read<CommitDetail>("gitCommitDetail",{commit:sha,...(parent ? {parent} : {})});
        return {sha,commit,from:parent ?? commit.parents[0],to:sha,files:commit.files,truncated:commit.truncated};
    }
    /** "커밋 1234abcd", for the lines of one of its files. */
    get title() {
        const d = this.shown;
        return !d ? "" : d.commit ? "커밋 " + short(d.commit.sha) : `비교 ${short(d.from)} → ${short(d.to)}`;
    }
    /** The same for who does not see this page. */
    get name() {
        const {commit} = this.shown ?? {};
        return this.title + (commit ? ` "${commit.subject}"` : "");
    }
    private draw() {
        this.git.held(() => {
            const at = document.activeElement, compared = at instanceof HTMLElement && this.box.contains(at) && at.dataset.key === "parent";
            this.paint();
            if (compared) this.box.querySelector<HTMLElement>("[data-key=parent]")?.focus({preventScroll:true});
        });
    }
    private paint() {
        const d = this.shown!, c = d.commit;
        this.git.main.classList.add("chosen");
        this.head.replaceChildren(h("strong",{},c && !this.git.full ? c.subject || "(제목 없음)" : this.title),h("span",{class:"ui-quiet"},`파일 ${d.files.length}${d.truncated ? "+" : ""}`),
            h("span",{class:"git-space"}),
            iconButton("close","커밋 상세 닫기",() => {
                this.close();
                const target = this.git.history.body;
                if (target.checkVisibility?.() !== false) restFocus(target);
                else if (this.git.changes.body.checkVisibility?.() !== false) restFocus(this.git.changes.body);
                else restFocus(this.git.main);
            }));
        this.box.replaceChildren(...(c ? this.about(d,c) : [h("p",{class:"ui-quiet"},(mac ? "⌘를" : "Ctrl을") + " 누르고 선택한 두 커밋을 비교합니다.")]));
        this.files.reset(d.files.length);
        // The list may be lower now.
        this.git.history.graph.reveal();
    }
    private about(d: Chosen, c: CommitDetail): Node[] {
        if (!this.git.full) return [...(c.body ? [h("pre",{},c.body)] : []),h("p",{class:"ui-quiet"},`${c.author} · ${when(c.at)}`)];
        const merge = c.parents.length > 1, stash = merge && /^(WIP on|On) /.test(c.subject);
        const parents: Select = select(c.parents.map((p,i) => ({value:p,label:`부모 ${i + 1} · ${short(p)}`})),{label:"비교할 부모",value:d.from,
            onchange:parent => {
                // It says what the files are compared with, so it changes together with them.
                parents.value = d.from!;
                void this.pick({sha:d.to,parent});
                void this.git.history.graph.find();
            }});
        parents.dataset.key = "parent";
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
        const d = this.shown!, file = d.files[i];
        return h("div",{tip:pathText(file),attrs:{role:"option","aria-selected":String(this.git.compare.showsFile(file))},onclick:() => { if (this.shown === d) this.open(i); }},
            codeSign(file.code),pathLine(file.path));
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
        // Reading a file of this commit is turning to this commit.
        this.leave();
        this.git.compare.openFile({kind:"commit",...(file.kept ? {to:file.kept} : {from:d.from,to:d.to}),file});
        this.files.go(i);
        this.git.history.graph.reveal();
    }
    /** Which file is open has changed. */
    redraw() { if (this.shown) this.files.reset(this.shown.files.length); }
    close() {
        this.shown = undefined;
        this.take();
        this.git.main.classList.remove("chosen");
        // Lines of a commit would look like changes of the present file.
        if (this.git.compare.showsCommit()) this.git.compare.close(); else this.git.changes.draw();
    }
    dispose() { this.files.dispose(); }
}
