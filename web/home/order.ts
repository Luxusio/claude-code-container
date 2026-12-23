import type { DashboardDocument } from "../../src/dashboard/domain/index.js";

/** The parts of the page as the user wants them. A part that is in neither list, for example of a newer version, comes last and is shown. */
export interface Arrangement { order: string[]; hidden: string[] }
/** One home of the user, for example for work. All of it is kept in the document with the widgets. */
export interface Settings extends Arrangement {
    /** What stands in the middle: a part of the page, "issues" for the first list of issues, or `widget:` and the one that is meant. */
    main: string;
    /** Only these belong to it. Without a list everything does. */
    projects?: string[];
}
const names = (value: unknown) => Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
/** The document leaves what it does not know as it is, so anything can stand here. */
export function settingsOf(doc: DashboardDocument | undefined): Settings {
    const home = doc?.home as Partial<Settings> | undefined, projects = names(home?.projects);
    return {order:names(home?.order),hidden:names(home?.hidden),main:typeof home?.main === "string" && home.main ? home.main : "assistant",...(projects.length ? {projects} : {})};
}
/** Projects that this home does not show, because the user put them into other homes only. One that is in no home is in all, so nothing gets lost. */
export function elsewhere(home: DashboardDocument | undefined, homes: DashboardDocument[]): string[] {
    const {projects} = settingsOf(home);
    return projects ? [...new Set(homes.flatMap(h => settingsOf(h).projects ?? []))].filter(p => !projects.includes(p)) : [];
}
const issues = "ccc.issues";
/** The list of issues in the middle. Undefined if something else is there, null if the list does not exist yet. */
export function mainList(doc: DashboardDocument | undefined) {
    const {main} = settingsOf(doc), lists = doc?.widgets.filter(w => w.type === issues) ?? [];
    if (main !== "issues" && !main.startsWith("widget:")) return undefined;
    return lists.find(w => "widget:" + w.id === main) ?? lists.sort((a,b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0])[0] ?? null;
}
export function ordered(ids: string[], {order}: Arrangement) {
    const known = order.filter((id,i) => ids.includes(id) && order.indexOf(id) === i);
    return [...known,...ids.filter(id => !known.includes(id))];
}
/** Takes one part to the place of another one. */
export function movedTo(ids: string[], id: string, index: number) {
    const rest = ids.filter(other => other !== id);
    rest.splice(Math.max(0,Math.min(index,rest.length)),0,id);
    return rest;
}
