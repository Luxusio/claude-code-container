import "../ui/tokens/work-tokens.css";
import "./panel.css";
import type { DiffResult, Outcome, Preview, Request, Status } from "../../src/git/domain/model";
import { RequestError, type App, type ChangeNotice, type Panel, type PanelModule, type Scope } from "../app/contract";
import { createIntent } from "../app/change";
import { explain, stateByCode, wasTold } from "../app/errors";
import { button, h, iconButton, leaveDialog, notice, restFocus, select, setButton, setOptions, tabs, setTip, toast, type NoticeStep } from "../ui";
import { closePopoversIn } from "../ui/molecules/float";
import { BranchActions } from "./branch-actions";
import { Branches } from "./branches";
import { Changes } from "./changes";
import { Choices, type Choice } from "./choices";
import { CommitBox } from "./commit";
import { Compare } from "./compare";
import { Detail } from "./detail";
import { withoutLines } from "./diff";
import { Drag } from "./drag";
import { PluginActions } from "./plugin-actions";
import { Folder, isCancelled, maybeDone, type Step, type Target } from "./folder";
import type { Git, Tab } from "./git";
import { History } from "./history";
import { createMenu } from "./menu";
import { Message } from "./message";
import { Operation } from "./operation";
import { Review } from "./review";
import { Remotes } from "./remotes";
import { openSheet, runDirectly, type DirectResult, type Said, type SheetHost, type SheetOptions } from "./sheet";
import { Stashes } from "./stash";
import { agreedTo, isAgreed } from "./agreed";
import { Undo } from "./undo";
import { joined, operations, requests, short } from "./words";
import "./icons";

/** The repository further up that has this folder. */
const insideOf = ({details}: RequestError) => (details as {inside?: string} | undefined)?.inside;
/** How a change went, with what the user has to know besides. Nothing if the panel shows it anyway. */
function resultOf({altered,state,note = ""}: Outcome, said?: Said): Said & {kind: "info" | "state"} | undefined {
    if (altered) return {kind:"state",text:(said?.text ?? "커밋했습니다.") + " 그 사이 훅이나 다른 프로그램이 고친 파일이 있으니 내용을 확인하세요: " + altered.map(f => f.path).slice(0,20).join(", ") + (note ? " " + note : "")};
    if (state === "conflict") return {kind:"state",text:"충돌이 있습니다. 파일을 하나씩 해결하세요." + (note ? " " + note : "")};
    if (note === "answer-lost") return {kind:"info",text:"연결이 끊겼지만 원격에 반영된 것을 확인했습니다. 다시 보내지 않았습니다."};
    if (note && !/^[0-9a-f]{40,64}$/.test(note)) return {kind:"info",text:note};
    return said && {kind:"info",...said};
}
/** The same for the page, when the user looks at something else. */
function toldOf(outcome: Outcome, said?: Said, open?: NoticeStep): string | ChangeNotice {
    const {kind,text = "마쳤습니다."} = resultOf(outcome,said) ?? {};
    return kind === "state" ? {kind,text,...(open ? {next:open} : {})} : text;
}
/** Whether the user works with all of Git. Kept for this browser. */
const level = "ccc-git-level";
function wantsFull() {
    try { return localStorage.getItem(level) === "full"; }
    catch { return false; }
}
function keepFull(full: boolean) {
    try { localStorage.setItem(level,full ? "full" : "simple"); }
    catch { /* It holds until the page is closed. */ }
}
/** Creates the parts, puts them in their places and tells them what is new. */
class GitPanel implements Panel, Git {
    readonly main = h("div",{class:"git-main nofile",data:{tab:"work"}});
    readonly folder: Folder;
    readonly message: Message;
    readonly choices = new Choices(() => this.message.settle());
    readonly stashes: Stashes = new Stashes(this);
    readonly branchActions: BranchActions = new BranchActions(this);
    readonly plugins: PluginActions = new PluginActions(this);
    readonly changes: Changes = new Changes(this);
    readonly commit: CommitBox = new CommitBox(this);
    readonly compare: Compare = new Compare(this);
    readonly detail: Detail = new Detail(this);
    readonly branches: Branches = new Branches(this);
    readonly history: History;
    readonly drag: Drag = new Drag(this);
    readonly undo: Undo = new Undo(this);
    readonly review: Review = new Review(this);
    full = wantsFull();
    private readonly remotes = new Remotes(this);
    private readonly operation = new Operation(this);
    private readonly rowMenu: ReturnType<typeof createMenu>;
    private sheet: {readonly open: boolean; close(): void} | undefined;
    private readonly stopEvents: () => void;
    /** How often each thing was read. */
    private readonly turns = new Map<string,number>();
    /** A branch that the user wants to merge here. The question needs the state of the folder. */
    private wished: string | undefined;
    /** `held` runs. What it does can have such parts, and only the end of all of it tells where the user is. */
    private holding = false;
    /** Readings that hiding the panel cut off. */
    private cut: {about: string; current: Choice; again(): unknown}[] = [];

