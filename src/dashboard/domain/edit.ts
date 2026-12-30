import { maximumRows, overlap, type DashboardDocument, type Rect, type WidgetEntry } from "./document.js";

/** Visual changes. Each returns a new document and touches only the named fields, so everything else survives. */
const clamp = (value: number, low: number, high: number) => Math.max(low,Math.min(high,value));
/** A new place. The size stays, also one that dragging would not allow. */
export function moved([x,y,width,height]: Rect, columns: number): Rect {
    return [clamp(Math.round(x),0,columns - width),clamp(Math.round(y),0,maximumRows - height),width,height];
}
/** A new size within the limits of the widget and the grid. */
export function bounded(rect: Rect, columns: number, minimum: readonly [number, number] = [1,1]): Rect {
    const width = clamp(Math.round(rect[2]),Math.min(minimum[0],columns),columns), height = clamp(Math.round(rect[3]),minimum[1],maximumRows);
    return [clamp(Math.round(rect[0]),0,columns - width),clamp(Math.round(rect[1]),0,maximumRows - height),width,height];
}
/** The moved widget gets its place. Widgets in its way go down, in reading order. */
export function place(doc: DashboardDocument, id: string, rect: Rect): DashboardDocument {
    const target = doc.widgets.find(w => w.id === id);
    if (!target) return doc;
    const placed: Rect[] = [rect], next = new Map<string,Rect>([[id,rect]]);
    const others = doc.widgets.filter(w => w.id !== id).sort((a,b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0]);
    for (const w of others) {
        let current = w.rect;
        for (let hit; (hit = placed.find(p => overlap(p,current)));) current = [current[0],hit[1] + hit[3],current[2],current[3]];
        placed.push(current);
        next.set(w.id,current);
    }
    // Out of room below. Leave everything as it was.
    if (placed.some(p => p[1] + p[3] > maximumRows)) return doc;
    return {...doc,widgets:doc.widgets.map(w => {
        const to = next.get(w.id)!;
        return to.every((n,i) => n === w.rect[i]) ? w : {...w,rect:to};
    })};
}
export function freeSlot(doc: DashboardDocument, width: number, height: number): Rect {
    const columns = Math.min(width,doc.columns);
    for (let y = 0; y + height <= maximumRows; y++) for (let x = 0; x + columns <= doc.columns; x++) {
        const rect: Rect = [x,y,columns,height];
        if (!doc.widgets.some(w => overlap(w.rect,rect))) return rect;
    }
    return [0,maximumRows,columns,height]; // refused by the check
}
export function addWidget(doc: DashboardDocument, type: string, size: readonly [number, number], id?: string): DashboardDocument {
    const base = (type.split(/[./]/).at(-1) ?? "").replace(/[^\w-]/g,"").slice(0,60) || "widget";
    let chosen = id || base;
    for (let n = 2; doc.widgets.some(w => w.id === chosen); n++) chosen = (id || base) + "-" + n;
    return {...doc,widgets:[...doc.widgets,{id:chosen,type,rect:freeSlot(doc,...size)}]};
}
export const removeWidget = (doc: DashboardDocument, id: string): DashboardDocument => ({...doc,widgets:doc.widgets.filter(w => w.id !== id)});
/** `undefined` removes a field. */
export function updateWidget(doc: DashboardDocument, id: string, change: Partial<WidgetEntry>): DashboardDocument {
    return {...doc,widgets:doc.widgets.map(w => {
        if (w.id !== id) return w;
        const next: Record<string,unknown> = {...w,...change};
        for (const key of Object.keys(change)) if (change[key] === undefined) delete next[key];
        return next as WidgetEntry;
    })};
}
/** Order on one column, on narrow screens and for the keyboard. */
export const readingOrder = (widgets: WidgetEntry[]) => [...widgets].sort((a,b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0]);
export function freeId(wanted: string, taken: string[]) {
    const base = wanted.replace(/-copy(-\d+)?$/,"").slice(0,50) + "-copy";
    let id = base;
    for (let n = 2; taken.includes(id); n++) id = base + "-" + n;
    return id;
}
export function duplicate<T extends {id: string; title?: string}>(doc: T, taken: string[]): T {
    return {...doc,id:freeId(doc.id,taken),title:((doc.title ?? doc.id) + " 사본").slice(0,100)};
}
