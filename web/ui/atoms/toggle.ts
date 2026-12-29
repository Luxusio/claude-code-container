import { h } from "../element";
import "./toggle.css";

/** Makes a control one that applies at once. It shows the old value again if `apply` fails or answers false, which means that the
 *  failure was told. Until then it takes no other press. */
export function atOnce(box: HTMLInputElement, apply: (checked: boolean) => unknown, busy = false) {
    let running = busy;
    if (busy) box.setAttribute("aria-busy","true");
    box.onclick = event => { if (running) event.preventDefault(); };
    box.onchange = async () => {
        if (running) return;
        const wanted = box.checked;
        running = true;
        box.setAttribute("aria-busy","true");
        try { if (await apply(wanted) === false) box.checked = !wanted; }
        catch (error) { box.checked = !wanted; throw error; }
        finally { running = false; box.removeAttribute("aria-busy"); }
    };
    return box;
}
/** A setting that applies at once. */
export function toggle(label: string, {checked = false,onchange}: {checked?: boolean; onchange?(checked: boolean): unknown} = {}) {
    const box = atOnce(h("input",{type:"checkbox",checked,attrs:{role:"switch"}}),on => onchange?.(on));
    return h("label",{class:"ui-toggle"},box,h("span",{},label));
}
