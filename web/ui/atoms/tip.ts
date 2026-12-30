import { h, mark } from "../element";

let tip: HTMLElement | undefined, owner: Element | undefined, watch: MutationObserver | undefined, following = false, auto = false;
/** One line of explanation beside an element, above everything else. For the eye only: the element itself has to carry
 *  the same words for screen readers. */
const visible = (at: Element) => at.isConnected && at.checkVisibility?.({visibilityProperty:true}) !== false;
const showAuto = (at: Element, text: string) => { showTip(at,text); if (owner === at) auto = true; };
export function showTip(at: Element, text: string) {
    if (!visible(at)) { if (owner) hideTip(owner); return; }
    tip ??= h("div",{class:"ui-tip",popover:"manual",attrs:{"aria-hidden":"true"}});
    if (!tip.isConnected) document.body.append(tip);
    owner = at;
    auto = false;
    tip.textContent = text;
    // Opened again so that it lies above a dialog that came later.
    if (tip.matches(":popover-open")) tip.hidePopover();
    tip.showPopover();
    put(at);
    // An element that is removed or hidden under the pointer or with the focus tells nobody.
    watch ??= new MutationObserver((records: MutationRecord[] = []) => {
        if (owner && (!records.length || records.some(r => r.target !== tip)) && !visible(owner)) hideTip(owner);
    });
    watch.observe(document,{childList:true,subtree:true,attributes:true});
    if (!listening) listen();
    if (!following) {
        following = true;
        // It would stay behind where the element was. The key that leads to an element can also scroll it into sight.
        document.addEventListener("scroll",({target}) => {
            if (!owner || !(target as Node).contains(owner)) return;
            const {top,bottom,left,right} = owner.getBoundingClientRect();
            const frame = target instanceof Element ? target.getBoundingClientRect() : {top:0,bottom:innerHeight,left:0,right:innerWidth};
            const inY = bottom > Math.max(0,frame.top) && top < Math.min(innerHeight,frame.bottom);
            const inX = right > Math.max(0,frame.left) && left < Math.min(innerWidth,frame.right);
            if (inY && inX) put(owner); else hideTip(owner);
        },{capture:true,passive:true});
    }
}
function put(at: Element) {
    if (!tip) return;
    tip.style.left = "0px";
    tip.style.top = "0px";
    const place = at.getBoundingClientRect(), {width,height} = tip.getBoundingClientRect();
    const below = place.bottom + 6 + height < innerHeight, left = place.width < 60 ? place.left + (place.width - width) / 2 : place.left;
    tip.style.left = Math.max(8,Math.min(left,innerWidth - width - 8)) + "px";
    tip.style.top = (below ? place.bottom + 6 : Math.max(8,place.top - height - 6)) + "px";
}
/** The words of `at` are others now. If its tip is open, it says those. */
export function renewTip(at: Element, text: string) { if (owner === at) showTip(at,text); }
export function hideTip(at?: Element) {
    if (at && at !== owner) return;
    if (!at) { clearTimeout(timer); over = undefined; }
    if (tip?.matches(":popover-open")) tip.hidePopover();
    watch?.disconnect();
    owner = undefined;
    auto = false;
}
/** Hides the tip when it is anchored inside `container` and currently shows `text`. */
export function hideTipIf(container: Element, text: string) {
    if (owner && container.contains(owner) && tip?.textContent === text) hideTip(owner);
}

/** What a screen reader says after the name: the words of the tip, unless they are the name. */
export function described(element: HTMLElement) {
    const text = element.dataset.tip;
    return text && text !== element.getAttribute("aria-label") && text !== element.textContent ? text : undefined;
}
/** Words that appear when the pointer rests on `element`. The one way to do that: the browser would show its own box for `title`.
 *  A text that only repeats what stands there appears where the line cuts it off. Without `text` it is taken away. */
export function setTip(element: HTMLElement, text = "") {
    if ((element.dataset.tip ?? "") === text) return;
    const before = described(element), said = element.getAttribute("aria-description");
    if (text) element.dataset.tip = text; else delete element.dataset.tip;
    // Its own words stay, such as the reason of a blocked button.
    if (said === null || said === before) mark(element,"aria-description",described(element));
    if (owner === element && over === element && auto) { if (text) showAuto(element,text); else hideTip(element); }
    if (!listening) listen();
}

/** Where the user pressed last. What a click draws anew under the resting pointer is no other thing to explain. */
let pressed: {x: number; y: number} | undefined;
/** Whether the pointer has not moved since the user pressed. */
export function resting(event: PointerEvent) {
    if (pressed && Math.hypot(event.clientX - pressed.x,event.clientY - pressed.y) > 6) pressed = undefined;
    return !!pressed;
}
let listening = false, over: HTMLElement | undefined, timer = 0, last = 0;
const cutOff = (element: Element): boolean => element.scrollWidth > element.clientWidth + 1 || [...element.children].some(cutOff);
/** The nearest element around `from` that has something to add. */
function tipped(from: EventTarget | null) {
    for (let e = from instanceof Element ? from.closest<HTMLElement>("[data-tip]") : null; e; e = e.parentElement?.closest<HTMLElement>("[data-tip]") ?? null) {
        if (e.getAttribute("aria-disabled") === "true" && e.hasAttribute("aria-description")) return undefined;
        if (e.dataset.tip !== e.textContent.trim() || cutOff(e)) return e;
    }
    return undefined;
}
/** A tip lies above everything, so what is behind an open menu keeps still. A list that is drawn anew under the pointer asks again. */
const behindMenu = (element: Element) => [...document.querySelectorAll(".ui-menu:popover-open")].some(menu => !menu.contains(element));
/** `silent`: without a word about it. */
function turnTo(next: HTMLElement | undefined, silent = false) {
    if (next === over) return;
    if (over && owner === over && auto) { hideTip(over); last = Date.now(); }
    clearTimeout(timer);
    over = next;
    // Whoever goes along a row of buttons waits only for the first.
    if (next && !silent) timer = window.setTimeout(() => { if (over === next && next.isConnected && next.checkVisibility?.() !== false && next.dataset.tip && !(next.getAttribute("aria-disabled") === "true" && next.hasAttribute("aria-description")) && !behindMenu(next)) showAuto(next,next.dataset.tip); },Date.now() - last < 400 ? 60 : 550);
}
function listen() {
    listening = true;
    const quiet = () => { clearTimeout(timer); if (owner) hideTip(owner); };
    document.addEventListener("pointerdown",event => { pressed = {x:event.clientX,y:event.clientY}; },{capture:true,passive:true});
    document.addEventListener("pointerover",event => {
        if (event.pointerType === "touch") return;
        turnTo(tipped(event.target),resting(event));
    });
    document.addEventListener("pointerout",event => { if (!event.relatedTarget) turnTo(undefined); });
    // With the keyboard only what has no words of its own.
    document.addEventListener("focusin",event => {
        const at = event.target as HTMLElement;
        if (at.dataset?.tip && !at.textContent.trim() && at.matches("button:focus-visible")) {
            const next = tipped(at);
            if (next) turnTo(next);
            else { clearTimeout(timer); if (over && (over === at || owner !== over)) over = undefined; }
        }
    });
    document.addEventListener("focusout",event => { if (event.target === over) turnTo(undefined); });
    for (const end of ["pointerdown","keydown","wheel"]) document.addEventListener(end,quiet,{capture:true,passive:true});
    globalThis.addEventListener?.("resize",() => { if (owner) hideTip(owner); });
}
