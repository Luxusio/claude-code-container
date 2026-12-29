/** Keeps the end of a conversation in sight while more of it comes, until the user scrolls up. `near`: this close to the end counts as being there. */
export function atEnd(log: HTMLElement, near: number) {
    let stuck = true, top = 0;
    const left = () => log.scrollHeight - log.scrollTop - log.clientHeight, isNear = () => left() < near;
    /** A wheel or a trackpad moves the page in many small steps, and the first ones on the way up are still near the end. What is drawn meanwhile must not
     *  take the user back there. */
    function look() {
        // Out of sight it has no size, and that says nothing about the place.
        if (!log.clientHeight) return;
        const now = log.scrollTop;
        if (now < top && left() > 1) stuck = false;
        else if (now !== top && isNear()) stuck = true;
        top = now;
    }
    log.addEventListener("scroll",look);
    // Where that movement stops counts.
    log.addEventListener("scrollend",() => { if (isNear()) stuck = true; });
    return {
        isNear,
        /** Before anything is drawn. Safari moves the page first and tells of it only with its next picture. What is drawn in between would hide that the user moved it. */
        look,
        get stuck() { return stuck; },
        set stuck(is) { stuck = is; },
        /** After something was drawn or got its height. */
        keep() {
            if (!log.clientHeight) return;
            // In Safari the page moves apart from what runs in it, so taking it to where it seems to be would still end a movement of the user.
            if (stuck && left() > 0) log.scrollTop = log.scrollHeight;
            // With less in it the page moves up by itself. Its event comes later, perhaps when a picture is there again, and must not look like the user.
            top = log.scrollTop;
        },
    };
}
