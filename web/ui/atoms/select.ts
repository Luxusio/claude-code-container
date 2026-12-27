import { h } from "../element";

/** `blocked`: why it cannot be chosen now. It is shown behind the label, because a closed list cannot explain anything. */
export interface Option { value: string; label: string; blocked?: string; /** Options with the same words here that follow each other stand below them. */ group?: string }

/** Keeps the choice if it still exists. Otherwise the first one that can be chosen is taken. With `missing` a saved choice
 *  that is no longer offered stays visible with this reason, where another one in its place would be wrong. */
export function setOptions(select: HTMLSelectElement, options: Option[], value = select.value, missing?: string) {
    const gone = missing !== undefined && value !== "" && !options.some(o => o.value === value);
    const shown = gone ? [...options,{value,label:value,blocked:missing}] : options;
    const rows: HTMLElement[] = [];
    let group: HTMLElement | undefined, name: string | undefined;
    for (const o of shown) {
        const row = h("option",{value:o.value,disabled:!!o.blocked},o.label + (o.blocked ? " (" + o.blocked + ")" : ""));
        if (o.group !== name) {
            name = o.group;
            group = name === undefined ? undefined : h("optgroup",{label:name});
            if (group) rows.push(group);
        }
        if (group) group.append(row); else rows.push(row);
    }
    select.replaceChildren(...rows);
    const usable = options.filter(o => !o.blocked);
    select.value = gone ? value : (usable.find(o => o.value === value) ?? usable[0])?.value ?? "";
}
export function select(options: Option[], {value = "",label,missing,
    onchange}: {value?: string; label?: string; missing?: string; onchange?(value: string): void} = {}) {
    const made = h("select",{class:"ui-input",...(label ? {ariaLabel:label} : {}),onchange:() => onchange?.(made.value)});
    setOptions(made,options,value,missing);
    return made;
}
