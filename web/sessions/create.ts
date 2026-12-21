import type { App } from "../app/contract";
import { choices, field, form } from "../app/dialogs";
import { h } from "../app/dom";
import { extensionRuntimes, type Choice } from "../app/extensions";
import { runtimes } from "../app/labels";
import { page } from "../app/page";
import type { Project, Session } from "../app/store";
import { engines, phases, problems } from "../environments/words";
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

interface Ready { ready: boolean; reason?: string; code?: string }
interface Preparation { action: string; state: string; phase: string; code?: string }
const containers: Record<string,string> = {none:"Docker로 시작하려면 이 폴더의 컨테이너를 먼저 준비해야 합니다. 한 번만 하면 되고, 처음에는 몇 분 걸릴 수 있습니다.",
    stopped:"컨테이너가 중지돼 있습니다. 다시 시작하면 Docker로 시작할 수 있습니다.",
    unverified:"이 프로젝트의 컨테이너인지 확인하지 못했습니다. 실행 환경에서 확인하세요.","profile-missing":"이 프로필이 없습니다. 다른 프로필을 고르세요."};

const working: Record<string,string> = {prepare:"컨테이너를 준비하는 중입니다.",stop:"컨테이너를 중지하는 중입니다.",replace:"컨테이너를 교체하는 중입니다."};

/** Tells whether a session could start in Docker now, what is missing, and offers to prepare it here.
 *  `local` chooses the way that needs nothing. The start itself checks again. */
function dockerState(app: App, target: () => {project: string; checkout: string; profile: string}, changed: (label: string) => void, local: () => void) {
    const text = h("span",{}), actions = h("div",{class:"line"}), root = h("div",{class:"container-state",hidden:true},text,actions);
    text.setAttribute("role","status"); text.tabIndex = -1;
    let place = "", offered = "", turn = 0, timer: ReturnType<typeof setTimeout> | undefined, request: string | undefined;
    const button = (label: string, action: string, run: () => void, main = false) => h("button",{type:"button",class:main ? "primary" : "plain",data:{action},onclick:run},label);
    function show(label: string, message: string, ...offers: HTMLElement[]) {
        changed(label);
        if (text.textContent !== message) text.textContent = message;
        // While the progress is read again, a button stays the same one under the pointer.
        const next = offers.map(o => o.textContent).join(), held = actions.contains(document.activeElement);
        if (next === offered) return;
        offered = next;
        actions.replaceChildren(...offers);
        if (held) (offers[0] ?? text).focus();
    }
    const instead = () => button("이 컴퓨터에서 직접 실행","local",local), now = " 지금 바로 시작하려면 '이 컴퓨터에서 직접 실행'을 고르세요.";
    const open = () => button("실행 환경 열기","environments",() => { root.closest("dialog")?.close(); app.open("environments",target()); });
    /** Calls `run` with the answer unless the user chose another container meanwhile. */
    async function ask<T>(action: string, params: object, run: (answer: T) => void) {
        const mine = turn;
        try { const answer = await app.request<T>(action,params); if (mine === turn) run(answer); }
        catch (error) {
            if (!undecided(error)) request = undefined;
            if (mine === turn) show("",problems[(error as {code?: string}).code ?? ""] ?? (error as Error).message,button("다시 확인","check",look),open(),instead());
        }
    }
    function look() {
        clearTimeout(timer);
        turn++;
        show("확인 중","컨테이너를 확인하는 중입니다.");
        void ask<Ready>("environmentReady",{...target(),environment:"docker"},({ready,reason = "",code}) => {
            if (ready) return show("바로 시작 가능","컨테이너가 실행 중입니다. 바로 시작할 수 있습니다.");
            if (reason === "busy") return follow();
            if (reason === "unavailable") return show("지금 사용할 수 없음",(engines[code ?? ""] ?? engines["engine-unavailable"]) + now,button("다시 확인","check",look),instead());
            const prepares = reason === "none" || reason === "stopped";
            show(prepares ? "준비 필요" : "지금 사용할 수 없음",(containers[reason] ?? "컨테이너를 사용할 수 없습니다.") + (prepares ? now : ""),...(prepares ? [button(reason === "none" ? "컨테이너 준비" : "컨테이너 시작","prepare",prepare,true)] : []),open(),instead());
        });
    }
    function prepare() {
        show("준비 중",working.prepare);
        root.closest("dialog")?.querySelector(".problem")?.setAttribute("hidden","");
        // Pressing again after a lost answer repeats the same request.
        request ??= crypto.randomUUID();
        void ask("environmentPrepare",{...target(),requestId:request},() => { request = undefined; follow(); });
    }
    /** Reads the saved progress. The work itself goes on without this dialog. */
    function follow() {
        clearTimeout(timer);
        void ask<{operation: Preparation | null}>("environmentOperation",target(),({operation}) => {
            if (operation?.state === "running") {
                show("준비 중",(working[operation.action] ?? working.prepare) + " " + (phases[operation.phase] ?? operation.phase) + ". 이 창을 닫아도 계속됩니다.",instead());
                timer = setTimeout(follow,1000);
            } else if (operation?.action === "prepare" && operation.state !== "done")
                show("준비 필요",problems[operation.code ?? ""] ?? problems["prepare-failed"],button("다시 확인","check",look),open(),instead());
            else look();
        });
    }
    return {root,look,
        /** Asks only when the container is another one. */
        show(docker: boolean) {
            root.hidden = !docker;
            const next = docker ? JSON.stringify(target()) : "";
            if (next === place) return;
            place = next; request = undefined;
            if (docker) return look();
            clearTimeout(timer);
            turn++;
            changed("");
        },
        end() { clearTimeout(timer); turn++; },
    };
}

