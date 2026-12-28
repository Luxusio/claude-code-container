import { keepFocus } from "../app/dom";

/** Names a control, so that the focus finds it again after a drawing. For a switch it names what takes the focus in it. */
export function keyed<E extends HTMLElement>(key: string, control: E): E {
    (control instanceof HTMLLabelElement ? control.querySelector("input")! : control).dataset.key = key;
    return control;
}
export const controlOf = (box: HTMLElement, key: string) => box.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
/** Draws what is in the box anew. The focus stays with its control. When that is gone it goes to `end`, and not to the next one of
 *  the same kind: Enter would do to that what was meant for the first. */
export function drawAround(box: HTMLElement, draw: () => void, end: () => HTMLElement | null | undefined) {
    const isInside = box.contains(document.activeElement);
    keepFocus(box,undefined,draw,{isLeft:() => false});
    if (isInside && !box.contains(document.activeElement)) end()?.focus();
}
