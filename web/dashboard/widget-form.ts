import { isObject, updateWidget, type DashboardDocument, type WidgetEntry, type WidgetInfo } from "../../src/dashboard/domain/index.js";
import { field, form, h, input, select, toggle, type Child, type Option } from "../ui";
import { newId } from "../ui/element";
import type { Catalog } from "./widgets";

/** Widget edits returned by `askWidget`: top-level fields (`undefined` removes) and per-key `settings` updates (`undefined` removes a key). */
export type WidgetChange = Omit<Partial<WidgetEntry>,"settings"> & {settings?: Record<string,unknown>};

/** Applies a `WidgetChange` onto a widget in `doc`, merging changed `settings` keys into its current settings. */
export function applyWidgetChange(doc: DashboardDocument, id: string, change: WidgetChange): DashboardDocument {
    const {settings,...fields} = change;
    if (!settings) return updateWidget(doc,id,fields);
    const current = doc.widgets.find(w => w.id === id);
    if (!current) return doc;
    const merged: Record<string,unknown> = isObject(current.settings) ? {...current.settings} : {};
    for (const [key,value] of Object.entries(settings)) {
        if (value === undefined) delete merged[key];
        else merged[key] = value;
    }
    const patch: Partial<WidgetEntry> = {...fields};
    if (Object.keys(merged).length || current.settings !== undefined) patch.settings = merged;
    return updateWidget(doc,id,patch);
}

/** A value that this page does not offer stays as it is until the user picks another one. */
const withValue = (value: string, options: Option[]): Option[] =>
    options.some(o => o.value === value) ? options : [{value,label:"알 수 없는 항목 (이 컴퓨터에 없음)"},...options];
/** How large a new widget is. */
export const firstSize = ({id,minimum:[width,height]}: Pick<WidgetInfo,"id" | "minimum">, columns: number): [number, number] =>
    [Math.max(width,Math.min(4,columns)),height + (id === "ccc.action" ? 0 : 1)];
