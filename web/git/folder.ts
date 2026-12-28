import type { Outcome, References, RepositorySummary, Request, Status } from "../../src/git/domain/model";
import { RequestError, type App, type Change, type Scope, type Send } from "../app/contract";
import type { Choices } from "./choices";
import { isPartial } from "./facts";
import type { Git } from "./git";
import { requests } from "./words";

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
    /** Running fetches: request ID and remote. */
    readonly fetches = new Map<string,string>();
    /** The branches could not be read. */
    missed = false;
    private stale = true;
    private reads = new AbortController();
    private timer = 0;
    private writing = 0;
    private held = 0;
    /** The next state comes from a change made here, so nobody has to be told that something else changed a file. */
    private own = false;
    /** Numbers of the last look and of the newest one that was answered. */
    private looks = 0;
    private seen = 0;
    constructor(private readonly app: App, public scope: Scope, private readonly choices: Choices, private readonly host: Host) {}

    /** Aborted as soon as the panel is hidden or shows another folder. */
    get signal() { return this.reads.signal; }
    get busy() { return this.writing + this.held > 0; }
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
    /** Changes something in the shown folder. It goes on when the panel is closed or shows another folder. Then the page tells the
     *  end (`told`), and nothing here says it again. `at` is the folder of now, for everything that `run` sends. */
    async change<T>(what: string, done: Change<T>["done"], run: (send: Send, at: {project: string; checkout: string}) => Promise<T>, why?: Change<T>["why"]) {
        const {checkout} = this, {project} = this.scope;
        // Without a folder the server would take the first one of the project.
        if (!project || !checkout) throw new RequestError("unknown-checkout","No folder is shown.");
        const name = this.repositories.find(r => r.checkout === checkout)?.name;
        return this.app.change<T>({
            about:(name ? "‘" + name + "’ 저장소의 " : "") + what,
            of:{project},
            shown:() => this.checkout === checkout && this.scope.project === project,
            done,
            why,
            run:send => run(send,{project,checkout}),
        });
    }
    /** One change of one or more steps, all in the folder that is shown now. The first failure ends it. Answers the last outcome. */
    async write(steps: Step[], {done,why,went}: Write) {
        const what = [...new Set(steps.map(({request}) => requests[request.kind]))].join(", ");
        // Nothing in this folder waits for a remote that may never answer.
        const holds = steps.some(({request}) => request.kind !== "fetch");
        if (holds) {
            this.writing++;
            this.own = true;
        }
        try {
            return await this.change<Outcome>(what,done,async (send,at) => {
                let outcome: Outcome = {state:"done"};
                for (const step of steps) {
                    outcome = await this.step(step,send,at);
                    went?.(outcome);
                }
                return outcome;
            },why);
        } finally {
            if (holds) this.writing--;
            this.host.draw();
        }
    }
    /** Never sent twice: every press is a new request ID, and a lost answer leads to a new look instead. */
    private async step({request,seen}: Step, send: Send, at: object) {
        const requestId = crypto.randomUUID();
        if (request.kind === "fetch") this.fetches.set(requestId,request.remote);
        this.host.draw();
        try { return await send<Outcome>("gitRun",{...at,requestId,request,seen}); }
        finally { this.fetches.delete(requestId); }
    }

    /** Nothing else can be changed while a change is being prepared. */
    async hold<T>(work: () => Promise<T>) {
        this.held++;
        this.host.draw();
        try { return await work(); }
        finally {
            this.held--;
            this.host.draw();
        }
    }

    show(visible: boolean) {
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
            this.checkout = (repositories.find(r => r.checkout === wanted) ?? repositories.find(r => !r.problem) ?? repositories[0])?.checkout ?? this.checkout;
            this.host.draw();
        },{again:() => this.loadRepositories()});
        if (!here()) return;
        this.stale ||= !listed;
        if (this.checkout) await this.poll();
        // Cut off by hiding the panel, it is read again when the panel is shown.
        else if (!signal.aborted) this.host.none(listed ? "연결된 폴더가 없습니다." : undefined);
    }
    /** Reads the real state. While the panel is visible it asks again, slower for repositories that need long to answer. */
    async poll() {
        clearTimeout(this.timer);
        if (!this.visible || !this.checkout) return;
        const here = this.choices.now("folder"), {signal} = this, started = performance.now(), own = this.own, turn = ++this.looks;
        try {
            const next = await this.read<Status | {unchanged: true}>("gitStatus",this.status ? {known:this.status.stamp} : {});
            if (!here()) return;
            this.host.readable();
            // Several looks can be on their way at once. An earlier one that answers late does not bring back an old state.
            const late = turn < this.seen;
            if (!late) this.seen = turn;
            if (!late) await ("unchanged" in next ? this.host.same() : this.apply(next));
        } catch (error) { if (here() && !signal.aborted) this.host.failed(error); }
        if (own && !this.writing) this.own = false;
        if (!here() || !this.visible) return;
        clearTimeout(this.timer);
        this.timer = window.setTimeout(() => void this.poll(),Math.min(60000,Math.max(3000,(performance.now() - started) * 15)));
    }
    private apply(next: Status) {
        const before = this.status, listed = this.repositories.find(r => r.checkout === this.checkout);
        this.status = next;
        if (listed) Object.assign(listed,{problem:undefined,branch:next.branch,detached:next.detached,head:next.head,changes:this.changes,
            truncated:isPartial(next),operation:next.operation?.kind});
        return this.host.status(before,this.own);
    }
    /** Changed files by what happened to them, each file once. */
    get kinds() {
        const signs = new Map<string,"edited" | "added" | "removed">();
        for (const {path,code} of this.status?.changes ?? []) signs.set(path,code === "D" ? "removed" : code === "A" || code === "?" ? "added" : signs.get(path) ?? "edited");
        const all = [...signs.values()], count = (sign: string) => all.filter(s => s === sign).length;
        return {edited:count("edited"),added:count("added"),removed:count("removed")};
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
/** The request may have been carried out although nobody can say so. */
export const maybeDone = (error: unknown) => !(error instanceof RequestError) || error.uncertain || error.kind === "unsure" || error.code === "timeout";
