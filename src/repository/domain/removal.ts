/** Work in a folder that is lost, or that breaks, when the folder goes. The same for the page and for the ccc command. */
export interface WorkFacts {
    locked: boolean;
    operation?: string;
    /** Without those in `open`. */
    changes: number;
    /** Files that Git counts as changed only because it cannot read them: another program keeps them from everyone on Windows. */
    open?: string[];
    unpushed: number;
    submoduleWork: string[];
    /** Folders that stay and use a repository in this one. */
    users: string[];
    /** Repositories in the folder that Git cannot read. */
    unreadable: string[];
    nested: string[];
}
export interface RemovalFacts extends WorkFacts {
    unfinished: boolean;
    /** The folder at this path is not the one CCC made. */
    replaced: boolean;
    /** An earlier removal deleted the Git links but not all files, so nobody can tell any more what the rest is. */
    remains: boolean;
    broken: boolean;
    sessions: number;
    /** Docker does not tell whether a container uses the folder. */
    containersUnknown?: boolean;
    lastFolder: boolean;
}
/** Also for a session that starts after the look. */
export const inUse = "End the sessions and the container that use this folder first.";
const checks: [code: string, message: string, applies: (f: RemovalFacts) => boolean][] = [
    ["unfinished","This working copy is still being prepared. Wait until that has ended.",f => f.unfinished],
    ["not-ours","A different folder is at this path now. CCC removes only copies it made.",f => f.replaced],
    // No panel has words of its own for this one, so it is in the language of the page.
    ["remains","정리가 중간에 끊겨 Git 연결은 지워지고 일부 파일만 남았습니다. "
        + "남은 파일을 확인하고 이 폴더를 직접 지운 뒤 다시 정리하세요. 나머지는 CCC가 마칩니다.",f => f.remains],
    ["links-broken","The Git links of this folder do not match its path. Repair them with Git first.",f => f.broken],
    ["in-use",inUse,f => f.sessions > 0],
    ["environment-unknown","Docker does not say whether a container still uses this folder. Check that it answers, then try again.",f => f.containersUnknown === true],
    ["locked","This worktree is locked. Unlock it with Git first.",f => f.locked],
    ["operation","Finish or abort the running Git operation first.",f => f.operation !== undefined],
    ["files-open","Another program has a file in this folder open.",f => !!f.open?.length],
    ["dirty","This folder has changes that are not committed.",f => f.changes > 0],
    ["unpushed","This branch has commits that exist nowhere else. Push or merge them first.",f => f.unpushed > 0],
    ["submodule-work","A submodule has changes that are not committed.",f => f.submoduleWork.length > 0],
    ["used-elsewhere","Other folders use a repository in this one and would break without it.",f => f.users.length > 0],
    ["not-readable","Git cannot read a repository in this folder, so CCC does not know what would be lost.",f => f.unreadable.length > 0],
    ["nested","Other working folders are inside this one. Remove or move them first.",f => f.nested.length > 0],
    ["last-folder","This is the last folder of the project. Connect another folder first, or archive the project.",f => f.lastFolder],
];
/** Everything that speaks against removing the copy. Empty means that nothing would be lost. */
export const objections = (facts: RemovalFacts) => checks.filter(([,,applies]) => applies(facts)).map(([code,message]) => ({code,message}));
/** What speaks against losing the work alone, whoever else uses the folder. */
export const workObjections = (facts: WorkFacts) =>
    objections({...facts,unfinished:false,replaced:false,remains:false,broken:false,sessions:0,lastFolder:false});

/** Why a container stays although its folder goes. `unknown`: nobody can tell what became of it. */
export interface LeftContainer { name: string; why: "used" | "runs" | "work" | "unverified" | "failed" | "unknown" }
const stays: Record<LeftContainer["why"],(name: string) => string> = {
    used:name => name + " 컨테이너는 같은 위치에 새 폴더가 생겨 그대로 두었습니다.",
    runs:name => name + " 컨테이너는 그 사이 다시 실행되어 그대로 두었습니다. 그 안에서 하던 일을 먼저 확인하세요.",
    work:name => name + " 컨테이너에는 다른 곳에 없는 세션 파일이 있을 수 있어 그대로 두었습니다. 터미널에서 파일을 꺼낸 뒤 필요 없으면 지우세요: docker cp " + name + ":/home/ccc " + name,
    unverified:name => name + " 컨테이너는 이 폴더의 것인지 확인할 수 없어 그대로 두었습니다.",
    // Only here nothing is lost by it.
    failed:name => name + " 컨테이너는 Docker가 지우지 못했습니다. 터미널에서 지울 수 있습니다: docker rm " + name,
    unknown:name => name + " 컨테이너를 지웠는지 확인하지 못했습니다. 터미널에서 남아 있는지 볼 수 있습니다: docker ps -a",
};
/** No panel has words of its own for it, so it is in the language of the page. */
export const leftText = (left: LeftContainer[]) => left.length ? left.map(({name,why}) => stays[why](name)).join(" ") : undefined;

/** A connected folder below the one to be removed. `recorded` is the path that its project shows, an older one if the folder was
 *  moved. `alone`: its project has no folder outside of the one to be removed. */
export interface FolderBelow { path: string; recorded: string; project: string; name: string; archived: boolean; alone: boolean }
/** What the user can do about them, in the language of the page. The last folder of a project cannot be disconnected. */
export function releaseFirst(folders: FolderBelow[]) {
    if (!folders.length) return undefined;
    const place = ({path,recorded}: FolderBelow) => path + (recorded === path ? "" : ` (프로젝트에는 옮기기 전 위치 ${recorded})`);
    const listed = folders.slice(0,5).map(place).join(", ") + (folders.length > 5 ? ` 외 ${folders.length - 5}개` : "");
    const lines = ["이 사본 안의 폴더가 프로젝트에 연결되어 있습니다: " + listed + ". 먼저 그 폴더의 연결을 해제하세요."];
    const projects = new Map(folders.filter(f => f.alone).map(f => [f.project,f]));
    for (const {name,archived} of [...projects.values()].slice(0,5))
        lines.push(`프로젝트 ${name}에는 이 안의 폴더만 있으니, ${archived ? "보관한 이 프로젝트를 복원하고 " : ""}다른 폴더를 먼저 연결한 뒤 해제하세요.`);
    return lines.join(" ");
}
