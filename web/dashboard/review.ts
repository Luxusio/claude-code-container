import { duplicate, maximumFile, panelsOf, parseCode, type Change, type DashboardDocument, type Kind, type LayoutDocument, type Problem } from "../../src/dashboard/domain/index.js";
import type { App, Panel } from "../app/contract";
import { explain } from "../app/errors";
import { page } from "../app/page";
import { button, details, dot, form, h, notice, section, select, toggle, type Child, type Tone } from "../ui";
import { refuse } from "./failure";
import { createGrid } from "./grid";
import { createScheme, panelTitles } from "./scheme";
import type { Catalog } from "./widgets";
import "./panel.css";

const value = (v: unknown) => { const t = JSON.stringify(v) ?? ""; return t.length > 160 ? t.slice(0,159) + "…" : t; };
const names = {added:"추가",removed:"삭제",changed:"변경"}, tones: Record<Change["kind"],Tone> = {added:"good",removed:"bad",changed:"wait"};
const item = (tone: Tone, ...content: Child[]) => h("li",{},dot(tone),h("div",{},...content));
export const changeList = (changes: Change[]) => h("ul",{class:"dash-list"},...changes.map(c => item(tones[c.kind],
    names[c.kind] + " ",h("code",{},c.path || "전체"),
    h("div",{class:"ui-quiet"},c.kind === "changed" ? value(c.before) + " → " + value(c.after) : value(c.kind === "added" ? c.after : c.before)))));
/** What the user can correct is no alarm, so only the dot tells what stops the saving. */
export const problemList = (problems: Problem[]) => problems.length > 0 && h("ul",{class:"dash-list",ariaLabel:"확인할 문제"},...problems.map(p =>
    item(p.level === "error" ? "bad" : "wait",(p.level === "error" ? "고칠 점: " : "참고: ") + p.message,p.path && h("div",{class:"ui-quiet"},p.path))));
function download(name: string, content: unknown) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(content,null,2) + "\n"],{type:"application/json"}));
    h("a",{href:url,download:name}).click();
    setTimeout(() => URL.revokeObjectURL(url),1000);
}

interface General { defaultTool: string; inbox: {showRead: boolean; refreshSeconds: number}; usage: {warningPercent: number} }
interface Incoming {
    kind: Kind; doc: LayoutDocument | DashboardDocument; id: string; exists: boolean; revision: number; changes: Change[]; problems: Problem[];
}
interface Review { general: {current: General; incoming: Partial<General>}; documents: Incoming[] }
const labels: [string, (g: Partial<General>) => unknown][] = [["기본 도구",g => g.defaultTool],["확인한 알림도 표시",g => g.inbox?.showRead],
    ["프로젝트·세션 목록 갱신 주기(초)",g => g.inbox?.refreshSeconds],["잔여량 경고 기준(%)",g => g.usage?.warningPercent]];

/** What a document that does not exist here would bring, in words. */
function contents({kind,doc}: Incoming, catalog: Catalog): string[] {
    if (kind === "layout") return panelsOf((doc as LayoutDocument).root).map(id => "패널: " + (panelTitles(catalog.panels).get(id) ?? id + " (이 컴퓨터에 없음)"));
    const absent = " (이 컴퓨터에 없음)";
    return (doc as DashboardDocument).widgets.map(w => {
        const rule = w.automationId === undefined ? undefined : String(w.automationId);
        const type = catalog.widgets.find(c => c.id === w.type)?.title ?? w.type + absent;
        const run = rule === undefined ? "" : " · 실행할 자동화: " + (catalog.automations.find(a => a.id === rule)?.title ?? rule + absent);
        return (w.title ? w.title + ": " : "") + type + run + (w.settings === undefined ? "" : " · 설정 " + value(w.settings));
    });
}
function preview({kind,doc}: Incoming, app: App, catalog: Catalog): Node {
    if (kind === "layout") {
        const scheme = createScheme(panelTitles(catalog.panels));
        scheme.draw(doc as LayoutDocument);
        return scheme.element;
    }
    const sample = createGrid(app,{mode:"sample"});
    sample.draw(doc as DashboardDocument,catalog);
    return sample.element;
}

