import type { GitLink, WorkFacts } from "../domain/index.js";
import type { Git } from "../ports/index.js";

export type Links = Extract<GitLink,{kind: "repository" | "worktree"}>;
export interface HeldOptions {
    /** Deleted together with the folder if it is checked out there, so it does not count as a place for commits. */
    branch?: string;
    /** Working trees inside of this one that go with it and are looked at on their own, as names below it. */
    except?: readonly string[];
}
/** The one look at the work in a folder before it is removed. The panels and `ccc @branch rm` both decide on its answer. */
export async function heldWork(git: Pick<Git,"status" | "open" | "leftovers" | "locked" | "operation">, path: string, links: Links, {branch,except}: HeldOptions = {}) {
    const status = await git.status(path,except);
    const newBranch = branch !== undefined && status.branch === branch;
    const rest = await git.leftovers(path,newBranch ? branch : undefined,except);
    const open = status.changes ? await git.open(path) : [];
    const facts: WorkFacts = {locked:git.locked(links.directory),operation:git.operation(links.directory),changes:status.changes + rest.hidden.length - open.length,open,
        unpushed:rest.unpushed,submoduleWork:rest.submoduleWork,users:rest.users,unreadable:rest.unreadable,nested:rest.nested};
    return {status,newBranch,rest,facts};
}
