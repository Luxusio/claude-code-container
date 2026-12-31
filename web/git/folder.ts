import type { CommitDetail, Outcome, Preview, References, RepositorySummary, Request, Row, Status } from "../../src/git/domain/model";
import { RequestError, type App, type Change, type Scope, type Send } from "../app/contract";
import { createIntent, mayBeDone } from "../app/change";
import type { Choices } from "./choices";
import { isPartial } from "./facts";
import type { Git } from "./git";
import { requests } from "./words";

/** Immutable identity of the repository an action began on, preserved across folder switches and panel hides. */
export interface Target {
    readonly project: string;
    readonly checkout: string;
    readonly name?: string;
    /** Common git dir captured at action start (for `isAgreed` / `agreedTo`). */
    readonly common?: string;
}
/** A command that a plugin adds. */
export interface PluginAction { id: string; title: string; target: "checkout" | "commit"; effect: "read" | "write"; plugin: {id: string} }
/** Requests that only read. They end with the panel, so nothing that changes something may be sent like this. */
type Question = "gitStatus" | "gitRepositories" | "gitReferences" | "gitGraph" | "gitSearch" | "gitCommitDetail" | "gitCompare" | "gitCommitDiff" | "gitDiff"
    | "gitConflict" | "gitReflog" | "gitLost" | "gitPointList";
/** One request of a change, with what the user saw of its objects. */
export interface Step { request: Request; seen: Record<string,string> }
interface Write extends Pick<Change<Outcome>,"done" | "why"> {
    /** One step went well. */
    went?(outcome: Outcome): void;
}
interface Host {
    /** Something that the buttons depend on is different. */
    draw(): void;
    /** A new state was read. `own`: it comes from a change made here. */
    status(before: Status | undefined, own: boolean): Promise<unknown>;
    references(): void;
    /** The state is the one that is shown. What could not be read for it is still missing. */
    same(): Promise<unknown>;
    /** The state was read, after an earlier failure or as always. */
    readable(): void;
    /** It was not. */
    failed(error: unknown): void;
    /** The folder that was shown is not connected any more. `next` takes its place, or none is left. */
    gone(next?: string): void;
    attempt: Git["attempt"];
    /** There is no folder to show, or the message says already why. */
    none(why?: string): void;
}
/** The folder that the panel shows: its state as last read, and every request about it. */
export class Folder {
    checkout: string | undefined;
    repositories: RepositorySummary[] = [];
    status: Status | undefined;
    refs: References | undefined;
    actions: PluginAction[] = [];
    visible = false;
    /** Whether the panel is in front of the user (not hidden inside CCC; stays true when only the browser tab is hidden). */
    private front = false;
    /** What waits for a remote, in all folders, by request ID. A remote may never answer, so the user can end these. */
    private readonly waiting = new Map<string,{checkout?: string; kind: "fetch" | "push"; remote: string}>();
    /** The branches could not be read. */
    missed = false;
    private stale = true;
    private reads = new AbortController();
    private timer = 0;
    /** How many changes run or are being prepared, by folder. One that takes long in a folder is no reason to wait in another one. */
    private readonly working = new Map<string | undefined,number>();
    /** Latest write generation per folder whose next state comes from a change made here. */
    private writeSeq = 0;
    private readonly own = new Map<string | undefined,number>();
    /** In-flight write count per folder (separate from `working`, which also covers `hold()`). */
    private readonly writing = new Map<string | undefined,number>();
    /** Numbers of the last look and of the newest one that was answered. */
    private looks = 0;
    private seen = 0;
    private readonly onVisibility = () => { if (!document.hidden) this.front = this.visible; };
    constructor(private readonly app: App, public scope: Scope, private readonly choices: Choices, private readonly host: Host) {
        document.addEventListener("visibilitychange",this.onVisibility);
    }

