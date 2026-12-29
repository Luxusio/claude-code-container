import type { LostCommit, ReflogEntry } from "../../src/git/domain/model";
import { badge, button, empty, h, iconButton, lateDrawing, loading, working } from "../ui";
import type { Git } from "./git";
import { short, when } from "./words";

/** Where HEAD has been, the stashes, and commits that nothing leads to any more. */
export class Recovery {
    private entries: ReflogEntry[] | undefined;
    private readonly list = h("div",{class:"git-pad"});
    private readonly lost = h("div",{class:"git-pad"});
    readonly root = h("div",{class:"git-scroll",ariaLabel:"복구",attrs:{role:"group"},hidden:true},this.list);
    private readonly drawing = lateDrawing(this.list,() => this.git.held(() => this.redraw()));
    constructor(private readonly git: Git) { this.reset(); }
    reset() {
        this.entries = undefined;
        this.list.replaceChildren();
        this.lost.replaceChildren(this.search());
    }
    /** Nothing is shown and nothing is on its way. */
    get missing() { return !this.list.childElementCount; }
    private search() { return h("div",{class:"git-line"},button("찾기",() => this.find(),{data:{key:"find"}})); }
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
            ...this.entries.map(e => this.card(`${e.at} ${e.action} ${e.sha}`,e.sha,e.subject,[h("span",{class:"ui-quiet"},e.action + " · " + when(e.at)),
                ...(e.lost ? [badge("어느 브랜치에도 없음","wait")] : [])])));
    }
    /** Deleted branches and removed working copies leave no trace in the list of moves. */
    private async find() {
        this.git.held(() => this.lost.replaceChildren(working("저장소 전체를 찾는 중입니다. 큰 저장소에서는 시간이 걸립니다.")));
        const found = await this.git.attempt("lost",async current => {
            const {entries,truncated} = await this.git.folder.read<{entries: LostCommit[]; truncated: boolean}>("gitLost");
            if (!current()) return;
            const text = "아무 데서도 이어지지 않는 마지막 커밋입니다." + (truncated ? " 최근 200개만 표시합니다." : "");
            this.lost.replaceChildren(entries.length ? h("p",{class:"ui-quiet"},text) : empty("찾은 커밋이 없습니다."),
                ...entries.map(e => this.card("lost " + e.sha,e.sha,e.subject,[h("span",{class:"ui-quiet"},e.author + " · " + when(e.at))],e.stash)),this.search());
        },{again:() => this.find()});
        if (!found) this.lost.replaceChildren(this.search());
    }
}
