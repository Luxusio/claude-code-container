import { createDockview, themeDark, type AddPanelPositionOptions } from "dockview-core";
import "dockview-core/dist/styles/dockview.css";
import "./dock.css";
import type { App, PanelEntry, Scope } from "./contract";
import { h, icon } from "./dom";
import { createHost, type Host } from "./host";
import { sessionPanel } from "./workspace";

const storageKey = "ccc.layout.v1";

/** Free arrangement of the panels around a session. Only panel IDs and sizes are stored. */
export function mountDock(root: HTMLElement, app: App, entries: PanelEntry[], focus: (id: string) => void) {
    const known = new Map([sessionPanel as PanelEntry,...entries].map(e => [e.id,e]));
    const parts = new Map<string,{root: HTMLElement; host: Host}>();
    let active = false, narrow = false, changing = false, scope: Scope = {};

    function part(id: string) {
        const existing = parts.get(id);
        if (existing) return existing;
        const element = h("div",{class:"dock-panel",data:{panel:id}});
        const made = {root:element,host:createHost(known.get(id)!,element,app,scope)};
        parts.set(id,made);
        return made;
    }
    async function close(id: string) {
        if (parts.get(id)?.host.dirty() && !await app.confirm({title:"저장하지 않은 변경이 있습니다",text:"이 탭을 닫으면 저장하지 않은 변경을 잃습니다.",action:"변경을 버리고 닫기",danger:true})) return;
        const panel = dock.getPanel(id);
        if (panel) dock.removePanel(panel);
        parts.get(id)?.host.dispose();
        parts.delete(id);
    }
    const dock = createDockview(root,{
        theme:themeDark, disableFloatingGroups:true, disableAutoResizing:true, defaultTabComponent:"tab",
        createTabComponent:({id}) => {
            const element = h("div",{class:"dv-default-tab",data:{tab:id}},known.get(id)!.title);
            if (id !== sessionPanel.id) {
                const button = h("button",{type:"button",class:"icon",ariaLabel:known.get(id)!.title + " 닫기",onclick:event => { event.stopPropagation(); void close(id); }},icon("close"));
                // Dockview starts a drag on pointerdown.
                button.addEventListener("pointerdown",event => event.stopPropagation());
                element.append(button);
            }
            return {element,init() {}};
        },
        createComponent:({id}) => {
            if (!known.has(id)) throw new Error("Unknown panel");
            return {element:part(id).root,init() {}};
        },
    });
    function sync() {
        for (const [id,{host}] of parts) {
            const visible = active && !document.hidden && dock.getPanel(id)?.api.isVisible === true;
            if (visible) host.setScope(scope);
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
    function open(id: string) {
        const existing = dock.getPanel(id);
        if (existing) return existing.api.setActive();
        const target = position(id);
        dock.addPanel({id,component:id,title:known.get(id)!.title,position:target,
            initialWidth:target?.direction === "right" ? Math.min(460,Math.round(root.clientWidth * .4)) : undefined,
            initialHeight:target?.direction === "below" ? Math.round(root.clientHeight * .4) : undefined});
    }
    /** Closes the arrangement, not the panels: unsaved input stays until its panel is opened again. */
    function reset() {
        dock.clear();
        open(sessionPanel.id);
    }
    function settle() {
        if (changing || !active) return;
        sync();
        focus(dock.activePanel?.id ?? "");
    }
    let desktop: ReturnType<typeof dock.toJSON> | undefined;
    try {
        const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
        if (saved) {
            if (!saved.panels[sessionPanel.id] || saved.popoutGroups?.length || saved.floatingGroups?.length
                || !Object.keys(saved.panels).every(id => known.has(id))) throw new Error();
            dock.fromJSON(saved);
        }
    } catch { dock.clear(); }
    if (!dock.getPanel(sessionPanel.id)) reset();

    function resize() {
        if (!active || !root.clientWidth || !root.clientHeight) return;
        const next = root.clientWidth < 680;
        if (narrow !== next) {
            // Keep the wide arrangement while the same panels share one tab strip.
            const ids = dock.panels.map(p => p.id), selected = dock.activePanel?.id;
            if (next) desktop = dock.toJSON();
            narrow = next;
            changing = true;
            try {
                dock.clear();
                if (!narrow && desktop) dock.fromJSON(desktop);
                for (const panel of [...dock.panels]) if (!ids.includes(panel.id)) dock.removePanel(panel);
                open(sessionPanel.id);
                for (const id of ids) if (!dock.getPanel(id)) open(id);
                if (selected) open(selected);
            } finally { changing = false; }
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
        if (narrow) return;
        try { localStorage.setItem(storageKey,JSON.stringify(dock.toJSON())); }
        catch { /* The layout still works without browser storage. */ }
    });
    return {
        open, reset,
        has: (id: string) => known.has(id),
        dirty: () => [...parts.values()].some(p => p.host.dirty()),
        show(next: Scope) {
            scope = next;
            const first = !active;
            active = true;
            if (first) resize();
            settle();
        },
        hide() { if (active) { active = false; sync(); } },
    };
}
export type Dock = ReturnType<typeof mountDock>;
