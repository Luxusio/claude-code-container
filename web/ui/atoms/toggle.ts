import { h } from "../element";
import "./toggle.css";

/** A setting that applies at once. Shows the old value again if `onchange` fails; the failure itself goes to the caller. */
export function toggle(label: string, {checked = false,onchange}: {checked?: boolean; onchange?(checked: boolean): unknown} = {}) {
    let running = false;
    const box = h("input",{type:"checkbox",checked,attrs:{role:"switch"},onclick:event => { if (running) event.preventDefault(); },async onchange() {
        const wanted = box.checked;
        running = true;
        box.setAttribute("aria-busy","true");
        try { await onchange?.(wanted); }
        catch (error) { box.checked = !wanted; throw error; }
        finally { running = false; box.removeAttribute("aria-busy"); }
    }});
    return h("label",{class:"ui-toggle"},box,h("span",{},label));
}
