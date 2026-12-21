import type { Change, Kind, Problem } from "../../src/dashboard/domain/index.js";
import type { App, Panel } from "../app/contract";
import { duplicate, type LayoutDocument } from "../../src/dashboard/domain/index.js";
import { area, button, dialog, h, message, save } from "./dom";

const value = (v: unknown) => { const t = JSON.stringify(v) ?? ""; return t.length > 160 ? t.slice(0,159) + "…" : t; };
const names = {added:"추가",removed:"삭제",changed:"변경"};
export const changeList = (changes: Change[]) => h("ul",{class:"g-list"},...changes.map(c => h("li",{},names[c.kind] + " ",h("code",{},c.path || "전체"),
    c.kind === "changed" ? h("div",{class:"g-quiet"},value(c.before) + " → " + value(c.after)) : h("div",{class:"g-quiet"},value(c.kind === "added" ? c.after : c.before)))));
export const problemList = (problems: Problem[]) => problems.length > 0 && h("ul",{class:"g-list",ariaLabel:"확인할 문제"},...problems.map(p =>
    h("li",{class:"g-" + p.level},(p.level === "error" ? "오류: " : "참고: ") + p.message,p.path ? h("div",{class:"g-quiet"},p.path) : "")));

interface General { defaultTool: string; inbox: {showRead: boolean; refreshSeconds: number}; usage: {warningPercent: number} }
interface Review { general: {current: General; incoming: Partial<General>}; documents: {kind: Kind; doc: LayoutDocument; id: string; exists: boolean; revision: number; changes: Change[]; problems: Problem[]}[] }
const labels: [string, (g: Partial<General>) => unknown][] = [["기본 도구",g => g.defaultTool],["Inbox에서 확인한 알림 표시",g => g.inbox?.showRead],["알림 갱신 주기(초)",g => g.inbox?.refreshSeconds],["잔여량 경고 기준(%)",g => g.usage?.warningPercent]];

export async function exportFile(app: App, name: string, only?: {kind: Kind; id: string}) {
    try {
        const {file,omitted} = await app.request<{file: unknown; omitted: string[]}>("settingsExport",only ? {only} : {});
        save("ccc-" + name + ".json",file);
        app.say(omitted.length ? "파일로 저장했습니다. 토큰, 환경 변수, 로컬 경로로 보이는 " + omitted.length + "개 항목은 제외했습니다: " + omitted.slice(0,5).join(", ") : "파일로 저장했습니다.");
    } catch (error) { app.say(message(error),"error"); }
}
/** Chooses a file, shows what it would change and applies only what stays selected. */
export async function importFile(root: HTMLElement, app: App, taken: (kind: Kind) => string[], show?: (doc: unknown) => Node): Promise<boolean> {
    const file = await new Promise<File | undefined>(done => {
        const input = h("input",{type:"file",accept:".json,application/json",onchange:() => done(input.files?.[0]),oncancel:() => done(undefined)});
        input.click();
    });
    if (!file) return false;
    if (file.size > 120000) { app.say("120 KB 이하의 설정 파일을 고르세요.","error"); return false; }
    let review: Review;
    try { review = await app.request<Review>("settingsReview",{file:JSON.parse(await file.text())}); }
    catch (error) { app.say(error instanceof SyntaxError ? "JSON 파일을 읽을 수 없습니다." : message(error),"error"); return false; }
    const {current,incoming} = review.general, general = labels.filter(([,get]) => get(incoming) !== undefined && get(incoming) !== get(current));
    const useGeneral = h("input",{type:"checkbox",checked:general.length > 0});
    const items = review.documents.map(d => {
        const same = d.exists && !d.changes.length, blocked = d.problems.some(p => p.level === "error");
        const use = h("select",{ariaLabel:(d.doc.title ?? d.id) + " 가져오기 방법"},...(blocked ? [] : [h("option",{value:"use"},d.exists ? "저장된 설정을 바꿈" : "추가"),d.exists && h("option",{value:"copy"},"사본으로 추가")]),h("option",{value:"skip"},"가져오지 않음"));
        use.value = blocked || same ? "skip" : d.exists ? "copy" : "use";
        return {...d,use,same,blocked};
    });
    const applied = await dialog<boolean>(root,"가져올 내용 확인",close => {
        const problem = h("p",{class:"g-error",attrs:{role:"alert"}});
        const apply = button("적용",() => void (async () => {
            apply.disabled = true;
            problem.textContent = "";
            const used: Record<Kind,string[]> = {dashboard:taken("dashboard"),layout:taken("layout")};
            const documents = items.filter(i => i.use.value !== "skip").map(i => {
                const doc = i.use.value === "copy" ? duplicate(i.doc,used[i.kind]) : i.doc;
                used[i.kind].push(doc.id);
                return {kind:i.kind,doc,revision:i.use.value === "copy" ? 0 : i.revision};
            });
            try { await app.request("settingsApply",{documents,...(useGeneral.checked && general.length ? {general:{change:incoming,expected:current}} : {})}); close(true); }
            catch (error) { problem.textContent = message(error); apply.disabled = false; }
        })(),"g-button main");
        return [h("p",{class:"g-quiet"},"확인만 하는 단계입니다. 적용하기 전에는 아무것도 저장하거나 실행하지 않습니다. 파일에 있는 Extension이나 자동화를 설치하거나 켜지 않습니다."),
            general.length > 0 && h("section",{},h("h3",{},h("label",{},useGeneral," 기본 설정")),h("ul",{class:"g-list"},...general.map(([label,get]) => h("li",{},label + ": " + String(get(current)) + " → " + String(get(incoming)))))),
            ...items.map(i => h("section",{},h("h3",{},(i.kind === "dashboard" ? "대시보드 " : "화면 배치 ") + (i.doc.title ?? i.id)," ",i.use),
                i.same ? h("p",{class:"g-quiet"},"저장된 것과 같습니다.") : "",i.changes.length ? changeList(i.changes) : "",problemList(i.problems),!i.blocked && show && i.kind === "dashboard" ? h("details",{},h("summary",{},"예시 데이터로 미리보기"),h("div",{class:"g-sample"},show(i.doc))) : "")),
            !general.length && !items.length && h("p",{},"저장된 설정과 다른 내용이 없습니다."),problem,h("div",{class:"g-actions"},button("취소",() => close()),apply)];
    });
    if (applied) app.say("설정을 적용했습니다.");
    return applied === true;
}

/** Settings section: the whole portable file. */
export function mount(root: HTMLElement, app: App): Panel {
    area(root);
    const taken: Record<Kind,string[]> = {dashboard:[],layout:[]};
    root.replaceChildren(h("div",{class:"g-main"},h("h2",{},"설정 파일"),h("p",{class:"g-quiet"},"기본 설정, 대시보드, 화면 배치를 파일 하나로 옮깁니다. 토큰, 환경 변수, 로컬 경로는 넣지 않습니다."),
        h("div",{class:"g-actions"},button("파일로 내보내기",() => void exportFile(app,"settings")),button("파일 가져오기",() => void (async () => {
            try { for (const kind of ["dashboard","layout"] as const) taken[kind] = (await app.request<{items: {id: string}[]}>("dashboardList",{kind})).items.map(i => i.id); }
            catch (error) { return app.say(message(error),"error"); }
            await importFile(root,app,kind => [...taken[kind]]);
        })()))));
    return {setVisible() {},dispose() { root.replaceChildren(); root.classList.remove("g-root"); }};
}
