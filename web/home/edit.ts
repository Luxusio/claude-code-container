import { addWidget, updateWidget, type DashboardDocument } from "../../src/dashboard/domain/index.js";
import type { App } from "../app/contract";
import { createGrid, issuesConnected } from "../dashboard/live";
import { askWidget, firstSize } from "../dashboard/widget-form";
import type { Catalog } from "../dashboard/widgets";
import { button, h, iconButton, menu, setButton, type MenuItem } from "../ui";
import { glide } from "../ui/motion";
import "./edit.css";
import { arrangementOf, movedTo, ordered, type Arrangement } from "./order";
import type { HomePart } from "./panel";
import "./icons";

interface Item { id: string; revision: number; builtin: boolean; doc: DashboardDocument }
interface Place { app: App; page: HTMLElement; foot: HTMLElement; parts: HomePart[]; arrange(wanted: Arrangement): void; saved(): Promise<unknown> | undefined }

/** The page itself becomes the editor: every part can be taken, moved and hidden where it stands, and one place adds something.
 *  Resolves when the user has finished. Nothing is saved before that. */
export async function editHome({app,page,foot,parts,arrange,saved}: Place): Promise<void> {
    const [{items,selected},catalog] = await Promise.all([app.request<{items: Item[]; selected: string}>("dashboardList",{kind:"dashboard"}),app.request<Catalog>("dashboardCatalog")]);
    const issues = catalog.widgets.find(w => w.id === "ccc.issues");
    if (issues?.available) issues.available = await issuesConnected(app,new AbortController().signal);
    const chosen = items.find(i => i.id === selected) ?? items[0];
    // The standard widgets repeat what the page shows anyway, so an own page begins without them.
    let doc: DashboardDocument = chosen.builtin ? {...chosen.doc,title:"내 홈",widgets:[]} : chosen.doc;
    const before = JSON.stringify(doc), ids = parts.map(p => p.id);
    const now = () => { const wanted = arrangementOf(doc); return {...wanted,order:ordered(ids,wanted)}; };

    const grid = createGrid(app,{mode:"edit",change:next => change(next),settings:id => void settings(id)});
    const board = parts.find(p => p.id === "board")!, own = h("div",{class:"home-grid"},grid.element,grid.status);
    const live = h("span",{class:"home-said",attrs:{"aria-live":"polite"}});
    const done = button("완료",() => finish(true),{kind:"main",data:{action:"done"}}), cancel = button("취소",() => finish(false),{kind:"quiet"});
    const bar = h("div",{class:"home-bar",attrs:{role:"toolbar","aria-label":"홈 편집"}},h("strong",{},"홈 편집"),live,h("div",{class:"ui-actions"},cancel,done));
    const add = button("추가",undefined,{icon:"plus",data:{action:"add"}}), adding = h("div",{class:"home-add"},add);
    menu(add,additions);

    function change(next: DashboardDocument) {
        doc = next;
        draw();
    }
    const set = (wanted: Partial<Arrangement>) => change({...doc,home:{...doc.home as object | undefined,...now(),...wanted}});
    async function settings(id: string) {
        const entry = doc.widgets.find(w => w.id === id), next = entry && await askWidget(entry,catalog);
        if (next) change(updateWidget(doc,id,next));
    }
    function additions(): MenuItem[] {
        const hidden = now().hidden;
        const back = parts.filter(p => p.id !== "board" && hidden.includes(p.id)).map(({id,title,element}) => ({label:title,run() {
            set({hidden:hidden.filter(h => h !== id)});
            show(element);
        }}));
        return [...back,...catalog.widgets.filter(w => w.available).map(w => ({label:w.title,run() {
            const next = addWidget(doc,w.id,firstSize(w,doc.columns)), made = next.widgets.at(-1)!;
            change({...next,home:{...now(),hidden:hidden.filter(h => h !== "board")}});
            show(own.querySelector<HTMLElement>(`[data-id="${CSS.escape(made.id)}"]`) ?? own);
        }}))];
    }
    function show(element: HTMLElement) {
        element.scrollIntoView({block:"nearest",behavior:"smooth"});
        element.classList.add("home-new");
        element.addEventListener("animationend",() => element.classList.remove("home-new"),{once:true});
    }
    /** The parts that can be seen, from above. */
    const seen = () => now().order.filter(id => !now().hidden.includes(id) && (id !== "board" || doc.widgets.length));
    function step(id: string, by: number) {
        const list = seen(), at = list.indexOf(id), to = list[at + by];
        if (to === undefined) return;
        const {order} = now();
        glide(parts.map(p => p.element),() => set({order:movedTo(order,id,order.indexOf(to))}));
        live.textContent = parts.find(p => p.id === id)!.title + ": " + (at + by + 1) + "번째";
    }
    function follow(event: PointerEvent, {id,element}: HomePart) {
        if (event.button || (event.target as Element).closest("button:not(.home-grip)")) return;
        event.preventDefault();
        const handle = event.currentTarget as HTMLElement, start = doc, end = new AbortController(), {signal} = end;
        let from = event.clientY - element.getBoundingClientRect().top;
        handle.setPointerCapture(event.pointerId);
        element.classList.add("home-moving");
        const stop = () => {
            end.abort();
            element.classList.remove("home-moving");
            glide([element],() => { element.style.translate = ""; });
        };
        handle.addEventListener("pointermove",e => {
            element.style.translate = "";
            let top = element.getBoundingClientRect().top;
            const list = seen(), at = list.indexOf(id), box = (i: number) => parts.find(p => p.id === list[i])?.element.getBoundingClientRect();
            const above = box(at - 1), below = box(at + 1);
            const to = above && e.clientY < above.top + above.height / 2 ? -1 : below && e.clientY > below.top + below.height / 2 ? 1 : 0;
            if (to) {
                const {order} = now();
                glide(parts.map(p => p.element),() => set({order:movedTo(order,id,order.indexOf(list[at + to]))}),element);
                top = element.getBoundingClientRect().top;
            }
            from = Math.min(from,element.offsetHeight);
            element.style.translate = `0 ${e.clientY - from - top}px`;
        },{signal});
        handle.addEventListener("pointerup",stop,{signal});
        const back = () => { stop(); change(start); };
        handle.addEventListener("pointercancel",back,{signal});
        window.addEventListener("keydown",e => { if (e.key === "Escape") { e.preventDefault(); back(); } },{signal});
    }
    const tools = new Map(parts.map(part => {
        const {id,title} = part, up = iconButton("up",title + " 위로",() => step(id,-1)), down = iconButton("down",title + " 아래로",() => step(id,1));
        const hide = button("숨기기",() => {
            glide(parts.map(p => p.element),() => set({hidden:[...now().hidden,id]}));
            live.textContent = title + " 숨김. 추가에서 다시 넣을 수 있습니다.";
        },{kind:"quiet",icon:"hide",data:{hide:id}});
        const head = h("div",{class:"home-tools"},h("span",{class:"home-grip",attrs:{"aria-hidden":"true"}},iconButton("grip","끌어서 옮기기",() => undefined)),h("b",{},title),up,down,hide);
        head.addEventListener("pointerdown",event => follow(event,part));
        return [id,{head,up,down}] as const;
    }));
    function draw() {
        const wanted = now(), list = seen();
        arrange({...wanted,hidden:[...wanted.hidden,...(doc.widgets.length ? [] : ["board"])]});
        for (const [id,{up,down}] of tools) {
            setButton(up,{blocked:list[0] === id ? "맨 위입니다." : ""});
            setButton(down,{blocked:list.at(-1) === id ? "맨 아래입니다." : ""});
        }
        grid.draw(doc,catalog);
        page.dataset.changed = String(JSON.stringify(doc) !== before);
    }
    let ended!: () => void;
    const end = new Promise<void>(resolve => { ended = resolve; });
    async function finish(keep: boolean) {
        if (keep && page.dataset.changed === "true") try {
            const of = {kind:"dashboard",id:doc.id};
            await app.change({about:"홈",done:() => "저장했습니다.",async run(send) {
                await send("dashboardSave",{...of,base:chosen.revision,doc});
                await send("dashboardSelect",of);
            }});
            // The parts are read again before the editor goes, so the page never shows the state before.
            await saved();
        } catch (error) { return app.failed(error); }
        for (const {id,element} of parts) {
            for (const child of element.children) (child as HTMLElement).inert = false;
            tools.get(id)!.head.remove();
        }
        own.remove();
        grid.dispose();
        bar.remove();
        adding.remove();
        page.classList.remove("home-editing");
        delete page.dataset.changed;
        foot.querySelector("button")?.focus();
        ended();
    }
    for (const {id,element} of parts) {
        for (const child of element.children) (child as HTMLElement).inert = true;
        element.prepend(tools.get(id)!.head);
    }
    board.element.append(own);
    page.prepend(bar);
    foot.after(adding);
    page.classList.add("home-editing");
    draw();
    bar.scrollIntoView({block:"nearest"});
    done.focus({preventScroll:true});
    return end;
}
