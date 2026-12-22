import type { Branch, CommitDetail, Conflict, DiffResult, FileChange, GraphRow, LostCommit, Outcome, Point, Preview, References, ReflogEntry, RepositorySummary, Request, Row, Stash, Status, Worktree } from "../../src/git/domain/model";
import type { App, Panel, PanelModule, Scope } from "../app/contract";
import { explain } from "../app/errors";
import { failure } from "../app/failure";
import { ConflictView, type Resolution } from "./conflict";
import { DiffView } from "./diff";
import { button, el, move, openMenu, time, VirtualList, type MenuItem } from "./dom";
import { GraphView } from "./graph";
import { failureText, openSheet, outputOf, unclear, type SheetOptions } from "./sheet";
import { css } from "./style";

const kinds: Record<string,string> = {merge:"병합",rebase:"Rebase","cherry-pick":"Cherry-pick",revert:"Revert",am:"패치 적용"};
const layers = [["conflict","충돌"],["staged","스테이징됨"],["unstaged","작업 중"],["untracked","새 파일"]] as const;
const problems: Record<string,string> = {"not-a-repository":"Git 저장소가 아님","folder-missing":"폴더 없음","folder-replaced":"다른 폴더로 바뀜","git-slow":"응답 없음"};
const short = (sha?: string) => sha?.slice(0,8) ?? "";
type Item = {group: string; key: string; count: number; act?: [string, () => void]} | {row: Row};
type Reference = {group: string; key: string; count: number} | {branch: Branch; remote: boolean} | {tag: References["tags"][number]} | {tree: Worktree} | {stash: Stash};
interface Action { id: string; title: string; target: "checkout" | "commit"; effect: "read" | "write"; extension: {id: string} }
/** What the panel reads by itself, again and again. */
type Reading = "repositories" | "status" | "references" | "history";
type Shown = {kind: "row"; row: Row} | {kind: "commit"; from?: string; to: string; file: FileChange};

class GitPanel implements Panel {
    private visible = false;
    private stale = true;
    private generation = 0;
    private reads = new AbortController();
    private timer = 0;
    private choice = 0;
    private checkout: string | undefined;
    private repositories: RepositorySummary[] = [];
    private status: Status | undefined;
    private refs: References | undefined;
    /** Commands that extensions add. */
    private actions: Action[] = [];
    private items: Item[] = [];
    private references: Reference[] = [];
    private readonly closed = new Set<string>(["remote","tag"]);
    private readonly picked = new Set<string>();
    private workAt = 0;
    private refAt = 0;
    private shown: Shown | undefined;
    private detail: {picked: string; commit?: CommitDetail; from?: string; to: string; files: FileChange[]; truncated: boolean} | undefined;
    private detailAt = 0;
    /** A chosen commit is still being read. */
    private awaited = false;
    private whitespace = true;
    private busy = 0;
    /** The next state comes from a change made here, so nobody has to be told that something else changed a file. */
    private own = false;
    /** Why the shown notice is there, if it was a failure. */
    private failure = "";
    /** Running fetches: request ID and remote. */
    private readonly fetches = new Map<string,string>();
    private readonly drafts = new Map<string,string>();
    private readonly edits = new Map<string,{seen: string; text: string}>();
    /** A commit whose answer was lost. */
    private unanswered: {place: string; message: string; amend: boolean; head: string} | undefined;
    private readonly stopEvents: () => void;

    private readonly select = el("select",{"aria-label":"저장소",onchange:() => this.openCheckout(this.select.value)});
    private readonly branch = button("",e => this.branchMenu(e.currentTarget as HTMLElement),{class:"git-branch",title:"브랜치"});
    private readonly remoteState = el("span",{class:"note"});
    private readonly fetchButton = button("Fetch",() => this.chooseFetch());
    /** Has a place of its own, because any other result replaces the notice. */
    private readonly cancelButton = button("",() => { for (const requestId of this.fetches.keys()) void this.read("gitCancel",{requestId}).catch(error => this.fail(error)); },{hidden:true});
    private readonly pullButton = button("Pull",() => void this.pull());
    private readonly pushButton = button("Push",() => this.push());
    private readonly pointButton = button("시점 기록",() => this.recordPoint(),{title:"이 대화의 현재 Git 상태를 기록합니다"});
    private readonly operation = el("div",{class:"git-op git-line",hidden:true});
    private readonly notice = el("div",{class:"git-notice",hidden:true,role:"status"});
    /** Why the panel could not read something by itself. Nothing was changed then, so it is no result to decide about. */
    private readonly unread = new Map<Reading,unknown>();
    private readonly unreadBox = el("div",{class:"git-unread",hidden:true});
    private readonly main = el("div",{class:"git-main nofile","data-tab":"work"});
    private readonly tabs = el("div",{class:"git-tabs",role:"tablist"});
    private readonly filter = el("input",{type:"search",placeholder:"브랜치 찾기","aria-label":"브랜치 찾기",oninput:() => this.drawReferences()});
    private readonly refBody = el("div",{tabIndex:0,role:"listbox","aria-label":"브랜치와 작업 사본"});
    private readonly refList = new VirtualList(this.refBody,26,i => this.drawReference(i));
    private readonly search = el("input",{type:"search",placeholder:"커밋 찾기: 메시지, 작성자, ID","aria-label":"커밋 찾기"});
    private readonly historyModes = el("div",{class:"git-line"});
    private readonly historyBody = el("div",{class:"git-body"});
    private readonly historyOther = el("div",{class:"git-pad",hidden:true});
    private readonly lostBox = el("div",{class:"git-pad"});
    private mode: "graph" | "recovery" | "points" = "graph";
    private readonly graph: GraphView;
    private readonly workTitle = el("strong",{});
    private readonly workHead = el("div",{class:"git-head git-line"},this.workTitle);
    /** Numbers of the last look and of the newest one that was answered. */
    private looks = 0;
    private seen = 0;
    private readonly detailTitle = el("strong",{});
    private readonly detailHead = el("div",{class:"git-head git-line"});
    private readonly detailBox = el("div",{class:"git-detail"});
    private readonly fileBody = el("div",{tabIndex:0,role:"listbox","aria-label":"커밋에서 바뀐 파일"});
    private readonly fileList = new VirtualList(this.fileBody,26,i => this.drawFile(i));
    private readonly workBody = el("div",{tabIndex:0,role:"listbox","aria-label":"변경된 파일","aria-multiselectable":"true"});
    private readonly workList = new VirtualList(this.workBody,26,i => this.drawItem(i));
    private readonly message = el("textarea",{placeholder:"커밋 메시지","aria-label":"커밋 메시지",oninput:() => { if (this.checkout) this.drafts.set(this.checkout,this.message.value); this.drawCommit(); }});
    private readonly amend = el("input",{type:"checkbox",onchange:() => void this.fillAmend()});
    private readonly commitButton = button("커밋…",() => this.commit(),{class:"primary"});
    private readonly stashButton = button("Stash…",() => this.stash());
    private readonly commitBox = el("div",{class:"git-commit"},this.message,el("div",{class:"git-line"},el("label",{class:"git-line"},this.amend,"마지막 커밋 고치기"),this.commitButton,this.stashButton));
    private readonly diffTitle = el("strong",{});
    private readonly diffNote = el("span",{class:"note"});
    private readonly diffTools = el("span",{class:"git-line"});
    private readonly diffHead = el("div",{class:"git-head git-line"});
    private readonly diffBody = el("div",{class:"git-body"});
    private readonly conflictBody = el("div",{class:"git-conflict",hidden:true});
    private readonly diff = new DiffView(this.diffBody,false);
    private readonly conflict = new ConflictView(this.conflictBody,(c,how) => void this.resolve(c,how));

