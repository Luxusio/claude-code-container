import { join, resolve } from "node:path";
import { readLink, real } from "../../git/adapters/files.js";
import { whileRemoving, withRepositoryLock } from "../../git/adapters/lock.js";
import { nativeGit } from "../../repository/adapters/git.js";
import { heldWork } from "../../repository/application/held-work.js";
import { RepositoryError, workObjections } from "../../repository/domain/index.js";
import { terminalSafeLiteral, workspaceRepositoryNames } from "../../worktree.js";

// What `ccc @branch` and `ccc @branch rm` share with the panels of the page: the lock of a repository, the notice that a
// folder is being removed, and the look at the work that would be lost.

const waitMs = 60_000;
const busy = () => new Error("Another CCC process still works on this repository. Try again when it has finished.");
/** The shared Git directories of the source and of the repositories in it. Always in the same order, so two commands never wait for each other. */
function repositoriesOf(source: string, names: string[]) {
    const commons = [source,...names.map(name => join(source,name))].flatMap(path => {
        const link = readLink(path);
        return link.kind === "repository" || link.kind === "worktree" ? [link.common] : [];
    });
    return [...new Set(commons)].sort();
}
/** No other CCC process changes branches or worktrees of these repositories during `work`. */
export function withSourceLocks<T>(sourcePath: string, work: () => Promise<T>): Promise<T> {
    const source = resolve(sourcePath);
    return repositoriesOf(source,workspaceRepositoryNames(source)).reduceRight<() => Promise<T>>(
        (inner,common) => () => withRepositoryLock(common,inner,busy,waitMs),work)();
}

const list = (names: string[]) => names.length ? ` (${names.slice(0,5).map(terminalSafeLiteral).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""})` : "";
/** Why the work in one working tree has to stay, or undefined. */
async function refusal(path: string, except: string[]): Promise<string | undefined> {
    const links = readLink(path);
    if (links.kind !== "worktree") return undefined;
    const {facts,rest} = await heldWork(nativeGit,path,links,{except}), [objection] = workObjections(facts);
    if (objection) {
        const names = {"submodule-work":facts.submoduleWork,"used-elsewhere":facts.users,"not-readable":facts.unreadable,nested:facts.nested,dirty:rest.hidden}[objection.code] ?? [];
        // Git keeps a locked worktree even then.
        return objection.message + list(names) + (objection.code === "locked" ? "" : " Or use -f to delete it.");
    }
    if (rest.lost.length) return "It holds commits that exist nowhere else" + list(rest.lost) + ". Push them, or use -f to delete them.";
    if (rest.ignored.length) return "It contains ignored files" + list(rest.ignored) + ". Copy what you want to keep, then use -f to delete it.";
    return undefined;
}
/** Titles of the sessions that work in a folder. */
type SessionsIn = (folder: string) => string[];
/** Everything that speaks against removing this workspace without -f. The panels ask the same questions about a working copy. */
export async function workInWorkspace(sourcePath: string, workspacePath: string, sessionsIn: SessionsIn): Promise<string[]> {
    const names = workspaceRepositoryNames(sourcePath), found: string[] = [];
    try {
        const sessions = sessionsIn(workspacePath);
        if (sessions.length) found.push("workspace: Sessions of CCC still work here" + list(sessions) + ". End them first, or use -f to delete it.");
    } catch (error) {
        found.push("workspace: CCC cannot tell whether one of its sessions works here: " + (error as Error).message + " Or use -f to delete it.");
    }
    // A submodule with a Git directory of its own belongs to the tree around it. What leads nowhere is refused by the removal itself.
    const own = names.filter(name => ["worktree","broken"].includes(readLink(join(workspacePath,name)).kind));
    for (const name of ["",...own]) {
        const below = name ? own.filter(other => other.startsWith(name + "/")).map(other => other.slice(name.length + 1)) : own;
        try {
            const reason = await refusal(join(workspacePath,name),below);
            if (reason) found.push((name || "workspace") + ": " + reason);
        } catch (error) {
            if (!(error instanceof RepositoryError)) throw error;
            found.push((name || "workspace") + ": " + error.message + " Or use -f to delete it.");
        }
    }
    return found;
}
/** Runs a removal under the locks. `remove` gets what speaks against it, asked again for every removal. */
export const withSharedRemoval = <T>(sourcePath: string, workspacePath: string, force: boolean, sessionsIn: SessionsIn, remove: (refusals: string[]) => T): Promise<T> =>
    withSourceLocks(sourcePath,() => whileRemoving(real(workspacePath) ?? workspacePath,async () =>
        remove(force ? [] : await workInWorkspace(sourcePath,workspacePath,sessionsIn))));
