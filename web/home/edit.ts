import { addWidget, sameDocument, updateWidget, type DashboardDocument } from "../../src/dashboard/domain/index.js";
import { mayBeDone } from "../app/change";
import { RequestError, type App } from "../app/contract";
import { keepFocus, keepPut } from "../app/dom";
import { createGrid } from "../dashboard/live";
import { applyWidgetChange, askWidget, firstSize } from "../dashboard/widget-form";
import { askWhose, theirsOf } from "../dashboard/conflict";
import type { Catalog } from "../dashboard/widgets";
import { button, h, icon, iconButton, menu, restFocus, setButton, type MenuItem } from "../ui";
import { glide } from "../ui/motion";
import "./edit.css";
import { homes as shared } from "./homes";
import { movedTo, ordered, settingsOf, type Settings } from "./order";
import type { HomePart } from "./panel";
import { applyHome, changeHome } from "./setup";
import "./icons";

/** `page`: the column in which all parts stand below each other while they are arranged. */
interface Place { app: App; page: HTMLElement; foot: HTMLElement; parts: HomePart[]; signal?: AbortSignal; saved(): Promise<unknown> | undefined }

/** The page itself becomes the editor: every part can be taken, moved and hidden where it stands, and one place adds something.
 *  Resolves when the user has finished. Nothing is saved before that. */
