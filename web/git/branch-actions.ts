import { withParticle } from "../app/particle";
import type { Branch, Followed, RepositorySummary, Request, Status, Worktree } from "../../src/git/domain/model";
import { placeOfNext, steps } from "../app/errors";
import { checkbox, field, h, input, select, type MenuItem } from "../ui";
import type { Target } from "./folder";
import type { Git } from "./git";
import { toward } from "./words";
import type { SheetOptions } from "./sheet";

type MergeMode = "ff" | "no-ff" | "ff-only";
export const pullWays = [{value:"ff-only",label:"빨리 감기만"},{value:"ff",label:"병합"},{value:"rebase",label:"내 커밋을 위로 옮기기 (rebase)"}];
const mergeWays = [{value:"ff",label:"가능하면 빨리 감기"},{value:"no-ff",label:"항상 병합 커밋 생성"},{value:"ff-only",label:"빨리 감기만"}];

/** The remote branch was chosen for the branch of that time and belongs to no other. Tells why it cannot be used any more. */
export const otherBranch = ({branch}: Record<string,string>, {branch:old}: Status, undone: string, press: string) => branch === undefined || branch === old ? undefined
    : `그 사이 현재 브랜치가 ${old || "브랜치 없는 상태"}에서 ${toward(branch || "브랜치 없는 상태")} 바뀌어 ${undone} 않았습니다. 이 창을 닫고 ${press} 다시 누르세요.`;

