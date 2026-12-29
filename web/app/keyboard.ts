/** Whether the user types or works somewhere else than in the panel around `root`. What appears there late, without a new choice
 *  of the user, must not take the keyboard then. `from`: the element that had it when they chose, which is no other place. */
export function worksElsewhere(root: Element, from?: Element | null) {
    const now = document.activeElement;
    if (!now || now === document.body || now === from || root.contains(now)) return false;
    // Dockview brings the panel to the front that gets the focus.
    const panel = now.closest(".dock-panel");
    return panel !== null && panel !== root.closest(".dock-panel") || now.closest("dialog,[popover],input,textarea,select,iframe,[contenteditable=true]") !== null;
}
/** Gives the focus to a part of the page that is no control. It can have it only until it goes on. */
export function hold(place: HTMLElement) {
    if (!place.hasAttribute("tabindex")) {
        place.tabIndex = -1;
        place.dataset.hold = "";
        place.addEventListener("blur",() => { place.removeAttribute("tabindex"); delete place.dataset.hold; },{once:true});
    }
    place.focus({preventScroll:true});
}
/** Closes the menu that has the keyboard, which returns to where the menu was opened. A dialog would close it too, and leave nothing to return to. */
export const leaveMenu = () => { document.activeElement?.closest<HTMLElement>("[popover=auto]:popover-open")?.hidePopover(); };
