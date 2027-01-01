import { icon, toolIcon } from "../atoms/icon";
import { h, mark, newId } from "../element";
import { beside, closePopoverSilently, onDismiss, whenMoved, type Place } from "./float";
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
const canFocus = (el: HTMLElement | null): el is HTMLElement =>
    !!el && el.isConnected && el.checkVisibility?.() !== false
    && !(el as HTMLButtonElement).disabled && !el.closest("[inert]")
    && (el.tabIndex >= 0 || el.hasAttribute("tabindex"));

interface MenuOptions {
    choice?: boolean;
    /** Called right before silent dismissal (e.g. movingMenu clearing `back`). */
    onDismiss?(): void;
    /** Synchronous focus target for Tab handling (defaults to `opener` when focusable). */
    returnTarget?(): HTMLElement | null;
    /** Element whose scrollable containers should close this menu (defaults to `opener`). */
    watch?(): Element | null;
    /** Also close when the watched element itself scrolls. */
    watchSelf?: boolean;
    /** Viewport coordinates to place the list beside, bypassing `opener.getBoundingClientRect()`. */
    place?(): Place;
}
function createMenu(
    opener: HTMLButtonElement,
    items: () => MenuItem[],
    {choice = false, onDismiss: beforeDismiss, returnTarget, watch, watchSelf, place}: MenuOptions = {}
) {
    const list = h("div",{id:newId(),class:"ui-menu",popover:"auto",attrs:{role:choice ? "listbox" : "menu"}});
    const roleOf = ({checked}: MenuItem): Record<string,string> => choice ? {role:"option","aria-selected":String(!!checked)}
        : checked === undefined ? {role:"menuitem"} : {role:"menuitemradio","aria-checked":String(checked)};
    const entries = () => [...list.querySelectorAll<HTMLButtonElement>("button")];
    let typed = "", typedAt = 0, still: (() => void) | undefined, stopDismiss: (() => void) | undefined, watchDom: MutationObserver | undefined;
    const isBlocked = () => opener.disabled || opener.ariaDisabled === "true" || opener.getAttribute("aria-disabled") === "true"
        || opener.ariaBusy === "true" || opener.getAttribute("aria-busy") === "true";
    const openerVisible = () => opener.isConnected && opener.checkVisibility?.({visibilityProperty:true}) !== false;
    const cleanup = () => {
        typed = ""; typedAt = 0;
        still?.(); still = undefined;
        stopDismiss?.(); stopDismiss = undefined;
        watchDom?.disconnect(); watchDom = undefined;
    };
    opener.popoverTargetElement = list;
    mark(opener,"aria-haspopup",choice ? "listbox" : "menu");
    mark(opener,"aria-controls",list.id);
    opener.after(list);
    // A button that is put into the page later brings its menu along.
    for (const press of ["pointerdown","click"]) opener.addEventListener(press,() => { if (!list.isConnected) opener.after(list); });
    opener.addEventListener("keydown",event => {
        if (event.isComposing || event.keyCode === 229) return;
        if (isBlocked()) return;
        if (!list.isConnected) opener.after(list);
        if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); list.showPopover(); }
    });
    list.addEventListener("beforetoggle",event => {
        if ((event as ToggleEvent).newState !== "open") return;
        if (isBlocked()) { event.preventDefault(); return; }
        const built = items();
        if (!built.length) { event.preventDefault(); return; }
        // The event that it is open can come after the first picture, which would show the list in the corner of the window.
        requestAnimationFrame(() => { if (list.matches(":popover-open")) beside(list,place?.() ?? opener,{wide:choice}); });
        list.replaceChildren(...built.flatMap(item => [...(item.heading ? [h("strong",{attrs:{role:"presentation"}},item.heading)] : []),h("button",{type:"button",tabIndex:-1,class:[item.danger && "danger",item.apart && "apart"].filter(Boolean).join(" "),...(item.title ? {tip:item.title} : {}),...(item.data ? {data:item.data} : {}),
            attrs:{...roleOf(item),...(item.blocked ? {"aria-disabled":"true"} : {})},onclick() {
            if (item.blocked) return;
            list.hidePopover();
            item.run();
        }},item.logo ? toolIcon(item.logo) : item.checked === undefined ? item.icon && icon(item.icon) : icon(item.checked ? "check" : "none"),h("span",{},item.label,(item.blocked || item.detail) && h("small",{class:"ui-quiet"},item.blocked || item.detail)),
            // The mark of a tool has the place before the label.
            item.logo && item.checked !== undefined && icon(item.checked ? "check" : "none"))]));
    });
    list.addEventListener("toggle",event => {
        if ((event as ToggleEvent).newState !== "open") {
            if (list.matches(":popover-open")) return;
            cleanup();
            return;
        }
        cleanup();
        still = whenMoved(watch?.() ?? opener,() => list.hidePopover(),{self:watchSelf});
        stopDismiss = onDismiss(() => {
            cleanup();
            beforeDismiss?.();
            closePopoverSilently(list);
        });
        if (typeof MutationObserver === "function") {
            watchDom = new MutationObserver(records => {
                if ((!records.length || records.some(r => r.target !== list && !list.contains(r.target))) && !openerVisible()) {
                    cleanup();
                    beforeDismiss?.();
                    closePopoverSilently(list);
                    if (opener.getAttribute("aria-expanded") === "true") opener.setAttribute("aria-expanded","false");
                }
            });
            watchDom.observe(document,{childList:true,subtree:true,attributes:true});
        }
        beside(list,place?.() ?? opener,{wide:choice});
        (entries().find(e => (e.getAttribute("aria-checked") ?? e.getAttribute("aria-selected")) === "true") ?? entries()[0])?.focus();
    });
    list.addEventListener("keydown",event => {
        if (event.isComposing || event.keyCode === 229) return;
        // The key that opened it is still held down, and chooses nothing.
        if (event.repeat && event.key === "Enter") event.preventDefault();
        if (event.key === "Tab") {
            if (event.ctrlKey || event.metaKey || event.altKey) return;
            list.hidePopover();
            const target = returnTarget ? returnTarget() : (opener.tabIndex >= 0 ? opener : null);
            if (canFocus(target)) {
                if (document.activeElement !== target) target.focus({preventScroll:true});
                if (document.activeElement !== target) event.preventDefault();
            } else {
                event.preventDefault();
            }
            return;
        }
        const all = entries();
        if (!all.length) return;
        const at = all.indexOf(document.activeElement as HTMLButtonElement);
        const next = ({ArrowDown:at + 1,ArrowUp:at < 0 ? all.length - 1 : at - 1 + all.length,Home:0,End:all.length - 1} as Record<string,number>)[event.key];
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
    return {list,cleanup};
}
/** Opens a list of actions below a button. The items are asked for anew each time. `choice`: they are the values of a `select`. */
export function menu(opener: HTMLButtonElement, items: () => MenuItem[], options: MenuOptions = {}) {
    return createMenu(opener,items,options).list;
}

/** One list of actions for many places. It hangs on a button of its own that nobody sees, because a line can be drawn again while its menu is open. */
export function movingMenu() {
    let items: MenuItem[] = [], back: (() => HTMLElement | null) | undefined, track: Element | undefined, layer: HTMLElement = document.body;
    let at: Place = {left:0,top:0,width:0,height:0}, stopLayer: (() => void) | undefined;
    const detachLayer = () => { stopLayer?.(); stopLayer = undefined; };
    const anchor = h("button",{type:"button",class:"ui-menu-anchor",tabIndex:-1,attrs:{"aria-hidden":"true"}});
    function validBack(): HTMLElement | null {
        const restore = back;
        back = undefined;
        if (!restore) return null;
        if (layer !== document.body && (!layer.isConnected || !layer.matches(":modal"))) return null;
        const target = restore();
        if (!canFocus(target)) return null;
        if (layer !== document.body && !layer.contains(target)) return null;
        return target;
    }
    const {list,cleanup} = createMenu(anchor,() => items,{
        onDismiss:() => { detachLayer(); back = undefined; track = undefined; },
        returnTarget:validBack,
        watch:() => { const t = track?.isConnected ? track : back?.(); return t && t.isConnected ? t : anchor; },
        watchSelf:true,
        place:() => at,
    });
    list.addEventListener("toggle",event => {
        if ((event as ToggleEvent).newState === "open" || list.matches(":popover-open")) return;
        detachLayer();
        track = undefined;
        const active = document.activeElement;
        const lost = !active || active === document.body || active === anchor || active === layer;
        const target = lost ? validBack() : (back = undefined, null);
        target?.focus({preventScroll:true});
    });
    return {
        /** `back`: what gets the focus when the menu closes. `around`: element whose scrollable ancestors close this menu on scroll. */
        open(place: {left: number; top: number; width: number; height: number}, wanted: MenuItem[], to: () => HTMLElement | null, around?: Element | null) {
            if (!wanted.length) return;
            detachLayer();
            if (list.matches(":popover-open")) { back = undefined; track = undefined; cleanup(); closePopoverSilently(list); }
            // A dialog keeps everything outside of it from being used.
            layer = [...document.querySelectorAll?.<HTMLElement>("dialog:modal") ?? []].at(-1) ?? document.body;
            if (anchor.parentElement !== layer) layer.append(anchor,list);
            [items,back,track] = [wanted,to,around ?? undefined];
            at = {left:place.left,top:place.top,width:place.width,height:place.height};
            list.showPopover();
            if (list.matches(":popover-open") && layer !== document.body) {
                const bound = layer;
                const onLayerClose = (event: Event) => {
                    if (event.target !== bound) return;
                    detachLayer();
                    back = undefined;
                    track = undefined;
                    cleanup();
                    if (list.isConnected) closePopoverSilently(list);
                    if (layer === bound) {
                        anchor.remove();
                        list.remove();
                        layer = document.body;
                    }
                };
                bound.addEventListener("close",onLayerClose);
                stopLayer = () => bound.removeEventListener("close",onLayerClose);
            }
        },
        close() {
            detachLayer();
            back = undefined;
            track = undefined;
            cleanup();
            if (list.isConnected) closePopoverSilently(list);
        },
    };
}
let shared: ReturnType<typeof movingMenu> | undefined;
/** The one menu for the right mouse button, see `context.ts`. */
export const rowMenu = () => shared ??= movingMenu();
