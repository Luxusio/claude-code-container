import type { DiffResult, FileChange, Row, Status } from "../../src/git/domain/model";
import { button, h, iconButton, setButton, setTip } from "../ui";
import type { Choice } from "./choices";
import { Conflicts } from "./conflicts";
import { DiffView, lineEnds, spotsOf, withoutLines, type DiffActions } from "./diff";
import type { Git } from "./git";
import { codeWord } from "./files";
import { joined, layerName, pathText } from "./words";

type CommitFile = {kind: "commit"; from?: string; to: string; file: FileChange};
type Shown = {kind: "row"; row: Row} | CommitFile;

/** The lines of one file: a change of the folder, a file of a commit, or a conflict. */
export class Compare {
    private shown: Shown | undefined;
    private whitespace = true;
    /** The lines could not be read. */
    private missed = false;
    /** The file whose lines are drawn. */
    private drawn = "";
    private readonly title = h("strong");
    private readonly note = h("span",{class:"ui-quiet note",attrs:{role:"status"}});
    private readonly view = new DiffView();
    readonly conflicts: Conflicts;
    private readonly tools: HTMLElement;
    readonly root: HTMLElement;
    constructor(private readonly git: Git) {
        this.conflicts = new Conflicts(git);
        let beside = false;
        const split: HTMLButtonElement = button("나란히",() => {
            beside = !beside;
            setButton(split,{pressed:beside});
            this.view.setSplit(beside);
        },{kind:"quiet",pressed:false});
        const blank: HTMLButtonElement = button("공백 무시",() => {
            this.whitespace = !this.whitespace;
            setButton(blank,{pressed:!this.whitespace});
            this.git.choices.change("file");
            return this.load();
        },{kind:"quiet",pressed:false});
        this.tools = h("span",{class:"git-view"},split,blank);
        this.root = h("section",{class:"git-diff",ariaLabel:"파일 비교"},
            h("div",{class:"git-head"},this.title,h("div",{class:"git-tools"},this.view.bar,this.tools,
                iconButton("close","파일 비교 닫기",() => this.close())),this.note),
            h("div",{class:"git-body"},this.view.body,this.conflicts.root));
    }
    /** Only all of Git has the switch for this and says that it is on. */
    private get exact() { return this.whitespace || !this.git.full; }
    get isOpen() { return this.shown !== undefined; }
    showsRow(id: string) { return this.shown?.kind === "row" && this.shown.row.id === id; }
    showsCommit() { return this.shown?.kind === "commit"; }
    showsFile(file: FileChange) { return this.shown?.kind === "commit" && this.shown.file === file; }

