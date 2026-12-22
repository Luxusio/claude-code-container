import { h, menu, type MenuItem } from "../ui";

/** One menu for all lines of the panel. A line can be drawn again while its menu is open, so the menu hangs on a button of its own,
 *  which nobody sees and which moves to the line. */
export function createMenu(root: HTMLElement) {
    let items: MenuItem[] = [], back: HTMLElement | null = null;
    const anchor = h("button",{type:"button",class:"git-anchor",tabIndex:-1,attrs:{"aria-hidden":"true"}});
    root.append(anchor);
    const list = menu(anchor,() => items);
    list.addEventListener("toggle",event => {
        if ((event as ToggleEvent).newState === "open" || document.activeElement !== document.body) return;
        back?.focus({preventScroll:true});
    });
    return {
        open(at: HTMLElement, wanted: MenuItem[]) {
            if (!wanted.length) return;
            const outer = root.getBoundingClientRect(), place = at.getBoundingClientRect(), active = document.activeElement;
            items = wanted;
            back = at.closest<HTMLElement>(".git-list") ?? (active instanceof HTMLElement ? active : null);
            anchor.style.left = place.left - outer.left + "px";
            anchor.style.top = place.top - outer.top + "px";
            anchor.style.width = place.width + "px";
            anchor.style.height = place.height + "px";
            list.hidePopover();
            list.showPopover();
        },
        close() { list.hidePopover(); },
    };
}
export type Menu = ReturnType<typeof createMenu>;