    constructor(private readonly root: HTMLElement, private readonly app: App, private scope: Scope) {
        root.classList.add("git-panel2");
        this.graph = new GraphView({
            load:input => this.read("gitGraph",input), select:(sha,other,keys) => this.chooseCommit(sha,other,keys),
            menu:(row,at) => this.commitMenu(row,at), failed:error => this.told("history",error)});
        for (const [id,text] of [["work","변경"],["graph","기록"],["refs","브랜치"]]) this.tabs.append(button(text,() => this.tab(id),{role:"tab","data-tab":id}));
        for (const [id,text] of [["graph","그래프"],["recovery","복구"],["points","대화 시점"]] as const) this.historyModes.append(button(text,() => this.setMode(id),{"data-mode":id}));
        const scopeButton = button("현재 브랜치만",() => { this.graph.scope = this.graph.scope === "all" ? "head" : "all"; scopeButton.setAttribute("aria-pressed",String(this.graph.scope === "head")); this.graph.clear(); void this.reloadGraph(); },{"aria-pressed":"false"});
        this.search.addEventListener("keydown",e => { if (e.key === "Enter") void this.find(); });
        this.historyBody.append(this.graph.body,this.historyOther);
        const split = button("나란히",() => { this.diff.setSplit(!this.diff.split); split.setAttribute("aria-pressed",String(this.diff.split)); },{"aria-pressed":"false"});
        const blank = button("공백 무시",() => { this.whitespace = !this.whitespace; blank.setAttribute("aria-pressed",String(!this.whitespace)); void this.showDiff(); },{"aria-pressed":"false"});
        this.diffHead.append(this.diffTitle,this.diffNote,el("span",{class:"git-space"}),this.diff.bar,this.diffTools,button("닫기",() => this.closeDiff()));
        this.diffTools.append(split,blank);
        this.diffBody.append(this.conflictBody);
        this.main.append(
            el("section",{class:"git-refs"},el("div",{class:"git-head git-line"},this.filter),this.refBody),
            el("section",{class:"git-history"},el("div",{class:"git-head git-line"},this.historyModes,scopeButton,this.search),this.historyBody),
            el("section",{class:"git-work"},this.workHead,this.workBody,this.commitBox),
            el("section",{class:"git-chosen","aria-label":"커밋 상세"},this.detailHead,this.detailBox,this.fileBody),
            el("section",{class:"git-diff","aria-label":"파일 비교"},this.diffHead,this.diffBody));
        root.append(el("style",{},css),el("div",{class:"git-bar git-line"},this.select,this.branch,this.remoteState,el("span",{class:"git-space"}),this.fetchButton,this.cancelButton,this.pullButton,this.pushButton,this.pointButton),
            this.operation,this.unreadBox,this.notice,this.tabs,this.main);
        this.workBody.addEventListener("keydown",e => this.workKey(e));
        for (const part of [this.workBody,this.commitBox]) part.addEventListener("focusin",() => this.leaveCommit());
        this.fileBody.addEventListener("keydown",e => this.fileKey(e));
        this.refBody.addEventListener("keydown",e => this.refKey(e));
        // The user may come from the editor beside it, where a file was just saved.
        root.addEventListener("pointerenter",this.enter);
        this.stopEvents = app.onEvents(["git.changed","project.changed","repository.changed","extension.changed","session.started","session.ended"],(events,gap) => {
            if (!gap && !events.some(e => e.project === undefined || e.project === this.scope.project)) return;
            const listed = gap || events.some(e => e.type !== "git.changed"), touched = gap || events.some(e => e.type === "git.changed" && e.data?.repository === this.status?.common);
            this.stale ||= listed || touched;
            if (!this.visible) return;
            if (listed) { this.stale = false; void this.loadRepositories(); void this.loadReferences(); }
            if (touched) void this.poll();
        });
        this.lostBox.replaceChildren(this.lostButton());
        this.tab("work"); this.setMode("graph"); this.draw();
    }

    private readonly enter = () => { if (!this.busy) void this.poll(); };

    // Requests ----------------------------------------------------------------
    private async read<T>(action: string, params: object = {}, whole = false): Promise<T> {
        return this.app.request<T>(action,{project:this.scope.project,...(whole ? {} : {checkout:this.checkout}),...params},this.reads.signal);
    }
    /** Never sent twice: every press is a new request ID, and a lost answer leads to a new look instead. */
    private async write(request: Request, seen: Record<string,string>): Promise<Outcome> {
        const requestId = crypto.randomUUID();
        // Nothing in this folder waits for a remote that may never answer.
        if (request.kind === "fetch") this.fetches.set(requestId,request.remote); else { this.busy++; this.own = true; }
        this.drawBar();
        try { return await this.app.request<Outcome>("gitRun",{project:this.scope.project,checkout:this.checkout,requestId,request,seen}); }
        finally { if (!this.fetches.delete(requestId)) this.busy--; this.drawBar(); }
    }
    private async direct(request: Request, seen: Record<string,string>, done?: string) {
        try { this.report(await this.write(request,seen),done); return true; }
        catch (error) { this.fail(error); return false; }
        finally { await this.poll(); }
    }
    private sheet(options: SheetOptions) {
        const place = this.checkout;
        return openSheet(this.root,{preview:request => this.read<Preview>("gitPreview",{request}),
            run:(request,seen) => { if (place !== this.checkout) throw new Error("moved"); return this.write(request,seen); },after:() => this.poll(),
            diff:async file => {
                const {lines,binary} = await this.read<DiffResult>("gitDiff",{id:file.id}), from = lines.findIndex(line => line.startsWith("@@ "));
                return binary ? ["바이너리 파일"] : lines.slice(Math.max(0,from));
            }},
        {...options,done:outcome => { this.report(outcome); options.done?.(outcome); }});
    }
    private say(text: string, kind: "info" | "error" = "info", output = "", act?: [string, () => void]) {
        this.failure = "";
        this.notice.className = "git-notice git-line" + (kind === "error" ? " error" : "");
        this.notice.hidden = false;
        this.notice.replaceChildren(el("span",{},text),...(act ? [button(act[0],act[1])] : []),button("닫기",() => { this.notice.hidden = true; }),...(output ? [el("pre",{tabIndex:0},output)] : []));
    }
    private fail(error: unknown) {
        if ((error as Error)?.name === "AbortError" || (error as {code?: string})?.code === "aborted") return;
        this.say(failureText(error),"error",outputOf(error));
        this.failure = (error as {code?: string})?.code ?? "";
    }
    /** A failed reading stays in view until the same thing can be read. */
    private told(what: Reading, error?: unknown) {
        if (error === undefined) this.unread.delete(what);
        else if (explain(error)) this.unread.set(what,error);
        const [first] = this.unread.values(), shown = first === undefined ? undefined : failure(this.app,first,{
            again:() => this.loadRepositories(),
            check:() => this.loadRepositories(),
        });
        this.unreadBox.hidden = !shown;
        // It is read again all the time. The same notice stays, with the focus.
        if (shown?.textContent !== this.unreadBox.textContent) this.unreadBox.replaceChildren(shown ?? "");
    }
    /** What could not be read before. The state of the folder may be the same as then, and would not ask for it. */
    private missing(): Promise<unknown>[] {
        return [
            ...(this.unread.has("references") ? [this.loadReferences()] : []),
            ...(this.unread.has("history") ? [this.reloadGraph()] : []),
        ];
    }
    private report(outcome: Outcome, text?: string) {
        if (outcome.altered) this.say("커밋했지만 확인한 내용과 다릅니다. 훅이 바꾼 파일: " + outcome.altered.map(f => f.path).slice(0,20).join(", ") + (outcome.indexKept ? " · 그 사이 스테이징이 바뀌어 훅의 결과를 스테이징에는 반영하지 않았습니다." : ""));
        else if (outcome.state === "conflict") { this.say("충돌이 있습니다. 파일을 하나씩 해결하세요." + (outcome.note ? " " + outcome.note : ""),"error"); this.graphSelectChanges(); }
        else if (outcome.note === "answer-lost") this.say("연결이 끊겼지만 원격에 반영된 것을 확인했습니다. 다시 보내지 않았습니다.");
        else if (outcome.note && !/^[0-9a-f]{40,64}$/.test(outcome.note)) this.say(outcome.note);
        else if (text) this.say(text);
        else this.notice.hidden = true;
    }

