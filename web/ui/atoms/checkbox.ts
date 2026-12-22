import { h } from "../element";
import "./checkbox.css";

/** One of several things to choose. It takes effect together with the form around it; what applies at once is a `toggle`. */
export const checkbox = (label: string, {checked = false,onchange}: {checked?: boolean; onchange?(checked: boolean): void} = {}) =>
    h("label",{class:"ui-check"},h("input",{type:"checkbox",checked,
        onchange:event => onchange?.((event.target as HTMLInputElement).checked)}),h("span",{},label));
