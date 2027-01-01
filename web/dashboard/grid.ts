import { bounded, moved, place, readingOrder, removeWidget, type DashboardDocument, type Rect, type WidgetEntry } from "../../src/dashboard/domain/index.js";
import type { App, Scope } from "../app/contract";
import { keepPut } from "../app/dom";
import { h, iconButton, restFocus } from "../ui";
import { glide } from "../ui/motion";
import { lateDrawing, lateKeyOf } from "../ui/organisms/late";
import { mountWidget, type Catalog, type Content } from "./widgets";

export interface GridOptions {
    /** `edit` shows examples and moves widgets. `sample` only shows examples. */
    mode: "live" | "edit" | "sample";
    change?(next: DashboardDocument): void;
    settings?(id: string): void;
}
const rowHeight = 64, gap = 10;
const named = (entry: WidgetEntry, catalog: Catalog) =>
    typeof entry.title === "string" && entry.title || catalog.widgets.find(w => w.id === entry.type)?.title || entry.type;
type Focusable = HTMLElement | SVGElement;
const isFocusable = (el: Element | null): el is Focusable =>
    el instanceof HTMLElement || (typeof SVGElement !== "undefined" && el instanceof SVGElement);

/** One dashboard on the screen. Unchanged widgets keep their elements while others move. */
export function createGrid(app: App, options: GridOptions) {
    const root = h("div",{class:"dash-grid" + (options.mode === "edit" ? " dash-edit" : ""),attrs:{role:"list"}});
    const live = h("div",{class:"dash-hidden",attrs:{"aria-live":"polite"}});
    const parts = new Map<string,{element: HTMLElement; content: Content; key: string; docId: string; renew?: () => void}>();
    let doc: DashboardDocument | undefined, catalog: Catalog, visible = false, scope: Scope = {}, endDrag: ((restore?: boolean) => void) | undefined, disposed = false, inRenew = false;

    const position = (element: HTMLElement, [x,y,w,height]: Rect) => { element.style.gridArea = `${y + 1} / ${x + 1} / span ${height} / span ${w}`; };
    const minimum = (id: string) => catalog.widgets.find(w => w.id === doc?.widgets.find(e => e.id === id)?.type)?.minimum;
    function show(next: DashboardDocument) {
        root.style.setProperty("--columns",String(next.columns));
        const move = () => { for (const w of next.widgets) { const part = parts.get(w.id); if (part) position(part.element,w.rect); } };
        if (options.mode === "edit") glide([...parts.values()].map(p => p.element),move); else move();
    }
    function commit(id: string, rect: Rect) {
        if (!doc) return;
        const next = place(doc,id,rect);
        if (next === doc || JSON.stringify(next) === JSON.stringify(doc)) return show(doc);
        options.change?.(next);
        const [x,y,w,height] = next.widgets.find(e => e.id === id)!.rect;
        live.textContent = `${x + 1}열 ${y + 1}행, 너비 ${w}, 높이 ${height}`;
    }
    function follow(event: PointerEvent, id: string, resize: boolean) {
        const entry = doc?.widgets.find(w => w.id === id), element = parts.get(id)?.element;
        if (event.button || !entry || !element || !doc || root.closest(".dash-narrow")) return;
        event.preventDefault();
        endDrag?.(true);
        const current = new AbortController(), {signal} = current, start = doc, [x,y,w,height] = entry.rect;
        const cell = (root.clientWidth + gap) / doc.columns, top = root.getBoundingClientRect().top;
        let rect = entry.rect;
        const handle = event.currentTarget as HTMLElement;
        handle.setPointerCapture(event.pointerId);
        element.classList.add("dash-moving");
        const end = (restore = false) => {
            if (endDrag === end) endDrag = undefined;
            current.abort();
            if (handle.hasPointerCapture?.(event.pointerId)) handle.releasePointerCapture(event.pointerId);
            element.classList.remove("dash-moving");
            if (restore && !disposed) show(start);
        };
        endDrag = end;
        handle.addEventListener("pointermove",e => {
            const dx = (e.clientX - event.clientX) / cell, dy = (e.clientY - event.clientY + top - root.getBoundingClientRect().top) / (rowHeight + gap);
            rect = resize ? bounded([x,y,w + dx,height + dy],start.columns,minimum(id)) : moved([x + dx,y + dy,w,height],start.columns);
            show(place(start,id,rect));
            element.scrollIntoView({block:"nearest"});
        },{signal});
        handle.addEventListener("pointerup",() => { end(); commit(id,rect); },{signal});
        for (const name of ["pointercancel","lostpointercapture"] as const) handle.addEventListener(name,() => { end(true); },{signal});
        window.addEventListener("keydown",e => { if (e.key === "Escape") { e.preventDefault(); end(true); } },{signal});
    }
    function keys(event: KeyboardEvent, id: string) {
        const entry = doc?.widgets.find(w => w.id === id);
        if (!entry || event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return;
        const step = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key], [x,y,w,height] = entry.rect;
        if (step && doc) {
            event.preventDefault();
            const rect = event.shiftKey ? bounded([x,y,w + step[0],height + step[1]],doc.columns,minimum(id))
                : moved([x + step[0],y + step[1],w,height],doc.columns);
            commit(id,rect);
        }
        else if (event.key === "Enter") { event.preventDefault(); options.settings?.(id); }
        else if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); remove(id); }
    }
    function remove(id: string) {
        if (!doc) return;
        options.change?.(removeWidget(doc,id));
        live.textContent = "위젯을 뺐습니다.";
    }
    function build(entry: WidgetEntry) {
        const editing = options.mode === "edit", body = h("div",{class:"dash-body"}), title = named(entry,catalog);
        // Nothing inside an example can be pressed.
        body.inert = options.mode !== "live";
        // One row has no room for a title above a button.
        const bare = !editing && entry.type === "ccc.action" && !entry.title;
        const header = h("header",{hidden:bare},h("span",{class:"ui-clip"},title));
        const element = h("section",{class:"dash-widget",data:{id:entry.id},ariaLabel:title,attrs:{role:"listitem"}},header,body);
        if (editing) {
            element.tabIndex = 0;
            element.dataset.key = "widget:" + entry.id;
            element.setAttribute("aria-description","화살표로 이동, Shift와 화살표로 크기 변경, Enter로 설정, Delete로 빼기");
            element.addEventListener("keydown",event => keys(event,entry.id));
            const tools = [iconButton("edit","설정",() => options.settings?.(entry.id),{data:{key:"settings:" + entry.id}}),iconButton("close","빼기",() => remove(entry.id),{data:{key:"remove:" + entry.id}})];
            for (const tool of tools) tool.addEventListener("pointerdown",event => event.stopPropagation());
            header.append(...tools);
            header.addEventListener("pointerdown",event => follow(event,entry.id,false));
            const handle = h("div",{class:"dash-handle",tip:"끌어서 크기 변경",attrs:{"aria-hidden":"true"}});
            handle.addEventListener("pointerdown",event => follow(event,entry.id,true));
            element.append(handle);
        }
        const content = mountWidget(body,app,entry,catalog,scope,options.mode !== "live",doc?.id,undefined,options.settings ? () => options.settings!(entry.id) : undefined);
        content.setVisible(visible);
        let renew: (() => void) | undefined;
        if (options.mode === "live") {
            let waitingPrompt: Element | undefined;
            const late = lateDrawing(element,() => {
                if (disposed || !doc || parts.get(entry.id)?.element !== element) return;
                const openPrompt = document.querySelector("dialog[open]");
                if (openPrompt) {
                    if (waitingPrompt !== openPrompt) {
                        waitingPrompt = openPrompt;
                        openPrompt.addEventListener("close",() => {
                            if (waitingPrompt === openPrompt) waitingPrompt = undefined;
                            setTimeout(() => { if (!disposed) late.late(); });
                        },{once:true});
                    }
                    return;
                }
                drawDoc(doc,catalog,entry.id);
            });
            renew = late.late;
        }
        return {element,content,renew};
    }
    function drawDoc(next: DashboardDocument, about: Catalog, renewId?: string) {
        if (disposed) return;
        endDrag?.(false);
        doc = next;
        catalog = about;
        const active = document.activeElement;
        const focused = isFocusable(active) && root.contains(active) ? active : undefined;
        const focusedWidget = focused?.closest<HTMLElement>(".dash-widget")?.dataset.id;
        const focusedKey = focused ? focused.dataset.key ?? lateKeyOf(root,focused) : undefined;
        const focusedIndex = focused ? [...root.children].findIndex(e => e.contains(focused)) : -1;
        const toRenew: (() => void)[] = [];
        for (const w of next.widgets) {
            const {rect:_rect,...rest} = w, old = parts.get(w.id);
            const info = about.widgets.find(v => v.id === w.type);
            const isView = !!info && "view" in info.source;
            const isGraph = !!info && "query" in info.source && info.source.query === "graph";
            // A project can be archived and restored while its widget is on the screen.
            const there = isGraph
                ? about.projects
                : typeof w.project === "string"
                    ? about.projects.some(p => p.id === w.project)
                    : isView ? (about.projects.length === 1 ? about.projects[0].id : about.projects.length > 0) : false;
            const autoKey = typeof w.automationId === "string" ? (about.automations.find(a => a.id === w.automationId) ?? about.automations.length > 0) : 0;
            const key = JSON.stringify([next.id,rest,info,autoKey,there]);
            if (old?.key === key) continue;
            if (old && options.mode === "live" && old.docId === next.id && renewId !== w.id && old.renew) {
                if (!inRenew) toRenew.push(old.renew);
                continue;
            }
            old?.content.dispose();
            const made = build(w);
            if (old) old.element.replaceWith(made.element);
            parts.set(w.id,{...made,key,docId:next.id});
        }
        for (const [id,part] of parts) if (!next.widgets.some(w => w.id === id)) { part.content.dispose(); part.element.remove(); parts.delete(id); }
        // Also the order on one column and for the keyboard. Elements already in place are not touched.
        for (const [i,w] of readingOrder(next.widgets).entries()) {
            const {element} = parts.get(w.id)!;
            if (root.children[i] !== element) keepPut(root,element,root.children[i] ?? null);
        }
        if (focused?.isConnected && document.activeElement !== focused) focused.focus();
        else if (focused && !focused.isConnected && document.activeElement === document.body) {
            const nextEl = focusedWidget ? parts.get(focusedWidget)?.element : undefined;
            const found = focusedKey === undefined ? null : nextEl?.querySelector(`[data-key="${CSS.escape(focusedKey)}"]`) ?? null;
            const same = isFocusable(found) ? found : undefined;
            if (same && same.checkVisibility?.() !== false && !same.closest("[inert]")) same.focus({preventScroll:true});
            else if (nextEl?.isConnected) restFocus(nextEl);
            else if (options.mode === "live") {
                const sibling = focusedIndex >= 0 ? root.children[Math.min(focusedIndex,root.children.length - 1)] : root.firstElementChild;
                const fallback = sibling instanceof HTMLElement ? sibling : root.closest<HTMLElement>(".dash-root") ?? root;
                if (fallback.isConnected) restFocus(fallback);
            }
        }
        show(next);
        if (toRenew.length) {
            inRenew = true;
            try { for (const run of toRenew) run(); }
            finally { inRenew = false; }
        }
    }
    return {
        element:root, status:live,
        draw(next: DashboardDocument, about: Catalog) { drawDoc(next,about); },
        setVisible(next: boolean) { visible = next; for (const {content} of parts.values()) content.setVisible(next); },
        setScope(next: Scope) { scope = next; for (const {content} of parts.values()) content.setScope(next); },
        dispose() { disposed = true; endDrag?.(false); for (const {content} of parts.values()) content.dispose(); parts.clear(); root.remove(); live.remove(); },
    };
}
export type Grid = ReturnType<typeof createGrid>;
