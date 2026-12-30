import type { MenuItem } from "./molecules/menu";
import { onDismiss } from "./molecules/float";

export type Items = () => MenuItem[] | Promise<MenuItem[]>;
const isKey = (event: KeyboardEvent) => event.key === "ContextMenu" || event.key === "F10" && event.shiftKey;
let asked = 0, pending = 0, stopPending: (() => void) | undefined;
/** Windows asks for the menu of the browser when the menu key goes up. By then the own one is open. */
function quiet() {
    const stop = new AbortController(), {signal} = stop;
    document.addEventListener("contextmenu",event => { event.preventDefault(); event.stopPropagation(); },{capture:true,signal});
    // Its event comes right after the one of the key.
    document.addEventListener("keyup",() => { setTimeout(() => stop.abort(),100); },{capture:true,signal});
    document.addEventListener("pointerdown",() => stop.abort(),{capture:true,signal});
}

/** Gives an element a menu for the right mouse button, and for the menu key while the focus is in it. Works in every list.
 *  The menu itself comes with the first use, because the first view does without it. */
export function contextMenu<T extends HTMLElement>(element: T, items: Items): T {
    async function show(event: Event, at?: {x: number; y: number}) {
        // An inner element with a menu has answered already. In a field the user wants to paste.
        if (event.defaultPrevented || (event.target as Element).closest("input,textarea")) return;
        if (event.type === "keydown" && (event as KeyboardEvent).key === "ContextMenu") quiet();
        event.preventDefault();
        const active = document.activeElement, held = active instanceof HTMLElement && element.contains(active) ? active : element.querySelector<HTMLElement>("button") ?? element;
        const scope = held.closest<HTMLElement>("dialog,.page,.dock-panel,aside,header,footer");
        const place = at ? {left:at.x,top:at.y,width:0,height:0} : held.getBoundingClientRect(), key = held.dataset.key ?? element.dataset.key, turn = ++asked;
        const shown = (node: HTMLElement | null) => !!node && node.isConnected && node.checkVisibility?.() !== false;
        const findReplacement = () => {
            if (key === undefined) return null;
            if (scope && !shown(scope)) return null;
            const found = (scope ?? document).querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
            return shown(found) ? found : null;
        };
        if (++pending === 1) {
            const stop = new AbortController(), {signal} = stop;
            const cancel = () => { asked++; };
            const offDismiss = onDismiss(cancel);
            document.addEventListener("pointerdown",cancel,{capture:true,passive:true,signal});
            document.addEventListener("keydown",e => {
                if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229) cancel();
            },{capture:true,passive:true,signal});
            stopPending = () => { offDismiss(); stop.abort(); };
        }
        try {
            const [{rowMenu},all] = await Promise.all([import("./molecules/menu"),items()]);
            if (turn !== asked) return;
            // The list can have been drawn anew (same data-key inside a still-visible scope) or navigated away meanwhile.
            const live = element.isConnected ? (shown(element) ? element : null) : findReplacement();
            if (!live) return;
            const modal = [...document.querySelectorAll?.<HTMLElement>("dialog:modal") ?? []].at(-1);
            if (modal && !modal.contains(live)) return;
            const anchor = at ? place : (shown(held) ? held : findReplacement() ?? live).getBoundingClientRect();
            rowMenu().open(anchor,all,() => shown(held) ? held : findReplacement(),live);
        } finally {
            if (--pending === 0) { stopPending?.(); stopPending = undefined; }
        }
    }
    element.addEventListener("contextmenu",event => void show(event,{x:event.clientX,y:event.clientY}));
    // Before the browser makes an event of the mouse out of it, which would have no place.
    element.addEventListener("keydown",event => { if (isKey(event)) void show(event); });
    return element;
}
