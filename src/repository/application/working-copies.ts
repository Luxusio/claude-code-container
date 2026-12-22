import type { KnownFolder } from "../../project/domain/index.js";
import { isSame, objections, releaseFirst, RepositoryError, type Copy, type GitLink } from "../domain/index.js";
import type { Ports } from "../ports/index.js";

type Needed = Pick<Ports,"git" | "places" | "store" | "projects" | "sessionsIn" | "outsideUsers" | "holdFolder" | "beforeRemove" | "removals">;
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
/** What becomes of a branch when its copy goes. `unknown`: Git could not answer, so CCC leaves the branch as it is. */
export type BranchEnd = "deleted" | "kept" | "unknown";
/** Proof that a branch made by CCC still points at the commit that was checked with its copy, that nothing else uses it and
 *  that another ref holds its commits too. Only `checkBranch` makes one. */
class Spare {
    protected readonly spare = true;
    constructor(readonly common: string, readonly name: string, readonly at: string) {}
}
/** `end` is undefined if there is no such branch. */
export interface BranchCheck { end?: BranchEnd; deletion?: Spare }
/** Proof that a folder was looked at, that nothing speaks against its removal and that the user saw what goes with it.
 *  Only `clear` makes one. */
class Cleared {
    /** An object that only looks the same is refused. */
    protected readonly cleared = true;
    constructor(readonly common: string, readonly path: string, readonly folder?: {force: boolean}, readonly deletion?: Spare) {}
}
export type Removal = Cleared;
/** What the user was shown before agreeing. */
export interface Agreed { head?: string; contents?: string; missing?: boolean; deletesBranch?: boolean }
export interface ClearOptions {
    /** Git calls the rest of an unfinished checkout a change. */
    unfinished?: boolean;
    /** The removal was cut off and has already changed the folder. */
    begun?: boolean;
    /** Deletes this branch with the folder. */
    deletion?: Spare;
}
type Decision = {removal: Removal; refused?: undefined} | {removal?: undefined; refused: {code: string; message: string}};
/** Place, making, inspection and removal of working copies, for the Git panel and the repositories alike. */
export function createWorkingCopies({git,places,store,projects,sessionsIn,outsideUsers,holdFolder,beforeRemove,removals}: Needed) {
    const place = (common: string, branch: string) => places.beside(common,branch);
    /** The record of the copy in this folder. A complete copy is known by the folder itself, wherever that was moved. */
    function copyAt(path: string) {
        const {copies} = store.read(), now = places.identity(path);
        return copies.find(c => isSame(c.identity,now)) ?? copies.find(c => c.path === path);
    }
    type Connected = ReturnType<typeof connections>[number];
    const connections = () => projects.list(true).flatMap(p => p.checkouts.map(c =>
        ({...c,project:p.id,name:p.name,archived:p.archived,alone:p.checkouts.length === 1})));
    /** Where this connection is in a folder that was at the `earlier` paths before, if it is there. Its own path is only corrected
     *  when the user connects it again, not when a folder around it moves. */
    function placeIn({path,earlier}: {path: string; earlier: string[]}, connected: Connected) {
        if (connected.path === path || places.below(path,connected.path)) return connected.path;
        // Its directory is still where it was, so it did not go along.
        if (connected.state === "ready") return undefined;
        const found = projects.placeIn(connected.project,connected.id,path);
        if (found !== undefined) return found;
        // A folder that was copied to another disk consists of other directories. Then only the paths tell.
        const before = earlier.find(folder => places.below(folder,connected.path));
        return before === undefined ? undefined : path + connected.path.slice(before.length);
    }
    /** The connections of this folder and of those below it, each with the place where it is now, and all of their earlier paths. */
    function connectedIn(path: string, copy?: Copy) {
        const rest = new Set(connections()), found: (Connected & {place: string})[] = [];
        const folders = [{path,earlier:copy ? [copy.path,...copy.former ?? []] : []}];
        // Every folder that is found can have others below it that only know one of its earlier paths. They join the loop.
        for (const folder of folders) for (const connected of rest) {
            const at = placeIn(folder,connected);
            if (at === undefined) continue;
            rest.delete(connected);
            found.push({...connected,place:at});
            folders.push({path:at,earlier:[connected.path,...connected.former ?? []]});
        }
        const former = [...new Set(folders.flatMap(f => f.earlier))].filter(earlier => !folders.some(f => f.path === earlier));
        return {found,former};
    }
    /** Containers and sessions of the ccc command keep the path that they began at, so a folder has to be known by all of its names. */
    function knownAs(path: string): KnownFolder & {connected: (Connected & {place: string})[]} {
        const copy = copyAt(path), {found,former} = connectedIn(path,copy);
        const checkouts = found.map(({project,id}) => ({project,id}));
        if (copy?.checkout) checkouts.push({project:copy.project,id:copy.checkout});
        return {path,checkouts,former,connected:found};
    }
    /** Throws while another feature needs this folder or one below it. */
    async function askOthers(path: string) {
        const {checkouts,former} = knownAs(path);
        await beforeRemove?.({path,checkouts,former});
    }
    /** Everything that a removal of this folder could destroy or disturb. `objections` decides on `facts`. */
    async function look(path: string, {links,gone,branch,checkout}: LookOptions) {
        const missing = !places.exists(path);
        const known = knownAs(path);
        const status = links ? await git.status(path) : undefined;
        const newBranch = branch !== undefined && (!status || status.branch === branch);
        const rest = status ? await git.leftovers(path,newBranch ? branch : undefined) : undefined;
        const registered = gone && !rest ? await git.registeredWork(gone,path) : undefined;
        const submoduleWork = rest?.submoduleWork ?? registered?.work ?? [];
        // Other tasks may work further down, for example in .claude/worktrees.
        const here = connections().filter(c => c.id === checkout?.id || known.connected.some(k => k.id === c.id && k.place === path));
        const below = missing ? [] : known.connected.filter(c => c.place !== path && places.identity(c.place));
        const worktrees = links ? (await git.worktrees(links.common)).map(w => w.path).filter(p => places.below(path,p) && places.exists(p)) : [];
        const folders = [...new Set([...below.map(c => c.place),...worktrees])], listed = new Set(folders.map(folder => folder.slice(path.length + 1)));
        const sessions = await sessionsIn(path,[...known.checkouts,...checkout ? [checkout] : []]);
        let outside = 0;
        if (!missing) for (const folder of new Set([path,...below.map(c => c.place),...known.former])) outside += await outsideUsers(folder);
        const ignored = [...rest?.ignored ?? []].sort(), tags = [...rest?.lost ?? registered?.lost ?? []].sort();
        return {[looked]:true as const,path,registration:registered !== undefined,
            status,newBranch,commits:rest?.commits ?? [],submodules:rest?.submodules ?? false,
            /** Edited files that Git was told not to look at. */
            hidden:rest?.hidden ?? [],
            /** Files that Git ignores, and commits that are lost with their submodule or clone. The user has to see all of
             *  them, and `contents` changes with any. */
            ignored,tags,contents:places.digest(JSON.stringify([ignored,tags])),
            /** Sessions of CCC. `facts` counts those of others too. */
            sessions,
            /** How the connected folders below can be released, and the project that has no other folder than this one. */
            release:releaseFirst(below),onlyOf:here.find(c => c.alone)?.name,
            facts:{missing,unfinished:false,replaced:false,remains:false,broken:false,
                locked:!!links && git.locked(links.directory),operation:links && git.operation(links.directory),changes:(status?.changes ?? 0) + (rest?.hidden.length ?? 0),
                unpushed:rest?.unpushed ?? 0,submoduleWork,users:rest?.users ?? registered?.users ?? [],unreadable:rest?.unreadable ?? registered?.unreadable ?? [],
                nested:[...folders,...(rest?.nested ?? []).filter(name => !listed.has(name))],
                sessions:sessions.length + outside,lastFolder:here.some(c => c.alone)}};
    }
    const patch = (id: string, change: Partial<Copy>) => store.update(records => { Object.assign(records.copies.find(c => c.id === id) ?? {},change); });
    /** The record of the copy at this path. Undefined for a folder of the user, also if a copy was there before. */
    async function recordOf(common: string, path: string) {
        const copy = copyAt(path);
        if (!copy || !places.exists(path)) return undefined;
        // The identity is only known when a copy is complete.
        const isOurs = copy.state === "planned" ? (await git.worktrees(common)).find(w => w.path === path)?.branch === copy.branch
            : isSame(copy.identity,places.identity(path));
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
    /**
     * The record of a copy says that its removal began, whichever panel asked, so the repositories panel can finish one that breaks off.
     * `last`: the commit of the branch that the caller deletes afterwards.
     */
    async function removeFolder(common: string, path: string, force: boolean, last?: string) {
        const copy = await recordOf(common,path);
        if (!copy) return git.removeWorktree(common,path,force);
        const {id,state} = copy;
        const begun = {state:"removing" as const,path,last:last ?? await safeEnd(copy),identity:places.identity(path)};
        // An unfinished copy stays one, so that its files are compared one by one again if this breaks off.
        if (state !== "planned") patch(id,begun);
        try { await git.removeWorktree(common,path,force); }
        catch (error) {
            // After an unknown outcome some files may be gone, or go still, so the next try has to go on with the removal.
            const isUnknown = (error as {code?: string}).code === "unconfirmed";
            // Only a copy that Git left whole is what it was. Everything else is a removal that has to go on.
            if (!isUnknown && await isWhole(path)) patch(id,{state,last:copy.last});
            else if (git.link(path).kind !== "worktree") patch(id,begun);
            throw error;
        }
        // The user removed only the folder, so its branch stays.
        if (last === undefined && state !== "planned") patch(id,{state:"ready",last:undefined});
    }
    /** What becomes of this branch without the copy at `path`. `checked`: the commit that the check of the copy found there, if the
     *  branch may go at all. Asked anew every time, because the other places of its commits can be gone since an earlier look. */
    async function checkBranch(common: string, name: string, path: string, checked?: string): Promise<BranchCheck> {
        if (!places.exists(common)) return {end:"unknown"};
        try {
            const commit = await git.branch(common,name);
            if (commit === undefined) return {};
            // What stays in any case needs no further question, which could fail.
            if (commit !== checked) return {end:"kept"};
            const isUsed = (await git.worktrees(common)).some(w => w.branch === name && w.path !== path);
            if (isUsed || !await git.heldElsewhere(common,name,commit)) return {end:"kept"};
            return {end:"deleted",deletion:new Spare(common,name,commit)};
        } catch (error) {
            if (!(error instanceof RepositoryError)) throw error;
            return {end:"unknown"};
        }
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
        checkBranch,
        removals,
        /** Throws while something else of CCC still needs this folder. */
        async checkUnneeded(path: string) { await askOthers(path); },
        /** Sessions of the ccc command and containers that use this folder itself. */
        async outside(path: string) {
            const {former = []} = projects.list(true).flatMap(p => p.checkouts).find(c => c.path === path) ?? {};
            let count = 0;
            for (const place of [path,...former]) count += await outsideUsers(place);
            return count;
        },
        /** The only way to a removal. No session starts in this folder or below it while `work` looks at it once more and removes it.
         *  Refused while one is starting, or while something else of CCC needs the folder: a container may run on for a folder
         *  that is disconnected or gone. */
        async vacate<T>(path: string, work: () => Promise<T>): Promise<T> {
            const release = holdFolder?.(path);
            try {
                return await removals.during(path,async () => {
                    await askOthers(path);
                    return work();
                });
            }
            finally { release?.(); }
        },
        /** Turns a look into the permission to remove, or says why not. */
        clear(common: string, seen: Awaited<ReturnType<typeof look>>, agreed: Agreed, options: ClearOptions = {}): Decision {
            const {unfinished = false,begun = false,deletion} = options;
            const {facts,status,path} = seen;
            const [objection] = objections(facts);
            if (objection) return {refused:objection};
            const otherwise = agreed.missing !== undefined && facts.missing !== agreed.missing;
            // Without a status nobody has looked into the folder.
            const moved = !facts.missing && (!status || (!begun && status.head !== agreed.head));
            // Ignored files and some commits are deleted with the folder, so the user must have agreed to exactly these.
            const unseen = seen.ignored.length + seen.tags.length > 0 && seen.contents !== agreed.contents;
            // The user was told that the branch stays.
            const untold = agreed.deletesBranch === false && deletion !== undefined;
            if (otherwise || moved || unseen || untold)
                return {refused:{code:"changed",message:"This working copy changed since you looked at it. Check it again."}};
            // Git itself refuses changed and untracked files, unless forced. It cannot do that for submodules, which `look` checked.
            const force = seen.submodules || unfinished || begun;
            const folder = facts.missing && !seen.registration ? undefined : {force};
            return {removal:new Cleared(common,path,folder,deletion)};
        },
        /** Deletes the folder, and its branch only with the permission for that. Answers what became of that branch. */
        async remove({common,path,folder,deletion}: Removal): Promise<BranchEnd | undefined> {
            if (folder) await removeFolder(common,path,folder.force,deletion?.at);
            if (!deletion) return undefined;
            // Removing the folder can take minutes, so the other places of the commits are looked up again.
            const now = await checkBranch(common,deletion.name,path,deletion.at);
            if (!now.deletion) return now.end;
            return await git.deleteBranch(common,now.deletion.name,now.deletion.at) ? "deleted" : "kept";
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
                    if (folder !== undefined) await removeFolder(common,folder,force,branch?.at);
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
