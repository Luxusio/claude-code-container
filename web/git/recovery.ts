import type { LostCommit, ReflogEntry } from "../../src/git/domain/model";
import { badge, button, empty, h, iconButton, loading } from "../ui";
import type { Git } from "./git";
import { short, when } from "./words";

/** Where HEAD has been, the stashes, and commits that nothing leads to any more. */
export class Recovery {
    private entries: ReflogEntry[] | undefined;
    private readonly list = h("div",{class:"git-pad"});
    private readonly lost = h("div",{class:"git-pad"});
    readonly root = h("div",{class:"git-scroll",hidden:true},this.list);
    constructor(private readonly git: Git) { this.reset(); }
    reset() {
        this.entries = undefined;
        this.list.replaceChildren();
        this.lost.replaceChildren(this.search());
    }
    /** Nothing is shown and nothing is on its way. */
    get missing() { return !this.list.childElementCount; }
    private search() { return h("div",{class:"git-line"},button("찾기",() => this.find())); }
    /** One commit and the ways back to it. */
    private card(sha: string, title: string, about: Node[], stash = false) {
        const {history,branchActions,stashes} = this.git;
        return h("div",{class:"git-card"},h("div",{class:"git-line"},h("code",{},short(sha)),h("span",{},title),...about),
            h("div",{class:"git-line"},stash ? button("Stash로 적용",() => stashes.apply(sha)) : button("새 브랜치로 되살리기",() => branchActions.create(sha)),
                button("내용 보기",() => history.locate(sha))));
    }
    private stashes() {
        const stashes = this.git.folder.refs?.stashes ?? [];
        if (!stashes.length) return [];
        return [h("strong",{},"Stash"),...stashes.map(stash => {
            const more = iconButton("more","Stash 메뉴",() => this.git.menu(more,this.git.stashes.items(stash)));
            return h("div",{class:"git-line"},h("span",{class:"ui-quiet"},when(stash.at)),h("span",{},stash.message),more);
        })];
    }
    async load(repeat = false) {
        const here = this.git.folder.here(), waiting = loading();
        if (this.missing) this.list.append(waiting);
        await this.git.attempt("moves",async () => {
            const {entries} = await this.git.folder.read<{entries: ReflogEntry[]}>("gitReflog");
            if (!here()) return;
            this.entries = entries;
            this.draw();
        },{again:() => this.load(),repeat});
        waiting.remove();
    }
    /** The list of moves and the stashes are read apart from each other. */
    draw() {
        if (!this.entries) return;
        this.list.replaceChildren(
            h("p",{class:"ui-quiet"},"HEAD가 지나온 커밋입니다. 커밋한 내용만 되살릴 수 있고, 커밋하지 않은 파일은 복구할 수 없습니다. 오래된 기록은 Git이 정리합니다."),
            ...this.stashes(),h("strong",{},"삭제한 브랜치와 stash"),this.lost,h("strong",{},"이동 기록"),
            ...this.entries.map(e => this.card(e.sha,e.subject,[h("span",{class:"ui-quiet"},e.action + " · " + when(e.at)),
                ...(e.lost ? [badge("어느 브랜치에도 없음","wait")] : [])])));
    }
    /** Deleted branches and removed working copies leave no trace in the list of moves. */
    private async find() {
        const here = this.git.folder.here();
        this.lost.replaceChildren(loading("저장소 전체를 찾는 중입니다. 큰 저장소에서는 시간이 걸립니다."));
        const found = await this.git.attempt("lost",async () => {
            const {entries,truncated} = await this.git.folder.read<{entries: LostCommit[]; truncated: boolean}>("gitLost");
            if (!here()) return;
            const text = "아무 데서도 이어지지 않는 마지막 커밋입니다." + (truncated ? " 최근 200개만 표시합니다." : "");
            this.lost.replaceChildren(entries.length ? h("p",{class:"ui-quiet"},text) : empty("찾은 커밋이 없습니다."),
                ...entries.map(e => this.card(e.sha,e.subject,[h("span",{class:"ui-quiet"},e.author + " · " + when(e.at))],e.stash)),this.search());
        },{again:() => this.find()});
        if (!found && here()) this.lost.replaceChildren(this.search());
    }
}
