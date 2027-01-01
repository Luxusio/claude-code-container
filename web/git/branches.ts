import type { Branch, GraphRow, Stash, Tag, Worktree } from "../../src/git/domain/model";
import { button, h, icon, iconButton, input, type MenuItem } from "../ui";
import type { Git } from "./git";
import { VirtualList, wantsMenu } from "./list";
import { short, when } from "./words";
import "./icons";

export type Reference = {branch: Branch; remote: boolean} | {tag: Tag} | {tree: Worktree} | {stash: Stash};
const iconOf = (item: Reference) => "tag" in item ? "tag" : "stash" in item ? "stash" : "tree" in item ? "folder" : item.remote ? "cloud" : "git";
type Item = {group: string; key: string; count: number} | Reference;

const keyOf = (item: Item) => "group" in item ? "group " + item.key : "branch" in item ? item.branch.ref : "tag" in item ? item.tag.ref : "tree" in item ? "tree " + item.tree.id : "stash " + item.stash.sha;

function track(text = "") {
    return text.replace("ahead ","↑").replace("behind ","↓").replace("gone","원격에 없음").replace(",","");
}
/** Name, what stands behind it, and everything as a hint. */
function words(item: Reference): [name: string, about: string, all: string] {
    if ("tag" in item) return [item.tag.name,"",item.tag.name];
    if ("stash" in item) return [item.stash.message,when(item.stash.at),item.stash.message];
    if ("tree" in item) {
        const w = item.tree, state = [w.main && "원본",w.missing && "폴더 없음",w.elsewhere ? "다른 컴퓨터" : w.away && "드라이브 응답 없음",w.locked !== undefined && "잠김",w.sessions.length && `세션 ${w.sessions.length}`];
        return [(w.here ? "● " : "") + w.name,state.filter(Boolean).join(" "),
            w.path + "\n" + (w.branch?.replace("refs/heads/","") ?? "분리된 HEAD " + short(w.head))];
    }
    const b = item.branch, name = b.name + (b.alias ? " → " + b.alias : "");
    const all = [b.name,short(b.sha) + " " + b.subject,b.alias && b.alias + " 브랜치의 다른 이름",b.worktree];
    return [(b.current ? "● " : "") + name,track(b.track),all.filter(Boolean).join("\n")];
}

