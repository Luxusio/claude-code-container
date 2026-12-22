import { resolve, sep } from "node:path";
import { realPath } from "../../project/adapters/folders.js";
import type { Projects } from "../../project/application/projects.js";
import type { Sessions } from "../composition/sessions.js";

/** Whether `path` is this folder or lies below it. Both are real paths. */
export const inside = (folder: string, path: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

interface Used { checkouts: readonly string[]; cwdRef?: string; folder?: string }
/** Folders that a session of this project works in: the connected ones it names, and the folder inside of one where it starts. */
export function foldersOf(connected: readonly {id: string; path: string}[], {checkouts,cwdRef,folder}: Used) {
    const ids = new Set([...checkouts,...(cwdRef === undefined ? [] : [cwdRef])]);
    const folders = connected.filter(c => ids.has(c.id)).map(c => c.path);
    const start = connected.find(c => c.id === cwdRef);
    if (!start || folder === undefined) return folders;
    const path = resolve(start.path,folder);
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
    // A session never leaves the connected folders of its project, so other projects need not be asked.
    const isNear = (folder: string) => paths.some(path => inside(path,folder) || inside(folder,path));
    const near = projects.located(known).filter(p => p.id === connection?.project || p.checkouts.some(c => isNear(c.path)));
    const found = await Promise.all(near.map(async ({id:project,checkouts}) => {
        const open = (await sessions.list(project)).sessions.filter(s => s.state === "running" || s.state === "unknown");
        return open.map(({id,title,refs}) => {
            // A session from the user's own terminal does not say where it works. It was opened in the project folder.
            const used = "checkouts" in refs ? refs : {checkouts:checkouts.slice(0,1).map(c => c.id)};
            return {id,title,project,checkouts:used.checkouts,folders:foldersOf(checkouts,used)};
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
