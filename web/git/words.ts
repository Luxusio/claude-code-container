import type { FileChange, RequestKind } from "../../src/git/domain/model";
import { withParticle } from "../app/particle";

export { operations } from "../../src/git/domain/words";
export const layers = [["conflict","충돌"],["staged","스테이징됨"],["unstaged","스테이징 안 됨"],["untracked","새 파일"]] as const;
export const layerName = (layer: string) => layers.find(([id]) => id === layer)?.[1] ?? "";
export const short = (sha = "") => sha.slice(0,8);
/** Git counts in seconds. The history goes back years, so the year is part of it. */
export const when = (seconds: number) => seconds ? new Date(seconds * 1000).toLocaleString("ko-KR",{dateStyle:"short",timeStyle:"short"}) : "";
export const pathText = ({from,path}: Pick<FileChange,"from" | "path">) => (from ? from + " → " : "") + path;
/** The folder and the name of a path. */
export function split(path: string) {
    const cut = path.lastIndexOf("/") + 1;
    return {folder:path.slice(0,cut),name:path.slice(cut)};
}
/** `word` with "(으)로". Behind ㄹ there is no 으 either, and 일, 칠, 팔 end in it. */
export function toward(word: string) {
    const code = word.charCodeAt(word.length - 1) - 0xac00;
    if (/[178]$/.test(word) || code >= 0 && code <= 11171 && code % 28 === 8) return word + "로";
    const fitted = withParticle(word,"으로","로");
    return fitted.endsWith(")") ? word + "(으)로" : fitted;
}
/** What a request does, for a user who looks at something else when it ends. */
export const requests: Record<RequestKind,string> = {stage:"스테이징",unstage:"스테이징 해제","stage-lines":"스테이징","unstage-lines":"스테이징 해제",
    commit:"커밋",fetch:"가져오기",push:"Push","branch-create":"새 브랜치","branch-rename":"브랜치 이름 변경","branch-delete":"브랜치 삭제",switch:"브랜치 전환",
    merge:"병합",rebase:"Rebase",continue:"작업 계속",skip:"작업 건너뛰기",abort:"작업 중단",resolve:"충돌 해결","worktree-add":"새 작업 사본",
    "worktree-remove":"작업 사본 제거","worktree-lock":"작업 사본 잠금 변경","worktree-connect":"작업 사본 연결",stash:"Stash","stash-apply":"Stash 적용",
    "stash-drop":"Stash 삭제","cherry-pick":"Cherry-pick",revert:"커밋 되돌리기",uncommit:"커밋 취소","tag-create":"새 태그"};
/** Joins what there is. */
export const joined = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(" · ");
