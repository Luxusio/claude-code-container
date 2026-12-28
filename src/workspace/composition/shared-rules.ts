import { join, resolve } from "node:path";
import { readLink, real } from "../../git/adapters/files.js";
import { whileRemoving, withRepositoryLock } from "../../git/adapters/lock.js";
import { nativeGit } from "../../repository/adapters/git.js";
import { nativePlaces } from "../../repository/adapters/places.js";
import { heldWork } from "../../repository/application/held-work.js";
import { RepositoryError, workObjections } from "../../repository/domain/index.js";
import { lostAlsoWithForce } from "./removal.js";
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
const anyway = " Or delete it anyway with -f.";
/** Everything that keeps one working tree. */
async function refusals(path: string, except: string[]): Promise<string[]> {
    const links = readLink(path);
    if (links.kind !== "worktree") return [];
    const {facts,rest} = await heldWork(nativeGit,path,links,{except});
    const found = workObjections(facts).map(objection => {
        const names = {"files-open":facts.open,"submodule-work":facts.submoduleWork,"used-elsewhere":facts.users,"not-readable":facts.unreadable,nested:facts.nested,dirty:rest.hidden}[objection.code] ?? [];
        const own = objection.code === "dirty" || objection.code === "submodule-work";
        // Git keeps a locked worktree even then.
        // The folder cannot be moved or deleted either as long as the program runs.
        if (objection.code === "files-open") return objection.message + list(names) + " Close that program, then try again.";
        return objection.message + list(names) + (objection.code === "locked" ? "" : own ? " Commit them first, or use -f to delete them." : anyway);
    });
    if (rest.lost.length) found.push("It holds commits that exist nowhere else" + list(rest.lost) + ". Push them, or use -f to delete them.");
    if (rest.ignored.length) found.push("It contains ignored files" + list(rest.ignored) + ". Copy what you want to keep, then use -f to delete it.");
    return found;
}
/** Titles of the sessions that work in a folder. */
type SessionsIn = (folder: string) => string[];
/** Everything that speaks against removing this workspace without -f. The panels ask the same questions about a working copy. */
export async function workInWorkspace(sourcePath: string, workspacePath: string, sessionsIn: SessionsIn): Promise<string[]> {
    // The removal says that there is none, and can still delete the containers that a stopped one left.
    if (!nativePlaces.exists(workspacePath)) return [];
    const names = workspaceRepositoryNames(sourcePath), found: string[] = [];
    try {
        const sessions = sessionsIn(workspacePath);
        if (sessions.length) found.push("workspace: Sessions of CCC still work here" + list(sessions) + ". End them first, or use -f to delete it.");
    } catch (error) {
        found.push("workspace: CCC cannot tell whether one of its sessions works here: " + (error as Error).message + anyway);
    }
    // A submodule with a Git directory of its own belongs to the tree around it. What leads nowhere is refused by the removal itself.
    const own = names.filter(name => ["worktree","broken"].includes(readLink(join(workspacePath,name)).kind));
    for (const name of ["",...own]) {
        const below = name ? own.filter(other => other.startsWith(name + "/")).map(other => other.slice(name.length + 1)) : own;
        try {
            for (const reason of await refusals(join(workspacePath,name),below)) found.push((name || "workspace") + ": " + reason);
        } catch (error) {
            if (!(error instanceof RepositoryError)) throw error;
            found.push((name || "workspace") + ": " + error.message + anyway);
        }
    }
    // So that nobody uses -f in vain, or takes it for the way to delete these as well.
    return [...found,...lostAlsoWithForce(sourcePath,workspacePath).refusals];
}
/** Runs a removal under the locks. `remove` gets what speaks against it, asked again for every removal. */
export const withSharedRemoval = <T>(sourcePath: string, workspacePath: string, force: boolean, sessionsIn: SessionsIn, remove: (refusals: string[]) => T): Promise<T> =>
    withSourceLocks(sourcePath,() => whileRemoving(real(workspacePath) ?? workspacePath,async () =>
        remove(force ? [] : await workInWorkspace(sourcePath,workspacePath,sessionsIn))));
