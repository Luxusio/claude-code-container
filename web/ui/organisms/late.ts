import { isControl, restFocus } from "../atoms/rest";

/** Something is being typed or chosen in the box, or the focus stands on what nobody would find again after a drawing. */
const working = (box: Element) => {
    const at = document.activeElement;
    if (!(at instanceof HTMLElement) || !box.contains(at)) return false;
    if (at.matches("input:not([type=checkbox],[type=radio],[type=file]),textarea") || at.isContentEditable || at.ariaExpanded === "true" || !!at.closest?.(".ui-menu:popover-open")) return true;
    return at !== box && (isControl(at) || at.tabIndex >= 0) && at.dataset.key === undefined;
};
/** Whether a press began in the box and goes on. What is drawn anew meanwhile never gets the click. `ended`: called after the click of a press has come. */
export function pressing(box: HTMLElement, ended: () => void) {
    let pressed = false, over = new AbortController();
    function begin() {
        over.abort();
        over = new AbortController();
        pressed = true;
        const {signal} = over, end = () => {
            over.abort();
            pressed = false;
            setTimeout(ended);
        };
        // A menu or another window can take the end of a press away.
        for (const taken of ["pointercancel","contextmenu","blur"]) window.addEventListener(taken,end,{signal});
        return {signal,end};
    }
    // The space bar presses a button when it goes up, and Enter at once.
    box.addEventListener("keydown",event => {
        if (event.key !== " " || event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || !(event.target as Element).matches("button,summary,[type=checkbox],[type=radio],[role=button],[role=option]")) return;
        const {signal,end} = begin();
        window.addEventListener("keyup",e => { if (e.key === " ") end(); },{signal,capture:true});
        box.addEventListener("focusout",end,{signal});
    });
    box.addEventListener("pointerdown",event => {
        if (event.button > 0) return;
        const {signal,end} = begin();
        window.addEventListener("pointerup",({pointerType}) => {
            if (pointerType !== "touch") { end(); return; }
            // The click of a finger comes later, if it comes at all.
            window.addEventListener("click",end,{signal,capture:true});
            const none = setTimeout(end,500);
            signal.addEventListener("abort",() => { clearTimeout(none); });
        },{signal});
    });
    return () => pressed;
}
/** Draws a form anew: `now` when the user did something for it, `late` for an answer or a signal that nobody at the form waits for. While the
 *  user types or chooses there, a late drawing waits until they leave the field, so it takes neither the text nor the focus away. A press
 *  that ends in the form counts to its end, because a button that is drawn anew meanwhile never gets the click. */
export function lateDrawing(box: HTMLElement, draw: () => void) {
    let due = false;
    function now() {
        due = false;
        draw();
    }
    function late() {
        if (!due || !box.isConnected || pressed() || working(box)) return;
        const wasInside = box.contains(document.activeElement);
        const key = wasInside ? (document.activeElement as HTMLElement).dataset.key : undefined;
        now();
        if (key !== undefined) box.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus({preventScroll:true});
        if (wasInside && document.activeElement === document.body) restFocus(box);
    }
    const pressed = pressing(box,late);
    // The next field has the focus right after this.
    box.addEventListener("focusout",() => setTimeout(late));
    return {now,late() { due = true; late(); }};
}
