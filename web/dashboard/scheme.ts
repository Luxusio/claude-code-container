import { movePanel, panelsOf, removePanel, type LayoutDocument, type LayoutNode, type Side } from "../../src/dashboard/domain/index.js";
import { panels } from "../app/panels";
import { h, bare } from "../ui";

const own = new Map([["session","대화"],["files","파일"],["editor","에디터"],["terminal","터미널"]]);
/** Panels a screen layout can hold here. */
export const panelTitles = (external: {id: string; title: string}[] = []) => new Map([...own,
    ...panels.filter(p => p.entry === "session" || p.place !== "settings").map(p => [p.id,p.title] as const),...external.map(p => [p.id,p.title] as const)]);

type Split = Extract<LayoutNode,{split: string}>;
/** The whole screen as a drawing. Panels are dragged between groups, or to an edge to split a group. */
export function createScheme(titles: ReadonlyMap<string,string>, change?: (next: LayoutDocument) => void) {
    const root = h("div",{class:"dash-scheme"}), status = h("div",{class:"dash-hidden",attrs:{"aria-live":"polite"}});
    let doc: LayoutDocument, endDrag: (() => void) | undefined;
    const title = (id: string) => titles.get(id) ?? id;
    const groups = () => [...root.querySelectorAll<HTMLElement>(".dash-group")];
    const path = (group: HTMLElement) => group.dataset.path ? group.dataset.path.split(".").map(Number) : [];
    function apply(next: LayoutNode, panel: string, text: string) {
        if (JSON.stringify(next) === JSON.stringify(doc.root)) return;
        change?.({...doc,root:next});
        status.textContent = title(panel) + " " + text;
        root.querySelector<HTMLElement>('.dash-chip[data-panel="' + CSS.escape(panel) + '"]')?.focus();
    }
    function side(group: HTMLElement, x: number, y: number): Side {
        const r = group.getBoundingClientRect(), near: [number, Side][] = [[(x - r.left) / r.width,"left"],[(r.right - x) / r.width,"right"],[(y - r.top) / r.height,"above"],[(r.bottom - y) / r.height,"below"]];
        const [distance,edge] = near.sort((a,b) => a[0] - b[0])[0];
        return distance < .22 ? edge : "center";
    }
    function follow(event: PointerEvent, panel: string) {
        if (event.button || !change) return;
        event.preventDefault();
        endDrag?.();
        const chip = event.currentTarget as HTMLElement, life = new AbortController(), {signal} = life;
        let target: {group: HTMLElement; side: Side} | undefined;
        chip.focus();
        chip.setPointerCapture(event.pointerId);
        const clear = () => { for (const g of groups()) delete g.dataset.drop; };
        const end = () => {
            if (endDrag === end) endDrag = undefined;
            life.abort();
            clear();
            if (chip.hasPointerCapture?.(event.pointerId)) chip.releasePointerCapture(event.pointerId);
        };
        endDrag = end;
        chip.addEventListener("pointermove",e => {
            clear();
            const group = groups().find(g => { const r = g.getBoundingClientRect(); return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom; });
            target = group && Math.hypot(e.clientX - event.clientX,e.clientY - event.clientY) > 5 ? {group,side:side(group,e.clientX,e.clientY)} : undefined;
            if (target) target.group.dataset.drop = target.side;
        },{signal});
        chip.addEventListener("pointerup",() => { end(); if (target) apply(movePanel(doc.root,panel,path(target.group),target.side),panel,"옮겼습니다."); },{signal});
        for (const name of ["pointercancel","lostpointercapture"] as const) chip.addEventListener(name,end,{signal});
        window.addEventListener("keydown",e => { if (e.key === "Escape") { e.preventDefault(); end(); } },{signal});
    }
    function keys(event: KeyboardEvent, panel: string) {
        if (!change || event.altKey || event.ctrlKey || event.metaKey) return;
        const sides: Record<string,Side> = {ArrowLeft:"left",ArrowRight:"right",ArrowUp:"above",ArrowDown:"below"}, all = groups();
        const here = all.findIndex(g => g.contains(event.currentTarget as Node));
        if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); return apply(removePanel(doc.root,panel),panel,"뺐습니다."); }
        if (!sides[event.key]) return;
        event.preventDefault();
        if (event.shiftKey) return apply(movePanel(doc.root,panel,path(all[here]),sides[event.key]),panel,"나누었습니다.");
        const next = all[here + (event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1)];
        if (next) apply(movePanel(doc.root,panel,path(next),"center"),panel,"옮겼습니다.");
    }
    function draw(node: LayoutNode, at: number[], size: number): HTMLElement {
        let element: HTMLElement;
        if ("tabs" in node) element = h("div",{class:"dash-group",data:{path:at.join(".")},attrs:{role:"group","aria-label":"탭 묶음"}},...(node.tabs as string[]).map(id => {
            const chip = bare({class:"dash-chip" + (titles.has(id) ? "" : " missing"),data:{panel:id,key:"panel:" + id},disabled:!change,tip:titles.has(id) ? "" : "이 컴퓨터에 없는 패널입니다. 자리는 보관합니다.",
                ...(change ? {attrs:{"aria-description":"화살표로 다른 묶음에 이동, Shift와 화살표로 화면 나누기, Delete로 빼기"}} : {})},title(id));
            chip.addEventListener("pointerdown",event => follow(event,id));
            chip.addEventListener("keydown",event => keys(event,id));
            return chip;
        }));
        else {
            const {split,children,sizes} = node as Split;
            element = h("div",{class:"dash-split",data:{split}},...children.map((c,i) => draw(c,[...at,i],sizes?.[i] ?? 1)));
        }
        element.style.flex = size + " 1 0";
        return element;
    }
    return {element:root,status,draw(next: LayoutDocument) { endDrag?.(); doc = next; root.replaceChildren(draw(next.root,[],1)); },dispose() { endDrag?.(); },
        missing: () => [...titles].filter(([id]) => !panelsOf(doc.root).includes(id))};
}
