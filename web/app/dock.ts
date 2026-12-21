import { createDockview, themeDark, type AddPanelPositionOptions } from "dockview-core";
import "dockview-core/dist/styles/dockview.css";
import "./dock.css";
import { fromDock, type DockState, type LayoutNode } from "../../src/dashboard/domain/index.js";
import { connectArrangement } from "../dashboard/arrangement";
import type { App, PanelEntry, Scope } from "./contract";
import { h, icon } from "./dom";
import { createHost, type Host } from "./host";
import { sessionPanel } from "./workspace";

/** Groups, tabs and rough proportions. Resizing the window is not a change of the user. */
const shape = (node?: LayoutNode): string => !node ? "" : "tabs" in node ? node.tabs + "*" + node.active
    : node.split + "(" + (node.children as LayoutNode[]).map((child,i) => Math.round(((node.sizes as number[] | undefined)?.[i] ?? 0) * 50) + shape(child)) + ")";

/** Free arrangement of the panels around a session. The server keeps it as a document of panel IDs and sizes. */
export function mountDock(root: HTMLElement, app: App, entries: PanelEntry[], focus: (id: string) => void) {
    const list = (items: PanelEntry[]) => new Map([sessionPanel as PanelEntry,...items].map(e => [e.id,e]));
    let known = list(entries);
    /** A panel opened for a certain folder keeps it until the user moves to another project or session. */
    const own = new Map<string,Scope>();
    const parts = new Map<string,{root: HTMLElement; host: Host}>();
    /** Closed by the user while the window is narrow, where the wide arrangement is only kept. */
    const closed = new Set<string>();
    let active = false, narrow = false, changing = false, scope: Scope = {};

    function part(id: string) {
        const existing = parts.get(id);
        if (existing) return existing;
        const element = h("div",{class:"dock-panel",data:{panel:id}});
        const made = {root:element,host:createHost(known.get(id)!,element,app,own.get(id) ?? scope)};
        parts.set(id,made);
        return made;
    }
    async function close(id: string) {
        if (parts.get(id)?.host.dirty() && !await app.confirm({title:"저장하지 않은 변경이 있습니다",text:"이 탭을 닫으면 저장하지 않은 변경을 잃습니다.",action:"변경을 버리고 닫기",danger:true})) return;
        if (narrow) closed.add(id);
        remove(id);
    }
    function remove(id: string) {
        const panel = dock.getPanel(id);
        if (panel) dock.removePanel(panel);
        parts.get(id)?.host.dispose();
        parts.delete(id);
        own.delete(id);
    }
    const dock = createDockview(root,{
        theme:themeDark, disableFloatingGroups:true, disableAutoResizing:true, defaultTabComponent:"tab",
        createTabComponent:({id}) => {
            const element = h("div",{class:"dv-default-tab",data:{tab:id}},known.get(id)?.title ?? "");
            if (id !== sessionPanel.id) {
                const button = h("button",{type:"button",class:"icon",ariaLabel:(known.get(id)?.title ?? "탭") + " 닫기",onclick:event => { event.stopPropagation(); void close(id); }},icon("close"));
                // Dockview starts a drag on pointerdown.
                button.addEventListener("pointerdown",event => event.stopPropagation());
                element.append(button);
            }
            return {element,init() {}};
        },
        // A saved arrangement may name a panel of an extension that is off now. `load` removes it.
        createComponent:({id}) => ({element:known.has(id) ? part(id).root : h("div"),init() {}}),
    });
    /** Moving a panel in the document takes the focus from it and drops a syllable that is being composed.
     *  Leaving the field before that completes the syllable. */
    function rearrange(run: () => void) {
        const field = document.activeElement, own = field instanceof HTMLElement && root.contains(field) ? field : undefined;
        own?.blur();
        run();
        if (own?.isConnected && document.activeElement === document.body) own.focus({preventScroll:true});
    }
    function load(saved: ReturnType<typeof dock.toJSON>) {
        dock.fromJSON(saved);
        for (const panel of [...dock.panels]) if (!known.has(panel.id)) dock.removePanel(panel);
    }
    function sync() {
        for (const [id,{host}] of parts) {
            const visible = active && !document.hidden && dock.getPanel(id)?.api.isVisible === true;
            if (visible) host.setScope(own.get(id) ?? scope);
            host.setVisible(visible);
        }
    }
    function position(id: string): AddPanelPositionOptions | undefined {
        if (id === sessionPanel.id) return undefined;
        const place = known.get(id)!.place;
        if (narrow || place === "center") return {referencePanel:sessionPanel.id,direction:"within"};
        if (place === "below") return {referencePanel:sessionPanel.id,direction:"below"};
        const sibling = dock.panels.find(p => p.id !== id && known.get(p.id)?.place === "right");
        return sibling ? {referencePanel:sibling.id,direction:"within"} : {direction:"right"};
    }
    // Activating attaches the panel again, which would take the focus from a terminal inside.
    function activate(panel: NonNullable<ReturnType<typeof dock.getPanel>>) { if (dock.activePanel !== panel) rearrange(() => panel.api.setActive()); }
    function open(id: string, at?: Scope, inactive = false) {
        if (!known.has(id)) return;
        closed.delete(id);
        if (at) own.set(id,at); else own.delete(id);
        const existing = dock.getPanel(id);
        if (existing) { activate(existing); return settle(); }
        const target = position(id);
        rearrange(() => dock.addPanel({id,component:id,title:known.get(id)!.title,position:target,inactive,
            initialWidth:target?.direction === "right" ? Math.min(460,Math.round(root.clientWidth * .4)) : undefined,
            initialHeight:target?.direction === "below" ? Math.round(root.clientHeight * .4) : undefined}));
    }
    /** Dockview forgets the shares of a column that it rebuilds for a new or closed neighbour. The size that a group has already makes it note them. */
    function keepShares() { for (const {api,width,height} of dock.groups) api.setSize({width,height}); }
    /** Closes the arrangement, not the panels: unsaved input stays until its panel is opened again. */
    function reset() {
        if (narrow) for (const id of kept()) closed.add(id);
        rearrange(() => { dock.clear(); open(sessionPanel.id); });
    }
    function settle() {
        if (changing || !active) return;
        sync();
        focus(dock.activePanel?.id ?? "");
    }
    let desktop: ReturnType<typeof dock.toJSON> | undefined, shown = "";
    const kept = () => Object.keys(desktop?.panels ?? {});
    const wide = () => (narrow && desktop ? desktop : dock.toJSON()) as unknown as DockState;
    reset();
    const arrangement = connectArrangement(app,{
        titles:() => new Map([...known.values()].map(e => [e.id,e.title])),
        state:wide,
        size:() => ({width:root.clientWidth || 1200,height:root.clientHeight || 800}),
        /** From the server: another window, the code editor or an imported file. Panels that disappear keep unsaved input. */
        apply(state) {
            const next = state as unknown as ReturnType<typeof dock.toJSON>;
            if (narrow) {
                // The tab strip follows, except for what the user opened or closed in it.
                const before = kept();
                desktop = next;
                shown = shape(fromDock(wide()));
                rearrange(() => {
                    changing = true;
                    try {
                        for (const id of before) { const panel = kept().includes(id) ? undefined : dock.getPanel(id); if (panel && id !== sessionPanel.id) dock.removePanel(panel); }
                        for (const id of kept()) if (!closed.has(id) && !dock.getPanel(id)) open(id,own.get(id),true);
                    } finally { changing = false; }
                });
                settle();
                return;
            }
            rearrange(() => {
                changing = true;
                try { load(next); } catch { dock.clear(); } finally { changing = false; }
                open(sessionPanel.id);
            });
            if (active) dock.layout(root.clientWidth,root.clientHeight);
            shown = shape(fromDock(wide()));
            settle();
        },
    });
    shown = shape(fromDock(wide()));

    function resize() {
        if (!active || !root.clientWidth || !root.clientHeight) return;
        const next = root.clientWidth < 680;
        if (narrow !== next) {
            // Keep the wide arrangement while the same panels share one tab strip.
            const ids = dock.panels.map(p => p.id), selected = dock.activePanel?.id;
            if (next) { desktop = dock.toJSON(); closed.clear(); }
            narrow = next;
            rearrange(() => {
                changing = true;
                try {
                    dock.clear();
                    if (!narrow && desktop) load(desktop);
                    for (const panel of [...dock.panels]) if (closed.has(panel.id)) dock.removePanel(panel);
                    open(sessionPanel.id);
                    for (const id of ids) if (!dock.getPanel(id)) open(id,own.get(id));
                    if (selected) open(selected,own.get(selected));
                } finally { changing = false; }
            });
        }
        dock.layout(root.clientWidth,root.clientHeight);
        settle();
    }
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    document.addEventListener("visibilitychange",sync);
    dock.onDidActivePanelChange(settle);
    dock.onDidLayoutChange(() => {
        if (changing || !active) return;
        settle();
        const now = narrow ? shown : shape(fromDock(wide()));
        if (now === shown) return;
        shown = now;
        if (!narrow) keepShares();
        arrangement.changed();
    });
    return {
        open(id: string, at?: Scope) { if (at) parts.get(id)?.host.setScope(at,true); open(id,at); },
        reset, restore:arrangement.load,
        /** Extensions come and go while the page is open. */
        setEntries(next: PanelEntry[]) {
            known = list(next);
            // Not a change of the user: the place of such a panel stays in the saved arrangement.
            changing = true;
            try { for (const id of new Set([...parts.keys(),...dock.panels.map(panel => panel.id)])) if (!known.has(id)) remove(id); } finally { changing = false; }
            if (!narrow) shown = shape(fromDock(wide()));
            settle();
            arrangement.entries();
        },
        dirty: () => [...parts.values()].some(p => p.host.dirty()),
        /** `front`: the user chose a session, so bring it forward, also when a file covers it. */
        show(next: Scope, front: boolean) {
            if (next.project !== scope.project || next.session !== scope.session) own.clear();
            scope = next;
            const first = !active;
            active = true;
            if (first) resize();
            const session = dock.getPanel(sessionPanel.id);
            // Before the panels learn about the choice: the terminal takes the focus last.
            if (front && session) activate(session);
            settle();
        },
        hide() { if (active) { active = false; sync(); } },
    };
}
export type Dock = ReturnType<typeof mountDock>;
