import { addWidget, checkDashboard, checkLayout, difference, duplicate, formatDocument, movePanel, panelsOf, parseCode, sameDocument, updateWidget,
    type Change, type DashboardDocument, type Kind, type Known, type LayoutDocument, type Problem, type WidgetEntry } from "../../src/dashboard/domain/index.js";
import type { App, Panel, PanelModule, Scope } from "../app/contract";
import { explain } from "../app/errors";
import { createReading } from "../app/reading";
import { button, dialog, empty, field, form, h, iconButton, input, menu, select, setButton, setOptions, textarea, toggle, type Child,
    type MenuItem, type Option } from "../ui";
import { issuesConnected } from "../integrations/model";
import { refuse } from "./failure";
import { createGrid, type Grid } from "./grid";
import "./icons";
import { changeList, exportFile, importFile, problemList } from "./review";
import { createScheme, panelTitles } from "./scheme";
import "./panel.css";
import { type Catalog } from "./widgets";

type Doc = DashboardDocument | LayoutDocument;
interface Item { id: string; revision: number; builtin: boolean; doc: Doc }
interface Listing { items: Item[]; selected: string; standard: Doc }
/** One edit. Every step is a whole document, so undo also brings back what the code view changed. */
interface Draft { item: Item; doc: Doc; past: Doc[]; future: Doc[]; view: "visual" | "code"; text: string; broken?: Problem[] }
const kinds: [Kind, string][] = [["dashboard","대시보드"],["layout","화면 배치"]], area = Object.fromEntries(kinds) as Record<Kind,string>;
/** A value that this page does not offer stays as it is until the user picks another one. */
const withValue = (value: string, options: Option[]): Option[] =>
    options.some(o => o.value === value) ? options : [{value,label:value + " (이 컴퓨터에 없음)"},...options];
const missingText = "저장하기 전에 표시된 문제를 고치세요.";

