import { folderName } from "./dom";
import type { Place } from "../sessions/parts/state";
import type { Checkout, Project } from "./store";

/** A folder and what Git says about it, see `TalkFolder` of the server. */
export interface Placed { path: string; project?: string; origin?: string; tree?: true; branch?: string; inner?: true }

/** The main folder of a project that was made for another working tree. The user opened that one before CCC knew where it belongs. */
function originOf(project: Project) {
    const origin = project.loose ? undefined : project.checkouts[0]?.origin;
    return origin !== undefined && project.checkouts.every(c => c.origin === origin) ? origin : undefined;
}
/** The project that has this folder as its own. */
const owner = (path: string, projects: Project[]) => projects.find(p => !p.loose && !p.archived && p.checkouts.some(c => c.path === path && c.origin === undefined));
/** Where something stands on the left: with a project, or with a folder that is none yet. Working trees of one repository are together. */
export type Home = {project: Project} | {path: string};
export function homeOf(project: Project, projects: Project[]): Home {
    const origin = originOf(project), main = origin === undefined ? undefined : owner(origin,projects);
    return main ? {project:main} : origin === undefined ? {project} : {path:origin};
}
export function homeOfFolder(folder: Placed, projects: Project[]): Home {
    const own = projects.find(p => p.id === folder.project);
    if (own) return homeOf(own,projects);
    const path = folder.origin ?? folder.path, main = owner(path,projects);
    return main ? {project:main} : {path};
}
export const keyOf = (home: Home) => "project" in home ? "p:" + home.project.id : "f:" + home.path;

/** Without the name of the project, which stands above it: `shop--pay` of `shop` is `pay`, as in `ccc @pay`. */
const shortName = (name: string, main: string) => (name.startsWith(main) && /^[-_.]+(.+)$/.exec(name.slice(main.length))?.[1]) || name;
/** What tells something in another working tree, or in a folder inside of the project, from the rest of it. */
export function placeIn({path,origin,tree,branch}: Placed): Place | undefined {
    if (origin === undefined) return undefined;
    if (tree) return {icon:"git",text:shortName(folderName(path),folderName(origin)),...(branch === undefined ? {} : {branch}),tip:(branch ? "브랜치 " + branch + "\n" : "") + path};
    return {icon:"folder",text:path.slice(origin.length).replace(/^[\\/]/,""),tip:path};
}
/** The same for a folder that is connected. */
export function placeOfCheckout(project: Pick<Project,"checkouts"> | undefined, id?: string) {
    const c: Checkout | undefined = project?.checkouts.find(c => c.id === id);
    if (!c) return undefined;
    if (c.origin !== undefined) return placeIn({path:c.path,origin:c.origin,tree:true,branch:c.branch});
    const around = project!.checkouts.find(o => o !== c && c.path.startsWith(o.path) && /^[\\/]/.test(c.path.slice(o.path.length)));
    return around && placeIn({path:c.path,origin:around.path});
}
