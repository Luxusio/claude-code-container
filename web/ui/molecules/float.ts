const dismissers = new Set<() => void>();

/** Registers a floating surface or pending async menu to close silently on view/route change. */
export function onDismiss(close: () => void): () => void {
    dismissers.add(close);
    return () => { dismissers.delete(close); };
}

/** Closes a popover without browser focus restoration to its opener/previouslyFocusedElement. */
export function closePopoverSilently(popover: HTMLElement): void {
    if (!popover.matches(":popover-open")) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && popover.contains(active)) active.blur();
    popover.hidePopover();
}

/** Closes any open menu popovers inside `root` silently and resets matching select comboboxes. */
export function closePopoversIn(root: ParentNode): void {
    for (const popover of root.querySelectorAll?.<HTMLElement>(".ui-menu:popover-open") ?? []) {
        closePopoverSilently(popover);
    }
    for (const select of root.querySelectorAll?.<HTMLElement>(".ui-select") ?? []) {
        const list = (select as HTMLButtonElement).popoverTargetElement as HTMLElement | null;
        if (list?.matches?.(":popover-open")) closePopoverSilently(list);
        if (select.getAttribute("aria-expanded") === "true") select.setAttribute("aria-expanded","false");
    }
}

/** Closes all registered floating surfaces and any open auto popovers silently. Leaves `.ui-toasts` open. */
export function dismissFloats(): void {
    for (const close of [...dismissers]) close();
    for (const popover of document.querySelectorAll?.<HTMLElement>("[popover=auto]:popover-open") ?? []) {
        closePopoverSilently(popover);
    }
}

/** Closes an open list when its place moves away below it: the window gets another size, or something around `opener` is scrolled. Returns the end of that. */
export function whenMoved(opener: Element, close: () => void, {self = false}: {self?: boolean} = {}) {
    const end = new AbortController(), {signal} = end;
    const chain: Node[] = [];
    for (let node: Node | null = opener; node; node = node.parentNode ?? null) chain.push(node);
    const live = () => chain.some(node => node !== document && node !== document.documentElement && node !== document.body && node.isConnected);
    const moved = () => { if (!opener.isConnected && !live()) end.abort(); else close(); };
    addEventListener("resize",moved,{signal});
    document.addEventListener("scroll",event => {
        const target = event.target as Node | null;
        if (!target) return;
        if (opener.isConnected) {
            if ((self || target !== opener) && target.contains(opener)) close();
        } else if (live()) {
            if (chain.some(node => node.isConnected && target.contains(node))) close();
        } else {
            end.abort();
        }
    },{capture:true,passive:true,signal});
    return () => end.abort();
}
export type Place = {left: number; top: number; width: number; height: number; right?: number; bottom?: number};
/** Puts an open list below `opener` (or a viewport rect), or above it where there is more room, and keeps it inside of the window. */
export function beside(list: HTMLElement, opener: Element | Place, {wide = false}: {wide?: boolean} = {}) {
    const raw = "getBoundingClientRect" in opener ? opener.getBoundingClientRect() : opener;
    const place = {left:raw.left,top:raw.top,width:raw.width,height:raw.height,right:raw.right ?? raw.left + raw.width,bottom:raw.bottom ?? raw.top + raw.height};
    // A list of choices is never narrower than what it belongs to.
    if (wide) list.style.minWidth = place.width + "px";
    list.style.left = "0px";
    list.style.top = "0px";
    list.style.maxHeight = "";
    const below = innerHeight - place.bottom - 12, above = place.top - 12, under = list.offsetHeight <= below || below >= above;
    if (list.offsetHeight > (under ? below : above)) list.style.maxHeight = Math.max(80,under ? below : above) + "px";
    const width = list.offsetWidth;
    list.style.left = Math.max(8,Math.min(place.left,innerWidth - width - 8)) + "px";
    list.style.top = Math.max(8,under ? place.bottom + 4 : place.top - list.offsetHeight - 4) + "px";
    list.style.transformOrigin = place.left + place.width / 2 - list.offsetLeft + "px " + (under ? "0" : "100%");
}
