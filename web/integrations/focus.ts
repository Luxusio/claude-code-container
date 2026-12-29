import { keepFocus } from "../app/dom";
import { restFocus } from "../ui";

/** Names a control, so that the focus finds it again after a drawing. For a switch it names what takes the focus in it. */
export function keyed<E extends HTMLElement>(key: string, control: E): E {
    (control.tagName === "LABEL" ? control.querySelector("input")! : control).dataset.key = key;
    return control;
}
export const controlOf = (box: HTMLElement, key: string) => box.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
/** Something that takes the focus when a control in it is gone. */
export function resting<E extends HTMLElement>(key: string, place: E): E {
    place.tabIndex = -1;
    return keyed(key,place);
}
/** Draws what is in the box anew. The focus stays with its control. When that is gone, `rest` gets it. */
export function drawAround(box: HTMLElement, draw: () => void, rest: () => HTMLElement = () => box) {
    const isInside = box.contains(document.activeElement);
    keepFocus(box,undefined,draw,{isLeft:() => false});
    if (isInside && document.activeElement === document.body) restFocus(rest());
}
