import { addWidget, checkDashboard, checkLayout, difference, duplicate, formatDocument, movePanel, panelsOf, parseCode, sameDocument, updateWidget,
    type Change, type DashboardDocument, type Kind, type Known, type LayoutDocument, type Problem, type WidgetEntry } from "../../src/dashboard/domain/index.js";
import type { App, Panel, PanelModule, Scope } from "../app/contract";
import { area, button, dialog, h, message } from "./dom";
import { createGrid, type Grid } from "./grid";
import { changeList, exportFile, importFile, problemList } from "./review";
import { createScheme, panelTitles } from "./scheme";
import { issuesConnected, type Catalog } from "./widgets";

type Doc = DashboardDocument | LayoutDocument;
interface Item { id: string; revision: number; builtin: boolean; doc: Doc }
interface Listing { items: Item[]; selected: string; standard: Doc }
/** One edit. Every step is a whole document, so undo also brings back what the code view changed. */
interface Draft { item: Item; doc: Doc; past: Doc[]; future: Doc[]; view: "visual" | "code"; text: string; broken?: Problem[] }
const area_ = {dashboard:"대시보드",layout:"화면 배치"};

export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, first: Scope): Panel => {
    area(root);
    let kind: Kind = "dashboard", scope = first, visible = false, again = false, reading: Promise<void> | undefined, saving = false, draft: Draft | undefined, grid: Grid | undefined;
    let listing: Listing | undefined, catalog: Catalog = {widgets:[],automations:[],projects:[]}, current = "", codeTimer = 0;
    /** What the bar shows, so that an unrelated event does not replace a button between press and release. */
    let shownBar = "", typing = false, edits = 0;
    const name = h("input",{maxLength:100,ariaLabel:"이름",oninput:() => rename(name.value),onblur:() => { typing = false; }}), rest = h("div",{class:"dash-rest"});
    const bar = h("div",{class:"dash-bar"},name,rest), note = h("div",{class:"dash-note",hidden:true,attrs:{role:"status"}}), main = h("div",{class:"dash-main"});
    root.replaceChildren(bar,note,main);
    main.append(h("p",{class:"dash-empty"},"불러오는 중…"));
    const titles = () => panelTitles(catalog.panels);
    const known = (): Known => ({widgets:catalog.widgets,automations:catalog.automations.length ? catalog.automations.map(a => a.id) : undefined,projects:catalog.projects.map(p => p.id),panels:[...titles().keys()]});
    const check = (doc: unknown) => kind === "dashboard" ? checkDashboard(doc,known()) : checkLayout(doc,known());
    /** Whether the editor can draw it. Missing references are judged by the server. */
    const structural = (doc: unknown) => check(doc).filter(p => p.level === "error" && p.missing === undefined);
    const item = () => listing?.items.find(i => i.id === current) ?? listing?.items[0];
    const title = (doc: Doc) => doc.title ?? doc.id;
    const changed = () => Boolean(draft && (draft.broken || draft.item.revision === 0 && !draft.item.builtin || !sameDocument(draft.item.doc,draft.doc)));

    /** The input stays in place, so a composition and the next click survive. One stretch of typing is one step. */
    function rename(value: string) {
        if (!draft) return;
        const {title:_title,...bare} = draft.doc, text = value.trim();
        if (!typing) { draft.past.push(draft.doc); if (draft.past.length > 100) draft.past.shift(); draft.future = []; }
        typing = true;
        draft.doc = (text ? {...draft.doc,title:text} : bare) as Doc;
        draft.text = formatDocument(draft.doc);
        drawBar();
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
        // Unreadable code was never a step of its own. Undo returns to the last readable text.
        const next = back && draft.broken ? draft.doc : (back ? draft.past : draft.future).pop();
        if (!next) return;
        if (next !== draft.doc) (back ? draft.future : draft.past).push(draft.doc);
        draft.doc = next;
        draft.text = formatDocument(next);
        delete draft.broken;
        draw(true);
    }
    function edit(from: Item, view: Draft["view"] = "visual") {
        edits++;
        typing = false;
        draft = {item:from,doc:from.doc,past:[],future:[],view,text:formatDocument(from.doc)};
        clear();
        draw();
    }
    async function leave(ask = true) {
        if (ask && changed() && !await app.confirm({title:"저장하지 않은 변경이 있습니다",text:"편집을 끝내면 저장하지 않은 변경을 잃습니다.",action:"변경 버리기",danger:true})) return false;
        draft = undefined;
        clear();
        await read();
        return true;
    }
    /** Until the lists are read again nobody can open what was there before an import or a removal. */
    function renew() { listing = undefined; clear(); drawBar(); return read(); }
    function clear() { grid?.dispose(); grid = undefined; clearTimeout(codeTimer); main.replaceChildren(); }

    const missingText = "저장하기 전에 표시된 문제를 고치세요.";
    async function review() {
        if (!draft || saving) return;
        applyCode();
        const d = draft;
        if (d.broken) return app.say(missingText,"error");
        let problems: Problem[];
        try { ({problems} = await app.request<{problems: Problem[]}>("dashboardCheck",{kind,doc:d.doc})); }
        catch (error) { return app.say(message(error),"error"); }
        const blocked = problems.some(p => p.level === "error"), fresh = d.item.revision === 0 && !d.item.builtin;
        const changes = fresh ? [] : difference(d.item.doc,d.doc);
        const yes = await dialog<boolean>(root,"변경 검토",close => {
            const save = button("저장",() => close(true),"dash-button main");
            save.disabled = blocked;
            return [fresh ? h("p",{},"새 " + area_[kind] + "로 저장합니다: " + title(d.doc)) : changes.length ? changeList(changes) : h("p",{},"저장된 것과 화면에서 다른 점이 없습니다."),problemList(problems),
                blocked && h("p",{class:"dash-error"},missingText),h("div",{class:"dash-actions"},button("계속 편집",() => close()),save)];
        });
        if (yes) await store(d,d.item.revision);
    }
    async function store(d: Draft, base: number): Promise<void> {
        const sent = d.doc, id = d.item.id, of = {kind,id};
        saving = true;
        draw();
        try {
            const {revision} = await app.request<{revision: number}>("dashboardSave",{...of,base,doc:sent});
            // The editor stayed open while the server worked. What changed since then is a draft on top of what is saved now.
            d.item = {id,revision,builtin:false,doc:sent};
            await app.request("dashboardSelect",of);
            saving = false;
            if (draft === d) {
                applyCode();
                current = id;
                if (changed()) { await read(); app.say("저장했습니다. 저장하는 동안 바꾼 내용은 아직 저장하지 않았습니다."); return; }
                await leave(false);
            }
            app.say("저장했습니다.");
        } catch (error) {
            const {code,details} = error as {code?: string; details?: {revision?: number; doc?: Doc; changes?: Change[]; problems?: Problem[]}};
            if (code !== "changed" || !details || draft !== d) return app.say(message(error) + (details?.problems?.length ? " " + details.problems.filter(p => p.level === "error").map(p => p.message).join(" ") : ""),"error");
            const choice = await dialog<"theirs" | "mine">(root,"다른 화면에서 먼저 저장했습니다",close => [
                h("p",{},details.doc ? "저장된 내용에서 내 내용으로 바뀌는 부분입니다." : "저장된 설정이 삭제됐습니다. 내 내용으로 새로 저장할 수 있습니다."),changeList(details.changes ?? []),
                h("div",{class:"dash-actions"},button("계속 편집",() => close()),button("내 변경을 버리고 저장된 내용 열기",() => close("theirs")),button("내 내용으로 저장",() => close("mine"),"dash-button main"))]);
            if (choice === "mine") return await store(d,details.revision ?? 0);
            if (choice === "theirs") { saving = false; await leave(false); }
        } finally { saving = false; draw(); }
    }

    function widgetSettings(id: string) {
        if (draft?.view !== "visual" || kind !== "dashboard") return;
        const entry = (draft.doc as DashboardDocument).widgets.find(w => w.id === id), info = catalog.widgets.find(w => w.id === entry?.type);
        if (!entry) return;
        const next: Partial<WidgetEntry> = {}, extra = {...entry.settings as object | undefined} as Record<string,unknown>;
        const field = (label: string, input: HTMLElement, hint?: string) => h("label",{class:"dash-field"},h("span",{},label),input,hint && h("small",{class:"dash-quiet"},hint));
        const select = (value: string, choices: [string, string][], set: (value: string) => void) => {
            // A value this page does not offer stays as it is until the user picks another one.
            const s = h("select",{onchange:() => set(s.value)},...(choices.some(([v]) => v === value) ? [] : [h("option",{value},value + " (이 컴퓨터에 없음)")]),...choices.map(([v,l]) => h("option",{value:v},l)));
            s.value = value;
            return s;
        };
        const fields = [field("이름",h("input",{maxLength:100,value:typeof entry.title === "string" ? entry.title : "",placeholder:info?.title ?? entry.type,oninput:e => { next.title = (e.target as HTMLInputElement).value.trim() || undefined; }}))];
        if (info && "automation" in info.source) fields.push(field("실행할 자동화",select(typeof entry.automationId === "string" ? entry.automationId : "",[["","선택 안 함"],...catalog.automations.map(a => [a.id,a.title + (a.enabled ? "" : " (꺼짐)")] as [string,string])],v => { next.automationId = v || undefined; })));
        else if (info && "query" in info.source && info.source.query !== "usage") {
            const range = typeof entry.project === "string" ? entry.project : entry.scope === "project" ? "*" : "";
            fields.push(field("범위",select(range,[["","모든 프로젝트"],["*","현재 선택한 프로젝트"],...catalog.projects.map(p => [p.id,p.name] as [string,string])],v => { next.project = v && v !== "*" ? v : undefined; next.scope = v === "*" ? "project" : undefined; })));
            if (info.source.query !== "graph" && info.source.query !== "attention") fields.push(field("표시할 개수",h("input",{type:"number",min:"1",max:"100",value:entry.limit === undefined ? "" : String(entry.limit),placeholder:"20",oninput:e => {
                const n = (e.target as HTMLInputElement).valueAsNumber; next.limit = Number.isNaN(n) ? undefined : n; }})));
        }
        for (const s of info?.settings ?? []) {
            const set = (value: unknown) => {
                // A removed value means the default. An emptied text replaces a default, so it is kept.
                const removed = value === undefined || value === "" && (s.type !== "text" || s.default === undefined);
                if (removed) delete extra[s.key]; else extra[s.key] = value;
                next.settings = extra;
            };
            const value = extra[s.key] ?? s.default, choices = (s.choices ?? []).map(c => [c,c] as [string,string]);
            fields.push(field(s.title,s.type === "boolean" ? h("input",{type:"checkbox",checked:value === true,onchange:e => set((e.target as HTMLInputElement).checked)})
                    : s.type === "choice" ? select(String(value ?? ""),s.default === undefined ? [["",""],...choices] : choices,set)
                    : h("input",{type:s.type === "number" ? "number" : "text",value:String(value ?? ""),oninput:e => { const i = e.target as HTMLInputElement; set(s.type === "number" ? Number.isNaN(i.valueAsNumber) ? undefined : i.valueAsNumber : i.value); }}),s.description));
        }
        void dialog<boolean>(root,"위젯 설정",close => [...fields,h("div",{class:"dash-actions"},button("취소",() => close()),button("적용",() => close(true),"dash-button main"))])
            .then(yes => { if (yes && Object.keys(next).length && draft) change(updateWidget(draft.doc as DashboardDocument,id,next)); });
    }

    function applyCode() {
        if (draft?.view !== "code") return;
        clearTimeout(codeTimer);
        const parsed = parseCode(draft.text);
        if ("problem" in parsed) { draft.broken = [parsed.problem]; return; }
        const problems = structural(parsed.doc), doc = parsed.doc as Doc;
        if (doc?.id !== draft.item.id) problems.push({level:"error",path:"id",message:"ID는 여기서 바꿀 수 없습니다. 복제하면 새 ID를 씁니다: " + draft.item.id});
        if (problems.length) { draft.broken = problems; return; }
        delete draft.broken;
        if (JSON.stringify(doc) !== JSON.stringify(draft.doc)) { draft.past.push(draft.doc); draft.future = []; draft.doc = doc; }
    }
    function drawCode(d: Draft, replace: boolean) {
        let text = main.querySelector<HTMLTextAreaElement>(".dash-code>textarea"), result = main.querySelector<HTMLElement>(".dash-code>div");
        if (!text || !result) {
            text = h("textarea",{spellcheck:false,ariaLabel:area_[kind] + " 코드",oninput:() => {
                if (!draft) return;
                draft.text = text!.value;
                clearTimeout(codeTimer);
                codeTimer = window.setTimeout(() => { applyCode(); draw(); },250);
            }});
            result = h("div");
            grid?.dispose(); grid = undefined;
            main.replaceChildren(h("div",{class:"dash-code"},text,result));
            replace = true;
        }
        if (replace) text.value = d.text;
        const problems = d.broken ?? check(d.doc).filter(p => p.level === "warning" || p.missing !== undefined);
        const head = problemList(problems) || h("p",{class:"dash-quiet"},"문제가 없습니다. 아래는 예시 데이터로 그린 미리보기입니다.");
        if (kind === "dashboard") {
            if (!grid) { grid = createGrid(app,{mode:"sample"}); result.replaceChildren(h("div"),grid.element); }
            grid.draw(d.doc as DashboardDocument,catalog);
            result.firstElementChild!.replaceChildren(head);
        } else { const scheme = createScheme(titles()); scheme.draw(d.doc as LayoutDocument); result.replaceChildren(head,scheme.element); }
    }
    let scheme: ReturnType<typeof createScheme> | undefined;
    function draw(replace = false) {
        drawBar();
        const shown = draft?.doc ?? item()?.doc;
        if (!shown) return;
        if (draft?.view === "code") return drawCode(draft,replace);
        if (kind === "layout") {
            if (!scheme || !main.contains(scheme.element)) { scheme = createScheme(titles(),draft ? change : undefined); main.replaceChildren(scheme.element,scheme.status); }
            return scheme.draw(shown as LayoutDocument);
        }
        if (!grid) {
            grid = createGrid(app,draft ? {mode:"edit",change,settings:widgetSettings} : {mode:"live"});
            main.replaceChildren(grid.element,grid.status);
            grid.setScope(scope);
            grid.setVisible(visible);
        }
        grid.draw(shown as DashboardDocument,catalog);
        if (!(shown as DashboardDocument).widgets.length && !main.querySelector(".dash-empty")) main.append(h("p",{class:"dash-empty"},draft ? "위젯 추가에서 표시할 내용을 고르세요." : "위젯이 없습니다. 편집에서 추가하세요."));
        else if ((shown as DashboardDocument).widgets.length) main.querySelector(":scope>.dash-empty")?.remove();
    }
    function drawBar() {
        const now = item(), d = draft;
        name.hidden = !d;
        note.hidden = !d;
        if (d) {
            name.disabled = d.view === "code";
            name.placeholder = d.doc.id;
            if (!typing && name.value !== (d.doc.title ?? "")) name.value = d.doc.title ?? "";
            const text = d.view === "code" ? "코드와 화면은 같은 설정을 편집합니다. 모르는 항목도 그대로 보관합니다." : root.classList.contains("dash-narrow") && kind === "dashboard" ? "좁은 화면에서는 끌어서 옮길 수 없습니다. 위젯을 선택하고 화살표 키를 쓰거나 창을 넓히세요."
                : kind === "dashboard" ? "제목을 끌어 옮기고 오른쪽 아래를 끌어 크기를 바꿉니다. 편집 중에는 예시 데이터를 표시하며 버튼은 작동하지 않습니다." : "패널을 다른 묶음으로 끌거나 가장자리에 놓아 화면을 나눕니다.";
            if (note.textContent !== text) note.textContent = text;
        }
        const addable: [string,string][] = !d ? [] : kind === "dashboard" ? catalog.widgets.filter(w => w.available).map(w => [w.id,w.title])
            : [...titles()].filter(([id]) => !panelsOf((d.doc as LayoutDocument).root).includes(id));
        const state = {undo:Boolean(d && (d.past.length || d.broken)),redo:Boolean(d?.future.length),save:!saving && changed()};
        const key = JSON.stringify(d ? [edits,kind,d.view,saving,state,addable] : [kind,now?.id,now?.revision,listing?.items.map(i => [i.id,title(i.doc)])]);
        if (key === shownBar) return;
        shownBar = key;
        const focus = rest.contains(document.activeElement) ? document.activeElement?.getAttribute("data-key") : undefined, mark = <T extends HTMLElement>(key: string, e: T) => { e.dataset.key = key; return e; };
        if (!d) {
            const kinds = (["dashboard","layout"] as const).map(k => { const b = mark("k" + k,button(area_[k],() => { if (kind !== k) { kind = k; current = ""; listing = undefined; clear(); void read(); } })); b.ariaPressed = String(kind === k); return b; });
            const pick = mark("pick",h("select",{ariaLabel:area_[kind] + " 선택",onchange:() => { current = pick.value; clear(); draw(); void app.request("dashboardSelect",{kind,id:current}).catch(error => app.say(message(error),"error")); }},...(listing?.items ?? []).map(i => h("option",{value:i.id},title(i.doc)))));
            if (now) pick.value = now.id;
            const actions = [button("편집",() => now && edit(now),"dash-button main"),button("코드",() => now && edit(now,"code")),button("복제",() => {
                if (!now) return;
                const doc = duplicate(now.doc,listing!.items.map(i => i.id));
                edit({id:doc.id,revision:0,builtin:false,doc});
            }),button("내보내기",() => now && void exportFile(app,now.id,{kind,id:now.id})),button("가져오기",() => void (async () => {
                const other = kind === "dashboard" ? "layout" : "dashboard";
                let rest: string[];
                try { rest = (await app.request<Listing>("dashboardList",{kind:other})).items.map(i => i.id); } catch (error) { return app.say(message(error),"error"); }
                if (await importFile(root,app,k => k === kind ? listing!.items.map(i => i.id) : [...rest],catalog)) await renew();
            })()),now && !now.builtin && button(now.id === listing!.standard.id ? "기본값으로" : "삭제",() => void (async () => {
                const reset = now.id === listing!.standard.id;
                if (reset) { edit(now); return change(listing!.standard); } // reviewed and undone like any other change
                if (!await app.confirm({title:"삭제할까요?",text:title(now.doc) + " 설정을 삭제합니다. 세션과 자동화는 그대로 둡니다.",action:"삭제",danger:true})) return;
                try { await app.request("dashboardRemove",{kind,id:now.id,base:now.revision}); current = ""; await renew(); }
                catch (error) { app.say(message(error),"error"); }
            })())].filter((b): b is HTMLButtonElement => Boolean(b));
            for (const [i,b] of actions.entries()) mark("a" + i,b).disabled = !now;
            rest.replaceChildren(...kinds,pick,h("span",{class:"dash-space"}),...actions);
        } else {
            const add = mark("add",h("select",{ariaLabel:kind === "dashboard" ? "위젯 추가" : "패널 추가",hidden:d.view === "code",onchange:() => {
                const type = add.value;
                add.value = ""; // the same entry can be added again
                if (kind === "layout") return change({...d.doc,root:movePanel((d.doc as LayoutDocument).root,type,[],"right")} as Doc);
                const info = catalog.widgets.find(w => w.id === type);
                if (info) change(addWidget(d.doc as DashboardDocument,type,[Math.max(info.minimum[0],Math.min(4,(d.doc as DashboardDocument).columns)),info.minimum[1] + (info.id === "ccc.action" ? 0 : 1)]));
            }},h("option",{value:""},kind === "dashboard" ? "위젯 추가…" : "패널 추가…"),...addable.map(([id,label]) => h("option",{value:id},label))));
            const undo = mark("undo",button("실행 취소",() => step(true))), redo = mark("redo",button("다시 실행",() => step(false)));
            undo.disabled = !state.undo; redo.disabled = !state.redo;
            const views = (["visual","code"] as const).map(v => { const b = mark("v" + v,button(v === "visual" ? "화면" : "코드",() => {
                if (d.view === v) return;
                applyCode();
                if (d.broken) return app.say("코드의 문제를 고치거나 실행 취소로 되돌린 뒤 화면으로 바꾸세요.","error"), draw();
                d.view = v; d.text = formatDocument(d.doc); clear(); draw();
            })); b.ariaPressed = String(d.view === v); return b; });
            const save = mark("save",button(saving ? "저장하는 중…" : "변경 검토",() => void review(),"dash-button main"));
            save.disabled = !state.save;
            rest.replaceChildren(...views,add,undo,redo,h("span",{class:"dash-space"}),mark("reset",button("기본값",() => listing && change({...listing.standard,id:d.doc.id,...(d.item.id === listing.standard.id ? {} : {title:d.doc.title})} as Doc))),mark("end",button("편집 끝내기",() => void leave())),save);
        }
        if (focus) rest.querySelector<HTMLElement>('[data-key="' + focus + '"]')?.focus();
    }
    /** One reading at a time. It ends for everybody who asked only when the newest state is there. */
    function read(): Promise<void> {
        if (reading) again = true; else reading = readAll();
        return reading;
    }
    async function readAll() {
        try {
            do {
                again = false;
                const wanted = kind;
                const [next,about] = await Promise.all([app.request<Listing>("dashboardList",{kind:wanted}),app.request<Catalog>("dashboardCatalog")]);
                const issues = about.widgets.find(w => w.id === "ccc.issues");
                if (issues?.available) issues.available = await issuesConnected(app);
                if (wanted !== kind) again = true;
                if (again) continue; // something changed meanwhile, so this is not the newest state
                if (JSON.stringify(catalog.panels) !== JSON.stringify(about.panels)) scheme = undefined; // it knows the former titles
                listing = next;
                catalog = about;
                if (!draft && !next.items.some(i => i.id === current)) current = next.selected;
            } while (again);
            if (draft && (kind !== "layout" || scheme)) drawBar(); else draw();
        } catch (error) {
            if (listing) app.say(message(error),"error");
            else main.replaceChildren(h("p",{class:"dash-empty"},message(error)),button("다시 시도",() => void read()));
        } finally { reading = undefined; }
    }
    const keys = (event: KeyboardEvent) => {
        if (!draft || event.isComposing || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z" || (event.target as HTMLElement).matches("input,textarea,select")) return;
        event.preventDefault();
        step(!event.shiftKey);
    };
    root.addEventListener("keydown",keys);
    const observer = new ResizeObserver(() => { const narrow = root.clientWidth > 0 && root.clientWidth < 700; if (root.classList.contains("dash-narrow") !== narrow) { root.classList.toggle("dash-narrow",narrow); drawBar(); } });
    observer.observe(root);
    const unwatch = app.onEvents(["dashboard.changed","project.changed","automation.rules","extension.changed","integration.changed"],() => { if (visible) void read(); });
    return {
        setVisible(next) { if (next === visible) return; visible = next; grid?.setVisible(next); if (next) void read(); },
        setScope(next) { scope = next; grid?.setScope(next); },
        dirty: () => { if (draft?.view === "code") applyCode(); return changed(); },
        dispose() { observer.disconnect(); unwatch(); root.removeEventListener("keydown",keys); clear(); draft = undefined; root.replaceChildren(); root.classList.remove("dash-root","dash-narrow"); },
    };
};
