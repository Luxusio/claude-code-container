import { CccError } from "../../failure/domain/index.js";

/** Identifies a directory itself. A path only says where it was last seen. */
export interface FolderIdentity { device: string; inode: string; born: string }
export interface KnownFolder { path: string; identity: FolderIdentity }
export interface Checkout extends KnownFolder {
    id: string;
    /** Where this folder was connected before it moved, also to another disk or computer. What knows a folder only by its path may still run for one of them. */
    earlier?: string[];
}
/** A folder that is about to be deleted or taken from its project, by all that names it: the connections of it and of the folders
 *  below it, also those that ended, and the paths where they were before. */
export interface LeavingFolder { path: string; connections: {project: string; id: string}[]; earlier: string[] }
/** `loose`: a session was started without a project, so CCC made a folder for it. It is a project like any other, only that the
 *  page lists its sessions by themselves. */
export interface Project { id: string; name: string; createdAt: number; archived: boolean; loose?: true;
    /** The user lets automations open sessions and run commands here. Nothing but the user's own request sets it. */
    trusted?: true; checkouts: Checkout[] }
export interface Registry { version: 1; projects: Project[] }
export interface Folder extends KnownFolder { name: string }
/** `away`: its drive does not answer or was not asked yet, so nobody knows what is there. The folder counts as neither gone nor usable. */
export type CheckoutState = "ready" | "missing" | "replaced" | "away";
export type Observe = (path: string) => FolderIdentity | undefined;

export type ProjectErrorCode = "unknown-project" | "unknown-checkout" | "folder-missing" | "folder-away" | "folder-replaced" | "folder-outside"
    | "folder-taken" | "folder-connected" | "folder-invalid" | "folder-file" | "folder-unreadable" | "folder-not-shown" | "name-invalid" | "archived" | "in-use" | "state-newer" | "state-unreadable";
export class ProjectError extends CccError {
    declare readonly code: ProjectErrorCode;
    constructor(code: ProjectErrorCode, message: string, details?: object) {
        super(code,message,{details});
        this.name = "ProjectError";
    }
}

export function sameFolder(a: FolderIdentity, b: FolderIdentity) {
    return a.device === b.device && a.inode === b.inode && a.born === b.born;
}
export function checkoutState(checkout: KnownFolder, observe: Observe): CheckoutState {
    const current = observe(checkout.path);
    // The device number of an external volume changes when it is mounted again.
    return !current ? "missing" : current.inode === checkout.identity.inode && current.born === checkout.identity.born ? "ready" : "replaced";
}

export function projectOf(registry: Registry, id: string) {
    const project = registry.projects.find(p => p.id === id);
    if (!project) throw new ProjectError("unknown-project","Select a registered project.");
    return project;
}
export function checkoutOf(project: Project, id?: string) {
    const checkout = id === undefined ? project.checkouts[0] : project.checkouts.find(c => c.id === id);
    if (!checkout) throw new ProjectError("unknown-checkout","Select a folder connected to this project.");
    return checkout;
}
/** A path can be recorded twice after folders were exchanged. The one that is really there counts. */
export function locate(registry: Registry, path: string, observe: Observe) {
    const all = registry.projects.flatMap(project => project.checkouts.filter(c => c.path === path).map(checkout => ({project,checkout})));
    return all.find(({checkout}) => checkoutState(checkout,observe) === "ready") ?? all[0];
}
/** The directory decides, then the path: a known folder may have taken the place of another one. */
function recognise(registry: Registry, folder: Folder, observe: Observe) {
    const here = locate(registry,folder.path,observe);
    return here && checkoutState(here.checkout,observe) === "ready" ? here : moved(registry,folder) ?? here;
}
/** The same directory under another path: it was moved, or its name was once written in another letter case or Unicode form. */
function moved(registry: Registry, folder: Folder) {
    for (const project of registry.projects) for (const checkout of project.checkouts)
        if (sameFolder(checkout.identity,folder.identity)) return {project,checkout};
}
/** Path where this folder is now, if it was moved to one of these paths or lies at the same place below one.
 *  Only the identity of the folder decides. */
export function movedTo(folder: KnownFolder, places: readonly string[], observe: Observe) {
    if (checkoutState(folder,observe) === "ready") return undefined;
    // The folder itself can have moved, or any folder around it: each end of the old path is looked for in the new place.
    const ends = [...folder.path.matchAll(/[\\/]/g)].map(({index}) => folder.path.slice(index));
    for (const place of places) for (const end of ["",...ends]) {
        const found = observe(place + end);
        if (found && sameFolder(found,folder.identity)) return place + end;
    }
}