    // Loading -----------------------------------------------------------------
    setVisible(visible: boolean) {
        if (visible === this.visible) return;
        this.visible = visible;
        clearTimeout(this.timer);
        if (visible) { this.reads = new AbortController(); if (this.stale || !this.status) void this.loadRepositories(); else void this.poll(); }
        else { this.reads.abort(); this.stale = true; }
    }
    setScope(scope: Scope) {
        const same = scope.project === this.scope.project && (!scope.checkout || scope.checkout === this.checkout);
        this.scope = scope;
        if (same) return this.drawBar();
        this.reset(scope.checkout);
        this.repositories = [];
        if (this.visible) void this.loadRepositories(); else this.stale = true;
    }
    private reset(checkout?: string) {
        this.generation++;
        this.reads.abort(); this.reads = new AbortController();
        clearTimeout(this.timer); clearTimeout(this.choice);
        this.root.querySelector(".git-sheet")?.remove();
        this.closeDiff();
        this.closeDetail();
        this.checkout = checkout; this.status = undefined; this.refs = undefined; this.shown = undefined;
        this.picked.clear(); this.workAt = this.refAt = 0; this.amend.checked = false; this.notice.hidden = true;
        this.unread.clear();
        this.unreadBox.hidden = true;
        this.unreadBox.replaceChildren();
        this.message.value = checkout ? this.drafts.get(checkout) ?? "" : "";
        this.lostBox.replaceChildren(this.lostButton());
        this.graph.clear(); this.draw(); this.drawReferences();
    }
    /** An unfinished conflict edit waits here while another folder is shown. */
    private keepEdit() { if (this.conflict.dirty && this.checkout) this.edits.set(this.checkout + this.conflict.id,this.conflict.edit); }
    private openCheckout(checkout: string) {
        if (checkout === this.checkout) return;
        this.reset(checkout);
        void this.poll();
    }
    private async loadRepositories() {
        if (!this.scope.project) { this.say("프로젝트를 선택하세요."); return; }
        const mine = this.generation;
        this.stale = false;
        try {
            const {repositories} = await this.read<{repositories: RepositorySummary[]}>("gitRepositories",{},true);
            if (mine !== this.generation) return;
            this.told("repositories");
            this.repositories = repositories;
            const wanted = this.checkout ?? this.scope.checkout;
            const found = repositories.find(r => r.checkout === wanted) ?? repositories.find(r => !r.problem) ?? repositories[0];
            if (found && found.checkout !== this.checkout) { this.checkout = found.checkout; this.message.value = this.drafts.get(found.checkout) ?? ""; }
            this.drawBar();
            if (this.checkout) await this.poll();
            else this.say("연결된 폴더가 없습니다.");
        } catch (error) { if (mine === this.generation) this.told("repositories",error); }
    }
    /** Reads the real state. While the panel is visible it asks again, slower for repositories that need long to answer. */
    private async poll() {
        clearTimeout(this.timer);
        if (!this.visible || !this.checkout) return;
        const mine = this.generation, started = performance.now(), own = this.own, turn = ++this.looks;
        try {
            const next = await this.read<Status | {unchanged: true}>("gitStatus",this.status ? {known:this.status.stamp} : {});
            if (mine !== this.generation) return;
            // Several looks can be on their way at once. An earlier one that answers late does not bring back an old state.
            const late = turn < this.seen;
            if (!late) this.seen = turn;
            this.told("status");
            if (!late && !("unchanged" in next)) await this.apply(next);
            else await Promise.all(this.missing());
        } catch (error) { if (mine === this.generation) this.told("status",error); }
        if (own && !this.busy) this.own = false;
        if (mine !== this.generation || !this.visible) return;
        clearTimeout(this.timer);
        this.timer = window.setTimeout(() => void this.poll(),Math.min(60000,Math.max(3000,(performance.now() - started) * 15)));
    }
    private async apply(next: Status) {
        const before = this.status, quiet = this.own;
        this.status = next;
        if (this.failure === "running" && !next.running) this.notice.hidden = true;
        const own = this.repositories.find(r => r.checkout === this.checkout);
        if (own) Object.assign(own,{problem:undefined,branch:next.branch,detached:next.detached,head:next.head,changes:new Set(next.changes.map(r => r.path)).size,truncated:next.truncated,operation:next.operation?.kind});
        const present = new Set(next.changes.map(r => r.id));
        for (const key of this.edits.keys()) if (key.startsWith(this.checkout!) && !present.has(key.slice(this.checkout!.length))) this.edits.delete(key);
        for (const id of this.picked) if (!present.has(id)) this.picked.delete(id);
        this.draw();
        this.graph.setChanges(new Set(next.changes.map(r => r.path)).size);
        const tasks: Promise<unknown>[] = [];
        if (before?.refs !== next.refs) tasks.push(this.loadReferences(),this.reloadGraph(),...(this.mode === "recovery" ? [this.showRecovery()] : []));
        else tasks.push(...this.missing());
        const shown = this.shown;
        if (shown?.kind === "row") {
            const now = next.changes.find(r => r.id === shown.row.id);
            if (!now) { if (this.conflict.dirty) this.say("이 파일의 충돌 상태가 바뀌었습니다. 편집한 내용은 남아 있지만 저장할 수 없습니다.","error"); else this.closeDiff(); }
            else if (now.seen !== shown.row.seen) {
                if (this.conflict.dirty) this.say("편집하는 동안 이 파일이 다른 곳에서 바뀌었습니다. 내용을 복사해 둔 뒤 파일을 다시 선택하세요.","error");
                else { shown.row = now; tasks.push(this.showDiff(quiet ? "" : "파일이 바뀌어 다시 읽었습니다.")); }
            } else if (this.locked(before) !== this.locked(next) && !this.conflict.dirty) tasks.push(this.showDiff());
        }
        if (this.unanswered) tasks.push(this.recall().catch(() => undefined));
        await Promise.all(tasks);
    }
    private async loadReferences() {
        const mine = this.generation;
        if (!this.checkout) return;
        try {
            const refs = await this.read<References>("gitReferences");
            // Without the extension area there are simply no extra commands.
            const {contributions} = await this.app.request<{contributions: {gitActions?: Action[]}}>("extensionContributed",{kinds:["gitActions"]},this.reads.signal).catch(() => ({contributions:{gitActions:[]}}));
            if (mine === this.generation) { this.actions = contributions.gitActions ?? []; this.refs = refs; this.told("references"); this.drawReferences(); this.drawBar(); }
        } catch (error) { if (mine === this.generation) this.told("references",error); }
    }
    private async reloadGraph(locate?: string) {
        try { const page = await this.graph.reload(locate,!!locate); this.told("history"); if (page?.capped) this.search.title = "최근 커밋 30만 개까지 표시합니다. 더 오래된 커밋은 검색하세요."; return page; }
        catch (error) { this.told("history",error); }
    }

    // Header ------------------------------------------------------------------
    private draw() { this.drawBar(); this.drawOperation(); this.drawWork(); this.drawCommit(); }
    private drawBar() {
        const s = this.status, idle = !!s && !this.busy && !s.running && !s.untrusted;
        this.select.replaceChildren(...this.repositories.map(r => {
            const state = r.problem ? problems[r.problem] ?? "읽을 수 없음" : [r.detached ? short(r.head) : r.branch,r.changes ? `변경 ${r.changes}${r.truncated ? "+" : ""}` : "",r.operation ? kinds[r.operation] + " 중" : "",r.sessions ? `세션 ${r.sessions}` : ""].filter(Boolean).join(" · ");
            return el("option",{value:r.checkout,title:r.path},r.name + " — " + state);
        }));
        if (this.checkout) this.select.value = this.checkout;
        this.branch.textContent = s ? s.detached ? "분리된 HEAD " + short(s.head) : s.branch : "";
        this.branch.disabled = !idle;
        this.remoteState.textContent = s?.upstream ? s.ahead === undefined ? s.upstream + " (원격에 없음)" : `↑${s.ahead} ↓${s.behind}` : "";
        this.remoteState.title = s?.upstream ?? "";
        const remotes = !!this.refs?.remoteNames.length;
        this.fetchButton.disabled = !idle || !remotes || this.fetches.size > 0; this.pullButton.disabled = !idle || this.fetches.size > 0 || !s?.upstream || !!s.operation; this.pushButton.disabled = !idle || !remotes || s!.detached || !s!.head;
        this.cancelButton.hidden = !this.fetches.size; this.cancelButton.textContent = [...this.fetches.values()].join(", ") + " 가져오기 취소";
        this.pointButton.hidden = !this.scope.session;
    }
    private drawOperation() {
        const s = this.status, o = s?.operation;
        this.operation.hidden = !o && !s?.conflicts && !s?.running && !s?.untrusted;
        if (!s || this.operation.hidden) return;
        if (s.untrusted) return this.operation.replaceChildren(el("b",{},"확인 필요"),el("span",{},"이 저장소의 설정이 이 컴퓨터에서 명령을 실행하거나 Git이 연결하는 곳과 방식을 바꾸려고 합니다. 허용하기 전에는 보기만 할 수 있고, 변경 표시가 실제와 다를 수 있습니다."),button("설정 보기…",() => void this.trust()));
        // Going on or back while Git still works would start a second one on the same files.
        if (s.running) return this.operation.replaceChildren(el("b",{},"Git 실행 중"),el("span",{},(o ? kinds[o.kind] + " 작업이" : "이 폴더의 Git 작업이") + " 아직 끝나지 않았습니다. 끝나면 자동으로 다시 표시합니다."));
        const text = !o ? "" : [o.branch,o.kind === "rebase" ? "→ " + short(o.other) + " 위로" : o.other ? "← " + short(o.other) : "",o.steps ? `${o.step}/${o.steps}` : "",o.waiting ? o.unsure ? "적용했는지 확인할 수 없는 커밋" : o.current ? "다음 커밋" : "남은 커밋 없음" : "",o.current ? `${short(o.current.sha)} ${o.current.subject}` : ""].filter(Boolean).join(" · ");
        const act = (kind: "continue" | "skip" | "abort", title: string, danger = false) => this.sheet({title:kinds[o!.kind] + " " + title,action:title,danger,request:() => ({kind}),shown:{ids:{index:s.index,head:s.head}}});
        this.operation.replaceChildren(el("b",{},o ? kinds[o.kind] + " 진행 중" : "충돌"),el("span",{},text + (s.conflicts ? `${text ? " · " : ""}충돌 ${s.conflicts}개` : o ? " · 충돌 없음" : "")),
            ...(o ? [button("계속",() => act("continue","계속"),{class:"primary",disabled:s.conflicts > 0}),...(o.kind === "merge" ? [] : [button("건너뛰기",() => act("skip","건너뛰기",true))]),button("중단",() => act("abort","중단",true))] : []));
    }
    private async trust() {
        const wanted = this.status?.untrusted;
        if (!wanted || !await this.app.confirm({title:"저장소 설정 허용",text:"컨테이너나 다른 프로그램이 저장소 설정에 적었을 수 있는 내용입니다. 허용하면 명령은 파일을 읽거나 커밋, fetch, push할 때 이 컴퓨터에서 실행됩니다. 프록시, 주소, 인증서, 로그인 설정은 fetch와 push에 쓰이고, Git 로그인이 다른 서버로 전달될 수 있습니다. 직접 설정한 것이 맞을 때만 허용하세요. •••는 숨긴 로그인 정보입니다.\n\n" + wanted.commands.join("\n"),action:"허용",danger:true})) return;
        try { await this.read("gitTrust",{id:wanted.id}); } catch (error) { this.fail(error); }
        await this.poll();
    }
    private tab(id: string) {
        this.main.dataset.tab = id;
        for (const t of this.tabs.children) t.setAttribute("aria-selected",String((t as HTMLElement).dataset.tab === id));
    }
    private setMode(mode: GitPanel["mode"]) {
        this.mode = mode;
        for (const b of this.historyModes.children) b.setAttribute("aria-pressed",String((b as HTMLElement).dataset.mode === mode));
        this.graph.body.hidden = mode !== "graph"; this.historyOther.hidden = mode === "graph"; this.search.hidden = mode !== "graph";
        if (mode === "recovery") void this.showRecovery(); else if (mode === "points") void this.showPoints(); else this.graph.redraw();
    }

