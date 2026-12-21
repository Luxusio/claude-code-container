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
    let current: Item | undefined, timer = 0, running: Promise<void> | undefined, again = false, missed = false, gone = false;
    async function latest(): Promise<Item> {
        const {items,selected} = await app.request<{items: Item[]; selected: string}>("dashboardList",{kind:"layout"});
        return items.find(i => i.id === selected) ?? items[0];
    }
    function show(next: Item) {
        const known = current;
        if (gone) return;
        current = next;
        if (known?.id === next.id && sameDocument(known.doc.root,next.doc.root)) return;
        const {width,height} = dock.size(), state = toDock(next.doc.root,dock.titles(),width,height);
        if (state) dock.apply(state);
    }
    async function load() {
        const next = await latest();
        // The user is just changing it. Saving tells whether both changed, and afterwards this is looked at again.
        if (current && (timer || running)) missed = true; else show(next);
    }
    async function write() {
        do {
            again = false;
            const root = fromDock(dock.state()), base = current;
            if (!root) return;
            if (!base) {
                // It could not be read before. Saving now would replace an arrangement that nobody has seen.
                show(await latest());
                app.say("저장된 화면 배치를 이제 불러왔습니다. 방금 바꾼 배치는 저장하지 않았습니다.");
                return;
            }
            const titles = dock.titles(), doc = {...base.doc,root:adopt(base.doc.root,root,id => titles.has(id))};
            if (sameDocument(doc,base.doc)) continue;
            try { current = {id:base.id,doc,revision:(await app.request<{revision: number}>("dashboardSave",{kind:"layout",id:base.id,base:base.revision,doc})).revision}; }
            catch (error) {
                if ((error as {code?: string}).code !== "changed") throw error;
                // Until the new state is known the old one stays, so the next change asks again instead of being lost.
                const next = await latest();
                if (next.id === base.id && sameDocument(next.doc.root,base.doc.root)) {
                    // Only something else changed there, such as the name. The arrangement of the user goes on top of it.
                    current = next;
                    again = true;
                    continue;
                }
                show(next);
                again = false;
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
                running = write().catch(failed).finally(() => {
                    running = undefined;
                    if (missed && !timer && !gone) { missed = false; void load().catch(() => {}); }
                });
            },600);
        },
        dispose() { gone = true; clearTimeout(timer); unwatch(); },
    };
}
