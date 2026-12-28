import { progressOf, type Progress, type SessionWork } from "./board.js";

/** `begun`: its CLI took the first prompt. `rests`: since when its turn is over and none of its helpers works. `at`: when it was started for this work. */
export type Seen = SessionWork & {begun: boolean; rests?: number};
/** `setup`: the CLI asks something in its own terminal before it begins. `quiet`: it ended its turn and did not say what became of its work. */
export type Standing = Omit<Progress,"why"> & {why?: Progress["why"] | "setup" | "quiet"; evidence?: string[]};
/** How long a CLI takes to begin with its first prompt. */
export const startup = 30000;
/** How long a session may rest between two turns that belong together. */
export const quiet = 60000;
export function standingOf(place: {project: string; session: string; at?: number}, work: Seen, now: number): Standing {
    const progress = progressOf({item:"",attempt:1,rule:"",sessions:[place],at:0},undefined,[work]);
    // Before its first prompt a CLI may ask to trust the folder, to sign in or something else that only its own screen shows.
    if (place.at !== undefined && !work.begun && work.runs && progress.state === "doing" && now - place.at > startup) return {...progress,state:"attention",why:"setup"};
    if (work.runs && progress.state === "doing" && work.rests !== undefined && now - work.rests > quiet) return {...progress,state:"attention",why:"quiet"};
    const evidence = progress.state === "done" ? work.tasks.find(t => t.id === progress.task)?.evidence : undefined;
    const reason = progress.why === "blocked" ? work.tasks.find(t => t.id === progress.task)?.reason : undefined;
    return {...progress,...(reason ? {text:reason} : {}),...(evidence?.length ? {evidence} : {})};
}
/** Changes when there is something new to tell. */
export const meaningOf = ({state,why,task,text}: Standing) => [state,why ?? "",state === "doing" ? "" : task ?? "",state === "done" ? text ?? "" : ""].join("|").slice(0,1000);
/** Only the user can end these waits, and the inbox tells them already. A turn of an agent would change nothing. */
export const forUserOnly: ReadonlySet<string | undefined> = new Set(["waiting","question","setup"]);
