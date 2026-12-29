/** Whether the user types or works somewhere else than in the panel around `root`. What appears there late, without a new choice
 *  of the user, must not take the keyboard then. `from`: the element that had it when they chose, which is no other place. */
export function worksElsewhere(root: Element, from?: Element | null) {
    const now = document.activeElement;
    if (!now || now === document.body || now === from || root.contains(now)) return false;
    // Dockview brings the panel to the front that gets the focus.
    const panel = now.closest(".dock-panel");
    return panel !== null && panel !== root.closest(".dock-panel") || now.closest("dialog,[popover],input,textarea,select,iframe,[contenteditable=true]") !== null;
}
/** The same for a panel that was loaded after the choice. That can take a second, and then also a button beside the panels counts, if the user went there meanwhile. */
export function wentElsewhere(root: Element, from: Element | null) {
    const now = document.activeElement;
    return worksElsewhere(root,from) || !!from?.isConnected && !!now && now !== document.body && now !== from && !root.contains(now);
}
