import type { CommitInfo, FileChange, Preview, Request, Row, Status } from "../../src/git/domain/model";
import type { ServerEvent } from "../app/contract";
import { details, h, notice, type Child } from "../ui";
import { pathText, short } from "./words";

type Facts = Preview["facts"];
/** Whether something is changed that the list does not show. */
export const isPartial = ({truncated,unlisted}: Status) => truncated || unlisted > 0;
/** Not so for a submodule whose folder only waits for an update: saved with everything else, it would undo the work of a colleague. */
export const isWork = ({behind}: Row) => !behind;
/** What a view of the folder `checkout` does about these events. "heard": somebody else's look at it has found a change, and that is the answer.
 *  Undefined: nothing. What a look at another folder has found says nothing about this one, whose own next look stays where it is. */
export function askedBy(events: ServerEvent[], checkout: string | undefined): "look" | "heard" | undefined {
    if (events.some(e => !e.data?.outside)) return "look";
    return events.some(e => e.data?.checkout === checkout) ? "heard" : undefined;
}
const names: Record<string,string> = {head:"현재 커밋",branch:"브랜치",index:"스테이징한 내용",remote:"원격 브랜치",target:"대상 커밋",source:"가져올 커밋",
    onto:"새 기준",from:"시작 커밋",sessions:"실행 중인 세션",files:"작업 파일",operation:"진행 중인 작업",stamp:"작업 파일",ignored:"무시되는 파일, 태그 또는 위치를 모르는 세션",name:"이름",
    path:"폴더 위치",address:"원격 주소",hooks:"실행할 훅",stash:"stash",patch:"파일 내용",merging:"병합 상태",locked:"잠금",alias:"다른 이름",worktree:"작업 사본"};
const shownFiles = 2000;

export const fileText = (file: FileChange) => `${file.code}  ${pathText(file)}`;
const commitText = (commit: CommitInfo) => short(commit.sha) + "  " + commit.subject;
export const tinted = (tone: "good" | "bad" | "warn", text: string) => h("p",{class:tone},text);
function listed(title: string, items: string[], {total = items.length,open = false,tone = ""} = {}) {
    const box = details(`${title} ${total}`,[h("ul",{},...items.map(text => h("li",{},text)))],open);
    box.classList.add("git-facts");
    if (tone) box.classList.add(tone);
    return box;
}
const pair = (name: string, value?: string) => value && h("div",{class:"git-fact"},h("span",{},name),h("b",{tip:value},value));

