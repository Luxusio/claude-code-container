import { icon, toolIcon } from "../atoms/icon";
import { h, mark } from "../element";
import "./menu.css";

export interface MenuItem {
    label: string;
    icon?: string;
    /** The tool whose mark stands before the label. */
    logo?: string;
    danger?: boolean;
    /** Why it cannot be used now. Shown below the label. */
    blocked?: string;
    /** Stands below the label. */
    detail?: string;
    /** One of several of which one is chosen. */
    checked?: boolean;
    /** Begins another group. */
    apart?: boolean;
    /** Stands above the item, as the name of the group that begins with it. */
    heading?: string;
    title?: string;
    data?: Record<string,string>;
    run(): unknown;
}
/** Opens a list of actions below a button. The items are asked for anew each time. */
export function menu(opener: HTMLButtonElement, items: () => MenuItem[]) {
    const list = h("div",{class:"ui-menu",popover:"auto",attrs:{role:"menu"}});
    const entries = () => [...list.querySelectorAll<HTMLButtonElement>("button")];
    let typed = "", typedAt = 0;
    opener.popoverTargetElement = list;
    mark(opener,"aria-haspopup","menu");
    opener.after(list);
    // A button that is put into the page later brings its menu along.
    opener.addEventListener("pointerdown",() => { if (!list.isConnected) opener.after(list); });
    opener.addEventListener("keydown",event => {
        if (!list.isConnected) opener.after(list);
        if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); list.showPopover(); }
    });
    list.addEventListener("beforetoggle",event => {
        if ((event as ToggleEvent).newState !== "open") return;
        list.replaceChildren(...items().flatMap(item => [...(item.heading ? [h("strong",{attrs:{role:"presentation"}},item.heading)] : []),h("button",{type:"button",tabIndex:-1,class:[item.danger && "danger",item.apart && "apart"].filter(Boolean).join(" "),title:item.title ?? "",...(item.data ? {data:item.data} : {}),
            attrs:{role:item.checked === undefined ? "menuitem" : "menuitemradio",...(item.checked === undefined ? {} : {"aria-checked":String(item.checked)}),...(item.blocked ? {"aria-disabled":"true"} : {})},onclick() {
            if (item.blocked) return;
            list.hidePopover();
            item.run();
        }},item.logo ? toolIcon(item.logo) : item.checked === undefined ? item.icon && icon(item.icon) : icon(item.checked ? "check" : "none"),h("span",{},item.label,(item.blocked || item.detail) && h("small",{class:"ui-quiet"},item.blocked || item.detail)),
            // The mark of a tool has the place before the label.
            item.logo && item.checked !== undefined && icon(item.checked ? "check" : "none"))]));
    });
    list.addEventListener("toggle",event => {
        if ((event as ToggleEvent).newState !== "open") return;
        const place = opener.getBoundingClientRect(), width = list.offsetWidth, height = list.offsetHeight, under = place.bottom + 4 + height < innerHeight;
        list.style.left = Math.max(8,Math.min(place.left,innerWidth - width - 8)) + "px";
        list.style.top = Math.max(8,under ? place.bottom + 4 : place.top - height - 4) + "px";
        list.style.transformOrigin = place.left + place.width / 2 - list.offsetLeft + "px " + (under ? "0" : "100%");
        (entries().find(e => e.getAttribute("aria-checked") === "true") ?? entries()[0])?.focus();
    });
    list.addEventListener("keydown",event => {
        const all = entries(), at = all.indexOf(document.activeElement as HTMLButtonElement);
        const next = ({ArrowDown:at + 1,ArrowUp:at - 1 + all.length,Home:0,End:all.length - 1} as Record<string,number>)[event.key];
        if (event.key === "Tab") list.hidePopover();
        if (event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
            // The first letters of a name lead to it, one letter again and again to each that begins with it.
            typed = event.timeStamp - typedAt < 700 && typed !== event.key ? typed + event.key : event.key;
            typedAt = event.timeStamp;
            const from = typed.length > 1 ? at : at + 1;
            all.map((_,i) => all[(from + i + all.length) % all.length]).find(e => e.innerText.toLowerCase().startsWith(typed.toLowerCase()))?.focus();
        }
        if (next === undefined) return;
        event.preventDefault();
        all[next % all.length]?.focus();
    });
    return list;
}

/** One list of actions for many places. It hangs on a button of its own that nobody sees, because a line can be drawn again while its menu is open. */
export function movingMenu() {
    let items: MenuItem[] = [], back: () => HTMLElement | null = () => null;
    const anchor = h("button",{type:"button",class:"ui-menu-anchor",tabIndex:-1,attrs:{"aria-hidden":"true"}}), list = menu(anchor,() => items);
    list.addEventListener("toggle",event => {
        // Whoever chose something that has the focus now keeps it there.
        if ((event as ToggleEvent).newState !== "open" && document.activeElement === document.body) back()?.focus({preventScroll:true});
    });
    return {
        /** `back`: what gets the focus when the menu closes. */
        open(place: {left: number; top: number; width: number; height: number}, wanted: MenuItem[], to: () => HTMLElement | null) {
            if (!wanted.length) return;
            // A dialog keeps everything outside of it from being used.
            const layer = [...document.querySelectorAll<HTMLElement>("dialog[open]")].at(-1) ?? document.body;
            if (anchor.parentElement !== layer) layer.append(anchor,list);
            [items,back] = [wanted,to];
            for (const side of ["left","top","width","height"] as const) anchor.style[side] = place[side] + "px";
            list.hidePopover();
            list.showPopover();
        },
        close() { if (list.isConnected) list.hidePopover(); },
    };
}
let shared: ReturnType<typeof movingMenu> | undefined;
/** The one menu for the right mouse button, see `context.ts`. */
export const rowMenu = () => shared ??= movingMenu();
