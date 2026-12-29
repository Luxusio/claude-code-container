import type { Row, Stash, Status } from "../../src/git/domain/model";
import { RequestError } from "../app/contract";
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
    /** Takes the changes of these files back, for who does not know a stash: they lie in one, so this can be undone. */
    async takeBack(files: Row[]) {
        const {git} = this, {folder} = git, target = folder.target();
        if (!target) return;
        const full = git.full, paths = new Set(files.map(r => r.path)), what = "변경 되돌리기";
        // Every part of these files as the user saw it, also one that is not taken back.
        const of = (status: Status) => status.changes.filter(r => paths.has(r.path));
        const seen = new Map([...(folder.status ? of(folder.status) : []),...files].map(r => [r.id,r.seen]));
        // An agent can have written or staged something since the list was drawn.
        let status = await folder.hold(() => folder.now(target),target).catch(error => { git.failed(error,target,what); return undefined; });
        if (!status) return;
        if (!status.head) return git.tell(target,what,full ? "아직 커밋이 없어 되돌릴 이전 내용이 없습니다. 첫 커밋을 만든 뒤부터 되돌릴 수 있습니다."
            : "아직 저장한 적이 없어 되돌릴 이전 내용이 없습니다. ‘변경 저장’을 한 번 누른 뒤부터 되돌릴 수 있습니다.");
        if (of(status).some(r => seen.get(r.id) !== r.seen)) return git.tell(target,what,"방금 파일이 또 바뀌었습니다. 내용을 확인하고 다시 누르세요.");
        const all = status.changes, staged = all.filter(r => r.layer === "staged"), others = staged.filter(r => !paths.has(r.path));
        /** What had to leave the stage only for this, as it is since then. */
        let away = new Map<string,string>();
        // Git would put these aside as well. A file with two parts would lose the border between them, and one that Git ignores its place in the list,
        // so there Git says why it stops.
        const free = !others.some(r => all.some(other => other.path === r.path && other !== r));
        const fixed = free && await folder.hold(() => folder.onlyStaged(others,target),target).catch(error => { git.failed(error,target,what); return undefined; });
        if (fixed === undefined) return;
        const restore = async (match: (row: Row) => boolean, report: boolean) => {
            await folder.hold(async () => {
                try {
                    await folder.change("스테이징 복구",restored => restored ? "다른 파일을 다시 스테이징했습니다." : undefined,async (send,at) => {
                        try {
                            const fresh = await send<Status>("gitStatus",at);
                            const back = fresh.changes.filter(match);
                            if (!back.length || folder.locked(fresh)) return false;
                            await folder.runStep({request:{kind:"stage",files:back.map(r => r.id)},seen:Object.fromEntries(back.map(r => [r.id,r.seen]))},send,at);
                            return true;
                        } catch (error) { if (report) throw error; return false; }
                    },undefined,target);
                } catch (error) { if (report) git.failed(error,target,"스테이징 복구"); }
                await folder.poll(target);
            },target);
        };
        if (others.length && fixed && !fixed.size) {
            if (!await git.runAll([{request:{kind:"unstage",files:others.map(r => r.id)},seen:Object.fromEntries(others.map(r => [r.id,r.seen]))}],{target,before:status})) return;
            const names = new Set(others.flatMap(r => r.from ? [r.path,r.from] : [r.path]));
            const after = await folder.hold(() => folder.now(target),target).catch(async error => {
                if (!(error instanceof RequestError && error.code === "offline"))
                    await restore(r => names.has(r.path) && r.layer !== "staged",false);
                git.failed(error,target,what);
                return undefined;
            });
            if (!after) return;
            status = after;
            away = new Map(status.changes.filter(r => names.has(r.path) && r.layer !== "staged").map(r => [r.id,r.seen]));
        }
        /** Puts them there again, except what somebody has changed meanwhile. Runs even if the user left or hid the panel. */
        const ended = async () => {
            if (!away.size) return;
            const putBack = away;
            away = new Map();
            await restore(r => putBack.get(r.id) === r.seen,true);
        };
        const rows = of(status).filter(r => r.layer !== "conflict");
        if (!rows.length) return ended();
        await git.ask({title:what,what,target,before:status,action:"되돌리기",quick:true,
            request:() => ({kind:"stash",message:"되돌린 변경",untracked:rows.some(r => r.layer === "untracked"),files:rows.map(r => r.id)}),
            shown:{files:rows,ids:{}},ended,
            says:() => ({text:paths.size > 1 ? `파일 ${paths.size}개를 바뀌기 전으로 되돌렸습니다.` : [...paths][0] + " 파일을 바뀌기 전으로 되돌렸습니다."})});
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
