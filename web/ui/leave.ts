/** Takes an element away when its way out, which only the styles know, has ended. At once if there is none. */
export function leave(element: HTMLElement, gone: () => void = () => element.remove()) {
    element.inert = true;
    const moving = element.getAnimations?.().filter(a => a.effect?.getTiming().iterations !== Infinity) ?? [];
    if (moving.length) void Promise.allSettled(moving.map(a => a.finished)).then(gone); else gone();
}