    /** Draws lines, and stays where the user is if they are of the same file. */
    private draw(name: string, data: DiffResult, actions: DiffActions) {
        this.view.show(data,actions,name === this.drawn);
        this.drawn = name;
    }
    private show(next: Shown | undefined) {
        this.shown = next;
        this.git.choices.change("file");
    }
    openRow(row: Row) {
        // Putting two versions together needs all of it.
        if (row.layer === "conflict") this.git.showFull(true);
        this.conflicts.put(row);
        this.show({kind:"row",row});
        this.git.changes.draw();
        return this.load();
    }
    openFile(file: CommitFile) {
        this.conflicts.put();
        this.show(file);
        void this.load();
    }
    close() { this.git.held(() => this.end()); }
    private end() {
        this.conflicts.put();
        this.show(undefined);
        this.git.main.classList.add("nofile");
        this.drawn = "";
        this.view.show();
        this.git.detail.redraw();
        this.git.changes.draw();
    }
    /** The folder is in a new state. `own`: after a change made here. */
    follow(before: Status | undefined, next: Status, own: boolean) {
        const {shown,conflicts,git} = this;
        if (shown?.kind !== "row") return undefined;
        // The end of that says how the file is.
        if (conflicts.isSolving(shown.row.id)) return undefined;
        const now = next.changes.find(r => r.id === shown.row.id);
        if (!now) {
            // Ended here, for example with all of the merge, it is no news. What was typed is given back.
            if (own || !conflicts.editing) this.close();
            else git.message.say("이 파일의 충돌이 다른 곳에서 없어져 편집한 내용을 저장할 수 없습니다. 파일을 닫으세요. 편집한 내용은 복사할 수 있게 따로 보여 드립니다.",{kind:"state",about:"edit"});
            return undefined;
        }
        if (now.seen !== shown.row.seen) {
            if (conflicts.editing) {
                git.message.say("편집하는 동안 이 파일이 다른 곳에서 바뀌었습니다. 내용을 복사해 둔 뒤 파일을 다시 선택하세요.",{kind:"state",about:"edit"});
                return undefined;
            }
            shown.row = now;
            return this.load(own ? "" : "파일이 바뀌어 다시 읽었습니다.");
        }
        const {folder} = git;
        return folder.locked(before) !== folder.locked(next) && !conflicts.editing ? this.load() : undefined;
    }
    /** Reads what could not be read before. Nobody asked for it, so nothing is said if it fails again. */
    async again() { if (this.missed) await this.load("",true); }
    private async load(news = "", repeat = false): Promise<void> {
        const {shown,git} = this;
        this.missed = false;
        if (!shown) return;
        const conflict = shown.kind === "row" && shown.row.layer === "conflict";
        git.main.classList.remove("nofile");
        git.main.dataset.shown = shown.kind;
        this.title.textContent = pathText(shown.kind === "row" ? shown.row : shown.file);
        setTip(this.title,this.title.textContent);
        if (!repeat) this.note.textContent = "읽는 중…";
        this.conflicts.root.hidden = !conflict;
        this.tools.hidden = conflict || !this.git.full;
        this.view.body.hidden = conflict;
        const read = await git.attempt("lines",async current => {
            if (conflict) {
                const data = await this.conflicts.load(shown.row,current);
                if (!data) return;
                // What is shown and what a decision refers to must be the same state.
                shown.row = {...shown.row,seen:data.seen};
                this.note.textContent = joined(data.kind,news);
            } else if (shown.kind === "row") await this.loadRow(shown,current,news);
            else await this.loadFile(shown,current);
        },{again:() => this.load(news),choice:git.choices.now("file"),repeat});
        if (read) return;
        this.missed = true;
        this.note.textContent = "읽지 못했습니다";
        this.drawn = "";
        this.view.show();
        this.conflicts.clear();
    }
    private async loadRow(shown: {row: Row}, current: Choice, news: string) {
        const {folder} = this.git, data = await folder.read<DiffResult>("gitDiff",{id:shown.row.id,whitespace:this.exact});
        if (!current()) return;
        const {row} = shown, staged = row.layer === "staged", name = JSON.stringify([folder.checkout,row.layer,row.path]);
        // The list may still be older than what the user sees here now.
        const listed = folder.status?.changes.find(r => r.id === row.id);
        if (data.seen) row.seen = data.seen;
        if (listed && data.seen) listed.seen = data.seen;
        this.note.textContent = joined(this.git.full ? layerName(row.layer) : codeWord(row.code),...this.about(data,true),!this.whitespace && this.git.full && "공백을 무시하는 동안에는 줄을 고를 수 없습니다",news);
        // The numbers of the lines fit only this diff, and after the change there is a new one.
        let running = false;
        const apply = async (lines: number[]) => {
            if (running) return;
            running = true;
            try { await this.git.run({kind:staged ? "unstage-lines" : "stage-lines",file:row.id,lines},{patch:data.patch}); }
            finally { running = false; }
        };
        const uncommitted = "아직 커밋하지 않은 변경";
        if (!this.git.full) {
            const dual = !!folder.status?.changes.some(r => r.id !== row.id && r.layer !== "conflict" && r.path === row.path);
            if (!dual && !data.truncated) this.git.review.relocate(uncommitted,row.path,() => spotsOf(data));
            return this.draw(name,data,this.remarks(uncommitted,row.path));
        }
        this.draw(name,data,folder.locked() ? {} : {verb:staged ? "스테이징 해제" : "스테이징",apply});
    }
    private async loadFile({from,to,file}: CommitFile, current: Choice) {
        const data = await this.git.folder.read<DiffResult>("gitCommitDiff",{...(from ? {from} : {}),to,path:file.path,
            ...(file.from ? {earlier:file.from} : {}),whitespace:this.exact});
        if (!current()) return;
        this.note.textContent = joined(this.git.detail.title,...this.about(data));
        this.draw(JSON.stringify([from,to,file.path]),data,this.remarks(this.git.detail.name,file.path));
    }
    private remarks(version: string, path: string): DiffActions {
        const {review} = this.git;
        return {remark:line => review.write({version,path,...line}),remarked:line => review.has({version,path,...line})};
    }
    mark() { if (this.shown) this.view.mark(); }
    focus(): boolean {
        if (!this.shown || this.view.body.hidden || this.root.checkVisibility?.() === false) return false;
        this.view.body.focus({preventScroll:true});
        return typeof this.root.checkVisibility !== "function" || document.activeElement === this.view.body;
    }
    /** `present`: a change that can still be staged. */
    private about(data: DiffResult, present = false) {
        return [data.binary && "바이너리 파일",data.oldMode && `모드 ${data.oldMode} → ${data.newMode}`,
            data.truncated && "너무 커서 일부만 표시합니다." + (present && this.git.full ? " 파일 전체로만 스테이징할 수 있습니다." : ""),
            withoutLines(data),lineEnds(data)];
    }
    dispose() { this.conflicts.end(); this.view.dispose(); }
}
