import { addWidget, checkDashboard, checkLayout, difference, duplicate, formatDocument, isObject, movePanel, panelsOf, parseCode, sameDocument, updateWidget,
    type Change, type DashboardDocument, type Kind, type Known, type LayoutDocument, type Problem } from "../../src/dashboard/domain/index.js";
import { mayBeDone } from "../app/change";
import type { App, Panel, PanelModule, Scope } from "../app/contract";
import { keepFocus } from "../app/dom";
import { explain } from "../app/errors";
import { isLetter } from "../app/keys";
import { createReading } from "../app/reading";
import { button, dialog, empty, h, iconButton, input, menu, select, setButton, setOptions, textarea, type MenuItem, type Option, type Select } from "../ui";
import { pressing } from "../ui/organisms/late";
import { issuesConnected } from "../integrations/model";
import { askWhose, theirsOf } from "./conflict";
import { refuse } from "./failure";
import { createGrid, type Grid } from "./grid";
import "./icons";
import { changeList, exportFile, importFile, problemList } from "./review";
import { createScheme, panelTitles } from "./scheme";
import { applyWidgetChange, askWidget, firstSize } from "./widget-form";
import "./panel.css";
import { type Catalog } from "./widgets";

type Doc = DashboardDocument | LayoutDocument;
interface Item { id: string; revision: number; builtin: boolean; doc: Doc }
interface Listing { items: Item[]; selected: string; standard: Doc }
/** One edit. Every step is a whole document, so undo also brings back what the code view changed. */
interface Draft { item: Item; doc: Doc; past: Doc[]; future: Doc[]; view: "visual" | "code"; text: string; broken?: Problem[]; pendingSent: Doc[] }
const kinds: [Kind, string][] = [["dashboard","대시보드"],["layout","화면 배치"]], area = Object.fromEntries(kinds) as Record<Kind,string>;
const missingText = "저장하기 전에 표시된 문제를 고치세요.";

