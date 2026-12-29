import { h } from "../element";
import "./tabs.css";

export interface Tab { id: string; label: string; count?: number }
/** Chooses one of several views. `panel` is the element whose content they change.
 *  `onagain` is for a view that leads further inside: a click on its own tab can lead back to its start. */
export function tabs(label: string, items: Tab[], {selected = items[0]?.id,panel,
    onselect,onagain}: {selected?: string; panel?: HTMLElement; onselect(id: string): void; onagain?(): void}) {
    const buttons = items.map(({id,label,count}) => h("button",{type:"button",class:"ui-tab",data:{tab:id},attrs:{role:"tab"},
        onclick:() => { if (id === selected) onagain?.(); else choose(id); }},label,count !== undefined && h("span",{class:"ui-count"},String(count))));
    const root = h("div",{class:"ui-tabs",attrs:{role:"tablist","aria-label":label},onkeydown(event) {
        // With one of these it is a key of the browser, such as the one for going back.
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const at = buttons.findIndex(b => b.dataset.tab === selected), length = buttons.length;
        const next = ({ArrowRight:at + 1,ArrowLeft:at - 1 + length,Home:0,End:length - 1} as Record<string,number>)[event.key];
        if (next === undefined) return;
        event.preventDefault();
        const button = buttons[next % length];
        button.focus();
        choose(button.dataset.tab!);
    }},...buttons);
    function select(id: string) {
        selected = id;
        for (const button of buttons) {
            const own = button.dataset.tab === id;
            button.setAttribute("aria-selected",String(own));
            button.tabIndex = own ? 0 : -1;
        }
    }
    function choose(id: string) { if (id !== selected) { select(id); onselect(id); } }
    panel?.setAttribute("role","tabpanel");
    select(selected ?? "");
    /** `select` only shows a choice that was made elsewhere. */
    return {root,select};
}
