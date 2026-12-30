import type { GraphPage, GraphRow } from "../../src/git/domain/model";
import { button, h, input, loading, setButton, tabs, setTip } from "../ui";
import type { Choice } from "./choices";
import type { Git } from "./git";
import { GraphView } from "./graph";
import { drawLabels } from "./labels";
import { Points } from "./points";
import { Recovery } from "./recovery";
import { short } from "./words";

/** The server looks for no more. */
const found = 100;
type Mode = "graph" | "recovery" | "points";
interface Found { sha: string; subject: string; author: string; at: number }

/** The commits: the graph and the search in it, and beside it what can be brought back. */
export class History {
    private mode: Mode = "graph";
    /** The graph could not be read, and nothing is on its way. */
    private missed = false;
    /** The history is being read for the first time, or will be as soon as the state of the folder is known. */
    private waits = true;
    /** The reading of the graph that is on its way. It is over as well when it does not count any more. */
    private reading: Choice | undefined;
    /** The history has to be read once more after that. */
    private due = false;
    /** The graph leaves out the oldest commits. */
    private capped = false;
    private readonly waiting = loading("커밋 기록을 읽는 중");
    readonly graph: GraphView;
    readonly points: Points;
    private readonly recovery: Recovery;
    private readonly modes = tabs("기록 보기",[{id:"graph",label:"그래프"},{id:"recovery",label:"복구"},{id:"points",label:"대화 시점"}],
        {onselect:id => this.show(id as Mode)});
    private readonly search = input({type:"search",label:"커밋 찾기",placeholder:"커밋 찾기: 메시지, 작성자, ID",max:200});
    private readonly scopeButton = button("현재 브랜치만",() => {
        this.setScope(this.graph.scope === "all" ? "head" : "all");
        this.graph.clear();
        return this.reload();
    },{pressed:false});
    readonly root: HTMLElement;
    constructor(private readonly git: Git) {
        this.graph = new GraphView({
            load:wanted => git.folder.read<GraphPage>("gitGraph",wanted),
            attempt:git.attempt,
            choices:git.choices,
            replaced:() => void this.reload(),
            reading:() => this.reading?.() ?? false,
            absent:() => {
                // Said for each commit, and only as long as it is the chosen one.
                git.message.done("absent");
                git.message.say(this.capped ? "이 커밋은 그래프에 표시하는 최근 커밋 30만 개에 없습니다. 더 오래된 커밋이거나, 어느 브랜치에도 없는 커밋입니다." : "이 커밋은 어느 브랜치에도 없어 그래프에 표시되지 않습니다. 계속 쓰려면 새 브랜치를 만드세요.",{about:"absent",choice:git.choices.now("commit")});
            },
            select:(sha,other,keys) => git.detail.choose(sha,other,keys),
            menu:(row,at) => this.commitMenu(row,at),
            labels:(refs,most) => drawLabels(git,refs,most),
            changes:() => git.folder.kinds,
            working:() => git.full || git.main.dataset.tab === "work",
        });
        this.points = new Points(git);
        this.recovery = new Recovery(git);
        this.search.addEventListener("keydown",event => { if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) void this.find(); });
        this.modes.root.classList.add("git-modes");
        this.root = h("section",{class:"git-history",ariaLabel:"기록"},h("div",{class:"git-head git-line"},this.modes.root,this.scopeButton,this.search),
            h("div",{class:"git-body"},this.waiting,this.graph.body,this.recovery.root,this.points.root));
        this.turn("graph");
    }
    private setScope(scope: "all" | "head") {
        this.graph.scope = scope;
        // An answer about the other scope is not wanted any more.
        this.reading = undefined;
        setButton(this.scopeButton,{pressed:scope === "head"});
    }
    show(mode: Mode) { this.git.held(() => this.turn(mode)); }
    private turn(mode: Mode) {
        if (mode !== this.mode) this.git.detail.leave();
        this.mode = mode;
        this.modes.select(mode);
        this.graph.body.hidden = this.search.hidden = this.scopeButton.hidden = mode !== "graph";
        this.recovery.root.hidden = mode !== "recovery";
        this.points.root.hidden = mode !== "points";
        if (mode === "recovery") void this.recovery.load();
        else if (mode === "points") void this.points.load();
        else this.graph.redraw();
        this.wait();
    }
    /** Says that the history is on its way as long as there is none to show. */
    wait(waits = this.waits) {
        this.waits = waits;
        this.waiting.hidden = !waits || this.graph.known || this.mode !== "graph";
    }
    /** There is no state of the folder now, so nothing more will be asked for. What is on its way still comes. */
    stall() { if (!this.reading?.()) this.wait(false); }
    /** `moved`: branches, tags or stashes are different. Otherwise only what is still missing is read.
     *  `resumed`: what is being read again already. */
    look(moved: boolean, resumed: ReadonlySet<string>) {
        const {mode,recovery,points} = this;
        return Promise.all([
            !resumed.has("graph") && (moved || this.missed) && this.reload(!moved),
            !resumed.has("moves") && mode === "recovery" && (moved || recovery.missing) && recovery.load(!moved),
            !resumed.has("points") && mode === "points" && (moved || points.missing) && points.load(!moved),
        ]);
    }
    /** What of all this is in view, for the keys to go on in. */
    get body() { return this.mode === "recovery" ? this.recovery.root : this.mode === "points" ? this.points.root : this.graph.body; }
    /** One reading at a time. What is on its way is drawn in any case, or a history that changes all the time would never be. */
    private async reload(repeat = false): Promise<void> {
        const {signal} = this.git.folder;
        if (this.reading?.()) {
            this.due = true;
            return;
        }
        let drawn = false;
        this.due = this.missed = false;
        this.wait(true);
        const read = await this.git.attempt("graph",async current => {
            this.reading = current;
            const page = await this.graph.reload(current);
            if (!current()) return;
            this.reading = undefined;
            drawn = true;
            if (page) this.capped = page.capped;
            if (page) setTip(this.search,page.capped ? "최근 커밋 30만 개까지 표시합니다. 더 오래된 커밋은 검색하세요." : "");
            this.wait();
        },{again:() => this.reload(),repeat});
        // The user may have chosen another commit meanwhile, whose line was not asked for.
        if (drawn) return this.due ? this.reload() : this.graph.find();
        if (read) return;
        this.reading = undefined;
        this.missed = true;
        // What was cut off by hiding the panel is read again as soon as the state is known.
        if (!signal.aborted) this.wait(false);
    }
    /** A search is a choice as well: what the user turns to while it runs takes its place. */
    private find() {
        const words = this.search.value.trim(), {git} = this;
        this.show("graph");
        // It was about the words before.
        git.message.done("nothing");
        if (!words) return undefined;
        if (words.length < 2) return git.message.say("검색어는 두 글자부터 쓸 수 있습니다. 더 적고 Enter를 누르세요.",{kind:"state",about:"nothing",choice:git.choices.now("commit")});
        git.showTab("graph");
        return git.attempt("search",async current => {
            const {commits} = await git.folder.read<{commits: Found[]}>("gitSearch",{words});
            if (!current()) return;
            if (commits.length === 1) return void this.locate(commits[0].sha);
            if (!commits.length) return git.message.say(`"${words}"에 맞는 커밋이 없습니다.`,{about:"nothing",choice:git.choices.now("commit")});
            const most = 20, more = commits.length - most;
            git.menu(this.search,[...commits.slice(0,most).map(({sha,subject,author}) =>
                ({label:`${short(sha)}  ${subject.slice(0,70)}  · ${author}`,run:() => void this.locate(sha)})),
            ...(more > 0 ? [{label:commits.length < found ? `${more}개 더 있음` : `${more}개 이상 더 있음`,blocked:"검색어를 더 자세히 적으면 나머지를 찾을 수 있습니다.",run() { /* only says it */ }}] : [])]);
        },{choice:git.detail.leave()});
    }
    /** Shows a commit that was chosen elsewhere: its details, and its line as soon as the history was read. */
    locate(sha: string) {
        this.git.held(() => {
            this.show("graph");
            this.git.showTab("graph");
        });
        if (this.graph.scope === "head") this.setScope("all");
        const details = this.git.detail.pick({sha});
        this.graph.seek();
        return Promise.all([details,this.reload()]);
    }
    /** From the commits to the present changes. */
    toChanges() {
        this.git.detail.close();
        this.git.showTab("work");
        this.git.commit.draw();
    }
    private commitMenu(row: GraphRow, at: HTMLElement) {
        const {folder,branchActions,plugins,message} = this.git;
        if (!folder.status) return;
        const copy = {label:"커밋 ID 복사",run:() => navigator.clipboard.writeText(row.sha).catch(() => message.say(row.sha))};
        // What changes the history belongs to all of Git.
        if (!this.git.full) return this.git.menu(at,[copy,...plugins.items("commit",[row.sha])]);
        // The menu of one of two compared commits is about both, in the order they were selected.
        const stash = row.refs.find(r => r.kind === "stash"), kept = stash && folder.refs?.stashes.find(s => s.sha === row.sha);
        if (kept) return this.git.menu(at,this.git.stashes.items(kept));
        const {chosen} = this.graph, commits = chosen.includes(row.sha) ? chosen : [row.sha];
        this.git.menu(at,[
            {label:"여기서 새 브랜치",run:() => branchActions.create(row.sha)},
            {label:"새 작업 사본에서 열기",run:() => branchActions.addWorktree(row.sha)},
            {label:"여기에 태그",run:() => branchActions.tag(row.sha)},
            // Git asks which side of a merge should stay, and that is not a question for a menu.
            ...(row.sha === folder.status.head ? row.parents.length > 1 ? [] : [{label:"이 커밋 취소 (내용은 스테이징에 남음)",run:() => this.git.commit.takeBack(row.sha)}]
                : [...branchActions.integrate(row.sha,short(row.sha)),{label:"이 커밋만 가져오기 (cherry-pick)",run:() => branchActions.pick("cherry-pick",row.sha)}]),
            ...(row.parents.length > 1 ? [] : [{label:"이 커밋 되돌리기 (revert)",run:() => branchActions.pick("revert",row.sha)}]),
            copy,
            ...plugins.items("commit",commits),
        ]);
    }
    private clearCap() {
        this.capped = false;
        setTip(this.search,"");
    }
    /** Another folder is shown. */
    reset() {
        this.clearCap();
        this.graph.clear();
        this.missed = false;
        this.wait(true);
        this.recovery.reset();
        this.resetPoints();
    }
    /** The folder is not a repository any more. Conversation points stay because they belong to the project and session. */
    clear() {
        this.clearCap();
        this.reading = undefined;
        this.due = this.missed = false;
        this.graph.clear();
        this.recovery.reset();
        this.wait(false);
    }
    refreshPoints() { if (this.mode === "points" && this.git.folder.visible) void this.points.load(true); }
    /** The branches were read, and the stashes with them. */
    drawStashes() { this.recovery.draw(); }
    /** They belong to a project and a session. */
    resetPoints() {
        this.points.reset();
        if (this.mode === "points" && this.git.folder.visible) void this.points.load();
    }
    dispose() { this.graph.dispose(); }
}