    private readonly folders = select([],{label:"저장소",onchange:checkout => this.openFolder(checkout)});
    private readonly branch = button("",() => this.branchMenu(),{icon:"git"});
    private readonly distance = h("span",{class:"ui-quiet"});
    private readonly pointButton = iconButton("point","시점 기록",() => this.history.points.record());
    private readonly undoButton = this.tool("되돌리기","undo",() => this.undo.run());
    private readonly branchButton = this.tool("브랜치","git",() => this.branchActions.create(this.folder.status!.head,{change:true}));
    private readonly stashButton = this.tool("Stash","stash",() => this.stashes.save());
    private readonly popButton = this.tool("Pop","pop",() => this.stashes.pop());
    /** The bar for who does not work with Git: what can be taken back, the branch for who knows it, and the way to all the rest. */
    private readonly plainFolders = select([],{label:"저장소",onchange:checkout => this.openFolder(checkout)});
    private readonly plainUndo = button("",() => this.undo.run(),{kind:"quiet",icon:"undo"});
    private readonly plainBranch = h("span",{class:"ui-quiet"});
    private readonly plainBar = h("div",{class:"git-plain git-line"},this.plainFolders,this.plainUndo,h("span",{class:"git-space"}),this.plainBranch,
        button("Git 전체 보기",() => this.showFull(true),{kind:"quiet",icon:"git"}));
    private readonly tabs = tabs("Git",[{id:"work",label:"변경"},{id:"graph",label:"기록"},{id:"refs",label:"브랜치"}],
        {onselect:id => this.showTab(id as Tab)});

    constructor(private readonly root: HTMLElement, readonly app: App, scope: Scope) {
        this.folder = new Folder(app,scope,this.choices,{
            draw:() => {
                this.held(() => this.drawBar());
                this.commit.draw();
                this.review.arrive();
            },
            status:(before,own) => this.follow(before,own),
            references:() => {
                this.branches.draw();
                this.held(() => {
                    this.history.drawStashes();
                    this.drawBar();
                });
            },
            same:() => {
                this.compare.conflicts.keep(this.folder.status!.changes);
                this.bring();
                return this.look(false);
            },
            readable:() => this.message.done("state"),
            failed:error => {
                if (!this.unrecorded(error)) this.message.fail(error,{about:"state",again:() => this.folder.poll()});
                this.history.stall();
            },
            gone:next => {
                if (next === undefined) {
                    this.leave();
                    this.message.say("연결된 폴더가 없습니다.");
                    this.history.stall();
                    return;
                }
                this.openFolder(next);
                const name = this.folder.repositories.find(r => r.checkout === next)?.name;
                this.message.say(`보던 폴더가 더 이상 연결되어 있지 않아 ‘${name}’ 저장소를 보여 줍니다.`);
            },
            attempt:(about,work,options) => this.attempt(about,work,options),
            none:why => {
                if (why) this.message.say(why);
                this.history.stall();
            },
        });
        this.wished = scope.merge;
        this.message = new Message(app,() => this.folder.poll(),work => this.held(work));
        this.history = new History(this);
        this.rowMenu = createMenu();
        this.branch.classList.add("git-branch");
        this.branch.setAttribute("aria-haspopup","menu");
        this.tabs.root.classList.add("git-tabs");
        setTip(this.pointButton,"이 대화의 현재 Git 상태를 기록합니다");
        const work = h("section",{class:"git-work",ariaLabel:"변경"},this.changes.head,this.changes.body,this.commit.root);
        for (const part of [this.changes.head,this.changes.body,this.commit.root]) part.addEventListener("focusin",() => this.detail.leave());
        this.main.dataset.tab = this.home;
        this.main.append(this.branches.root,this.history.root,work,this.detail.root,this.compare.root);
        root.classList.add("git-panel2");
        root.dataset.level = this.full ? "full" : "simple";
        root.prepend(this.plainBar,h("div",{class:"git-bar"},h("div",{class:"git-place"},this.folders,this.branch),
            h("div",{class:"git-acts"},this.undoButton,...this.remotes.buttons,this.branchButton,this.stashButton,this.popButton,this.distance,h("span",{class:"git-space"}),this.pointButton,
                this.tool("간단히","shrink",() => this.showFull(false)))),this.operation.root,this.message.root,this.message.returned,this.tabs.root,this.main,this.review.root);
        // The user may come from the editor beside it, where a file was just saved.
        root.addEventListener("pointerenter",this.enter);
        const topics = ["git.changed","project.changed","repository.changed","plugin.changed","session.started","session.ended"];
        this.stopEvents = app.onEvents(topics,(events,gap) => {
            if (gap || events.some(e => e.type.startsWith("session."))) void this.review.refresh();
            if (!gap && !events.some(e => e.project === undefined || e.project === this.folder.scope.project)) return;
            if (gap || events.some(e => e.type === "git.changed" && e.data?.points === true && (!this.folder.scope.session || e.data?.session === this.folder.scope.session)))
                this.history.refreshPoints();
            const common = this.folder.status?.common ?? this.folder.repositories.find(r => r.checkout === this.folder.checkout)?.common;
            const touched = events.some(e => e.type === "git.changed" && e.data?.points !== true
                && (common !== undefined
                    ? e.data?.repository === undefined || e.data?.repository === common
                    : e.data?.checkout === undefined || e.data?.checkout === this.folder.checkout));
            this.folder.news(gap || events.some(e => e.type !== "git.changed"),gap || touched);
        });
        this.draw();
    }
    private readonly enter = () => { if (!this.folder.busy) void this.folder.poll(); };

