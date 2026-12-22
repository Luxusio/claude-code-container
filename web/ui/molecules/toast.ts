import { iconButton } from "../atoms";
import { h } from "../element";

export interface ToastOptions {
    /** Stays until the user closes it. For everything they have to read. */
    stay?: boolean;
    /** Takes the place of an earlier one with the same key. */
    key?: string;
}
const shownFor = 6000;
let region: HTMLElement | undefined;
const open = new Map<string,() => void>();

/** A message beside the work. It never takes the focus. Returns the way to close it. */
export function toast(content: string | Node, {stay = false,key}: ToastOptions = {}) {
    region ??= h("div",{class:"ui-toasts",popover:"manual",attrs:{role:"region","aria-label":"메시지"}});
    if (!region.isConnected) document.body.append(region);
    if (key !== undefined) open.get(key)?.();
    let timer = 0;
    const close = () => {
        clearTimeout(timer);
        if (key !== undefined && open.get(key) === close) open.delete(key);
        item.remove();
        if (!region?.childElementCount && region?.matches(":popover-open")) region.hidePopover();
    };
    const wait = () => { clearTimeout(timer); if (!stay) timer = window.setTimeout(close,shownFor); };
    const item = h("div",{class:"ui-toast",attrs:typeof content === "string" ? {role:"status"} : {}},
        typeof content === "string" ? h("p",{},content) : content,iconButton("close","메시지 닫기",close));
    // Time stands still while the user reads or uses it.
    for (const pause of ["pointerenter","focusin"]) item.addEventListener(pause,() => clearTimeout(timer));
    for (const resume of ["pointerleave","focusout"]) item.addEventListener(resume,wait);
    region.append(item);
    // Opened again so that it lies above a dialog that came later.
    if (region.matches(":popover-open")) region.hidePopover();
    region.showPopover();
    if (key !== undefined) open.set(key,close);
    wait();
    return close;
}
