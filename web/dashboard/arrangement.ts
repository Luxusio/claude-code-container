import { adopt, panelsOf, sameDocument, type LayoutDocument, type LayoutNode } from "../../src/dashboard/domain/index.js";
import { mayBeDone } from "../app/change";
import { RequestError, type App, type ServerEvent } from "../app/contract";

/** The part of the dock this module needs. */
export interface DockPort {
    /** Titles of the panels that exist here, by ID. */
    titles(): ReadonlyMap<string,string>;
    state(): LayoutNode | undefined;
    /** Shows an arrangement without reporting it as a change of the user. It may name panels that do not exist here. */
    apply(root: LayoutNode): void;
}
interface Item { id: string; revision: number; doc: LayoutDocument }

/** Connects the dock with the saved layouts, so dragging a tab and editing the code change the same document. */
export function connectArrangement(app: App, dock: DockPort) {
    let current: Item | undefined, timer = 0, running: Promise<void> | undefined, again = false, missed = false, gone = false, loadSeq = 0;
    const pendingSent: LayoutNode[] = [];
    /** A change that was not sent, because there was no connection. */
    let waiting = false;
    /** Panels of the saved arrangement that the screen could not show, because their plugin was off or not known yet. */
    let absent = new Set<string>();
    const away = () => panelsOf(current!.doc.root).filter(id => !dock.titles().has(id));
    async function latest(): Promise<Item> {
        const {items,selected} = await app.request<{items: Item[]; selected: string}>("dashboardList",{kind:"layout"});
        return items.find(i => i.id === selected) ?? items[0];
    }
    function show(next: Item) {
        const known = current;
        if (gone) return;
        loadSeq++;
        waiting = false;
        pendingSent.length = 0;
        current = next;
        const titles = dock.titles();
        if (known?.id === next.id && sameDocument(known.doc.root,next.doc.root) && ![...absent].some(id => titles.has(id))) return;
        absent = new Set(away());
        if (panelsOf(next.doc.root).some(id => titles.has(id))) dock.apply(next.doc.root);
    }
    async function load() {
        if (gone) return;
        if (current && (timer || running)) { missed = true; return; }
        const seq = ++loadSeq;
        const next = await latest();
        if (gone || seq !== loadSeq) return;
        // The user is just changing it. Saving tells whether both changed, and afterwards this is looked at again.
        if (current && (timer || running)) missed = true; else show(next);
    }
    async function reconcile(base: Item, doc: LayoutDocument) {
        const next = await latest();
        if (gone) return;
        if (next.id === base.id && sameDocument(next.doc.root,doc.root)) {
            pendingSent.length = 0;
            loadSeq++;
            current = next;
            return;
        }
        if (next.id === base.id && (sameDocument(next.doc.root,base.doc.root) || pendingSent.some(s => sameDocument(next.doc.root,s)))) {
            // Only something else changed there (such as the name), or an earlier uncertain save landed. The arrangement of the user goes on top of it.
            pendingSent.length = 0;
            loadSeq++;
            current = next;
            again = true;
            return;
        }
        show(next);
        again = false;
        app.say("다른 창에서 화면 배치를 먼저 바꿔서 그 배치를 불러왔습니다.");
    }
    async function write() {
        do {
            again = false;
            const root = dock.state(), base = current;
            if (!root) return;
            if (!base) {
                // It could not be read before. Saving now would replace an arrangement that nobody has seen.
                const seq = ++loadSeq;
                const next = await latest();
                if (gone || seq !== loadSeq) return;
                show(next);
                app.say("저장된 화면 배치를 이제 불러왔습니다. 방금 바꾼 배치는 저장하지 않았습니다.");
                return;
            }
            // A panel that is back but not on the screen yet was not closed by the user.
            const titles = dock.titles(), doc = {...base.doc,root:adopt(base.doc.root,root,id => titles.has(id) && !absent.has(id))};
            if (sameDocument(doc,base.doc)) {
                if (!pendingSent.length || gone) continue;
                await reconcile(base,doc);
                continue;
            }
            try {
                const params = {kind:"layout",id:base.id,base:base.revision,doc};
                const {value:{revision}} = await app.change({about:"화면 배치",done:() => undefined,
                    run:send => send<{revision: number}>("dashboardSave",params)});
                pendingSent.length = 0;
                loadSeq++;
                current = {id:base.id,doc,revision};
            } catch (error) {
                if ((error as {code?: string}).code !== "changed") {
                    if (mayBeDone(error) && !pendingSent.some(s => sameDocument(s,doc.root))) pendingSent.push(doc.root);
                    throw error;
                }
                // Until the new state is known the old one stays, so the next change asks again instead of being lost.
                if (gone) return;
                await reconcile(base,doc);
            }
        } while (again && !gone);
    }
    /** The user did not ask for a save, so the text names what could not be saved. */
    function failed(error: unknown) {
        if (gone) return;
        // Nothing was sent and the page says already that the server is away. It is saved when the server is back.
        if (error instanceof RequestError && error.code === "offline") {
            waiting = true;
            return;
        }
        const open = error instanceof RequestError && (error.kind === "unsure" || error.uncertain);
        const what = open ? "화면 배치가 저장됐는지 확인하지 못했습니다." : "화면 배치를 저장하지 못했습니다.";
        app.failed(error,{again:save,check:load,about:what + " 다음에 배치를 바꿀 때 다시 저장합니다."});
    }
    function save() {
        if (gone) return;
        clearTimeout(timer);
        timer = 0;
        waiting = false;
        if (running) { again = true; return; }
        running = write().catch(failed).finally(() => {
            running = undefined;
            if (missed && !timer && !gone) { missed = false; void load().catch(() => { missed = true; }); }
        });
    }
    // A reload ends the page before the delay is over.
    const leave = () => { if (timer) save(); };
    window.addEventListener("pagehide",leave);
    const foreign = ({data}: ServerEvent) => data?.kind === "layout" && !(data.id === current?.id && data.revision === current?.revision);
    const unwatch = app.onEvents(["dashboard.changed"],(events,gap) => {
        if (!gap && !events.some(foreign)) return;
        if (waiting) {
            // Saving tells whether somebody else changed it too. What else was missed is read afterwards.
            missed = true;
            save();
        } else void load().catch(() => { missed = true; });
    });
    return {
        load,
        /** The user moved, resized, opened or closed something. */
        changed() {
            if (gone) return;
            clearTimeout(timer);
            timer = window.setTimeout(save,600);
        },
        /** Plugins came or went. A panel that is back takes its former place. */
        entries() {
            if (gone || !current) return;
            for (const id of away()) absent.add(id);
            const titles = dock.titles();
            if (![...absent].some(id => titles.has(id))) return;
            if (timer || running || waiting || pendingSent.length) missed = true; else show(current);
        },
        dispose() { gone = true; clearTimeout(timer); timer = 0; window.removeEventListener("pagehide",leave); unwatch(); },
    };
}
