import { icon, toolIcon } from "../atoms/icon";
import { h, mark } from "../element";
import { beside, whenMoved } from "./float";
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
/** Opens a list of actions below a button. The items are asked for anew each time. `choice`: they are the values of a `select`. */
export function menu(opener: HTMLButtonElement, items: () => MenuItem[], {choice = false}: {choice?: boolean} = {}) {
    const list = h("div",{class:"ui-menu",popover:"auto",attrs:{role:choice ? "listbox" : "menu"}});
    const roleOf = ({checked}: MenuItem): Record<string,string> => choice ? {role:"option","aria-selected":String(!!checked)}
        : checked === undefined ? {role:"menuitem"} : {role:"menuitemradio","aria-checked":String(checked)};
    const entries = () => [...list.querySelectorAll<HTMLButtonElement>("button")];
    let typed = "", typedAt = 0, still: (() => void) | undefined;
    opener.popoverTargetElement = list;
    mark(opener,"aria-haspopup",choice ? "listbox" : "menu");
    opener.after(list);
    // A button that is put into the page later brings its menu along.
    for (const press of ["pointerdown","click"]) opener.addEventListener(press,() => { if (!list.isConnected) opener.after(list); });
    opener.addEventListener("keydown",event => {
        if (!list.isConnected) opener.after(list);
        if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); list.showPopover(); }
    });
    list.addEventListener("beforetoggle",event => {
        if ((event as ToggleEvent).newState !== "open") return;
        // The event that it is open can come after the first picture, which would show the list in the corner of the window.
        requestAnimationFrame(() => { if (list.matches(":popover-open")) beside(list,opener,{wide:choice}); });
        list.replaceChildren(...items().flatMap(item => [...(item.heading ? [h("strong",{attrs:{role:"presentation"}},item.heading)] : []),h("button",{type:"button",tabIndex:-1,class:[item.danger && "danger",item.apart && "apart"].filter(Boolean).join(" "),...(item.title ? {tip:item.title} : {}),...(item.data ? {data:item.data} : {}),
            attrs:{...roleOf(item),...(item.blocked ? {"aria-disabled":"true"} : {})},onclick() {
            if (item.blocked) return;
            list.hidePopover();
            item.run();
        }},item.logo ? toolIcon(item.logo) : item.checked === undefined ? item.icon && icon(item.icon) : icon(item.checked ? "check" : "none"),h("span",{},item.label,(item.blocked || item.detail) && h("small",{class:"ui-quiet"},item.blocked || item.detail)),
            // The mark of a tool has the place before the label.
            item.logo && item.checked !== undefined && icon(item.checked ? "check" : "none"))]));
    });
    list.addEventListener("toggle",event => {
        still?.();
        if ((event as ToggleEvent).newState !== "open") return;
        still = whenMoved(opener,() => list.hidePopover());
        beside(list,opener,{wide:choice});
        (entries().find(e => (e.getAttribute("aria-checked") ?? e.getAttribute("aria-selected")) === "true") ?? entries()[0])?.focus();
    });
    list.addEventListener("keydown",event => {
        const all = entries(), at = all.indexOf(document.activeElement as HTMLButtonElement);
        const next = ({ArrowDown:at + 1,ArrowUp:at - 1 + all.length,Home:0,End:all.length - 1} as Record<string,number>)[event.key];
        if (event.key === "Tab") list.hidePopover();
        if (event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
            // The first letters of a name lead to it, one letter again and again to each that begins with it.
            typed = event.timeStamp - typedAt < 700 && typed !== event.key ? typed + event.key : event.key;
            typedAt = event.timeStamp;
            const find = (from: number) => all.map((_,i) => all[(from + i + all.length) % all.length]).find(e => e.innerText.toLowerCase().startsWith(typed.toLowerCase()));
            // Letters that lead nowhere together begin a new name.
            const found = find(typed.length > 1 ? at : at + 1) ?? (typed = event.key,find(at + 1));
            found?.focus();
        }
        if (next === undefined) return;
        event.preventDefault();
        all[next % all.length]?.focus();
    });
    return list;
}

/** One list of actions for many places. It hangs on a button of its own that nobody sees, because a line can be drawn again while its menu is open. */
export function movingMenu() {
    let items: MenuItem[] = [], back: () => HTMLElement | null = () => null, openedBy: string | undefined;
    const anchor = h("button",{type:"button",class:"ui-menu-anchor",tabIndex:-1,attrs:{"aria-hidden":"true"}}), list = menu(anchor,() => items);
    list.addEventListener("toggle",event => {
        const now = document.activeElement;
        // Whoever chose something that has the focus now keeps it there. The browser can leave it for a moment in the list that is closed.
        if ((event as ToggleEvent).newState !== "open" && (now === document.body || list.contains(now))) back()?.focus({preventScroll:true});
    });
    return {
        /** `to`: what gets the focus when the menu closes. `by`: the `data-key` of the button that opens it. */
        open(place: {left: number; top: number; width: number; height: number}, wanted: MenuItem[], to: () => HTMLElement | null, by?: string) {
            if (!wanted.length) return;
            // A dialog keeps everything outside of it from being used.
            const layer = [...document.querySelectorAll<HTMLElement>("dialog[open]")].at(-1) ?? document.body;
            if (anchor.parentElement !== layer) layer.append(anchor,list);
            [items,back,openedBy] = [wanted,to,by];
            for (const side of ["left","top","width","height"] as const) anchor.style[side] = place[side] + "px";
            list.hidePopover();
            list.showPopover();
        },
        close() { if (list.isConnected) list.hidePopover(); },
        isOpenBy:(key: string) => key === openedBy && list.isConnected && list.matches(":popover-open"),
    };
}
let shared: ReturnType<typeof movingMenu> | undefined;
/** The one menu for the right mouse button, see `context.ts`. */
export const rowMenu = () => shared ??= movingMenu();

/** The same for a button in a list, which can be drawn again while its menu is open. Its `data-key` finds it again. */
export function listMenu(opener: HTMLButtonElement, items: () => MenuItem[]) {
    const {key = ""} = opener.dataset, now = () => opener.isConnected ? opener : document.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
    let closes = false;
    const open = () => { rowMenu().open(opener.getBoundingClientRect(),items(),now,key); };
    mark(opener,"aria-haspopup","menu");
    // The press closes an open menu before the click comes.
    opener.addEventListener("pointerdown",() => { closes = rowMenu().isOpenBy(key); });
    opener.addEventListener("click",() => { if (!closes) open(); closes = false; });
    opener.addEventListener("keydown",event => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); open(); } });
}
