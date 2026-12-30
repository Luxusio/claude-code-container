import type { Operation as Running, Request, Status } from "../../src/git/domain/model";
import { button, h, lateDrawing } from "../ui";
import type { Target } from "./folder";
import type { Git } from "./git";
import { joined, operations, short } from "./words";

/** Where a merge, rebase or series of commits stands. */
function progress(o: Running) {
    const next = !o.waiting ? "" : o.unsure ? "적용했는지 확인할 수 없는 커밋" : o.current ? "다음 커밋" : "남은 커밋 없음";
    return joined(o.branch,o.kind === "rebase" ? "→ " + short(o.other) + " 위로" : o.other && "← " + short(o.other),o.steps ? `${o.step}/${o.steps}` : "",next,
        o.current && `${short(o.current.sha)} ${o.current.subject}`);
}
/** The line for what is unfinished in the folder: an operation, conflicts, a Git that still works, or commands that nobody allowed yet. */
export class Operation {
    readonly root = h("div",{class:"git-op git-line",hidden:true});
    private readonly drawing = lateDrawing(this.root,() => this.git.held(() => this.redraw()));
    constructor(private readonly git: Git) {}
    /** Comes with every new state of the folder, so also while the user presses one of the buttons. */
    draw() { this.drawing.late(); }
    private redraw() {
        const {status} = this.git.folder, o = status?.operation;
        this.root.hidden = !o && !status?.conflicts && !status?.running && !status?.untrusted && !status?.kept;
        if (!status || this.root.hidden) return;
        if (status.untrusted) return this.show("확인 필요",
            "이 저장소의 설정이나 훅이 이 컴퓨터에서 명령을 실행하거나 Git이 연결하는 곳과 방식을 바꾸려고 합니다. "
                + "허용하기 전에는 보기만 할 수 있고, 변경 표시가 실제와 다를 수 있습니다.",
            [button("내용 보기…",() => void this.askTrust(),{data:{key:"trust"}})]);
        // Going on or back while Git still works would start a second one on the same files.
        if (status.running) return this.show("Git 실행 중",
            (o ? operations[o.kind] + " 작업이" : "이 폴더의 Git 작업이") + " 아직 끝나지 않았습니다. 훅이 있으면 시간이 걸릴 수 있습니다. 끝나면 자동으로 다시 표시합니다.");
        const {kept} = status;
        if (kept && !o && !status.conflicts) {
            if (!this.git.full) return this.show("적용하지 않은 결과",
                "CCC가 꺼진 동안 저장소가 바뀌어서 이전 작업 결과를 적용하지 않았습니다.",
                [button("Git 전체 보기에서 확인",() => this.git.showFull(true),{data:{key:"full"}}),
                    button("알림 지우기",() => void this.forget(kept.id),{data:{key:"forget " + kept.id}})]);
            return this.show("적용하지 않은 결과",
                "CCC가 꺼진 동안 저장소가 바뀌어서 Git이 하던 작업의 결과를 적용하지 않았습니다. "
                    + (kept.commit ? "그때 만든 커밋: " + kept.commit.slice(0,8) : "그때 만든 커밋이 필요하면 터미널에서 git reflog로 찾으세요."),
                [...(kept.commit ? [button("브랜치로 남기기…",() => this.git.branchActions.create(kept.commit!),{data:{key:"keep " + kept.id}})] : []),button("알림 지우기",() => void this.forget(kept.id),{data:{key:"forget " + kept.id}})]);
        }
        const conflicts = status.conflicts ? `충돌 ${status.conflicts}개` : "충돌 없음";
        if (!this.git.full) return this.show(status.conflicts ? "합치지 못한 파일 " + status.conflicts + "개" : "진행 중인 작업",
            status.conflicts ? "같은 곳이 서로 다르게 바뀌었습니다. 어느 쪽을 남길지 골라야 합니다." : "변경을 합치는 작업이 끝나지 않았습니다.",
            [button("Git 전체 보기에서 해결",() => this.git.showFull(true),{data:{key:"full"}})]);
        if (!o) return this.show("충돌",conflicts);
        this.show(operations[o.kind] + " 진행 중",joined(progress(o),conflicts),[
            button("계속",() => this.step(o.kind,"continue","계속"),{blocked:status.conflicts ? "충돌을 먼저 해결하세요." : "",data:{key:"continue"}}),
            ...(o.kind === "merge" ? [] : [button("건너뛰기",() => this.step(o.kind,"skip","건너뛰기"),{data:{key:"skip"}})]),
            button("중단",() => this.step(o.kind,"abort","중단"),{data:{key:"abort"}}),
        ]);
    }
    private show(title: string, text: string, actions: Node[] = []) { this.root.replaceChildren(h("b",{},title),h("span",{},text),...actions); }
    private step(expected: Running["kind"], kind: "continue" | "skip" | "abort", action: string) {
        const status = this.git.folder.status, operation = status?.operation;
        if (!status || !operation || operation.kind !== expected || status.running || status.untrusted || (kind === "continue" && status.conflicts)) return;
        const {index,head} = status;
        return this.git.ask({title:operations[operation.kind] + " " + action,action,danger:kind !== "continue",request:() => ({kind}),shown:{ids:{index,head}}});
    }
    private async forget(id: string) {
        const {folder} = this.git, target = folder.target();
        if (!target) return;
        try { await folder.change("알림",() => "알림을 지웠습니다.",(send,at) => send("gitKeptForget",{...at,id}),undefined,target); }
        catch (error) { this.git.failed(error,target,"알림"); }
        await folder.poll(target);
    }
    private async askTrust() {
        const {folder} = this.git, target = folder.target(), wanted = folder.status?.untrusted;
        if (!target || !wanted) return;
        try { await this.trust(wanted,undefined,target); }
        catch (error) { this.git.failed(error,target,"허용"); }
        await folder.poll(target);
    }
    /** `request`: only that one asks for it. */
    async trust(wanted: NonNullable<Status["untrusted"]>, request?: Request, target?: Target) {
        const {app,folder} = this.git, at = target ?? folder.target(), here = this.git.choices.now("folder");
        if (!at) return;
        const has = (start: string) => wanted.commands.some(command => command.startsWith(start));
        const text = "컨테이너나 다른 프로그램이 이 저장소에 적었을 수 있는 내용입니다. 직접 만든 것이 맞을 때만 허용하세요. 내용이 바뀌면 다시 묻습니다.\n\n"
            + (has("링크 ") ? "링크: 허용하면 Git이 화살표가 가리키는 곳의 파일을 바꿉니다.\n" : "")
            + (has("rebase가 ") ? "rebase 명령: 계속하면 남은 커밋 사이에 이 컴퓨터에서 실행됩니다.\n" : "")
            + (has("훅 ") ? "훅: 커밋, 브랜치 전환, push 같은 작업 때 이 컴퓨터에서 실행됩니다. 훅은 프로젝트의 다른 파일도 실행할 수 있고, 그 파일이 바뀔 때는 다시 묻지 않습니다.\n"
                + "이 프로젝트의 컨테이너가 켜져 있으면 그 안의 프로그램이 훅이나 훅 옆의 파일을 실행 직전에 바꿀 수 있습니다.\n" : "")
            + (wanted.commands.some(command => /^[^\n]* = /.test(command)) ? "설정: 명령은 파일을 읽거나 커밋, fetch, push할 때 이 컴퓨터에서 실행됩니다. 프록시, 주소, 인증서, 로그인 설정은 fetch와 push에 쓰이고, "
                + "Git 로그인이 다른 서버로 전달될 수 있습니다. •••는 숨긴 로그인 정보입니다.\n" : "")
            + "\n" + wanted.commands.join("\n");
        if (!await app.confirm({title:"이 컴퓨터에서 허용할 내용",text,action:"허용",danger:true}) || !here()) return;
        await folder.change("허용",() => "허용했습니다.",(send,place) => send("gitTrust",{...place,id:wanted.id,...(request ? {request} : {})}),undefined,at);
    }
}
