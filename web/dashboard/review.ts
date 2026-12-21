import { duplicate, maximumFile, panelsOf, parseCode, type Change, type DashboardDocument, type Kind, type LayoutDocument, type Problem } from "../../src/dashboard/domain/index.js";
import type { App, Panel } from "../app/contract";
import { page } from "../app/page";
import { area, button, dialog, h, message, save } from "./dom";
import { createGrid } from "./grid";
import { createScheme, panelTitles } from "./scheme";
import type { Catalog } from "./widgets";

const value = (v: unknown) => { const t = JSON.stringify(v) ?? ""; return t.length > 160 ? t.slice(0,159) + "…" : t; };
const names = {added:"추가",removed:"삭제",changed:"변경"};
export const changeList = (changes: Change[]) => h("ul",{class:"dash-list"},...changes.map(c => h("li",{},names[c.kind] + " ",h("code",{},c.path || "전체"),
    c.kind === "changed" ? h("div",{class:"dash-quiet"},value(c.before) + " → " + value(c.after)) : h("div",{class:"dash-quiet"},value(c.kind === "added" ? c.after : c.before)))));
export const problemList = (problems: Problem[]) => problems.length > 0 && h("ul",{class:"dash-list",ariaLabel:"확인할 문제"},...problems.map(p =>
    h("li",{class:"dash-" + p.level},(p.level === "error" ? "오류: " : "참고: ") + p.message,p.path ? h("div",{class:"dash-quiet"},p.path) : "")));

interface General { defaultTool: string; inbox: {showRead: boolean; refreshSeconds: number}; usage: {warningPercent: number} }
interface Review { general: {current: General; incoming: Partial<General>}; documents: {kind: Kind; doc: LayoutDocument | DashboardDocument; id: string; exists: boolean; revision: number; changes: Change[]; problems: Problem[]}[] }
const labels: [string, (g: Partial<General>) => unknown][] = [["기본 도구",g => g.defaultTool],["Inbox에서 확인한 알림 표시",g => g.inbox?.showRead],["프로젝트·세션 목록 갱신 주기(초)",g => g.inbox?.refreshSeconds],["잔여량 경고 기준(%)",g => g.usage?.warningPercent]];

/** What a document that does not exist here would bring, in words. */
function contents({kind,doc}: Review["documents"][number], catalog: Catalog): string[] {
    if (kind === "layout") return panelsOf((doc as LayoutDocument).root).map(id => "패널: " + (panelTitles(catalog.panels).get(id) ?? id + " (이 컴퓨터에 없음)"));
    return (doc as DashboardDocument).widgets.map(w => {
        const rule = w.automationId === undefined ? undefined : String(w.automationId);
        return (w.title ? w.title + ": " : "") + (catalog.widgets.find(c => c.id === w.type)?.title ?? w.type + " (이 컴퓨터에 없음)")
            + (rule === undefined ? "" : " · 실행할 자동화: " + (catalog.automations.find(a => a.id === rule)?.title ?? rule + " (이 컴퓨터에 없음)")) + (w.settings === undefined ? "" : " · 설정 " + value(w.settings));
    });
}
function preview({kind,doc}: Review["documents"][number], app: App, catalog: Catalog): Node {
    if (kind === "layout") { const scheme = createScheme(panelTitles(catalog.panels)); scheme.draw(doc as LayoutDocument); return scheme.element; }
    const sample = createGrid(app,{mode:"sample"});
    sample.draw(doc as DashboardDocument,catalog);
    return sample.element;
}

