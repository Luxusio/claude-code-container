import type { App } from "../app/contract";
import { choices, field, form } from "../app/dialogs";
import { h } from "../app/dom";
import { extensionRuntimes, type Choice } from "../app/extensions";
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
    // Extensions may be unavailable. The built-in choices work without them.
    const extended = await extensionRuntimes(app).catch(() => ({runtimes:[],environments:[]}));
    const usual = defaultTool === "agy" ? "antigravity" : defaultTool;
    const more = (list: Choice[]) => list.map(c => ({value:c.id,label:c.title}));
    const runtime = choices([...Object.entries(runtimes).map(([value,label]) => ({value,label})),...more(extended.runtimes)],like?.refs.runtime ?? usual);
    const environment = choices([{value:"local",label:"이 컴퓨터에서 직접"},{value:"docker",label:"Docker 컨테이너"},...more(extended.environments)],like?.refs.environment ?? "local");
    const profile = choices(profiles.map(p => ({value:p.id,label:p.name})),like?.refs.profile ?? "default");
    const checkout = choices(project.checkouts.map(c => ({value:c.id,label:c.path + (c.state === "ready" ? "" : " (폴더 없음)"),disabled:c.state !== "ready"})),like?.refs.cwdRef);
    const others = new Map(project.checkouts.filter(c => c.state === "ready").map(c => {
        const box = h("input",{type:"checkbox",value:c.id,checked:!!like && c.id !== like.refs.cwdRef && !!like.refs.checkouts?.includes(c.id)});
        return [c.id,{box,row:h("label",{class:"choice"},box,c.path)}];
    }));
    const folders = h("fieldset",{class:"field"},h("legend",{},"함께 사용할 폴더"),...[...others.values()].map(o => o.row),h("small",{},"위 작업 사본에서 시작하고, 선택한 폴더도 읽고 바꿀 수 있습니다."));
    runtime.name = "runtime"; environment.name = "environment"; profile.name = "profile"; checkout.name = "checkout";
    const note = h("p",{class:"hint"});
    const agent = () => ["claude","codex","antigravity"].includes(runtime.value);
    function draw() {
        // Only combinations that the server can start.
        for (const option of environment.options) option.disabled = option.value === "docker" ? runtime.value.includes("/") : option.value.includes("/") && agent();
        if (environment.selectedOptions[0]?.disabled) environment.value = "local";
        const local = environment.value === "local", docker = environment.value === "docker";
        profile.disabled = !docker;
        if (!docker) profile.value = "default";
        folders.hidden = !local || !agent() || others.size < 2;
        for (const [id,{box,row}] of others) { row.hidden = id === checkout.value; if (row.hidden || folders.hidden) box.checked = false; }
        note.textContent = local ? "이 컴퓨터의 사용자 권한 전체로 실행됩니다. CCC가 파일, 네트워크, 프로세스 접근을 제한할 수 없습니다. 도구는 이 컴퓨터의 로그인을 사용합니다."
            : docker ? "이미 실행 중인 이 프로젝트의 컨테이너에서 실행됩니다. 컨테이너를 새로 만들거나 교체하지 않습니다."
            : "Extension이 이 컴퓨터의 사용자 권한으로 실행 명령을 만듭니다. 격리 범위는 그 환경에 따릅니다.";
    }
    let start: (() => Promise<Session>) | undefined, session: Session | undefined;
    for (const input of [runtime,environment,profile,checkout,...[...others.values()].map(o => o.box)]) input.onchange = () => { start = undefined; draw(); };
    draw();
    await form({title:"새 세션 · " + project.name,action:"시작",body:[field("도구",runtime),field("실행 위치",environment),field("프로필",profile),field("작업 사본",checkout),folders,note],async submit() {
        const further = [...others.values()].filter(o => o.box.checked).map(o => o.box.value);
        start ??= startSession({project:project.id,checkout:checkout.value,...(further.length ? {checkouts:further} : {}),environment:environment.value,runtime:runtime.value,profile:profile.value});
        try { session = await start(); }
        catch (error) {
            // The same request may be repeated only while its outcome is open.
            if (!["unconfirmed","offline"].includes((error as {code?: string}).code ?? "")) start = undefined;
            throw error;
        }
    }});
    if (session) app.select({project:project.id,session:session.id});
}