export async function editHome({app,page,foot,parts,signal:outer,saved}: Place): Promise<void> {
    const homes = shared(), [catalog] = await Promise.all([app.request<Catalog>("dashboardCatalog",{},outer),homes.load(outer)]);
    if (outer?.aborted) return;
    const chosen = homes.current()!, home = page.parentElement!;
    // The standard widgets repeat what the page shows anyway, so an own page begins without them.
    let doc: DashboardDocument = chosen.builtin ? {...chosen.doc,title:"내 홈",widgets:[]} : chosen.doc;
    /** Where the user began. The focus goes back there with the editor. */
    const began = document.activeElement;
    let busy = false, closed = false, activeDrag: (() => void) | undefined;
    const ending = new AbortController();
    if (outer?.aborted) ending.abort();
    let before = JSON.stringify(doc), savedBase = chosen.revision, isBuiltin = chosen.builtin, needSelect = false;
    const pendingSent: DashboardDocument[] = [];
    const ids = parts.map(p => p.id);
    const now = () => { const wanted = settingsOf(doc); return {...wanted,order:ordered(ids,wanted)}; };

    const grid = createGrid(app,{mode:"edit",change:next => change(next),settings:id => void settings(id)});
    const board = parts.find(p => p.id === "board")!, own = h("div",{class:"home-grid"},grid.element,grid.status);
    const syncNarrow = () => {
        const width = own.clientWidth || page.clientWidth;
        own.classList.toggle("dash-narrow",width > 0 && width < 700);
    };
    const narrowObserver = typeof ResizeObserver === "function" ? new ResizeObserver(syncNarrow) : undefined;
    narrowObserver?.observe(own);
    const heading = h("strong",{},"홈 편집"), live = h("span",{class:"home-said",attrs:{"aria-live":"polite"}});
    const done = button("완료",() => finish(true),{kind:"main",data:{action:"done"}}), cancel = button("취소",() => finish(false),{kind:"quiet"});
    const setupButton = button("홈 설정",() => setup(),{kind:"quiet",data:{action:"setup"}});
    const removeButton = !chosen.builtin ? button("삭제",() => remove(),{kind:"quiet",data:{action:"remove"}}) : undefined;
    const barButtons = [done,cancel,setupButton,...(removeButton ? [removeButton] : [])];
    const setBusy = (on: boolean) => { busy = on; for (const b of barButtons) setButton(b,{busy:on}); };
    const bar = h("div",{class:"home-bar",attrs:{role:"toolbar","aria-label":"홈 편집"}},heading,live,h("div",{class:"ui-actions"},removeButton,setupButton,cancel,done));
    const add = button("추가",undefined,{icon:"plus",data:{action:"add"}}), adding = h("div",{class:"home-add"},add);
    menu(add,additions);

    function change(next: DashboardDocument) {
        doc = next;
        draw();
    }
    const set = (wanted: Partial<Settings>) => change({...doc,home:{...doc.home as object | undefined,...now(),...wanted}});
    async function setup() {
        if (busy || closed) return;
        setBusy(true);
        try { const next = await changeHome(app,doc,ending.signal); if (next && !closed) change(applyHome(doc,next)); }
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
    /** What the home settings place, and not the user's hand: the middle, and the place to write below it. */
    const center = () => now().main === "work" ? "work" : "assistant";
    const fixed = (id: string) => id === "assistant" || id === center();
    async function settings(id: string) {
        if (busy || closed) return;
        const entry = doc.widgets.find(w => w.id === id), next = entry && await askWidget(entry,catalog,chosen.id,{inHome:true,signal:ending.signal});
        if (next && !closed) change(applyWidgetChange(doc,id,next));
    }
    function additions(): MenuItem[] {
        const hidden = now().hidden, middle = center();
        const back = parts.filter(p => p.id !== middle && (p.id !== "board" || doc.widgets.length > 0) && hidden.includes(p.id)).map(({id,title,element}) => ({label:title,run() {
            set({hidden:hidden.filter(h => h !== id)});
            show(element);
        }}));
        return [...back,...catalog.widgets.filter(w => w.available).map(w => ({label:w.title,run() {
            let next = addWidget(doc,w.id,firstSize(w,doc.columns));
            const made = next.widgets.at(-1)!;
            if ("view" in w.source && catalog.projects.length === 1) next = updateWidget(next,made.id,{project:catalog.projects[0].id});
            change({...next,home:{...doc.home as object | undefined,...now(),hidden:hidden.filter(h => h !== "board")}});
            show(own.querySelector<HTMLElement>(`[data-id="${CSS.escape(made.id)}"]`) ?? own);
        }}))];
    }
    function show(element: HTMLElement) {
        element.scrollIntoView({block:"nearest",behavior:"smooth"});
        element.classList.add("home-new");
        element.addEventListener("animationend",() => element.classList.remove("home-new"),{once:true});
    }
    /** The parts that can be seen, from above. */
    const seen = () => now().order.filter(id => !fixed(id) && !now().hidden.includes(id) && (id !== "board" || doc.widgets.length));
    function step(id: string, by: number) {
        const list = seen(), at = list.indexOf(id), to = list[at + by];
        if (to === undefined) return;
        const active = document.activeElement, {element} = parts.find(p => p.id === id)!, {order} = now();
        const had = active instanceof HTMLElement && element.contains(active);
        glide(parts.map(p => p.element),() => set({order:movedTo(order,id,order.indexOf(to))}));
        if (had && document.activeElement !== active && active.isConnected) active.focus({preventScroll:true});
        live.textContent = parts.find(p => p.id === id)!.title + ": " + (at + by + 1) + "번째";
    }
    function follow(event: PointerEvent, {id,element}: HomePart) {
        if (event.button || (event.target as Element).closest("button") || fixed(id)) return;
        event.preventDefault();
        activeDrag?.();
        const handle = event.currentTarget as HTMLElement, start = doc, end = new AbortController(), {signal} = end;
        let from = event.clientY - element.getBoundingClientRect().top, reordering = false;
        handle.setPointerCapture(event.pointerId);
        element.classList.add("home-moving");
        const stop = () => {
            if (activeDrag === stop) activeDrag = undefined;
            end.abort();
            if (handle.hasPointerCapture?.(event.pointerId)) handle.releasePointerCapture(event.pointerId);
            element.classList.remove("home-moving");
            glide([element],() => { element.style.translate = ""; });
        };
        activeDrag = stop;
        const back = () => { stop(); change(start); };
        handle.addEventListener("pointermove",e => {
            if (e.pointerId !== event.pointerId) return;
            element.style.translate = "";
            let top = element.getBoundingClientRect().top;
            const list = seen(), at = list.indexOf(id), box = (i: number) => parts.find(p => p.id === list[i])?.element.getBoundingClientRect();
            const above = box(at - 1), below = box(at + 1);
            const to = above && e.clientY < above.top + above.height / 2 ? -1 : below && e.clientY > below.top + below.height / 2 ? 1 : 0;
            if (to) {
                const {order} = now();
                reordering = true;
                try { glide(parts.map(p => p.element),() => set({order:movedTo(order,id,order.indexOf(list[at + to]))}),element); }
                finally { reordering = false; }
                if (!handle.hasPointerCapture?.(event.pointerId)) {
                    try { handle.setPointerCapture(event.pointerId); }
                    catch { back(); return; }
                }
                top = element.getBoundingClientRect().top;
            }
            from = Math.min(from,element.offsetHeight);
            element.style.translate = `0 ${e.clientY - from - top}px`;
        },{signal});
        handle.addEventListener("pointerup",e => { if (e.pointerId === event.pointerId) stop(); },{signal});
        handle.addEventListener("pointercancel",e => { if (e.pointerId === event.pointerId) back(); },{signal});
        handle.addEventListener("lostpointercapture",e => {
            if (e.pointerId !== event.pointerId || reordering || handle.hasPointerCapture?.(event.pointerId)) return;
            back();
        },{signal});
        window.addEventListener("keydown",e => { if (e.key === "Escape") { e.preventDefault(); back(); } },{signal});
    }
    const tools = new Map(parts.map(part => {
        const {id,title} = part, up = iconButton("up",title + " 위로",() => step(id,-1)), down = iconButton("down",title + " 아래로",() => step(id,1));
        const hide = button("숨기기",() => {
            glide(parts.map(p => p.element),() => set({hidden:[...now().hidden,id]}));
            restFocus(heading);
            live.textContent = title + " 숨김. 추가에서 다시 넣을 수 있습니다.";
        },{kind:"quiet",icon:"hide",data:{hide:id}});
        const head = h("div",{class:"home-tools"},h("span",{class:"home-grip",attrs:{"aria-hidden":"true"}},icon("grip")),h("b",{},title),up,down,hide);
        head.addEventListener("pointerdown",event => follow(event,part));
        return [id,{head,up,down,hide}] as const;
    }));
    function draw() {
        const wanted = now(), list = seen(), middle = center(), first = [middle,"assistant"].filter((id,i,all) => id !== "board" && all.indexOf(id) === i);
        let next: ChildNode | null = bar.nextSibling;
        for (const id of [...first,...wanted.order.filter(id => !first.includes(id))]) {
            const {element} = parts.find(p => p.id === id)!;
            element.hidden = id !== middle && wanted.hidden.includes(id) || id === "board" && !doc.widgets.length;
            if (element !== next) keepPut(page,element,next ?? foot);
            next = element.nextSibling;
        }
        const placed = "가운데 화면은 홈 설정에서 바꿉니다.";
        for (const [id,{head,up,down,hide}] of tools) {
            const isFixed = fixed(id);
            head.toggleAttribute("data-fixed",isFixed);
            setButton(hide,{blocked:id === middle ? placed : ""});
            setButton(up,{blocked:isFixed ? placed : list[0] === id ? "맨 위입니다." : ""});
            setButton(down,{blocked:isFixed ? placed : list.at(-1) === id ? "맨 아래입니다." : ""});
        }
        // A widget with other settings is made anew.
        const isInside = own.contains(document.activeElement);
        keepFocus(own,undefined,() => { grid.draw(doc,catalog); });
        if (isInside && document.activeElement === document.body) restFocus(heading);
        syncNarrow();
        page.dataset.changed = String(JSON.stringify(doc) !== before || needSelect);
    }
    let ended!: () => void;
    const end = new Promise<void>(resolve => { ended = resolve; });
    function teardown() {
        if (closed) return;
        closed = true;
        outer?.removeEventListener("abort",teardown);
        ending.abort();
        narrowObserver?.disconnect();
        activeDrag?.();
        const inside = page.contains(document.activeElement);
        for (const {id,element} of parts) {
            for (const child of element.children) (child as HTMLElement).inert = false;
            tools.get(id)!.head.remove();
        }
        own.remove();
        grid.dispose();
        bar.remove();
        adding.remove();
        home.classList.remove("home-editing");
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
                const sent = doc, sentJson = JSON.stringify(sent), of = {kind:"dashboard",id:sent.id};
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
                    else await saved()?.catch(e => { if (!closed) app.failed(e); });
                    if (closed) return;
                    if (JSON.stringify(doc) !== before) {
                        draw();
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
                            try { await homes.load(undefined,send); homes.use(sent.id); }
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
                        before = JSON.stringify(sameDocument(doc,matched) ? doc : matched);
                        homes.kept(matched,theirs.revision!);
                        pendingSent.length = 0;
                        if (isBuiltin) needSelect = true;
                        draw();
                        if (JSON.stringify(doc) === before) {
                            if (needSelect) continue;
                            let matchedListError: unknown;
                            try { await homes.load(); homes.use(of.id); }
                            catch (e) { matchedListError = e; }
                            if (closed) return;
                            if (matchedListError) app.failed(new RequestError("not-readable","저장했지만 목록을 새로 읽지 못했습니다. 잠시 뒤 목록을 확인하세요.",undefined,{kind:"outside"}),{again:() => homes.load()});
                            else await saved()?.catch(e => { if (!closed) app.failed(e); });
                            if (closed) return;
                            if (JSON.stringify(doc) !== before) {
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
                    if (closed) return;
                    await saved()?.catch(e => { if (!closed) app.failed(e); });
                    if (closed) return;
                    break;
                }
                if (closed) return;
                if (listError) app.failed(new RequestError("not-readable","저장했지만 목록을 새로 읽지 못했습니다. 잠시 뒤 목록을 확인하세요.",undefined,{kind:"outside"}),{again:() => homes.load()});
                else await saved()?.catch(e => { if (!closed) app.failed(e); });
                if (closed) return;
                if (JSON.stringify(doc) !== sentJson) {
                    draw();
                    app.say("저장했습니다. 저장하는 동안 바꾼 내용은 아직 저장하지 않았습니다.");
                    return;
                }
                break;
            }
            teardown();
        } finally { if (!closed) setBusy(false); }
    }
    for (const {id,element} of parts) {
        for (const child of element.children) (child as HTMLElement).inert = true;
        element.prepend(tools.get(id)!.head);
    }
    board.element.append(own);
    page.prepend(bar);
    page.append(foot,adding);
    home.classList.add("home-editing");
    draw();
    bar.scrollIntoView({block:"nearest"});
    done.focus({preventScroll:true});
    return end;
}
