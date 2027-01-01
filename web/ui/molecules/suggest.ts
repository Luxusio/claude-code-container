import { h, newId } from "../element";
import { beside, onDismiss, whenMoved } from "./float";
import "./menu.css";

export interface Suggestion { value: string; label?: string }
/** Offers texts below a field in which the user can write anything. `all`: typing marks the nearest one and hides none, and what was written
 *  counts unless the user goes to one of them. `near` says which value a text stands for. */
export function suggest(field: HTMLInputElement, offered: () => Suggestion[], {all = false,near = text => text}: {all?: boolean; near?(text: string): string | undefined} = {}) {
    const list = h("ul",{id:newId(),class:"ui-menu ui-suggest",popover:"manual",attrs:{role:"listbox"}});
    let shown: Suggestion[] = [], at = -1, moved = false, still: (() => void) | undefined, stopDismiss: (() => void) | undefined;
    let watchDom: MutationObserver | undefined, outside: AbortController | undefined;
    for (const [name,value] of Object.entries({role:"combobox","aria-autocomplete":"list","aria-expanded":"false","aria-controls":list.id})) field.setAttribute(name,value);
    const isOpen = () => list.matches(":popover-open");
    const visible = () => field.isConnected && field.checkVisibility?.({visibilityProperty:true}) !== false;
    function turn(next: number, seen = true) {
        list.children[at]?.setAttribute("aria-selected","false");
        at = next;
        const row = list.children[at];
        row?.setAttribute("aria-selected","true");
        if (seen) row?.scrollIntoView({block:"nearest"});
        if (row) field.setAttribute("aria-activedescendant",row.id); else field.removeAttribute("aria-activedescendant");
    }
    function detach() {
        still?.(); still = undefined;
        stopDismiss?.(); stopDismiss = undefined;
        watchDom?.disconnect(); watchDom = undefined;
        outside?.abort(); outside = undefined;
    }
    function close() {
        detach();
        if (isOpen()) list.hidePopover();
        if (!field.isConnected && list.isConnected) list.remove();
        field.setAttribute("aria-expanded","false");
        turn(-1,false);
    }
    function take(one: Suggestion) {
        field.value = one.value;
        close();
        for (const name of ["input","change"]) field.dispatchEvent(new Event(name,{bubbles:true}));
        close();
    }
    function open(typing: boolean) {
        if (!visible()) return close();
        const words = field.value.trim().toLowerCase(), matches = (s: Suggestion) => (s.value + " " + (s.label ?? "")).toLowerCase().includes(words);
        shown = offered().filter(s => all || !typing || matches(s));
        if (!shown.length || !typing && field.readOnly) return close();
        list.replaceChildren(...shown.map((s,i) => h("li",{id:list.id + "-" + i,attrs:{role:"option","aria-selected":"false"},onclick:() => take(s)},
            h("span",{},s.label ?? s.value))));
        if (!list.isConnected) field.after(list);
        turn(-1,false);
        moved = false;
        if (!isOpen()) {
            detach();
            list.showPopover();
            still = whenMoved(field,close);
            stopDismiss = onDismiss(close);
            if (typeof MutationObserver === "function") {
                watchDom = new MutationObserver(records => {
                    if ((!records.length || records.some(r => r.target !== list && !list.contains(r.target))) && !visible()) close();
                });
                watchDom.observe(document,{childList:true,subtree:true,attributes:true});
            }
            outside = new AbortController();
            // Bubble phase (not capture) so dialog.ts sees `.ui-menu:popover-open` before closing on backdrop clicks.
            document.addEventListener("pointerdown",event => {
                const target = event.target;
                if (!target || field.contains(target as Node) || list.contains(target as Node)) return;
                if ("closest" in target && (target as Element).closest?.("label")?.control === field) return;
                close();
            },{signal:outside.signal});
        }
        field.setAttribute("aria-expanded","true");
        beside(list,field,{wide:true});
        const meant = all ? near(field.value) : undefined;
        if (meant !== undefined) { const next = shown.findIndex(s => s.value >= meant); turn(next < 0 ? shown.length - 1 : next); }
    }
    // The field keeps the focus while the list is pressed.
    list.addEventListener("pointerdown",event => event.preventDefault());
    list.addEventListener("mousedown",event => event.preventDefault());
    list.addEventListener("toggle",event => { if ((event as ToggleEvent).newState !== "open" && !isOpen()) close(); });
    field.addEventListener("click",() => { if (!isOpen()) open(false); });
    field.addEventListener("input",event => { if (event.isTrusted) open(true); });
    field.addEventListener("blur",close);
    field.addEventListener("keydown",event => {
        if (event.isComposing || event.keyCode === 229) return;
        const {length} = shown;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            if (!isOpen()) open(false);
            else turn((at + (event.key === "ArrowDown" ? 1 : at < 0 ? 0 : -1) + length) % length);
            moved = isOpen();
        } else if (event.key === "Enter" && isOpen() && at >= 0 && (moved || !all)) take(shown[at]);
        else if (event.key === "Enter" && isOpen() && all) {
            close();
            field.dispatchEvent(new Event("change",{bubbles:true}));
        }
        else if (event.key === "Escape" && isOpen()) close();
        else return;
        // Neither for the form nor for the dialog around it.
        event.preventDefault();
        event.stopPropagation();
    });
    return {close};
}
