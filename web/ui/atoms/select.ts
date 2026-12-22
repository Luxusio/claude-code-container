import { h } from "../element";

/** `blocked`: why it cannot be chosen now. It is shown behind the label, because a closed list cannot explain anything. */
export interface Option { value: string; label: string; blocked?: string }

/** Keeps the choice if it still exists. Otherwise the first one that can be chosen is taken. */
export function setOptions(select: HTMLSelectElement, options: Option[], value = select.value) {
    select.replaceChildren(...options.map(o => h("option",{value:o.value,disabled:!!o.blocked},o.label + (o.blocked ? " (" + o.blocked + ")" : ""))));
    const usable = options.filter(o => !o.blocked);
    select.value = (usable.find(o => o.value === value) ?? usable[0])?.value ?? "";
}
export function select(options: Option[], {value = "",label,onchange}: {value?: string; label?: string; onchange?(value: string): void} = {}) {
    const made = h("select",{class:"ui-input",...(label ? {ariaLabel:label} : {}),onchange:() => onchange?.(made.value)});
    setOptions(made,options,value);
    return made;
}
