import type { DashboardDocument } from "../../src/dashboard/domain/index.js";
import { mayBeDone } from "../app/change";
import { RequestError, type App } from "../app/contract";
import { failure } from "../app/failure";
import { hasAutomation } from "../app/offered";
import type { Catalog } from "../dashboard/widgets";
import { checkbox, field, form, h, input, select } from "../ui";
import { homes as shared } from "./homes";
import { settingsOf, type Settings } from "./order";

type Chosen = Pick<Settings,"main" | "projects"> & {title: string};
export type HomeSettings = {title: string; main?: string; projects?: string[]};

async function ask(app: App, now: Chosen, {title,about = "",action,signal,submit}: {title: string; about?: string; action: string; signal?: AbortSignal; submit(chosen: HomeSettings): Promise<unknown>}) {
    if (signal?.aborted) return;
    const {projects} = await app.request<{projects: Catalog["projects"]}>("dashboardCatalog",{},signal), picked = new Set(now.projects);
    if (signal?.aborted) return;
    const name = input({value:now.title,max:100,oninput:() => named.error()}), named = field("이름",name);
    const places = [{value:"assistant",label:"메인 에이전트와 대화"},{value:"work",label:"진행 중인 일"}];
    const main = select(places,{value:places.some(p => p.value === now.main) ? now.main : "assistant"});
    name.required = true;
    const which = select([{value:"all",label:"모든 프로젝트"},{value:"some",label:"고른 프로젝트"}],{value:picked.size ? "some" : "all",onchange:draw});
    const problem = h("small",{class:"ui-problem",attrs:{role:"status"}});
    const list = h("div",{class:"ui-stack",attrs:{role:"group","aria-label":"이 홈의 프로젝트"}},...projects.map(p => checkbox(p.name,{checked:picked.has(p.id),onchange(on) { if (on) picked.add(p.id); else picked.delete(p.id); problem.textContent = ""; }})),
        problem,h("small",{class:"ui-quiet"},"어느 홈에도 넣지 않은 프로젝트는 모든 홈에 나옵니다."));
    function draw() { list.hidden = which.value === "all"; }
    draw();
    await form({title,about,action,signal,failed:error => error === silent ? undefined : failure(app,error),
        body:[named.root,...(hasAutomation() ? [] : [field("가운데 화면",main).root]),...(projects.length ? [field("프로젝트",which).root,list] : [])],
        prepare() {
            // The browser takes spaces for a name, the server does not.
            if (!name.value.trim()) { named.error("이름을 입력하세요."); name.focus(); throw silent; }
            if (which.value === "some" && !picked.size) { problem.textContent = "프로젝트를 하나 이상 고르세요."; throw silent; }
        },
        submit:() => submit({title:name.value.trim(),...(hasAutomation() ? {} : {main:main.value}),...(which.value === "some" ? {projects:[...picked]} : {})})});
}
/** The field itself says what is wrong. */
const silent = new Error("The field says it.");

export async function newHome(app: App, signal?: AbortSignal) {
    const homes = shared();
    let pending: {id?: string; key: string} | undefined;
    await ask(app,{title:"",main:"assistant"},{title:"새 홈",action:"만들기",signal,async submit({title,...settings}) {
        const homeSettings = {main:"assistant",...settings};
        const key = JSON.stringify([title,homeSettings]);
        const known = pending?.key === key ? pending : undefined;
        const keep = known ?? {key};
        pending = keep;
        try {
            await app.change({about:"홈 ‘" + title + "’",done:() => "만들었습니다.",run:send => homes.add(send,title,homeSettings,keep)});
            if (pending === keep) pending = undefined;
        } catch (error) {
            const notSent = error instanceof RequestError && error.code === "offline";
            if (!mayBeDone(error) && !(notSent && known)) { if (pending === keep) pending = undefined; }
            throw error;
        }
    }});
}
/** Applies chosen title and settings onto the current document without overwriting edits made while the form loaded. */
export function applyHome<T extends DashboardDocument>(doc: T, {title,...settings}: HomeSettings): T {
    const {projects:_before,...kept} = (doc.home ?? {}) as Partial<Settings>;
    const hidden = settings.main && Array.isArray(kept.hidden) ? kept.hidden.filter(id => id !== settings.main) : kept.hidden;
    return {...doc,title,home:{...kept,...(hidden ? {hidden} : {}),...settings}};
}
/** For the editor, which keeps the answer until everything is saved. */
export async function changeHome(app: App, doc: Parameters<typeof settingsOf>[0] & object, signal?: AbortSignal): Promise<HomeSettings | undefined> {
    const {main,projects} = settingsOf(doc);
    let next: HomeSettings | undefined;
    await ask(app,{title:doc.title ?? "",main,...(projects ? {projects} : {})},{title:"홈 설정",about:doc.id,action:"적용",signal,async submit(chosen) {
        next = chosen;
    }});
    return next;
}
