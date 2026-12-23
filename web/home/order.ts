import type { DashboardDocument } from "../../src/dashboard/domain/index.js";

/** The parts of the page as the user wants them. A part that is in neither list, for example of a newer version, comes last and is shown. */
export interface Arrangement { order: string[]; hidden: string[] }
const names = (value: unknown) => Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
/** It is kept in the document with the widgets of the user, which leaves what it does not know as it is. */
export function arrangementOf(doc: DashboardDocument | undefined): Arrangement {
    const home = doc?.home as Partial<Arrangement> | undefined;
    return {order:names(home?.order),hidden:names(home?.hidden)};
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
