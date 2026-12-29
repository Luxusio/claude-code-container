import { checkoutOf, checkoutState, connect, disconnect, locate, movedTo, open, openTree, projectOf, ProjectError, release, relink } from "../domain/registry.js";
import type { Checkout, CheckoutState, FolderIdentity, KnownFolder, Project } from "../domain/registry.js";
import type { Clock, Drives, ProjectFolders, ProjectStore } from "../ports/store.js";

export function createProjects(store: ProjectStore, folders: ProjectFolders, clock: Clock, drives: Drives) {
    const stateOf = ({path,identity}: KnownFolder) => drives.isAway(path) ? "away" : checkoutState({path,identity},folders.observe);
    /** What was seen last of each folder. It counts while its drive is asked again, so that nobody waits for that. */
    const seen = new Map<string,CheckoutState>();
    function lastState(folder: KnownFolder) {
        const key = folder.path + "\0" + folder.identity.inode;
        const state = !drives.isAway(folder.path) && drives.isPending(folder.path) && seen.get(key) || stateOf(folder);
        if (state !== "away") seen.set(key,state);
        return state;
    }
    /** The same with the path where it is now: where it was, or at or below one of `places`. */
    function whereNow(folder: KnownFolder, places: readonly string[]) {
        const state = lastState(folder);
        return {state,path:state === "ready" ? folder.path : state === "away" ? undefined : movedTo(folder,places,folders.observe)};
    }
    /** What Git said last about each folder. One on a drive that is away stays with its repository. */
    const trees = new Map<string,ReturnType<ProjectFolders["tree"]>>();
    /** Looks at the folder only for who asks for its state, and once. Most callers take one project out of the list, and there can be hundreds. */
    function shownCheckout(checkout: Checkout) {
        let state: CheckoutState | undefined;
        return {id:checkout.id,path:checkout.path,...(checkout.earlier ? {earlier:checkout.earlier} : {}),get state() { return state ??= lastState(checkout); }};
    }
    const describe = (project: Project) => ({...project,checkouts:project.checkouts.map(shownCheckout)});
    /** The user opens or connects it. */
    function opened(path: string) {
        const folder = folders.canonical(path);
        drives.answered(folder);
        return folder;
    }
    /** A project in a new folder. The folder goes again if the project cannot be saved, so another try gets the same name. */
    function begin(path: string, change: (project: Project) => void = () => {}) {
        try {
            const folder = opened(path);
            return store.update(registry => {
                const {project} = open(registry,folder,folders.observe,clock.id,clock.now());
                change(project);
                return describe(project);
            });
        } catch (error) {
            folders.discard(path);
            throw error;
        }
    }
    return {
        /** Before the states of many folders are read. Without it a drive that is gone is noticed only by waiting for it. */
        look:async () => drives.look(store.read().projects.flatMap(p => p.checkouts)),
        list: (archived = false) => store.read().projects.filter(p => archived || !p.archived).map(describe),
        /** The same for the page, which shows another working tree of a repository with the project of that repository. */
        shown: (archived = false) => store.read().projects.filter(p => archived || !p.archived).map(describe).map(project => ({...project,checkouts:project.checkouts.map(c => {
            const {state} = c;
            if (state !== "away" && !drives.isPending(c.path)) trees.set(c.id,state === "ready" && !project.loose ? folders.tree(c.path) : undefined);
            const tree = trees.get(c.id);
            return {...c,...(tree ? {origin:tree.origin,...(tree.branch === undefined ? {} : {branch:tree.branch})} : {})};
        })})),
        /** All projects, with the place where each folder really is. A folder that was moved and not connected again is found if it
         *  is now at or below one of `places`. `recorded` is the path that the project still has, `earlier` are those before it. */
        located: (places: readonly string[]) => store.read().projects.map(project => ({...project,checkouts:project.checkouts.map(c => {
            const now = whereNow(c,places), state = now.path === undefined ? now.state : "ready" as const;
            return {id:c.id,path:now.path ?? c.path,recorded:c.path,earlier:c.earlier ?? [],identity:c.identity,state};
        })})),
        /** Path where this folder is now: where it was, or at or below one of `places`. Undefined if it is at none of them, or if its drive does not answer or was not asked yet. */
        whereIs:(folder: KnownFolder, places: readonly string[]) => whereNow(folder,places).path,
        /** Project of an exact, already canonical folder. Registers nothing. */
        find: (path: string) => locate(store.read(),path,folders.observe),
        /** Stores the list of an earlier version, if that has not happened yet. What it is read from goes away with this server. */
        keep: () => store.update(() => undefined),
        /** Whoever opens the folder of a session without a project wants it as a project, and its sessions go with it.
         *  `name` and `loose` are for a project that begins with this. One that is there already keeps its own. */
        open(path: string, name?: string, loose = false) {
            const folder = opened(path), tree = loose ? undefined : folders.tree(folder.path);
            // A folder alone can claim anything. Only one that its repository knows gets into the project of that.
            const origin = tree?.sure ? opened(tree.origin) : undefined;
            return store.update(registry => {
                const known = registry.projects.length;
                const found = origin ? openTree(registry,folder,origin,folders.observe,clock.id,clock.now()) : open(registry,folder,folders.observe,clock.id,clock.now());
                const isNew = registry.projects.length > known;
                if (name && isNew && !origin) found.project.name = name;
                if (!loose) delete found.project.loose;
                else if (isNew) found.project.loose = true;
                return found;
            });
        },
        /** A folder of CCC itself that needs a terminal. The page lists no project for it. */
        own(path: string, name: string) {
            const folder = opened(path);
            return store.update(registry => {
                const {project} = open(registry,folder,folders.observe,clock.id,clock.now());
                Object.assign(project,{name,loose:true});
                return project.id;
            });
        },
        /** Projects made for a session without one, whose folder is still as it was made. */
        untouched: () => store.read().projects.filter(p => p.loose && !p.archived && p.checkouts.length === 1
            && stateOf(p.checkouts[0]) === "ready" && folders.isFresh(p.checkouts[0].path) && folders.empty(p.checkouts[0].path)).map(describe),
        /** A new folder of its own, for a session without a project. */
        loose:() => begin(folders.fresh(clock.now()),project => { project.loose = true; }),
        /** A project that begins with an empty folder of its own. */
        create:(name: string) => begin(folders.named(name)),
        connect(project: string, path: string) {
            const folder = opened(path);
            return store.update(registry => { connect(registry,project,folder,folders.observe,clock.id); return describe(projectOf(registry,project)); });
        },
        relink(project: string, checkout: string, path: string) {
            const folder = opened(path);
            return store.update(registry => { relink(registry,project,checkout,folder,folders.observe); return describe(projectOf(registry,project)); });
        },
        disconnect: (project: string, checkout: string) =>
            store.update(registry => { disconnect(registry,project,checkout); return describe(projectOf(registry,project)); }),
        /** Ends the connection of a deleted folder in one step, only if it still leads to the folder with this identity. */
        release: (project: string, checkout: string, identity: FolderIdentity) =>
            store.update(registry => release(registry,project,checkout,identity)),
        /** Hides the project. Sessions, worktrees and files are not touched. */
        archive: (project: string, archived: boolean) =>
            store.update(registry => { const p = projectOf(registry,project); p.archived = archived; return describe(p); }),
        rename: (project: string, name: string) =>
            store.update(registry => { const p = projectOf(registry,project); p.name = name; return describe(p); }),
        /** Only for a request of the user. No step, plugin or agent gets this. */
        trust: (project: string, trusted: boolean) =>
            store.update(registry => { const p = projectOf(registry,project); if (trusted) p.trusted = true; else delete p.trusted; return describe(p); }),
        trusts: (project: string) => projectOf(store.read(),project).trusted === true,
        /** The only way from IDs to a working folder. Checked again on every use. `startFolder` recognises the folder after a move. */
        resolve(projectId: string, checkoutId?: string, relative = ".") {
            const project = projectOf(store.read(),projectId);
            const checkout = checkoutOf(project,checkoutId);
            const state = stateOf(checkout);
            if (state === "away") throw new ProjectError("folder-away","The drive of this folder does not answer. Connect it again, then try again.");
            if (state === "missing") throw new ProjectError("folder-missing","The folder was moved or deleted. Connect its new location.");
            if (state === "replaced") throw new ProjectError("folder-replaced","A different folder is at this path now. Connect it again to use it.");
            const cwd = folders.within(checkout.path,relative), {path,identity} = folders.canonical(cwd);
            return {project,checkout,cwd,startFolder:{path,identity}};
        },
    };
}
export type Projects = ReturnType<typeof createProjects>;
