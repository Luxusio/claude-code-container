import "./folder.css";
import { badge, h, type Child } from "../../ui";

/** `missing`: nothing is at the path. `replaced`: something else is there now. `away`: its drive does not answer. */
export type FolderState = "ready" | "missing" | "replaced" | "away";
export interface FolderFacts {
    path: string;
    state: FolderState;
    /** Git does not find the original of a working copy, or finds it at another place. Known only where Git was asked. */
    links?: "source-missing" | "path-mismatch";
    unreadable?: boolean;
}
const problems = {missing:"폴더를 찾을 수 없음",replaced:"다른 폴더로 바뀜",away:"드라이브가 응답하지 않음","source-missing":"Git 원본을 찾을 수 없음","path-mismatch":"Git 연결 위치가 다름"};

/** Why a connected folder cannot be used now. Nothing if it can. */
export const folderProblem = ({state,links,unreadable}: Omit<FolderFacts,"path">): string | undefined =>
    state !== "ready" ? problems[state] : links ? problems[links] : unreadable ? "Git 상태를 읽을 수 없음" : undefined;
const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
/** A connected folder, wherever one is shown: its name, what is wrong with it, what the panel adds, and where it is. */
export function folderPlace(folder: FolderFacts, {title = nameOf(folder.path),marks = []}: {title?: string; marks?: Child[]} = {}) {
    const problem = folderProblem(folder);
    return h("div",{class:"folder-place"},h("div",{class:"folder-head"},h("strong",{},title),problem && badge(problem,"wait"),...marks),
        h("div",{class:"folder-path"},folder.path));
}
