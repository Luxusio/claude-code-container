import { releaseFirst, type GitLink } from "../domain/index.js";
import type { Ports } from "../ports/index.js";

type Needed = Pick<Ports,"git" | "places" | "projects" | "sessionsIn" | "outsideUsers" | "holdFolder">;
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
export function createWorkingCopies({git,places,projects,sessionsIn,outsideUsers,holdFolder}: Needed) {
    const place = (common: string, branch: string) => places.beside(common,branch);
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
            const status = links ? await git.status(path) : undefined;
            const newBranch = branch !== undefined && (!status || status.branch === branch);
            const rest = status ? await git.leftovers(path,newBranch ? branch : undefined) : undefined;
            const registered = gone && !rest ? await git.registeredWork(gone,path) : undefined;
            const submoduleWork = rest?.submoduleWork ?? registered?.work ?? [];
            const worktrees = links ? (await git.worktrees(links.common)).map(w => w.path) : [];
            // A connected folder can be here although its project still has the place where it was before.
            const known = missing ? [] : [path,...worktrees];
            const all = projects.located(known).flatMap(({id,name,archived,checkouts}) =>
                checkouts.map(c => ({...c,project:id,name,archived,only:checkouts.length === 1})));
            // Other tasks may work further down, for example in .claude/worktrees.
            const here = all.filter(c => c.path === path || c.id === checkout?.id);
            const below = missing ? [] : all.filter(c => c.state !== "missing" && places.below(path,c.path));
            // Taking one of them from its project is not enough if the project has no folder elsewhere.
            const affected = new Set([...all.filter(c => c.path === path),...below]);
            const elsewhere = new Set(all.filter(c => !affected.has(c)).map(c => c.project));
            const inner = worktrees.filter(p => places.below(path,p) && places.exists(p));
            const folders = [...new Set([...below.map(c => c.path),...inner])];
            const named = new Set(folders.map(folder => folder.slice(path.length + 1)));
            const sessions = await sessionsIn(path,known,checkout);
            let outside = 0;
            // The ccc command and its containers go by the path that a folder had when they started.
            const used = new Set([path,...[...affected].flatMap(c => [c.path,c.recorded])]);
            if (!missing) for (const folder of used) outside += await outsideUsers(folder);
            const ignored = [...rest?.ignored ?? []].sort(), tags = [...rest?.tags ?? registered?.tags ?? []].sort();
            return {status,newBranch,commits:rest?.commits ?? [],submodules:rest?.submodules ?? false,
                /** Edited files that Git was told not to look at. */
                hidden:rest?.hidden ?? [],
                /** Files that Git ignores, and tags that hold commits alone. The user has to see the names, and `contents`
                 *  changes with any of them. */
                ignored,tags,contents:places.digest(JSON.stringify([ignored,tags])),
                /** Sessions of CCC. `facts` counts those of others too. */
                sessions,
                /** How the connected folders below can be released, and the project that has no other folder than this one. */
                release:releaseFirst(below.map(c => ({...c,alone:!elsewhere.has(c.project)}))),
                onlyOf:here.find(c => c.only)?.name,
                facts:{missing,unfinished:false,replaced:false,broken:false,
                    locked:!!links && git.locked(links.directory),operation:links && git.operation(links.directory),changes:(status?.changes ?? 0) + (rest?.hidden.length ?? 0),
                    unpushed:rest?.unpushed ?? 0,submoduleWork,
                    nested:[...folders,...(rest?.nested ?? []).filter(name => !named.has(name))],
                    sessions:sessions.length + outside,lastFolder:here.some(c => c.only)}};
        },
        /** No session starts in this folder or below it while `work` looks at it once more and removes it. Refused while one is starting. */
        async vacate<T>(path: string, work: () => Promise<T>): Promise<T> {
            const release = holdFolder?.(path);
            try { return await work(); }
            finally { release?.(); }
        },
        /** Git itself refuses changed and untracked files, unless `force`. It cannot do that for submodules. */
        remove:(common: string, path: string, force: boolean) => git.removeWorktree(common,path,force),
    };
}
export type WorkingCopies = ReturnType<typeof createWorkingCopies>;
