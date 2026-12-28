import { foldersBeingRemoved } from "../../git/adapters/lock.js";
import { drives } from "../../project/adapters/drives.js";
import { sessionsIn } from "../../server/adapters/session-folders.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import { nativeGit } from "../adapters/git.js";
import { nativePlaces } from "../adapters/places.js";
import { nativeStore } from "../adapters/store.js";
import { outsideUsers, stoppedContainers } from "../adapters/users.js";
import type { Removals } from "../ports/index.js";
import { createWorkingCopies, type WorkingCopies } from "../application/working-copies.js";

type Sources = Pick<FeatureContext,"projects" | "sessions">;
/** Checkouts that a session may still use, once for every session. */
export const busySessions = ({projects,sessions}: Sources) => async (project: string) => {
    // A session from the user's own terminal does not say where it works. It was opened in the project folder.
    const first = projects.list(true).find(p => p.id === project)?.checkouts[0]?.id;
    return (await sessions.list(project)).sessions.filter(s => s.state !== "exited" && s.state !== "lost").flatMap(s =>
        [...new Set("checkouts" in s.refs ? [...s.refs.checkouts,s.refs.cwdRef] : [first])].filter(id => id !== undefined));
};
/** One list for the Git panel and the repositories, which each have a service of their own. */
const running = new Set<{path: string}>();
const removals: Removals = {
    async during(path, work) {
        const entry = {path};
        running.add(entry);
        try { return await work(); }
        finally { running.delete(entry); }
    },
    isRunning:path => [...running].some(entry => entry.path === path) || foldersBeingRemoved().includes(path),
};
/** A disconnected copy belongs to no project any more, and its drive can be gone like any other. */
export const watchCopies = () => drives.include(() => {
    try { return nativeStore().read().copies; } catch { return []; } // The list of the copies says what is wrong with their file.
});
type Guards = Pick<FeatureContext,"holdFolder" | "beforeRemove"> & Partial<Pick<FeatureContext,"services">>;
export const nativeWorkingCopies = ({projects,sessions,holdFolder,beforeRemove,services}: Sources & Guards, users = outsideUsers): WorkingCopies =>
    createWorkingCopies({git:nativeGit,places:nativePlaces,store:nativeStore(),projects,outsideUsers:users,holdFolder,beforeRemove,removals,
        // The feature of the environments may be created later than this.
        containers:{stopped:async paths => services?.environments ? await stoppedContainers(paths) : new Map(),
            discard:async (path,names) => await services!.environments!.discard(path,names)},
        sessionsIn:(path,known,connections) => sessionsIn(projects,sessions,path,{known,connections})});
