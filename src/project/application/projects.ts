import { checkoutOf, checkoutState, connect, disconnect, locate, open, placeIn, projectOf, ProjectError, relink, type Project } from "../domain/registry.js";
import type { Clock, Folders, ProjectStore } from "../ports/store.js";

export function createProjects(store: ProjectStore, folders: Folders, clock: Clock) {
    const describe = (project: Project) => ({...project,checkouts:project.checkouts.map(c =>
        ({id:c.id,path:c.path,state:checkoutState(c,folders.observe),...(c.former?.length ? {former:c.former} : {})}))});
    return {
        list: (archived = false) => store.read().projects.filter(p => archived || !p.archived).map(describe),
        /** Project of an exact, already canonical folder. Registers nothing. */
        find: (path: string) => locate(store.read(),path,folders.observe),
        /** Where in `folder` the directory of this connection is now, although its saved path says something else. */
        placeIn(project: string, checkout: string, folder: string) {
            const found = store.read().projects.find(p => p.id === project)?.checkouts.find(c => c.id === checkout);
            return found && placeIn(found,folder,folders.observe);
        },
        /** Stores the list of an earlier version, if that has not happened yet. What it is read from goes away with this server. */
        keep: () => store.update(() => undefined),
        open(path: string) {
            const folder = folders.canonical(path);
            return store.update(registry => open(registry,folder,folders.observe,clock.id,clock.now()));
        },
        connect(project: string, path: string) {
            const folder = folders.canonical(path);
            return store.update(registry => { connect(registry,project,folder,folders.observe,clock.id); return describe(projectOf(registry,project)); });
        },
        relink(project: string, checkout: string, path: string) {
            const folder = folders.canonical(path);
            return store.update(registry => { relink(registry,project,checkout,folder,folders.observe); return describe(projectOf(registry,project)); });
        },
        disconnect: (project: string, checkout: string) =>
            store.update(registry => { disconnect(registry,project,checkout); return describe(projectOf(registry,project)); }),
        /** Hides the project. Sessions, worktrees and files are not touched. */
        archive: (project: string, archived: boolean) =>
            store.update(registry => { const p = projectOf(registry,project); p.archived = archived; return describe(p); }),
        rename: (project: string, name: string) =>
            store.update(registry => { const p = projectOf(registry,project); p.name = name; return describe(p); }),
        /** The only way from IDs to a working folder. Checked again on every use. */
        resolve(projectId: string, checkoutId?: string, relative = ".") {
            const project = projectOf(store.read(),projectId);
            const checkout = checkoutOf(project,checkoutId);
            const state = checkoutState(checkout,folders.observe);
            if (state === "missing") throw new ProjectError("folder-missing","The folder was moved or deleted. Connect its new location.");
            if (state === "replaced") throw new ProjectError("folder-replaced","A different folder is at this path now. Connect it again to use it.");
            return {project,checkout,cwd:folders.within(checkout.path,relative)};
        },
    };
}
export type Projects = ReturnType<typeof createProjects>;