    /** Aborted as soon as the panel is hidden or shows another folder. */
    get signal() { return this.reads.signal; }
    get busy() { return this.working.has(this.checkout); }
    isBusy(target?: Target) { return this.working.has(target ? target.checkout : this.checkout); }
    /** Captures the shown repository so multi-step changes keep acting on it even if the user leaves. */
    target(): Target | undefined {
        const {checkout} = this, {project} = this.scope;
        if (!project || !checkout) return undefined;
        return {project,checkout,name:this.repositories.find(r => r.checkout === checkout)?.name,common:this.status?.common};
    }
    /** Whether the panel still shows this repository (regardless of visibility). */
    isAt(target: Target) { return this.scope.project === target.project && this.checkout === target.checkout; }
    /** Whether the user is currently looking at this repository in the Git panel. */
    isShown(target: Target) { return this.isAt(target) && this.front; }
    /** Names the repository and what was done for unseen notices. */
    about(what: string, target: Target) { return (target.name ? "‘" + target.name + "’ 저장소의 " : "") + what; }
    /** Running ones of `checkout` (default: the shown folder): request ID and remote. */
    waits(kind: "fetch" | "push", checkout = this.checkout) { return new Map([...this.waiting].flatMap(([id,one]) => one.checkout === checkout && one.kind === kind ? [[id,one.remote] as const] : [])); }
    /** Whether this one still runs, whichever folder is shown by now. */
    isWaiting(requestId: string) { return this.waiting.has(requestId); }
    /** Answers the end of the work. */
    private work(checkout = this.checkout) {
        const count = (by: number) => {
            const now = (this.working.get(checkout) ?? 0) + by;
            if (now) this.working.set(checkout,now); else this.working.delete(checkout);
            this.host.draw();
        };
        count(1);
        return () => { count(-1); };
    }
    /** Git still works in this folder, or may not run here yet. The server refuses every change then. */
    locked(status = this.status) { return !!status && (!!status.running || !!status.untrusted); }
    /** Why nothing can be changed now. Empty if something can. */
    get blocked() {
        if (!this.status) return "저장소의 상태를 아직 읽지 못했습니다.";
        if (this.status.untrusted) return "저장소의 설정을 먼저 확인하세요.";
        return this.status.running ? "Git이 이 폴더에서 아직 작업 중입니다." : "";
    }

    read<T>(action: Question, params: object = {}): Promise<T> {
        return this.app.request<T>(action,{project:this.scope.project,checkout:this.checkout,...params},this.reads.signal);
    }
    /** Changes something in `target` (default: the shown folder). It goes on when the panel is closed or shows another folder.
     *  Then the page tells the end (`told`), and nothing here says it again. `at` is the target folder for everything `run` sends. */
    async change<T>(what: string, done: Change<T>["done"], run: (send: Send, at: {project: string; checkout: string}) => Promise<T>, why?: Change<T>["why"], target = this.target()) {
        // Without a folder the server would take the first one of the project.
        if (!target) throw new RequestError("unknown-checkout","No folder is shown.");
        const {project,checkout} = target;
        return this.app.change<T>({
            about:this.about(what,target),
            of:{project,checkout},
            shown:() => this.isShown(target),
            done,
            why,
            run:send => run(send,{project,checkout}),
        });
    }
    private trackWrite(checkout: string | undefined) {
        this.own.set(checkout,++this.writeSeq);
        this.writing.set(checkout,(this.writing.get(checkout) ?? 0) + 1);
        return () => {
            const left = (this.writing.get(checkout) ?? 1) - 1;
            if (left > 0) this.writing.set(checkout,left); else this.writing.delete(checkout);
            this.own.set(checkout,++this.writeSeq);
        };
    }
    /** One change of one or more steps, all in `target` (default: the shown folder). The first failure ends it. Answers the last outcome. */
    async write(steps: Step[], {done,why,went}: Write, target = this.target()) {
        if (!target) throw new RequestError("unknown-checkout","No folder is shown.");
        const what = [...new Set(steps.map(({request}) => requests[request.kind]))].join(", ");
        // Nothing in this folder waits for a remote that may never answer.
        const holds = steps.some(({request}) => request.kind !== "fetch");
        const endOwn = holds ? this.trackWrite(target.checkout) : undefined;
        const end = holds ? this.work(target.checkout) : undefined;
        try {
            return await this.change<Outcome>(what,done,async (send,at) => {
                let outcome: Outcome = {state:"done"};
                for (const step of steps) {
                    outcome = await this.step(step,send,at);
                    went?.(outcome);
                }
                return outcome;
            },why,target);
        } finally {
            endOwn?.();
            if (end) end(); else if (!steps.length) this.host.draw();
        }
    }
    /** Runs one `gitRun` step inside an ongoing `change(...)`, surviving panel hide/disposal. */
    runStep(step: Step, send: Send, at: {project: string; checkout: string}) {
        const endOwn = step.request.kind !== "fetch" ? this.trackWrite(at.checkout) : undefined;
        return this.step(step,send,at).finally(() => { endOwn?.(); });
    }
    /** Never sent twice: every press is a new request ID, and a lost answer leads to a new look instead. */
    private step({request,seen}: Step, send: Send, at: {checkout: string}) {
        return createIntent().run("",async requestId => {
            if (request.kind === "fetch" || request.kind === "push") this.waiting.set(requestId,{checkout:at.checkout,kind:request.kind,remote:request.remote});
            this.host.draw();
            try { return await send<Outcome>("gitRun",{...at,requestId,request,seen}); }
            finally { this.waiting.delete(requestId); this.host.draw(); }
        });
    }