export async function exportFile(app: App, name: string, only?: {kind: Kind; id: string}) {
    try {
        const {file,omitted} = await app.request<{file: unknown; omitted: string[]}>("settingsExport",only ? {only} : {});
        save("ccc-" + name + ".json",file);
        // One line that may be cut off at its end, so what the user has to do comes first.
        app.say("파일로 저장했습니다. 다른 사람에게 주기 전에 확인하세요." + (omitted.length ? " 토큰, 환경 변수, 로컬 경로로 보이는 " + omitted.length + "개 항목은 제외했습니다: " + omitted.slice(0,5).join(", ") : ""));
    } catch (error) { app.say(message(error),"error"); }
}
/** Chooses a file, shows what it would change and applies only what stays selected. */
export async function importFile(root: HTMLElement, app: App, taken: (kind: Kind) => string[], catalog: Catalog): Promise<boolean> {
    const file = await new Promise<File | undefined>(done => {
        const input = h("input",{type:"file",accept:".json,application/json",onchange:() => done(input.files?.[0]),oncancel:() => done(undefined)});
        input.click();
    });
    if (!file) return false;
    const large = () => { app.say("설정 파일이 너무 큽니다. CCC가 내보낸 파일을 고르세요.","error"); return false; };
    // Line breaks and characters of several bytes take room in the file, but not in the request.
    if (file.size > maximumFile * 10) return large();
    const read = parseCode(await file.text());
    if ("problem" in read) { app.say(read.problem.message,"error"); return false; }
    if (JSON.stringify(read.doc).length > maximumFile) return large();
    let review: Review;
    try { review = await app.request<Review>("settingsReview",{file:read.doc}); }
    catch (error) { app.say(message(error),"error"); return false; }
    const {current,incoming} = review.general, general = labels.filter(([,get]) => get(incoming) !== undefined && get(incoming) !== get(current));
    const useGeneral = h("input",{type:"checkbox",checked:general.length > 0});
    const items = review.documents.map(d => {
        const same = d.exists && !d.changes.length, blocked = d.problems.some(p => p.level === "error");
        const use = h("select",{ariaLabel:(d.doc.title ?? d.id) + " 가져오기 방법"},...(blocked ? [] : [h("option",{value:"use"},d.exists ? "저장된 설정을 바꿈" : "추가"),d.exists && h("option",{value:"copy"},"사본으로 추가")]),h("option",{value:"skip"},"가져오지 않음"));
        use.value = blocked || same ? "skip" : d.exists ? "copy" : "use";
        return {...d,use,same,blocked};
    });
    const applied = await dialog<boolean>(root,"가져올 내용 확인",close => {
        const problem = h("p",{class:"dash-error",attrs:{role:"alert"}});
        const apply = button("적용",() => void (async () => {
            apply.disabled = true;
            problem.textContent = "";
            const used: Record<Kind,string[]> = {dashboard:taken("dashboard"),layout:taken("layout")};
            const documents = items.filter(i => i.use.value !== "skip").map(i => {
                const doc = i.use.value === "copy" ? duplicate<LayoutDocument | DashboardDocument>(i.doc,used[i.kind]) : i.doc;
                used[i.kind].push(doc.id);
                return {kind:i.kind,doc,revision:i.use.value === "copy" ? 0 : i.revision};
            });
            try { await app.request("settingsApply",{documents,...(useGeneral.checked && general.length ? {general:{change:incoming,expected:current}} : {})}); close(true); }
            catch (error) { problem.textContent = message(error); apply.disabled = false; }
        })(),"dash-button main");
        return [h("p",{class:"dash-quiet"},"확인만 하는 단계입니다. 적용하기 전에는 아무것도 저장하거나 실행하지 않습니다. 파일에 있는 Extension이나 자동화를 설치하거나 켜지 않습니다."),
            general.length > 0 && h("section",{},h("h3",{},h("label",{},useGeneral," 기본 설정")),h("ul",{class:"dash-list"},...general.map(([label,get]) => h("li",{},label + ": " + String(get(current)) + " → " + String(get(incoming)))))),
            ...items.map(i => h("section",{},h("h3",{},(i.kind === "dashboard" ? "대시보드 " : "화면 배치 ") + (i.doc.title ?? i.id)," ",i.use),
                i.same ? h("p",{class:"dash-quiet"},"저장된 것과 같습니다.") : "",i.changes.length ? changeList(i.changes) : "",problemList(i.problems),
                !i.blocked && !i.exists ? h("ul",{class:"dash-list",ariaLabel:"들어 있는 항목"},...contents(i,catalog).map(text => h("li",{},text))) : "",
                !i.blocked ? h("details",{},h("summary",{},i.kind === "dashboard" ? "예시 데이터로 미리보기" : "미리보기"),h("div",{class:"dash-sample"},preview(i,app,catalog))) : "")),
            !general.length && !items.length && h("p",{},"저장된 설정과 다른 내용이 없습니다."),problem,h("div",{class:"dash-actions"},button("취소",() => close()),apply)];
    });
    if (applied) app.say("설정을 적용했습니다.");
    // The open page works with these settings too.
    if (applied && useGeneral.checked && general.length) void page().store.loadOptions().catch(() => undefined);
    return applied === true;
}

/** Settings section: the whole portable file. */
export function mount(root: HTMLElement, app: App): Panel {
    area(root);
    const taken: Record<Kind,string[]> = {dashboard:[],layout:[]};
    root.replaceChildren(h("div",{class:"dash-main"},h("div",{class:"dash-file"},h("h2",{},"설정 파일"),h("p",{class:"dash-quiet"},"기본 설정, 대시보드, 화면 배치를 파일 하나로 옮깁니다. 토큰, 환경 변수, 로컬 경로로 보이는 값은 빼고 알려 줍니다. 이름과 형태로 찾으므로 다른 사람에게 주기 전에 파일을 확인하세요."),
        h("div",{class:"dash-actions"},button("파일로 내보내기",() => void exportFile(app,"settings")),button("파일 가져오기",() => void (async () => {
            let catalog: Catalog;
            try { catalog = await app.request<Catalog>("dashboardCatalog"); for (const kind of ["dashboard","layout"] as const) taken[kind] = (await app.request<{items: {id: string}[]}>("dashboardList",{kind})).items.map(i => i.id); }
            catch (error) { return app.say(message(error),"error"); }
            await importFile(root,app,kind => [...taken[kind]],catalog);
        })())))));
    return {setVisible() {},dispose() { root.replaceChildren(); root.classList.remove("dash-root"); }};
}
