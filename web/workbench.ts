import { createDockview, themeDark, type AddPanelPositionOptions } from "dockview-core";
import "dockview-core/dist/styles/dockview.css";
import "./workbench.css";
import { panelHost, type Rpc } from "./panel-host";
import { files } from "./files";

const titles = new Map([
    ["content","세션"],
    ["terminal","터미널"],["git","Git 변경"],["explorer","탐색기"],["editor","에디터"]
]);
const storageKey = "ccc.panels.v2";

export function mount(root: HTMLElement, elements: Map<string,HTMLElement>, focus: (id:string)=>void, rpc: Rpc) {
    const content = elements.get("content")!;
    const contentHost = document.createElement("div");
    contentHost.className = "session-content";
    contentHost.append(content);
    let active = true, narrow = false, changing = false;
    const dock = createDockview(root, {
        theme: themeDark, disableFloatingGroups:true, disableAutoResizing:true,
        defaultTabComponent:"session",
        createTabComponent: ({id}) => {
            if (id !== "content") return;
            const element = document.createElement("div");
            element.className = "dv-default-tab";
            element.textContent = titles.get(id)!;
            return { element, init() {} };
        },
        createComponent: ({id}) => {
            const element = id === "content" ? contentHost : elements.get(id);
            if (!element || !titles.has(id)) throw Error("Unknown panel");
            element.hidden = false;
            return { element, init() {} };
        }
    });
    const visible = (id:string) => active && dock.getPanel(id)?.api.isVisible === true;
    const sync = panelHost(elements,rpc,visible);
    function position(id:string): AddPanelPositionOptions | undefined {
        if (id==="content") return;
        if (narrow || id==="editor") return {referencePanel:"content",direction:"within"};
        if (id==="terminal") return {referencePanel:"content",direction:"below"};
        const sibling = id==="git" ? "explorer" : "git";
        return dock.getPanel(sibling) ? {referencePanel:sibling,direction:"within"} : {direction:"right"};
    }
    function open(id: string) {
        const existing = dock.getPanel(id);
        if (existing) { existing.api.setActive(); return; }
        const target = position(id);
        dock.addPanel({id, component:id,title:titles.get(id),position:target,
            initialWidth:target?.direction==="right" ? Math.min(440, Math.round(root.clientWidth*.4)) : undefined,
            initialHeight:target?.direction==="below" ? Math.round(root.clientHeight*.4) : undefined,
        });
    }
    files(elements.get("explorer")!, elements.get("editor")!, () => open("editor"));
    function reset() {
        dock.clear();
        open("content");
    }
    const notify = () => {
        if (changing || !active) return;
        sync();
        focus(dock.activePanel?.id ?? "");
    };
    let desktop: ReturnType<typeof dock.toJSON> | undefined;
    try {
        const raw = localStorage.getItem(storageKey);
        if (raw) {
            const layout = JSON.parse(raw);
            if (!layout.panels.content || layout.popoutGroups?.length || layout.floatingGroups?.length ||
                !Object.keys(layout.panels).every(id => titles.has(id))) throw Error();
            dock.fromJSON(layout);
        }
    } catch { dock.clear(); }
    if (!dock.getPanel("content")) reset();
    function resize() {
        if (!active || !root.clientWidth || !root.clientHeight) return;
        const next = root.clientWidth < 680;
        if (narrow !== next) {
            // Keep desktop splits intact while the same panels share one tab strip.
            const ids = dock.panels.map(p=>p.id), selected = dock.activePanel?.id;
            if (next) desktop = dock.toJSON();
            narrow = next;
            changing = true;
            try {
                dock.clear();
                if (!narrow && desktop) dock.fromJSON(desktop);
                for (const panel of dock.panels) if (!ids.includes(panel.id)) dock.removePanel(panel);
                open("content");
                for (const id of ids) if (!dock.getPanel(id)) open(id);
                if (selected) open(selected);
            } finally { changing = false; }
            notify();
        }
        dock.layout(root.clientWidth,root.clientHeight);
    }
    function setVisible(next:boolean) {
        active = next;
        if (!active) { sync(); return; }
        if (content.parentNode !== contentHost) contentHost.append(content);
        resize();
        notify();
    }
    resize();
    new ResizeObserver(resize).observe(root);
    dock.onDidActivePanelChange(notify);
    dock.onDidLayoutChange(() => {
        if (changing || !active) return;
        sync();
        if (narrow) return;
        try { localStorage.setItem(storageKey,JSON.stringify(dock.toJSON())); }
        catch { /* Layout editing is still available without browser storage. */ }
    });
    return { open, reset, notify, visible, setVisible, contentHost };
}
