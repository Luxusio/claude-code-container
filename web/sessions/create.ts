import type { App } from "../app/contract";
import { choices, field, form } from "../app/dialogs";
import { h } from "../app/dom";
import { runtimes } from "../app/labels";
import { page } from "../app/page";
import type { Project, Session } from "../app/store";
import { startSession, type StartChoice } from "./start";

export async function createProject(app: App) {
    const path = h("input",{type:"text",required:true,placeholder:"/Users/me/work/app",autocomplete:"off",spellcheck:false,name:"path"});
    let made: Project | undefined;
    await form({title:"프로젝트 추가",action:"폴더 연결",body:[field("폴더의 전체 경로",path,"이미 있는 폴더를 그대로 사용합니다. 파일을 옮기거나 바꾸지 않습니다.")],async submit() {
        made = await app.request<Project>("projectOpen",{path:path.value.trim()});
        await page().store.load();
    }});
    if (made) app.select({project:made.id});
}

export async function connectFolder(app: App, project: Project, checkout?: string) {
    const path = h("input",{type:"text",required:true,autocomplete:"off",spellcheck:false,name:"path"});
    await form({title:checkout ? "폴더의 새 위치 연결" : "폴더 연결",action:"연결",body:[field("폴더의 전체 경로",path,checkout ? "폴더를 옮긴 뒤 새 위치를 알려줄 때 사용합니다." : "같은 프로젝트에서 함께 쓸 저장소나 작업 사본을 연결합니다.")],async submit() {
        await app.request(checkout ? "checkoutRelink" : "checkoutConnect",{project:project.id,path:path.value.trim(),...(checkout ? {checkout} : {})});
        await page().store.load();
    }});
}

/** `like`: starts with the choices of an earlier session. */
export async function createSession(app: App, projectId: string, like?: Session) {
    const {store} = page();
    const project = store.project(projectId);
    if (!project) return;
    const {profiles,defaultTool} = store.options();
    const usual = defaultTool === "agy" ? "antigravity" : defaultTool;
    const runtime = choices(Object.entries(runtimes).map(([value,label]) => ({value,label})),like?.refs.runtime ?? usual);
    const environment = choices([{value:"local",label:"이 컴퓨터에서 직접"},{value:"docker",label:"Docker 컨테이너"}],like?.refs.environment ?? "local");
    const profile = choices(profiles.map(p => ({value:p.id,label:p.name})),like?.refs.profile ?? "default");
    const checkout = choices(project.checkouts.map(c => ({value:c.id,label:c.path + (c.state === "ready" ? "" : " (폴더 없음)"),disabled:c.state !== "ready"})),like?.refs.cwdRef);
    runtime.name = "runtime"; environment.name = "environment"; profile.name = "profile"; checkout.name = "checkout";
    const note = h("p",{class:"hint"});
    function draw() {
        const local = environment.value === "local";
        profile.disabled = local;
        if (local) profile.value = "default";
        note.textContent = local ? "이 컴퓨터의 사용자 권한 전체로 실행됩니다. CCC가 파일, 네트워크, 프로세스 접근을 제한할 수 없습니다. 도구는 이 컴퓨터의 로그인을 사용합니다."
            : "이미 실행 중인 이 프로젝트의 컨테이너에서 실행됩니다. 컨테이너를 새로 만들거나 교체하지 않습니다.";
    }
    let start: (() => Promise<Session>) | undefined, session: Session | undefined;
    for (const select of [runtime,environment,profile,checkout]) select.onchange = () => { start = undefined; draw(); };
    draw();
    await form({title:"새 세션 · " + project.name,action:"시작",body:[field("도구",runtime),field("실행 위치",environment),field("프로필",profile),field("작업 사본",checkout),note],async submit() {
        start ??= startSession({project:project.id,checkout:checkout.value,environment:environment.value as StartChoice["environment"],runtime:runtime.value,profile:profile.value});
        try { session = await start(); }
        catch (error) {
            // The same request may be repeated only while its outcome is open.
            if (!["unconfirmed","offline"].includes((error as {code?: string}).code ?? "")) start = undefined;
            throw error;
        }
    }});
    if (session) app.select({project:project.id,session:session.id});
}
