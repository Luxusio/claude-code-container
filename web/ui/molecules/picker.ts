import { toolIcon } from "../atoms/icon";
import type { Option } from "../atoms/select";
import { h, mark } from "../element";
import { menu } from "./menu";
import "./picker.css";

/** `logo`: the tool whose mark stands before the label, as in `toolIcon`. */
export interface PickerOption extends Option { logo?: string }
export interface Picker {
    root: HTMLElement;
    /** A value that is not offered shows its own name. Setting it does not call `onchange`. */
    value: string;
    options(next: PickerOption[]): void;
}
/** A choice inside of something that has an outline already, such as the box for messages. It opens the menu of CCC, never the list of the browser,
 *  and shows no outline but that of the keyboard. `label` says what is chosen, for screen readers. */
export function picker(options: PickerOption[], {value = options.find(o => !o.blocked)?.value ?? "",label,onchange}: {value?: string; label: string; onchange?(value: string): void}): Picker {
    const face = h("span",{class:"ui-label"}), opener = h("button",{type:"button",class:"ui-button quiet ui-picker"},face), root = h("span",{class:"ui-picker-place"},opener);
    let now = value;
    function draw() {
        const chosen = options.find(o => o.value === now), name = chosen?.label ?? now;
        face.textContent = name;
        opener.replaceChildren(...(chosen?.logo ? [toolIcon(chosen.logo)] : []),face);
        mark(opener,"aria-label",label + ": " + name);
    }
    draw();
    menu(opener,() => options.map((o,i) => ({label:o.label,checked:o.value === now,...(o.logo ? {logo:o.logo} : {}),...(o.blocked ? {blocked:o.blocked} : {}),
        ...(o.group && o.group !== options[i - 1]?.group ? {heading:o.group} : {}),data:{value:o.value},run() {
            if (o.value === now) return;
            now = o.value;
            draw();
            onchange?.(now);
        }})));
    return {root,get value() { return now; },set value(next) { if (next !== now) { now = next; draw(); } },options(next) { options = next; draw(); }};
}
