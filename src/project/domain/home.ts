/** A project, by what tells where it belongs. `origin`: that folder is another working tree of the repository there. */
export interface Placeable { id: string; loose?: true; archived: boolean; checkouts: readonly {path: string; origin?: string}[] }
/** A folder and what Git says about it. `project`: it is connected there. `inner`: it lies inside of `origin`, or of another working tree of that. */
export interface PlacedFolder { path: string; project?: string; origin?: string; tree?: true; branch?: string; inner?: true }
/** Where something stands for the user: with a project, or with a folder that is none yet. Working trees of one repository are together. */
export type HomeOf<P> = {project: P} | {path: string};

/** The main folder of a project that was made for another working tree. The user opened that one before CCC knew where it belongs. */
function originOf(project: Placeable) {
    const origin = project.loose ? undefined : project.checkouts[0]?.origin;
    return origin !== undefined && project.checkouts.every(c => c.origin === origin) ? origin : undefined;
}
/** The project that has this folder as its own. */
const owner = <P extends Placeable>(path: string, projects: readonly P[]) => projects.find(p => !p.loose && !p.archived && p.checkouts.some(c => c.path === path && c.origin === undefined));
export function homeOf<P extends Placeable>(project: P, projects: readonly P[]): HomeOf<P> {
    const origin = originOf(project), main = origin === undefined ? undefined : owner(origin,projects);
    return main ? {project:main} : origin === undefined ? {project} : {path:origin};
}
export function homeOfFolder<P extends Placeable>(folder: PlacedFolder, projects: readonly P[]): HomeOf<P> {
    const own = projects.find(p => p.id === folder.project);
    if (own) return homeOf(own,projects);
    const path = folder.origin ?? folder.path, main = owner(path,projects);
    return main ? {project:main} : {path};
}
/** The project whose page shows this one, by ID. */
export function homeId<P extends Placeable>(id: string, projects: readonly P[]) {
    const own = projects.find(p => p.id === id), home = own && homeOf(own,projects);
    return home && "project" in home ? home.project.id : id;
}
/** It and the projects of its other working trees, itself first. */
export const family = <P extends Placeable>(id: string, projects: readonly P[]) => [id,...projects.filter(p => p.id !== id && !p.archived && homeId(p.id,projects) === id).map(p => p.id)];
