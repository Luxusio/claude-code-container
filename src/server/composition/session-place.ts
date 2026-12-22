import type { Projects } from "../../project/application/projects.js";
import { ProjectError, type KnownFolder } from "../../project/domain/registry.js";
import type { SessionReferences } from "../../terminal/domain/session.js";

/** The same refusal for every kind of session. */
export function refuseArchived(project: {archived: boolean} | undefined) {
    if (project?.archived) throw new ProjectError("archived","Restore the project before starting a session.");
}
export interface Folders {
    checkout: {id: string; path: string};
    /** Where it starts: the checkout, or `folder` inside of it. */
    cwd: string;
    /** The same directory itself, which is recognised after a move. */
    startFolder: KnownFolder;
    folder?: string;
    /** Further folders of the project that it works in. */
    others: {checkout: {id: string}; cwd: string; startFolder: KnownFolder}[];
}
interface Wanted { checkout?: string; checkouts?: readonly string[]; folder?: string }
/** The folders of a session from their IDs. Refuses what the project does not have, and folders that are gone. */
export function resolveFolders(projects: Pick<Projects,"resolve">, id: string, {checkout:first,checkouts = [],folder}: Wanted) {
    const {project,checkout,cwd,startFolder} = projects.resolve(id,first,folder);
    const others = [...new Set(checkouts)].filter(other => other !== checkout.id).map(other => projects.resolve(id,other));
    return {project,checkout,cwd,startFolder,folder,others} satisfies Folders & {project: object};
}
/** Every connected folder that it works in. It starts in the first one. */
export const checkoutsOf = ({checkout,others}: Pick<Folders,"checkout" | "others">) => [checkout.id,...others.map(o => o.checkout.id)];

type OfPlace = "checkouts" | "cwdRef" | "folder" | "startFolder" | "otherFolders";
/** What the terminal owner keeps about a session. */
export function referencesOf(folders: Folders, about: Omit<SessionReferences,OfPlace>): SessionReferences {
    const {environment,profile,runtime,parent,origin,forkOf} = about, {folder,startFolder,checkout,others} = folders;
    return {
        checkouts:checkoutsOf(folders),
        cwdRef:checkout.id,
        ...(folder ? {folder} : {}),
        startFolder,
        ...(others.length ? {otherFolders:others.map(o => o.startFolder)} : {}),
        environment,
        profile,
        runtime,
        ...(parent ? {parent} : {}),
        ...(origin ? {origin} : {}),
        ...(forkOf ? {forkOf} : {}),
    };
}
/** What a coordinator keeps of the place of a session. The terminal owner forgets the session some time after its end. */
export const placeOf = ({cwdRef,checkouts,folder,profile}: SessionReferences) => ({checkout:cwdRef,checkouts,...(folder ? {folder} : {}),profile});