    private tool(label: string, sign: string, run: () => unknown) {
        const made = button(label,run,{kind:"quiet",icon:sign});
        made.classList.add("git-tool");
        return made;
    }

    // For the parts -------------------------------------------------------------
    /** What is shown first. */
    private get home(): Tab { return this.full ? "work" : "graph"; }
    get narrow() { return this.tabs.root.checkVisibility(); }
    /** Kept for this browser. A change of the level also changes the size. Small again, it stays what it was. */
    showFull(full: boolean, resize = true) { if (full !== this.full) this.held(() => this.turnFull(full,resize)); }
    private turnFull(full: boolean, resize: boolean) {
        if (resize) this.app.enlarge?.(full);
        this.full = full;
        this.root.dataset.level = full ? "full" : "simple";
        keepFull(full);
        this.drag.clear();
        const closed = this.rowMenu.close();
        const opener = this.closeSelectPopovers();
        this.history.show("graph");
        this.detail.close();
        this.compare.close();
        this.showTab(this.home);
        this.draw();
        if (closed) this.restoreMenuFocus(closed.back);
        else if (opener) this.restoreMenuFocus(opener);
    }
    held(work: () => void) {
        const at = document.activeElement, own = !this.holding && at instanceof HTMLElement && this.root.contains(at);
        if (!own) return work();
        const goOn = this.returning(at);
        this.holding = true;
        try { work(); } finally { this.holding = false; }
        goOn();
    }
    private visibleList(beside?: Element | null) {
        const {changes,history,branches} = this, lists = [changes.body,history.body,branches.body];
        if (this.main.dataset.tab === "graph") lists.unshift(history.body);
        const inView = lists.filter(list => list.checkVisibility());
        return inView.find(one => beside?.contains(one)) ?? inView[0];
    }
    private closeSelectPopovers() {
        const active = document.activeElement;
        const opener = [...this.root.querySelectorAll<HTMLButtonElement>(".ui-select")].find(s => (s.popoverTargetElement as HTMLElement | null)?.contains(active));
        closePopoversIn(this.root);
        return opener ?? null;
    }
    private restoreMenuFocus(back: HTMLElement | null) {
        if (!this.folder.visible) return;
        if (back && back !== document.body && back.isConnected && this.root.contains(back)
            && back.checkVisibility?.() !== false && !(back as HTMLButtonElement).disabled && !back.closest("[inert]")) {
            back.focus({preventScroll:true});
            if (document.activeElement === back) return;
        }
        restFocus(this.visibleList(back?.closest(".git-main>section")) ?? this.root);
    }
    /** To be called when `at` may be gone: then the keys go on in the list that it stood beside, or in one that is in view. */
    private returning(at: HTMLElement) {
        const beside = at.closest(".git-main>section");
        return () => {
            const now = document.activeElement;
            if (at.checkVisibility() || now !== at && now !== document.body) return;
            const list = this.visibleList(beside);
            if (list) restFocus(list);
        };
    }
    enlarged(large: boolean) { if (large) this.showFull(true,false); }
    showTab(tab: Tab) {
        const left = this.main.dataset.tab !== tab;
        this.main.dataset.tab = tab;
        this.tabs.select(tab);
        const closed = left ? this.rowMenu.close() : null;
        const opener = left ? this.closeSelectPopovers() : null;
        if (left) {
            this.branches.leave();
            this.detail.leave();
        }
        this.history.graph.redraw();
        if (closed) this.restoreMenuFocus(closed.back);
        else if (opener) this.restoreMenuFocus(opener);
    }
    menu: Git["menu"] = (at,items) => this.rowMenu.open(at,items);
    private openGit(target: Target): NoticeStep {
        return {label:"Git 열기",run:() => this.app.open("git",{project:target.project,checkout:target.checkout})};
    }
    tell(target: Target, what: string, text: string, {kind = "state",open = kind === "state",output,stays = false,next:step}: {kind?: "info" | "state"; open?: boolean; output?: string; stays?: boolean; next?: NoticeStep} = {}) {
        if (this.folder.isShown(target)) {
            if (stays) {
                const shownText = this.folder.repositories.length > 1 && target.name ? `‘${target.name}’ 저장소: ${text}` : text;
                return this.message.keep(shownText,step);
            }
            this.message.say(text,{kind,output,next:step});
            return undefined;
        }
        const full = this.folder.about(what,target) + ": " + text;
        if (kind === "info" && !open && !output && !step && !stays) { this.app.say(full); return undefined; }
        let close: () => void = () => undefined;
        const steps: NoticeStep[] = [
            ...(step ? [step] : []),
            ...(open ? [{label:"Git 열기",run:() => {
                if (!leaveDialog(made)) return;
                close();
                this.app.open("git",{project:target.project,checkout:target.checkout});
            }}] : []),
        ];
        const made: HTMLElement = notice({kind,text:full,...(output ? {output} : {})},{next:steps});
        close = toast(made,{stay:true,...(output || stays ? {} : {key:"git:" + target.project + ":" + target.checkout + ":" + what})});
        return close;
    }
    private needConfirm(target: Target, what: string, asked: DirectResult) {
        const text = asked.text ? asked.text.replace(/이 창을 닫고 /g,"")
            : asked.reason === "preview-failed" ? "실행할 내용을 확인하지 못해 완료하지 않았습니다. Git 화면에서 상태를 확인한 뒤 다시 시도하세요."
            : asked.reason === "changed" ? "그 사이 저장소 상태가 바뀌어 확인이 필요하므로 완료하지 않았습니다. Git 화면에서 확인한 뒤 다시 실행하세요."
            : "확인이 필요해 완료하지 않았습니다. Git 화면에서 내용을 확인한 뒤 다시 실행하세요.";
        this.tell(target,what,text);
    }
    failed(error: unknown, target?: Target, what?: string, why?: string) {
        if (wasTold(error)) return;
        if (target && !this.folder.isShown(target)) {
            if (isCancelled(error)) this.tell(target,what ?? "Git",why ?? error.original,{kind:why ? "state" : "info",open:!!why});
            else this.app.failed(error,{about:what ? this.folder.about(what,target) + ":" : undefined,why,scope:{project:target.project,checkout:target.checkout}});
            return;
        }
        // The user wanted it to end.
        if (isCancelled(error)) this.message.say(why ?? error.original,why ? {kind:"state"} : undefined); else this.message.fail(error,{why});
    }
    private readonly start = {label:"변경 기록 시작",run:() => this.begin()};
    private closeSheet() {
        const open = this.sheet;
        this.sheet = undefined;
        open?.close();
    }
    /** That nothing is recorded here is no failure of what was asked, and the way on is the same whoever learns it first. */
    private unrecorded(error: unknown) {
        if (!(error instanceof RequestError) || error.code !== "not-a-repository") return false;
        for (const about of this.turns.keys()) if (about !== "folders" && about !== "points") this.turns.set(about,(this.turns.get(about) ?? 0) + 1);
        const current = this.folder.repositories.find(r => r.checkout === this.folder.checkout);
        if (this.folder.status || this.folder.refs || this.history.graph.known || (current && current.problem !== "not-a-repository")) {
            this.closeSheet();
            this.drag.clear();
            const closed = this.rowMenu.close();
            const opener = this.closeSelectPopovers();
            this.wished = undefined;
            // Clear status before compare.close() so conflicts.put() does not keep stale rows; hand back any unsaved edit.
            this.folder.status = undefined;
            this.folder.refs = undefined;
            this.folder.missed = false;
            this.compare.close();
            this.compare.conflicts.keep([]);
            this.detail.close();
            if (current) Object.assign(current,{problem:"not-a-repository",branch:undefined,detached:undefined,head:undefined,changes:0,truncated:false,operation:undefined});
            this.changes.reset();
            this.history.clear();
            this.branches.reset();
            this.draw();
            if (closed) this.restoreMenuFocus(closed.back);
            else if (opener) this.restoreMenuFocus(opener);
        }
        const above = insideOf(error);
        if (above) this.message.say(`이 폴더의 변경은 위에 있는 저장소가 이미 기록합니다: ${above} 그 폴더를 프로젝트로 열면 여기서 볼 수 있습니다.`,
            {kind:"state",about:"state",stays:true,next:{label:"이 폴더만 따로 기록",run:() => this.apart()}});
        else this.message.say("이 폴더는 아직 변경을 기록하지 않습니다. 시작하면 무엇이 바뀌었는지 여기서 보고, 저장하고, 되돌릴 수 있습니다.",
            {kind:"state",about:"state",stays:true,next:this.start});
        return true;
    }
    /** A repository inside of another one hides the outer one from every command in this folder, also from those of the agents. */
    private async apart() {
        const here = this.choices.now("folder");
        if (await this.app.confirm({title:"이 폴더만 따로 기록할까요?",text:"새 저장소를 만들면 이 폴더에서 실행하는 Git 명령은 위 저장소의 기록과 브랜치를 보지 못합니다. AI가 실행하는 명령도 같습니다.",action:"따로 기록"}) && here()) await this.begin(true);
    }
    /** Git keeps the changes of this folder from now on. `inside`: although a repository further up does already. */
    private async begin(inside = false) {
        const {app,folder} = this, target = folder.target();
        if (!target) return;
        const {project,checkout} = target, shown = () => folder.isShown(target);
        try {
            await app.change({about:"Git 시작",of:{project,checkout},shown,done:() => "이제 Git이 변경을 기록합니다.",run:send => send("gitInit",{project,checkout,...(inside ? {inside} : {})})});
            if (!folder.isShown(target)) return;
            this.message.done("state");
            this.message.clear();
            await folder.loadRepositories();
        } catch (error) {
            if (!folder.isShown(target)) return;
            // Nobody knows whether Git has begun. The next look says it, and offers it again if not.
            if (maybeDone(error)) { this.message.done("state"); this.message.fail(error); }
            else this.message.fail(error,{next:inside ? {label:"다시 시도",run:() => this.begin(true)} : this.start});
        }
    }
    attempt: Git["attempt"] = async (about,work,{again,choice = this.choices.now("folder"),repeat} = {}) => {
        const {signal} = this.folder, turn = (this.turns.get(about) ?? 0) + 1;
        this.turns.set(about,turn);
        const current = () => choice() && this.turns.get(about) === turn;
        const repeated = again ?? (() => this.attempt(about,work,{choice}));
        try {
            await work(current);
            if (current()) this.message.done(about);
            return true;
        } catch (error) {
            if (!current()) return true;
            if (!signal.aborted) { if (!this.unrecorded(error)) this.message.fail(error,{about,again:repeated,choice,repeat}); }
            // What the panel repeats by itself is still marked as missing.
            else if (!repeat) this.cut.push({about,current,again:repeated});
            return false;
        }
    };
    /** Reads what was cut off, unless it was read since or nobody wants it any more. The new state is known by now.
     *  Answers what is being read again. */
    private resume() {
        const {cut} = this, resumed = new Set<string>();
        this.cut = [];
        for (const {about,current,again} of cut) {
            if (!current()) continue;
            resumed.add(about);
            void again();
        }
        return resumed;
    }
    run(request: Request, seen: Record<string,string>, done?: string, target?: Target) { return this.runAll([{request,seen}],{done,target}); }
    async runAll(steps: Step[], {done,missed,target,before}: {done?: string; missed?(left: Request[]): string; target?: Target; before?: Status} = {}) {
        const at = target ?? this.folder.target();
        if (!at) return false;
        const prev = before ?? (this.folder.isAt(at) ? this.folder.status : undefined);
        const here = this.choices.now("folder"), said = done ? {text:done} : undefined, left = steps.map(({request}) => request);
        const more = (text = "") => missed && text + " " + missed(left), why = (error: unknown) => more(explain(error)?.text);
        const settled = this.message.present(), what = [...new Set(steps.map(({request}) => requests[request.kind]))].join(", ");
        try {
            const {value,told} = await this.folder.write(steps,{done:outcome => toldOf(outcome,said,this.openGit(at)),why,went:outcome => this.undo.note(at.checkout,left.shift()!,prev,outcome)},at);
            if (!told && this.folder.isShown(at)) this.report(value,settled,said);
            return true;
        } catch (error) {
            if (wasTold(error)) return false;
            // The user wanted it to end.
            if (isCancelled(error)) {
                const cancelled = error.original || "작업을 취소했습니다.";
                const text = more(cancelled) ?? cancelled;
                if (here() && this.folder.isShown(at)) this.message.say(text); else this.tell(at,what,text,{kind:"info",open:false});
            } else if (this.folder.isShown(at)) this.message.fail(error,{why:why(error)});
            else this.failed(error,at,what);
            return false;
        } finally { await this.folder.poll(at); }
    }
    async ask(options: SheetOptions) {
        const {app,folder} = this, target = options.target ?? folder.target();
        if (!target) return;
        const {project,checkout} = target, what = options.what ?? options.title, here = this.choices.now("folder");
        const before = options.before ?? (folder.isAt(target) ? folder.status : undefined);
        let told = false, unsure = false, toldError = false, confirmed: Preview | undefined;
        if (!options.quick && this.sheet?.open) {
            await options.ended?.(false);
            return;
        }
        if (options.quick && folder.isBusy(target)) {
            await options.ended?.(false);
            return void this.tell(target,what,"다른 변경을 처리하는 중입니다. 끝난 뒤 다시 누르세요.",{kind:"info",open:false});
        }
        // Not what is said while it runs, for example that another click has to wait.
        const settled = this.message.present(), pressed = document.activeElement, goOn = pressed instanceof HTMLElement && pressed !== document.body ? this.returning(pressed) : undefined;
        const common = target.common ?? (folder.isAt(target) ? folder.status?.common : undefined);
        const makePreview = (ask: (request: Request, requestId?: string, signal?: AbortSignal) => Promise<Preview>, raceAbort: boolean): SheetHost["preview"] => (request,signal) => {
            if (!signal) return ask(request);
            if (signal.aborted) return Promise.reject(new RequestError("aborted","Aborted"));
            return createIntent().run("",requestId => {
                // Else Git would still wait for the remote, perhaps with a question to sign in.
                const stop = () => void folder.change("취소",() => undefined,send => send("gitCancel",{project,requestId}).catch(() => undefined),undefined,target).catch(() => undefined);
                if (!raceAbort) {
                    signal.addEventListener("abort",stop,{once:true});
                    return ask(request,requestId,signal);
                }
                return new Promise<Preview>((resolve,reject) => {
                    const abort = () => { stop(); reject(new RequestError("aborted","Aborted")); };
                    signal.addEventListener("abort",abort,{once:true});
                    ask(request,requestId).then(
                        result => { signal.removeEventListener("abort",abort); resolve(result); },
                        error => { signal.removeEventListener("abort",abort); reject(error); },
                    );
                });
            });
        };
        const previewQuick = makePreview((request,requestId) => folder.readSurviving<Preview>("gitPreview",{project,checkout,request,...(requestId ? {requestId} : {})},target),true);
        const host: SheetHost = {
            about:project + " " + checkout,
            // Not bound to what the panel reads: the dialog stays open while the panel is hidden.
            preview:makePreview((request,requestId,signal) => app.request<Preview>("gitPreview",{project,checkout,request,...(requestId ? {requestId} : {})},signal),false),
            run:async (request,seen,preview) => {
                confirmed = preview;
                const prev = (folder.isAt(target) ? folder.status : undefined) ?? before;
                try {
                    const ended = await folder.write([{request,seen}],{done:outcome => toldOf(outcome,options.says?.(outcome,preview),this.openGit(target))},target);
                    ({told} = ended);
                    if (options.plain) this.undo.note(checkout,request,prev,ended.value,true);
                    else this.undo.note(checkout,request,prev,ended.value);
                    return ended.value;
                } catch (error) {
                    if (maybeDone(error)) unsure = true;
                    if (wasTold(error)) toldError = true;
                    throw error;
                }
            },
            agreed:preview => { if (common) agreedTo(common,preview); },
            allow:(request,wanted) => this.operation.trust(wanted,request,target),
            author:(name,email) => app.change({about:"커밋에 쓸 이름",of:{project,checkout},shown:() => folder.isShown(target),done:() => "저장했습니다.",run:send => send("gitAuthor",{project,checkout,name,email})}),
            after:() => folder.poll(target),
            failed:error => this.failed(error,target,what),
            async diff({id}) {
                const diff = await app.request<DiffResult>("gitDiff",{project,checkout,id}), without = diff.binary ? "바이너리 파일" : withoutLines(diff);
                return without ? [without] : diff.lines.slice(diff.lines.findIndex(line => line.startsWith("@@ ")));
            },
        };
        let sheet: {readonly open: boolean; close(): void} | undefined;
        const all = {...options,done:(outcome: Outcome) => {
            if (!told && folder.isShown(target)) this.report(outcome,settled,options.says?.(outcome,confirmed));
            options.done?.(outcome);
        },ended:() => {
            if (sheet && this.sheet === sheet) this.sheet = undefined;
            // What was pressed can be gone by now, and the dialog had no one to give the focus back to.
            if (here()) goOn?.();
            return options.ended?.(unsure);
        }};
        let open: DirectResult | undefined;
        if (options.quick) {
            const known = (preview: Preview) => !!common && isAgreed(common,preview);
            open = await folder.hold(async () => {
                const asked = await runDirectly({...host,preview:previewQuick},all,known);
                // Only open the modal dialog if the user is still looking at this folder.
                if (asked && here() && folder.isShown(target) && !this.sheet?.open) return asked;
                // Run cleanup while the target lock is still held, then notify if confirmation was needed.
                await options.ended?.(unsure);
                if (asked && !toldError) this.needConfirm(target,what,asked);
                return undefined;
            },target);
            if (!open) return;
            all.shown = open.shown;
        }
        if (!here() || !folder.isShown(target) || this.sheet?.open) {
            await options.ended?.(unsure);
            this.needConfirm(target,what,open ?? {reason:"confirm"});
            return;
        }
        sheet = this.sheet = openSheet(host,all);
    }
    private report(outcome: Outcome, settled: () => void, said?: Said) {
        const {kind,text,next} = resultOf(outcome,said) ?? {};
        if (outcome.state === "conflict") {
            // Said about the conflicts, so that it goes with the last of them.
            this.message.done("conflicts");
            this.message.say(text!,{kind,about:"conflicts"});
            this.history.toChanges();
        } else if (text) this.message.say(text,{kind,next}); else settled();
    }

