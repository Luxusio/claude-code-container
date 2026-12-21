import type { App } from "../app/contract";
import { choices, field, form } from "../app/dialogs";
import { h } from "../app/dom";
import { extensionRuntimes, type Choice } from "../app/extensions";
import { runtimes } from "../app/labels";
import { page } from "../app/page";
import type { Project, Session } from "../app/store";
import { startSession, undecided, type StartChoice } from "./start";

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

interface Accounts { accounts: {id: string; runtime: string; alias: string; state: "ready" | "changed" | "login"; limit?: {until?: number}}[]; profiles: {name: string; accounts: string[]}[] }

/** `like`: starts with the choices of an earlier session. */
export async function createSession(app: App, projectId: string, like?: Session) {
    const {store} = page();
    const project = store.project(projectId);
    if (!project) return;
    // Settings, profiles and extensions as they are now. Extensions may be unavailable. The built-in choices work without them.
    const [{profiles,defaultTool},extended] = await Promise.all([store.loadOptions().catch(() => store.options()),extensionRuntimes(app).catch(() => ({runtimes:[],environments:[]}))]);
    const usual = defaultTool === "agy" ? "antigravity" : defaultTool;
    const more = (list: Choice[]) => list.map(c => ({value:c.id,label:c.title}));
    const runtime = choices([...Object.entries(runtimes).map(([value,label]) => ({value,label})),...more(extended.runtimes)],like?.refs.runtime ?? usual);
    const environment = choices([{value:"local",label:"이 컴퓨터에서 직접"},{value:"docker",label:"Docker 컨테이너"},...more(extended.environments)],like?.refs.environment ?? "local");
    const profile = choices(profiles.map(p => ({value:p.id,label:p.name})),like?.refs.profile ?? "default");
    const account = h("select",{name:"account"}), accountRow = field("계정",account,"자동 선택은 이 프로필에 연결한 계정 중에서 고릅니다. 실행 중에는 바꾸지 않습니다.");
    const checkout = choices(project.checkouts.map(c => ({value:c.id,label:c.path + (c.state === "ready" ? "" : " (폴더 없음)"),disabled:c.state !== "ready"})),like?.refs.cwdRef);
    const others = new Map(project.checkouts.filter(c => c.state === "ready").map(c => {
        const box = h("input",{type:"checkbox",value:c.id,checked:!!like && c.id !== like.refs.cwdRef && !!like.refs.checkouts?.includes(c.id)});
        return [c.id,{box,row:h("label",{class:"choice"},box,c.path)}];
    }));
    const folders = h("fieldset",{class:"field"},h("legend",{},"함께 사용할 폴더"),...[...others.values()].map(o => o.row),h("small",{},"위 작업 사본에서 시작하고, 선택한 폴더도 읽고 바꿀 수 있습니다."));
    runtime.name = "runtime"; environment.name = "environment"; profile.name = "profile"; checkout.name = "checkout";
    const note = h("p",{class:"hint"});
    // Whether the chosen container runs, asked once per choice. Without an answer the start itself tells.
    const containers = new Map<string,string | undefined>(), place = () => JSON.stringify([checkout.value,profile.value]);
    const prepare = h("div",{class:"line prepare",hidden:true},h("span",{}),h("button",{type:"button",class:"plain",data:{action:"environments"},onclick:() => {
        prepare.closest("dialog")!.close();
        app.open("environments",{project:projectId,checkout:checkout.value,profile:profile.value});
    }},"실행 환경 열기"));
    // Looking at logins takes a moment, so only for a choice that needs it. Without an answer the profile chooses.
    let connected: Accounts | undefined, looking = false;
    const agent = () => ["claude","codex","antigravity"].includes(runtime.value);
    function draw() {
        // Only combinations that the server can start.
        for (const option of environment.options) option.disabled = option.value === "docker" ? runtime.value.includes("/") : option.value.includes("/") && agent();
        if (environment.selectedOptions[0]?.disabled) environment.value = "local";
        const local = environment.value === "local", docker = environment.value === "docker";
        profile.disabled = !docker;
        if (!docker) profile.value = "default";
        if (docker && agent() && !looking) { looking = true; app.request<Accounts>("accountList").then(list => { connected = list; draw(); },() => undefined); }
        const own = docker ? connected?.profiles.find(p => p.name === profile.value)?.accounts ?? [] : [];
        const usable = own.flatMap(id => connected!.accounts.filter(a => a.id === id && a.runtime === runtime.value));
        const before = account.value;
        accountRow.hidden = !usable.length;
        account.replaceChildren(...choices([{value:"",label:"자동 선택"},...usable.map(a => ({value:a.id,label:a.alias + (a.state !== "ready" ? " (로그인 필요)" : a.limit ? " (한도 도달)" : ""),disabled:a.state !== "ready"}))],before).children);
        account.value = usable.some(a => a.id === before && a.state === "ready") ? before : "";
        folders.hidden = !local || !agent() || others.size < 2;
        for (const [id,{box,row}] of others) { row.hidden = id === checkout.value; if (row.hidden || folders.hidden) box.checked = false; }
        const key = place();
        if (docker && !containers.has(key)) {
            containers.set(key,undefined);
            app.request<{container: {state: string}}>("environmentState",{project:projectId,checkout:checkout.value,profile:profile.value}).then(({container}) => {
                containers.set(key,container.state);
                draw();
            },() => undefined);
        }
        const state = containers.get(key);
        prepare.hidden = !docker || !state || state === "running";
        prepare.firstElementChild!.textContent = state === "unavailable" ? "Docker를 사용할 수 없습니다." : "이 작업 사본의 " + profile.value + " 프로필 컨테이너가 실행 중이 아닙니다.";
        note.textContent = local ? "이 컴퓨터의 사용자 권한 전체로 실행됩니다. CCC가 파일, 네트워크, 프로세스 접근을 제한할 수 없습니다. 도구는 이 컴퓨터의 로그인을 사용합니다."
            : docker ? "이 작업 사본과 프로필의 컨테이너가 이미 실행 중이어야 합니다. 여기서는 컨테이너를 새로 만들거나 교체하지 않습니다. 설정의 실행 환경에서 준비할 수 있습니다."
            : "Extension이 이 컴퓨터의 사용자 권한으로 실행 명령을 만듭니다. 격리 범위는 그 환경에 따릅니다.";
    }
    let start: (() => Promise<Session>) | undefined, session: Session | undefined, asked: Promise<Session> | undefined;
    for (const input of [runtime,environment,profile,account,checkout,...[...others.values()].map(o => o.box)]) input.onchange = () => { start = undefined; draw(); };
    draw();
    const accepted = await form({title:"새 세션 · " + project.name,action:"시작",body:[field("도구",runtime),field("실행 위치",environment),field("프로필",profile),accountRow,field("작업 사본",checkout),folders,note,prepare],async submit() {
        const further = [...others.values()].filter(o => o.box.checked).map(o => o.box.value);
        start ??= startSession({project:project.id,checkout:checkout.value,...(further.length ? {checkouts:further} : {}),environment:environment.value,runtime:runtime.value,profile:profile.value,...(account.value ? {account:account.value} : {})});
        try { session = await (asked = start()); }
        catch (error) {
            if (!undecided(error)) start = undefined;
            if ((error as {code?: string}).code === "environment-not-ready") { containers.set(place(),"none"); draw(); }
            throw error;
        }
    }});
    if (accepted && session) return app.select({project:project.id,session:session.id});
    // Closing the dialog does not take back a request that is on its way.
    asked?.then(s => app.say("취소하기 전에 " + s.title + " 세션이 시작되었습니다. 왼쪽 목록에서 열거나 종료하세요.","error"),error => {
        if (!undecided(error)) return;
        app.say((error as Error).message,"error");
        void store.loadSessions(project.id);
    });
}