/** What can be done with branches and working copies. Everything is shown before it runs. */
export class BranchActions {
    constructor(private readonly git: Git) {}
    /** `then`: what follows on the other branch. */
    switchTo(branch: Branch, then?: (target: Target) => unknown) {
        const target = this.git.folder.target();
        return this.git.ask({title:"브랜치 전환: " + branch.name,what:"브랜치 전환",target,action:"전환",quick:true,request:() => ({kind:"switch",branch:branch.ref}),done:() => { if (target) then?.(target); }});
    }
    /** Works on a remote branch: on the local one of that name, or on a new one that follows it. */
    follow(remote: Branch) {
        const {refs} = this.git.folder, at = refs?.remoteNames.filter(n => remote.name.startsWith(n + "/")).sort((a,b) => b.length - a.length)[0];
        const from = at ?? remote.name.split("/")[0], name = remote.name.slice(from.length + 1), other = from + "-" + name;
        const named = refs?.branches.find(b => b.name === name), elsewhere = named?.upstream && named.upstream !== remote.ref;
        // The name may belong to the work with another remote, for example in a fork.
        const own = elsewhere ? refs?.branches.find(b => b.name === other && b.upstream === remote.ref) : named;
        if (named && elsewhere && !own) return this.create(remote.sha,{name:other,follow:remote.ref,change:true,
            note:`이 컴퓨터의 ${name} 브랜치는 ${withParticle(named.upstream!.replace(/^refs\/(heads|remotes)\//,""),"을","를")} 따라갑니다. ${remote.name}에서 작업하려면 다른 이름으로 만드세요.`});
        if (own) return own.current ? this.git.message.say("이미 이 브랜치에서 작업 중입니다.") : this.switchTo(own);
        return this.git.ask({title:"로컬 브랜치로 만들어 전환",action:"만들기",quick:true,
            request:() => ({kind:"branch-create",name,from:remote.sha,track:remote.ref,switch:true})});
    }
    rebase(onto: string) { return this.git.ask({title:"Rebase",action:"Rebase",request:() => ({kind:"rebase",onto})}); }
    /** Takes over one commit, or its opposite. */
    pick(kind: "cherry-pick" | "revert", commit: string) {
        return this.git.ask({title:kind === "revert" ? "커밋 되돌리기 (revert)" : "커밋 가져오기 (cherry-pick)",action:kind === "revert" ? "되돌리기" : "가져오기",
            request:() => ({kind,commit})});
    }
    tag(from: string) {
        let wanted = "";
        return this.git.ask({title:"새 태그",about:from,action:"만들기",request:() => wanted.trim() ? {kind:"tag-create",name:wanted.trim(),from} : undefined,
            fields:refresh => [field("이름",input({code:true,max:250,oninput(text) {
                wanted = text;
                refresh();
            }})).root]});
    }
    /** `follow`: the remote branch that the new one follows. `restore`: what a deleted one followed. `note`: why the user is asked. */
    create(from: string, {name = "",follow,restore,change = false,note}: {name?: string; follow?: string; restore?: Followed; change?: boolean; note?: string} = {}) {
        let wanted = name, go = change;
        return this.git.ask({
            title:"새 브랜치",
            about:from,
            action:"만들기",
            request:() => wanted.trim() ? {kind:"branch-create",name:wanted.trim(),from,...(follow ? {follow} : {}),...(restore ? {restore} : {}),...(go ? {switch:true} : {})} : undefined,
            fields:refresh => [
                ...(note ? [h("p",{},note)] : []),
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
        return this.git.ask({
            title:"브랜치 이름 변경",
            about:branch.ref,
            action:"변경",
            request:() => wanted.trim() && wanted.trim() !== branch.name ? {kind:"branch-rename",branch:branch.ref,name:wanted.trim()} : undefined,
            fields:refresh => [field("새 이름",input({value:branch.name,code:true,max:250,oninput(text) {
                wanted = text;
                refresh();
            }})).root],
        });
    }
    remove(branch: Branch) {
        return this.git.ask({
            title:"브랜치 삭제",
            action:"삭제",
            danger:true,
            request:() => ({kind:"branch-delete",branch:branch.ref}),
            says:({head = "",upstream}) => ({text:`${branch.name} 브랜치를 삭제했습니다. 마지막 커밋은 ${head}입니다.`,
                next:{label:"되살리기",run:() => this.create(head,{name:branch.name,restore:upstream})}}),
        });
    }
    /** Brings the work of a copy into the folder that it came from. */
    bring(branch: string) {
        const {app,folder,message} = this.git, {project} = folder.scope, {checkout} = folder, here = this.git.choices.now("folder"), note = h("p",{hidden:true});
        // What this panel knows of the other folders is older than the copy, or than the work in it.
        void app.request<{repositories: RepositorySummary[]}>("gitRepositories",{project},folder.signal).then(({repositories}) => {
            if (!here()) return;
            // Another repository of the project can have a branch of the same name.
            const own = repositories.find(r => r.checkout === checkout)?.common;
            if (!own) return;
            const copy = repositories.find(r => r.branch === branch && r.common === own && r.checkout !== checkout);
            if (!copy?.changes) return;
            note.textContent = `${copy.name} 폴더에서 아직 커밋하지 않은 변경 ${copy.changes}개는 합쳐지지 않습니다. 함께 합치려면 그 폴더에서 먼저 커밋하세요.`;
            note.hidden = false;
        }).catch(() => undefined); // It is only a hint: a copy with such changes is not cleaned up.
        return this.merge("refs/heads/" + branch,branch,undefined,undefined,{
            note,
            says:() => ({text:`${branch} 브랜치를 합쳤습니다. 작업 사본이 더 필요 없으면 저장소 화면에서 정리하세요.`,
                next:{label:"저장소 열기",run() { message.clear(); app.open("repositories",{project}); }}}),
        });
    }
    /** `pull`: the state of the folder that this is a pull for. `way`: the user has chosen it already. */
    merge(source: string, name: string, pull?: Status, way?: string, {note,says,target}: {note?: Node; says?: SheetOptions["says"]; target?: Target} = {}) {
        const ahead = !!pull?.ahead;
        const how = select(pull ? pullWays : mergeWays,{value:way ?? (ahead ? "ff" : undefined)});
        const title = pull ? "Pull: " + name : "병합: " + name;
        return this.git.ask({
            // There is only one way as long as nothing was committed here.
            quick:!!pull && (!ahead || way !== undefined),
            target,
            before:pull,
            what:title,
            ...(pull ? {shown:{ids:{head:pull.head,branch:pull.branch}},over:({ids}) => otherBranch(ids,pull,"합치지","Pull을")} : {}),
            title,
            action:pull ? "적용" : "병합",
            request:(): Request => how.value === "rebase" ? {kind:"rebase",onto:source} : {kind:"merge",source,mode:how.value as MergeMode},
            fields:refresh => {
                how.addEventListener("change",refresh);
                return [...(note ? [note] : []),field("방식",how).root];
            },
            says,
        });
    }
    /** The two ways to bring this branch and another commit together. */
    integrate(ref: string, name: string): MenuItem[] {
        const own = this.git.folder.status?.branch || "현재 커밋";
        return [{label:`${own}에 병합`,run:() => this.merge(ref,name)},
            {label:`${withParticle(own,"을","를")} 이 위로 rebase`,run:() => this.rebase(ref)}];
    }
    addWorktree(from: string, branch = "") {
        const {folder} = this.git, target = folder.target();
        let wanted = branch;
        return this.git.ask({
            title:"새 작업 사본",
            target,
            about:from,
            action:"만들기",
            request:() => ({kind:"worktree-add",from,...(wanted.trim() ? {branch:wanted.trim()} : {detach:true})}),
            fields:refresh => [field("브랜치",input({value:branch,code:true,max:250,oninput(text) {
                wanted = text;
                refresh();
            }}),{hint:"비우면 브랜치 없이 커밋만 엽니다."}).root],
            says:() => ({text:"작업 사본을 만들고 프로젝트에 연결했습니다. 거기서 AI와 일하려면 새 스레드를 만들 때 ‘작업 사본’에서 고르세요."}),
            done:({checkout}) => {
                if (target && !folder.isAt(target)) return;
                if (checkout) void folder.loadRepositories();
                void folder.loadReferences();
            },
        });
    }
    removeWorktree(tree: Worktree) {
        const {folder,app} = this.git, target = folder.target();
        return this.git.ask({title:"작업 사본 제거",target,action:"제거",danger:true,request:() => ({kind:"worktree-remove",worktree:tree.id}),
            way(code) {
                const next = code === "environment-running" ? steps[code] : undefined;
                return typeof next === "object" ? {label:next.label,run:() => app.open(next.panel,placeOfNext(next,{project:tree.project ?? folder.scope.project,checkout:tree.checkout}))} : undefined;
            },
            done:() => {
                if (target && !folder.isAt(target)) return;
                void folder.loadRepositories();
                void folder.loadReferences();
            },
        });
    }
    async lockWorktree({id,path,locked}: Worktree) {
        const target = this.git.folder.target();
        await this.git.run({kind:"worktree-lock",worktree:id,locked:locked === undefined},{worktree:path,locked:locked ?? "open"},undefined,target);
        if (!target || this.git.folder.isAt(target)) await this.git.folder.loadReferences();
    }
    connectWorktree({id,path}: Worktree) { return this.git.run({kind:"worktree-connect",worktree:id},{worktree:path},"작업 사본을 연결했습니다."); }
}
