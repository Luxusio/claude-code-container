import type { CommitDetail, Preview, Row, Status } from "../../src/git/domain/model";
import { RequestError } from "../app/contract";
import { createTexts } from "../app/drafts";
import { button, checkbox, h, iconButton, setButton, textarea } from "../ui";
import { isPartial, isWork } from "./facts";
import type { Target } from "./folder";
import type { Git } from "./git";
import { short } from "./words";

const messageOf = ({subject,body}: Pick<CommitDetail,"subject" | "body">) => subject + (body ? "\n\n" + body : "");
const plain = (text: string) => text.replace(/\s+/g," ").trim();

/** What the empty box already says. */
const unwritten = {simple:"무엇을 바꿨는지 적으세요.",full:"커밋 메시지를 입력하세요."};
const saved = "저장을 취소했습니다. 바뀐 파일과 적은 내용은 그대로 있습니다.", kept = "저장을 취소했습니다. 바뀐 파일은 그대로 있습니다.";

/** The message, and the commit of what is staged. */
export class CommitBox {
    /** Messages that are not committed yet, by place. */
    private readonly drafts = createTexts("commit",(_,to) => { if (to === this.place) this.message.value = this.drafts.known(to) ?? ""; },
        // The last message is no text of the user, and later nobody would know that it was to be corrected.
        text => !!text.trim() && text !== this.filled);
    /** The folder that the message is for, or the project as long as nobody knows which of its folders is shown. */
    private place = "";
    /** A commit whose answer was lost. */
    private unanswered: {place: string; message: string; amend: boolean; head: string} | undefined;
    /** The last message as it was put into the box, which nobody has changed yet. */
    private filled = "";
    /** The commit that was the last one when the user wanted to correct it. */
    private amended = "";
    private readonly message = textarea({label:"커밋 메시지",placeholder:"커밋 메시지",oninput:text => {
        this.git.choices.change("draft");
        this.drafts.set(this.place,text);
        this.draw();
    }});
    private readonly amendLabel = checkbox("마지막 커밋 고치기",{onchange:() => void this.fillAmend()});
    private readonly amend = this.amendLabel.querySelector("input")!;
    private readonly commitButton = button("커밋",() => this.git.full ? this.commit() : this.save(),{kind:"main"});
    /** For who wants to read once more what goes in, and which programs start with it. */
    private readonly lookButton = iconButton("search","확인 후 커밋…",() => this.commit(true));
    readonly root = h("div",{class:"git-commit"},this.amendLabel,this.message,h("div",{class:"git-commit-run"},this.commitButton,this.lookButton));
    constructor(private readonly git: Git) {
        this.message.addEventListener("keydown",event => {
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.isComposing) return;
            event.preventDefault();
            this.commitButton.click();
        });
    }

    end() { this.drafts.end(); }
    get written() { return this.drafts.written(); }
    /** The message belongs to the folder that is shown. */
    private follow() {
        const {checkout,scope} = this.git.folder, project = "project " + scope.project, place = checkout ?? scope.checkout ?? project;
        if (place === this.place) return;
        // Typed before the folder of this project was known. A folder that was chosen since then is not the one it was meant for.
        if (this.place === project && !scope.checkout) this.drafts.move(project,place);
        const text = this.drafts.known(place) ?? "";
        this.place = place;
        // Written again, it would disturb somebody who is typing.
        if (this.message.value !== text) this.message.value = text;
        this.amend.checked = false;
        this.git.choices.change("draft");
    }
    draw() {
        this.follow();
        const {status,blocked} = this.git.folder;
        const {full} = this.git;
        this.amendLabel.hidden = !full || !status?.head || !!status.operation;
        // What nobody can see must not count.
        if (this.amend.checked && (!full || status) && this.amendLabel.hidden) this.untick();
        // Another commit is the last one now, and the message in the box is not about it.
        if (this.amend.checked && status && status.head !== this.amended && !this.git.folder.busy && !this.unanswered) {
            this.untick();
            this.git.message.say("그 사이 마지막 커밋이 바뀌어 ‘마지막 커밋 고치기’를 껐습니다. 지금의 마지막 커밋을 고치려면 다시 켜세요.",{kind:"state"});
        }
        this.lookButton.hidden = !full;
        this.git.held(() => { this.root.hidden = !full && !!status && !status.changes.length && !this.message.value.trim(); });
        this.message.placeholder = this.message.ariaLabel = full ? "커밋 메시지" : "무엇을 바꿨는지 적어 두세요";
        const missing = blocked ? "" : this.missing();
        // The empty box above says the same, and the button then says what it is for.
        const isOnlyEmpty = missing === unwritten.simple || missing === unwritten.full;
        setButton(this.commitButton,{label:isOnlyEmpty ? this.action() : missing || this.action(),blocked:blocked || missing});
        setButton(this.lookButton,{blocked:blocked || missing});
    }
    /** What the button does now. */
    private action() {
        const {status} = this.git.folder, staged = status?.changes.filter(r => r.layer === "staged").length;
        if (!this.git.full) return "변경 저장";
        if (this.amend.checked) return "마지막 커밋 고치기";
        if (status?.operation?.kind === "merge") return "병합 커밋";
        return staged && !isPartial(status) ? `파일 ${staged}개 커밋` : "커밋";
    }
    /** What a commit still needs. */
    private missing() {
        const status = this.git.folder.status!;
        if (!this.git.full) return status.conflicts || status.operation ? "Git 전체 보기에서 진행 중인 작업을 먼저 마치세요."
            : status.truncated ? "파일이 너무 많습니다. Git 전체 보기에서 저장하세요." : !status.changes.some(isWork) ? status.changes.length ? "업데이트 전인 서브모듈뿐이라 저장할 변경이 없습니다." : "저장할 변경이 없습니다."
            : this.message.value.trim() ? "" : unwritten.simple;
        const staged = isPartial(status) || status.changes.some(r => r.layer === "staged");
        if (status.conflicts) return "충돌을 먼저 해결하세요.";
        if (!staged && !this.amend.checked && status.operation?.kind !== "merge") return "스테이징한 변경이 없습니다.";
        return this.message.value.trim() ? "" : unwritten.full;
    }
    /** The box was changed. An empty message becomes the last one, unless the user goes on typing or changes the box again. */
    private async fillAmend() {
        const {folder} = this.git, choice = this.git.choices.change("draft");
        if (!this.amend.checked) this.dropFilled();
        this.filled = "";
        this.amended = folder.status?.head ?? "";
        this.draw();
        if (!this.amend.checked || this.message.value.trim() || !this.amended) return;
        await this.git.attempt("last message",async current => {
            const last = await this.detail(this.amended);
            if (!current()) return;
            this.message.value = messageOf(last);
            this.filled = this.message.value;
            this.drafts.save();
            this.draw();
        },{choice});
    }
    private untick() {
        this.amend.checked = false;
        this.dropFilled();
        this.git.choices.change("draft");
    }
    /** The last message was only there to be corrected. */
    private dropFilled() {
        if (this.filled && this.message.value === this.filled) {
            this.message.value = "";
            this.drafts.forget(this.place);
        }
        this.filled = "";
    }
    private detail(commit: string) { return this.git.folder.read<CommitDetail>("gitCommitDetail",{commit}); }
    /** Everything that is listed, for who does not choose with Git what goes in. */
    private async save() {
        const {folder} = this.git, target = folder.target(), asked = folder.status;
        if (!target || !asked) return;
        const place = this.place, message = this.message.value, paths = new Set(asked.changes.map(r => r.path));
        // A file that was changed a moment ago is not in the list yet, or stands there with what it was before.
        let current = await folder.hold(() => folder.now(target),target).catch(error => { this.git.failed(error,target,"변경 저장"); return undefined; });
        if (!current) return;
        const rest = current.changes.filter(r => r.layer !== "staged" && isWork(r) && paths.has(r.path));
        // A file that had a staged part before cannot get back the border between both.
        const before = new Set(asked.changes.filter(r => r.layer === "staged").map(r => r.path)), fresh = new Set(rest.map(r => r.path).filter(path => !before.has(path)));
        if (rest.length) {
            if (!await this.git.runAll([{request:{kind:"stage",files:rest.map(r => r.id)},seen:Object.fromEntries(rest.map(r => [r.id,r.seen]))}],{target,before:current})) return;
            const after = await folder.hold(() => folder.now(target),target).catch(async error => {
                if (fresh.size && !(error instanceof RequestError && error.code === "offline"))
                    await this.unstageMatching(r => r.layer === "staged" && fresh.has(r.path),target,false);
                this.git.failed(error,target,"변경 저장");
                return undefined;
            });
            if (!after) return;
            current = after;
        }
        const own = new Map(current.changes.filter(r => r.layer === "staged" && fresh.has(r.path)).map(r => [r.id,r.seen]));
        let unsure = false;
        // Something that was not in the list has to be read first.
        await this.commit(current.changes.some(r => r.layer === "staged" && !paths.has(r.path)),{
            asked,status:current,target,place,message,amend:false,full:false,
            ended:lost => unsure || lost ? undefined : this.unstage(own,target),
            onDone:() => { own.clear(); },
            onLost:() => { unsure = true; },
        });
    }
    /** Who does not see what is staged must not leave anything there. `own`: what was staged only for a save that did not happen. */
    private unstage(own: Map<string,string>, target: Target) {
        if (!own.size) return Promise.resolve();
        const putBack = new Map(own);
        own.clear();
        return this.unstageMatching(r => putBack.get(r.id) === r.seen,target,true);
    }
    private async unstageMatching(match: (row: Row) => boolean, target: Target, report: boolean) {
        const {folder} = this.git;
        await folder.hold(async () => {
            try {
                await folder.change("스테이징 해제",() => undefined,async (send,at) => {
                    try {
                        const fresh = await send<Status>("gitStatus",at);
                        const left = fresh.changes.filter(match);
                        if (!left.length || folder.locked(fresh)) return;
                        await folder.runStep({request:{kind:"unstage",files:left.map(r => r.id)},seen:Object.fromEntries(left.map(r => [r.id,r.seen]))},send,at);
                    } catch (error) { if (report) throw error; }
                },undefined,target);
            } catch (error) { if (report) this.git.failed(error,target,"스테이징 해제"); }
            await folder.poll(target);
        },target);
    }
    /** `ctx`: captured context when `save()` already staged files before committing. */
    private commit(look = false, ctx?: {asked: Status; status: Status; target: Target; place: string; message: string; amend: boolean; full: boolean; ended: (lost?: boolean) => unknown; onDone: () => void; onLost: () => void}) {
        const target = ctx?.target ?? this.git.folder.target(), status = ctx?.status ?? this.git.folder.status;
        if (!target || !status) return Promise.resolve();
        const {amended} = this, {head,branch} = ctx?.asked ?? status, place = ctx?.place ?? this.place, message = ctx?.message ?? this.message.value;
        const amend = ctx?.amend ?? this.amend.checked, full = ctx?.full ?? this.git.full;
        const staged = status.changes.filter(r => r.layer === "staged");
        const title = amend ? "마지막 커밋 고치기" : full ? "커밋" : "변경 저장";
        this.unanswered = undefined;
        return this.git.ask({
            // Not every file could be listed, so the user has not seen them all.
            quick:!look && !isPartial(status),
            target,
            before:status,
            what:title,
            ended:ctx?.ended,
            title,
            action:full ? "커밋" : "저장",
            ...(full ? {} : {says:() => ({text:"변경을 이 컴퓨터에 저장했습니다."
                + (status.unlisted ? ` 이름을 읽을 수 없는 파일 ${status.unlisted}개는 제외했습니다. 터미널에서 저장하세요.` : "")})}),
            request:() => ({kind:"commit",message,...(amend ? {amend} : {})}),
            shown:{ids:{index:status.index,head:amend ? amended : head,branch},...(isPartial(status) ? {} : {files:staged})},
            // The message is about that commit, and to replace another one would lose it.
            over:({ids}) => amend && ids.head !== undefined && ids.head !== amended
                ? "그 사이 마지막 커밋이 바뀌었습니다. 적은 메시지는 그 전 커밋에 대한 것이라 고치지 않습니다. 이 창을 닫고 ‘마지막 커밋 고치기’를 다시 켜세요." : undefined,
            done:() => { ctx?.onDone(); this.forget(place,message); },
            lost:() => {
                ctx?.onLost();
                this.unanswered = {place,message,amend,head:status.head};
                return this.recall();
            },
        });
    }
    /** Undoes the last commit. Its message comes back into the box, unless the user has begun with another one. */
    async takeBack(commit: string) {
        let words = "", isBack = true;
        const {place} = this, {folder,full} = this.git, target = folder.target();
        if (!target) return;
        const before = folder.status, own = (before?.changes.filter(r => r.layer === "staged").length ?? 0) > 0;
        const title = full ? "마지막 커밋 취소" : "마지막 저장 취소";
        const last = await folder.hold(() => folder.commitDetail(commit,target),target).catch(error => { this.git.failed(error,target,title); return undefined; });
        if (!last) return;
        words = messageOf(last);
        await this.git.ask({title,what:title,target,before,action:full ? "커밋 취소" : "저장 취소",quick:true,request:() => ({kind:"uncommit",commit}),
            says:() => {
                // The last message, put there to be corrected, makes room.
                const isHere = this.place === place, now = isHere ? this.filled && this.message.value === this.filled ? "" : this.message.value : this.drafts.known(place) ?? "";
                isBack = !now.trim() || plain(now) === plain(words);
                return {text:isBack ? full ? "커밋을 취소했습니다. 내용은 스테이징에, 메시지는 입력란에 그대로 있습니다." : saved
                    : full ? "커밋을 취소했습니다. 내용은 스테이징에 그대로 있습니다." : kept};
            },done:() => {
                const isHere = this.place === place;
                // It was about the commit that is gone now, and its message comes back below.
                if (isHere && this.amend.checked) this.untick();
                if (!isBack) {
                    const note = "취소한 커밋의 메시지입니다. 입력란에 쓰던 글이 있어 넣지 않았습니다. 필요하면 아래에서 복사하세요.";
                    if (this.git.folder.isShown(target)) this.git.message.giveBack(note,words);
                    else this.git.tell(target,title,note,{output:words,kind:"state"});
                }
                else if (!(isHere ? this.message.value : this.drafts.known(place) ?? "").trim()) {
                    this.drafts.set(place,words);
                    if (isHere) {
                        this.message.value = words;
                        this.git.choices.change("draft");
                        this.draw();
                    }
                }
                // Who does not see what is staged must not leave anything there. What was there before stays.
                if (!full && !own) void this.unstageUndone(target,commit);
            }});
    }
    /** Unstages files left behind by a simple-view uncommit, surviving folder switches and panel hides. */
    private async unstageUndone(target: Target, commit: string) {
        const {folder} = this.git;
        await folder.hold(async () => {
            try {
                await folder.change("스테이징 해제",() => undefined,async (send,at) => {
                    const fresh = await send<Status>("gitStatus",at), rows = fresh.changes.filter(r => r.layer === "staged");
                    if (!rows.length || fresh.head === commit || folder.locked(fresh)) return;
                    const fixed = rows.some(r => ["A","C","R"].includes(r.code))
                        ? new Set((await send<Preview>("gitPreview",{...at,request:{kind:"unstage",files:rows.map(r => r.id)}})).facts.ignored ?? [])
                        : new Set<string>();
                    const files = rows.filter(r => !fixed.has(r.path));
                    if (!files.length) return;
                    await folder.runStep({request:{kind:"unstage",files:files.map(r => r.id)},seen:Object.fromEntries(files.map(r => [r.id,r.seen]))},send,at);
                },undefined,target);
            } catch (error) { this.git.failed(error,target,"스테이징 해제"); }
            await folder.poll(target);
        },target);
    }
    private forget(place: string, message: string) {
        const isSent = (this.drafts.known(place) ?? message) === message;
        if (isSent) this.drafts.forget(place);
        if (this.place !== place) return;
        if (isSent) this.message.value = "";
        this.amend.checked = false;
        this.git.choices.change("draft");
        this.draw();
    }
    /** Looks whether the commit exists whose answer was lost. Its message would otherwise wait for a second one. */
    async recall() {
        const wanted = this.unanswered, head = this.git.folder.status?.head;
        if (!wanted || !head || wanted.place !== this.place || head === wanted.head) return false;
        const [now,old] = await Promise.all([this.detail(head),wanted.head ? this.detail(wanted.head) : undefined]);
        // Only now somebody knows. Another look may have been faster.
        if (this.unanswered !== wanted) return false;
        this.unanswered = undefined;
        const follows = now.parents[0] === (wanted.amend ? old?.parents[0] : old?.sha);
        if (!follows || plain(messageOf(now)) !== plain(wanted.message)) return false;
        this.forget(wanted.place,wanted.message);
        this.git.message.say("연결이 끊겼지만 커밋된 것을 확인했습니다: " + short(head));
        return true;
    }
}
