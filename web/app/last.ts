import type { Scope } from "./contract";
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
const stringScopeKeys = ["project","checkout","session","profile","automation","run","task","merge","tool"] as const;
/** Keeps only defined, non-empty place fields (drops one-shot orders like `create` and `list`). Undefined when empty. */
export function normalizeScope(scope?: Scope): Scope | undefined {
    if (!scope || typeof scope !== "object") return undefined;
    const out: Record<string,unknown> = {};
    for (const k of stringScopeKeys) {
        const value = (scope as Record<string,unknown>)[k];
        if (typeof value === "string" && value.length > 0) out[k] = value;
    }
    return Object.keys(out).length ? out as Scope : undefined;
}
/** Order-independent equality of normalized page scopes. */
export function sameScope(a?: Scope, b?: Scope): boolean {
    const na = normalizeScope(a) as Record<string,unknown> | undefined;
    const nb = normalizeScope(b) as Record<string,unknown> | undefined;
    if (!na && !nb) return true;
    if (!na || !nb) return false;
    for (const k of stringScopeKeys) if (na[k] !== nb[k]) return false;
    return true;
}
/** Reads the page scope from `history.state`, including legacy `{task}` entries. */
export function scopeKept(): Scope | undefined {
    if (typeof history === "undefined") return undefined;
    const state = history.state as Record<string,unknown> | null | undefined;
    if (!state || typeof state !== "object") return undefined;
    if (state.scope && typeof state.scope === "object") return normalizeScope(state.scope as Scope);
    return typeof state.task === "string" && state.task.length > 0 ? {task:state.task} : undefined;
}
/** Builds a `history.state` object carrying the normalized scope (or null when empty). */
export function stateWithScope(scope?: Scope, base: unknown = null): Record<string,unknown> | null {
    const next = base && typeof base === "object" ? {...base as Record<string,unknown>} : {};
    delete next.task;
    const normalized = normalizeScope(scope);
    if (normalized === undefined) delete next.scope; else next.scope = normalized;
    return Object.keys(next).length ? next : null;
}
/** The address names a page and not what it shows. The entry of the history, which outlives a reload, holds the scope that is open. */
export function keepScope(scope: Scope | undefined, push = false) {
    if (typeof history === "undefined") return;
    if (sameScope(scopeKept(),scope)) return;
    const state = stateWithScope(scope,history.state);
    if (push) history.pushState(state,""); else history.replaceState(state,"");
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
/** Keeps the remembered session only for its own project when that project's list could not be read. */
export function lastSessions(last: Partial<Place>, state: "loading" | "read" | "failed",
    sessions: (project: string) => {id: string}[]): (project: string) => {id: string}[] {
    return id => id === last.project && state === "failed" && last.session ? [{id:last.session}] : sessions(id);
}