/** `like`: starts with the choices of an earlier session. Otherwise with the saved environment of the project. */
export async function createSession(app: App, projectId: string, like?: Session) {
    const {store} = page();
    const project = store.project(projectId);
    if (!project) return;
    // Settings, profiles and extensions as they are now. Extensions may be unavailable. The built-in choices work without them.
    const [{profiles,defaultTool},usualPlace,extended] = await Promise.all([store.loadOptions().catch(() => store.options()),
        app.request<{effective: {environment: string; profile: string}}>("environmentList",{project:projectId}).then(list => list.effective,() => ({environment:"docker",profile:"default"})),
        extensionRuntimes(app).catch(() => ({runtimes:[],environments:[]}))]);
    const usual = defaultTool === "agy" ? "antigravity" : defaultTool;
    const more = (list: Choice[]) => list.map(c => ({value:c.id,label:c.title}));
    const runtime = choices([...Object.entries(runtimes).map(([value,label]) => ({value,label})),...more(extended.runtimes)],like?.refs.runtime ?? usual);
    const environment = choices([{value:"local",label:"이 컴퓨터에서 직접 (준비 없이 시작)"},{value:"docker",label:"Docker 컨테이너"},...more(extended.environments)]);
    // What the user wants, also while another choice does not allow it. Otherwise a look at another tool would end in Local.
    const wanted = like?.refs.environment ? {environment:like.refs.environment,profile:like.refs.profile ?? "default"} : {...usualPlace};
    const profile = choices([...profiles.map(p => ({value:p.id,label:p.name})),
        // Another profile in its place would be another login.
        ...(profiles.some(p => p.id === wanted.profile) ? [] : [{value:wanted.profile,label:wanted.profile + " (사용할 수 없음)",disabled:true}])]);
    const account = h("select",{name:"account"}), accountRow = field("계정",account,"자동 선택은 이 프로필에 연결한 계정 중에서 고릅니다. 실행 중에는 바꾸지 않습니다.");
    const checkout = choices(project.checkouts.map(c => ({value:c.id,label:c.path + (c.state === "ready" ? "" : " (폴더 없음)"),disabled:c.state !== "ready"})),like?.refs.cwdRef);
    const others = new Map(project.checkouts.filter(c => c.state === "ready").map(c => {
        const box = h("input",{type:"checkbox",value:c.id,checked:!!like && c.id !== like.refs.cwdRef && !!like.refs.checkouts?.includes(c.id)});
        return [c.id,{box,row:h("label",{class:"choice"},box,c.path)}];
    }));
    const folders = h("fieldset",{class:"field"},h("legend",{},"함께 사용할 폴더"),...[...others.values()].map(o => o.row),h("small",{},"위 작업 사본에서 시작하고, 선택한 폴더도 읽고 바꿀 수 있습니다."));
    runtime.name = "runtime"; environment.name = "environment"; profile.name = "profile"; checkout.name = "checkout";
    const note = h("p",{class:"hint"});
    const container = dockerState(app,() => ({project:project.id,checkout:checkout.value,profile:profile.value}),
        label => { [...environment.options].find(o => o.value === "docker")!.textContent = "Docker 컨테이너" + (label && " (" + label + ")"); },
        () => { wanted.environment = "local"; start = undefined; draw(); environment.focus(); });
    // Looking at logins takes a moment, so only for a choice that needs it. Without an answer the profile chooses.
    let connected: Accounts | undefined, looking = false;
    const agent = () => ["claude","codex","antigravity"].includes(runtime.value);
    function draw() {
        // Only combinations that the server can start.
        for (const option of environment.options) option.disabled = option.value === "docker" ? runtime.value.includes("/") : option.value.includes("/") && agent();
        environment.value = [...environment.options].some(o => o.value === wanted.environment && !o.disabled) ? wanted.environment : "local";
        const local = environment.value === "local", docker = environment.value === "docker";
        profile.disabled = !docker;
        profile.value = docker ? wanted.profile : "default";
        container.show(docker);
        if (docker && agent() && !looking) { looking = true; app.request<Accounts>("accountList").then(list => { connected = list; draw(); },() => undefined); }
        const own = docker ? connected?.profiles.find(p => p.name === profile.value)?.accounts ?? [] : [];
        const usable = own.flatMap(id => connected!.accounts.filter(a => a.id === id && a.runtime === runtime.value));
        const before = account.value;
        accountRow.hidden = !usable.length;
        account.replaceChildren(...choices([{value:"",label:"자동 선택"},...usable.map(a => ({value:a.id,label:a.alias + (a.state !== "ready" ? " (로그인 필요)" : a.limit ? " (한도 도달)" : ""),disabled:a.state !== "ready"}))],before).children);
        account.value = usable.some(a => a.id === before && a.state === "ready") ? before : "";
        folders.hidden = !local || !agent() || others.size < 2;
        for (const [id,{box,row}] of others) { row.hidden = id === checkout.value; if (row.hidden || folders.hidden) box.checked = false; }
        note.className = docker ? "quiet" : "hint";
        note.textContent = local ? "이 컴퓨터의 사용자 권한 전체로 실행됩니다. CCC가 파일, 네트워크, 프로세스 접근을 제한할 수 없습니다. 도구는 이 컴퓨터의 로그인을 사용합니다."
            : docker ? "이 작업 사본과 프로필의 컨테이너에서 실행합니다. 프로젝트 폴더와 프로필이 연결되고 네트워크는 열려 있습니다. 준비한 컨테이너는 중지할 때까지 계속 실행됩니다."
            : "Extension이 이 컴퓨터의 사용자 권한으로 실행 명령을 만듭니다. 격리 범위는 그 환경에 따릅니다.";
    }
    let start: (() => Promise<Session>) | undefined, session: Session | undefined, asked: Promise<Session> | undefined;
    environment.addEventListener("change",() => { wanted.environment = environment.value; });
    profile.addEventListener("change",() => { wanted.profile = profile.value; });
    for (const input of [runtime,environment,profile,account,checkout,...[...others.values()].map(o => o.box)]) input.onchange = () => { start = undefined; draw(); };
    draw();
    const accepted = await form({title:"새 세션 · " + project.name,action:"시작",body:[field("도구",runtime),field("실행 위치",environment),container.root,field("프로필",profile),accountRow,field("작업 사본",checkout),folders,note],async submit() {
        const further = [...others.values()].filter(o => o.box.checked).map(o => o.box.value);
        start ??= startSession({project:project.id,checkout:checkout.value,...(further.length ? {checkouts:further} : {}),environment:environment.value,runtime:runtime.value,profile:profile.value,...(account.value ? {account:account.value} : {})});
        try { session = await (asked = start()); }
        catch (error) {
            if (!undecided(error)) start = undefined;
            // The container may have changed since it was looked at.
            if (/^(environment|engine)-/.test((error as {code?: string}).code ?? "") && environment.value === "docker") container.look();
            throw error;
        }
    }});
    container.end();
    if (accepted && session) return app.select({project:project.id,session:session.id});
    // Closing the dialog does not take back a request that is on its way.
    asked?.then(s => app.say("취소하기 전에 " + s.title + " 세션이 시작되었습니다. 왼쪽 목록에서 열거나 종료하세요.","error"),error => {
        if (!undecided(error)) return;
        app.say((error as Error).message,"error");
        void store.loadSessions(project.id);
    });
}
