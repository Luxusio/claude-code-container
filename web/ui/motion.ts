import "./motion.css";

const still = () => typeof matchMedia !== "function" || matchMedia("(prefers-reduced-motion:reduce)").matches;
/** Moves elements from where they were to where `change` puts them. The page is laid out once, whatever the way is.
 *  A move that is still going on is taken up from where it is, so the next one never waits. */
export function glide(elements: Iterable<HTMLElement>, change: () => void, except?: HTMLElement) {
    if (still()) return change();
    const from = [...elements].filter(e => e !== except).map(e => [e,e.getBoundingClientRect()] as const);
    for (const [e] of from) for (const a of e.getAnimations()) if (a.id === "glide") a.cancel();
    change();
    for (const [e,was] of from) {
        const now = e.getBoundingClientRect(), x = was.left - now.left, y = was.top - now.top;
        if (!now.width || !was.width || !x && !y) continue;
        e.animate({translate:[`${x}px ${y}px`,"0 0"]},{id:"glide",duration:340,easing:"cubic-bezier(.2,1.1,.3,1)"});
    }
}
