import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
    assertWorkspaceReady, createWorkspace, detectBrokenWorktrees, fixBrokenWorktree, getWorkspacePath, hasGitMetadata, initWithSubmodules, isWorktreeWorkspace,
    removeWorkspace, repairWorkspace, repairWorkspaceRootOwnership,
} from "../../worktree.js";
import { isMissingOrEmpty } from "../../workspace/adapters/files.js";
import { interrupted } from "../../workspace/adapters/moves.js";
import { clearEmptiedWorkspace } from "../../workspace/composition/creation.js";
import { settleInterrupted } from "../../workspace/composition/recovery.js";

// `ccc @branch`, `ccc @branch rm -f` and `ccc` in a workspace, without containers and questions. For helpers/killed.ts.

const settle = async (workspace: string, source?: string, force?: boolean) => {
    const messages: string[] = [];
    await settleInterrupted(workspace,message => { messages.push(message); },{source,removing:force !== undefined,force});
    return messages;
};
export async function open(source: string, branch: string) {
    const path = getWorkspacePath(resolve(source),branch), messages = await settle(path,source);
    if (!isMissingOrEmpty(path)) {
        if (hasGitMetadata(source)) repairWorkspaceRootOwnership(path,source,branch,{confirmedMissingRegistration:true});
        repairWorkspace(source,path,branch);
        for (const {name} of detectBrokenWorktrees(source,path)) fixBrokenWorktree(source,path,name,branch,true);
    } else { clearEmptiedWorkspace(source,branch); createWorkspace(source,branch); }
    assertWorkspaceReady(path,undefined,source,{allowTrackedGitlinks:true});
    return {path,messages};
}
export async function remove(source: string, branch: string, force = false) {
    const path = getWorkspacePath(resolve(source),branch), messages = await settle(path,source,force);
    const {errors} = existsSync(path) ? removeWorkspace(source,branch,{force}) : {errors:[]};
    return {errors,messages};
}
export async function inside(workspace: string) {
    const messages = await settle(workspace);
    return {known:isWorktreeWorkspace(workspace),messages};
}
export const left = (path: string) => interrupted([path],dirname(path)).length;
/** A repository around those in a folder, as `ccc` offers it. */
export const initialize = (folder: string) => { initWithSubmodules(folder); };

/** The words of a command that a message names, as a shell takes them. The folder of a user can have a space in its name. */
export const words = (command: string) => (command.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? []).map(word => word.replace(/"([^"]*)"|'([^']*)'/g,"$1$2"));