/** The connection leads to this folder now. `isMoved`: the user says that it is the one that is gone, although it was copied. Mutates the project and its checkout. */
function lead(project: Project, checkout: Checkout, folder: Folder, isMoved = false) {
    const isSame = checkout.path === folder.path
        ? checkoutState(checkout,() => folder.identity) === "ready"
        : sameFolder(checkout.identity,folder.identity);
    const earlier = isSame || isMoved ? new Set([...checkout.earlier ?? [],checkout.path]) : new Set<string>();
    earlier.delete(folder.path);
    if (earlier.size) checkout.earlier = [...earlier];
    else delete checkout.earlier;
    // The user trusted what was in the folder, and this is another one.
    if (!isSame) delete project.trusted;
    checkout.path = folder.path;
    checkout.identity = folder.identity;
}

/** The user opened this folder. Reuse its project or create one. Mutates the registry. */
export function open(registry: Registry, folder: Folder, observe: Observe, id: () => string, now: number) {
    const known = recognise(registry,folder,observe);
    if (known) {
        lead(known.project,known.checkout,folder);
        known.project.archived = false;
        return known;
    }
    const checkout: Checkout = {id:id(),path:folder.path,identity:folder.identity};
    const project: Project = {id:id(),name:folder.name,createdAt:now,archived:false,checkouts:[checkout]};
    registry.projects.push(project);
    return {project,checkout};
}

/** The same for another working tree of a repository. That is no project of its own but one more folder of the one it was made from.
 *  One that the user has already keeps its project. Mutates the registry. */
export function openTree(registry: Registry, folder: Folder, origin: Folder, observe: Observe, id: () => string, now: number) {
    if (recognise(registry,folder,observe)) return open(registry,folder,observe,id,now);
    const {project} = open(registry,origin,observe,id,now);
    return {project,checkout:connect(registry,project.id,folder,observe,id)};
}

const taken = (project: Project) => new ProjectError("folder-taken","This folder is connected to the project " + project.name + ".");
/** Connect one more folder. A folder belongs to one project at a time. */
export function connect(registry: Registry, projectId: string, folder: Folder, observe: Observe, id: () => string) {
    const project = projectOf(registry,projectId);
    const known = recognise(registry,folder,observe);
    if (known && known.project !== project) throw taken(known.project);
    if (known) {
        lead(known.project,known.checkout,folder);
        return known.checkout;
    }
    const checkout: Checkout = {id:id(),path:folder.path,identity:folder.identity};
    project.checkouts.push(checkout);
    return checkout;
}

/** Point an existing checkout at another folder, after a move CCC could not detect. */
export function relink(registry: Registry, projectId: string, checkoutId: string, folder: Folder, observe: Observe) {
    const project = projectOf(registry,projectId), checkout = checkoutOf(project,checkoutId);
    const known = recognise(registry,folder,observe);
    if (known && known.project !== project) throw taken(known.project);
    if (known && known.checkout !== checkout) throw new ProjectError("folder-connected","This folder is already connected to this project.");
    lead(project,checkout,folder,checkoutState(checkout,observe) === "missing");
    return checkout;
}
export function disconnect(registry: Registry, projectId: string, checkoutId: string) {
    const project = projectOf(registry,projectId);
    const checkout = checkoutOf(project,checkoutId);
    if (project.checkouts.length === 1) throw new ProjectError("in-use","Archive the project instead of removing its last folder.");
    project.checkouts = project.checkouts.filter(c => c !== checkout);
}
/** `changed`: the connection is gone already or leads to another folder. `last`: the project has no other folder, so it stays. */
export type Release = "done" | "changed" | "last";
/** Ends the connection of a folder that CCC deletes. Deleting takes a while, and what the user connected meanwhile stays. */
export function release(registry: Registry, projectId: string, checkoutId: string, identity: FolderIdentity): Release {
    const project = registry.projects.find(p => p.id === projectId);
    const checkout = project?.checkouts.find(c => c.id === checkoutId);
    if (!project || !checkout || !sameFolder(checkout.identity,identity)) return "changed";
    if (project.checkouts.length === 1) return "last";
    project.checkouts = project.checkouts.filter(c => c !== checkout);
    return "done";
}
