import { createDockview, themeDark, type AddPanelPositionOptions } from "dockview-core";
import "dockview-core/dist/styles/dockview.css";
import "./dock.css";
import { chosenSizes, fromDock, frontPanel, groupOf, movePanel, panelsOf, removePanel, sameStructure, toDock, type DockState, type LayoutNode, type Side } from "../../src/dashboard/domain/index.js";
import { releaseMeasured } from "./dock-memory";
import { connectArrangement } from "../dashboard/arrangement";
import type { App, PanelEntry, Scope } from "./contract";
import { h, icon, keepPut } from "./dom";
import { createHost, type Host } from "./host";
import { hold } from "./keyboard";
import "./icons";
import { setTip } from "../ui/atoms/tip";
import { bare } from "../ui/atoms/bare";
import { onDismiss } from "../ui/molecules/float";

const sessionPanel: Pick<PanelEntry,"id" | "title" | "load"> = {id:"session",title:"대화",load:() => import("../sessions/view")};

/** Groups, tabs and rough proportions. Resizing the window is not a change of the user. */
const shape = (node?: LayoutNode): string => !node ? "" : "tabs" in node ? node.tabs + "*" + node.active
    : node.split + "(" + (node.children as LayoutNode[]).map((child,i) => Math.round(((node.sizes as number[] | undefined)?.[i] ?? 0) * 50) + shape(child)) + ")";

