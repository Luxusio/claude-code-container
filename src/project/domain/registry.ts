import { CccError } from "../../failure/domain/index.js";

/** Identifies a directory itself. A path only says where it was last seen. */
export interface FolderIdentity { device: string; inode: string; born: string }
export interface Checkout { id: string; path: string; identity: FolderIdentity;
    /** Where it was before it was moved. Containers and `ccc` sessions that began there are still named after that path. */
    former?: string[];
}
/** A folder with everything that was ever called by another name: the connections of it and of the folders below it, also those that
 *  ended, and the paths where they were before. */
export interface KnownFolder { path: string; checkouts: {project: string; id: string}[]; former: string[] }
export interface Project { id: string; name: string; createdAt: number; archived: boolean; checkouts: Checkout[] }
export interface Registry { version: 1; projects: Project[] }
export interface Folder { path: string; name: string; identity: FolderIdentity }
export type CheckoutState = "ready" | "missing" | "replaced";
export type Observe = (path: string) => FolderIdentity | undefined;

export type ProjectErrorCode = "unknown-project" | "unknown-checkout" | "folder-missing" | "folder-replaced" | "folder-outside"
    | "folder-taken" | "folder-connected" | "folder-invalid" | "folder-unreadable" | "archived" | "in-use" | "state-newer" | "state-unreadable";
export class ProjectError extends CccError {
    declare readonly code: ProjectErrorCode;
    constructor(code: ProjectErrorCode, message: string, details?: object) {
        super(code,message,{details});
        this.name = "ProjectError";
    }
}

/** Its connection leads to this folder from now on. */
function settle(checkout: Checkout, {path,identity}: Folder) {
    if (checkout.path !== path) checkout.former = [...new Set([...checkout.former ?? [],checkout.path])].filter(earlier => earlier !== path);
    checkout.path = path;
    checkout.identity = identity;
}
export function sameFolder(a: FolderIdentity, b: FolderIdentity) {
    return a.device === b.device && a.inode === b.inode && a.born === b.born;
}
export function checkoutState(checkout: Checkout, observe: Observe): CheckoutState {
    const current = observe(checkout.path);
    // The device number of an external volume changes when it is mounted again.
    return !current ? "missing" : current.inode === checkout.identity.inode && current.born === checkout.identity.born ? "ready" : "replaced";
}

/** Where in `folder` the directory of this connection is now, if it went there together with a folder around it. The end of its path
 *  only says where to look. The directory itself decides. */
export function placeIn(checkout: Checkout, folder: string, observe: Observe) {
    const starts = [...checkout.path.matchAll(/[\\/]/g)].map(separator => separator.index);
    const places = [folder,...starts.reverse().map(start => folder + checkout.path.slice(start))];
    return places.find(path => checkoutState({...checkout,path},observe) === "ready");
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

/** The user opened this folder. Reuse its project or create one. Mutates the registry. */
export function open(registry: Registry, folder: Folder, observe: Observe, id: () => string, now: number) {
    const known = recognise(registry,folder,observe);
    if (known) {
        settle(known.checkout,folder);
        known.project.archived = false;
        return known;
    }
    const checkout: Checkout = {id:id(),path:folder.path,identity:folder.identity};
    const project: Project = {id:id(),name:folder.name,createdAt:now,archived:false,checkouts:[checkout]};
    registry.projects.push(project);
    return {project,checkout};
}

const taken = (project: Project) => new ProjectError("folder-taken","This folder is connected to the project " + project.name + ".");
/** Connect one more folder. A folder belongs to one project at a time. */
export function connect(registry: Registry, projectId: string, folder: Folder, observe: Observe, id: () => string) {
    const project = projectOf(registry,projectId);
    const known = recognise(registry,folder,observe);
    if (known && known.project !== project) throw taken(known.project);
    if (known) {
        settle(known.checkout,folder);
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
    settle(checkout,folder);
    return checkout;
}
export function disconnect(registry: Registry, projectId: string, checkoutId: string) {
    const project = projectOf(registry,projectId);
    const checkout = checkoutOf(project,checkoutId);
    if (project.checkouts.length === 1) throw new ProjectError("in-use","Archive the project instead of removing its last folder.");
    project.checkouts = project.checkouts.filter(c => c !== checkout);
}
