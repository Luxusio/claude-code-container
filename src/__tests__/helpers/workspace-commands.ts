import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
    assertWorkspaceReady, createWorkspace, detectBrokenWorktrees, fixBrokenWorktree, getWorkspacePath, hasGitMetadata, isWorktreeWorkspace,
    removeWorkspace, repairWorkspace, repairWorkspaceRootOwnership,
} from "../../worktree.js";
import { interrupted } from "../../workspace/adapters/moves.js";
import { settleInterrupted } from "../../workspace/composition/recovery.js";

// `ccc @branch`, `ccc @branch rm -f` and `ccc` in a workspace, without containers and questions. For helpers/killed.ts.

const settle = async (workspace: string, source?: string, removing = false) => {
    const messages: string[] = [];
    await settleInterrupted(workspace,message => { messages.push(message); },source,removing);
    return messages;
};
export async function open(source: string, branch: string) {
    const path = getWorkspacePath(resolve(source),branch), messages = await settle(path,source);
    if (existsSync(path)) {
        if (hasGitMetadata(source)) repairWorkspaceRootOwnership(path,source,branch,{confirmedMissingRegistration:true});
        repairWorkspace(source,path,branch);
        for (const {name} of detectBrokenWorktrees(source,path)) fixBrokenWorktree(source,path,name,branch,true);
    } else createWorkspace(source,branch);
    assertWorkspaceReady(path,undefined,source,{allowTrackedGitlinks:true});
    return {path,messages};
}
export async function remove(source: string, branch: string, force = false) {
    const path = getWorkspacePath(resolve(source),branch), messages = await settle(path,source,true);
    const {errors} = existsSync(path) ? removeWorkspace(source,branch,{force}) : {errors:[]};
    return {errors,messages};
}
export async function inside(workspace: string) {
    const messages = await settle(workspace);
    return {known:isWorktreeWorkspace(workspace),messages};
}
export const left = (path: string) => interrupted([path],dirname(path)).length;
