import { h } from "../ui/element";
import { icon } from "../ui/atoms/icon";

export { iconButton } from "../ui/atoms/button";
export { h, icon };
/** Avoids redrawing equal content, so focus, selection and an open composition are left alone. */
export function setText(element: Element, text: string) { if (element.textContent !== text) element.textContent = text; }
/** Puts an element, or takes it to another place of the document. Taken out and put in again, a frame inside would load
 *  anew and lose what the user typed there. Browsers that cannot move an element do that. */
export function keepPut(parent: Element, element: Element, before: Node | null = null) {
    const move = (parent as {moveBefore?(node: Node, child: Node | null): void}).moveBefore;
    if (move && parent.isConnected && element.isConnected) move.call(parent,element,before);
    else parent.insertBefore(element,before);
}
/** Puts these elements in this order and takes out the others. One that has its place is not touched, so it keeps the focus and what is being typed. */
export function arrange(parent: Element, wanted: Element[]) {
    for (const element of [...parent.children]) if (!wanted.includes(element)) element.remove();
    for (const [i,element] of wanted.entries()) if (parent.children[i] !== element) keepPut(parent,element,parent.children[i] ?? null);
}
export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
/** Draws a list anew and gives the focus back to the same thing in it, by its `data-key`. If that is gone, `end` gets it.
 *  `became`: the new key of a thing that goes on as another one, or undefined for one that is gone. `isLeft`: what stands beside the gone
 *  thing gets the focus. Only for things to which Enter does nothing, or a further Enter would do to that one what was meant for the first. */
export function keepFocus(list: HTMLElement, end: HTMLElement | undefined, draw: () => void, {became,isLeft = () => false}: {became?(key: string): string | undefined; isLeft?(key: string): boolean} = {}) {
    const named = () => [...list.querySelectorAll<HTMLElement>("[data-key]")].filter(e => !(e as HTMLButtonElement).disabled), before = named(), at = before.findIndex(e => e === document.activeElement);
    const {key = ""} = before[at]?.dataset ?? {}, kind = (e: HTMLElement) => e.dataset.key!.split(":")[0];
    const following = before.slice(at + 1).filter(e => kind(e) === key.split(":")[0]).map(e => e.dataset.key), earlier = before.slice(0,Math.max(at,0)).filter(e => kind(e) === key.split(":")[0]).map(e => e.dataset.key).reverse();
    draw();
    if (at < 0) return;
    const now = new Map(named().map(e => [e.dataset.key,e]));
    ([key,became?.(key),...isLeft(key) ? [...following,...earlier] : []].map(k => k === undefined ? undefined : now.get(k)).find(e => e !== undefined) ?? end)?.focus();
}