    // Changes -----------------------------------------------------------------
    /** Git still works in this folder, or may not run here yet. The server refuses every change then. */
    private locked(s = this.status) { return !!s && (!!s.running || !!s.untrusted); }
    private graphSelectChanges() {
        this.closeDetail();
        this.tab("work");
        this.drawCommit();
    }
    private closeDetail() {
        this.detail = undefined;
        this.main.classList.remove("chosen");
        // Lines of a commit would look like changes of the present file.
        if (this.shown?.kind === "commit") this.closeDiff(); else this.drawWork();
        this.graph.selected = undefined;
        this.graph.redraw();
    }
    private drawWork() {
        const all = this.status?.changes ?? [];
        this.workHead.replaceChildren(this.workTitle,...(this.picked.size ? [button("선택 해제",() => { this.picked.clear(); this.drawWork(); })] : []));
        this.workTitle.textContent = !this.status ? "" : all.length ? "작업 중인 변경" : "변경된 파일이 없습니다";
        if (this.status?.truncated) this.workHead.append(el("span",{class:"warn",title:"종류마다 1,000개까지 표시합니다. 읽을 수 없는 이름과 안에 있는 다른 저장소는 제외합니다."},"일부만 표시"));
        this.items = layers.flatMap(([layer,title]): Item[] => {
            const rows = all.filter(r => r.layer === layer), chosen = rows.filter(r => this.picked.has(r.id)), some = chosen.length ? chosen : rows, verb = layer === "staged" ? "해제" : "스테이징";
            return rows.length ? [{group:title,key:layer,count:rows.length,...(layer === "conflict" ? {} : {act:[(chosen.length ? `선택 ${chosen.length}개 ` : "모두 ") + verb,() => void this.stage(some)]})},...rows.map(row => ({row}))] : [];
        });
        this.workAt = Math.min(this.workAt,Math.max(0,this.items.length - 1));
        this.workList.reset(this.items.length);
    }
    private drawItem(i: number) {
        const item = this.items[i];
        if ("group" in item) return el("div",{class:"git-group" + (i === this.workAt ? " current" : "")},el("span",{class:"name"},`${item.group} ${item.count}`),...(item.act ? [button(item.act[0],item.act[1],{disabled:this.locked()})] : []));
        const {row} = item, open = this.shown?.kind === "row" && this.shown.row.id === row.id;
        const cut = row.path.lastIndexOf("/") + 1;
        const node = el("div",{role:"option","aria-selected":String(this.picked.has(row.id) || open),class:i === this.workAt ? "current" : "",title:(row.from ? row.from + " → " : "") + row.path},el("b",{"data-code":row.code},row.code),
            el("span",{class:"name"},row.path.slice(cut)),el("span",{class:"sub"},(row.submodule ? "서브모듈 " : "") + row.path.slice(0,cut)),
            ...(row.layer === "conflict" ? [] : [button(row.layer === "staged" ? "−" : "+",e => { e.stopPropagation(); void this.stage([row]); },{class:"more",tabIndex:-1,disabled:this.locked(),"aria-label":row.layer === "staged" ? "스테이징 해제" : "스테이징"})]));
        node.onclick = e => {
            if (e.metaKey || e.ctrlKey) { if (!this.picked.delete(row.id)) this.picked.add(row.id); this.workAt = i; this.drawWork(); }
            else if (e.shiftKey) { this.range(i); }
            else { this.workAt = i; this.picked.clear(); this.openRow(row); }
        };
        return node;
    }
    private range(to: number) {
        const [a,b] = [Math.min(this.workAt,to),Math.max(this.workAt,to)];
        for (const item of this.items.slice(a,b + 1)) if ("row" in item) this.picked.add(item.row.id);
        this.workAt = to; this.drawWork();
    }
    private workKey(e: KeyboardEvent) {
        if (e.target !== this.workBody) return;
        const at = this.workAt, next = move(e.key,at,this.workList);
        if (next !== undefined) {
            if (e.shiftKey) this.range(next);
            else { this.workAt = next; this.workList.reset(this.items.length); }
            this.workList.show(next);
        } else if (e.key === "Enter") { const item = this.items[at]; if (item && "row" in item) this.openRow(item.row); }
        else if (e.key === " ") {
            const item = this.items[at], rows = this.picked.size ? this.status!.changes.filter(r => this.picked.has(r.id)) : item && "row" in item ? [item.row] : [];
            void this.stage(rows);
        } else return;
        e.preventDefault();
    }
    private fileKey(e: KeyboardEvent) {
        const next = move(e.key,this.detailAt,this.fileList);
        if (next !== undefined) {
            this.detailAt = next;
            this.fileList.reset(this.fileList.count);
            this.fileList.show(next);
        } else if (e.key === "Enter") this.openFile(this.detailAt);
        else return;
        e.preventDefault();
    }
    private async stage(rows: Row[]) {
        rows = this.locked() ? [] : rows.filter(r => r.layer !== "conflict");
        for (const [kind,some] of [["unstage",rows.filter(r => r.layer === "staged")],["stage",rows.filter(r => r.layer !== "staged")]] as const)
            if (some.length && !await this.direct({kind,files:some.map(r => r.id)},Object.fromEntries(some.map(r => [r.id,r.seen])))) return;
        this.picked.clear(); this.drawWork();
    }
    private drawCommit() {
        const s = this.status, staged = s?.truncated || s?.changes.some(r => r.layer === "staged");
        this.stashButton.disabled = !s || this.locked();
        this.commitButton.disabled = !s || this.locked() || !this.message.value.trim() || s.conflicts > 0 || (!staged && !this.amend.checked && s.operation?.kind !== "merge");
        this.commitButton.title = !this.message.value.trim() ? "메시지를 입력하세요" : staged ? "" : "스테이징한 변경이 없습니다";
        (this.amend.parentElement as HTMLElement).hidden = !s?.head || !!s.operation;
    }
    private async fillAmend() {
        if (this.amend.checked && !this.message.value.trim() && this.status?.head) {
            try { const c = await this.read<CommitDetail>("gitCommitDetail",{commit:this.status.head}); if (this.amend.checked && !this.message.value.trim()) this.message.value = c.subject + (c.body ? "\n\n" + c.body : ""); }
            catch (error) { this.fail(error); }
        }
        this.drawCommit();
    }
    private commit() {
        const s = this.status!, place = this.checkout!, message = this.message.value, amend = this.amend.checked;
        this.unanswered = undefined;
        this.sheet({title:amend ? "마지막 커밋 고치기" : "커밋",action:"커밋",request:() => ({kind:"commit",message,...(amend ? {amend} : {})}),
            shown:{ids:{index:s.index,head:s.head,branch:s.branch},...(s.truncated ? {} : {files:s.changes.filter(r => r.layer === "staged")})},
            done:() => this.forget(place,message),lost:() => { this.unanswered = {place,message,amend,head:s.head}; return this.recall(); }});
    }
    private forget(place: string, message: string) {
        if (this.drafts.get(place) === message || !this.drafts.has(place)) { this.drafts.delete(place); if (this.checkout === place) this.message.value = ""; }
        this.amend.checked = false; this.drawCommit();
    }
    /** Looks whether the commit exists whose answer was lost. Its message would otherwise wait for a second one. */
    private async recall() {
        const wanted = this.unanswered, head = this.status?.head;
        if (!wanted || !head || wanted.place !== this.checkout || head === wanted.head) return false;
        this.unanswered = undefined;
        const detail = (commit: string) => this.read<CommitDetail>("gitCommitDetail",{commit}), plain = (text: string) => text.replace(/\s+/g," ").trim();
        const [now,old] = await Promise.all([detail(head),wanted.head ? detail(wanted.head) : undefined]);
        if (now.parents[0] !== (wanted.amend ? old?.parents[0] : old?.sha) || plain(now.subject + (now.body ? "\n\n" + now.body : "")) !== plain(wanted.message)) return false;
        this.forget(wanted.place,wanted.message);
        this.say("연결이 끊겼지만 커밋된 것을 확인했습니다: " + short(head));
        return true;
    }
    private stash() {
        const chosen = this.status!.changes.filter(r => this.picked.has(r.id) && r.layer !== "conflict");
        const name = el("input",{placeholder:"설명"}), fresh = el("input",{type:"checkbox"});
        this.sheet({title:chosen.length ? `선택한 파일 ${chosen.length}개 stash` : "변경을 stash에 넣기",action:"Stash",request:() => ({kind:"stash",message:name.value.trim(),untracked:fresh.checked || chosen.some(r => r.layer === "untracked"),...(chosen.length ? {files:chosen.map(r => r.id)} : {})}),
            fields:change => { fresh.onchange = change; return [el("label",{},"설명",name),...(chosen.length ? [] : [el("label",{},fresh,"새 파일도 포함")])]; }});
    }

