import { h, mark, type Child } from "../element";
import { icon } from "./icon";
import { described, hideTip, renewTip, resting, setTip, showTip } from "./tip";

type Press = (event: MouseEvent) => unknown;
export interface ButtonState {
    label?: string;
    /** Why it cannot be pressed now. It stays reachable with the keyboard and says this. */
    blocked?: string;
    /** Something runs. It keeps its width and cannot be pressed again. A handler that returns a promise does this by itself. */
    busy?: boolean;
    /** For a button that switches something on and off in place, such as a filter. */
    pressed?: boolean;
}
export interface ButtonOptions extends ButtonState {
    /** One `main` button in a view. `quiet` has no border. */
    kind?: "main" | "plain" | "danger" | "quiet";
    icon?: string;
    /** What the label does not say, see `setTip`. */
    tip?: string;
    /** Sends the form around it. */
    submit?: boolean;
    /** `key` names what it does and to what. Drawn anew while that runs, the button is still busy, wherever it stands then. */
    data?: Record<string,string>;
}
/** The buttons of what runs, by their `data.key`. */
const runs = new Map<string,{all: Set<HTMLButtonElement>; live: boolean}>();
const locked = (button: Element) => button.getAttribute("aria-disabled") === "true" || button.getAttribute("aria-busy") === "true";

/** What a button says that cannot be pressed now. */
function reasonOf(button: HTMLButtonElement) {
    const reason = button.getAttribute("aria-description");
    // A picture alone does not say what cannot be done.
    const name = button.querySelector(".ui-label") ? "" : button.dataset.tip;
    return reason && locked(button) ? (name ? name + "\n" : "") + reason : "";
}
function build(name: string, content: Child[], onpress: Press | undefined, {submit,data}: ButtonOptions) {
    const button = h("button",{type:submit ? "submit" : "button",class:name,...(data ? {data} : {}),onclick(event) {
        if (locked(button)) {
            // Also stops the form, which presses this button when the user presses Enter in a field.
            event.preventDefault();
            event.stopPropagation();
            explain();
            return;
        }
        const key = data?.key, entry = key !== undefined && !runs.has(key) ? {all:new Set([button]),live:false} : undefined;
        if (entry) runs.set(key!,entry);
        let running: unknown;
        try { running = onpress?.(event); }
        catch (error) {
            if (entry && runs.get(key!) === entry) runs.delete(key!);
            throw error;
        }
        if (!(running instanceof Promise)) {
            if (entry && runs.get(key!) === entry) runs.delete(key!);
            return;
        }
        const all = entry?.all ?? new Set([button]);
        if (entry) entry.live = true;
        for (const each of all) setButton(each,{busy:true});
        void running.finally(() => {
            if (entry && runs.get(key!) === entry) runs.delete(key!);
            for (const each of all) setButton(each,{busy:false});
        });
    }},...content);
    function explain() {
        const reason = reasonOf(button);
        if (reason) showTip(button,reason);
    }
    button.addEventListener("pointerenter",event => { if (!resting(event)) explain(); });
    button.addEventListener("focus",() => { if (button.matches(":focus-visible")) explain(); });
    for (const end of ["pointerleave","blur"]) button.addEventListener(end,() => hideTip(button));
    button.addEventListener("keydown",event => { if (event.key === "Escape") hideTip(button); });
    return button;
}
/** One of the same key may run already. */
function join(button: HTMLButtonElement, {data}: ButtonOptions) {
    const entry = data?.key === undefined ? undefined : runs.get(data.key);
    if (!entry) return;
    if (entry.live) setButton(button,{busy:true});
    entry.all.add(button);
}
export function button(label: string, onpress?: Press, options: ButtonOptions = {}) {
    const made = build("ui-button " + (options.kind ?? "plain"),[options.icon && icon(options.icon),h("span",{class:"ui-label"},label)],onpress,options);
    if (options.tip) setTip(made,options.tip);
    setButton(made,options);
    join(made,options);
    return made;
}
/** The label is for screen readers and shown beside the button. */
export function iconButton(name: string, label: string, onpress?: Press, options: Omit<ButtonOptions,"label" | "kind" | "icon" | "tip"> = {}) {
    const made = build("ui-button icon",[icon(name)],onpress,options);
    made.setAttribute("aria-label",label);
    setTip(made,label);
    setButton(made,options);
    join(made,options);
    return made;
}
/** Changes only what is named. An empty reason unblocks. */
export function setButton(button: HTMLButtonElement, state: ButtonState) {
    const before = reasonOf(button);
    if (state.label !== undefined) {
        const label = button.querySelector(".ui-label");
        if (label) { if (label.textContent !== state.label) label.textContent = state.label; }
        else {
            const keep = button.getAttribute("aria-description");
            const owned = keep !== null && keep !== described(button);
            mark(button,"aria-label",state.label);
            setTip(button,state.label);
            if (owned) mark(button,"aria-description",keep);
        }
    }
    if ("blocked" in state) {
        mark(button,"aria-disabled",state.blocked ? "true" : undefined);
        mark(button,"aria-description",state.blocked || described(button));
    }
    if (state.pressed !== undefined) mark(button,"aria-pressed",String(state.pressed));
    if ("busy" in state) mark(button,"aria-busy",state.busy ? "true" : undefined);
    const reason = reasonOf(button);
    if ("blocked" in state && !state.blocked) hideTip(button);
    else if (reason && before !== reason) renewTip(button,reason);
}
