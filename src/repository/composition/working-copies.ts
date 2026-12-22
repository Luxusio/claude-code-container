import type { FeatureContext } from "../../server/presentation/feature.js";
import { nativeGit } from "../adapters/git.js";
import { nativePlaces } from "../adapters/places.js";
import { outsideUsers } from "../adapters/users.js";
import { createWorkingCopies } from "../application/working-copies.js";

type Sources = Pick<FeatureContext,"projects" | "sessions">;
/** Checkouts that a session may still use, once for every session. */
export const busySessions = ({projects,sessions}: Sources) => async (project: string) => {
    // A session from the user's own terminal does not say where it works. It was opened in the project folder.
    const first = projects.list(true).find(p => p.id === project)?.checkouts[0]?.id;
    return (await sessions.list(project)).sessions.filter(s => s.state !== "exited" && s.state !== "lost").flatMap(s =>
        [...new Set("checkouts" in s.refs ? [...s.refs.checkouts,s.refs.cwdRef] : [first])].filter(id => id !== undefined));
};
export const nativeWorkingCopies = (sources: Sources, users = outsideUsers) =>
    createWorkingCopies({git:nativeGit,places:nativePlaces,projects:sources.projects,busy:busySessions(sources),outsideUsers:users,
        starting:(project,checkout) => sources.sessions.isStarting(project,checkout),
        vacate:(path,work) => sources.sessions.vacate(path,work)});
