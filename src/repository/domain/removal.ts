export interface RemovalFacts {
    unfinished: boolean;
    /** The folder at this path is not the one CCC made. */
    replaced: boolean;
    broken: boolean;
    locked: boolean;
    operation?: string;
    changes: number;
    unpushed: number;
    submoduleWork: string[];
    nested: string[];
    sessions: number;
    lastFolder: boolean;
}
const checks: [code: string, message: string, applies: (f: RemovalFacts) => boolean][] = [
    ["unfinished","This working copy is still being prepared. Wait until that has ended.",f => f.unfinished],
    ["not-ours","A different folder is at this path now. CCC removes only copies it made.",f => f.replaced],
    ["links-broken","The Git links of this folder do not match its path. Repair them with Git first.",f => f.broken],
    ["in-use","End the sessions and the container that use this folder first.",f => f.sessions > 0],
    ["locked","This worktree is locked. Unlock it with Git first.",f => f.locked],
    ["operation","Finish or abort the running Git operation first.",f => f.operation !== undefined],
    ["dirty","This folder has changes that are not committed.",f => f.changes > 0],
    ["unpushed","This branch has commits that exist nowhere else. Push or merge them first.",f => f.unpushed > 0],
    ["submodule-work","A submodule has changes or commits that exist nowhere else.",f => f.submoduleWork.length > 0],
    ["nested","Other working folders are inside this one. Remove or move them first.",f => f.nested.length > 0],
    ["last-folder","This is the last folder of the project. Connect another folder first, or archive the project.",f => f.lastFolder],
];
/** Everything that speaks against removing the copy. Empty means that nothing would be lost. */
export const objections = (facts: RemovalFacts) => checks.filter(([,,applies]) => applies(facts)).map(([code,message]) => ({code,message}));
