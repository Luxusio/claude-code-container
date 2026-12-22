import type { FileChange, OperationKind } from "../../src/git/domain/model";

export const operations: Record<OperationKind,string> = {merge:"병합",rebase:"Rebase","cherry-pick":"Cherry-pick",revert:"Revert",am:"패치 적용"};
export const layers = [["conflict","충돌"],["staged","스테이징됨"],["unstaged","작업 중"],["untracked","새 파일"]] as const;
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
/** Joins what there is. */
export const joined = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(" · ");
