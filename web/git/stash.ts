import type { Row, Stash } from "../../src/git/domain/model";
import { checkbox, field, input, type MenuItem } from "../ui";
import type { Git } from "./git";
import { short } from "./words";

/** Putting changes aside and taking them back. */
export class Stashes {
    constructor(private readonly git: Git) {}
    create(rows: Row[] = this.git.changes.chosen) {
        const chosen = rows.filter(r => r.layer !== "conflict"), name = input({max:500});
        let fresh = chosen.some(r => r.layer === "untracked");
        return this.git.ask({
            title:chosen.length ? `선택한 파일 ${chosen.length}개 stash` : "변경을 stash에 넣기",
            action:"Stash",
            request:() => ({kind:"stash",message:name.value.trim(),untracked:fresh,...(chosen.length ? {files:chosen.map(r => r.id)} : {})}),
            fields:change => [field("설명",name).root,...(chosen.length ? [] : [checkbox("새 파일도 포함",{onchange(checked) {
                fresh = checked;
                change();
            }})])],
        });
    }
    /** Everything at once, with the new files. */
    save() {
        const {status} = this.git.folder, message = (status?.branch || "커밋 " + short(status?.head)) + "에서 작업 중";
        return this.git.ask({title:"변경을 stash에 넣기",action:"Stash",quick:true,request:() => ({kind:"stash",message,untracked:true}),
            says:() => ({text:"변경을 모두 stash에 넣었습니다. Pop을 누르면 다시 꺼냅니다."})});
    }
    /** Takes the newest one back into the files and out of the list. */
    pop(sha = this.git.folder.refs?.stashes[0]?.sha) {
        return this.git.ask({title:"Stash 꺼내기",action:"꺼내기",quick:true,request:() => sha ? {kind:"stash-apply",stash:sha,drop:true} : undefined});
    }
    apply(sha: string) { return this.git.ask({title:"Stash 적용",action:"적용",request:() => ({kind:"stash-apply",stash:sha})}); }
    private drop({sha}: Stash) {
        const look = {label:"내용 보기",run:() => this.git.history.locate(sha)};
        return this.git.ask({title:"Stash 삭제",action:"삭제",danger:true,request:() => ({kind:"stash-drop",stash:sha}),
            says:() => ({text:`Stash를 삭제했습니다. Git이 정리하기 전까지 커밋 ${sha}에서 되살릴 수 있습니다.`,next:look})});
    }
    items(stash: Stash): MenuItem[] {
        return [{label:"내용 보기",run:() => void this.git.history.locate(stash.sha)},
            {label:"꺼내기 (pop)",run:() => this.pop(stash.sha)},
            {label:"적용 (stash는 유지)",run:() => this.apply(stash.sha)},
            {label:"삭제",danger:true,run:() => this.drop(stash)}];
    }
}
