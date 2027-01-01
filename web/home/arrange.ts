import { sameDocument, type DashboardDocument } from "../../src/dashboard/domain/index.js";
import { mayBeDone } from "../app/change";
import { RequestError, type App } from "../app/contract";
import { applyWidgetChange, askWidget } from "../dashboard/widget-form";
import { askWhose, theirsOf } from "../dashboard/conflict";
import type { Catalog } from "../dashboard/widgets";
import { button, h, iconButton, bare, restFocus, setButton } from "../ui";
import { glide } from "../ui/motion";
import { homes as shared, type Home } from "./homes";
import { movedTo, withoutTile, withTiles, type Size } from "./order";
import { applyHome, changeHome } from "./setup";
import type { Shown } from "./tiles";

interface Place { app: App; page: HTMLElement; board: HTMLElement; chosen: Home; catalog(): Catalog; signal?: AbortSignal; tiles(): Shown[]; doc(): DashboardDocument; change(next: DashboardDocument): void }
const names: Record<Size,string> = {small:"작게",medium:"보통",large:"크게"};

/** The board itself becomes the editor: a tile can be taken, moved, made larger and put away where it stands.
 *  Resolves when the user has finished. Nothing is saved before that. */
export async function editTiles({app,page,board,chosen,catalog,signal:outer,tiles,doc,change}: Place): Promise<void> {
    const homes = shared(), covers = new Map<HTMLElement,HTMLElement>(), ending = new AbortController();
    if (outer?.aborted) ending.abort();
    let before = JSON.stringify(doc()), savedBase = chosen.revision, isBuiltin = chosen.builtin, needSelect = false;
    const pendingSent: DashboardDocument[] = [];
    /** Where the user began. The focus goes back there with the editor. */
    const began = document.activeElement;
    let busy = false, closed = false, activeDrag: (() => void) | undefined;
    const heading = h("strong",{},"홈 편집"), live = h("span",{class:"tiles-said",attrs:{"aria-live":"polite"}});
    const done = button("완료",() => finish(true),{kind:"main",data:{action:"done"}});
    const cancel = button("취소",() => finish(false),{kind:"quiet"});
    const setupButton = button("홈 설정",() => setup(),{kind:"quiet",data:{action:"setup"}});
    const removeButton = !chosen.builtin ? button("삭제",() => remove(),{kind:"quiet",data:{action:"remove"}}) : undefined;
    const barButtons = [done,cancel,setupButton,...(removeButton ? [removeButton] : [])];
    const setBusy = (on: boolean) => { busy = on; for (const b of barButtons) setButton(b,{busy:on}); };
    const bar = h("div",{class:"tiles-bar",attrs:{role:"toolbar","aria-label":"홈 편집"}},heading,live,h("div",{class:"ui-actions"},
        removeButton,setupButton,cancel,done));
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
        activeDrag?.();
        const {element} = tile, start = doc(), end = new AbortController(), {signal} = end, first = element.getBoundingClientRect();
        const x = event.clientX - first.left, y = event.clientY - first.top;
        /** The tile that was passed last. It moves away under the pointer, and is not passed again before the pointer has left it. */
        let passed: HTMLElement | undefined, reordering = false;
        cover.setPointerCapture(event.pointerId);
        element.classList.add("tile-moving");
        const stop = () => {
            if (activeDrag === stop) activeDrag = undefined;
            end.abort();
            if (cover.hasPointerCapture?.(event.pointerId)) cover.releasePointerCapture(event.pointerId);
            element.classList.remove("tile-moving");
            glide([element],() => { element.style.translate = ""; });
        };
        activeDrag = stop;
        const back = () => { stop(); set(start); };
        cover.addEventListener("pointermove",e => {
            if (e.pointerId !== event.pointerId) return;
            const inside = (other: Shown) => { const r = other.element.getBoundingClientRect(); return e.clientX > r.left && e.clientX < r.right && e.clientY > r.top && e.clientY < r.bottom; };
            const over = tiles().findIndex(other => other.element !== element && inside(other)), hit = tiles()[over]?.element;
            element.style.translate = "";
            if (hit && hit !== passed) {
                reordering = true;
                try { moveTo(tile,over,element); }
                finally { reordering = false; }
                if (!cover.hasPointerCapture?.(event.pointerId)) {
                    try { cover.setPointerCapture(event.pointerId); }
                    catch { back(); return; }
                }
            }
            passed = hit;
            const now = element.getBoundingClientRect();
            element.style.translate = `${e.clientX - x - now.left}px ${e.clientY - y - now.top}px`;
        },{signal});
        cover.addEventListener("pointerup",e => { if (e.pointerId === event.pointerId) stop(); },{signal});
        cover.addEventListener("pointercancel",e => { if (e.pointerId === event.pointerId) back(); },{signal});
        cover.addEventListener("lostpointercapture",e => {
            if (e.pointerId !== event.pointerId || reordering || cover.hasPointerCapture?.(event.pointerId)) return;
            back();
        },{signal});
        window.addEventListener("keydown",e => { if (e.key === "Escape") { e.preventDefault(); back(); } },{signal});
    }
    async function settings(tile: Shown) {
        if (busy || closed) return;
        const next = tile.entry && await askWidget(tile.entry,catalog(),chosen.id,{inHome:true,signal:ending.signal});
        if (!next || closed) return;
        set(applyWidgetChange(doc(),tile.entry!.id,next));
        // The tile was made anew, and its button with it.
        const found = tiles().find(t => t.id === tile.id);
        if (found) covers.get(found.element)?.querySelector<HTMLElement>("[data-settings]")?.focus();
    }
    /** Lies on the tile, so nothing in it is pressed while the user arranges. */
    function coverOf(tile: Shown) {
        const {id,title,kind,element} = tile;
        const sizes = h("div",{class:"tile-sizes",attrs:{role:"group","aria-label":title + " 크기"}},...(kind.sizes.length < 2 ? [] : kind.sizes).map(size => {
            const made = bare({tip:names[size],ariaLabel:names[size],data:{resize:size,key:"resize:" + size},onclick() {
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
        },{data:{hide:id,key:"hide:" + id}});
        const cover = h("div",{class:"tile-cover",tabIndex:0,data:{key:"cover"},attrs:{role:"group","aria-label":title + ", 화살표로 옮기기"},onkeydown(event) {
            if (event.target !== cover || event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.keyCode === 229) return;
            const by = ({ArrowLeft:-1,ArrowUp:-1,ArrowRight:1,ArrowDown:1} as Record<string,number>)[event.key] ?? 0;
            if (!by) return;
            event.preventDefault();
            moveTo(tile,Math.max(0,tiles().findIndex(t => t.id === id) + by));
            cover.focus();
        }},away,tile.entry && tile.entry.type !== "ccc.issues" && tile.entry.type !== "ccc.app" && iconButton("edit",title + " 설정",() => settings(tile),{data:{settings:"",key:"settings"}}),sizes);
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
        page.dataset.changed = String(JSON.stringify(doc()) !== before || needSelect);
    }
    async function setup() {
        if (busy || closed) return;
        setBusy(true);
        try { const next = await changeHome(app,doc(),ending.signal); if (next && !closed) set(applyHome(doc(),next)); }
        catch (error) { if (!closed) app.failed(error); }
        finally { if (!closed) setBusy(false); }
    }
    async function remove() {
        if (busy || closed) return;
        setBusy(true);
        try {
            const name = chosen.doc.title ?? chosen.id;
            if (!await app.confirm({title:"홈을 삭제할까요?",text:"‘" + name + "’의 배치와 위젯 설정을 삭제합니다. 프로젝트, 세션, 작업, 자동화는 그대로 있습니다. 되돌릴 수 없습니다.",action:"삭제",danger:true,signal:ending.signal}) || closed) return;
            const {value:listed} = await app.change({about:"홈 ‘" + name + "’",done:ok => ok ? "삭제했습니다." : "삭제했지만 목록을 새로 읽지 못했습니다. 잠시 뒤 다시 확인하세요.",run:send => homes.remove(send,{id:chosen.id,revision:savedBase})});
            if (closed) return;
            teardown();
            if (!listed) app.failed(new RequestError("not-readable","삭제했지만 목록을 새로 읽지 못했습니다. 잠시 뒤 목록을 확인하세요.",undefined,{kind:"outside"}),{again:() => homes.load()});
        } catch (error) { if (!closed) app.failed(error); }
        finally { if (!closed) setBusy(false); }
    }
    let ended!: () => void;
    const end = new Promise<void>(resolve => { ended = resolve; });
    function teardown() {
        if (closed) return;
        closed = true;
        outer?.removeEventListener("abort",teardown);
        ending.abort();
        activeDrag?.();
        seen.disconnect();
        const inside = page.contains(document.activeElement);
        for (const [element,cover] of covers) { cover.remove(); for (const child of element.children) (child as HTMLElement).inert = false; }
        bar.remove();
        page.classList.remove("tiles-editing");
        delete page.dataset.changed;
        if (inside && !outer?.aborted) restFocus(began instanceof HTMLElement && began !== document.body && began !== document.documentElement && began.isConnected && began.checkVisibility() ? began : page);
        ended();
    }
    outer?.addEventListener("abort",teardown,{once:true});
    /** `base`: what the arrangement goes on top of. */
    async function finish(keep: boolean, base = savedBase): Promise<void> {
        if (busy || closed) return;
        setBusy(true);
        try {
            let currentBase = base;
            while (keep && page.dataset.changed === "true") {
                const sent = doc(), sentJson = JSON.stringify(sent), of = {kind:"dashboard",id:sent.id};
                if (sentJson === before && needSelect) {
                    let selectListError: unknown;
                    try {
                        await app.change({
                            about:"홈",
                            done:() => selectListError ? "저장했지만 목록을 새로 읽지 못했습니다. 잠시 뒤 다시 확인하세요." : "저장했습니다.",
                            async run(send) {
                                await send("dashboardSelect",of);
                                isBuiltin = false;
                                needSelect = false;
                                try { await homes.load(undefined,send); homes.use(of.id); }
                                catch (e) { selectListError = e; }
                            },
                        });
                    } catch (e) { if (!closed) app.failed(e); return; }
                    if (closed) return;
                    draw();
                    if (selectListError) app.failed(new RequestError("not-readable","저장했지만 목록을 새로 읽지 못했습니다. 잠시 뒤 목록을 확인하세요.",undefined,{kind:"outside"}),{again:() => homes.load()});
                    if (JSON.stringify(doc()) !== before) {
                        app.say("저장했습니다. 저장하는 동안 바꾼 내용은 아직 저장하지 않았습니다.");
                        return;
                    }
                    break;
                }
                let listError: unknown, saveDone = false;
                try {
                    await app.change({
                        about:"홈",
                        done:() => listError ? "저장했지만 목록을 새로 읽지 못했습니다. 잠시 뒤 다시 확인하세요." : "저장했습니다.",
                        async run(send) {
                            const res = await send<{revision?: number}>("dashboardSave",{...of,base:currentBase,doc:sent});
                            saveDone = true;
                            pendingSent.length = 0;
                            const nextRev = typeof res?.revision === "number" ? res.revision : currentBase + 1;
                            savedBase = currentBase = nextRev;
                            homes.kept(sent,nextRev);
                            before = sentJson;
                            if (isBuiltin) {
                                needSelect = true;
                                await send("dashboardSelect",of);
                                isBuiltin = false;
                                needSelect = false;
                            }
                            try { await homes.load(undefined,send); homes.use(of.id); }
                            catch (error) { listError = error; }
                        },
                    });
                } catch (error) {
                    if (closed) return;
                    if (!saveDone && mayBeDone(error)) pendingSent.push(sent);
                    const theirs = theirsOf(error);
                    if (!theirs) { draw(); app.failed(error); return; }
                    const matched = theirs.doc && typeof theirs.revision === "number" && theirs.revision > 0
                        ? pendingSent.find(s => sameDocument(s,theirs.doc))
                        : undefined;
                    if (matched) {
                        savedBase = currentBase = theirs.revision!;
                        before = JSON.stringify(sameDocument(doc(),matched) ? doc() : matched);
                        homes.kept(matched,theirs.revision!);
                        pendingSent.length = 0;
                        if (isBuiltin) needSelect = true;
                        draw();
                        if (JSON.stringify(doc()) === before) {
                            if (needSelect) continue;
                            let matchedListError: unknown;
                            try { await homes.load(); homes.use(of.id); }
                            catch (e) { matchedListError = e; }
                            if (closed) return;
                            if (matchedListError) app.failed(new RequestError("not-readable","저장했지만 목록을 새로 읽지 못했습니다. 잠시 뒤 목록을 확인하세요.",undefined,{kind:"outside"}),{again:() => homes.load()});
                            if (JSON.stringify(doc()) !== before) {
                                draw();
                                app.say("저장했습니다. 저장하는 동안 바꾼 내용은 아직 저장하지 않았습니다.");
                                return;
                            }
                            break;
                        }
                        continue;
                    }
                    const choice = await askWhose(theirs,true,ending.signal);
                    if (closed) return;
                    if (choice === "mine") { currentBase = theirs.revision ?? 0; continue; }
                    if (!choice) return;
                    await homes.load().catch(e => { if (!closed) app.failed(e); });
                    break;
                }
                if (closed) return;
                if (listError) app.failed(new RequestError("not-readable","저장했지만 목록을 새로 읽지 못했습니다. 잠시 뒤 목록을 확인하세요.",undefined,{kind:"outside"}),{again:() => homes.load()});
                if (JSON.stringify(doc()) !== sentJson) {
                    draw();
                    app.say("저장했습니다. 저장하는 동안 바꾼 내용은 아직 저장하지 않았습니다.");
                    return;
                }
                break;
            }
            teardown();
        } finally { if (!closed) setBusy(false); }
    }
    page.prepend(bar);
    page.classList.add("tiles-editing");
    draw();
    // A tile that was added gets its handles as well.
    seen.observe(board,{childList:true});
    done.focus({preventScroll:true});
    return end;
}