export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, first: Scope): Panel => {
    let kind: Kind = "dashboard", scope = first, visible = false, saving = false;
    /** Counts up when what was read before must not be used any more. */
    let edition = 0;
    let draft: Draft | undefined, grid: Grid | undefined, scheme: ReturnType<typeof createScheme> | undefined;
    let listing: Listing | undefined, catalog: Catalog = {widgets:[],automations:[],projects:[]}, current = "", codeTimer = 0, typing = false;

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
    const save = button("변경 검토",() => review(),{kind:"main"});
    const editBar = h("div",{class:"dash-bar",hidden:true},name,
        h("div",{class:"dash-switch",attrs:{role:"group","aria-label":"편집 방법"}},...views.map(([,b]) => b)),
        add,h("div",{class:"dash-switch"},undo,redo),
        h("div",{class:"dash-end"},button("기본값",toStandard,{kind:"quiet"}),button("편집 끝내기",() => leave().then(() => {})),save));
    const note = h("p",{class:"dash-note ui-quiet",hidden:true}), problem = h("div"), main = h("div",{class:"dash-main"});
    const frame = h("div",{class:"dash-root"},viewBar,editBar,note,problem,main);
    root.replaceChildren(frame);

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
        void app.change({about:"고른 " + area[kind],done:() => undefined,run:send => send("dashboardSelect",of)}).catch(error => app.failed(error));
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
        const other = kind === "dashboard" ? "layout" : "dashboard";
        try {
            const elsewhere = (await app.request<Listing>("dashboardList",{kind:other})).items.map(i => i.id);
            const here = listing?.items.map(i => i.id) ?? [];
            if (await importFile(app,k => k === kind ? here : [...elsewhere],catalog)) await renew();
        } catch (error) { app.failed(error,{again:importHere}); }
    }
    async function remove(now: Item) {
        const text = title(now.doc) + " 설정을 삭제합니다. 세션과 자동화는 그대로 둡니다.";
        if (!await app.confirm({title:"삭제할까요?",text,action:"삭제",danger:true})) return;
        const of = {kind,id:now.id,base:now.revision};
        try { await app.change({about:area[kind] + " ‘" + title(now.doc) + "’",done:() => "삭제했습니다.",run:send => send("dashboardRemove",of)}); }
        catch (error) { return app.failed(error,{check:renew}); }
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
        if (!info) return;
        const [width,height] = info.minimum;
        change(addWidget(doc,type,[Math.max(width,Math.min(4,doc.columns)),height + (info.id === "ccc.action" ? 0 : 1)]));
    }
    function toStandard() {
        if (!draft || !listing) return;
        const {standard} = listing, own = draft.item.id === standard.id ? {} : {title:draft.doc.title};
        change({...standard,id:draft.doc.id,...own} as Doc);
    }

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
        typing = false;
        draft = {item:from,doc:from.doc,past:[],future:[],view,text:formatDocument(from.doc)};
        clear();
        draw();
    }
    async function leave(ask = true) {
        const question = {title:"저장하지 않은 변경이 있습니다",text:"편집을 끝내면 저장하지 않은 변경을 잃습니다.",action:"변경 버리기",danger:true};
        if (ask && changed() && !await app.confirm(question)) return false;
        draft = undefined;
        await renew();
        return true;
    }
    /** Until the lists are read again nobody can open what was there before a save, an import or a removal. */
    function renew() {
        edition++;
        return lists.refresh();
    }
    function clear() { grid?.dispose(); grid = undefined; clearTimeout(codeTimer); main.replaceChildren(); }

    async function review() {
        if (!draft || saving) return;
        applyCode();
        const d = draft;
        if (d.broken) return refuse(app,missingText);
        let problems: Problem[];
        try { ({problems} = await app.request<{problems: Problem[]}>("dashboardCheck",{kind,doc:d.doc})); }
        catch (error) { return app.failed(error,{again:review}); }
        const blocked = problems.some(p => p.level === "error") ? missingText : "", fresh = isNew(d.item);
        const changes = fresh ? [] : difference(d.item.doc,d.doc);
        const summary = fresh ? h("p",{},"새 " + area[kind] + "로 저장합니다: " + title(d.doc))
            : changes.length ? changeList(changes) : h("p",{},"저장된 것과 화면에서 다른 점이 없습니다.");
        const yes = await dialog<boolean>("변경 검토",close => [summary,problemList(problems),blocked && h("p",{class:"ui-problem"},blocked),
            h("div",{class:"ui-actions end"},button("계속 편집",() => close()),button("저장",() => close(true),{kind:"main",blocked}))]);
        // The answer is not awaited by the button: its own label tells about the save.
        if (yes) void store(d,d.item.revision);
    }
    async function store(d: Draft, base: number): Promise<void> {
        const sent = d.doc, id = d.item.id, of = {kind,id};
        saving = true;
        draw();
        try {
            const {told} = await app.change({about:area[kind] + " ‘" + title(sent) + "’",done:() => "저장했습니다.",async run(send) {
                const {revision} = await send<{revision: number}>("dashboardSave",{...of,base,doc:sent});
                // The editor stayed open while the server worked. What changed since then is a draft on top of what is saved now.
                d.item = {id,revision,builtin:false,doc:sent};
                await send("dashboardSelect",of);
            }});
            saving = false;
            if (draft === d) {
                applyCode();
                current = id;
                if (changed()) {
                    await lists.refresh();
                    app.say("저장했습니다. 저장하는 동안 바꾼 내용은 아직 저장하지 않았습니다.");
                    return;
                }
                await leave(false);
            }
            if (!told) app.say("저장했습니다.");
        } catch (error) {
            // The page has told it. The draft stays for when the user comes back.
            if (!explain(error)) return;
            const {code,details} = error as {code?: string; details?: {revision?: number; doc?: Doc; changes?: Change[]; problems?: Problem[]}};
            if (code !== "changed" || !details || draft !== d) {
                const reasons = (details?.problems ?? []).filter(p => p.level === "error").map(p => p.message);
                return reasons.length ? refuse(app,reasons.join(" ")) : app.failed(error,{check:lists.refresh});
            }
            const text = details.doc ? "저장된 내용에서 내 내용으로 바뀌는 부분입니다." : "저장된 설정이 삭제됐습니다. 내 내용으로 새로 저장할 수 있습니다.";
            const choice = await dialog<"theirs" | "mine">("다른 화면에서 먼저 저장했습니다",close => [h("p",{},text),changeList(details.changes ?? []),
                h("div",{class:"ui-actions end"},button("계속 편집",() => close()),button("내 변경을 버리고 저장된 내용 열기",() => close("theirs")),
                    button("내 내용으로 저장",() => close("mine"),{kind:"main"}))],{wide:true});
            if (choice === "mine") return await store(d,details.revision ?? 0);
            if (choice === "theirs") { saving = false; await leave(false); }
        } finally { saving = false; draw(); }
    }

    function widgetSettings(id: string) {
        if (draft?.view !== "visual" || kind !== "dashboard") return;
        const entry = (draft.doc as DashboardDocument).widgets.find(w => w.id === id), info = catalog.widgets.find(w => w.id === entry?.type);
        if (!entry) return;
        const next: Partial<WidgetEntry> = {}, extra = {...entry.settings as object | undefined} as Record<string,unknown>;
        const fields: Child[] = [field("이름",input({max:100,value:typeof entry.title === "string" ? entry.title : "",placeholder:info?.title ?? entry.type,
            oninput(value) { next.title = value.trim() || undefined; }})).root];
        /** Why the entered number of rows cannot be used. */
        let limitProblem = () => "";
        if (info && "automation" in info.source) {
            const rules = [{value:"",label:"선택 안 함"},...catalog.automations.map(a => ({value:a.id,label:a.title + (a.enabled ? "" : " (꺼짐)")}))];
            const value = typeof entry.automationId === "string" ? entry.automationId : "";
            fields.push(field("실행할 자동화",select(withValue(value,rules),{value,onchange(v) { next.automationId = v || undefined; }})).root);
        }
        else if (info && "view" in info.source) {
            const value = typeof entry.project === "string" ? entry.project : "";
            const ranges = [{value:"",label:"현재 선택한 프로젝트"},...catalog.projects.map(p => ({value:p.id,label:p.name}))];
            fields.push(field("프로젝트",select(withValue(value,ranges),{value,onchange(v) { next.project = v || undefined; }}),
                {hint:"이 플러그인을 켠 프로젝트에서만 표시됩니다."}).root);
        }
        else if (info && "query" in info.source && info.source.query !== "usage") {
            const {query} = info.source, value = typeof entry.project === "string" ? entry.project : entry.scope === "project" ? "*" : "";
            const ranges = [{value:"",label:"모든 프로젝트"},{value:"*",label:"현재 선택한 프로젝트"},...catalog.projects.map(p => ({value:p.id,label:p.name}))];
            fields.push(field("범위",select(withValue(value,ranges),{value,onchange(v) {
                next.project = v && v !== "*" ? v : undefined;
                next.scope = v === "*" ? "project" : undefined;
            }})).root);
            if (query !== "graph" && query !== "attention") {
                const rows = input({type:"number",value:entry.limit === undefined ? "" : String(entry.limit),placeholder:"20",oninput() {
                    const n = rows.valueAsNumber;
                    next.limit = Number.isNaN(n) ? undefined : n;
                    shown.error();
                }});
                const shown = field("표시할 개수",rows,{hint:"1에서 100까지. 비우면 20개입니다."});
                limitProblem = () => {
                    const n = rows.valueAsNumber, fits = rows.validity.valid && (Number.isNaN(n) || Number.isInteger(n) && n >= 1 && n <= 100);
                    const text = fits ? "" : "1에서 100 사이의 숫자를 입력하세요.";
                    shown.error(text);
                    if (text) rows.focus();
                    return text;
                };
                fields.push(shown.root);
            }
        }
        for (const s of info?.settings ?? []) {
            const set = (value: unknown) => {
                // A removed value means the default. An emptied text replaces a default, so it is kept.
                const removed = value === undefined || value === "" && (s.type !== "text" || s.default === undefined);
                if (removed) delete extra[s.key]; else extra[s.key] = value;
                next.settings = extra;
            };
            const value = extra[s.key] ?? s.default, choices = (s.choices ?? []).map(c => ({value:c,label:c}));
            if (s.type === "boolean") fields.push(toggle(s.title,{checked:value === true,onchange:set}),
                s.description && h("p",{class:"ui-quiet"},s.description));
            else if (s.type === "choice") fields.push(field(s.title,select(withValue(String(value ?? ""),s.default === undefined ? [{value:"",label:""},...choices] : choices),
                {value:String(value ?? ""),onchange:set}),{hint:s.description}).root);
            else {
                const box = input({type:s.type === "number" ? "number" : "text",value:String(value ?? ""),
                    oninput:text => set(s.type === "number" ? Number.isNaN(box.valueAsNumber) ? undefined : box.valueAsNumber : text)});
                fields.push(field(s.title,box,{hint:s.description}).root);
            }
        }
        const invalid = new Error("The field says it.");
        void form({title:"위젯 설정",action:"적용",body:fields,submit() { if (limitProblem()) throw invalid; },failed:() => undefined})
            .then(yes => { if (yes && Object.keys(next).length && draft) change(updateWidget(draft.doc as DashboardDocument,id,next)); });
    }

    function applyCode() {
        if (draft?.view !== "code") return;
        clearTimeout(codeTimer);
        const parsed = parseCode(draft.text);
        if ("problem" in parsed) { draft.broken = [parsed.problem]; return; }
        const problems = structural(parsed.doc), doc = parsed.doc as Doc;
        const renamed = "ID는 여기서 바꿀 수 없습니다. 복제하면 새 ID를 씁니다: " + draft.item.id;
        if (doc?.id !== draft.item.id) problems.push({level:"error",path:"id",message:renamed});
        if (problems.length) { draft.broken = problems; return; }
        delete draft.broken;
        if (JSON.stringify(doc) !== JSON.stringify(draft.doc)) { draft.past.push(draft.doc); draft.future = []; draft.doc = doc; }
    }
    function drawCode(d: Draft, replace: boolean) {
        let text = main.querySelector<HTMLTextAreaElement>(".dash-code>textarea");
        let result = main.querySelector<HTMLElement>(".dash-code>div");
        if (!text || !result) {
            text = textarea({code:true,label:area[kind] + " 코드",oninput(value) {
                if (!draft) return;
                draft.text = value;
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
        const head = problemList(problems) || h("p",{class:"ui-quiet"},"문제가 없습니다. 아래는 예시 데이터로 그린 미리보기입니다.");
        if (kind === "dashboard") {
            if (!grid) { grid = createGrid(app,{mode:"sample"}); result.replaceChildren(h("div"),grid.element); }
            grid.draw(d.doc as DashboardDocument,catalog);
            result.firstElementChild!.replaceChildren(head);
        } else { const scheme = createScheme(titles()); scheme.draw(d.doc as LayoutDocument); result.replaceChildren(head,scheme.element); }
    }
    function draw(replace = false) {
        drawBar();
        const shown = draft?.doc ?? item()?.doc;
        if (!shown) return;
        if (draft?.view === "code") return drawCode(draft,replace);
        if (kind === "layout") {
            if (!scheme || !main.contains(scheme.element)) {
                scheme = createScheme(titles(),draft ? change : undefined);
                main.replaceChildren(scheme.element,scheme.status);
            }
            return scheme.draw(shown as LayoutDocument);
        }
        if (!grid) {
            grid = createGrid(app,draft ? {mode:"edit",change,settings:widgetSettings} : {mode:"live"});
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
    function offer(list: HTMLSelectElement, options: Option[], value: string) {
        const key = JSON.stringify(options);
        if (list.dataset.offered !== key) setOptions(list,options,value);
        list.dataset.offered = key;
        if (list.value !== value) list.value = value;
    }
    function drawBar() {
        const now = item(), d = draft;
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
            listing = now?.next;
            if (!now) {
                clear();
                return drawBar();
            }
            const {next,about} = now;
            if (JSON.stringify(catalog.panels) !== JSON.stringify(about.panels)) scheme = undefined; // it knows the former titles
            catalog = about;
            if (!draft && !next.items.some(i => i.id === current)) current = next.selected;
            if (draft && (kind !== "layout" || scheme)) drawBar(); else draw();
        }});
    const keys = (event: KeyboardEvent) => {
        const wanted = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !event.isComposing;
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
        dirty() { if (draft?.view === "code") applyCode(); return changed(); },
        dispose() {
            observer.disconnect();
            clear();
            draft = undefined;
            root.replaceChildren();
        },
    });
};
