import type { WidgetEntry, WidgetInfo } from "../../src/dashboard/domain/index.js";
import { field, form, h, input, select, toggle, type Child, type Option } from "../ui";
import type { Catalog } from "./widgets";

/** A value that this page does not offer stays as it is until the user picks another one. */
const withValue = (value: string, options: Option[]): Option[] =>
    options.some(o => o.value === value) ? options : [{value,label:"알 수 없는 항목 (이 컴퓨터에 없음)"},...options];
/** How large a new widget is. */
export const firstSize = ({id,minimum:[width,height]}: Pick<WidgetInfo,"id" | "minimum">, columns: number): [number, number] =>
    [Math.max(width,Math.min(4,columns)),height + (id === "ccc.action" ? 0 : 1)];
/** Asks what a widget shows. `home`: ID of the arrangement that holds it, because widgets of two of them can have the same ID. Resolves with what the user changed, if anything. */
export async function askWidget(entry: WidgetEntry, catalog: Catalog, home: string, {inHome = false}: {inHome?: boolean} = {}): Promise<Partial<WidgetEntry> | undefined> {
    const info = catalog.widgets.find(w => w.id === entry.type);
    const next: Partial<WidgetEntry> = {}, extra = {...entry.settings as object | undefined} as Record<string,unknown>;
    const fields: Child[] = [field("이름",input({max:100,value:typeof entry.title === "string" ? entry.title : "",placeholder:info?.title ?? "위젯",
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
        const options = catalog.projects.map(p => ({value:p.id,label:p.name}));
        const ranges = inHome ? (value ? withValue(value,options) : [{value:"",label:"선택 안 함"},...options])
            : withValue(value,[{value:"",label:"현재 선택한 프로젝트"},...options]);
        fields.push(field("프로젝트",select(ranges,{value,onchange(v) { next.project = v || undefined; }}),
            {hint:"이 플러그인을 켠 프로젝트에서만 표시됩니다."}).root);
    }
    else if (info && "query" in info.source && info.source.query !== "usage") {
        const {query} = info.source, value = typeof entry.project === "string" ? entry.project : entry.scope === "project" ? "*" : "";
        const ranges = [{value:"",label:"모든 프로젝트"},...(!inHome || value === "*" ? [{value:"*",label:"현재 선택한 프로젝트"}] : []),...catalog.projects.map(p => ({value:p.id,label:p.name}))];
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
    const yes = await form({title:"위젯 설정",about:home + " " + entry.id,action:"적용",body:fields,submit() { if (limitProblem()) throw invalid; },failed:() => undefined});
    return yes && Object.keys(next).length ? next : undefined;
}