    // What is shown ---------------------------------------------------------------
    setVisible(visible: boolean) {
        const was = this.folder.visible;
        this.folder.show(visible);
        if (visible === was) return;
        if (visible) void this.review.refresh(); else { this.drag.clear(); this.rowMenu.close(); closePopoversIn(this.root); this.branches.leave(); }
    }
    setScope(scope: Scope) {
        const {folder} = this, {project,session} = folder.scope;
        const same = scope.project === project && (!scope.checkout || scope.checkout === folder.checkout);
        folder.scope = scope;
        if (same) {
            if (scope.session !== session) {
                this.drag.clear();
        const closed = this.rowMenu.close();
                this.choices.change("session");
                this.history.resetPoints();
                this.review.follow();
                if (closed) this.restoreMenuFocus(closed.back);
            }
            this.commit.draw();
            this.wished = scope.merge;
            this.held(() => this.drawBar());
            return this.bring();
        }
        this.leave(scope.checkout);
        this.wished = scope.merge;
        folder.forgetRepositories();
    }
    /** Asks as soon as it is known what the folder is like. */
    private bring() {
        const {wished,folder} = this;
        if (!wished || !folder.status || !folder.visible) return;
        this.wished = undefined;
        void this.branchActions.bring(wished);
    }
    openFolder(checkout: string) {
        if (checkout === this.folder.checkout) return;
        this.leave(checkout);
        void this.folder.poll();
    }
    private leave(checkout?: string) {
        this.closeSheet();
        this.drag.clear();
        const closed = this.rowMenu.close();
        const opener = this.closeSelectPopovers();
        this.wished = undefined;
        // Before the folder changes, because an unfinished edit is kept under its name.
        this.compare.close();
        this.detail.close();
        this.folder.leave(checkout);
        this.changes.reset();
        this.history.reset();
        this.message.reset();
        this.branches.reset();
        this.showTab(this.home);
        this.review.follow();
        this.draw();
        if (closed) this.restoreMenuFocus(closed.back);
        else if (opener) this.restoreMenuFocus(opener);
    }
    /** The folder is in a new state. `own`: after a change made here. */
    private async follow(before: Status | undefined, own: boolean) {
        const next = this.folder.status!;
        if (!next.running) this.message.idle();
        if (before?.conflicts && !next.conflicts) this.message.done("conflicts");
        this.changes.keep(next.changes);
        this.draw();
        this.history.graph.redraw();
        const shown = this.compare.follow(before,next,own);
        // After what is said about the shown file, whose edit is still there.
        this.compare.conflicts.keep(next.changes);
        this.bring();
        await Promise.all([shown,this.look(before?.refs !== next.refs)]);
    }
    /** Reads what belongs to the state. `moved`: branches, tags or stashes are different. Otherwise only what is still missing. */
    private look(moved: boolean) {
        const {folder,history} = this;
        // First, because it may be more than the plain reading: finding a commit in the history also shows it.
        const resumed = this.resume();
        return Promise.all([
            // As long as nobody could say whether a commit exists whose answer was lost, every look asks again.
            this.commit.recall().catch(() => undefined),
            !resumed.has("branches") && (moved || folder.missed) && folder.loadReferences(!moved),
            !resumed.has("lines") && this.compare.again(),
            !resumed.has("commit") && this.detail.again(),
            history.look(moved,resumed),
        ]);
    }
    private draw() {
        this.held(() => {
            this.drawBar();
            this.operation.draw();
        });
        this.changes.draw();
        this.branches.syncBlocked();
        this.commit.draw();
        this.review.arrive();
    }
    private drawBar() {
        const {folder} = this, {status} = folder, current = folder.repositories.find(r => r.checkout === folder.checkout);
        setOptions(this.folders,folder.repositories.map(r => {
            const state = r.problem ? stateByCode[r.problem] ?? "읽을 수 없음" : joined(r.detached ? short(r.head) : r.branch,
                r.changes ? `변경 ${r.changes}${r.truncated ? "+" : ""}` : "",r.operation && operations[r.operation] + " 중",r.sessions ? `세션 ${r.sessions}` : "");
            return {value:r.checkout,label:r.name + " — " + state};
        }),folder.checkout);
        for (const list of [this.folders,this.plainFolders]) setTip(list,current?.path);
        setOptions(this.plainFolders,folder.repositories.map(r => ({value:r.checkout,label:r.name + (r.changes ? ` — 변경 ${r.changes}${r.truncated ? "+" : ""}` : "")})),folder.checkout);
        this.plainFolders.hidden = folder.repositories.length < 2;
        const name = status ? status.detached ? "분리된 HEAD " + short(status.head) : status.branch : "";
        setButton(this.branch,{label:name,blocked:folder.blocked || (folder.busy ? "다른 변경을 처리하는 중입니다." : "")});
        setTip(this.branch,name);
        const {upstream,ahead,behind} = status ?? {};
        // Without a commit here Git counts nothing, also if the remote has the branch.
        this.distance.textContent = !upstream || !status?.head ? "" : ahead === undefined ? upstream + " (원격에 없음)" : `↑${ahead} ↓${behind}`;
        setTip(this.distance,upstream);
        this.remotes.draw();
        this.pointButton.hidden = !folder.scope.session;
        const stopped = folder.blocked || (folder.busy ? "다른 변경을 처리하는 중입니다." : ""), {label} = this.undo;
        setTip(this.undoButton,label);
        const {plain} = this.undo;
        this.plainUndo.hidden = !plain;
        if (plain) setButton(this.plainUndo,{label:plain,blocked:stopped});
        this.plainBranch.textContent = name;
        setTip(this.plainBranch,name && "저장하면 이 브랜치에 기록됩니다: " + name);
        setButton(this.undoButton,{blocked:stopped || (label ? "" : "되돌릴 작업이 없습니다. 이 화면에서 한 커밋, 브랜치 전환·생성·삭제, stash를 되돌릴 수 있습니다.")});
        setButton(this.branchButton,{blocked:stopped || (status?.head ? "" : "커밋이 아직 없습니다.")});
        setButton(this.stashButton,{blocked:stopped || (folder.changes ? "" : "넣을 변경이 없습니다.")});
        setButton(this.popButton,{blocked:stopped || (folder.refs?.stashes.length ? "" : "꺼낼 stash가 없습니다.")});
    }
    private branchMenu() {
        // The list of the branches is read after the state, so right after a change it still calls the former one the current one.
        const {status,refs} = this.folder, others = refs?.branches.filter(b => b.name !== status?.branch).slice(0,12) ?? [];
        this.menu(this.branch,[
            ...(status?.head ? [{label:"새 브랜치",run:() => this.branchActions.create(status.head)}] : []),
            ...others.map(b => ({label:"전환: " + b.name,run:() => this.branchActions.switchTo(b)})),
            {label:"모든 브랜치 보기",run:() => {
                this.showTab("refs");
                this.branches.focus();
            }},
        ]);
    }

    dirty() { return this.compare.conflicts.dirty || this.commit.written || this.review.dirty; }
    dispose() {
        this.setVisible(false);
        this.folder.dispose();
        this.closeSheet();
        this.stopEvents();
        this.root.removeEventListener("pointerenter",this.enter);
        this.commit.end();
        this.review.end();
        for (const part of [this.branches,this.changes,this.detail,this.history,this.compare]) part.dispose();
        this.root.classList.remove("git-panel2");
        this.root.replaceChildren();
    }
}
export const mount: PanelModule["mount"] = (root,app,scope) => new GitPanel(root,app,scope);
