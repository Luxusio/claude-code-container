import { resolve, sep } from "node:path";
import { realPath } from "../../project/adapters/folders.js";
import type { KnownFolder } from "../../project/domain/registry.js";
import type { Projects } from "../../project/application/projects.js";
import type { Sessions } from "../composition/sessions.js";

/** Whether `path` is this folder or lies below it. Both are real paths. */
export const inside = (folder: string, path: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

interface Used { checkouts: readonly string[]; cwdRef?: string; folder?: string; startFolder?: KnownFolder }
/** A connected folder that was moved. `recorded` is the path that its project still has. */
interface Moved { path: string; recorded: string }
/** Folders that a session of this project works in: the connected ones it names, and the folder inside of one where it starts.
 *  `startedIn`: where the directory it was started in is now, if CCC recognised it. Otherwise only paths are left to go by, and then
 *  `moved` counts: connected folders of all projects that are elsewhere now. The start folder may have gone with one of them. */
export function foldersOf(connected: readonly {id: string; path: string; recorded?: string}[], {checkouts,cwdRef,folder}: Used,
    {startedIn,moved = []}: {startedIn?: string; moved?: readonly Moved[]} = {}) {
    const ids = new Set([...checkouts,...(cwdRef === undefined ? [] : [cwdRef])]);
    const folders = connected.filter(c => ids.has(c.id)).map(c => c.path);
    if (startedIn !== undefined) return [...folders,startedIn];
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
    /** Places to look for folders that were moved. */
    known: readonly string[];
    connection?: {project: string; id: string};
}
/** Sessions of all projects that may still run. `folders` says where they work. No project is left out by its connected folders:
 *  a folder that a session was started in can be anywhere after a move, and need not be connected. */
export async function runningSessions(projects: Pick<Projects,"located" | "whereIs">, sessions: Pick<Sessions,"list">,
    known: readonly string[]): Promise<WorkingSession[]> {
    const all = projects.located(known);
    const moved = all.flatMap(p => p.checkouts).filter(c => c.path !== c.recorded);
    const found = await Promise.all(all.map(async ({id:project,checkouts}) => {
        const open = (await sessions.list(project)).sessions.filter(s => s.state === "running" || s.state === "unknown");
        return open.map(({id,title,refs}) => {
            // A session from the user's own terminal does not say where it works. It was opened in the project folder.
            const used: Used = "checkouts" in refs ? refs : {checkouts:checkouts.slice(0,1).map(c => c.id)};
            const startedIn = used.startFolder && projects.whereIs(used.startFolder,known);
            return {id,title,project,checkouts:used.checkouts,folders:foldersOf(checkouts,used,{startedIn,moved})};
        });
    }));
    return found.flat();
}
/** Those that work in this folder or below it, wherever they were started from, and those that name its connection, wherever that leads now. */
export async function sessionsIn(projects: Pick<Projects,"located" | "whereIs">, sessions: Pick<Sessions,"list">, path: string,
    {known,connection}: Surroundings) {
    const isUsing = ({project,checkouts,folders}: WorkingSession) => folders.some(folder => inside(path,folder))
        || (project === connection?.project && checkouts.includes(connection.id));
    return (await runningSessions(projects,sessions,known)).filter(isUsing);
}
