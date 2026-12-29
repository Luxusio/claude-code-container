import { updateWidget, type DashboardDocument } from "../../src/dashboard/domain/index.js";
import type { App } from "../app/contract";
import { askWidget } from "../dashboard/widget-form";
import { askWhose, theirsOf } from "../dashboard/conflict";
import type { Catalog } from "../dashboard/widgets";
import { button, h, iconButton, bare, restFocus } from "../ui";
import { glide } from "../ui/motion";
import { homes as shared, type Home } from "./homes";
import { movedTo, withoutTile, withTiles, type Size } from "./order";
import { changeHome } from "./setup";
import type { Shown } from "./tiles";

interface Place { app: App; page: HTMLElement; board: HTMLElement; chosen: Home; catalog: Catalog; tiles(): Shown[]; doc(): DashboardDocument; change(next: DashboardDocument): void }
const names: Record<Size,string> = {small:"작게",medium:"보통",large:"크게"};

/** The board itself becomes the editor: a tile can be taken, moved, made larger and put away where it stands.
 *  Resolves when the user has finished. Nothing is saved before that. */
export async function editTiles({app,page,board,chosen,catalog,tiles,doc,change}: Place): Promise<void> {
    const homes = shared(), before = JSON.stringify(doc()), covers = new Map<HTMLElement,HTMLElement>();
    /** Where the user began. The focus goes back there with the editor. */
    const began = document.activeElement;
    const heading = h("strong",{},"홈 편집"), live = h("span",{class:"tiles-said",attrs:{"aria-live":"polite"}}), done = button("완료",() => finish(true),{kind:"main",data:{action:"done"}});
    const bar = h("div",{class:"tiles-bar",attrs:{role:"toolbar","aria-label":"홈 편집"}},heading,live,h("div",{class:"ui-actions"},
        !chosen.builtin && button("삭제",() => remove(),{kind:"quiet",data:{action:"remove"}}),button("홈 설정",() => setup(),{kind:"quiet",data:{action:"setup"}}),
        button("취소",() => finish(false),{kind:"quiet"}),done));
    const seen = new MutationObserver(() => draw());

    const listed = () => tiles().map(({id,size}) => ({id,size}));
    function set(next: DashboardDocument, except?: HTMLElement) {
        glide(tiles().map(t => t.element),() => change(next),except);
        draw();
    }
    function moveTo(tile: Shown, index: number, except?: HTMLElement) {
        const list = listed(), order = movedTo(list.map(t => t.id),tile.id,index);
        if (order[list.findIndex(t => t.id === tile.id)] === tile.id) return;
        set(withTiles(doc(),order.map(id => list.find(t => t.id === id)!)),except);
        live.textContent = tile.title + ": " + (order.indexOf(tile.id) + 1) + "번째";
    }
    function follow(event: PointerEvent, tile: Shown, cover: HTMLElement) {
        if (event.button || (event.target as Element).closest("button")) return;
        event.preventDefault();
        cover.focus({preventScroll:true});
        const {element} = tile, start = doc(), end = new AbortController(), {signal} = end, first = element.getBoundingClientRect();
        const x = event.clientX - first.left, y = event.clientY - first.top;
        /** The tile that was passed last. It moves away under the pointer, and is not passed again before the pointer has left it. */
        let passed: HTMLElement | undefined;
        cover.setPointerCapture(event.pointerId);
        element.classList.add("tile-moving");
        const stop = () => { end.abort(); element.classList.remove("tile-moving"); glide([element],() => { element.style.translate = ""; }); };
        cover.addEventListener("pointermove",e => {
            const inside = (other: Shown) => { const r = other.element.getBoundingClientRect(); return e.clientX > r.left && e.clientX < r.right && e.clientY > r.top && e.clientY < r.bottom; };
            const over = tiles().findIndex(other => other.element !== element && inside(other)), hit = tiles()[over]?.element;
            element.style.translate = "";
            if (hit && hit !== passed) moveTo(tile,over,element);
            passed = hit;
            const now = element.getBoundingClientRect();
            element.style.translate = `${e.clientX - x - now.left}px ${e.clientY - y - now.top}px`;
        },{signal});
        const back = () => { stop(); set(start); };
        cover.addEventListener("pointerup",stop,{signal});
        cover.addEventListener("pointercancel",back,{signal});
        window.addEventListener("keydown",e => { if (e.key === "Escape") { e.preventDefault(); back(); } },{signal});
    }
    async function settings(tile: Shown) {
        const next = tile.entry && await askWidget(tile.entry,catalog,chosen.id);
        if (!next) return;
        set(updateWidget(doc(),tile.entry!.id,next));
        // The tile was made anew, and its button with it.
        covers.get(tiles().find(t => t.id === tile.id)!.element)?.querySelector<HTMLElement>("[data-settings]")?.focus();
    }
    /** Lies on the tile, so nothing in it is pressed while the user arranges. */
    function coverOf(tile: Shown) {
        const {id,title,kind,element} = tile;
        const sizes = h("div",{class:"tile-sizes",attrs:{role:"group","aria-label":title + " 크기"}},...(kind.sizes.length < 2 ? [] : kind.sizes).map(size => {
            const made = bare({tip:names[size],ariaLabel:names[size],data:{resize:size},onclick() {
                set(withTiles(doc(),listed().map(t => t.id === id ? {id,size} : t)));
                live.textContent = title + ": " + names[size];
            }},h("i"));
            return made;
        }));
        const away = iconButton("minus",title + " 빼기",() => {
            const list = tiles(), next = list[list.findIndex(t => t.id === id) + 1] ?? list[0];
            set(withoutTile(doc(),listed(),id));
            live.textContent = title + " 뺌. 오른쪽 위 추가에서 다시 넣을 수 있습니다.";
            restFocus(covers.get(next?.element) ?? heading);
        },{data:{hide:id}});
        const cover = h("div",{class:"tile-cover",tabIndex:0,attrs:{role:"group","aria-label":title + ", 화살표로 옮기기"},onkeydown(event) {
            const by = event.target !== cover ? 0 : ({ArrowLeft:-1,ArrowUp:-1,ArrowRight:1,ArrowDown:1} as Record<string,number>)[event.key] ?? 0;
            if (!by) return;
            event.preventDefault();
            moveTo(tile,Math.max(0,tiles().findIndex(t => t.id === id) + by));
            cover.focus();
        }},away,tile.entry && tile.entry.type !== "ccc.issues" && tile.entry.type !== "ccc.app" && iconButton("edit",title + " 설정",() => settings(tile),{data:{settings:""}}),sizes);
        cover.addEventListener("pointerdown",event => follow(event,tile,cover));
        element.append(cover);
        return cover;
    }
    function draw() {
        const list = tiles();
        for (const tile of list) {
            if (!covers.has(tile.element)) covers.set(tile.element,coverOf(tile));
            for (const child of tile.element.children) if (!child.classList.contains("tile-cover")) (child as HTMLElement).inert = true;
            for (const b of covers.get(tile.element)!.querySelectorAll<HTMLElement>("[data-resize]")) b.setAttribute("aria-pressed",String(b.dataset.resize === tile.size));
        }
        for (const element of covers.keys()) if (!list.some(t => t.element === element)) covers.delete(element);
        page.dataset.changed = String(JSON.stringify(doc()) !== before);
    }
    async function setup() {
        try { const next = await changeHome(app,doc()); if (next) set(next); } catch (error) { app.failed(error); }
    }
    async function remove() {
        const name = chosen.doc.title ?? chosen.id;
        if (!await app.confirm({title:"홈을 삭제할까요?",text:"‘" + name + "’의 배치와 위젯 설정을 삭제합니다. 프로젝트, 세션, 작업, 자동화는 그대로 있습니다. 되돌릴 수 없습니다.",action:"삭제",danger:true})) return;
        try {
            await app.change({about:"홈 ‘" + name + "’",done:() => "삭제했습니다.",run:send => homes.remove(send,chosen)});
            await finish(false);
        } catch (error) { app.failed(error); }
    }
    let ended!: () => void;
    const end = new Promise<void>(resolve => { ended = resolve; });
    /** `base`: what the arrangement goes on top of. */
    async function finish(keep: boolean, base = chosen.revision): Promise<void> {
        if (keep && page.dataset.changed === "true") try {
            const of = {kind:"dashboard",id:doc().id};
            await app.change({about:"홈",done:() => "저장했습니다.",async run(send) {
                await send("dashboardSave",{...of,base,doc:doc()});
                if (chosen.builtin) await send("dashboardSelect",of);
            }});
            await homes.load();
            homes.use(of.id);
        } catch (error) {
            const theirs = theirsOf(error);
            if (!theirs) return app.failed(error);
            const choice = await askWhose(theirs,true);
            if (choice === "mine") return finish(true,theirs.revision ?? 0);
            if (!choice) return;
            await homes.load().catch(app.failed);
        }
        seen.disconnect();
        const inside = page.contains(document.activeElement);
        for (const [element,cover] of covers) { cover.remove(); for (const child of element.children) (child as HTMLElement).inert = false; }
        bar.remove();
        page.classList.remove("tiles-editing");
        delete page.dataset.changed;
        if (inside && began instanceof HTMLElement) restFocus(began.isConnected ? began : page);
        ended();
    }
    page.prepend(bar);
    page.classList.add("tiles-editing");
    draw();
    // A tile that was added gets its handles as well.
    seen.observe(board,{childList:true});
    done.focus({preventScroll:true});
    return end;
}