/** Asks what a widget shows. `home`: ID of the arrangement that holds it, because widgets of two of them can have the same ID. Resolves with what the user changed, if anything. */
export async function askWidget(entry: WidgetEntry, catalog: Catalog, home: string, {inHome = false,signal}: {inHome?: boolean; signal?: AbortSignal} = {}): Promise<WidgetChange | undefined> {
    const info = catalog.widgets.find(w => w.id === entry.type);
    const next: WidgetChange = {}, initialSettings = isObject(entry.settings) ? entry.settings : {}, settingsDelta: Record<string,unknown> = {};
    const setField = <K extends keyof Omit<WidgetEntry,"settings">>(key: K, value: WidgetEntry[K] | undefined, initialValue: WidgetEntry[K] | undefined) => {
        if (Object.is(value,initialValue)) delete next[key];
        else next[key] = value;
    };
    const initialTitle = typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : undefined;
    const fields: Child[] = [field("이름",input({max:100,value:typeof entry.title === "string" ? entry.title : "",placeholder:info?.title ?? "위젯",
        oninput(value) { setField("title",value.trim() || undefined,initialTitle); }})).root];
    /** Validation checks for numeric inputs before submit. */
    const validators: (() => HTMLElement | undefined)[] = [];
    let numberControl: HTMLInputElement | undefined;
    if (info && "automation" in info.source) {
        const rules = [{value:"",label:"선택 안 함"},...catalog.automations.map(a => ({value:a.id,label:a.title + (a.enabled ? "" : " (꺼짐)")}))];
        const value = typeof entry.automationId === "string" ? entry.automationId : "";
        const initialAuto = value || undefined;
        fields.push(field("실행할 자동화",select(withValue(value,rules),{value,onchange(v) { setField("automationId",v || undefined,initialAuto); }})).root);
    }
    else if (info && "view" in info.source) {
        const value = typeof entry.project === "string" ? entry.project : "";
        const initialProject = value || undefined;
        const options = catalog.projects.map(p => ({value:p.id,label:p.name}));
        const ranges = inHome ? (value ? withValue(value,options) : [{value:"",label:"선택 안 함"},...options])
            : withValue(value,[{value:"",label:"현재 선택한 프로젝트"},...options]);
        fields.push(field("프로젝트",select(ranges,{value,onchange(v) { setField("project",v || undefined,initialProject); }}),
            {hint:"이 플러그인을 켠 프로젝트에서만 표시됩니다."}).root);
    }
    else if (info && "query" in info.source && info.source.query !== "usage") {
        const {query} = info.source, value = typeof entry.project === "string" ? entry.project : entry.scope === "project" ? "*" : "";
        const initialProject = value && value !== "*" ? value : undefined, initialScope = value === "*" ? "project" as const : undefined;
        const ranges = [{value:"",label:"모든 프로젝트"},...(!inHome || value === "*" ? [{value:"*",label:"현재 선택한 프로젝트"}] : []),...catalog.projects.map(p => ({value:p.id,label:p.name}))];
        fields.push(field("범위",select(withValue(value,ranges),{value,onchange(v) {
            setField("project",v && v !== "*" ? v : undefined,initialProject);
            setField("scope",v === "*" ? "project" : undefined,initialScope);
        }})).root);
        if (query !== "graph" && query !== "attention") {
            const rows = input({type:"number",value:entry.limit === undefined ? "" : String(entry.limit),placeholder:"20",oninput() {
                const n = rows.valueAsNumber;
                setField("limit",Number.isNaN(n) ? undefined : n,entry.limit);
                shown.error();
            }});
            const shown = field("표시할 개수",rows,{hint:"1에서 100까지. 비우면 20개입니다."});
            numberControl ??= rows;
            validators.push(() => {
                const n = rows.valueAsNumber;
                const valid = rows.validity ? rows.validity.valid : true;
                const fits = valid && (rows.value.trim() === "" || Number.isInteger(n) && n >= 1 && n <= 100);
                const text = fits ? "" : "1에서 100 사이의 숫자를 입력하세요.";
                shown.error(text);
                return text ? rows : undefined;
            });
            fields.push(shown.root);
        }
    }
    for (const s of info?.settings ?? []) {
        const rawInitial = initialSettings[s.key];
        const value = rawInitial ?? s.default, choices = (s.choices ?? []).map(c => ({value:c,label:c}));
        const initialDisplayed = s.type === "boolean" ? value === true : value;
        const set = (nextVal: unknown) => {
            // A removed value means the default. An emptied text replaces a default, so it is kept.
            const removed = nextVal === undefined || nextVal === "" && (s.type !== "text" || s.default === undefined);
            const stored = removed ? undefined : nextVal;
            const sameAsInitial = removed ? rawInitial === undefined : Object.is(stored,initialDisplayed);
            if (sameAsInitial) delete settingsDelta[s.key];
            else settingsDelta[s.key] = stored;
        };
        if (s.type === "boolean") {
            const control = toggle(s.title,{checked:value === true,onchange:set});
            const note = s.description ? h("p",{id:newId(),class:"ui-quiet"},s.description) : undefined;
            if (note) control.querySelector("input")?.setAttribute("aria-describedby",note.id);
            fields.push(control,note);
        }
        else if (s.type === "choice") fields.push(field(s.title,select(withValue(String(value ?? ""),s.default === undefined ? [{value:"",label:""},...choices] : choices),
            {value:String(value ?? ""),onchange:set}),{hint:s.description}).root);
        else if (s.type === "number") {
            const box = input({type:"number",value:String(value ?? ""),oninput(text) {
                shown.error();
                const bad = !!box.validity?.badInput;
                const trimmed = text.trim(), parsed = trimmed ? Number(trimmed) : undefined;
                set(!bad && parsed !== undefined && Number.isFinite(parsed) ? parsed : undefined);
            }});
            box.step = "any";
            numberControl ??= box;
            const shown = field(s.title,box,{hint:s.description});
            validators.push(() => {
                const bad = !!box.validity?.badInput || (box.validity ? !box.validity.valid : false) || (box.value.trim() !== "" && !Number.isFinite(Number(box.value)));
                const text = bad ? "유효한 숫자를 입력하세요." : "";
                shown.error(text);
                return text ? box : undefined;
            });
            fields.push(shown.root);
        } else {
            const box = input({type:"text",value:String(value ?? ""),oninput:text => set(text)});
            fields.push(field(s.title,box,{hint:s.description}).root);
        }
    }
    const invalid = new Error("The field says it.");
    if (numberControl) queueMicrotask(() => {
        const f = numberControl?.form ?? numberControl?.closest?.("form");
        if (f) f.noValidate = true;
    });
    const yes = await form({title:"위젯 설정",about:home + " " + entry.id,action:"적용",signal,body:fields,submit() {
        let firstBad: HTMLElement | undefined;
        for (const check of validators) {
            const bad = check();
            if (bad && !firstBad) firstBad = bad;
        }
        if (firstBad) { firstBad.focus(); throw invalid; }
    },failed:() => undefined});
    if (!yes) return undefined;
    if (Object.keys(settingsDelta).length) next.settings = settingsDelta;
    return Object.keys(next).length ? next : undefined;
}
