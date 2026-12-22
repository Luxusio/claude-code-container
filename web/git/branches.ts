import type { Branch, Stash, Tag, Worktree } from "../../src/git/domain/model";
import { h, iconButton, input, type MenuItem } from "../ui";
import type { Git } from "./git";
import { VirtualList, wantsMenu } from "./list";
import { short, when } from "./words";

type Reference = {branch: Branch; remote: boolean} | {tag: Tag} | {tree: Worktree} | {stash: Stash};
type Item = {group: string; key: string; count: number} | Reference;

function track(text = "") {
    return text.replace("ahead ","↑").replace("behind ","↓").replace("gone","원격에 없음").replace(",","");
}
/** Name, what stands behind it, and everything as a hint. */
function words(item: Reference): [name: string, about: string, all: string] {
    if ("tag" in item) return [item.tag.name,"",item.tag.name];
    if ("stash" in item) return [item.stash.message,when(item.stash.at),item.stash.message];
    if ("tree" in item) {
        const w = item.tree, state = [w.main && "원본",w.missing && "폴더 없음",w.locked !== undefined && "잠김",w.sessions.length && `세션 ${w.sessions.length}`];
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
    private readonly closed = new Set(["remote","tag"]);
    private readonly filter = input({type:"search",label:"브랜치 찾기",placeholder:"브랜치 찾기",oninput:() => this.draw()});
    private readonly body = h("div",{tabIndex:0,attrs:{role:"listbox","aria-label":"브랜치와 작업 사본"},onkeydown:event => this.key(event)});
    private readonly list = new VirtualList(this.body,28,i => this.drawItem(i));
    readonly root = h("section",{class:"git-refs",ariaLabel:"브랜치"},h("div",{class:"git-head git-line"},this.filter),this.body);
    constructor(private readonly git: Git) {}
    find() { this.filter.focus(); }
    reset() {
        this.list.at = 0;
        this.draw();
    }
    draw() {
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
        this.list.reset(this.items.length);
    }
    private drawItem(i: number) {
        const item = this.items[i];
        if ("group" in item) {
            const open = !this.closed.has(item.key) || !!this.filter.value.trim();
            return h("div",{class:"git-group",attrs:{role:"option","aria-selected":"false","aria-expanded":String(open)},onclick:() => {
                this.list.at = i;
                this.toggle(item.key);
            }},h("span",{class:"name"},`${open ? "▾" : "▸"} ${item.group} ${item.count}`));
        }
        const [name,about,all] = words(item), more = iconButton("more","메뉴",event => {
            event.stopPropagation();
            this.menu(item,more);
        });
        more.classList.add("more");
        more.tabIndex = -1;
        return h("div",{title:all,attrs:{role:"option","aria-selected":"false"},onclick:() => {
            this.list.at = i;
            this.list.reset();
            if ("tree" in item) return this.menu(item,this.list.row(i) ?? more);
            void this.git.history.locate("branch" in item ? item.branch.sha : "tag" in item ? item.tag.sha : item.stash.sha);
        },oncontextmenu:event => {
            event.preventDefault();
            this.menu(item,more);
        }},h("span",{class:"name"},name),about && h("span",{class:"sub"},about),more);
    }
    private toggle(key: string) {
        if (!this.closed.delete(key)) this.closed.add(key);
        this.draw();
    }
    private key(event: KeyboardEvent) {
        if (event.target !== this.body) return;
        const next = this.list.target(event.key), {at} = this.list, item = this.items[at], line = this.list.row(at);
        if (next !== undefined) this.list.go(next);
        else if (item && "group" in item && event.key === "Enter") this.toggle(item.key);
        else if (item && line && !("group" in item) && (event.key === "Enter" || wantsMenu(event))) this.menu(item,line);
        else return;
        event.preventDefault();
    }
    private menu(item: Reference, at: HTMLElement) {
        if (!this.git.folder.status) return;
        this.git.menu(at,"branch" in item ? this.ofBranch(item.branch,item.remote) : "tag" in item ? this.ofTag(item.tag)
            : "stash" in item ? this.git.stashes.items(item.stash) : this.ofTree(item.tree));
    }
    private ofBranch(b: Branch, remote: boolean): MenuItem[] {
        const {branchActions:act,history} = this.git, items: MenuItem[] = [];
        if (remote) items.push({label:"로컬 브랜치로 만들어 전환",
            run:() => act.create(b.sha,{name:b.name.split("/").slice(1).join("/"),track:b.ref,change:true})});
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
        if (!checkout && !w.missing) items.push({label:"프로젝트에 연결",run:() => act.connectWorktree(w)});
        if (w.here) items.push(...this.git.extensions.items("checkout",[]));
        items.push({label:"새 작업 사본",run:() => act.addWorktree(folder.status!.head)});
        if (!w.main) items.push({label:w.locked === undefined ? "잠그기" : "잠금 풀기",run:() => act.lockWorktree(w)},
            {label:w.missing ? "등록 정리" : "제거",danger:true,run:() => act.removeWorktree(w)});
        return items;
    }
    dispose() { this.list.dispose(); }
}