    // Commits -----------------------------------------------------------------
    /** Moving with the keys only loads the commit where the user stops. */
    private chooseCommit(sha: string | undefined, other: string | undefined, keys: boolean) {
        clearTimeout(this.choice);
        // Now, because the user may be somewhere else when the answer comes.
        this.tab("graph");
        this.awaited = sha !== undefined;
        // Moving over the first line, the working changes, does not leave the list either.
        const go = async () => { if (!sha && keys) this.closeDetail(); else await this.selectCommit(sha,other); };
        if (keys) this.choice = window.setTimeout(() => void go(),150); else void go();
    }
    /** The user works on the changes, so a commit that is still being read must not come between. */
    private leaveCommit() {
        if (!this.awaited) return;
        clearTimeout(this.choice);
        this.awaited = false;
        this.graph.mark(this.detail?.picked);
    }
    private async selectCommit(sha: string | undefined, other?: string, parent?: string) {
        if (!sha) return this.graphSelectChanges();
        const mine = this.generation;
        this.awaited = true;
        try {
            if (other) {
                const {files,truncated} = await this.read<{files: FileChange[]; truncated: boolean}>("gitCompare",{from:sha,to:other});
                if (mine !== this.generation || this.graph.selected !== sha) return;
                this.detail = {picked:sha,from:sha,to:other,files,truncated};
            } else {
                const commit = await this.read<CommitDetail>("gitCommitDetail",{commit:sha,...(parent ? {parent} : {})});
                if (mine !== this.generation || this.graph.selected !== sha) return;
                this.detail = {picked:sha,commit,from:parent ?? commit.parents[0],to:sha,files:commit.files,truncated:commit.truncated};
            }
            this.awaited = false;
            this.detailAt = 0;
            // Beside the changes the lines of a file stay in view.
            if (this.main.dataset.tab === "graph" || this.shown?.kind === "commit") this.closeDiff();
            this.drawDetail();
        } catch (error) {
            if (mine !== this.generation) return;
            this.awaited = false;
            this.fail(error);
        }
    }
    private drawDetail() {
        const d = this.detail!, c = d.commit;
        this.main.classList.add("chosen");
        this.detailTitle.textContent = c ? "커밋 " + short(c.sha) : `비교 ${short(d.from)} → ${short(d.to)}`;
        this.detailHead.replaceChildren(this.detailTitle,el("span",{class:"note"},`파일 ${d.files.length}${d.truncated ? "+" : ""}`),
            el("span",{class:"git-space"}),button("닫기",() => { this.closeDetail(); this.graph.body.focus(); },{"aria-label":"커밋 상세 닫기"}));
        const parents = el("select",{"aria-label":"비교할 부모",onchange:() => void this.selectCommit(d.to,undefined,parents.value)},...(c?.parents ?? []).map((p,i) => el("option",{value:p},`부모 ${i + 1} · ${short(p)}`)));
        if (d.from) parents.value = d.from;
        this.detailBox.replaceChildren(...(c ? [el("strong",{},c.subject),...(c.body ? [el("pre",{},c.body)] : []),el("p",{class:"note"},`${c.author} <${c.email}> · ${time(c.at)}`),
            ...(c.committer !== c.author ? [el("p",{class:"note"},"커밋한 사람 " + c.committer)] : []),el("code",{},c.sha),el("div",{class:"git-line"},button("여기서 새 브랜치",() => this.createBranch(c.sha)),
                ...(c.parents.length > 1 && /^(WIP on|On) /.test(c.subject) ? [button("Stash로 적용",() => this.applyStash(c.sha))] : [])),...(c.parents.length > 1 ? [el("label",{class:"git-line"},"비교 기준",parents)] : [])] : [el("p",{class:"note"},"Ctrl 또는 ⌘를 누르고 선택한 두 커밋을 비교합니다.")]));
        this.fileList.reset(d.files.length);
        // The list may be lower now.
        this.graph.reveal();
    }
    private drawFile(i: number) {
        const f = this.detail!.files[i], cut = f.path.lastIndexOf("/") + 1, open = this.shown?.kind === "commit" && this.shown.file === f;
        return el("div",{role:"option","aria-selected":String(open),class:i === this.detailAt ? "current" : "",title:(f.from ? f.from + " → " : "") + f.path,onclick:() => { this.detailAt = i; this.openFile(i); }},
            el("b",{"data-code":f.code},f.code),el("span",{class:"name"},f.path.slice(cut)),el("span",{class:"sub"},f.path.slice(0,cut)));
    }
    private async find() {
        const words = this.search.value.trim();
        if (words.length < 2) return this.setMode("graph");
        this.tab("graph");
        try {
            const {commits} = await this.read<{commits: {sha: string; subject: string; author: string; at: number}[]}>("gitSearch",{words});
            // The user went on to something else.
            if (this.main.dataset.tab !== "graph") return;
            if (commits.length === 1) return void await this.locate(commits[0].sha);
            openMenu(this.root,this.search,commits.length ? commits.slice(0,20).map(c => ({text:`${short(c.sha)}  ${c.subject.slice(0,70)}  · ${c.author}`,run:() => void this.locate(c.sha)})) : [{text:"찾은 커밋이 없습니다",run() {}}]);
        } catch (error) { this.fail(error); }
    }
    private async locate(sha: string) {
        this.setMode("graph"); this.tab("graph");
        if (this.graph.scope === "head") this.graph.scope = "all";
        const page = await this.reloadGraph(sha);
        this.graph.selected = sha;
        if (page && page.at === undefined) this.say("이 커밋은 어느 브랜치에도 없어 그래프에 표시되지 않습니다. 계속 쓰려면 새 브랜치를 만드세요.");
        await this.selectCommit(sha);
    }

