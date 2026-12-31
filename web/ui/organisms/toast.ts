import { iconButton } from "../atoms/button";
import { focusKeeper } from "../atoms/rest";
import { h } from "../element";
import { leave } from "../leave";
import "./toast.css";

export interface ToastOptions {
    /** Stays until the user closes it. For everything they have to read. */
    stay?: boolean;
    /** Takes the place of an earlier one with the same key. */
    key?: string;
    /** Called once when the toast closes (manually, programmatically, or by replacement). */
    onClose?(): void;
}
const shownFor = 6000;
let region: HTMLElement | undefined;
/** Gives the focus to what had it before the user went into the messages. */
let back: (() => void) | undefined;
const open = new Map<string,() => void>();

const topHome = () => [...document.querySelectorAll?.<HTMLElement>("dialog:modal") ?? []].at(-1) ?? document.body;
/** While a dialog is open, everything outside of it is dead. So the messages live in the last one, and move on when it closes. */
function place(messages: HTMLElement) {
    const home = topHome();
    const moved = messages.parentNode !== home;
    if (moved) {
        if (messages.matches(":popover-open")) messages.hidePopover();
        home.append(messages);
        if (home !== document.body) home.addEventListener("close",moveOn,{once:true});
    }
    if (!messages.matches(":popover-open")) messages.showPopover();
    keepClear();
}
/** Above the field at the bottom, in which the user may be writing, and above what a page marks with `data-clear` beside it. */
function keepClear() {
    if (!region?.matches(":popover-open")) return;
    region.style.bottom = "";
    region.style.maxHeight = "";
    if (region.parentNode !== document.body) return;
    const {left,right,bottom} = region.getBoundingClientRect();
    // A field that is larger is no line to write in, but the work itself.
    const lines = [...document.querySelectorAll("textarea,[data-clear]")].filter(f => f.checkVisibility({opacityProperty:true,visibilityProperty:true})).map(f => f.getBoundingClientRect())
        .filter(r => r.width > 40 && r.height > 0 && r.height < 240 && r.left < right && r.right > left).sort((a,b) => b.bottom - a.bottom);
    let end = bottom;
    // From the bottom up, because what is above one line may lie over the next.
    for (const r of lines) if (r.top < end && r.bottom > end - 60) end = r.top - 20;
    const safeEnd = Math.max(end,Math.min(bottom,96));
    if (safeEnd < bottom) {
        const offset = Math.max(0,Math.round(innerHeight - safeEnd));
        region.style.bottom = String(offset) + "px";
        region.style.maxHeight = Math.max(0,Math.floor(innerHeight - offset - 16)) + "px";
    }
}
let drawing = false;
function soon() {
    if (drawing) return;
    drawing = true;
    requestAnimationFrame(() => { drawing = false; keepClear(); });
}
function moveOn() { if (region?.childElementCount) place(region); }
/** Moves active toasts into the topmost modal dialog (or back to `document.body`) so they stay above `::backdrop` and out of `inert`. */
export const raiseToasts = moveOn;

/** A message beside the work. It never takes the focus. Returns the way to close it. */
export function toast(content: string | Node, {stay = false,key,onClose}: ToastOptions = {}) {
    if (!region) {
        region = h("div",{class:"ui-toasts",popover:"manual",attrs:{role:"region","aria-label":"메시지"}});
        // Not for the dialog around it, which may run something with Enter.
        region.addEventListener("keydown",event => event.stopPropagation());
        const outside = (other: EventTarget | null) => !region!.contains(other as Node | null);
        region.addEventListener("focusin",({relatedTarget}) => { if (relatedTarget && outside(relatedTarget)) back = focusKeeper(relatedTarget as Element,true); });
        // Not when the whole window loses the focus: then it comes back to the same place.
        region.addEventListener("focusout",({relatedTarget,target}) => { if (outside(relatedTarget) && document.activeElement !== target) back = undefined; });
        // The field comes, goes and grows while a message stays.
        for (const event of ["focusin","input","click"]) document.addEventListener(event,soon,{passive:true});
        addEventListener("resize",keepClear);
        // Another page comes without the user doing anything, for example after its session was closed.
        const changes = new MutationObserver(all => {
            if (!region?.childElementCount) return;
            const own = (c: MutationRecord) => region!.contains(c.target)
                || c.type === "childList" && [...c.addedNodes,...c.removedNodes].every(n => n === region);
            if (all.every(own)) return;
            if (topHome() !== region.parentNode) place(region);
            else soon();
        });
        changes.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:["hidden","class","style","open"]});
    }
    if (key !== undefined) open.get(key)?.();
    let timer = 0, closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        if (key !== undefined && open.get(key) === close) open.delete(key);
        // Whoever closed it with the focus in it, also with the mouse while writing, goes on where they were.
        if (item.contains(document.activeElement)) back?.();
        item.classList.add("leaving");
        leave(item,() => {
            item.remove();
            if (!region?.childElementCount && region?.matches(":popover-open")) region.hidePopover();
        });
        onClose?.();
    };
    const wait = () => { clearTimeout(timer); if (!closed && !stay && !item.matches(":hover,:focus-within")) timer = window.setTimeout(close,shownFor); };
    const item = h("div",{class:"ui-toast",attrs:typeof content === "string" ? {role:"status"} : {}},
        typeof content === "string" ? h("p",{},content) : content,iconButton("close","메시지 닫기",close));
    // Time stands still while the user reads or uses it.
    for (const pause of ["pointerenter","focusin"]) item.addEventListener(pause,() => clearTimeout(timer));
    for (const resume of ["pointerleave","focusout"]) item.addEventListener(resume,wait);
    region.append(item);
    place(region);
    // With many of them the new one is below the edge. Not while the user is at an earlier one, which would move away.
    if (!region.matches(":hover,:focus-within")) region.scrollTop = region.scrollHeight;
    if (key !== undefined) open.set(key,close);
    wait();
    return close;
}
