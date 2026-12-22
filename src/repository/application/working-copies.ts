import { inUse, RepositoryError, type GitLink } from "../domain/index.js";
import type { Copy } from "../domain/records.js";
import type { Ports, ProjectView } from "../ports/index.js";

type Needed = Pick<Ports,"git" | "places" | "store" | "projects" | "sessionsIn" | "startingIn" | "vacate" | "outsideUsers">;
type Connected = Pick<ProjectView["checkouts"][number],"id" | "path" | "state"> & {project: string};
export interface LookOptions {
    /** Leave out what is behind the links, for example of a folder that is not the expected one. */
    links?: Extract<GitLink,{kind: "repository" | "worktree"}>;
    /** The shared Git directory, if the folder is gone and its registration is to be removed. */
    gone?: string;
    /** Deleted together with the folder if it is checked out there, so it does not count as a place for commits. */
    branch?: string;
    /** Connection of the folder, if it may be gone from the project already. */
    checkout?: {project: string; id: string};
}
/** Place, inspection and removal of working copies, for the Git panel and the repositories alike. */
export function createWorkingCopies({git,places,store,projects,sessionsIn,startingIn,vacate,outsideUsers}: Needed) {
    const place = (common: string, branch: string) => places.beside(common,branch);
    const connected = () => projects.list(true).flatMap(p => p.checkouts.map((c): Connected & {alone: boolean} =>
        ({...c,project:p.id,alone:p.checkouts.length === 1})));
    const inside = (all: Connected[], path: string) => all.filter(c => c.state !== "missing" && places.below(path,c.path));
    /** How many sessions and containers use this folder, anything below it or its connection. `folders` are those that can have a container. */
    async function users(path: string, folders: string[], checkout?: LookOptions["checkout"]) {
        // Asked before the list: a start that ends in between is in the list then.
        let count = startingIn(path,checkout);
        count += (await sessionsIn(path,checkout)).length;
        for (const folder of new Set(folders)) count += await outsideUsers(folder);
        return count;
    }
    const patch = (id: string, change: Partial<Copy>) => store.update(records => { Object.assign(records.copies.find(c => c.id === id) ?? {},change); });
    /** The record of the copy at this path. Undefined for a folder of the user, also if a copy was there before. */
    async function recordOf(common: string, path: string) {
        const copy = store.read().copies.find(c => c.path === path);
        if (!copy || !places.exists(path)) return undefined;
        // The identity is only known when a copy is complete.
        const isOurs = copy.state === "planned" ? (await git.worktrees(common)).find(w => w.path === path)?.branch === copy.branch
            : JSON.stringify(places.identity(path)) === JSON.stringify(copy.identity);
        return isOurs ? copy : undefined;
    }
    /** The commit of its branch, if the branch can go with the copy because another one keeps that commit too. */
    async function safeEnd({newBranch,branch,path}: Copy) {
        if (!newBranch) return undefined;
        const status = await git.status(path);
        if (status.branch !== branch) return undefined;
        return (await git.leftovers(path,branch)).unpushed ? undefined : status.head;
    }
    /** Whether Git still knows this folder and no file of its commit is missing. */
    const isWhole = (path: string) => git.link(path).kind === "worktree" ? git.status(path).then(s => s.changes === s.edits,() => false) : false;
    return {
        place,
        /** The same place, or the next one that nobody uses. */
        vacant(common: string, branch: string, taken: string[]) {
            const first = place(common,branch);
            let path = first;
            for (let n = 2; places.exists(path) || taken.includes(path); n++) path = first + "-" + n;
            return path;
        },
        /** Everything that a removal of this folder could destroy or disturb. `objections` decides on `facts`. */
        async look(path: string, {links,gone,branch,checkout}: LookOptions) {
            const missing = !places.exists(path);
            const all = connected();
            const status = links ? await git.status(path) : undefined;
            const newBranch = branch !== undefined && (!status || status.branch === branch);
            const rest = status ? await git.leftovers(path,newBranch ? branch : undefined) : undefined;
            const submoduleWork = rest?.submoduleWork ?? (gone ? await git.registeredWork(gone,path) : []);
            // Other tasks may work further down, for example in .claude/worktrees.
            const here = all.filter(c => c.path === path || c.id === checkout?.id);
            const below = missing ? [] : inside(all,path);
            const registered = links ? (await git.worktrees(links.common)).map(w => w.path).filter(p => places.below(path,p) && places.exists(p)) : [];
            const folders = [...new Set([...below.map(c => c.path),...registered])], known = new Set(folders.map(folder => folder.slice(path.length + 1)));
            const sessions = await users(path,missing ? [] : [path,...below.map(c => c.path)],checkout);
            const ignored = [...rest?.ignored ?? []].sort();
            return {status,newBranch,commits:rest?.commits ?? [],submodules:rest?.submodules ?? false,
                /** Edited files that Git was told not to look at. */
                hidden:rest?.hidden ?? [],
                /** Files that Git ignores. The user has to see the names, and `contents` changes with any of them. */
                ignored,contents:places.digest(JSON.stringify(ignored)),
                facts:{missing,unfinished:false,replaced:false,remains:false,broken:false,
                    locked:!!links && git.locked(links.directory),operation:links && git.operation(links.directory),changes:(status?.changes ?? 0) + (rest?.hidden.length ?? 0),
                    unpushed:rest?.unpushed ?? 0,submoduleWork,
                    nested:[...folders,...(rest?.nested ?? []).filter(name => !known.has(name))],sessions,lastFolder:here.some(c => c.alone)}};
        },
        /** Git itself refuses changed and untracked files, unless `force`. It cannot do that for submodules.
         *  The record of a copy says that its removal began, whichever panel asked, so the repositories panel can finish one that breaks off.
         *  `cleaning`: the caller deletes the branch, if it is still at `last`, and the record afterwards. */
        remove:(common: string, path: string, force: boolean, cleaning?: {last?: string}) => vacate(path,async () => {
            // Sessions may have started since the user, or this server, looked.
            const missing = !places.exists(path), below = missing ? [] : inside(connected(),path);
            const connection = connected().find(c => c.path === path);
            if (await users(path,missing ? [] : [path,...below.map(c => c.path)],connection)) throw new RepositoryError("in-use",inUse);
            const copy = await recordOf(common,path);
            if (!copy) return git.removeWorktree(common,path,force);
            const {id,state} = copy, identity = places.identity(path);
            const {last} = cleaning ?? {last:await safeEnd(copy)};
            const begun = {state:"removing" as const,last,identity};
            // An unfinished copy stays one, so that its files are compared one by one again if this breaks off.
            if (state !== "planned") patch(id,begun);
            try { await git.removeWorktree(common,path,force); }
            catch (error) {
                // Only a copy that Git left whole is what it was. Everything else is a removal that has to go on.
                if (await isWhole(path)) patch(id,{state,last:copy.last});
                else if (git.link(path).kind !== "worktree") patch(id,begun);
                throw error;
            }
            // Without `cleaning` the user removed only the folder, so its branch stays.
            if (!cleaning && state !== "planned") patch(id,{state:"ready",last:undefined});
        }),
    };
}
export type WorkingCopies = ReturnType<typeof createWorkingCopies>;
