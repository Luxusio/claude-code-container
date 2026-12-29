/** Where the keyboard goes when the control in use is gone and none like it is left: a heading, a list or a log, never another action
 *  or a field in which Enter sends. A second Enter, meant for the first control, then does nothing. Nothing scrolls. */
export function restFocus(place: HTMLElement) {
    if (!place.hasAttribute("tabindex") && !place.matches("a[href],button,input,select,textarea,summary")) place.tabIndex = -1;
    place.focus({preventScroll:true});
}
