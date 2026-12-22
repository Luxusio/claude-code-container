import type { Branch, Request, Worktree } from "../../src/git/domain/model";
import { checkbox, field, input, select, type MenuItem } from "../ui";
import type { Git } from "./git";

type MergeMode = "ff" | "no-ff" | "ff-only";
const pullWays = [{value:"ff-only",label:"빨리 감기만"},{value:"ff",label:"병합"},{value:"rebase",label:"내 커밋을 위로 옮기기 (rebase)"}];
const mergeWays = [{value:"ff",label:"가능하면 빨리 감기"},{value:"no-ff",label:"항상 병합 커밋 생성"},{value:"ff-only",label:"빨리 감기만"}];

/** What can be done with branches and working copies. Everything is shown before it runs. */
export class BranchActions {
    constructor(private readonly git: Git) {}
    switchTo(branch: Branch) { this.git.ask({title:"브랜치 전환",action:"전환",request:() => ({kind:"switch",branch:branch.ref})}); }
    /** `track`: the remote branch that the new one follows. */
    create(from: string, {name = "",track,change = false}: {name?: string; track?: string; change?: boolean} = {}) {
        let wanted = name, go = change;
        this.git.ask({
            title:"새 브랜치",
            action:"만들기",
            request:() => wanted.trim() ? {kind:"branch-create",name:wanted.trim(),from,...(track ? {track} : {}),...(go ? {switch:true} : {})} : undefined,
            fields:refresh => [
                field("이름",input({value:name,code:true,max:250,oninput(text) {
                    wanted = text;
                    refresh();
                }})).root,
                checkbox("만든 뒤 전환",{checked:change,onchange(checked) {
                    go = checked;
                    refresh();
                }}),
            ],
        });
    }
    rename(branch: Branch) {
        let wanted = branch.name;
        this.git.ask({
            title:"브랜치 이름 변경",
            action:"변경",
            request:() => wanted.trim() && wanted.trim() !== branch.name ? {kind:"branch-rename",branch:branch.ref,name:wanted.trim()} : undefined,
            fields:refresh => [field("새 이름",input({value:branch.name,code:true,max:250,oninput(text) {
                wanted = text;
                refresh();
            }})).root],
        });
    }
    remove(branch: Branch) {
        this.git.ask({
            title:"브랜치 삭제",
            action:"삭제",
            danger:true,
            request:() => ({kind:"branch-delete",branch:branch.ref}),
            done:({head = ""}) => this.git.message.say(`${branch.name} 브랜치를 삭제했습니다. 마지막 커밋은 ${head}입니다.`,
                {next:{label:"되살리기",run:() => this.create(head,{name:branch.name})}}),
        });
    }
    merge(source: string, name: string, pull = false) {
        const ahead = pull && !!this.git.folder.status?.ahead;
        const how = select(pull ? pullWays : mergeWays,{value:ahead ? "ff" : undefined});
        this.git.ask({
            title:pull ? "Pull: " + name : "병합: " + name,
            action:pull ? "적용" : "병합",
            request:(): Request => how.value === "rebase" ? {kind:"rebase",onto:source} : {kind:"merge",source,mode:how.value as MergeMode},
            fields:refresh => {
                how.addEventListener("change",refresh);
                return [field("방식",how).root];
            },
        });
    }
    /** The two ways to bring this branch and another commit together. */
    integrate(ref: string, name: string): MenuItem[] {
        const own = this.git.folder.status?.branch || "현재 커밋";
        return [{label:`${own}에 병합`,run:() => this.merge(ref,name)},
            {label:`${own}을(를) 이 위로 rebase`,run:() => this.git.ask({title:"Rebase",action:"Rebase",request:() => ({kind:"rebase",onto:ref})})}];
    }
    addWorktree(from: string, branch = "") {
        const {folder,message} = this.git;
        let wanted = branch;
        this.git.ask({
            title:"새 작업 사본",
            action:"만들기",
            request:() => ({kind:"worktree-add",from,...(wanted.trim() ? {branch:wanted.trim()} : {detach:true})}),
            fields:refresh => [field("브랜치",input({value:branch,code:true,max:250,oninput(text) {
                wanted = text;
                refresh();
            }}),{hint:"비우면 브랜치 없이 커밋만 엽니다."}).root],
            done:({checkout,note}) => {
                // A note says what a hook did to the copy, and is shown already.
                if (!note) message.say("작업 사본을 만들고 프로젝트에 연결했습니다. 저장소 목록에서 선택할 수 있습니다.");
                if (checkout) void folder.loadRepositories();
                void folder.loadReferences();
            },
        });
    }
    removeWorktree(tree: Worktree) {
        const {folder} = this.git;
        this.git.ask({title:"작업 사본 제거",action:"제거",danger:true,request:() => ({kind:"worktree-remove",worktree:tree.id}),done:() => {
            void folder.loadRepositories();
            void folder.loadReferences();
        }});
    }
    async lockWorktree({id,path,locked}: Worktree) {
        await this.git.run({kind:"worktree-lock",worktree:id,locked:locked === undefined},{worktree:path,locked:locked ?? "open"});
        await this.git.folder.loadReferences();
    }
    connectWorktree({id,path}: Worktree) { return this.git.run({kind:"worktree-connect",worktree:id},{worktree:path},"작업 사본을 연결했습니다."); }
}
