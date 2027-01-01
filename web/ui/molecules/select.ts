import { h, mark } from "../element";
import { toolIcon } from "../atoms/icon";
import { setTip } from "../atoms/tip";
import { closePopoverSilently } from "./float";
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
    const own = parts.get(select)!, has = options.some(o => o.value === value), gone = missing !== undefined && value !== "" && !has;
    const usable = options.filter(o => !o.blocked);
    own.offered = gone ? [...options,{value,label:value,blocked:missing}] : options;
    own.value = gone || missing !== undefined && value !== "" && has ? value : (usable.find(o => o.value === value) ?? usable[0])?.value ?? "";
    own.draw();
}
/** Silently closes an open `select` popover and resets `aria-expanded`. */
export function closeSelect(control: Select): void {
    const list = control.popoverTargetElement as HTMLElement | null;
    if (list?.matches?.(":popover-open")) closePopoverSilently(list);
    control.setAttribute("aria-expanded","false");
}
/** Other words for one option, or a reason why it cannot be chosen now. What is chosen stays chosen. */
export function alterOption(select: Select, value: string, change: Partial<Option>) {
    const own = parts.get(select)!;
    own.offered = own.offered.map(o => o.value === value ? {...o,...change} : o);
    own.draw();
}
/** One of several, of which only the chosen one is in sight. For a few that matter take `choice`. */
export function select(options: Option[], {value = "",label,missing,quiet = false,
    onchange,onclose}: {value?: string; label?: string; missing?: string; /** Without a ground, inside of something that has one, such as the box for messages. */ quiet?: boolean; onchange?(value: string): void; onclose?(): void} = {}): Select {
    const face = h("span",{class:"ui-label"});
    const made = h("button",{type:"button",class:"ui-input ui-select" + (quiet ? " ui-select-quiet" : ""),role:"combobox",...(label ? {ariaLabel:label} : {}),onchange:() => onchange?.(own.value)},face) as Select;
    let logo: string | undefined, said = "";
    const own = {offered:options,value,draw() {
        const chosen = own.offered.find(o => o.value === own.value);
        const text = chosen ? named(chosen) : "", widest = own.offered.map(named).reduce((a,b) => room(b) > room(a) ? b : a,"");
        // Only what differs: an element that is taken out while it is pressed gets no click.
        if (face.textContent !== text) face.textContent = text;
        // As wide as its longest entry, so that a choice moves nothing beside it.
        if (face.dataset.widest !== widest) face.dataset.widest = widest;
        // A long name is cut off, and the whole one stands nowhere else while the list is closed. Words that the page gave it stay.
        if ((made.dataset.tip ?? "") === said) { setTip(made,text); said = text; }
        if (logo !== chosen?.logo) { logo = chosen?.logo; made.replaceChildren(...(logo ? [toolIcon(logo)] : []),face); }
    }};
    parts.set(made,own);
    Object.defineProperties(made,{
        value:{configurable:true,get:() => own.value,set(next: string) { own.value = own.offered.some(o => o.value === next) ? next : ""; own.draw(); }},
        offered:{get:() => own.offered},
    });
    function take(value: string) {
        // It may have been taken away while the list was open.
        if (value === own.value || !own.offered.some(o => o.value === value && !o.blocked)) return;
        own.value = value;
        own.draw();
        made.dispatchEvent(new Event("change",{bubbles:true}));
    }
    // The first letter of a name chooses it without the list, and again the next one.
    made.addEventListener("keydown",event => {
        if (event.isComposing || event.keyCode === 229) return;
        if (made.disabled || made.ariaDisabled === "true" || made.getAttribute("aria-disabled") === "true"
            || made.ariaBusy === "true" || made.getAttribute("aria-busy") === "true") return;
        if (event.key.length !== 1 || event.key === " " || event.ctrlKey || event.metaKey || event.altKey) return;
        const usable = own.offered.filter(o => !o.blocked), at = usable.findIndex(o => o.value === own.value);
        const next = [...usable.slice(at + 1),...usable.slice(0,at + 1)].find(o => o.label.toLowerCase().startsWith(event.key.toLowerCase()));
        if (next) take(next.value);
    });
    const list = menu(made,() => own.offered.map((o,i) => ({label:o.label || "선택 안 함",checked:o.value === own.value,...(o.logo ? {logo:o.logo} : {}),...(o.blocked ? {blocked:o.blocked} : {}),
        ...(o.group && o.group !== own.offered[i - 1]?.group ? {heading:o.group} : {}),data:{value:o.value},run:() => take(o.value)})),{choice:true});
    mark(made,"aria-expanded","false");
    list.addEventListener("beforetoggle",event => {
        if (event.defaultPrevented) return;
        mark(made,"aria-expanded",String((event as ToggleEvent).newState === "open"));
    });
    list.addEventListener("toggle",event => {
        const open = (event as ToggleEvent).newState === "open";
        if (!open && list.matches(":popover-open")) return;
        mark(made,"aria-expanded",String(open));
        if (!open) onclose?.();
    });
    setOptions(made,options,value,missing);
    return made;
}
