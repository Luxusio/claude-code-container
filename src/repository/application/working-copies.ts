import { inUse, RepositoryError, type GitLink } from "../domain/index.js";
import type { Ports, ProjectView } from "../ports/index.js";

type Needed = Pick<Ports,"git" | "places" | "projects" | "busy" | "starting" | "vacate" | "outsideUsers">;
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
export function createWorkingCopies({git,places,projects,busy,starting,vacate,outsideUsers}: Needed) {
    const place = (common: string, branch: string) => places.beside(common,branch);
    const connected = () => projects.list(true).flatMap(p => p.checkouts.map((c): Connected & {alone: boolean} =>
        ({...c,project:p.id,alone:p.checkouts.length === 1})));
    const inside = (all: Connected[], path: string) => all.filter(c => c.state !== "missing" && places.below(path,c.path));
    /** How many sessions and containers use these connected folders, or the folders themselves. */
    async function users(checkouts: Pick<Connected,"project" | "id">[], folders: string[]) {
        const used = new Set(checkouts.map(c => c.id));
        // Asked before the list: a start that ends in between is in the list then.
        let count = checkouts.filter(c => starting(c.project,c.id)).length;
        for (const project of new Set(checkouts.map(c => c.project))) count += (await busy(project)).filter(id => used.has(id)).length;
        for (const folder of new Set(folders)) count += await outsideUsers(folder);
        return count;
    }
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
            const former = checkout && !here.some(c => c.id === checkout.id) ? [checkout] : [];
            const sessions = await users([...former,...here,...below],missing ? [] : [path,...below.map(c => c.path)]);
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
         *  `begin` is called when nothing speaks against it any more. */
        remove:(common: string, path: string, force: boolean, begin?: () => void) => vacate(path,async () => {
            // Sessions may have started since the user, or this server, looked.
            const all = connected(), missing = !places.exists(path);
            const below = missing ? [] : inside(all,path);
            const here = all.filter(c => c.path === path);
            const count = await users([...here,...below],missing ? [] : [path,...below.map(c => c.path)]);
            if (count) throw new RepositoryError("in-use",inUse);
            begin?.();
            await git.removeWorktree(common,path,force);
        }),
    };
}
export type WorkingCopies = ReturnType<typeof createWorkingCopies>;
