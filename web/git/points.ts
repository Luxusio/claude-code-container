import type { Point, PointState } from "../../src/git/domain/model";
import { createIntent } from "../app/change";
import { explain, wasTold } from "../app/errors";
import { button, empty, field, form, h, input, lateDrawing, loading, notice } from "../ui";
import { tinted } from "./facts";
import { maybeDone } from "./folder";
import type { Git } from "./git";
import { short, when } from "./words";

const submodules = {same:"",different:"부모 기록과 다름",missing:"초기화 안 됨",unreadable:"읽을 수 없음",skipped:"확인하지 않음"};

/** The state of Git at a moment of a conversation, recorded by the user. */
export class Points {
    private readonly list = h("div",{class:"git-pad"});
    readonly root = h("div",{class:"git-scroll",ariaLabel:"대화 시점",attrs:{role:"group"},hidden:true},this.list);
    private points: Point[] | undefined;
    private readonly drawing = lateDrawing(this.list,() => this.git.held(() => this.draw()));
    constructor(private readonly git: Git) {}
    private get place() { return this.git.folder.scope; }

    async record() {
        const {project,session} = this.place, {app,history,message} = this.git, here = this.git.choices.now("session");
        if (!session) return;
        const note = input({max:500}), recording = createIntent();
        let told = false;
        const recorded = await form({
            title:"이 대화의 Git 상태 기록",
            about:session,
            action:"기록",
            body:[h("p",{},"이 세션이 쓰는 폴더의 현재 커밋, 브랜치, 변경 여부와 서브모듈 커밋을 적어 둡니다."),
                tinted("warn","파일 내용은 저장하지 않습니다. 커밋하지 않은 변경은 이 기록으로 되돌릴 수 없습니다."),
                field("메모 (선택)",note).root],
            async submit() {
                ({told} = await app.change({about:"대화의 Git 상태",of:{project,session},done:() => "기록했습니다.",
                    run:send => recording.run(note.value.trim(),requestId => send("gitPointAdd",{project,session,requestId,note:note.value.trim()}))}));
            },
            failed(error) {
                const shown = explain(error);
                return shown && notice(shown);
            },
        });
        if (!recorded || told || !here()) return;
        this.git.showTab("graph");
        history.show("points");
        message.done("recorded");
        message.say("Git 상태를 기록했습니다.",{about:"recorded"});
    }
    reset() {
        this.points = undefined;
        this.list.replaceChildren();
    }
    /** Nothing is shown and nothing is on its way. */
    get missing() { return !this.list.childElementCount; }
    async load(repeat = false) {
        const {project,session} = this.place, waiting = loading();
        if (!project) return;
        if (this.missing) this.list.append(waiting);
        await this.git.attempt("points",async current => {
            const {points} = await this.git.folder.read<{points: Point[]}>("gitPointList",{project,checkout:undefined,...(session ? {session} : {})});
            if (!current()) return;
            this.points = points;
            if (this.list.contains(waiting)) this.drawing.now(); else this.drawing.late();
        },{again:() => this.load(),choice:this.git.choices.now("session"),repeat});
        waiting.remove();
    }
    private draw() {
        const {points} = this, {session} = this.place;
        if (!points) return;
        this.list.replaceChildren(
            h("p",{class:"ui-quiet"},"기록한 시점의 커밋만 다시 볼 수 있습니다. 당시 커밋하지 않은 파일은 되돌릴 수 없습니다."),
            ...(points.length ? points.map(p => this.card(p)) : [empty("기록한 시점이 없습니다.",
                session ? {action:{label:"지금 상태 기록",key:"record",run:() => this.record()}} : {})]));
    }
    private card(point: Point) {
        const {project} = point, about = "기록한 Git 상태 " + (point.note || when(point.at / 1000));
        const remove = async () => {
            const here = this.git.choices.now("session"), target = this.git.folder.target();
            try {
                await this.git.app.change({about,of:{project},shown:() => here() && this.git.folder.visible,done:() => "삭제했습니다.",run:send => send("gitPointRemove",{project,id:point.id})});
            } catch (error) {
                if (here()) this.git.failed(error,target,about);
                else if (!wasTold(error)) this.git.app.failed(error,{about:about + ":",scope:{project}});
                if (here() && maybeDone(error)) await this.load();
                return;
            }
            if (!here()) return;
            // It may have been about this one.
            this.git.message.done("recorded");
            await this.load();
        };
        return h("div",{class:"git-card"},h("div",{class:"git-line"},h("strong",{},when(point.at / 1000)),h("span",{},point.note),h("span",{class:"git-space"}),
            button("기록 삭제",remove,{kind:"quiet",data:{key:"remove " + point.id}})),...point.states.map(state => this.folder(state,point.id)));
    }
    private folder(state: PointState, point: string) {
        if (state.problem) return h("div",{class:"git-line"},h("b",{},state.name),h("span",{class:"bad"},"읽지 못함"));
        const {head} = state, changes = state.changes ? `커밋하지 않은 파일 ${state.changes}${state.more ? "+" : ""}개 (복원 불가)` : "변경 없음";
        return h("div",{class:"git-line"},h("b",{},state.name),h("code",{},`${state.branch || "분리된 HEAD"}: ${short(head) || "커밋 없음"}`),
            h("span",{class:"ui-quiet"},changes),
            head && state.checkout === this.git.folder.checkout && button("이 커밋을 새 작업 사본에서 보기",() => this.git.branchActions.addWorktree(head),{data:{key:`open ${point} ${state.checkout}`}}),
            ...state.submodules.slice(0,20).map(m => h("span",{class:"ui-quiet"},`${m.path} ${short(m.actual ?? m.recorded)} ${submodules[m.state]}`)));
    }
}
