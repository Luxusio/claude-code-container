import type { View } from "./store";

const key = "ccc-last";
type Place = Extract<View,{project: string}>;
/** The browser may refuse to keep anything. Then the page opens at the first project. */
export function remember(view: Place) {
    try { localStorage.setItem(key,JSON.stringify(view)); } catch { /* no storage */ }
}
export function remembered(): Partial<Place> {
    try {
        const {project,session} = JSON.parse(localStorage.getItem(key) ?? "{}") as Partial<Place>;
        return {project,session};
    } catch { return {}; }
}
/** The address names a page and not what it shows. The entry of the history, which outlives a reload, holds the task that is open. */
export function keepTask(task: string | undefined, push = false) {
    const normalized = task || undefined;
    if (taskKept() === normalized) return;
    const prev = history.state && typeof history.state === "object" ? {...history.state as Record<string,unknown>} : {};
    if (normalized === undefined) delete prev.task; else prev.task = normalized;
    const state = Object.keys(prev).length ? prev : null;
    if (push) history.pushState(state,""); else history.replaceState(state,"");
}
export function taskKept(): string | undefined {
    const {task} = (history.state ?? {}) as {task?: unknown};
    return typeof task === "string" && task.length > 0 ? task : undefined;
}
/** Where a page without an address opens: the last session if it is still there, then its project, then any project. */
export function firstPlace(last: Partial<Place>, projects: {id: string; archived: boolean; loose?: true}[],
    sessions: (project: string) => {id: string}[]): Place | undefined {
    // A folder of a session without a project is nothing to look at by itself.
    const usable = projects.filter(p => !p.archived && (!p.loose || sessions(p.id).length)).sort((a,b) => Number(!!a.loose) - Number(!!b.loose));
    const project = usable.find(p => p.id === last.project) ?? usable[0];
    if (!project) return undefined;
    const session = project.id === last.project ? sessions(project.id).find(s => s.id === last.session) : undefined, one = session ?? (project.loose && sessions(project.id)[0]);
    return {project:project.id,...(one ? {session:one.id} : {})};
}
