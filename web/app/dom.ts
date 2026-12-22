import { h } from "../ui/element";
import { icon } from "../ui/atoms/icon";

export { h, icon };
export const iconButton = (name: string, label: string, onclick?: () => void) =>
    h("button",{type:"button",class:"icon",title:label,ariaLabel:label,onclick:onclick ?? null},icon(name));
/** Avoids redrawing equal content, so focus, selection and an open composition are left alone. */
export function setText(element: Element, text: string) { if (element.textContent !== text) element.textContent = text; }
/** Puts an element, or takes it to another place of the document. Taken out and put in again, a frame inside would load
 *  anew and lose what the user typed there. Browsers that cannot move an element do that. */
export function keepPut(parent: Element, element: Element, before: Node | null = null) {
    const move = (parent as {moveBefore?(node: Node, child: Node | null): void}).moveBefore;
    if (move && parent.isConnected && element.isConnected) move.call(parent,element,before);
    else parent.insertBefore(element,before);
}
export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
