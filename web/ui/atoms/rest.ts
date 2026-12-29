/** Whether a key does something there: a button, a link or a field. */
export const isControl = (element: Element) => element.matches("a[href],button,input,select,textarea,summary");
/** Where the keyboard goes when the control in use is gone and none like it is left: a heading, a list or a log, never another action
 *  or a field in which Enter sends. A second Enter, meant for the first control, then does nothing. Nothing scrolls. */
export function restFocus(place: HTMLElement) {
    if (!place.hasAttribute("tabindex") && !isControl(place)) place.tabIndex = -1;
    place.focus({preventScroll:true});
}
const scopeBoundary = "dialog,.page,.dock-panel,aside,header,footer";
const containerBoundary = ".pages,#docks,.content,main";

/** Remembers `before`, by default what has the focus. If it was drawn again meanwhile, the element with the same `data-key` in the same place gets it. */
export function focusKeeper(before: Element | null | undefined = document.activeElement, preventScroll = false): () => void {
    if (!(before instanceof HTMLElement)) return () => {};
    const around: Element[] = [];
    for (let e: Element | null = before; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
        if (e !== before && e.matches?.(containerBoundary)) break;
        around.push(e);
        if (e.matches?.(scopeBoundary)) break;
    }
    const boundary = around.at(-1);
    return () => {
        if (boundary && (!boundary.isConnected || boundary.checkVisibility?.() === false)) return;
        const near = around.find(e => e.isConnected);
        if (!near) return;
        const key = before.dataset.key;
        const target = near === before ? before : key ? near.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) : null;
        if (!target || !target.isConnected || target.checkVisibility?.() === false) return;
        const modal = [...document.querySelectorAll?.<HTMLElement>("dialog:modal") ?? []].at(-1);
        if (modal && !modal.contains(target)) return;
        target.focus({preventScroll});
    };
}
