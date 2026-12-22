import { resolve, sep } from "node:path";
import { realPath } from "../../project/adapters/folders.js";
import type { Projects } from "../../project/application/projects.js";
import type { Sessions } from "../composition/sessions.js";

/** Whether `path` is this folder or lies below it. Both are real paths. */
export const inside = (folder: string, path: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

interface Used { checkouts: readonly string[]; cwdRef?: string; folder?: string }
/** A connected folder that was moved. `recorded` is the path that its project still has. */
interface Moved { path: string; recorded: string }
/** Folders that a session of this project works in: the connected ones it names, and the folder inside of one where it starts.
 *  `moved`: connected folders of all projects that are elsewhere now. The start folder may have gone with one of them. */
export function foldersOf(connected: readonly {id: string; path: string; recorded?: string}[], {checkouts,cwdRef,folder}: Used, moved: readonly Moved[] = []) {
    const ids = new Set([...checkouts,...(cwdRef === undefined ? [] : [cwdRef])]);
    const folders = connected.filter(c => ids.has(c.id)).map(c => c.path);
    const start = connected.find(c => c.id === cwdRef);
    if (!start || folder === undefined) return folders;
    const path = resolve(start.path,folder), before = resolve(start.recorded ?? start.path,folder);
    // Another folder can be at the old path by now. Nothing tells whether the session started before or after that, so both count.
    folders.push(...moved.filter(m => inside(m.recorded,before)).map(m => m.path + before.slice(m.recorded.length)));
    // It may be gone already. Then only its name is left.
    try { return [...folders,realPath(path)]; } catch { return [...folders,path]; }
}

/** `checkouts` are the connected folders that the session names, also those that its project does not have any more. */
export interface WorkingSession { id: string; title: string; project: string; checkouts: readonly string[]; folders: string[] }
interface Surroundings {
    /** Folders where a connected one may be now, if it was moved and not connected again. */
    known: readonly string[];
    connection?: {project: string; id: string};
}
/** Sessions of all projects that may still run and could work in one of these folders. `folders` says where they do.
 *  The project of `connection` is asked in any case. */
export async function sessionsAround(projects: Pick<Projects,"located">, sessions: Pick<Sessions,"list">, paths: string[],
    {known,connection}: Surroundings): Promise<WorkingSession[]> {
    const isNear = (folder: string, places: string[]) => places.some(place => inside(place,folder) || inside(folder,place));
    const all = projects.located(known);
    const moved = all.flatMap(p => p.checkouts).filter(c => c.path !== c.recorded);
    // A session never leaves the connected folders of its project, so other projects need not be asked. It may have been
    // started from a folder around the old path of one that was moved here.
    const places = [...paths,...moved.filter(m => isNear(m.path,paths)).map(m => m.recorded)];
    const near = all.filter(p => p.id === connection?.project || p.checkouts.some(c => isNear(c.path,places) || isNear(c.recorded,places)));
    const found = await Promise.all(near.map(async ({id:project,checkouts}) => {
        const open = (await sessions.list(project)).sessions.filter(s => s.state === "running" || s.state === "unknown");
        return open.map(({id,title,refs}) => {
            // A session from the user's own terminal does not say where it works. It was opened in the project folder.
            const used = "checkouts" in refs ? refs : {checkouts:checkouts.slice(0,1).map(c => c.id)};
            return {id,title,project,checkouts:used.checkouts,folders:foldersOf(checkouts,used,moved)};
        });
    }));
    return found.flat();
}
/** Those that work in this folder or below it, wherever they were started from, and those that name its connection, wherever that leads now. */
export async function sessionsIn(projects: Pick<Projects,"located">, sessions: Pick<Sessions,"list">, path: string, where: Surroundings) {
    const {connection} = where;
    const isUsing = ({project,checkouts,folders}: WorkingSession) => folders.some(folder => inside(path,folder))
        || (project === connection?.project && checkouts.includes(connection.id));
    return (await sessionsAround(projects,sessions,[path],where)).filter(isUsing);
}
