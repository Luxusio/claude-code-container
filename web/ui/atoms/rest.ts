/** Whether a key does something there: a button, a link or a field. */
export const isControl = (element: Element) => element.matches("a[href],button,input,select,textarea,summary");
/** Where the keyboard goes when the control in use is gone and none like it is left: a heading, a list or a log, never another action
 *  or a field in which Enter sends. A second Enter, meant for the first control, then does nothing. Nothing scrolls. */
export function restFocus(place: HTMLElement) {
    if (!place.hasAttribute("tabindex") && !isControl(place)) place.tabIndex = -1;
    place.focus({preventScroll:true});
}
/** Remembers `before`, by default what has the focus. If it was drawn again meanwhile, the element with the same `data-key` in the same place gets it. */
export function focusKeeper(before = document.activeElement, preventScroll = false): () => void {
    const around: Element[] = [];
    for (let e = before; e; e = e.parentElement) around.push(e);
    return () => {
        const near = around.find(e => e.isConnected);
        if (!(before instanceof HTMLElement) || !near) return;
        const key = before.dataset.key;
        const target = near === before ? before : key && near.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
        if (target) target.focus({preventScroll});
    };
}
