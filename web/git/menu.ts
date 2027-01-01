import { movingMenu } from "../ui/molecules/menu";
import type { MenuItem } from "../ui";

/** One menu for all lines of the panel. */
export function createMenu() {
    const list = movingMenu();
    let back: HTMLElement | null = null;
    return {
        open(at: HTMLElement, wanted: MenuItem[]) {
            if (!wanted.length) return;
            const modal = [...document.querySelectorAll?.<HTMLElement>("dialog:modal") ?? []].at(-1);
            if (modal && !modal.contains(at)) return;
            const active = document.activeElement;
            back = at.closest<HTMLElement>(".git-list") ?? (active instanceof HTMLElement ? active : null);
            const target = back;
            list.open(at.getBoundingClientRect(),wanted,() => target,at);
        },
        close(): {back: HTMLElement | null} | null {
            const saved = back;
            back = null;
            const active = document.activeElement;
            const openMenu = active instanceof HTMLElement ? active.closest<HTMLElement>(".ui-menu:popover-open") : null;
            list.close();
            return openMenu && (!openMenu.matches(":popover-open") || document.activeElement === document.body) ? {back:saved} : null;
        },
    };
}
export type Menu = ReturnType<typeof createMenu>;