export async function exportFile(app: App, name: string, only?: {kind: Kind; id: string}) {
    try {
        const {file,omitted} = await app.request<{file: unknown; omitted: string[]}>("settingsExport",only ? {only} : {});
        download("ccc-" + name + ".json",file);
        // One line that may be cut off at its end, so what the user has to do comes first.
        const without = " 토큰, 환경 변수, 로컬 경로로 보이는 " + omitted.length + "개 항목은 제외했습니다: " + omitted.slice(0,5).join(", ");
        app.say("파일로 저장했습니다. 다른 사람에게 주기 전에 확인하세요." + (omitted.length ? without : ""));
    } catch (error) { app.failed(error,{again:() => exportFile(app,name,only)}); }
}
/** Chooses a file, shows what it would change and applies only what stays selected. */
export async function importFile(app: App, taken: (kind: Kind) => string[], catalog: Catalog): Promise<boolean> {
    const file = await new Promise<File | undefined>(done => {
        const chooser = h("input",{type:"file",accept:".json,application/json",onchange:() => done(chooser.files?.[0]),oncancel:() => done(undefined)});
        chooser.click();
    });
    if (!file) return false;
    const reject = (text: string) => { refuse(app,text); return false; };
    const large = "설정 파일이 너무 큽니다. CCC가 내보낸 파일을 고르세요.";
    // Line breaks and characters of several bytes take room in the file, but not in the request.
    if (file.size > maximumFile * 10) return reject(large);
    const read = parseCode(await file.text());
    if ("problem" in read) return reject(read.problem.message);
    if (JSON.stringify(read.doc).length > maximumFile) return reject(large);
    let review: Review;
    try { review = await app.request<Review>("settingsReview",{file:read.doc}); }
    catch (error) { app.failed(error); return false; }
    const {current,incoming} = review.general, general = labels.filter(([,get]) => get(incoming) !== undefined && get(incoming) !== get(current));
    let useGeneral = general.length > 0;
    const items = review.documents.map(d => {
        const same = d.exists && !d.changes.length, blocked = d.problems.some(p => p.level === "error"), name = d.doc.title ?? d.id;
        const replace = [{value:"use",label:"저장된 설정을 바꿈"},{value:"copy",label:"사본으로 추가"}];
        const ways = blocked ? [] : d.exists ? replace : [{value:"use",label:"추가"}];
        const use = select([...ways,{value:"skip",label:"가져오지 않음"}],{value:blocked || same ? "skip" : d.exists ? "copy" : "use",label:name + " 가져오기 방법"});
        return {...d,use,same,blocked,name};
    });
    async function apply() {
        const used: Record<Kind,string[]> = {dashboard:taken("dashboard"),layout:taken("layout")};
        const documents = items.filter(i => i.use.value !== "skip").map(i => {
            const copy = i.use.value === "copy", doc = copy ? duplicate<LayoutDocument | DashboardDocument>(i.doc,used[i.kind]) : i.doc;
            used[i.kind].push(doc.id);
            return {kind:i.kind,doc,revision:copy ? 0 : i.revision};
        });
        const params = {documents,...(useGeneral ? {general:{change:incoming,expected:current}} : {})};
        // The end is told below wherever the user is.
        await app.change({about:"설정 파일 가져오기",done:() => undefined,run:send => send("settingsApply",params)});
    }
    const shown = (i: typeof items[number]) => section((i.kind === "dashboard" ? "대시보드 " : "화면 배치 ") + i.name,[
        i.same && h("p",{class:"ui-quiet"},"저장된 것과 같습니다."),i.changes.length > 0 && changeList(i.changes),problemList(i.problems),
        !i.blocked && !i.exists && h("ul",{class:"dash-list",ariaLabel:"들어 있는 항목"},...contents(i,catalog).map(text => h("li",{},text))),
        !i.blocked && details(i.kind === "dashboard" ? "예시 데이터로 미리보기" : "미리보기",[h("div",{class:"dash-sample"},preview(i,app,catalog))]),
    ],{actions:[i.use]});
    const applied = await form({title:"가져올 내용 확인",action:"적용",wide:true,submit:apply,
        failed(error) { const failure = explain(error); return failure && notice(failure); },body:[
            h("p",{class:"ui-quiet"},"적용하기 전에는 아무것도 저장하거나 실행하지 않습니다. 파일에 있는 확장이나 자동화를 설치하거나 켜지 않습니다."),
            general.length > 0 && section("기본 설정",[
                h("ul",{class:"dash-list"},...general.map(([label,get]) => h("li",{},label + ": " + String(get(current)) + " → " + String(get(incoming)))))],
            {actions:[toggle("가져오기",{checked:true,onchange(on) { useGeneral = on; }})]}),
            ...items.map(shown),!general.length && !items.length && h("p",{},"저장된 설정과 다른 내용이 없습니다.")]});
    if (applied) app.say("설정을 적용했습니다.");
    // The open page works with these settings too.
    if (applied && useGeneral) void page().store.loadOptions().catch(() => undefined);
    return applied;
}

/** Settings section: the whole portable file. */
export function mount(root: HTMLElement, app: App): Panel {
    async function choose() {
        const taken: Record<Kind,string[]> = {dashboard:[],layout:[]};
        try {
            const catalog = await app.request<Catalog>("dashboardCatalog");
            for (const kind of ["dashboard","layout"] as const)
                taken[kind] = (await app.request<{items: {id: string}[]}>("dashboardList",{kind})).items.map(i => i.id);
            await importFile(app,kind => [...taken[kind]],catalog);
        } catch (error) { app.failed(error,{again:choose}); }
    }
    root.replaceChildren(h("div",{class:"dash-file"},h("h2",{},"설정 파일"),
        h("p",{class:"ui-quiet"},"기본 설정, 대시보드, 화면 배치를 파일 하나로 다른 컴퓨터에 옮깁니다."),
        section("내보내기",[button("파일로 내보내기",() => exportFile(app,"settings"))],
            {hint:"토큰, 환경 변수, 로컬 경로로 보이는 값은 빼고 알려 줍니다. 이름과 형태로 찾으므로 다른 사람에게 주기 전에 파일을 확인하세요."}),
        section("가져오기",[button("파일 가져오기",() => void choose())],{hint:"무엇이 바뀌는지 먼저 보여 주고, 고른 내용만 적용합니다."})));
    return {setVisible() {},dispose() { root.replaceChildren(); }};
}
