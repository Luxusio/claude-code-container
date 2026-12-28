/** Something is being typed or chosen in the box, or the focus stands on what nobody would find again after a drawing. */
const working = (box: Element) => {
    const at = document.activeElement;
    return at instanceof HTMLElement && box.contains(at) && (at.dataset.key === undefined || at.matches("input,textarea") || at.ariaExpanded === "true");
};
/** Draws a form anew: `now` when the user did something for it, `late` for an answer or a signal that nobody at the form waits for. While the
 *  user types or chooses there, a late drawing waits until they leave the field, so it takes neither the text nor the focus away. A press
 *  that ends in the form counts to its end, because a button that is drawn anew meanwhile never gets the click. */
export function lateDrawing(box: HTMLElement, draw: () => void) {
    let due = false, pressed = false;
    function now() {
        due = false;
        draw();
    }
    function late() {
        if (!due || pressed || working(box)) return;
        const key = box.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
        now();
        if (key !== undefined) box.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus({preventScroll:true});
    }
    // The next field has the focus, or the click has come, right after these.
    const look = () => setTimeout(late);
    box.addEventListener("pointerdown",() => {
        pressed = true;
        const ended = new AbortController();
        for (const end of ["pointerup","pointercancel"]) window.addEventListener(end,() => {
            ended.abort();
            pressed = false;
            look();
        },{signal:ended.signal});
    });
    box.addEventListener("focusout",look);
    return {now,late() { due = true; late(); }};
}
