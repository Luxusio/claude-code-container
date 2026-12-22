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
/** Where a page without an address opens: the last session if it is still there, then its project, then any project. */
export function firstPlace(last: Partial<Place>, projects: {id: string; archived: boolean}[],
    sessions: (project: string) => {id: string}[]): Place | undefined {
    const usable = projects.filter(p => !p.archived), project = usable.find(p => p.id === last.project) ?? usable[0];
    if (!project) return undefined;
    const session = project.id === last.project ? sessions(project.id).find(s => s.id === last.session) : undefined;
    return {project:project.id,...(session ? {session:session.id} : {})};
}
