import { iconButton } from "../atoms/button";
import { h } from "../element";
import { leave } from "../leave";
import "./toast.css";

export interface ToastOptions {
    /** Stays until the user closes it. For everything they have to read. */
    stay?: boolean;
    /** Takes the place of an earlier one with the same key. */
    key?: string;
}
const shownFor = 6000;
let region: HTMLElement | undefined;
const open = new Map<string,() => void>();

/** While a dialog is open, everything outside of it is dead. So the messages live in the last one, and move on when it closes. */
function place(messages: HTMLElement) {
    const home = [...document.querySelectorAll<HTMLElement>("dialog:modal")].at(-1) ?? document.body;
    if (messages.parentNode !== home) home.append(messages);
    if (home !== document.body) home.addEventListener("close",moveOn,{once:true});
    // Opened again so that it lies above a dialog that came later.
    if (messages.matches(":popover-open")) messages.hidePopover();
    messages.showPopover();
}
function moveOn() { if (region?.childElementCount) place(region); }

/** A message beside the work. It never takes the focus. Returns the way to close it. */
export function toast(content: string | Node, {stay = false,key}: ToastOptions = {}) {
    if (!region) {
        region = h("div",{class:"ui-toasts",popover:"manual",attrs:{role:"region","aria-label":"메시지"}});
        // Not for the dialog around it, which may run something with Enter.
        region.addEventListener("keydown",event => event.stopPropagation());
    }
    if (key !== undefined) open.get(key)?.();
    let timer = 0;
    const close = () => {
        clearTimeout(timer);
        if (key !== undefined && open.get(key) === close) open.delete(key);
        item.classList.add("leaving");
        leave(item,() => {
            item.remove();
            if (!region?.childElementCount && region?.matches(":popover-open")) region.hidePopover();
        });
    };
    const wait = () => { clearTimeout(timer); if (!stay) timer = window.setTimeout(close,shownFor); };
    const item = h("div",{class:"ui-toast",attrs:typeof content === "string" ? {role:"status"} : {}},
        typeof content === "string" ? h("p",{},content) : content,iconButton("close","메시지 닫기",close));
    // Time stands still while the user reads or uses it.
    for (const pause of ["pointerenter","focusin"]) item.addEventListener(pause,() => clearTimeout(timer));
    for (const resume of ["pointerleave","focusout"]) item.addEventListener(resume,wait);
    region.append(item);
    place(region);
    if (key !== undefined) open.set(key,close);
    wait();
    return close;
}
