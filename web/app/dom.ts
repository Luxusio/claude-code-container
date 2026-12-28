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