/** Free arrangement of the panels around a session. The server keeps it as a document of panel IDs and sizes. */
export function mountDock(root: HTMLElement, app: App, entries: PanelEntry[], focus: (id: string) => void) {
    const list = (items: PanelEntry[]) => new Map([sessionPanel as PanelEntry,...items].map(e => [e.id,e]));
    let known = list(entries);
    /** A panel opened for a certain folder keeps it per `(project, session)` so returning to that session restores its folder. */
    const scopeKey = (s: Scope) => (s.project ?? "") + "\0" + (s.session ?? "");
    const ownByScope = new Map<string,Map<string,Scope>>();
    const ownOf = (id: string, s = scope) => ownByScope.get(scopeKey(s))?.get(id);
    const setOwn = (id: string, at: Scope, s = scope) => {
        const key = scopeKey(s);
        let map = ownByScope.get(key);
        if (!map) { map = new Map(); ownByScope.set(key,map); }
        map.set(id,at);
    };
    const clearOwn = (id: string, s = scope) => { ownByScope.get(scopeKey(s))?.delete(id); };
    const parts = new Map<string,{root: HTMLElement; host: Host}>();
    /** Dockview throws its elements away when it is arranged anew. The panels lie in these places and wait in `aside`
     *  meanwhile, so that they never leave the document. */
    const places = new Map<string,HTMLElement>(), aside = h("div",{class:"dock-aside",hidden:true});
    document.body.append(aside);
    /** The wide arrangement as the saved document or the user left it. In a narrow window all panels share one tab strip,
     *  and what the user opens or closes there changes this one. The size of the window never does. */
    let desktop: LayoutNode = {tabs:[sessionPanel.id]};
    /** What the wide screen showed when it was last looked at, and that as text. */
    let seen: LayoutNode | undefined, shown = "";
    let active = false, narrow = false, changing = false, ownEnlarge = false, scope: Scope = {};
    /** The panel in front of the group that had the whole area when the window became narrow. */
    let maximized: string | undefined;

    function part(id: string) {
        const existing = parts.get(id);
        if (existing) return existing;
        const element = h("div",{class:"dock-panel",data:{panel:id}});
        const made = {root:element,host:createHost(known.get(id)!,element,{...app,enlarge:want => enlarge(id,want)},ownOf(id) ?? scope)};
        parts.set(id,made);
        return made;
    }
    function enlarge(id: string, want: boolean) {
        if (narrow) {
            if (want) maximized = id;
            else if (maximized === id) maximized = undefined;
            return;
        }
        const api = dock.getPanel(id)?.api;
        if (!api || want === api.isMaximized() || (want && dock.groups.length < 2)) return;
        if (!want && maximized === id) maximized = undefined;
        ownEnlarge = true;
        try { if (want) api.maximize(); else api.exitMaximized(); }
        finally { ownEnlarge = false; }
    }
    const closing = new Set<string>();
    async function close(id: string) {
        if (closing.has(id)) return;
        closing.add(id);
        try {
            const host = parts.get(id)?.host;
            if (host) await host.beforeClose();
            if (parts.get(id)?.host !== host || (!parts.has(id) && !dock.getPanel(id))) return;
            if (host?.dirty()) {
                const lost = host.unsaved();
                const question = host.closeQuestion() ?? {
                    title:"저장하지 않은 변경이 있습니다",
                    text:"이 탭을 닫으면 저장하지 않은 변경을 잃습니다." + lost.map(name => "\n" + name).join(""),
                    action:"변경을 버리고 닫기",
                };
                if (!await app.confirm({...question,danger:true})) return;
            }
            if (parts.get(id)?.host !== host || (!parts.has(id) && !dock.getPanel(id))) return;
            const had = document.activeElement;
            remove(id);
            if (narrow) edited(removePanel(desktop,id));
            // What had the keys went with the panel, or with the group that is empty now. They go to what is in front.
            const next = had && !had.isConnected && dock.activePanel && parts.get(dock.activePanel.id)?.root;
            if (next) hold(next);
        } finally { closing.delete(id); }
    }
    let rearrangeTurn = 0;
    function remove(id: string) {
        rearrangeTurn++;
        if (maximized === id) maximized = undefined;
        const panel = dock.getPanel(id);
        if (panel) dock.removePanel(panel);
        parts.get(id)?.host.dispose();
        parts.get(id)?.root.remove();
        parts.delete(id);
        places.delete(id);
        for (const map of ownByScope.values()) map.delete(id);
    }
    const dock = createDockview(root,{
        // A covered panel stays in the document too. Otherwise a frame in it would load anew with every change of the tab.
        defaultRenderer:"always",
        theme:themeDark, disableFloatingGroups:true, disableAutoResizing:true, defaultTabComponent:"tab",
        createTabComponent:({id}) => {
            const titleText = h("span",{class:"dv-tab-title"},known.get(id)?.title ?? "");
            const element = h("div",{class:"dv-default-tab",data:{tab:id}},titleText);
            if (id !== sessionPanel.id) {
                const button = bare({class:"icon",ariaLabel:(known.get(id)?.title || "탭") + " 닫기",onclick(event) {
                    // The list of the tabs that have no room closes with every click in it. This says that the click does not mean the tab.
                    event.preventDefault();
                    void close(id);
                }},icon("close"));
                // Dockview starts a drag on pointerdown.
                button.addEventListener("pointerdown",event => event.stopPropagation());
                // Whoever types in another panel goes on there.
                button.addEventListener("mousedown",event => event.preventDefault());
                element.append(button);
            }
            return {element,init() {}};
        },
        /** One group over the whole area, for as long as the user looks at it. The arrangement stays as it was. */
        createRightHeaderActionComponent:group => {
            const {api} = group;
            const toggle = bare({class:"icon dock-expand",onclick:() => {
                const large = !api.isMaximized();
                ownEnlarge = true;
                try { if (large) api.maximize(); else api.exitMaximized(); }
                finally { ownEnlarge = false; }
                parts.get(group.activePanel?.id ?? "")?.host.enlarged(large);
            }});
            const draw = () => {
                const large = api.isMaximized();
                toggle.replaceChildren(icon(large ? "shrink" : "expand"));
                toggle.ariaLabel = large ? "원래 크기로" : "크게 보기";
                setTip(toggle,toggle.ariaLabel);
                toggle.hidden = !large && dock.groups.length < 2;
            };
            const stops: {dispose(): void}[] = [];
            return {element:toggle,init() {
                stops.push(dock.onDidMaximizedGroupChange(draw),dock.onDidAddGroup(draw),dock.onDidRemoveGroup(draw));
                draw();
            },dispose() { for (const stop of stops) stop.dispose(); }};
        },
        createComponent:({id}) => {
            const element = h("div",{class:"dock-place"});
            places.set(id,element);
            return {element,init() {}};
        },
    });
    releaseMeasured(dock);
    // Dockview closes its list of the tabs that have no room only for a press outside of it.
    let overflowTrigger: HTMLElement | null = null;
    root.addEventListener("click",event => {
        const trigger = (event.target as Element | null)?.closest<HTMLElement>(".dv-tabs-overflow-dropdown-root");
        if (trigger) overflowTrigger = trigger;
    },true);
    function closeOverflow() {
        overflowTrigger = null;
        if (!root.querySelector(".dv-tabs-overflow-container")) return false;
        const event = typeof PointerEvent === "function"
            ? new PointerEvent("pointerdown",{bubbles:true,clientX:-100,clientY:-100})
            : new Event("pointerdown",{bubbles:true});
        document.body.dispatchEvent(event);
        return true;
    }
    onDismiss(() => { closeOverflow(); });
    document.addEventListener("keydown",event => {
        if (!active || event.key !== "Escape" || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
        if (document.querySelector("dialog[open],[popover=auto]:popover-open,.ui-menu:popover-open,.ui-suggest:popover-open")) return;
        const overflow = root.querySelector<HTMLElement>(".dv-tabs-overflow-container");
        if (!overflow) return;
        const hadFocus = overflow.contains(document.activeElement);
        const trigger = overflowTrigger;
        if (!closeOverflow()) return;
        event.preventDefault();
        event.stopPropagation();
        if (!hadFocus) return;
        const target = (trigger?.isConnected && trigger.checkVisibility?.() !== false ? trigger : null)
            ?? root.querySelector<HTMLElement>(".dv-tabs-overflow-dropdown-root")
            ?? (dock.activePanel ? parts.get(dock.activePanel.id)?.root ?? null : null);
        if (target && target.isConnected && target.checkVisibility?.() !== false) hold(target);
    },true);
    /** Brings each panel to its place, once Dockview has put that into the document. */
    function settlePlaces() {
        for (const [id,place] of places) {
            const {root} = part(id);
            // One that Dockview has not shown yet stays aside until then.
            if (place.isConnected && root.parentElement !== place) keepPut(place,root);
        }
    }
    /** For every change that makes Dockview build its elements anew. */
    function rebuild(run: () => void) {
        // All of it in `rearrange`, which has to see the focused field while that is still in the dock.
        const own = rearrange(() => {
            // Without a layout, what is scrolled in a panel would return to its start.
            aside.hidden = false;
            try {
                for (const {root} of parts.values()) if (root.isConnected) keepPut(aside,root);
                run();
                settlePlaces();
            } finally { aside.hidden = true; }
        });
        const mine = rearrangeTurn;
        const needsRefocus = !!own && own.isConnected && document.activeElement !== own && document.activeElement === document.body;
        // Dockview leaves a new panel without a place while an earlier one with its ID still waits for a frame to be placed.
        requestAnimationFrame(() => {
            if (!active) return;
            dock.layout(root.clientWidth,root.clientHeight,true);
            settlePlaces();
            if (needsRefocus && mine === rearrangeTurn && document.activeElement === document.body
                && !document.querySelector("dialog[open]")
                && own.isConnected && root.contains(own) && own.checkVisibility?.() !== false) {
                own.focus({preventScroll:true});
            }
        });
    }
    /** Moving a panel in the document takes the focus from it and drops a syllable that is being composed.
     *  Leaving the field before that completes the syllable. A frame moves with the focus inside it, and leaving it would
     *  drop that for good: the page can give the focus back to the frame, but not to the field in it. */
    function rearrange(run: () => void): HTMLElement | undefined {
        rearrangeTurn++;
        const field = document.activeElement, own = field instanceof HTMLElement && root.contains(field) ? field : undefined;
        if (!(own instanceof HTMLIFrameElement)) own?.blur();
        run();
        if (own?.isConnected && document.activeElement === document.body) own.focus({preventScroll:true});
        return own;
    }
    const titles = () => new Map([...known.values()].map(e => [e.id,e.title]));
    const screen = () => fromDock(dock.toJSON() as unknown as DockState);
    /** Leaves out panels of plugins that are off now. */
    function load() {
        const state = toDock(desktop,titles(),root.clientWidth || 1200,root.clientHeight || 800);
        if (state) dock.fromJSON(state as unknown as ReturnType<typeof dock.toJSON>);
    }
    function sync() {
        settlePlaces();
        for (const [id,{host}] of parts) {
            const visible = active && !document.hidden && dock.getPanel(id)?.api.isVisible === true;
            if (visible) host.setScope(ownOf(id) ?? scope);
            host.setVisible(visible);
        }
    }
    /** Where a panel goes that opens beside these ones. Without `panel` it goes to the edge of the whole area. */
    function position(id: string, others: string[]): {panel?: string; side: Side} {
        const place = known.get(id)!.place;
        if (place !== "right") return {panel:sessionPanel.id,side:place === "below" ? "below" : "center"};
        const sibling = others.find(p => p !== id && known.get(p)?.place === "right");
        return sibling ? {panel:sibling,side:"center"} : {side:"right"};
    }
    // Activating attaches the panel again, which would take the focus from a terminal inside.
    function activate(panel: NonNullable<ReturnType<typeof dock.getPanel>>) {
        // Another group covers it.
        if (dock.hasMaximizedGroup() && !panel.api.isMaximized()) dock.exitMaximizedGroup();
        if (dock.activePanel !== panel) rearrange(() => panel.api.setActive());
    }
    function open(id: string, at?: Scope, inactive = false) {
        if (!known.has(id)) return;
        const existing = dock.getPanel(id);
        if (at) setOwn(id,at); else if (!existing && !parts.has(id)) clearOwn(id);
        if (existing) { activate(existing); return settle(); }
        const {panel,side} = narrow ? {panel:sessionPanel.id,side:"center" as const} : position(id,dock.panels.map(p => p.id)), direction = side === "center" ? "within" : side;
        const target: AddPanelPositionOptions | undefined = id === sessionPanel.id ? undefined : panel ? {referencePanel:panel,direction} : {direction:"right"};
        rearrange(() => dock.addPanel({id,component:id,title:known.get(id)!.title,position:target,inactive,
            initialWidth:target?.direction === "right" ? Math.min(460,Math.round(root.clientWidth * .4)) : undefined,
            initialHeight:target?.direction === "below" ? Math.round(root.clientHeight * .4) : undefined}));
        settlePlaces();
        if (!narrow || changing || groupOf(desktop,id)) return;
        const wide = position(id,panelsOf(desktop));
        edited(movePanel(desktop,id,wide.panel && groupOf(desktop,wide.panel) || [],wide.side,.4));
    }
    /** Dockview forgets the shares of a column that it rebuilds for a new or closed neighbour. The size that a group has already makes it note them. */
    function keepShares() { for (const {api,width,height} of dock.groups) api.setSize({width,height}); }
    /** Closes the arrangement, not the panels: unsaved input stays until its panel is opened again. */
    function reset() {
        maximized = undefined;
        if (narrow) edited({tabs:[sessionPanel.id]});
        rebuild(() => { dock.clear(); open(sessionPanel.id); });
    }
    function settle() {
        if (changing || !active) return;
        sync();
        focus(dock.activePanel?.id ?? "");
    }
    function edited(next: LayoutNode) {
        desktop = next;
        arrangement.changed();
    }
    /** Looks for what the user moved, resized, opened or closed on the wide screen. */
    function noticed() {
        if (dock.hasMaximizedGroup()) return;
        const now = screen(), before = seen;
        if (!now || shape(now) === shown) return;
        look(now);
        // Only then Dockview has forgotten them. A small window may hold a group at its smallest size, which is not what the user chose.
        if (!before || !sameStructure(now,before)) keepShares();
        edited(before ? chosenSizes(now,before,desktop) : now);
    }
    /** All groups are there again after one had the whole area. */
    function regained() {
        const now = dock.hasMaximizedGroup() || narrow ? undefined : screen();
        if (now && seen && !sameStructure(now,seen)) noticed(); else if (!narrow) look();
    }
    function look(now = dock.hasMaximizedGroup() ? seen : screen()) { seen = now; shown = shape(now); }
    reset();
    const arrangement = connectArrangement(app,{
        titles,
        // The screen has the exact end of a drag. It differs more if the window is too small for the shares.
        state() { const now = narrow ? undefined : screen(); return now && shape(now) === shape(desktop) ? now : desktop; },
        /** From the server: another window, the code editor or an imported file. Panels that disappear keep unsaved input. */
        apply(next) {
            maximized = undefined;
            desktop = next;
            if (narrow) {
                rebuild(() => {
                    changing = true;
                    try {
                        for (const panel of [...dock.panels]) if (panel.id !== sessionPanel.id && !groupOf(next,panel.id)) dock.removePanel(panel);
                        for (const id of panelsOf(next)) if (!dock.getPanel(id)) open(id,ownOf(id),true);
                    } finally { changing = false; }
                });
                settle();
                return;
            }
            rebuild(() => {
                changing = true;
                try { load(); } catch { dock.clear(); } finally { changing = false; }
                open(sessionPanel.id);
            });
            if (active) dock.layout(root.clientWidth,root.clientHeight);
            look();
            settle();
        },
    });
    look();

    function resize(doSettle = true) {
        if (!active || !root.clientWidth || !root.clientHeight) return;
        const next = root.clientWidth < 680;
        // One group over the whole area hides what changed in it from the arrangement.
        if (!narrow && next && dock.hasMaximizedGroup()) {
            maximized = dock.groups.find(group => group.api.isMaximized())?.activePanel?.id;
            dock.exitMaximizedGroup();
            regained();
        }
        if (!narrow) noticed();
        if (narrow !== next) {
            const ids = dock.panels.map(p => p.id);
            // Dockview does not notice a click in a frame. Where the user types stays in front all the same.
            const typing = [...parts].find(([,{root}]) => root.contains(document.activeElement))?.[0];
            const selected = typing ?? dock.activePanel?.id;
            if (!next && selected) { const front = frontPanel(desktop,selected); if (shape(front) !== shape(desktop)) edited(front); }
            narrow = next;
            rebuild(() => {
                changing = true;
                try {
                    dock.clear();
                    if (!narrow) load();
                    open(sessionPanel.id);
                    for (const id of ids) if (!dock.getPanel(id)) open(id,ownOf(id));
                    if (selected) open(selected,ownOf(selected));
                } finally { changing = false; }
            });
        }
        // Also with the size of before: a panel that Dockview measured while the dock was hidden has none until it is told again.
        dock.layout(root.clientWidth,root.clientHeight,true);
        // A panel at its smallest size takes another share now. That is not a change of the user.
        if (!narrow) look();
        // With room again it has the whole area as before, unless the user went to another group meanwhile.
        const again = narrow || !maximized ? undefined : dock.getPanel(maximized);
        if (!narrow) maximized = undefined;
        if (again && again.group === dock.activePanel?.group && dock.groups.length > 1) {
            ownEnlarge = true;
            try { again.api.maximize(); }
            finally { ownEnlarge = false; }
            const front = again.group.activePanel?.id;
            if (front) parts.get(front)?.host.enlarged(true);
        }
        if (doSettle) settle();
    }
    /** The tab in front stays in sight when the strip gets narrower, also through the count of hidden tabs at its end. */
    const strips = new ResizeObserver(changed => {
        for (const {target} of changed) target.querySelector(".dv-active-tab")?.scrollIntoView({block:"nearest",inline:"nearest"});
    });
    const strip = ({element}: {element: HTMLElement}) => element.querySelector(".dv-tabs-container");
    const follow = (group: {element: HTMLElement}) => { const tabs = strip(group); if (tabs) strips.observe(tabs); };
    dock.groups.forEach(follow);
    dock.onDidAddGroup(follow);
    dock.onDidRemoveGroup(group => { const tabs = strip(group); if (tabs) strips.unobserve(tabs); });
    const observer = new ResizeObserver(() => resize());
    observer.observe(root);
    document.addEventListener("visibilitychange",sync);
    // The others have their size again. That is not a change of the user, but the window may be another one by now.
    // A tab that was opened or closed meanwhile is one.
    dock.onDidMaximizedGroupChange(({isMaximized}) => { if (!isMaximized && !changing && !narrow) requestAnimationFrame(regained); });
    dock.onDidActivePanelChange(() => {
        settle();
        if (!changing && !ownEnlarge && !narrow && dock.activePanel?.api.isMaximized()) {
            parts.get(dock.activePanel.id)?.host.enlarged(true);
        }
    });
    dock.onDidLayoutChange(() => {
        if (changing || !active) return;
        settle();
        if (!narrow) noticed();
    });
    return {
        open(id: string, at?: Scope) { if (at) parts.get(id)?.host.setScope(at,true); open(id,at); },
        reset, restore:arrangement.load,
        /** Plugins come and go while the page is open. */
        setEntries(next: PanelEntry[]) {
            known = list(next);
            for (const panel of dock.panels) {
                const title = known.get(panel.id)?.title;
                if (title === undefined || title === panel.title) continue;
                panel.setTitle(title);
                for (const label of root.querySelectorAll<HTMLElement>(`[data-tab="${CSS.escape(panel.id)}"]`)) {
                    const titleNode = label.querySelector<HTMLElement>(".dv-tab-title");
                    if (titleNode) titleNode.textContent = title;
                    const closeBtn = label.querySelector<HTMLElement>("button.icon");
                    if (closeBtn) closeBtn.ariaLabel = (title || "탭") + " 닫기";
                }
            }
            const had = active && root.contains(document.activeElement) ? document.activeElement : null;
            // Not a change of the user: the place of such a panel stays in the saved arrangement.
            changing = true;
            try { for (const id of new Set([...parts.keys(),...dock.panels.map(panel => panel.id)])) if (!known.has(id)) remove(id); } finally { changing = false; }
            if (!narrow) look();
            settle();
            if (had && !had.isConnected && (!document.activeElement || document.activeElement === document.body || document.activeElement === had)) {
                const front = dock.activePanel && parts.get(dock.activePanel.id)?.root;
                if (front) hold(front);
            }
            arrangement.entries();
        },
        dirty: () => [...parts.values()].some(p => p.host.dirty()),
        /** `front`: the user chose a session, so bring it forward, also when a file covers it. */
        show(next: Scope, front: boolean) {
            const switched = next.project !== scope.project || next.session !== scope.session;
            scope = next;
            const first = !active;
            active = true;
            if (switched) { rearrangeTurn++; closeOverflow(); }
            if (first) resize(false);
            const session = dock.getPanel(sessionPanel.id);
            // Before the panels learn about the choice: the terminal takes the focus last.
            if (front && session) activate(session);
            settle();
        },
        hide() { rearrangeTurn++; closeOverflow(); if (active) { active = false; sync(); } },
    };
}
export type Dock = ReturnType<typeof mountDock>;
