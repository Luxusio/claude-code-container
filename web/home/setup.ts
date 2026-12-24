import type { App } from "../app/contract";
import { failure } from "../app/failure";
import { hasAutomation } from "../app/offered";
import type { Catalog } from "../dashboard/widgets";
import { checkbox, field, form, h, input, select } from "../ui";
import { homes as shared } from "./homes";
import { settingsOf, type Settings } from "./order";

type Chosen = Pick<Settings,"main" | "projects"> & {title: string};

async function ask(app: App, now: Chosen, lists: {id: string; title: string}[], {title,action,submit}: {title: string; action: string; submit(chosen: Chosen): Promise<unknown>}) {
    const {projects} = await app.request<{projects: Catalog["projects"]}>("dashboardCatalog"), picked = new Set(now.projects);
    const name = input({value:now.title,max:100}), issues = hasAutomation() ? [{value:"issues",label:lists.length > 1 ? "이슈 목록: " + lists[0].title : "이슈 목록"},...lists.slice(1).map(l => ({value:"widget:" + l.id,label:"이슈 목록: " + l.title}))] : [];
    const places = [{value:"assistant",label:"메인 에이전트와 대화"},...issues,{value:"work",label:"진행 중인 일"}], chosen = "widget:" + lists[0]?.id === now.main ? "issues" : now.main;
    const main = select(places,{value:places.some(p => p.value === chosen) ? chosen : "assistant"});
    name.required = true;
    const which = select([{value:"all",label:"모든 프로젝트"},{value:"some",label:"고른 프로젝트"}],{value:picked.size ? "some" : "all",onchange:draw});
    const problem = h("small",{class:"ui-problem",attrs:{role:"status"}});
    const list = h("div",{class:"ui-stack",attrs:{role:"group","aria-label":"이 홈의 프로젝트"}},...projects.map(p => checkbox(p.name,{checked:picked.has(p.id),onchange(on) { if (on) picked.add(p.id); else picked.delete(p.id); problem.textContent = ""; }})),
        problem,h("small",{class:"ui-quiet"},"어느 홈에도 넣지 않은 프로젝트는 모든 홈에 나옵니다."));
    function draw() { list.hidden = which.value === "all"; }
    draw();
    await form({title,action,failed:error => error === silent ? undefined : failure(app,error),
        body:[field("이름",name).root,field("가운데 화면",main).root,...(projects.length ? [field("프로젝트",which).root,list] : [])],
        prepare() { if (which.value === "some" && !picked.size) { problem.textContent = "프로젝트를 하나 이상 고르세요."; throw silent; } },
        submit:() => submit({title:name.value.trim(),main:main.value,...(which.value === "some" ? {projects:[...picked]} : {})})});
}
/** The field itself says what is wrong. */
const silent = new Error("The field says it.");

export async function newHome(app: App) {
    const homes = shared();
    let list = false;
    await ask(app,{title:"",main:"assistant"},[],{title:"새 홈",action:"만들기",async submit({title,...settings}) {
        await app.change({about:"홈 ‘" + title + "’",done:() => "만들었습니다.",run:send => homes.add(send,title,settings)});
        list = settings.main === "issues";
    }});
    if (list) await (await import("../boards/form")).editBoard(app);
}
/** For the editor, which keeps the answer until everything is saved. */
export async function changeHome(app: App, doc: Parameters<typeof settingsOf>[0] & object): Promise<typeof doc | undefined> {
    const {main,projects} = settingsOf(doc), lists = doc.widgets.filter(w => w.type === "ccc.issues").map(w => ({id:w.id,title:typeof w.title === "string" && w.title || "이슈"}));
    let next: typeof doc | undefined;
    await ask(app,{title:doc.title ?? "",main,...(projects ? {projects} : {})},lists,{title:"홈 설정",action:"적용",async submit({title,...settings}) {
        const {projects:_before,...kept} = (doc.home ?? {}) as Partial<Settings>;
        next = {...doc,title,home:{...kept,...settings}};
    }});
    return next;
}