    // Diff and conflicts ------------------------------------------------------
    private openRow(row: Row) {
        if (this.conflict.id !== row.id) this.keepEdit();
        this.shown = {kind:"row",row}; this.drawWork(); void this.showDiff();
    }
    private openFile(i: number) {
        const d = this.detail, file = d?.files[i];
        if (!d || !file) return;
        this.keepEdit();
        this.shown = {kind:"commit",from:d.from,to:d.to,file};
        this.fileList.reset(d.files.length);
        void this.showDiff();
        this.fileList.show(i);
        this.graph.reveal();
    }
    private closeDiff() {
        this.keepEdit();
        this.shown = undefined; this.main.classList.add("nofile"); this.diff.show(undefined); this.conflict.show(undefined);
        if (this.detail) this.fileList.reset(this.detail.files.length);
        this.drawWork();
    }
    private async showDiff(note = "") {
        const shown = this.shown;
        if (!shown) return;
        const mine = this.generation, current = () => mine === this.generation && this.shown === shown;
        this.main.classList.remove("nofile");
        this.main.dataset.shown = shown.kind;
        const file = shown.kind === "row" ? shown.row : shown.file, of = shown.kind === "row" ? "" : this.detail?.commit ? "커밋 " + short(shown.to) : `비교 ${short(shown.from)} → ${short(shown.to)}`, conflict = shown.kind === "row" && shown.row.layer === "conflict";
        this.diffTitle.textContent = this.diffTitle.title = (file.from ? file.from + " → " : "") + file.path;
        this.diffNote.textContent = "읽는 중…";
        this.conflictBody.hidden = !conflict; this.diffTools.hidden = conflict; this.diff.root.querySelector<HTMLElement>(".git-code")!.hidden = conflict;
        try {
            if (conflict) {
                const data = await this.read<Conflict>("gitConflict",{id:shown.row.id});
                if (!current()) return;
                // What is shown and what a decision refers to must be the same state.
                shown.row = {...shown.row,seen:data.seen}; this.diffNote.textContent = [data.kind,note].filter(Boolean).join(" · "); this.conflict.show(data);
                const key = this.checkout + data.id, kept = this.edits.get(key);
                this.edits.delete(key);
                if (kept?.seen === data.seen) this.conflict.edit = kept;
                else if (kept) this.say("이 파일이 그 사이 바뀌어 이전 편집 내용을 자동으로 넣지 않았습니다. 아래에서 복사하세요.","error",kept.text);
                return;
            }
            const data = shown.kind === "row" ? await this.read<DiffResult>("gitDiff",{id:shown.row.id,whitespace:this.whitespace})
                : await this.read<DiffResult>("gitCommitDiff",{...(shown.from ? {from:shown.from} : {}),to:shown.to,path:shown.file.path,...(shown.file.from ? {earlier:shown.file.from} : {}),whitespace:this.whitespace});
            if (!current()) return;
            const row = shown.kind === "row" ? shown.row : undefined;
            // The list may still be older than what the user sees here now.
            const listed = row && this.status?.changes.find(r => r.id === row.id);
            if (row && data.seen) row.seen = data.seen;
            if (listed && data.seen) listed.seen = data.seen;
            this.diffNote.textContent = [of,row && layers.find(([id]) => id === row.layer)?.[1],data.binary ? "바이너리 파일" : "",data.oldMode ? `모드 ${data.oldMode} → ${data.newMode}` : "",data.truncated ? "너무 커서 일부만 표시합니다. 파일 전체로만 스테이징할 수 있습니다." : "",
                !this.whitespace && row ? "공백을 무시하는 동안에는 줄을 고를 수 없습니다" : "",!data.lines.length && !data.binary && !data.oldMode ? "표시할 줄이 없습니다" : "",note].filter(Boolean).join(" · ");
            this.diff.show(data,row && !this.locked() ? {verb:row.layer === "staged" ? "스테이징 해제" : "스테이징",apply:lines => void this.direct({kind:row.layer === "staged" ? "unstage-lines" : "stage-lines",file:row.id,lines},{patch:data.patch})} : {});
        } catch (error) { if (current()) { this.diffNote.textContent = ""; this.diff.show(undefined); this.fail(error); } }
    }
    private async resolve(conflict: Conflict, how: Resolution): Promise<void> {
        const request: Request = {kind:"resolve",file:conflict.id,...how}, seen = {[conflict.id]:conflict.seen};
        // What was typed is in no file yet, and a resolved conflict does not open again.
        const typed = how.choice !== "content" && this.conflict.dirty ? this.conflict.edit.text : undefined;
        if (typed !== undefined && !how.markers && !await this.app.confirm({title:"직접 고친 내용을 쓰지 않습니다",text:"결과 칸에서 고친 내용 대신 " + (how.choice === "file" ? "작업 폴더에 있는 파일" : "선택한 쪽의 내용") + "로 해결합니다. 계속할까요?",action:"계속",danger:true})) return;
        try {
            await this.write(request,seen);
            this.conflict.show(undefined); this.closeDiff();
            if (typed !== undefined) this.say("결과 칸에서 고친 내용은 쓰지 않았습니다. 필요하면 아래에서 복사하세요.","info",typed);
        } catch (error) {
            if ((error as {code?: string}).code === "confirm" && await this.app.confirm({title:"충돌 표시가 남아 있습니다",text:"파일에 <<<<<<< 같은 표시가 남아 있습니다. 그대로 해결로 처리할까요?",action:"그대로 처리",danger:true})) return this.resolve(conflict,{...how,markers:true});
            if ((error as {code?: string}).code !== "confirm") this.fail(error);
        }
        await this.poll();
        const next = this.status?.changes.find(r => r.layer === "conflict");
        if (next && !this.shown) this.openRow(next);
    }