/** Branches, tags, stashes and working copies of the repository, with what can be done with each. */
export class Branches {
    private items: Item[] = [];
    private drawnBlocked = "";
    /** On the way to the history. */
    private leaving = 0;
    private readonly closed = new Set(["remote","tag"]);
    private readonly filter = input({type:"search",label:"브랜치 찾기",placeholder:"브랜치 찾기",oninput:() => { this.leave(); this.draw(); }});
    readonly body = h("div",{tabIndex:0,attrs:{role:"listbox","aria-label":"브랜치와 작업 사본"},onkeydown:event => this.key(event)});
    private readonly list = new VirtualList(this.body,28,i => this.drawItem(i));
    readonly root = h("section",{class:"git-refs",ariaLabel:"브랜치"},h("div",{class:"git-head git-line"},this.filter),this.body);
    constructor(private readonly git: Git) {
        this.filter.addEventListener("focus",() => this.leave());
    }
    focus() { this.filter.focus(); }
    /** The one that a label in the graph stands for. */
    find(kind: GraphRow["refs"][number]["kind"], name: string): Reference | undefined {
        const {refs} = this.git.folder;
        if (kind === "tag") {
            const tag = refs?.tags.find(t => t.name === name);
            return tag && {tag};
        }
        if (kind === "stash") {
            const stash = refs?.stashes.find(s => s.name === name);
            return stash && {stash};
        }
        const remote = kind === "remote", branch = refs?.[remote ? "remotes" : "branches"].find(b => b.name === name);
        return branch && {branch,remote};
    }
    /** Cancels any pending narrow-mode delayed jump to history. */
    leave() { clearTimeout(this.leaving); }
    /** What a double click does: work on this branch. */
    open(item: Reference) {
        this.leave();
        if (!("branch" in item) || item.branch.current) return;
        const {branchActions} = this.git;
        void (item.remote ? branchActions.follow(item.branch) : branchActions.switchTo(item.branch));
    }
    reset() {
        this.leave();
        this.list.home();
        this.draw();
    }
    syncBlocked() {
        if (this.git.folder.blocked !== this.drawnBlocked && this.items.length) this.draw();
    }
    draw() {
        if (this.list.late(() => this.draw())) return;
        this.drawnBlocked = this.git.folder.blocked;
        const {refs} = this.git.folder, wanted = this.filter.value.trim().toLowerCase(), has = (text: string) => text.toLowerCase().includes(wanted);
        const group = (title: string, key: string, rows: Reference[]): Item[] => {
            // There is always a working copy, and its menu is the way to another one.
            if (!rows.length && key !== "tree") return [];
            return [{group:title,key,count:rows.length},...(this.closed.has(key) && !wanted ? [] : rows)];
        };
        this.items = !refs ? [] : [
            ...group("작업 사본","tree",refs.worktrees.filter(w => has(w.path + (w.branch ?? ""))).map(tree => ({tree}))),
            ...group("로컬 브랜치","local",refs.branches.filter(b => has(b.name)).map(branch => ({branch,remote:false}))),
            ...group("원격 브랜치","remote",refs.remotes.filter(b => has(b.name)).map(branch => ({branch,remote:true}))),
            ...group("태그","tag",refs.tags.filter(t => has(t.name)).map(tag => ({tag}))),
            ...group("Stash","stash",refs.stashes.filter(s => has(s.message)).map(stash => ({stash}))),
        ];
        this.list.keep(this.items.map(keyOf));
        this.list.reset(this.items.length);
    }
    private drawItem(i: number) {
        const item = this.items[i];
        if ("group" in item) {
            const open = !this.closed.has(item.key) || !!this.filter.value.trim();
            return h("div",{class:"git-group",attrs:{role:"option","aria-selected":"false","aria-label":`${item.group} ${item.count}, ${open ? "펼쳐짐" : "접힘"}`},onclick:() => {
                this.list.at = i;
                this.toggle(item.key);
            }},icon(open ? "open" : "closed"),h("span",{class:"name"},`${item.group} ${item.count}`));
        }
        const [name,about,all] = words(item), more = iconButton("more","메뉴",event => {
            event.stopPropagation();
            this.menu(item,more);
        });
        more.classList.add("more");
        more.tabIndex = -1;
        const branch = "branch" in item && item, change = branch && !branch.branch.current && button("전환",event => {
            event.stopPropagation();
            this.open(item);
        },{blocked:this.git.folder.blocked});
        if (change) {
            change.classList.add("more","git-switch");
            change.tabIndex = -1;
        }
        const line = h("div",{tip:all + (change ? "\n더블클릭하면 전환합니다. 다른 브랜치에 끌어다 놓으면 합칠 수 있습니다." : ""),
            class:branch && branch.branch.current ? "now" : "",attrs:{role:"option","aria-selected":"false"},onclick:event => {
            clearTimeout(this.leaving);
            // The list was drawn anew after the first of the two clicks.
            if (event.detail > 1) return this.open(item);
            this.list.at = i;
            this.list.reset();
            if ("tree" in item) return this.menu(item,this.list.row(i) ?? more);
            const go = () => void this.git.history.locate("branch" in item ? item.branch.sha : "tag" in item ? item.tag.sha : item.stash.sha);
            // Behind tabs the history takes the place of this list, so a second click has to be waited for.
            if (branch && this.git.narrow) {
                const here = this.git.choices.now("folder");
                this.leaving = window.setTimeout(() => {
                    if (here() && this.git.folder.visible && this.git.main.dataset.tab === "refs") go();
                },250);
            } else go();
        },oncontextmenu:event => {
            event.preventDefault();
            this.menu(item,more);
        }},icon(iconOf(item)),h("span",{class:"name"},name),about && h("span",{class:"sub"},about),change,more);
        if (branch) this.git.drag.join(line,() => item);
        return line;
    }
    private toggle(key: string) {
        this.leave();
        if (!this.closed.delete(key)) this.closed.add(key);
        this.draw();
    }
    private key(event: KeyboardEvent) {
        if (event.target !== this.body) return;
        const next = this.list.target(event.key), at = this.list.current ?? -1, item: Item | undefined = this.items[at], line = this.list.row(at);
        if (next !== undefined) { this.leave(); this.list.go(next); }
        else if (item && "group" in item && event.key === "Enter") this.toggle(item.key);
        else if (item && line && !("group" in item) && (event.key === "Enter" || wantsMenu(event))) this.menu(item,line);
        else return;
        event.preventDefault();
    }
    menu(item: Reference, at: HTMLElement) {
        this.leave();
        if (!this.git.folder.status) return;
        this.git.menu(at,"branch" in item ? this.ofBranch(item.branch,item.remote) : "tag" in item ? this.ofTag(item.tag)
            : "stash" in item ? this.git.stashes.items(item.stash) : this.ofTree(item.tree));
    }
    private ofBranch(b: Branch, remote: boolean): MenuItem[] {
        const {branchActions:act,history} = this.git, items: MenuItem[] = [];
        if (remote) items.push({label:"로컬 브랜치로 만들어 전환",
            run:() => act.follow(b)});
        else if (!b.current) items.push({label:"이 브랜치로 전환",run:() => act.switchTo(b)});
        if (!b.current) items.push(...act.integrate(b.ref,b.name));
        items.push({label:"여기서 새 브랜치",run:() => act.create(b.sha)});
        if (!remote && !b.current) items.push({label:"새 작업 사본에서 열기",run:() => act.addWorktree(b.sha,b.name)});
        items.push({label:"그래프에서 보기",run:() => void history.locate(b.sha)});
        if (!remote) items.push({label:"이름 변경",run:() => act.rename(b)});
        if (!remote && !b.current) items.push({label:"삭제",danger:true,run:() => act.remove(b)});
        return items;
    }
    private ofTag({sha}: Tag): MenuItem[] {
        const {branchActions:act,history} = this.git;
        return [{label:"그래프에서 보기",run:() => void history.locate(sha)},{label:"여기서 새 브랜치",run:() => act.create(sha)},
            {label:"새 작업 사본에서 열기",run:() => act.addWorktree(sha)}];
    }
    private ofTree(w: Worktree): MenuItem[] {
        const {app,folder,branchActions:act} = this.git, {checkout} = w;
        const items: MenuItem[] = w.sessions.map(s => ({label:"세션 열기: " + s.title,run:() => app.select({project:s.project,checkout,session:s.id})}));
        if (!w.here && checkout && w.project === folder.scope.project) items.push({label:"이 사본 보기",run:() => this.git.openFolder(checkout)});
        if (!checkout && !w.missing && !w.away) items.push({label:"프로젝트에 연결",run:() => act.connectWorktree(w)});
        if (w.here) items.push(...this.git.plugins.items("checkout",[]));
        const head = folder.status?.head;
        items.push({label:"새 작업 사본",...(head ? {} : {blocked:"커밋이 아직 없습니다."}),run:() => head ? act.addWorktree(head) : undefined});
        if (!w.main) items.push({label:w.locked === undefined ? "잠그기" : "잠금 풀기",run:() => act.lockWorktree(w)},
            {label:w.missing ? "등록 정리" : "제거",danger:true,run:() => act.removeWorktree(w)});
        return items;
    }
    dispose() {
        this.leave();
        this.list.dispose();
    }
}
