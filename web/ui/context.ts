import type { MenuItem } from "./molecules/menu";

export type Items = () => MenuItem[] | Promise<MenuItem[]>;
const isKey = (event: KeyboardEvent) => event.key === "ContextMenu" || event.key === "F10" && event.shiftKey;
let asked = 0;
let load = <T>(part: () => Promise<T>) => part();
/** The page loads its late parts in one way, which also says why one cannot come. */
export const loadMenuBy = (way: typeof load) => { load = way; };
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
        event.preventDefault();
        const active = document.activeElement, held = active instanceof HTMLElement && element.contains(active) ? active : element.querySelector<HTMLElement>("button") ?? element;
        const place = at ? {left:at.x,top:at.y,width:0,height:0} : held.getBoundingClientRect(), {key} = held.dataset, turn = ++asked;
        const [{rowMenu},all] = await Promise.all([load(() => import("./molecules/menu")),items()]);
        // The list can have been drawn anew meanwhile.
        if (turn === asked) rowMenu().open(place,all,() => held.isConnected || key === undefined ? held : document.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`));
    }
    element.addEventListener("contextmenu",event => void show(event,{x:event.clientX,y:event.clientY}));
    // Before the browser makes an event of the mouse out of it, which would have no place.
    element.addEventListener("keydown",event => {
        if (!isKey(event)) return;
        if (event.key === "ContextMenu") quiet();
        void show(event);
    });
    return element;
}
