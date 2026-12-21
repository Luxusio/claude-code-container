/** The one settings model. Drag and drop and the code view both edit this document. The page uses the same module. */
export type Kind = "dashboard" | "layout";
export type Rect = [column: number, row: number, columns: number, rows: number];
export interface WidgetEntry { id: string; type: string; rect: Rect; [setting: string]: unknown }
export interface DashboardDocument { schemaVersion: 1; id: string; title?: string; columns: number; widgets: WidgetEntry[]; [setting: string]: unknown }
/** `missing` values may come from another computer or a removed extension. They are kept and only switched off. */
export interface Problem { level: "error" | "warning"; path: string; message: string; missing?: string }
/** What exists here now. An absent list means that nobody can tell. */
export interface Known {
    widgets: {id: string; minimum: readonly [number, number]; settings: readonly {key: string; type: string; title?: string}[]}[];
    automations?: string[];
    projects?: string[];
    panels?: string[];
}

export const maximumText = 65536;
export const maximumDocuments = 50;
/** Characters of a settings file. Everything that can be saved fits: both kinds, plus the general part. */
export const maximumFile = 2 * maximumDocuments * (maximumText + 100) + 10000;
export const maximumRows = 200;
export const maximumWidgets = 60;
const documentId = /^[a-z0-9][a-z0-9-]{0,63}$/;
const entryId = /^[A-Za-z0-9][\w.:-]{0,79}$/;
export const isObject = (value: unknown): value is Record<string,unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const whole = (value: unknown): value is number => Number.isSafeInteger(value);
export const overlap = (a: Rect, b: Rect) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];

export function checkHead(value: unknown, problems: Problem[]): value is Record<string,unknown> {
    const add = (path: string, message: string) => problems.push({level:"error",path,message});
    if (!isObject(value)) { add("","중괄호로 시작하는 설정이어야 합니다."); return false; }
    if (value.schemaVersion !== 1) add("schemaVersion",whole(value.schemaVersion) && value.schemaVersion > 1 ? "더 새로운 CCC에서 만든 설정입니다. CCC를 업데이트하세요." : "schemaVersion은 1이어야 합니다.");
    if (typeof value.id !== "string" || !documentId.test(value.id)) add("id","ID는 영문 소문자, 숫자, -로 64자까지 쓸 수 있습니다.");
    if (value.title !== undefined && (typeof value.title !== "string" || !value.title.trim() || value.title.length > 100)) add("title","이름은 1자에서 100자 사이로 입력하세요.");
    return true;
}

/** Finds everything that would make this dashboard ambiguous or unusable. Unknown fields and types are fine. */
export function checkDashboard(value: unknown, known: Known): Problem[] {
    const problems: Problem[] = [];
    const add = (path: string, message: string, level: Problem["level"] = "error", missing?: string) => problems.push({level,path,message,...(missing === undefined ? {} : {missing})});
    if (!checkHead(value,problems)) return problems;
    const columns = value.columns;
    if (!whole(columns) || columns < 1 || columns > 24) add("columns","columns는 1에서 24 사이의 정수여야 합니다.");
    if (!Array.isArray(value.widgets)) { add("widgets","widgets 목록이 필요합니다."); return problems; }
    // The entries of such a list are not looked at: comparing each with all others would take the server down.
    if (value.widgets.length > maximumWidgets) { add("widgets","위젯은 " + maximumWidgets + "개까지 둘 수 있습니다."); return problems; }
    const seen = new Set<string>(), placed: {id: string; rect: Rect}[] = [];
    for (const [index,w] of value.widgets.entries()) {
        const at = "widgets[" + index + "]";
        if (!isObject(w)) { add(at,"위젯 설정은 중괄호로 묶어야 합니다."); continue; }
        const {id,type,rect} = w;
        if (typeof id !== "string" || !entryId.test(id)) add(at + ".id","위젯 ID는 영문자, 숫자, . : - _로 80자까지 쓸 수 있습니다.");
        else if (seen.has(id)) add(at + ".id","위젯 ID가 겹칩니다: " + id);
        else seen.add(id);
        const name = typeof id === "string" && entryId.test(id) ? id : at;
        if (typeof type !== "string" || !type || type.length > 200) add(at + ".type","위젯 종류를 입력하세요.");
        const definition = known.widgets.find(k => k.id === type);
        if (typeof type === "string" && type && type.length <= 200 && !definition) add(at + ".type","이 컴퓨터에 없는 위젯입니다. 설정은 그대로 보관합니다: " + type,"warning",type);
        if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(whole)) add(at + ".rect","rect는 [열, 행, 너비, 높이] 정수 네 개여야 합니다.");
        else {
            const [x,y,width,height] = rect as Rect;
            if (x < 0 || y < 0 || width < 1 || height < 1 || whole(columns) && x + width > columns || y + height > maximumRows) add(at + ".rect","화면 범위를 벗어났습니다: " + name);
            else {
                const under = placed.find(other => overlap(other.rect,rect as Rect));
                if (under) add(at + ".rect","위젯이 겹칩니다: " + under.id + ", " + name);
                placed.push({id:name,rect:rect as Rect});
                if (definition && (width < definition.minimum[0] || height < definition.minimum[1])) add(at + ".rect","권장 크기보다 작습니다: " + name,"warning");
            }
        }
        if (w.title !== undefined && (typeof w.title !== "string" || w.title.length > 100)) add(at + ".title","위젯 이름은 100자까지 쓸 수 있습니다.");
        if (w.scope !== undefined && !["all","project","profile"].includes(w.scope as string)) add(at + ".scope","scope는 all, project, profile 중 하나여야 합니다.");
        if (w.limit !== undefined && (!whole(w.limit) || w.limit < 1 || w.limit > 100)) add(at + ".limit","limit은 1에서 100 사이의 정수여야 합니다.");
        if (w.settings !== undefined && !isObject(w.settings)) add(at + ".settings","settings는 중괄호로 묶어야 합니다.");
        else for (const s of definition?.settings ?? []) if (s.type === "secret" && isObject(w.settings) && w.settings[s.key] !== undefined)
            add(at + ".settings." + s.key,"비밀 값은 화면 설정에 저장할 수 없습니다. 연동 설정에 입력하세요.");
        for (const [field,list,label] of [["automationId",known.automations,"자동화"],["project",known.projects,"프로젝트"]] as const) {
            const target = w[field];
            if (target === undefined) { if (field === "automationId" && type === "ccc.action") add(at + ".automationId","실행할 자동화를 고르세요.","warning"); continue; }
            if (typeof target !== "string" || !target || target.length > 200) add(at + "." + field,label + " ID가 올바르지 않습니다.");
            else if (!list) add(at + "." + field,"지금은 " + label + "를 확인할 수 없습니다.","warning");
            else if (!list.includes(target)) add(at + "." + field,"없는 " + label + "입니다: " + target,"error",target);
        }
    }
    return problems;
}

/** A reference that was already broken in the saved document must not block other changes to it. */
export function tolerate(problems: Problem[], saved: Problem[] | "all"): Problem[] {
    const old = saved === "all" ? undefined : new Set(saved.map(p => p.missing));
    return problems.map(p => p.level === "error" && p.missing !== undefined && (!old || old.has(p.missing)) ? {...p,level:"warning"} : p);
}

/** Same text for the same document. Unknown fields keep their place. */
export const formatDocument = (doc: unknown) => JSON.stringify(doc,null,2)
    .replace(/("rect": )\[\s*(-?\d+),\s*(-?\d+),\s*(-?\d+),\s*(-?\d+)\s*\]/g,"$1[$2,$3,$4,$5]") + "\n";
