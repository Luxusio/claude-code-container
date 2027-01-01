/** The one question a panel asks at a time. Its signal ends it: when the user leaves the panel, turns to something else
 *  there or asks the next one. A hidden browser tab also hides the panel, but there the user comes back to the question. */
export function questions() {
    let current = new AbortController(), shown = false;
    const end = () => current.abort();
    // A notice of the browser can open another page while the tab is hidden. The page has shown its panels before this runs.
    const back = () => { if (!document.hidden && !shown) end(); };
    document.addEventListener?.("visibilitychange",back);
    return {
        next() {
            end();
            current = new AbortController();
            return current.signal;
        },
        end,
        setVisible(visible: boolean) {
            shown = visible;
            if (!visible && !document.hidden) end();
        },
        dispose() {
            end();
            document.removeEventListener?.("visibilitychange",back);
        },
    };
}
