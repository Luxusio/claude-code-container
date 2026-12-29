import { restFocus } from "../ui/atoms/rest";

/** A part of a form as the user finds it: its block or step, and its name there. */
function nameOf(e: Element) {
    const place = e.closest<HTMLElement>("[data-block],[data-step]"), {labels} = e as HTMLInputElement, own = (e as HTMLElement).dataset.key;
    const name = own ?? (e.classList.contains("auto-face") ? "" : e.getAttribute("aria-label") ?? (labels?.length ? labels[0].textContent : (e.querySelector("summary") ?? e).textContent));
    return [place?.dataset.block ?? place?.dataset.step,e.tagName,name].join("|");
}
const every = (root: HTMLElement, what: string) => [...root.querySelectorAll<HTMLElement>(what)];
const headings = (root: HTMLElement) => every(root,"h2,h3,h4").filter(e => e.checkVisibility());
/** What the keyboard can reach. An open menu lies on top and closes by itself. */
const reached = (root: HTMLElement) => every(root,"button,input,select,textarea,summary").filter(e => !e.closest("[popover]") && e.checkVisibility());
const same = (all: HTMLElement[], e: HTMLElement) => { const name = nameOf(e), alike = all.filter(x => nameOf(x) === name); return {name,at:alike.indexOf(e)}; };

/** For a button that takes itself away. The next one gets its name, such as the second of several values, but is not the same. */
export function leaving(made: HTMLButtonElement) {
    made.addEventListener("click",() => { made.dataset.gone = ""; },true);
    return made;
}
type TextControl = HTMLInputElement | HTMLTextAreaElement;
function readSelection(el: HTMLElement | null): {start: number; end: number; direction: "forward" | "backward" | "none"} | undefined {
    if (!el || (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA")) return undefined;
    try {
        const {selectionStart: start,selectionEnd: end,selectionDirection: direction} = el as TextControl;
        if (typeof start !== "number" || typeof end !== "number") return undefined;
        return {start,end,direction:direction ?? "none"};
    } catch { return undefined; }
}
/** Call it before `root` is drawn anew, and what it gives afterwards. The keyboard stays on the control that has the same name in the same place.
 *  If that is gone it never goes to another one, because Enter would do to that what was meant for the first. It rests on what `or` gives, else
 *  on the heading above. What the user unfolded stays unfolded. */
export function keepPlace(root: HTMLElement, or?: () => HTMLElement | null | undefined): () => void {
    const active = document.activeElement as HTMLElement | null, inside = !!active && active !== root && root.contains(active);
    const held = inside && active.dataset.gone === undefined && reached(root).includes(active) ? same(reached(root),active) : undefined;
    const selection = held ? readSelection(active) : undefined;
    const above = inside ? headings(root).filter(e => e === active || e.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING).length - 1 : -1;
    const folds = every(root,"details"), open = every(root,"details[open]").map(d => same(folds,d));
    return () => {
        const now = every(root,"details"), names = now.map(nameOf);
        for (const {name,at} of open) { const found = now.filter((_,i) => names[i] === name)[at] as HTMLDetailsElement | undefined; if (found) found.open = true; }
        // Somebody chose another place meanwhile. What is out of sight now has lost the keyboard too.
        const at = document.activeElement;
        if (!inside || at && at !== document.body && at.checkVisibility()) return;
        const found = held && reached(root).filter(e => nameOf(e) === held.name)[held.at];
        if (found) {
            found.focus({preventScroll:true});
            if (selection && (found.tagName === "INPUT" || found.tagName === "TEXTAREA")) {
                const field = found as TextControl;
                const limit = typeof field.value === "string" ? field.value.length : Infinity;
                try { field.setSelectionRange?.(Math.min(selection.start,limit),Math.min(selection.end,limit),selection.direction); }
                catch { /* non-selectable input type */ }
            }
            return;
        }
        const titles = headings(root);
        restFocus(or?.() ?? titles[Math.min(Math.max(above,0),titles.length - 1)] ?? root.closest<HTMLElement>("[data-block]") ?? root);
    };
}