    // Branches, working copies, stashes ---------------------------------------
    private drawReferences() {
        const r = this.refs, words = this.filter.value.trim().toLowerCase(), has = (text: string) => !words || text.toLowerCase().includes(words);
        const group = (title: string, key: string, rows: Reference[]): Reference[] => rows.length || key === "tree" ? [{group:title,key,count:rows.length},...(this.closed.has(key) && !words ? [] : rows)] : [];
        this.references = !r ? [] : [
            ...group("작업 사본","tree",r.worktrees.filter(w => has(w.path + (w.branch ?? ""))).map(tree => ({tree}))),
            ...group("로컬 브랜치","local",r.branches.filter(b => has(b.name)).map(branch => ({branch,remote:false}))),
            ...group("원격 브랜치","remote",r.remotes.filter(b => has(b.name)).map(branch => ({branch,remote:true}))),
            ...group("태그","tag",r.tags.filter(t => has(t.name)).map(tag => ({tag}))),
            ...group("Stash","stash",r.stashes.filter(s => has(s.message)).map(stash => ({stash})))];
        this.refAt = Math.min(this.refAt,Math.max(0,this.references.length - 1));
        this.refList.reset(this.references.length);
    }
    private drawReference(i: number) {
        const item = this.references[i], row = el("div",{role:"option",class:i === this.refAt ? "current" : ""});
        if ("group" in item) {
            row.classList.add("git-group"); row.append(el("span",{class:"name"},`${this.closed.has(item.key) ? "▸" : "▾"} ${item.group} ${item.count}`));
            row.onclick = () => { this.refAt = i; this.toggleGroup(item.key); };
            return row;
        }
        const label = (name: string, sub = "", title = name) => { row.title = title; row.append(el("span",{class:"name"},name),...(sub ? [el("span",{class:"sub"},sub)] : [])); };
        if ("branch" in item) label((item.branch.current ? "● " : "") + item.branch.name + (item.branch.alias ? " → " + item.branch.alias : ""),item.branch.track?.replace("ahead ","↑").replace("behind ","↓").replace("gone","원격에 없음").replace(",","") ?? "",`${item.branch.name}\n${short(item.branch.sha)} ${item.branch.subject}${item.branch.alias ? "\n" + item.branch.alias + " 브랜치의 다른 이름" : ""}${item.branch.worktree ? "\n" + item.branch.worktree : ""}`);
        else if ("tag" in item) label(item.tag.name);
        else if ("stash" in item) label(item.stash.message,time(item.stash.at));
        else { const w = item.tree; label((w.here ? "● " : "") + w.name,[w.main ? "원본" : "",w.missing ? "폴더 없음" : "",w.locked === undefined ? "" : "잠김",w.sessions.length ? `세션 ${w.sessions.length}` : ""].filter(Boolean).join(" "),w.path + "\n" + (w.branch?.replace("refs/heads/","") ?? "분리된 HEAD " + short(w.head))); }
        const more = button("⋯",e => { e.stopPropagation(); this.refMenu(item,more); },{class:"more",tabIndex:-1,"aria-label":"메뉴"});
        row.append(more);
        row.onclick = () => { this.refAt = i; this.drawReferences(); if (!("tree" in item)) void this.locate("branch" in item ? item.branch.sha : "tag" in item ? item.tag.sha : item.stash.sha); else this.refMenu(item,more); };
        row.oncontextmenu = e => { e.preventDefault(); this.refMenu(item,more); };
        return row;
    }
    private toggleGroup(key: string) { if (!this.closed.delete(key)) this.closed.add(key); this.drawReferences(); }
    private refKey(e: KeyboardEvent) {
        if (e.target !== this.refBody) return;
        const next = move(e.key,this.refAt,this.refList), item = this.references[this.refAt];
        if (next !== undefined) { this.refAt = next; this.refList.reset(this.references.length); this.refList.show(next); }
        else if (e.key === "Enter" && item) { const at = this.refList.row(this.refAt); if ("group" in item) this.toggleGroup(item.key); else if (at) this.refMenu(item,at); }
        else return;
        e.preventDefault();
    }
    private refMenu(item: Reference, at: HTMLElement) {
        if ("group" in item || !this.status) return;
        const items: MenuItem[] = [];
        if ("branch" in item) {
            const {branch:b,remote} = item;
            if (remote) items.push({text:"로컬 브랜치로 만들어 전환",run:() => this.createBranch(b.sha,b.name.split("/").slice(1).join("/"),b.ref,true)});
            else if (!b.current) items.push({text:"이 브랜치로 전환",run:() => this.switchTo(b)});
            if (!b.current) items.push(...this.integrate(b.ref,b.name));
            items.push({text:"여기서 새 브랜치",run:() => this.createBranch(b.sha)});
            if (!remote && !b.current) items.push({text:"새 작업 사본에서 열기",run:() => this.addWorktree(b.sha,b.name)});
            items.push({text:"그래프에서 보기",run:() => void this.locate(b.sha)});
            if (!remote) items.push({text:"이름 변경",run:() => this.renameBranch(b)},...(b.current ? [] : [{text:"삭제",danger:true,run:() => { this.sheet({title:"브랜치 삭제",action:"삭제",danger:true,request:() => ({kind:"branch-delete",branch:b.ref}),done:o => this.say(`${b.name} 브랜치를 삭제했습니다. 마지막 커밋은 ${o.head}입니다.`,"info","",["되살리기",() => this.createBranch(o.head!,b.name)])}); }}]));
        } else if ("tag" in item) items.push({text:"그래프에서 보기",run:() => void this.locate(item.tag.sha)},{text:"여기서 새 브랜치",run:() => this.createBranch(item.tag.sha)},{text:"새 작업 사본에서 열기",run:() => this.addWorktree(item.tag.sha)});
        else if ("stash" in item) items.push(...this.stashItems(item.stash));
        else {
            const w = item.tree;
            for (const s of w.sessions) items.push({text:"세션 열기: " + s.title,run:() => this.app.select({project:s.project,checkout:w.checkout,session:s.id})});
            if (!w.here && w.checkout && w.project === this.scope.project) items.push({text:"이 사본 보기",run:() => this.openCheckout(w.checkout!)});
            if (!w.checkout && !w.missing) items.push({text:"프로젝트에 연결",run:() => void this.direct({kind:"worktree-connect",worktree:w.id},{worktree:w.path},"작업 사본을 연결했습니다.")});
            if (!w.main) items.push({text:w.locked === undefined ? "잠그기" : "잠금 풀기",run:() => void this.direct({kind:"worktree-lock",worktree:w.id,locked:w.locked === undefined},{worktree:w.path,locked:w.locked ?? "open"}).then(() => this.loadReferences())},
                {text:w.missing ? "등록 정리" : "제거",danger:true,run:() => { this.sheet({title:"작업 사본 제거",action:"제거",danger:true,request:() => ({kind:"worktree-remove",worktree:w.id}),done:() => { void this.loadRepositories(); void this.loadReferences(); }}); }});
            if (w.here) items.push(...this.extra("checkout",[]));
            items.push({text:"새 작업 사본",run:() => this.addWorktree(this.status!.head)});
        }
        openMenu(this.root,at,items);
    }
    private integrate(ref: string, name: string): MenuItem[] {
        const own = this.status!.branch || "현재 커밋";
        return [{text:`${own}에 병합`,run:() => this.merge(ref,name)},{text:`${own}을(를) 이 위로 rebase`,run:() => { this.sheet({title:"Rebase",action:"Rebase",request:() => ({kind:"rebase",onto:ref})}); }}];
    }
    private extra(target: Action["target"], commits: string[]): MenuItem[] {
        return this.actions.filter(a => a.target === target).map(a => ({text:a.title + (commits.length > 1 ? ` (커밋 ${commits.length}개)` : ""),run:() => void this.runExtra(a,commits)}));
    }
    private async runExtra(a: Action, commits: string[]) {
        const {checkout} = this;
        if (a.effect === "write" && !await this.app.confirm({title:a.title,text:`Extension ${a.extension.id}이(가) 이 저장소나 외부 서비스를 바꿀 수 있습니다.`,action:"실행"})) return;
        if (checkout !== this.checkout) return;
        this.say(a.title + " 실행 중…");
        try {
            const {text} = await this.app.request<{text: string}>("extensionGitAction",{project:this.scope.project,checkout,name:a.id,commits,requestId:crypto.randomUUID()});
            if (checkout === this.checkout) this.say(a.title,"info",text);
        } catch (error) { this.fail(error); }
        await this.poll();
    }
    private commitMenu(row: GraphRow, at: HTMLElement) {
        if (!this.status) return;
        // The menu of one of two compared commits is about both, in the order they were selected.
        const chosen = this.graph.chosen, commits = chosen.includes(row.sha) ? chosen : [row.sha];
        openMenu(this.root,at,[{text:"여기서 새 브랜치",run:() => this.createBranch(row.sha)},{text:"새 작업 사본에서 열기",run:() => this.addWorktree(row.sha)},...(row.sha === this.status.head ? [] : this.integrate(row.sha,short(row.sha))),
            {text:"커밋 ID 복사",run:() => void navigator.clipboard.writeText(row.sha).catch(() => this.say(row.sha))},...this.extra("commit",commits)]);
    }
    private branchMenu(at: HTMLElement) {
        const branches = this.refs?.branches.filter(b => !b.current).slice(0,12) ?? [];
        openMenu(this.root,at,[...(this.status?.head ? [{text:"새 브랜치",run:() => this.createBranch(this.status!.head)}] : []),...branches.map(b => ({text:"전환: " + b.name,run:() => this.switchTo(b)})),{text:"모든 브랜치 보기",run:() => { this.tab("refs"); this.filter.focus(); }}]);
    }
    private switchTo(b: Branch) { this.sheet({title:"브랜치 전환",action:"전환",request:() => ({kind:"switch",branch:b.ref})}); }
    private createBranch(from: string, name = "", track?: string, change = false) {
        const input = el("input",{value:name,"aria-label":"브랜치 이름"}), go = el("input",{type:"checkbox",checked:change});
        this.sheet({title:"새 브랜치",action:"만들기",request:() => input.value.trim() ? {kind:"branch-create",name:input.value.trim(),from,...(track ? {track} : {}),...(go.checked ? {switch:true} : {})} : undefined,
            fields:refresh => { input.oninput = go.onchange = refresh; return [el("label",{},"이름",input),el("label",{},go,"만든 뒤 전환")]; }});
    }
    private renameBranch(b: Branch) {
        const input = el("input",{value:b.name,"aria-label":"새 이름"});
        this.sheet({title:"브랜치 이름 변경",action:"변경",request:() => input.value.trim() && input.value.trim() !== b.name ? {kind:"branch-rename",branch:b.ref,name:input.value.trim()} : undefined,fields:refresh => { input.oninput = refresh; return [el("label",{},"이름",input)]; }});
    }
    private addWorktree(from: string, branch = "") {
        const input = el("input",{value:branch,placeholder:"비우면 브랜치 없이 커밋만 엽니다","aria-label":"브랜치 이름"});
        this.sheet({title:"새 작업 사본",action:"만들기",request:() => ({kind:"worktree-add",from,...(input.value.trim() ? {branch:input.value.trim()} : {detach:true})}),fields:refresh => { input.oninput = refresh; return [el("label",{},"브랜치",input)]; },
            done:outcome => { if (!outcome.note) this.say("작업 사본을 만들고 프로젝트에 연결했습니다. 저장소 목록에서 선택할 수 있습니다."); if (outcome.checkout) void this.loadRepositories(); void this.loadReferences(); }});
    }
    private merge(source: string, name: string, pull = false) {
        const how = el("select",{"aria-label":"방식"},...(pull ? [["ff-only","빨리 감기만"],["ff","병합"],["rebase","내 커밋을 위로 옮기기 (rebase)"]] : [["ff","가능하면 빨리 감기"],["no-ff","항상 병합 커밋 생성"],["ff-only","빨리 감기만"]]).map(([value,text]) => el("option",{value},text)));
        this.sheet({title:pull ? "Pull: " + name : "병합: " + name,action:pull ? "적용" : "병합",request:() => how.value === "rebase" ? {kind:"rebase",onto:source} : {kind:"merge",source,mode:how.value as "ff"},
            fields:refresh => { if (pull && this.status?.ahead) how.value = "ff"; how.onchange = refresh; return [el("label",{},"방식",how)]; }});
    }

