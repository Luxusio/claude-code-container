import type { LostCommit, ReflogEntry } from "../../src/git/domain/model";
import { badge, button, empty, h, iconButton, lateDrawing, loading, working } from "../ui";
import type { Git } from "./git";
import { short, when } from "./words";

function actionLabel(action: string) {
    let m: RegExpExecArray | null;
    if ((m = /^commit \(initial\):\s*(.*)$/i.exec(action))) return m[1] ? "첫 커밋: " + m[1] : "첫 커밋";
    if ((m = /^commit \(amend\):\s*(.*)$/i.exec(action))) return m[1] ? "커밋 수정: " + m[1] : "커밋 수정";
    if ((m = /^commit \(merge\):\s*(.*)$/i.exec(action))) return m[1] ? "병합 커밋: " + m[1] : "병합 커밋";
    if ((m = /^commit:\s*(.*)$/i.exec(action))) return m[1] ? "커밋: " + m[1] : "커밋";
    if ((m = /^checkout: moving from (.+?) to (.+)$/i.exec(action))) return `브랜치 이동: ${m[1]} → ${m[2]}`;
    if ((m = /^reset: moving to (.+)$/i.exec(action))) return "되돌리기: " + m[1];
    if ((m = /^merge\s+(.+)$/i.exec(action))) return "병합: " + m[1];
    if ((m = /^rebase(?:\s*\([^)]*\))?(?::|\s|$)\s*(.*)$/i.exec(action))) return m[1] ? "Rebase: " + m[1] : "Rebase";
    if ((m = /^pull(?:\s*:|\s+)(.*)$/i.exec(action))) return m[1] ? "Pull: " + m[1] : "Pull";
    if ((m = /^cherry-pick:\s*(.*)$/i.exec(action))) return m[1] ? "Cherry-pick: " + m[1] : "Cherry-pick";
    if ((m = /^revert:\s*(.*)$/i.exec(action))) return m[1] ? "Revert: " + m[1] : "Revert";
    if ((m = /^clone:\s*(.*)$/i.exec(action))) return m[1] ? "복제: " + m[1] : "복제";
    if ((m = /^branch:\s*(.*)$/i.exec(action))) return m[1] ? "브랜치: " + m[1] : "브랜치";
    return action;
}

/** Where HEAD has been, the stashes, and commits that nothing leads to any more. */
export class Recovery {
    private entries: ReflogEntry[] | undefined;
    private lostState: {kind: "idle"} | {kind: "finding"} | {kind: "found"; entries: LostCommit[]; truncated: boolean} = {kind:"idle"};
    private lostDue = false;
    private readonly list = h("div",{class:"git-pad"});
    private readonly lost = h("div",{class:"git-pad"});
    readonly root = h("div",{class:"git-scroll",ariaLabel:"복구",attrs:{role:"group"},hidden:true},this.list);
    private readonly drawing = lateDrawing(this.list,() => this.git.held(() => {
        if (this.lostDue) { this.lostDue = false; this.renderLost(); }
        this.redraw();
    }));
    constructor(private readonly git: Git) { this.reset(); }
    reset() {
        this.entries = undefined;
        this.lostState = {kind:"idle"};
        this.lostDue = false;
        this.list.replaceChildren();
        this.renderLost();
    }
    /** Nothing is shown and nothing is on its way. */
    get missing() { return !this.list.childElementCount; }
    private search() { return h("div",{class:"git-line"},button("찾기",() => this.find(),{data:{key:"find"}})); }
    private renderLost() {
        if (this.lostState.kind === "idle") return void this.lost.replaceChildren(this.search());
        if (this.lostState.kind === "finding") return void this.lost.replaceChildren(working("저장소 전체를 찾는 중입니다. 큰 저장소에서는 시간이 걸립니다."));
        const {entries,truncated} = this.lostState;
        const text = "아무 데서도 이어지지 않는 마지막 커밋입니다." + (truncated ? " 최근 200개만 표시합니다." : "");
        this.lost.replaceChildren(entries.length ? h("p",{class:"ui-quiet"},text) : empty("찾은 커밋이 없습니다."),
            ...entries.map(e => this.card("lost " + e.sha,e.sha,e.subject,[h("span",{class:"ui-quiet"},e.author + " · " + when(e.at))],e.stash)),this.search());
    }
    /** One commit and the ways back to it. `key`: its buttons are known by this when the list is drawn anew. */
    private card(key: string, sha: string, title: string, about: Node[], stash = false) {
        const {history,branchActions,stashes} = this.git;
        return h("div",{class:"git-card"},h("div",{class:"git-line"},h("code",{},short(sha)),h("span",{},title),...about),
            h("div",{class:"git-line"},stash ? button("Stash로 적용",() => stashes.apply(sha),{data:{key:"back " + key}}) : button("새 브랜치로 되살리기",() => branchActions.create(sha),{data:{key:"back " + key}}),
                button("내용 보기",() => history.locate(sha),{data:{key:"look " + key}})));
    }
    private stashes() {
        const stashes = this.git.folder.refs?.stashes ?? [];
        if (!stashes.length) return [];
        return [h("strong",{},"Stash"),...stashes.map(stash => {
            const more = iconButton("more","Stash 메뉴",() => this.git.menu(more,this.git.stashes.items(stash)),{data:{key:"stash " + stash.sha}});
            return h("div",{class:"git-line"},h("span",{class:"ui-quiet"},when(stash.at)),h("span",{},stash.message),more);
        })];
    }
    async load(repeat = false) {
        const waiting = loading();
        if (this.missing) this.list.append(waiting);
        await this.git.attempt("moves",async current => {
            const {entries} = await this.git.folder.read<{entries: ReflogEntry[]}>("gitReflog");
            if (!current()) return;
            this.entries = entries;
            if (this.list.contains(waiting)) this.drawing.now(); else this.draw();
        },{again:() => this.load(),repeat});
        waiting.remove();
    }
    /** The list of moves and the stashes are read apart from each other. */
    draw() { this.drawing.late(); }
    private redraw() {
        if (!this.entries) return;
        this.list.replaceChildren(
            h("p",{class:"ui-quiet"},"HEAD가 지나온 커밋입니다. 커밋한 내용만 되살릴 수 있고, 커밋하지 않은 파일은 복구할 수 없습니다. 오래된 기록은 Git이 정리합니다."),
            ...this.stashes(),h("strong",{},"삭제한 브랜치와 stash"),this.lost,h("strong",{},"이동 기록"),
            ...this.entries.map(e => {
                const label = actionLabel(e.action);
                return this.card(`${e.at} ${e.action} ${e.sha}`,e.sha,e.subject,[h("span",{class:"ui-quiet",...(label !== e.action ? {tip:e.action} : {})},label + " · " + when(e.at)),
                    ...(e.lost ? [badge("어느 브랜치에도 없음","wait")] : [])]);
            }));
    }
    /** Deleted branches and removed working copies leave no trace in the list of moves. */
    private async find() {
        const here = this.git.choices.now("folder");
        this.lostState = {kind:"finding"};
        this.git.held(() => this.renderLost());
        const found = await this.git.attempt("lost",async current => {
            const {entries,truncated} = await this.git.folder.read<{entries: LostCommit[]; truncated: boolean}>("gitLost");
            if (!current()) return;
            this.lostState = {kind:"found",entries,truncated};
            this.lostDue = true;
            this.drawing.late();
        },{again:() => this.find()});
        if (!found && here()) {
            this.lostState = {kind:"idle"};
            this.lostDue = true;
            this.drawing.late();
        }
    }
}
