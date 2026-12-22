import { h } from "../element";

let tip: HTMLElement | undefined, owner: Element | undefined, watch: MutationObserver | undefined;
/** One line of explanation beside an element, above everything else. For the eye only: the element itself has to carry
 *  the same words for screen readers. */
export function showTip(at: Element, text: string) {
    tip ??= h("div",{class:"ui-tip",popover:"manual",attrs:{"aria-hidden":"true"}});
    if (!tip.isConnected) document.body.append(tip);
    owner = at;
    tip.textContent = text;
    // Opened again so that it lies above a dialog that came later.
    if (tip.matches(":popover-open")) tip.hidePopover();
    tip.showPopover();
    // An element that is removed under the pointer or with the focus tells nobody.
    watch ??= new MutationObserver(() => { if (!owner?.isConnected) hideTip(); });
    watch.observe(document,{childList:true,subtree:true});
    const place = at.getBoundingClientRect(), {width,height} = tip.getBoundingClientRect();
    const below = place.bottom + 6 + height < innerHeight;
    tip.style.left = Math.max(8,Math.min(place.left,innerWidth - width - 8)) + "px";
    tip.style.top = (below ? place.bottom + 6 : place.top - height - 6) + "px";
}
export function hideTip(at?: Element) {
    if (at && at !== owner) return;
    if (tip?.matches(":popover-open")) tip.hidePopover();
    watch?.disconnect();
    owner = undefined;
}
