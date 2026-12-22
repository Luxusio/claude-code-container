import { objections, releaseFirst, RepositoryError, type GitLink } from "../domain/index.js";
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
/** Not exported, so nothing but `look` can answer with it. */
const looked = Symbol();
/** Proof that a folder was looked at, that nothing speaks against its removal and that the user saw what goes with it.
 *  Only `clear` makes one. */
class Cleared {
    /** An object that only looks the same is refused. */
    protected readonly cleared = true;
    constructor(readonly common: string, readonly folder?: {path: string; force: boolean}, readonly branch?: {name: string; at: string}) {}
}
export type Removal = Cleared;
/** What the user was shown before agreeing. */
export interface Agreed { head?: string; contents?: string; missing?: boolean }
export interface ClearOptions {
    /** Git calls the rest of an unfinished checkout a change. */
    unfinished?: boolean;
    /** The removal was cut off and has already changed the folder. `last`: the commit of its branch. */
    begun?: {last?: string};
}
type Decision = {removal: Removal; refused?: undefined} | {removal?: undefined; refused: {code: string; message: string}};
/** Place, making, inspection and removal of working copies, for the Git panel and the repositories alike. */
export function createWorkingCopies({git,places,projects,sessionsIn,outsideUsers,holdFolder}: Needed) {
    const place = (common: string, branch: string) => places.beside(common,branch);
    /** Everything that a removal of this folder could destroy or disturb. `objections` decides on `facts`. */
    async function look(path: string, {links,gone,branch,checkout}: LookOptions) {
        const missing = !places.exists(path);
        const status = links ? await git.status(path) : undefined;
        const newBranch = branch !== undefined && (!status || status.branch === branch);
        const rest = status ? await git.leftovers(path,newBranch ? branch : undefined) : undefined;
        const registered = gone && !rest ? await git.registeredWork(gone,path) : undefined;
        const submoduleWork = rest?.submoduleWork ?? registered?.work ?? [];
        const common = links?.common ?? gone;
        const worktrees = common === undefined ? [] : (await git.worktrees(common)).map(w => w.path);
        // A connected folder can be here although its project still has the place where it was before.
        const known = [path,...worktrees];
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
        const {here:sessions,unlocated} = await sessionsIn(path,known,checkout);
        let outside = 0;
        // The ccc command and its containers go by the path that a folder had when they started.
        const used = new Set([path,...[...affected].flatMap(c => [c.path,c.recorded])]);
        if (!missing) for (const folder of used) outside += await outsideUsers(folder);
        const ignored = [...rest?.ignored ?? []].sort(), tags = [...rest?.lost ?? registered?.lost ?? []].sort();
        return {[looked]:true as const,path,branch:newBranch ? branch : undefined,registration:registered !== undefined,
            status,newBranch,commits:rest?.commits ?? [],submodules:rest?.submodules ?? false,
            /** Edited files that Git was told not to look at. */
            hidden:rest?.hidden ?? [],
            /** Files that Git ignores, and commits that are lost with their submodule or clone. The user has to see all of
             *  them, and the sessions that may work here although CCC cannot find their start folder. `contents` changes with any. */
            ignored,tags,unlocated,contents:places.digest(JSON.stringify([ignored,tags,unlocated.map(s => s.id).sort()])),
            /** Sessions of CCC. `facts` counts those of others too. */
            sessions,
            /** How the connected folders below can be released, and the project that has no other folder than this one. */
            release:releaseFirst(below.map(c => ({...c,alone:!elsewhere.has(c.project)}))),
            onlyOf:here.find(c => c.only)?.name,
            facts:{missing,unfinished:false,replaced:false,broken:false,
                locked:!!links && git.locked(links.directory),operation:links && git.operation(links.directory),changes:(status?.changes ?? 0) + (rest?.hidden.length ?? 0),
                unpushed:rest?.unpushed ?? 0,submoduleWork,unreadable:rest?.unreadable ?? registered?.unreadable ?? [],
                nested:[...folders,...(rest?.nested ?? []).filter(name => !named.has(name))],
                sessions:sessions.length + outside,lastFolder:here.some(c => c.only)}};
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
        look,
        /** No session starts in this folder or below it while `work` looks at it once more and removes it. Refused while one is starting. */
        async vacate<T>(path: string, work: () => Promise<T>): Promise<T> {
            const release = holdFolder?.(path);
            try { return await work(); }
            finally { release?.(); }
        },
        /** Turns a look into the permission to remove, or says why not. */
        clear(common: string, seen: Awaited<ReturnType<typeof look>>, agreed: Agreed, {unfinished = false,begun}: ClearOptions = {}): Decision {
            const {facts,status,path,branch} = seen;
            const [objection] = objections(facts);
            if (objection) return {refused:objection};
            const otherwise = agreed.missing !== undefined && facts.missing !== agreed.missing;
            // Without a status nobody has looked into the folder.
            const moved = !facts.missing && (!status || (!begun && status.head !== agreed.head));
            // Ignored files and some commits are deleted with the folder, and only the user can know whether an unlocated session
            // works in it. The user must have agreed to exactly these.
            const unseen = seen.ignored.length + seen.tags.length + seen.unlocated.length > 0 && seen.contents !== agreed.contents;
            if (otherwise || moved || unseen)
                return {refused:{code:"changed",message:"This working copy changed since you looked at it. Check it again."}};
            // Git itself refuses changed and untracked files, unless forced. It cannot do that for submodules, which `look` checked.
            const force = seen.submodules || unfinished || begun !== undefined;
            const folder = facts.missing && !seen.registration ? undefined : {path,force};
            const at = status?.head ?? begun?.last;
            return {removal:new Cleared(common,folder,branch !== undefined && at ? {name:branch,at} : undefined)};
        },
        /** Deletes the folder, and its branch only if the look did not count that as a place that keeps the commits. */
        async remove({common,folder,branch}: Removal) {
            if (folder) await git.removeWorktree(common,folder.path,folder.force);
            if (branch) await git.deleteBranch(common,branch.name,branch.at);
        },
        /** Makes a new branch and folder, and can take back exactly what it made. */
        maker(common: string) {
            let branch: {name: string; at: string} | undefined, folder: string | undefined;
            return {
                async addBranch(name: string, at: string) {
                    await git.createBranch(common,name,at);
                    branch = {name,at};
                },
                /** `by`: the branch, or what makes the folder in another way. */
                async addFolder(path: string, by: string | (() => Promise<void>)) {
                    // Git also fills an empty folder of somebody else.
                    if (places.exists(path)) throw new RepositoryError("folder-in-way","A folder is already at " + path + ". Move it or choose another branch name.",{path});
                    if (typeof by === "string") await git.addWorktree(common,path,by);
                    else await by();
                    folder = path;
                },
                madeFolder:() => folder !== undefined,
                /** `force`: the files are not complete. The caller has checked that nobody used the folder. */
                async takeBack(force: boolean) {
                    if (folder !== undefined) await git.removeWorktree(common,folder,force);
                    folder = undefined;
                    if (branch) await git.deleteBranch(common,branch.name,branch.at);
                    branch = undefined;
                },
            };
        },
    };
}
export type WorkingCopies = ReturnType<typeof createWorkingCopies>;
export type Seen = Awaited<ReturnType<WorkingCopies["look"]>>;
