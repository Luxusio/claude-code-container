/** Closes an open list when its place moves away below it: the window gets another size, or something around `opener` is scrolled. Returns the end of that. */
export function whenMoved(opener: Element, close: () => void) {
    const end = new AbortController(), {signal} = end;
    addEventListener("resize",close,{signal});
    document.addEventListener("scroll",event => { if (event.target !== opener && (event.target as Node).contains(opener)) close(); },{capture:true,passive:true,signal});
    return () => end.abort();
}
/** Puts an open list below `opener`, or above it where there is more room, and keeps it inside of the window. */
export function beside(list: HTMLElement, opener: Element, {wide = false}: {wide?: boolean} = {}) {
    const place = opener.getBoundingClientRect();
    // A list of choices is never narrower than what it belongs to.
    if (wide) list.style.minWidth = place.width + "px";
    list.style.maxHeight = "";
    const width = list.offsetWidth, below = innerHeight - place.bottom - 12, above = place.top - 12, under = list.offsetHeight <= below || below >= above;
    if (list.offsetHeight > (under ? below : above)) list.style.maxHeight = Math.max(80,under ? below : above) + "px";
    list.style.left = Math.max(8,Math.min(place.left,innerWidth - width - 8)) + "px";
    list.style.top = Math.max(8,under ? place.bottom + 4 : place.top - list.offsetHeight - 4) + "px";
    list.style.transformOrigin = place.left + place.width / 2 - list.offsetLeft + "px " + (under ? "0" : "100%");
}
