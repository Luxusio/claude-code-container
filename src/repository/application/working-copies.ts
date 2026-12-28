import { isSame, objections, releaseFirst, RepositoryError, type Copy, type GitLink, type LeftContainer, type WorkFacts } from "../domain/index.js";
import type { Ports } from "../ports/index.js";
import { heldWork, type Links } from "./held-work.js";

type Needed = Pick<Ports,"git" | "places" | "store" | "projects" | "sessionsIn" | "outsideUsers" | "holdFolder" | "beforeRemove" | "removals" | "containers">;
export interface LookOptions {
    /** Leave out what is behind the links, for example of a folder that is not the expected one. */
    links?: Links;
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
    constructor(readonly common: string, readonly path: string, readonly folder?: {force: boolean}, readonly deletion?: Spare,
        readonly containers: ReadonlyMap<string,string[]> = new Map()) {}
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
export function createWorkingCopies({git,places,store,projects,sessionsIn,outsideUsers,holdFolder,beforeRemove,removals,containers}: Needed) {
    const place = (common: string, branch: string) => places.beside(common,branch);
    /** Whether this folder is the copy, wherever it was moved. A path alone does not tell: another folder can be there now. */
    const isCopy = (copy: Copy, folder: string, link: GitLink) => isSame(copy.identity,places.identity(folder))
        || (link.kind === "worktree" && isSame(copy.registration,places.identity(link.directory)));
    /** The record of the copy in this folder. Its path only counts until it is complete, and when there is nothing at the path. */
    function copyAt(path: string) {
        const {copies} = store.read(), now = places.identity(path), link = git.link(path);
        return copies.find(c => isCopy(c,path,link)) ?? copies.find(c => c.path === path && (!now || !c.identity));
    }
    type Connected = ReturnType<typeof connections>[number];
    /** `known`: places to look for folders that were moved. */
    const connections = (known: string[]) => projects.located(known).flatMap(({id,name,archived,checkouts}) =>
        checkouts.map(c => ({...c,project:id,name,archived,only:checkouts.length === 1})));
    /** Where this connection leads in a folder that was at the `earlier` paths before, if it leads there. */
    function placeIn({path,earlier}: {path: string; earlier: string[]}, connected: Connected) {
        if (connected.path === path || places.below(path,connected.path)) return connected.path;
        // Its directory is known to be somewhere else.
        if (connected.state === "ready") return undefined;
        // It was renamed too, or copied to another disk, where it is another directory. Its project still has it in this folder.
        const before = earlier.find(folder => places.below(folder,connected.recorded));
        return before === undefined ? undefined : path + connected.recorded.slice(before.length);
    }
    /** This folder and the connected ones below it, by all that names them. What knows a folder only by its path, such as a ccc
     *  command, keeps the path that the folder had when it started. */
    function knownAs(path: string, all = connections([path])) {
        const copy = copyAt(path), rest = new Set(all), found: Connected[] = [];
        const folders = [{path,earlier:copy ? [copy.path,...copy.earlier ?? []] : []}];
        // Every folder that is found can have others below it that only know one of its earlier paths. They join the loop.
        for (const folder of folders) for (const connected of rest) {
            const place = placeIn(folder,connected);
            if (place === undefined) continue;
            rest.delete(connected);
            found.push({...connected,path:place});
            folders.push({path:place,earlier:[connected.recorded,...connected.earlier]});
        }
        const ids = found.map(({project,id}) => ({project,id}));
        if (copy?.checkout) ids.push({project:copy.project,id:copy.checkout});
        return {found,folders,connections:ids};
    }
    /** Everything that a removal of this folder could destroy or disturb. `objections` decides on `facts`. */
    async function look(path: string, {links,gone,branch,checkout}: LookOptions) {
        const missing = !places.exists(path);
        const held = links ? await heldWork(git,path,links,{branch}) : undefined, status = held?.status, rest = held?.rest;
        const newBranch = held ? held.newBranch : branch !== undefined;
        const registered = gone && !held ? await git.registeredWork(gone,path) : undefined;
        const work: WorkFacts = held?.facts ?? {locked:false,changes:0,unpushed:0,submoduleWork:registered?.work ?? [],
            users:registered?.users ?? [],unreadable:registered?.unreadable ?? [],nested:[]};
        const common = links?.common ?? gone;
        const worktrees = common === undefined ? [] : (await git.worktrees(common)).filter(w => !w.away).map(w => w.path);
        // A connected folder can be here although its project still has the place where it was before.
        const known = [path,...worktrees];
        const all = connections(known), own = knownAs(path,all);
        // Other tasks may work further down, for example in .claude/worktrees.
        const at = own.found.filter(c => c.path === path);
        const here = [...at,...all.filter(c => c.id === checkout?.id)];
        const below = missing ? [] : own.found.filter(c => c.path !== path && (c.state === "away" || places.identity(c.path)));
        // Taking one of them from its project is not enough if the project has no folder elsewhere.
        const affected = new Set([...at,...below].map(c => c.id));
        const elsewhere = new Set(all.filter(c => !affected.has(c.id)).map(c => c.project));
        const inner = worktrees.filter(p => places.below(path,p) && places.exists(p));
        const folders = [...new Set([...below.map(c => c.path),...inner])];
        const named = new Set(folders.map(folder => folder.slice(path.length + 1)));
        const {here:sessions,unlocated} = await sessionsIn(path,known,[...own.connections,...checkout ? [checkout] : []]);
        let outside = 0, containersUnknown = false;
        // The ccc command and its containers go by the path that a folder had when they started.
        const used = new Set(own.folders.flatMap(f => [f.path,...f.earlier]));
        if (!missing) for (const folder of used) {
            const users = await outsideUsers(folder);
            if (users === "unknown") containersUnknown = true; else outside += users;
        }
        // By the path that the folder had when they were made. Somebody else may have a folder and containers there now.
        const {copies} = store.read(), copy = copyAt(path), ownIds = new Set(own.connections.map(c => c.id));
        const isFree = (folder: string) => !places.isAway(folder) && !places.exists(folder) && !all.some(c => c.recorded === folder && !ownIds.has(c.id))
            && !copies.some(c => c.path === folder && c.id !== copy?.id);
        const before = own.folders.filter(f => f.path === path).flatMap(f => f.earlier).filter(isFree);
        const stopped = containersUnknown ? undefined : await containers?.stopped([...new Set([path,...before])]);
        const names = [...stopped?.values() ?? []].flat();
        const ignored = [...rest?.ignored ?? []].sort(), tags = [...rest?.lost ?? registered?.lost ?? []].sort();
        return {[looked]:true as const,path,registration:registered !== undefined,
            status,newBranch,commits:rest?.commits ?? [],submodules:rest?.submodules ?? false,
            /** Edited files that Git was told not to look at. */
            hidden:rest?.hidden ?? [],
            /** Files that Git ignores, and commits that are lost with their submodule or clone. The user has to see all of
             *  them, the sessions that may work here although CCC cannot find a folder of theirs, and the containers that go with
             *  the folder. `contents` changes with any. */
            ignored,tags,unlocated,contents:places.digest(JSON.stringify([ignored,tags,unlocated.map(s => s.id).sort(),...(names.length ? [names] : [])])),containers:names,stopped,
            /** Sessions of CCC. `facts` counts those of others too. */
            sessions,
            /** How the connected folders below can be released, and the project that has no other folder than this one. */
            release:releaseFirst(below.map(c => ({...c,alone:!elsewhere.has(c.project)}))),
            onlyOf:here.find(c => c.only)?.name,
            facts:{...work,missing,unfinished:false,replaced:false,remains:false,broken:false,
                nested:[...folders,...work.nested.filter(name => !named.has(name))],
                sessions:sessions.length + outside,containersUnknown,lastFolder:here.some(c => c.only)}};
    }
    /** Throws while something else of CCC needs this folder. */
    async function checkNeeded(path: string) {
        const {connections,folders} = knownAs(path);
        const earlier = new Set(folders.flatMap(f => f.earlier));
        for (const {path} of folders) earlier.delete(path);
        await beforeRemove?.({path,connections,earlier:[...earlier]});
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
        const begun = {state:"removing" as const,path,last:last ?? await safeEnd({...copy,path}),identity:places.identity(path)};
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
        isCopy,
        /** The branch that CCC made for the shared copy in this folder, and the remote branch that it stands for. */
        standIn(path: string) {
            const copy = copyAt(path);
            return copy?.shared && copy.upstream ? {branch:copy.branch,upstream:copy.upstream} : undefined;
        },
        /** The same place, or the next one that nobody uses. */
        vacant(common: string, branch: string, taken: string[]) {
            const first = place(common,branch);
            let path = first;
            for (let n = 2; places.exists(path) || taken.includes(path); n++) path = first + "-" + n;
            return path;
        },
        look,
        checkNeeded,
        checkBranch,
        removals,
        /** Sessions of the ccc command and containers that use this folder itself. `unknown`: none is known, but the containers cannot be asked. */
        async outside(path: string) {
            const names = knownAs(path).folders.filter(f => f.path === path).flatMap(f => [path,...f.earlier]);
            const users: (number | "unknown")[] = [];
            for (const name of new Set(names)) users.push(await outsideUsers(name));
            const count = users.reduce<number>((sum,one) => one === "unknown" ? sum : sum + one,0);
            return count || (users.includes("unknown") ? "unknown" as const : 0);
        },
        /** The only way to a removal. No session starts in this folder or below it while `work` looks at it once more and removes it.
         *  Refused while one is starting, or while something else of CCC needs the folder: a container may run on for a folder
         *  that is disconnected or gone. */
        async vacate<T>(path: string, work: () => Promise<T>): Promise<T> {
            const release = holdFolder?.(path);
            try {
                return await removals.during(path,async () => {
                    await checkNeeded(path);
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
            // Ignored files and some commits are deleted with the folder, and only the user can know whether an unlocated session
            // works in it. The user must have agreed to exactly these.
            const unseen = seen.ignored.length + seen.tags.length + seen.unlocated.length + seen.containers.length > 0 && seen.contents !== agreed.contents;
            // The user was told that the branch stays.
            const untold = agreed.deletesBranch === false && deletion !== undefined;
            if (otherwise || moved || unseen || untold)
                return {refused:{code:"changed",message:"This working copy changed since you looked at it. Check it again."}};
            // Git itself refuses changed and untracked files, unless forced. It cannot do that for submodules, which `look` checked.
            const force = seen.submodules || unfinished || begun;
            const folder = facts.missing && !seen.registration ? undefined : {force};
            return {removal:new Cleared(common,path,folder,deletion,seen.stopped)};
        },
        /** Deletes the folder with its containers, and its branch only with the permission for that.
         *  Answers what became of that branch, and the containers that stay. */
        async remove({common,path,folder,deletion,containers:stopped}: Removal): Promise<{end?: BranchEnd; containers: LeftContainer[]}> {
            if (folder) await removeFolder(common,path,folder.force,deletion?.at);
            const left: LeftContainer[] = [];
            for (const [place,names] of stopped) left.push(...await containers!.discard(place,names));
            if (!deletion) return {containers:left};
            // Removing the folder can take minutes, so the other places of the commits are looked up again.
            const now = await checkBranch(common,deletion.name,path,deletion.at);
            if (!now.deletion) return {end:now.end,containers:left};
            return {end:await git.deleteBranch(common,now.deletion.name,now.deletion.at) ? "deleted" : "kept",containers:left};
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