    // Remotes -----------------------------------------------------------------
    private remoteOf() {
        const names = this.refs?.remoteNames ?? [], up = this.status?.upstream ?? "";
        const remote = [...names].sort((a,b) => b.length - a.length).find(n => up.startsWith(n + "/"));
        return {remote:remote ?? (names.includes("origin") ? "origin" : names[0]),target:remote ? up.slice(remote.length + 1) : this.status?.branch ?? ""};
    }
    private chooseFetch() {
        const names = this.refs?.remoteNames ?? [], all = async () => { for (const name of names) if (!await this.fetch(name)) return; this.say("모든 원격의 브랜치를 새로 읽었습니다: " + names.join(", ")); };
        if (names.length < 2) return void this.fetch();
        openMenu(this.root,this.fetchButton,[...names.map(name => ({text:name,run:() => void this.fetch(name)})),{text:"모든 원격",run:() => void all()}]);
    }
    private async fetch(remote = this.remoteOf().remote) {
        if (!remote) return false;
        this.say(remote + "에서 가져오는 중…");
        return this.direct({kind:"fetch",remote},{},`${remote}의 브랜치를 새로 읽었습니다.`);
    }
    /** Pull is what it does: first fetch, then a merge or rebase that is looked at before it runs. */
    private async pull() {
        const upstream = this.status!.upstream!, place = this.checkout;
        if (!await this.fetch() || place !== this.checkout) return;
        if (this.status?.behind === 0) return this.say("이미 최신입니다.");
        this.merge("refs/remotes/" + upstream,upstream,true);
    }
    private push() {
        const {remote,target} = this.remoteOf(), input = el("input",{value:target,"aria-label":"원격 브랜치 이름"}), follow = el("input",{type:"checkbox",checked:!this.status!.upstream});
        const where = el("select",{"aria-label":"원격"},...this.refs!.remoteNames.map(n => el("option",{value:n},n)));
        where.value = remote;
        this.sheet({title:"Push",action:"Push",request:() => input.value.trim() ? {kind:"push",remote:where.value,target:input.value.trim(),...(follow.checked ? {upstream:true} : {})} : undefined,
            fields:refresh => { input.oninput = where.onchange = refresh; return [el("label",{},"원격",where,input),el("label",{},follow,"이 원격 브랜치를 계속 사용")]; }});
    }

    // Recovery and recorded points --------------------------------------------
    private applyStash(sha: string) { this.sheet({title:"Stash 적용",action:"적용",request:() => ({kind:"stash-apply",stash:sha})}); }
    private stashItems(s: Stash): MenuItem[] {
        return [{text:"내용 보기",run:() => void this.locate(s.sha)},{text:"적용 (stash는 유지)",run:() => this.applyStash(s.sha)},
            {text:"삭제",danger:true,run:() => { this.sheet({title:"Stash 삭제",action:"삭제",danger:true,request:() => ({kind:"stash-drop",stash:s.sha}),done:() => this.say(`Stash를 삭제했습니다. Git이 정리하기 전까지 커밋 ${s.sha}에서 되살릴 수 있습니다.`,"info","",["내용 보기",() => void this.locate(s.sha)])}); }}];
    }
    private async showRecovery() {
        const mine = this.generation;
        try {
            const {entries} = await this.read<{entries: ReflogEntry[]}>("gitReflog");
            if (mine !== this.generation || this.mode !== "recovery") return;
            this.historyOther.replaceChildren(el("p",{class:"note"},"HEAD가 지나온 커밋입니다. 커밋한 내용만 되살릴 수 있고, 커밋하지 않은 파일은 복구할 수 없습니다. 오래된 기록은 Git이 정리합니다."),
                ...(this.refs?.stashes.length ? [el("strong",{},"Stash"),...this.refs.stashes.map(s => { const more = button("⋯",() => openMenu(this.root,more,this.stashItems(s)),{"aria-label":"Stash 메뉴"}); return el("div",{class:"git-line"},el("span",{class:"note"},time(s.at)),el("span",{},s.message),more); })] : []),
                el("strong",{},"삭제한 브랜치와 stash"),this.lostBox,el("strong",{},"이동 기록"),...entries.map(e => el("div",{class:"git-card"},el("div",{class:"git-line"},el("code",{},short(e.sha)),el("span",{},e.action),el("span",{class:"note"},time(e.at)),...(e.lost ? [el("span",{class:"warn"},"어느 브랜치에도 없음")] : [])),
                    el("div",{class:"git-line"},el("span",{},e.subject),button("새 브랜치로 되살리기",() => this.createBranch(e.sha)),button("내용 보기",() => void this.locate(e.sha))))));
        } catch (error) { if (mine === this.generation) this.fail(error); }
    }
    /** Deleted branches and removed working copies leave no trace in the list of moves. */
    private async findLost() {
        const mine = this.generation;
        this.lostBox.replaceChildren(el("p",{class:"note"},"저장소 전체를 찾는 중… 큰 저장소에서는 시간이 걸립니다."));
        try {
            const {entries,truncated} = await this.read<{entries: LostCommit[]; truncated: boolean}>("gitLost");
            if (mine !== this.generation) return;
            this.lostBox.replaceChildren(el("p",{class:"note"},entries.length ? "아무 데서도 이어지지 않는 마지막 커밋입니다." + (truncated ? " 최근 200개만 표시합니다." : "") : "찾은 커밋이 없습니다."),
                ...entries.map(e => el("div",{class:"git-card"},el("div",{class:"git-line"},el("code",{},short(e.sha)),el("span",{},e.subject),el("span",{class:"note"},`${e.author} · ${time(e.at)}`)),
                    el("div",{class:"git-line"},e.stash ? button("Stash로 적용",() => this.applyStash(e.sha)) : button("새 브랜치로 되살리기",() => this.createBranch(e.sha)),button("내용 보기",() => void this.locate(e.sha))))),this.lostButton());
        } catch (error) { if (mine === this.generation) { this.lostBox.replaceChildren(this.lostButton()); this.fail(error); } }
    }
    private lostButton() { return el("div",{class:"git-line"},button("찾기",() => void this.findLost())); }
    private recordPoint() {
        const {session} = this.scope;
        if (!session) return;
        const note = el("input",{placeholder:"메모 (선택)","aria-label":"메모"}), id = crypto.randomUUID();
        const close = () => box.remove(), box = el("div",{class:"git-sheet",role:"dialog","aria-label":"시점 기록"},el("form",{},el("h3",{},"이 대화의 Git 상태 기록"),
            el("p",{},"이 세션이 쓰는 폴더의 현재 커밋, 브랜치, 변경 여부와 서브모듈 커밋을 적어 둡니다."),el("p",{class:"warn"},"파일 내용은 저장하지 않습니다. 커밋하지 않은 변경은 이 기록으로 되돌릴 수 없습니다."),el("label",{},"메모",note),
            el("div",{class:"git-line end"},button("닫기",close),el("button",{type:"submit",class:"primary"},"기록"))));
        box.firstElementChild!.addEventListener("submit",e => {
            e.preventDefault(); close();
            this.tab("graph"); this.setMode("points");
            void this.app.request("gitPointAdd",{project:this.scope.project,session,requestId:id,note:note.value.trim()}).then(() => { this.say("Git 상태를 기록했습니다."); if (this.mode === "points") void this.showPoints(); },error => this.fail(error));
        });
        box.addEventListener("keydown",e => { e.stopPropagation(); if (e.key === "Escape") close(); });
        this.root.append(box); note.focus();
    }
    private async showPoints() {
        const mine = this.generation;
        try {
            const {points} = await this.read<{points: Point[]}>("gitPointList",this.scope.session ? {session:this.scope.session} : {},true);
            if (mine !== this.generation || this.mode !== "points") return;
            const names = {same:"",different:"부모 기록과 다름",missing:"초기화 안 됨",unreadable:"읽을 수 없음",skipped:"확인하지 않음"};
            this.historyOther.replaceChildren(el("p",{class:"note"},"기록한 시점의 커밋만 다시 볼 수 있습니다. 당시 커밋하지 않은 파일은 되돌릴 수 없습니다."),...(points.length ? [] : [el("p",{},"기록한 시점이 없습니다.")]),
                ...points.map(p => el("div",{class:"git-card"},el("div",{class:"git-line"},el("strong",{},time(p.at / 1000)),el("span",{},p.note),el("span",{class:"git-space"}),button("기록 삭제",() => void this.app.request("gitPointRemove",{project:this.scope.project,id:p.id}).then(() => this.showPoints(),e => this.fail(e)))),
                    ...p.states.map(s => el("div",{class:"git-line"},el("b",{},s.name),...(s.problem ? [el("span",{class:"bad"},"읽지 못함")] : [el("code",{},s.branch || "분리된 HEAD",": ",short(s.head) || "커밋 없음"),el("span",{class:"note"},s.changes ? `커밋하지 않은 파일 ${s.changes}${s.more ? "+" : ""}개 (복원 불가)` : "변경 없음"),
                        ...(s.head && s.checkout === this.checkout ? [button("이 커밋을 새 작업 사본에서 보기",() => this.addWorktree(s.head!))] : []),...s.submodules.slice(0,20).map(m => el("span",{class:"note"},`${m.path} ${short(m.actual ?? m.recorded)} ${names[m.state]}`))]))))));
        } catch (error) { if (mine === this.generation) this.fail(error); }
    }

    dirty() { return this.conflict.dirty || this.edits.size > 0 || [...this.drafts.values()].some(text => text.trim()); }
    dispose() {
        this.setVisible(false);
        this.generation++;
        this.stopEvents();
        this.root.removeEventListener("pointerenter",this.enter);
        for (const part of [this.refList,this.workList,this.fileList,this.graph,this.diff]) part.dispose();
        this.root.classList.remove("git-panel2");
        this.root.replaceChildren();
    }
}
export const mount: PanelModule["mount"] = (root,app,scope) => new GitPanel(root,app,scope);
