/** Keeps the marked row of a list in sight while rows come and go above it. Whoever scrolled away from it is left alone. */
export function followMarked(list: HTMLElement) {
    let marked: string | undefined, seen = true;
    const markedRow = () => list.querySelector<HTMLElement>("[aria-current]");
    list.addEventListener("scroll",() => {
        const now = markedRow()?.getBoundingClientRect(), place = list.getBoundingClientRect();
        if (now) seen = now.bottom > place.top && now.top < place.bottom;
    });
    function follow() {
        // Nobody sees a closed list, and nothing in it can be scrolled. It is looked at again when it opens.
        if (!list.clientHeight) return;
        const now = markedRow();
        const same = now?.dataset.key === marked;
        marked = now?.dataset.key;
        if (!now || same && !seen) return;
        now.scrollIntoView({block:"nearest"});
        seen = true;
    }
    // The list is drawn anew with every change.
    new MutationObserver(follow).observe(list,{childList:true});
    // Also calls at the start.
    new ResizeObserver(follow).observe(list);
}
