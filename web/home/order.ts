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

/** What stands on 홈 is a tile: a part of the page under its own ID, or a widget of the user under `widget:` and its ID. A size decides how
 *  much a tile says. It takes one of four columns, two of them, or two columns and two rows. */
export type Size = "small" | "medium" | "large";
export interface Tile { id: string; size: Size }
/** What a small tile says: one number, or how much of something is done. `part` is between 0 and 1. */
export interface Figure { value: string; caption: string; part?: number }
export type Tell = (figure: Figure | undefined) => void;
type Doc = DashboardDocument;
const isSize = (value: unknown): value is Size => value === "small" || value === "medium" || value === "large";
export const widgetTile = (id: string) => "widget:" + id;
export const widgetOf = (tile: string) => tile.startsWith("widget:") ? tile.slice(7) : undefined;
const keptSizes = (doc: Doc | undefined) => ((doc?.home as {sizes?: Record<string,unknown>} | undefined)?.sizes ?? {}) as Record<string,unknown>;
/** What the user took away. Homes from before the tiles hid all widgets at once, but never the list in the middle. */
export function hiddenTiles(doc: Doc | undefined): string[] {
    const {hidden} = settingsOf(doc), list = mainList(doc);
    return hidden.flatMap(id => id === "board" ? doc!.widgets.filter(w => w !== list).map(w => widgetTile(w.id)) : [id]);
}
/** The tiles in their order. Homes from before the tiles have one place for all widgets and one thing in the middle, which now comes first.
 *  `standard`: the parts, and how large they are if the user did not say. */
export function tilesOf(doc: Doc | undefined, standard: Tile[], ofWidget: (type: string) => Size): Tile[] {
    const {order,main} = settingsOf(doc), hidden = hiddenTiles(doc), sizes = keptSizes(doc);
    const widgets = [...doc?.widgets ?? []].sort((a,b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0]);
    const plain = new Map<string,Size>([...standard.map(t => [t.id,t.size] as const),...widgets.map(w => [widgetTile(w.id),ofWidget(w.type)] as const)]);
    const list = mainList(doc), first = list ? widgetTile(list.id) : main === "work" ? "work" : "";
    const known = order.flatMap(id => id === "board" ? widgets.map(w => widgetTile(w.id)).filter(id => !order.includes(id)) : [id]);
    const ids = ordered([...plain.keys()],{order:order.includes(first) && isSize(sizes[first]) ? known : [first,...known.filter(id => id !== first)],hidden});
    return ids.filter(id => !hidden.includes(id)).map(id => ({id,size:isSize(sizes[id]) ? sizes[id] : plain.get(id)!}));
}
/** Keeps the tiles as they stand now. Those that are hidden stay hidden. */
export function withTiles(doc: Doc, tiles: Tile[]): Doc {
    const hidden = hiddenTiles(doc), shown = tiles.map(t => t.id);
    return {...doc,home:{...doc.home as object | undefined,order:shown,hidden:hidden.filter(id => !shown.includes(id)),sizes:Object.fromEntries(tiles.map(t => [t.id,t.size]))}};
}
/** Takes a tile away. A widget goes with its settings, and a part can be put back. */
export function withoutTile(doc: Doc, tiles: Tile[], id: string): Doc {
    const widget = widgetOf(id), next = withTiles(doc,tiles.filter(t => t.id !== id)), home = next.home as Arrangement;
    return widget === undefined ? {...next,home:{...home,hidden:[...home.hidden.filter(h => h !== id),id]}} : {...next,widgets:next.widgets.filter(w => w.id !== widget)};
}
