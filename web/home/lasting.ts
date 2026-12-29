import { keepFocus } from "../app/dom";
import { restFocus } from "../ui/atoms/rest";
import { lateDrawing } from "../ui/organisms/late";

/** A list that is read again all the time. An answer waits for the end of a press, so that no click gets lost, and the keyboard stays at the
 *  same control by its `data-key`. If that is gone, `heading` has it, which stands outside of the list. */
export const lasting = (list: HTMLElement, heading: HTMLElement, draw: () => void) => lateDrawing(list,() => {
    const isInside = list.contains(document.activeElement);
    keepFocus(list,undefined,draw,{isLeft:() => false});
    if (isInside && document.activeElement === document.body) restFocus(heading);
});
