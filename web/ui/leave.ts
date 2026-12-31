/** Takes an element away when its way out, which only the styles know, has ended. At once if there is none. */
export function leave(element: HTMLElement, gone: () => void = () => element.remove()) {
    const active = typeof document !== "undefined" ? document.activeElement : null;
    if (active && element.contains?.(active as Node) && typeof (active as HTMLElement).blur === "function") (active as HTMLElement).blur();
    element.inert = true;
    element.setAttribute("aria-hidden","true");
    const moving = element.getAnimations?.().filter(a => a.effect?.getTiming().iterations !== Infinity) ?? [];
    if (moving.length) void Promise.allSettled(moving.map(a => a.finished)).then(gone); else gone();
}