/** The lines that identify what a request is about. */
function subject(request: Request, f: Facts): Child[] {
    if (request.kind === "merge") return [
        pair("현재 브랜치",f.branch),
        pair("가져올 쪽",`${f.target} (${short(f.targetSha)})`),
        pair("공통 조상",short(f.base)),
        pair("방식",f.fastForward && request.mode !== "no-ff" ? "빨리 감기 (새 커밋 없음)" : "병합 커밋 생성"),
    ];
    if (request.kind === "push") return [
        pair("보낼 브랜치",f.branch),
        pair("원격",f.target),
        pair("원격의 현재 커밋",short(f.targetSha) || "없음 (새 브랜치)"),
        pair("주소",f.remoteUrl),
    ];
    if (request.kind === "commit") return [
        pair("브랜치",f.branch || "분리된 HEAD"),
        pair("작성자",f.author),
        request.amend && pair("바뀔 커밋",short(f.head)),
        pair("실행할 훅",f.hooks?.join(", ")),
    ];
    const target = f.target ? f.target + (f.targetSha ? ` (${short(f.targetSha)})` : "") : short(f.targetSha);
    return [pair("브랜치",f.branch),pair("대상",target),pair("폴더",f.path)];
}
function shape(request: Request, f: Facts): Child {
    if (request.kind !== "rebase" || !f.commitCount) return undefined;
    const own = f.branch || "현재", n = f.commitCount;
    return h("pre",{class:"git-shape",ariaLabel:"rebase 전후"},
        `지금    ${short(f.base)} ─ (${n}개 커밋) ─ ${own}\n실행 후 ${f.target?.slice(0,30)} ─ (${n}개 커밋 다시 적용) ─ ${own}`);
}
function commits(request: Request, f: Facts): Child[] {
    const leaves = request.kind === "switch" || request.kind === "branch-create", goesOn = request.kind === "continue" || request.kind === "skip";
    const title = request.kind === "push" ? "보낼 커밋" : request.kind === "rebase" ? "다시 적용할 커밋" : goesOn ? "이어서 처리할 커밋" : "커밋";
    return [
        !!f.lost?.length && listed(leaves ? "브랜치 없이 남는 커밋" : "사라지는 커밋",f.lost.map(commitText),{open:true,tone:"bad"}),
        f.conflicts && (f.conflicts.length ? tinted("bad","충돌이 예상되는 파일: " + f.conflicts.slice(0,10).join(", ")) : tinted("good","예상되는 충돌이 없습니다.")),
        !!f.commits?.length && listed(title,f.commits.map(commitText),{total:f.commitCount}),
    ];
}
function files(request: Request, f: Facts): Child[] {
    if (!f.files?.length) return [];
    const back = request.kind === "abort" || request.kind === "skip";
    const title = request.kind === "commit" || request.kind === "continue" ? "커밋할 파일" : request.kind === "stash" ? "stash에 넣을 변경"
        : back ? "되돌아가는 파일" : "바뀌는 파일";
    const total = f.fileCount ?? f.files.length, more = total - Math.min(f.files.length,shownFiles);
    return [
        listed(title,f.files.slice(0,shownFiles).map(fileText),{total,open:back || request.kind === "commit" || request.kind === "stash"}),
        more > 0 && tinted("warn",`목록이 길어 ${more}개는 표시하지 않습니다. 표시하지 않은 파일도 모두 포함됩니다.`),
    ];
}
/** Everything that a request will do, before the user agrees to it. */
export function factsOf(request: Request, {facts,warnings}: Preview): Child[] {
    return [...subject(request,facts),shape(request,facts),...commits(request,facts),...files(request,facts),
        !!facts.ignored?.length && listed("함께 사라지고 되돌릴 수 없는 파일",facts.ignored,{open:true}),
        !!facts.tags?.length && listed("함께 사라지는 태그와 커밋",facts.tags,{open:true}),
        ...warnings.map(text => tinted("warn",text))];
}

/** `files` is left out if the page cannot know beforehand which ones it will be. */
export interface Seen { ids: Record<string,string>; files?: FileChange[] }
/** What is different from the view that the user had, and the files of which the user has to see the new content. */
export function newsOf(before: Seen, now: Preview, differs?: string[]): {note: HTMLElement; read: FileChange[]} | undefined {
    const changed = differs ?? Object.keys(before.ids).filter(key => key in now.ids && before.ids[key] !== now.ids[key]);
    const what = new Set(changed.map(id => names[id] ?? "선택한 파일"));
    const present = now.facts.files ?? [], earlier = before.files ?? present;
    const old = new Set(earlier.map(fileText)), fresh = new Set(present.map(fileText));
    const added = present.filter(f => !old.has(fileText(f))), gone = earlier.filter(f => !fresh.has(fileText(f)));
    // The same name with another content is as new as another file. Rows of one path are told apart by their ID.
    const known = new Map(earlier.map(f => [f.id,f.seen]));
    const edited = present.filter(f => {
        const seen = f.id && known.get(f.id);
        return old.has(fileText(f)) && f.seen && seen !== undefined && seen !== "" && seen !== f.seen;
    });
    if (!what.size && !added.length && !gone.length && !edited.length) return undefined;
    const lines = (title: string, list: FileChange[]) => list.slice(0,20).map(f => title + "  " + fileText(f));
    const text = [...lines("새로 포함됨",added),...lines("빠짐",gone),...lines("내용이 바뀜",edited),"내용을 확인하고 다시 실행하세요."].join("\n");
    return {read:[...edited,...added],
        note:notice({kind:"state",title:"확인한 뒤 바뀐 내용이 있습니다" + (what.size ? ": " + [...what].join(", ") : ""),text})};
}
