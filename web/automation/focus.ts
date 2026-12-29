/** A part of a form as the user finds it: its block or step, and its name there. */
function nameOf(e: Element) {
    const place = e.closest<HTMLElement>("[data-block],[data-step]"), {labels} = e as HTMLInputElement, own = (e as HTMLElement).dataset.key;
    const name = own ?? (e.classList.contains("auto-face") ? "" : e.getAttribute("aria-label") ?? (labels?.length ? labels[0].textContent : (e.querySelector("summary") ?? e).textContent));
    return [place?.dataset.block ?? place?.dataset.step,e.tagName,name].join("|");
}
const every = (root: HTMLElement, what: string) => [...root.querySelectorAll<HTMLElement>(what)];
/** What the keyboard can reach. An open menu lies on top and closes by itself. */
const reached = (root: HTMLElement) => every(root,"button,input,textarea,summary").filter(e => !e.closest("[popover]") && e.checkVisibility());
const same = (all: HTMLElement[], e: HTMLElement) => { const name = nameOf(e), alike = all.filter(x => nameOf(x) === name); return {name,at:alike.indexOf(e)}; };

/** Call it before `root` is drawn anew, and what it gives afterwards. The keyboard stays on the control that has the same name in the same place.
 *  If that is gone it goes to `or`, or to what stands there now. What the user unfolded stays unfolded. */
export function keepPlace(root: HTMLElement, or?: () => HTMLElement | null | undefined): () => void {
    const active = document.activeElement as HTMLElement | null, inside = !!active && root.contains(active);
    const before = inside ? reached(root) : [], held = inside && before.includes(active) ? same(before,active) : undefined;
    const folds = every(root,"details"), open = every(root,"details[open]").map(d => same(folds,d));
    return () => {
        const now = every(root,"details"), names = now.map(nameOf);
        for (const {name,at} of open) { const found = now.filter((_,i) => names[i] === name)[at] as HTMLDetailsElement | undefined; if (found) found.open = true; }
        // Somebody chose another place meanwhile. What is out of sight now has lost the keyboard too.
        const at = document.activeElement;
        if (!held || at && at !== document.body && at.checkVisibility()) return;
        const all = reached(root), found = all.filter(e => nameOf(e) === held.name)[held.at] ?? or?.() ?? all[Math.min(before.indexOf(active!),all.length - 1)];
        found?.focus({preventScroll:true});
    };
}
