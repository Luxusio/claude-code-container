import { adopt, fromDock, sameDocument, toDock, type DockState, type LayoutDocument } from "../../src/dashboard/domain/index.js";
import type { App } from "../app/contract";

/** The part of the dock this module needs. */
export interface DockPort {
    /** Titles of the panels that exist here, by ID. */
    titles(): ReadonlyMap<string,string>;
    state(): DockState;
    /** Shows an arrangement without reporting it as a change of the user. */
    apply(state: DockState): void;
    size(): {width: number; height: number};
}
interface Item { id: string; revision: number; doc: LayoutDocument }

/** Connects the dock with the saved layouts, so dragging a tab and editing the code change the same document. */
export function connectArrangement(app: App, dock: DockPort) {
    let current: Item | undefined, timer = 0, running: Promise<void> | undefined, again = false;
    async function load() {
        const {items,selected} = await app.request<{items: Item[]; selected: string}>("dashboardList",{kind:"layout"});
        const next = items.find(i => i.id === selected) ?? items[0], known = current;
        if (timer || again) return; // the user is just changing it. Saving tells whether both changed.
        current = next;
        if (known?.id === next.id && sameDocument(known.doc.root,next.doc.root)) return;
        const {width,height} = dock.size(), state = toDock(next.doc.root,dock.titles(),width,height);
        if (state) dock.apply(state);
    }
    async function write() {
        do {
            again = false;
            const root = fromDock(dock.state()), base = current;
            if (!root || !base) return;
            const titles = dock.titles(), doc = {...base.doc,root:adopt(base.doc.root,root,id => titles.has(id))};
            if (sameDocument(doc,base.doc)) continue;
            try { current = {id:base.id,doc,revision:(await app.request<{revision: number}>("dashboardSave",{kind:"layout",id:base.id,base:base.revision,doc})).revision}; }
            catch (error) {
                if ((error as {code?: string}).code !== "changed") throw error;
                current = undefined;
                again = false;
                await load();
                app.say("다른 창에서 화면 배치를 먼저 바꿔서 그 배치를 불러왔습니다.");
            }
        } while (again);
    }
    const failed = () => app.say("화면 배치를 저장하지 못했습니다. 다음에 배치를 바꿀 때 다시 저장합니다.","error");
    const unwatch = app.onEvents(["dashboard.changed"],(events,gap) => { if (gap || events.some(e => e.data?.kind === "layout" && !(e.data.id === current?.id && e.data.revision === current?.revision))) void load().catch(() => {}); });
    return {
        load,
        /** The user moved, resized, opened or closed something. */
        changed() {
            clearTimeout(timer);
            timer = window.setTimeout(() => {
                timer = 0;
                if (running) { again = true; return; }
                running = write().catch(failed).finally(() => { running = undefined; });
            },600);
        },
        dispose() { clearTimeout(timer); unwatch(); },
    };
}
