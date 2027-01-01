import { movingMenu } from "../ui/molecules/menu";
import type { MenuItem } from "../ui";

/** One menu for all lines of the panel. */
export function createMenu() {
    const list = movingMenu();
    return {
        open(at: HTMLElement, wanted: MenuItem[]) {
            const modal = [...document.querySelectorAll?.<HTMLElement>("dialog:modal") ?? []].at(-1);
            if (modal && !modal.contains(at)) return;
            const active = document.activeElement, back = at.closest<HTMLElement>(".git-list") ?? (active instanceof HTMLElement ? active : null);
            list.open(at.getBoundingClientRect(),wanted,() => back,at);
        },
        close:list.close,
    };
}
export type Menu = ReturnType<typeof createMenu>;