export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, first: Scope): Panel => {
    let kind: Kind = "dashboard", scope = first, visible = false, saving = false, disposed = false;
    let checkRun: AbortController | undefined;
    const closed = new AbortController();
    /** Counts up when what was read before must not be used any more. */
    let edition = 0;
    let draft: Draft | undefined, grid: Grid | undefined, scheme: ReturnType<typeof createScheme> | undefined;
    let listing: Listing | undefined, catalog: Catalog = {widgets:[],automations:[],projects:[]}, current = "", codeTimer = 0, typing = false;
    let deferredBg: "bar" | "all" | undefined, deferredMenu = false, staleScheme = false;

    // Both bars stay in place and only change what they say, so no event replaces a button between press and release.
    const kindButtons = kinds.map(([k,label]) => button(label,() => showKind(k),{kind:"quiet"}));
    const pick = select([],{onchange:choose});
    const editButton = button("편집",() => { const now = item(); if (now) edit(now); });
    const codeButton = button("코드",() => { const now = item(); if (now) edit(now,"code"); },{kind:"quiet"});
    const more = iconButton("more","더보기");
    const viewBar = h("div",{class:"dash-bar"},h("div",{class:"dash-switch",attrs:{role:"group","aria-label":"편집할 설정"}},...kindButtons),pick,
        h("div",{class:"dash-end"},editButton,codeButton,more));
    menu(more,moreItems);

    const name = input({max:100,label:"이름",oninput:rename});
    name.addEventListener("blur",() => { typing = false; });
    const views = (["visual","code"] as const).map(v => [v,button(v === "visual" ? "화면" : "코드",() => showView(v),{kind:"quiet"})] as const);
    const add = select([],{onchange:addEntry});
    const undo = iconButton("undo","실행 취소",() => step(true)), redo = iconButton("redo","다시 실행",() => step(false));
    const leaveButton = button("편집 끝내기",() => leave().then(() => {}));
    const save = button("변경 검토",() => { void review(); },{kind:"main"});
    const editBar = h("div",{class:"dash-bar",hidden:true},name,
        h("div",{class:"dash-switch",attrs:{role:"group","aria-label":"편집 방법"}},...views.map(([,b]) => b)),
        add,h("div",{class:"dash-switch"},undo,redo),
        h("div",{class:"dash-end"},button("기본값",toStandard,{kind:"quiet"}),leaveButton,save));
    const note = h("p",{class:"dash-note ui-quiet",hidden:true}), problem = h("div"), main = h("div",{class:"dash-main"});
    /** Takes the focus when what had it is gone. Without it the next Ctrl+Z would be the browser's own, which changes the name field. */
    const frame = h("div",{class:"dash-root",tabIndex:-1},viewBar,editBar,note,problem,main);
    root.replaceChildren(frame);
    const isPressed = pressing(frame,() => {
        if (disposed || !deferredBg) return;
        const mode = deferredBg;
        deferredBg = undefined;
        if (mode === "bar") drawBar(); else draw();
    });
    frame.addEventListener("toggle",event => {
        if ((event as ToggleEvent).newState === "closed" && deferredMenu && !disposed) {
            deferredMenu = false;
            setTimeout(() => { if (!disposed) drawBar(); });
        }
    },true);

    const titles = () => panelTitles(catalog.panels);
    const known = (): Known => ({widgets:catalog.widgets,automations:catalog.automations.length ? catalog.automations.map(a => a.id) : undefined,
        projects:catalog.projects.map(p => p.id),panels:[...titles().keys()]});
    const check = (doc: unknown) => kind === "dashboard" ? checkDashboard(doc,known()) : checkLayout(doc,known());
    /** Whether the editor can draw it. Missing references are judged by the server. */
    const structural = (doc: unknown) => check(doc).filter(p => p.level === "error" && p.missing === undefined);
    const item = () => listing?.items.find(i => i.id === current) ?? listing?.items[0];
    const title = (doc: Doc) => doc.title ?? doc.id;
    const isNew = (i: Item) => i.revision === 0 && !i.builtin;
    const changed = () => Boolean(draft && (draft.broken || isNew(draft.item) || !sameDocument(draft.item.doc,draft.doc)));

    function showKind(next: Kind) {
        if (kind === next) return;
        kind = next;
        current = "";
        void renew();
    }
    function choose(id: string) {
        current = id;
        clear();
        draw();
        const of = {kind,id};
        void app.change({about:"고른 " + area[kind],done:() => undefined,run:send => send("dashboardSelect",of)}).catch(error => { if (!disposed) app.failed(error); });
    }
    function moreItems(): MenuItem[] {
        const now = item(), waiting = now ? "" : "아직 불러오는 중입니다.";
        const standard = Boolean(now && now.id === listing!.standard.id);
        const items: MenuItem[] = [{label:"복제",blocked:waiting,run() {
            const doc = duplicate(now!.doc,listing!.items.map(i => i.id));
            edit({id:doc.id,revision:0,builtin:false,doc});
        }},{label:"내보내기",blocked:waiting,run:() => exportFile(app,now!.id,{kind,id:now!.id})},{label:"가져오기",blocked:waiting,run:() => void importHere()}];
        if (now && !now.builtin) items.push(standard ? {label:"기본값으로",run() {
            // Reviewed and undone like any other change.
            edit(now);
            change(listing!.standard);
        }} : {label:"삭제",danger:true,run:() => void remove(now)});
        return items;
    }
    async function importHere() {
        const from = kind, other = from === "dashboard" ? "layout" : "dashboard";
        const here = listing?.items.map(i => i.id) ?? [];
        try {
            const elsewhere = (await app.request<Listing>("dashboardList",{kind:other},closed.signal)).items.map(i => i.id);
            if (disposed) return;
            if (await importFile(app,k => [...(k === from ? (kind === from && listing ? listing.items.map(i => i.id) : here) : elsewhere)],catalog,closed.signal) && !disposed) await renew();
        } catch (error) { if (!disposed) app.failed(error,{again:importHere}); }
    }
    async function remove(now: Item) {
        const text = title(now.doc) + " 설정을 삭제합니다. 세션과 자동화는 그대로 둡니다.";
        if (!await app.confirm({title:"삭제할까요?",text,action:"삭제",danger:true,signal:closed.signal}) || disposed) return;
        const of = {kind,id:now.id,base:now.revision};
        try { await app.change({about:area[kind] + " ‘" + title(now.doc) + "’",done:() => "삭제했습니다.",run:send => send("dashboardRemove",of)}); }
        catch (error) { if (!disposed) app.failed(error,{check:renew}); return; }
        if (disposed) return;
        current = "";
        await renew();
    }
    function showView(view: Draft["view"]) {
        const d = draft;
        if (!d || d.view === view) return;
        applyCode();
        if (d.broken) {
            refuse(app,"코드의 문제를 고치거나 실행 취소로 되돌린 뒤 화면으로 바꾸세요.");
            return draw();
        }
        d.view = view;
        d.text = formatDocument(d.doc);
        clear();
        draw();
    }
    function addEntry(type: string) {
        add.value = ""; // the same entry can be added again
        if (!draft || !type) return;
        if (kind === "layout") return change({...draft.doc,root:movePanel((draft.doc as LayoutDocument).root,type,[],"right")} as Doc);
        const info = catalog.widgets.find(w => w.id === type), doc = draft.doc as DashboardDocument;
        if (info) change(addWidget(doc,type,firstSize(info,doc.columns)));
    }
    function toStandard() {
        if (!draft || !listing) return;
        const {standard} = listing;
        if (draft.item.id === standard.id) return change({...standard,id:draft.doc.id} as Doc);
        const {title:_title,...base} = standard;
        change({...base,id:draft.doc.id,...(draft.doc.title !== undefined ? {title:draft.doc.title} : {})} as Doc);
    }

    /** The input stays in place, so a composition and the next click survive. One stretch of typing is one step. */
    function rename(value: string) {
        if (!draft) return;
        const {title:_title,...bare} = draft.doc, text = value.trim();
        if (!typing) { draft.past.push(draft.doc); if (draft.past.length > 100) draft.past.shift(); draft.future = []; }
        typing = true;
        draft.doc = (text ? {...draft.doc,title:text} : bare) as Doc;
        draft.text = formatDocument(draft.doc);
        draw(); // the next move starts from what the drawing was given
    }
    function change(next: Doc) {
        if (!draft) return;
        typing = false;
        draft.past.push(draft.doc);
        if (draft.past.length > 100) draft.past.shift();
        draft.future = [];
        draft.doc = next;
        draft.text = formatDocument(next);
        delete draft.broken;
        draw(true);
    }
    function step(back: boolean) {
        if (!draft) return;
        typing = false;
        applyCode();
        // Unreadable code was never a step of its own. Undo returns to the last readable text.
        const next = back && draft.broken ? draft.doc : (back ? draft.past : draft.future).pop();
        if (!next) return draw();
        if (next !== draft.doc) (back ? draft.future : draft.past).push(draft.doc);
        draft.doc = next;
        draft.text = formatDocument(next);
        delete draft.broken;
        draw(true);
    }
    function edit(from: Item, view: Draft["view"] = "visual") {
        typing = false;
        draft = {item:from,doc:from.doc,past:[],future:[],view,text:formatDocument(from.doc),pendingSent:[]};
        clear();
        draw();
    }
    async function leave(ask = true, fromSave = false) {
        if (saving && !fromSave) return false;
        if (ask && draft?.view === "code") { applyCode(); draw(); }
        const question = {title:"저장하지 않은 변경이 있습니다",text:"편집을 끝내면 저장하지 않은 변경을 잃습니다.",action:"변경 버리기",danger:true,signal:closed.signal};
        if (ask && changed() && !await app.confirm(question)) return false;
        if (disposed || saving && !fromSave) return false;
        clearTimeout(codeTimer);
        codeTimer = 0;
        checkRun?.abort();
        checkRun = undefined;
        setButton(save,{busy:false});
        draft = undefined;
        await renew();
        return true;
    }
    /** Until the lists are read again nobody can open what was there before a save, an import or a removal. */
    function renew() {
        edition++;
        return lists.refresh();
    }
    function clear() { staleScheme = false; grid?.dispose(); grid = undefined; scheme?.dispose(); scheme = undefined; clearTimeout(codeTimer); codeTimer = 0; main.replaceChildren(); }

    async function review() {
        if (!draft || saving || checkRun) return;
        const run = checkRun = new AbortController(), signal = AbortSignal.any([closed.signal,run.signal]);
        setButton(save,{busy:true});
        try {
            const pending = codeTimer !== 0;
            applyCode();
            const d = draft;
            if (d.broken) { draw(); return refuse(app,missingText); }
            if (pending) draw();
            const checkedDoc = d.doc, checkedText = d.text;
            let problems: Problem[];
            try { ({problems} = await app.request<{problems: Problem[]}>("dashboardCheck",{kind,doc:checkedDoc},signal)); }
            catch (error) { if (!disposed && !run.signal.aborted && draft === d && !saving) app.failed(error,{again:() => { if (!disposed && draft === d && !saving) return review(); }}); return; }
            if (disposed || run.signal.aborted || draft !== d || saving) return;
            if (d.view === "code" && codeTimer) applyCode();
            if (d.broken || d.doc !== checkedDoc || d.text !== checkedText) {
                draw();
                refuse(app,"검토하는 동안 내용이 바뀌었습니다. 다시 검토하세요.");
                return;
            }
            const blocked = problems.some(p => p.level === "error") ? missingText : "", fresh = isNew(d.item);
            const changes = fresh ? [] : difference(d.item.doc,checkedDoc);
            const summary = fresh ? h("p",{},"새 " + area[kind] + "로 저장합니다: " + title(checkedDoc))
                : changes.length ? changeList(changes) : h("p",{},"저장된 것과 화면에서 다른 점이 없습니다.");
            const yes = await dialog<boolean>("변경 검토",close => [summary,problemList(problems),blocked && h("p",{class:"ui-problem"},blocked),
                h("div",{class:"ui-actions end"},button("계속 편집",() => close()),button("저장",() => close(true),{kind:"main",blocked}))],{signal});
            if (!yes || disposed || run.signal.aborted || draft !== d || saving) return;
            if (d.view === "code" && codeTimer) applyCode();
            if (d.broken || d.doc !== checkedDoc || d.text !== checkedText) {
                draw();
                refuse(app,"검토하는 동안 내용이 바뀌었습니다. 다시 검토하세요.");
                return;
            }
            // The answer is not awaited by the button: its own label tells about the save.
            void store(d,d.item.revision);
        } finally {
            if (checkRun === run) {
                checkRun = undefined;
                if (!disposed) setButton(save,{busy:false});
            }
        }
    }
    async function store(d: Draft, base: number, sent: Doc = d.doc): Promise<void> {
        const id = d.item.id, of = {kind,id};
        let saveDone = false;
        saving = true;
        draw();
        try {
            const {told} = await app.change({about:area[kind] + " ‘" + title(sent) + "’",done:() => "저장했습니다.",async run(send) {
                const {revision} = await send<{revision: number}>("dashboardSave",{...of,base,doc:sent});
                saveDone = true;
                d.pendingSent.length = 0;
                // The editor stayed open while the server worked. What changed since then is a draft on top of what is saved now.
                d.item = {id,revision,builtin:false,doc:sent};
                await send("dashboardSelect",of);
            }});
            if (disposed) return;
            if (draft === d) {
                applyCode();
                current = id;
                if (changed()) {
                    await lists.refresh();
                    if (disposed) return;
                    app.say("저장했습니다. 저장하는 동안 바꾼 내용은 아직 저장하지 않았습니다.");
                    return;
                }
                await leave(false,true);
                if (disposed) return;
            }
            if (!told) app.say("저장했습니다.");
        } catch (error) {
            if (!saveDone && mayBeDone(error)) {
                const dup = d.pendingSent.findIndex(s => sameDocument(s,sent));
                if (dup >= 0) d.pendingSent.splice(dup,1);
                d.pendingSent.push(sent);
            }
            // The page has told it. The draft stays for when the user comes back.
            if (disposed || !explain(error)) return;
            const theirs = theirsOf(error);
            if (!theirs || draft !== d) {
                const {problems = []} = ((error as {details?: unknown}).details ?? {}) as {problems?: Problem[]}, reasons = problems.filter(p => p.level === "error").map(p => p.message);
                return reasons.length ? refuse(app,reasons.join(" ")) : app.failed(error,{check:lists.refresh});
            }
            const matchedIndex = theirs.doc && typeof theirs.revision === "number" && theirs.revision > 0
                ? d.pendingSent.findIndex(s => sameDocument(s,theirs.doc))
                : -1;
            const matched = matchedIndex >= 0 ? d.pendingSent[matchedIndex] : undefined;
            if (matched) {
                d.pendingSent.splice(0,matchedIndex + 1);
                d.item = {id,revision:theirs.revision!,builtin:false,doc:matched};
                applyCode();
                current = id;
                if (d.broken || !sameDocument(sent,d.doc)) {
                    await lists.refresh();
                    if (disposed) return;
                    app.say(sameDocument(matched,sent)
                        ? "저장했습니다. 저장하는 동안 바꾼 내용은 아직 저장하지 않았습니다."
                        : "이전 저장은 적용됐습니다. 바꾼 내용은 다시 검토해 저장하세요.");
                    return;
                }
                if (!sameDocument(matched,sent)) return await store(d,theirs.revision!,sent);
                try {
                    const {told} = await app.change({about:area[kind] + " ‘" + title(matched) + "’",done:() => "저장했습니다.",run:send => send("dashboardSelect",of)});
                    if (disposed) return;
                    if (draft === d) {
                        applyCode();
                        if (changed()) {
                            await lists.refresh();
                            if (disposed) return;
                            app.say("저장했습니다. 저장하는 동안 바꾼 내용은 아직 저장하지 않았습니다.");
                            return;
                        }
                        await leave(false,true);
                        if (disposed) return;
                    }
                    if (!told) app.say("저장했습니다.");
                } catch (selectError) {
                    if (!disposed && explain(selectError)) app.failed(selectError,{check:lists.refresh});
                }
                return;
            }
            const choice = await askWhose(theirs,false,closed.signal);
            if (disposed || draft !== d) return;
            if (choice === "mine") return await store(d,theirs.revision ?? 0,sent);
            if (choice === "theirs") await leave(false,true);
        } finally { saving = false; if (!disposed) draw(); }
    }

    async function widgetSettings(id: string) {
        if (draft?.view !== "visual" || kind !== "dashboard") return;
        const entry = (draft.doc as DashboardDocument).widgets.find(w => w.id === id), next = entry && await askWidget(entry,catalog,draft!.doc.id,{signal:closed.signal});
        if (next && !disposed && draft) change(applyWidgetChange(draft.doc as DashboardDocument,id,next));
    }

    function applyCode() {
        if (draft?.view !== "code") return;
        clearTimeout(codeTimer);
        codeTimer = 0;
        const parsed = parseCode(draft.text);
        if ("problem" in parsed) { draft.broken = [parsed.problem]; return; }
        const problems = structural(parsed.doc), doc = parsed.doc as Doc;
        const renamed = "ID는 여기서 바꿀 수 없습니다. 복제하면 새 ID를 씁니다: " + draft.item.id;
        if (isObject(parsed.doc) && parsed.doc.id !== draft.item.id) problems.push({level:"error",path:"id",message:renamed});
        if (problems.length) { draft.broken = problems; return; }
        delete draft.broken;
        if (JSON.stringify(doc) !== JSON.stringify(draft.doc)) { draft.past.push(draft.doc); if (draft.past.length > 100) draft.past.shift(); draft.future = []; draft.doc = doc; }
    }
    function drawCode(d: Draft, replace: boolean) {
        let text = main.querySelector<HTMLTextAreaElement>(".dash-code>textarea");
        let result = main.querySelector<HTMLElement>(".dash-code>div");
        if (!text || !result) {
            text = textarea({code:true,label:area[kind] + " 코드",oninput(value) {
                if (!draft) return;
                draft.text = value;
                clearTimeout(codeTimer);
                codeTimer = window.setTimeout(() => { codeTimer = 0; applyCode(); draw(); },250);
            }});
            text.style.minHeight = "";
            result = h("div");
            grid?.dispose(); grid = undefined;
            main.replaceChildren(h("div",{class:"dash-code"},text,result));
            replace = true;
        }
        if (replace) text.value = d.text;
        const problems = d.broken ?? check(d.doc).filter(p => p.level === "warning" || p.missing !== undefined);
        const head = problemList(problems) || h("p",{class:"ui-quiet"},"문제가 없습니다. 아래는 예시 데이터로 그린 미리보기입니다.");
        if (kind === "dashboard") {
            if (!grid) { grid = createGrid(app,{mode:"sample"}); result.replaceChildren(h("div"),grid.element); }
            grid.draw(d.doc as DashboardDocument,catalog);
            result.firstElementChild!.replaceChildren(head);
        } else { const scheme = createScheme(titles()); scheme.draw(d.doc as LayoutDocument); result.replaceChildren(head,scheme.element); }
    }
    /** While editing, a panel or widget that is drawn anew keeps the focus. In the others only their own content has it. */
    function draw(replace = false) {
        if (draft?.view === "visual") keepFocus(main,frame,() => { drawAll(replace); }); else drawAll(replace);
    }
    function drawAll(replace: boolean) {
        drawBar();
        const shown = draft?.doc ?? item()?.doc;
        if (!shown) return;
        if (draft?.view === "code") return drawCode(draft,replace);
        if (kind === "layout") {
            if (!scheme || staleScheme || !main.contains(scheme.element)) {
                staleScheme = false;
                scheme?.dispose();
                scheme = createScheme(titles(),draft ? change : undefined);
                main.replaceChildren(scheme.element,scheme.status);
            }
            return scheme.draw(shown as LayoutDocument);
        }
        if (!grid) {
            grid = createGrid(app,draft ? {mode:"edit",change,settings:id => void widgetSettings(id)} : {mode:"live"});
            main.replaceChildren(grid.element,grid.status);
            grid.setScope(scope);
            grid.setVisible(visible);
        }
        grid.draw(shown as DashboardDocument,catalog);
        const none = main.querySelector(":scope>.ui-empty");
        if ((shown as DashboardDocument).widgets.length) none?.remove();
        else if (!none) main.append(draft ? empty("위젯 추가에서 표시할 내용을 고르세요.")
            : empty("자주 보는 정보를 위젯으로 모아 둡니다.",{title:"위젯이 없습니다",action:{label:"위젯 추가하기",run:() => editButton.click()}}));
    }
    function hint(d: Draft) {
        if (d.view === "code") return "코드와 화면은 같은 설정을 편집합니다. 모르는 항목도 그대로 보관합니다.";
        if (kind === "layout") return "패널을 다른 묶음으로 끌거나 가장자리에 놓아 화면을 나눕니다.";
        return frame.classList.contains("dash-narrow") ? "좁은 화면에서는 끌어서 옮길 수 없습니다. 위젯을 선택하고 화살표 키를 쓰거나 창을 넓히세요."
            : "제목을 끌어 옮기고 오른쪽 아래를 끌어 크기를 바꿉니다. 편집 중에는 예시 데이터를 표시합니다.";
    }
    /** Changes a list only when it is different, because an open one would close. */
    function offer(list: Select, options: Option[], value: string) {
        if (list.getAttribute("aria-expanded") === "true") { deferredMenu = true; return; }
        const key = JSON.stringify(options);
        if (list.dataset.offered !== key) setOptions(list,options,value);
        list.dataset.offered = key;
        if (list.value !== value) list.value = value;
    }
    function drawBar() {
        const now = item(), d = draft;
        // The button that began or ended the edit goes with its bar.
        const active = document.activeElement;
        if (viewBar.hidden !== Boolean(d) && (active === document.body || viewBar.contains(active) || editBar.contains(active))) frame.focus({preventScroll:true});
        viewBar.hidden = Boolean(d);
        editBar.hidden = !d;
        // The standard widgets are only a start: 홈 shows what the user saved.
        note.hidden = !d && !(kind === "dashboard" && now?.builtin);
        if (!d) {
            if (!note.hidden) note.textContent = "편집해서 저장한 위젯은 홈 아래쪽에 표시됩니다.";
            for (const [i,[k]] of kinds.entries()) setButton(kindButtons[i],{pressed:k === kind});
            pick.ariaLabel = area[kind] + " 선택";
            pick.disabled = !now;
            offer(pick,(listing?.items ?? []).map(i => ({value:i.id,label:title(i.doc)})),now?.id ?? "");
            for (const b of [editButton,codeButton]) setButton(b,{blocked:now ? "" : "아직 불러오는 중입니다."});
            return;
        }
        const text = hint(d);
        if (note.textContent !== text) note.textContent = text;
        name.disabled = d.view === "code";
        name.placeholder = d.doc.id;
        if (!typing && name.value !== (d.doc.title ?? "")) name.value = d.doc.title ?? "";
        for (const [view,b] of views) setButton(b,{pressed:view === d.view});
        const what = kind === "dashboard" ? "위젯 추가" : "패널 추가";
        const addable = kind === "dashboard" ? catalog.widgets.filter(w => w.available).map(w => ({value:w.id,label:w.title}))
            : [...titles()].filter(([id]) => !panelsOf((d.doc as LayoutDocument).root).includes(id)).map(([value,label]) => ({value,label}));
        add.hidden = d.view === "code";
        add.ariaLabel = what;
        offer(add,[{value:"",label:what},...addable],"");
        setButton(undo,{blocked:d.past.length || d.broken ? "" : "되돌릴 변경이 없습니다."});
        setButton(redo,{blocked:d.future.length ? "" : "다시 실행할 변경이 없습니다."});
        setButton(leaveButton,{blocked:saving ? "저장이 끝나면 편집을 끝낼 수 있습니다." : ""});
        setButton(save,{label:saving ? "저장하는 중…" : "변경 검토",blocked:saving ? "저장이 끝나면 다시 검토할 수 있습니다." : changed() ? "" : "바꾼 내용이 없습니다."});
    }
    const reading = createReading(app), lists = reading.reader({of:() => ({kind,edition}),place:problem,
        events:["dashboard.changed","project.changed","automation.rules","plugin.changed","integration.changed"],
        async read({kind},signal) {
            const [next,about] = await Promise.all([app.request<Listing>("dashboardList",{kind},signal),app.request<Catalog>("dashboardCatalog",{},signal)]);
            const issues = about.widgets.find(w => w.id === "ccc.issues");
            if (issues?.available) issues.available = await issuesConnected(app,signal);
            return {next,about};
        },
        draw(now) {
            if (disposed) return;
            listing = now?.next;
            if (!now) {
                clear();
                return drawBar();
            }
            const {next,about} = now;
            if (JSON.stringify(catalog.panels) !== JSON.stringify(about.panels) && scheme) staleScheme = true; // it knows the former titles
            catalog = about;
            if (!draft && !next.items.some(i => i.id === current)) current = next.selected;
            const onlyBar = Boolean(draft && (kind !== "layout" || !staleScheme && scheme));
            if (isPressed()) { deferredBg = deferredBg === "all" || !onlyBar ? "all" : "bar"; return; }
            if (onlyBar) drawBar(); else draw();
        }});
    const keys = (event: KeyboardEvent) => {
        const wanted = (event.ctrlKey || event.metaKey) && isLetter(event,"z") && !event.isComposing;
        if (!draft || !wanted || (event.target as HTMLElement).matches("input,textarea,select")) return;
        event.preventDefault();
        step(!event.shiftKey);
    };
    frame.addEventListener("keydown",keys);
    const observer = new ResizeObserver(() => {
        const narrow = frame.clientWidth > 0 && frame.clientWidth < 700;
        if (frame.classList.contains("dash-narrow") === narrow) return;
        frame.classList.toggle("dash-narrow",narrow);
        drawBar();
    });
    observer.observe(frame);
    return reading.panel({
        setVisible(next) { visible = next; grid?.setVisible(next); },
        setScope(next) { scope = next; grid?.setScope(next); },
        dirty() { if (draft?.view === "code" && codeTimer) { applyCode(); draw(); } return saving || changed(); },
        dispose() {
            disposed = true;
            checkRun?.abort();
            checkRun = undefined;
            closed.abort();
            observer.disconnect();
            clear();
            draft = undefined;
            root.replaceChildren();
        },
    });
};