    /** Nothing else can be changed in `target` while a change is being prepared. */
    async hold<T>(work: () => Promise<T>, target?: Target) {
        const end = this.work(target ? target.checkout : this.checkout);
        try { return await work(); }
        finally { end(); }
    }

    show(visible: boolean) {
        if (!document.hidden) this.front = visible;
        if (visible === this.visible) return;
        this.visible = visible;
        clearTimeout(this.timer);
        if (!visible) {
            this.reads.abort();
            this.stale = true;
            return;
        }
        this.reads = new AbortController();
        void (this.stale || !this.status ? this.loadRepositories() : this.poll());
    }
    dispose() {
        this.front = false;
        this.visible = false;
        document.removeEventListener("visibilitychange",this.onVisibility);
        this.leave();
    }
    /** From here on every answer for the earlier folder is dropped. */
    leave(checkout?: string) {
        this.choices.change("folder");
        this.reads.abort();
        this.reads = new AbortController();
        clearTimeout(this.timer);
        this.checkout = checkout;
        this.status = undefined;
        this.refs = undefined;
        this.missed = false;
    }
    /** `listed`: folders or sessions of the project may be different. `touched`: this repository is. */
    news(listed: boolean, touched: boolean) {
        this.stale ||= listed || touched;
        if (!this.visible) return;
        if (listed) {
            void this.loadRepositories();
            void this.loadReferences();
        }
        if (touched) void this.poll();
    }
    forgetRepositories() {
        this.repositories = [];
        if (this.visible) void this.loadRepositories(); else this.stale = true;
    }
    async loadRepositories() {
        if (!this.scope.project) return this.host.none("프로젝트를 선택하세요.");
        const here = this.choices.now("folder"), {signal} = this;
        this.stale = false;
        const listed = await this.host.attempt("folders",async current => {
            const {repositories} = await this.read<{repositories: RepositorySummary[]}>("gitRepositories",{checkout:undefined});
            if (!current()) return;
            this.repositories = repositories;
            const wanted = this.checkout ?? this.scope.checkout;
            const next = (repositories.find(r => r.checkout === wanted) ?? repositories.find(r => !r.problem) ?? repositories[0])?.checkout;
            // The one that was shown is not connected any more. The user hears of that, and nothing of it stays.
            if (this.checkout !== undefined && next !== this.checkout) return this.host.gone(next);
            this.checkout = next;
            this.host.draw();
        },{again:() => this.loadRepositories()});
        if (!here()) return;
        this.stale ||= !listed;
        if (this.checkout) await this.poll();
        // Cut off by hiding the panel, it is read again when the panel is shown.
        else if (!signal.aborted) this.host.none(listed ? "연결된 폴더가 없습니다." : undefined);
    }
    /** Reads the real state. While the panel is visible it asks again, slower for repositories that need long to answer. */
    async poll(target?: Target) {
        if (target && !this.isAt(target)) return;
        clearTimeout(this.timer);
        if (!this.visible || !this.checkout) return;
        const here = this.choices.now("folder"), {signal} = this, started = performance.now(), {checkout} = this, ownGen = this.own.get(checkout), turn = ++this.looks;
        try {
            const next = await this.read<Status | {unchanged: true}>("gitStatus",this.status ? {known:this.status.stamp} : {});
            if (!here() || signal.aborted) return;
            // Several looks can be on their way at once. An earlier one that answers late does not bring back an old state.
            const late = turn < this.seen;
            if (!late) {
                this.seen = turn;
                this.host.readable();
                await ("unchanged" in next ? this.host.same() : this.apply(next));
                if (ownGen !== undefined && !this.writing.has(checkout) && this.own.get(checkout) === ownGen) this.own.delete(checkout);
            }
        } catch (error) {
            if (here() && !signal.aborted && turn >= this.seen) {
                this.seen = turn;
                this.host.failed(error);
            }
        }
        if (!here() || !this.visible || signal.aborted) return;
        clearTimeout(this.timer);
        this.timer = window.setTimeout(() => void this.poll(),Math.min(60000,Math.max(3000,(performance.now() - started) * 8)));
    }
    /** Sends a read through `change` so it survives panel disposal without auto-toasting errors. */
    async readSurviving<T>(action: string, params: object, target = this.target()): Promise<T> {
        if (!target) throw new RequestError("unknown-checkout","No folder is shown.");
        const {value} = await this.change<{ok: T} | {error: unknown}>(action,() => undefined,async send => {
            try { return {ok:await send<T>(action,params)}; }
            catch (error) { return {error}; }
        },undefined,target);
        if ("error" in value) throw value.error;
        return value.ok;
    }
    /** The state of now, also while the panel is hidden, closed or showing another folder. */
    now(target = this.target()) {
        if (!target) return Promise.reject(new RequestError("unknown-checkout","No folder is shown."));
        return this.readSurviving<Status>("gitStatus",{project:target.project,checkout:target.checkout},target);
    }
    /** Details of one commit on `target`, unabortable by switching folders, hiding or closing the panel. */
    commitDetail(commit: string, target = this.target()) {
        if (!target) return Promise.reject(new RequestError("unknown-checkout","No folder is shown."));
        return this.readSurviving<CommitDetail>("gitCommitDetail",{project:target.project,checkout:target.checkout,commit},target);
    }
    private apply(next: Status) {
        const before = this.status, listed = this.repositories.find(r => r.checkout === this.checkout);
        this.status = next;
        if (listed) Object.assign(listed,{problem:undefined,branch:next.branch,detached:next.detached,head:next.head,changes:this.changes,
            truncated:isPartial(next),operation:next.operation?.kind});
        return this.host.status(before,this.own.has(this.checkout));
    }
    /** Changed files by what happened to them, each file once. `more`: there are others that the list leaves out. */
    get kinds() {
        const signs = new Map<string,"edited" | "added" | "removed">();
        for (const {path,code} of this.status?.changes ?? []) signs.set(path,code === "D" ? "removed" : code === "A" || code === "?" ? "added" : signs.get(path) ?? "edited");
        const all = [...signs.values()], count = (sign: string) => all.filter(s => s === sign).length;
        return {edited:count("edited"),added:count("added"),removed:count("removed"),more:!!this.status && isPartial(this.status)};
    }
    /** Number of changed files. A file can be staged and changed again. */
    get changes() { return new Set(this.status?.changes.map(r => r.path)).size; }
    /** `repeat`: nobody asked for it, it only failed before. */
    async loadReferences(repeat = false) {
        const {signal} = this;
        if (!this.checkout) return;
        this.missed = false;
        const read = await this.host.attempt("branches",async current => {
            const refs = await this.read<References>("gitReferences");
            // Without the plugin area there are simply no extra commands.
            const {contributions} = await this.app.request<{contributions: {gitActions?: PluginAction[]}}>("pluginContributed",{kinds:["gitActions"]},
                signal).catch(error => {
                if (signal.aborted) throw error;
                return {contributions:{gitActions:[]}};
            });
            if (!current()) return;
            this.actions = contributions.gitActions ?? [];
            this.refs = refs;
            this.host.references();
        },{again:() => this.loadReferences(),repeat});
        if (!read) this.missed = true;
    }
}
/** Which of these staged files nobody could stage again, because Git ignores them. */
export async function ignoredOnUnstage(rows: Row[], send: Send, at: {project: string; checkout: string}): Promise<Set<string>> {
    if (!rows.some(r => ["A","C","R"].includes(r.code))) return new Set();
    const {facts:{ignored = []}} = await send<Preview>("gitPreview",{...at,request:{kind:"unstage",files:rows.map(r => r.id)}});
    return new Set(ignored);
}
/** The user has ended it, and nothing was changed. */
export const isCancelled = (error: unknown): error is RequestError => error instanceof RequestError && error.code === "cancelled";
/** The request may have been carried out although nobody can say so. */
export const maybeDone = (error: unknown) => mayBeDone(error) || error instanceof RequestError && error.code === "timeout";
/** Formats affected file paths cleanly for staging-recovery notices. */
export function listFiles(files: Iterable<string>) {
    const all = [...files];
    return all.length > 20 ? all.slice(0,20).join(", ") + ` 외 ${all.length - 20}개` : all.join(", ");
}
