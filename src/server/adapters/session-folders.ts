import { resolve, sep } from "node:path";
import { drives } from "../../project/adapters/drives.js";
import { realPath } from "../../project/adapters/folders.js";
import type { KnownFolder } from "../../project/domain/registry.js";
import type { Projects } from "../../project/application/projects.js";
import type { Sessions } from "../composition/sessions.js";

/** Whether `path` is this folder or lies below it. Both are real paths. */
export const inside = (folder: string, path: string) => {
    const a = process.platform === "win32" ? folder.toLowerCase() : folder, b = process.platform === "win32" ? path.toLowerCase() : path;
    return b === a || b.startsWith(a.endsWith(sep) ? a : a + sep);
};

interface Used { checkouts: readonly string[]; cwdRef?: string; folder?: string; startFolder?: KnownFolder }
/** Folders that a session of this project works in: the connected ones it names, and the folder inside of one where it starts.
 *  `startedIn`: where the directory it was started in is now, if CCC recognised it. Otherwise its path in the project counts. */
export function foldersOf(connected: readonly {id: string; path: string}[], {checkouts,cwdRef,folder}: Used, startedIn?: string) {
    const ids = new Set([...checkouts,...(cwdRef === undefined ? [] : [cwdRef])]);
    const folders = connected.filter(c => ids.has(c.id)).map(c => c.path);
    if (startedIn !== undefined) return [...folders,startedIn];
    const start = connected.find(c => c.id === cwdRef);
    if (!start || folder === undefined) return folders;
    const path = resolve(start.path,folder);
    if (drives.isAway(path) || drives.isPending(path)) return [...folders,path];
    // It may be gone already. Then only its name is left.
    try { return [...folders,realPath(path)]; } catch { return [...folders,path]; }
}

export interface WorkingSession {
    id: string;
    title: string;
    project: string;
    projectName: string;
    /** The user has closed it, and its program ends by itself in a moment. */
    closing: boolean;
    /** The connected folders that it names, also those that its project does not have any more. */
    checkouts: readonly string[];
    /** Where it works, as far as CCC knows. */
    folders: string[];
    /** One of the directories it was given at its start cannot be recognised any more, or an earlier version did not record it.
     *  That one may have gone anywhere with a folder around it, so the session can also work in any other folder. */
    unlocated: boolean;
}
type Located = Pick<Projects,"located" | "whereIs">;
interface Surroundings {
    /** Places to look for folders that were moved. */
    known: readonly string[];
    /** Those of the folder, also ended ones. */
    connections?: readonly {project: string; id: string}[];
}
/** Sessions of all projects that may still run. No project is left out by its connected folders: a folder that a session was
 *  started in can be anywhere after a move, and need not be connected. */
export async function runningSessions(projects: Located, sessions: Pick<Sessions,"list">, known: readonly string[]): Promise<WorkingSession[]> {
    const found = await Promise.all(projects.located(known).map(async ({id:project,name:projectName,checkouts}) => {
        const open = (await sessions.list(project)).sessions.filter(s => s.state === "running" || s.state === "unknown");
        return open.map(session => {
            const {id,title,source,refs} = session, about = {id,title,project,projectName,closing:"closed" in session};
            // An older client in the user's own terminal did not say it.
            if (!("checkouts" in refs)) return {...about,checkouts:[],folders:[],unlocated:true};
            if (source === "external") {
                // It names the folder in which the user opened it.
                const isThere = refs.checkouts.every(used => checkouts.some(c => c.id === used && c.state === "ready"));
                return {...about,checkouts:refs.checkouts,folders:foldersOf(checkouts,refs),unlocated:!isThere};
            }
            const {startFolder,otherFolders = []} = refs;
            const startedIn = startFolder && projects.whereIs(startFolder,known);
            const others = otherFolders.map(folder => projects.whereIs(folder,known)).filter(path => path !== undefined);
            // Connections can lead elsewhere by now, so only a found directory for each of them says where it works.
            const isLocated = startedIn !== undefined && others.length === refs.checkouts.length - 1;
            return {...about,checkouts:refs.checkouts,folders:[...foldersOf(checkouts,refs,startedIn),...others],unlocated:!isLocated};
        });
    }));
    return found.flat();
}
/** `here`: those that work in this folder or below it, wherever they were started from, and those that name one of its
 *  connections, wherever that leads now. `unlocated`: the others that may work here, because nobody knows where they do. Ask the user about them. */
export async function sessionsIn(projects: Located, sessions: Pick<Sessions,"list">, path: string,
    {known,connections = []}: Surroundings) {
    const isUsing = ({project,checkouts,folders}: WorkingSession) => folders.some(folder => inside(path,folder))
        || connections.some(c => c.project === project && checkouts.includes(c.id));
    const all = await runningSessions(projects,sessions,known);
    return {here:all.filter(isUsing),unlocated:all.filter(s => s.unlocated && !isUsing(s))};
}
