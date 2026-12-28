import { h, mark } from "../element";
import { toolIcon } from "../atoms/icon";
import { menu } from "./menu";
import "./select.css";

/** `blocked`: why it cannot be chosen now. It stands below the name, and behind it while the list is closed. */
export interface Option { value: string; label: string; blocked?: string; /** Options with the same words here that follow each other stand below them. */ group?: string;
    /** The tool whose mark stands before the name. */ logo?: string }
/** A button that shows what is chosen and opens the list of CCC. It is used like the field of the browser: `value`, `disabled`, `name`, `onchange`
 *  and the event `change`, which only a choice of the user causes. A value that is not offered is none. */
export interface Select extends HTMLButtonElement { readonly offered: readonly Option[] }

const parts = new WeakMap<Element,{offered: Option[]; value: string; draw(): void}>();
export const isSelect = (element: Element): element is Select => parts.has(element);
/** Hangul takes twice the room of a Latin letter. */
const room = (text: string) => [...text].reduce((sum,c) => sum + (c > "\u10ff" ? 2 : 1),0);
const named = (o: Option) => o.label + (o.blocked ? " (" + o.blocked + ")" : "");

/** Keeps the choice if it still exists. Otherwise the first one that can be chosen is taken. With `missing` a saved choice
 *  that is no longer offered stays visible with this reason, where another one in its place would be wrong. */
export function setOptions(select: Select, options: Option[], value = select.value, missing?: string) {
    const own = parts.get(select)!, gone = missing !== undefined && value !== "" && !options.some(o => o.value === value);
    const usable = options.filter(o => !o.blocked);
    own.offered = gone ? [...options,{value,label:value,blocked:missing}] : options;
    own.value = gone ? value : (usable.find(o => o.value === value) ?? usable[0])?.value ?? "";
    own.draw();
}
/** Other words for one option, or a reason why it cannot be chosen now. What is chosen stays chosen. */
export function alterOption(select: Select, value: string, change: Partial<Option>) {
    const own = parts.get(select)!;
    own.offered = own.offered.map(o => o.value === value ? {...o,...change} : o);
    own.draw();
}
/** One of several, of which only the chosen one is in sight. For a few that matter take `choice`. */
export function select(options: Option[], {value = "",label,missing,
    onchange}: {value?: string; label?: string; missing?: string; onchange?(value: string): void} = {}): Select {
    const face = h("span",{class:"ui-label"});
    const made = h("button",{type:"button",class:"ui-input ui-select",role:"combobox",...(label ? {ariaLabel:label} : {}),onchange:() => onchange?.(own.value)},face) as Select;
    const own = {offered:options,value,draw() {
        const chosen = own.offered.find(o => o.value === own.value);
        face.textContent = chosen ? named(chosen) : "";
        // As wide as its longest entry, so that a choice moves nothing beside it.
        face.dataset.widest = own.offered.map(named).reduce((a,b) => room(b) > room(a) ? b : a,"");
        made.replaceChildren(...(chosen?.logo ? [toolIcon(chosen.logo)] : []),face);
    }};
    parts.set(made,own);
    Object.defineProperties(made,{
        value:{configurable:true,get:() => own.value,set(next: string) { own.value = own.offered.some(o => o.value === next) ? next : ""; own.draw(); }},
        offered:{get:() => own.offered},
    });
    const list = menu(made,() => own.offered.map((o,i) => ({label:o.label || "선택 안 함",checked:o.value === own.value,...(o.logo ? {logo:o.logo} : {}),...(o.blocked ? {blocked:o.blocked} : {}),
        ...(o.group && o.group !== own.offered[i - 1]?.group ? {heading:o.group} : {}),data:{value:o.value},run() {
            // It may have been taken away while the list was open.
            if (o.value === own.value || !own.offered.some(now => now.value === o.value && !now.blocked)) return;
            own.value = o.value;
            own.draw();
            made.dispatchEvent(new Event("change",{bubbles:true}));
        }})),{choice:true});
    mark(made,"aria-expanded","false");
    list.addEventListener("toggle",event => mark(made,"aria-expanded",String((event as ToggleEvent).newState === "open")));
    setOptions(made,options,value,missing);
    return made;
}
