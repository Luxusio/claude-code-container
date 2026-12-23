import type { Blocked } from "../../src/account/domain/index.js";
import { accountProblem } from "../accounts/parts/blocked";
import type { App } from "../app/contract";
import { folderName, setText } from "../app/dom";
import { extensionRuntimes, type Choice } from "../app/extensions";
import { failure } from "../app/failure";
import { createFolders } from "../app/folders";
import { runtimes } from "../app/labels";
import { page } from "../app/page";
import type { Project, Session } from "../app/store";
import { button, checkbox, details, field, form, h, select, setOptions } from "../ui";
import { createContainer, said } from "./container";
import "./create.css";
import { startButton, type Main } from "./place";
import { startSession, undecided } from "./start";

/** A dialog around the choice of one folder. The button names it. */
async function chooseFolder(app: App, options: {title: string; note: string; submit(path: string): Promise<void>; back?: Element | null}) {
    let main: (state: Main) => void = () => { /* until the dialog is there */ };
    function update() {
        const choice = folders.choice();
        main("path" in choice ? {label:choice.name + " 연결",blocked:""} : {label:"연결",blocked:choice.blocked});
    }
    const folders = createFolders(app,update);
    return form({title:options.title,action:"연결",back:options.back,body:[h("p",{class:"ui-quiet"},options.note),folders.root],
        opened(own) { main = own; update(); },
        failed:error => failure(app,error),
        async submit() {
            const choice = folders.choice();
            if ("path" in choice) await options.submit(choice.path);
        }});
}

export async function createProject(app: App, back?: Element | null) {
    let made: Project | undefined;
    await chooseFolder(app,{title:"프로젝트 추가",back,note:"이미 있는 폴더를 그대로 사용합니다. 파일을 옮기거나 바꾸지 않습니다.",async submit(path) {
        made = await openProject(app,path);
    }});
    if (made) app.select({project:made.id});
}
/** Connects a folder as a project, or finds the project that has it. */
export async function openProject(app: App, path: string) {
    const about = path + " 프로젝트 추가";
    const {value:project} = await app.change({about,done:() => "추가했습니다.",run:send => send<Project>("projectOpen",{path})});
    await page().store.load();
    return project;
}

export async function connectFolder(app: App, project: Project, checkout?: string) {
    await chooseFolder(app,{title:checkout ? "폴더의 새 위치 연결" : "폴더 연결",
        note:checkout ? "폴더를 옮긴 뒤 새 위치를 알려줄 때 사용합니다." : "같은 프로젝트에서 함께 쓸 저장소나 작업 사본을 연결합니다.",async submit(path) {
            const params = {project:project.id,path,...(checkout ? {checkout} : {})};
            await app.change({about:path + " 폴더 연결",done:() => "연결했습니다.",
                run:send => send(checkout ? "checkoutRelink" : "checkoutConnect",params)});
            await page().store.load();
        }});
}

/** A session without a project. It gets an empty folder of its own, which stays there with what is written into it. */
export async function createLoose(app: App, back?: Element | null) {
    const {value:project} = await app.change({about:"새 세션",done:() => "새 세션에 쓸 폴더를 만들었습니다.",run:send => send<Project>("projectLoose")});
    await page().store.load();
    return createSession(app,project.id,undefined,back);
}

interface Accounts {
    accounts: {id: string; runtime: string; alias: string; blocked?: Blocked}[];
    profiles: {name: string; accounts: string[]}[];
}

const agents = ["claude","codex","antigravity"];
export const notes = {
    local:"이 컴퓨터의 사용자 권한 전체로 실행됩니다. CCC가 파일, 네트워크, 프로세스 접근을 제한할 수 없습니다. 도구는 이 컴퓨터의 로그인을 사용합니다.",
    docker:"프로젝트 폴더, 프로필, SSH 키와 지원하는 도구의 로그인 폴더가 연결되고 네트워크는 열려 있습니다. 컨테이너는 중지할 때까지 계속 실행됩니다.",
    extension:"확장이 이 컴퓨터의 사용자 권한으로 실행 명령을 만듭니다. 격리 범위는 그 환경에 따릅니다.",
};

/** Settings, profiles and extensions as they are now. Extensions may be unavailable. The built-in choices work without them.
 *  Without the saved place or the profiles there is nothing to start from: a default in their place could be another login. */
async function offers(app: App, project: string) {
    const {store} = page();
    const [options,{effective:usual},extended] = await Promise.all([store.loadOptions(),
        app.request<{effective: {environment: string; profile: string}}>("environmentList",{project}),
        extensionRuntimes(app).catch(() => ({runtimes:[],environments:[]}))]);
    return {...options,usual,extended};
}
type Offers = Awaited<ReturnType<typeof offers>>;

/** The dialog is there at once, and its choices as soon as they are known. A slow answer neither looks like a click that
 *  did nothing nor opens something later. `like`: starts with the choices of an earlier session. Otherwise with the saved
 *  environment of the project. `back` gets the focus if no session comes out of it. */
export async function createSession(app: App, projectId: string, like?: Session, back?: Element | null) {
    const {store} = page();
    const project = store.project(projectId);
    if (!project) return;
    const waiting = h("div",{class:"choices-loading",tabIndex:-1,autofocus:true,attrs:{role:"status"}},"선택할 항목을 불러오는 중입니다.");
    const body = h("div",{class:"choices"},waiting);
    let main: (state: Main) => void = () => { /* until the dialog is there */ }, closed = false;
    const update = () => main(choice?.main() ?? {label:"시작",blocked:"불러오는 중"});
    let choice: ReturnType<typeof sessionChoice> | undefined;
    const read = () => offers(app,projectId).then(offered => {
        if (closed) return;
        const held = waiting.contains(document.activeElement);
        choice = sessionChoice(app,project,offered,like,update);
        body.replaceChildren(...choice.nodes);
        choice.draw();
        if (held) choice.focus();
    }).catch(error => waiting.replaceChildren(failure(app,error,{again:read,check:read}) ?? ""));
    void read();
    const accepted = await form({title:project.loose ? "새 세션" : "새 세션 · " + project.name,action:"시작",back,body:[body],
        opened(own) { main = own; update(); },
        prepare:() => choice?.prepare(),
        submit:() => choice?.submit(),
        failed:error => error === said ? undefined : failure(app,error,{scope:choice?.place()})});
    closed = true;
    choice?.end();
    const {session,asked} = choice?.started() ?? {};
    if (accepted && session) return app.select({project:project.id,session:session.id});
    // Closing the dialog does not take back a request that is on its way.
    asked?.then(s => app.say("취소하기 전에 " + s.title + " 세션이 시작되었습니다. 왼쪽 목록에서 열거나 종료하세요.","error"),error => {
        if (!undecided(error)) return;
        app.failed(error,{check:() => store.loadSessions(project.id)});
        void store.loadSessions(project.id);
    });
}

/** Everything that is chosen for a new session, and its start. */
function sessionChoice(app: App, project: Project, offered: Offers, like: Session | undefined, update: () => void) {
    const {profiles,defaultTool,missing = [],usual,extended} = offered;
    const more = (list: Choice[]) => list.map(c => ({value:c.id,label:c.title}));
    const usualTool = defaultTool === "agy" ? "antigravity" : defaultTool;
    const runtime = select([...Object.entries(runtimes).map(([value,label]) => ({value,label})),...more(extended.runtimes)],
        {value:like?.refs.runtime ?? usualTool});
    const names = new Map([...runtime.options].map(o => [o.value,o.text]));
    /** The tool the user wants. Until the user has named one, a tool that is not installed gives way to one that is. */
    let tool = runtime.value, named = !!like;
    const toolNote = h("p",{class:"ui-quiet",hidden:true}), toolRow = field("도구",runtime);
    const environment = select([{value:"local",label:"이 컴퓨터"},{value:"docker",label:"Docker 컨테이너"},...more(extended.environments)]);
    // What the user wants, also while another choice does not allow it. Otherwise a look at another tool would end in Local.
    const wanted = like?.refs.environment ? {environment:like.refs.environment,profile:like.refs.profile ?? "default"} : {...usual};
    const profile = select([...profiles.map(p => ({value:p.id,label:p.name})),
        // Another profile in its place would be another login.
        ...(profiles.some(p => p.id === wanted.profile) ? [] : [{value:wanted.profile,label:wanted.profile,blocked:"사용할 수 없음"}])]);
    const account = select([]), accountField = field("계정",account,{hint:"자동 선택은 이 프로필에 연결한 계정 중에서 고릅니다. 실행 중에는 바꾸지 않습니다."}), accountRow = accountField.root;
    const ready = project.checkouts.filter(c => c.state === "ready");
    const checkout = select(project.checkouts.map(c => ({value:c.id,label:c.path,blocked:c.state === "ready" ? undefined : "폴더 없음"})),
        {value:like?.refs.cwdRef});
    const usualCheckout = ready[0]?.id;
    const others = new Map(ready.map(c => {
        const row = checkbox(c.path,{checked:!!like && c.id !== like.refs.cwdRef && !!like.refs.checkouts?.includes(c.id)});
        return [c.id,{box:row.querySelector("input")!,row}];
    }));
    const folders = h("fieldset",{class:"together"},h("legend",{},"함께 사용할 폴더"),...[...others.values()].map(o => o.row),
        h("small",{class:"ui-quiet"},"위 작업 사본에서 시작하고, 선택한 폴더도 읽고 바꿀 수 있습니다."));
    runtime.name = "runtime"; environment.name = "environment"; profile.name = "profile"; checkout.name = "checkout"; account.name = "account";
    const why = h("div",{class:"ui-stack ui-quiet why",hidden:true,attrs:{role:"status"}}), note = h("p",{class:"ui-quiet"});

    /** Until the user has chosen a place, one that does not work gives way to this computer. */
    let open = true;
    /** CCC took this computer because the wanted place does not work. That is shown, and no wish of the user. */
    let replaced = false;
    const target = () => ({project:project.id,checkout:checkout.value,profile:profile.value});
    /** For another panel. The usual profile is no choice of the user, and that panel finds it by itself. */
    const place = () => ({project:project.id,checkout:checkout.value,...(wanted.profile === usual.profile ? {} : {profile:wanted.profile})});
    const container = createContainer(app,target,place,{
        changed({state,label,instead,trouble}) {
            [...environment.options].find(o => o.value === "docker")!.textContent = "Docker 컨테이너" + (label && " (" + label + ")");
            if (open && state === "blocked") {
                why.replaceChildren(instead + " 이 컴퓨터를 골랐습니다.",trouble ?? "");
                return useLocal(true);
            }
            if (state !== "checking") open = false;
            update();
        },
        local() {
            wanted.environment = "local";
            useLocal(false);
            environment.focus();
        },
    });
    function useLocal(instead: boolean) {
        open = false;
        replaced = instead;
        start = undefined;
        why.hidden = !instead;
        draw();
    }

    const profileRow = field("프로필",profile).root, checkoutRow = field("작업 사본",checkout).root, summary = h("small",{class:"ui-quiet"});
    const settings = button("실행 환경 열기",container.settings,{data:{action:"environments"}});
    const further = details("고급",[profileRow,accountRow,checkoutRow,folders,settings]);
    further.classList.add("further");
    further.querySelector("summary")!.append(summary);
    /** Not the usual choice, so the user should see it without looking for it. */
    const special = () => environment.value === "docker" && (profile.value !== usual.profile || !!profile.selectedOptions[0]?.disabled || !!account.value)
        || checkout.value !== usualCheckout || [...others.values()].some(o => o.box.checked);

    // Looking at logins takes a moment, so only for a choice that needs it. Without an answer the profile chooses.
    let connected: Accounts | undefined, looking = false, noneLeft = false;
    const agent = () => agents.includes(runtime.value);
    function drawAccounts(docker: boolean) {
        const own = docker ? connected?.profiles.find(p => p.name === profile.value)?.accounts ?? [] : [];
        const usable = own.flatMap(id => connected!.accounts.filter(a => a.id === id && a.runtime === runtime.value));
        accountRow.hidden = !usable.length;
        const problems = usable.map(a => a.blocked && accountProblem(a.blocked,a.alias + " 계정"));
        setOptions(account,[{value:"",label:"자동 선택"},...usable.map((a,i) => ({value:a.id,
            label:a.alias + (problems[i]?.usable ? " (" + problems[i].badge + ")" : ""),
            blocked:problems[i]?.usable ? undefined : problems[i]?.badge}))]);
        // Only if none is left. The start decides for itself, because this can have changed since.
        noneLeft = problems.length > 0 && problems.every(p => p && !p.usable);
        accountField.error(noneLeft ? problems.map(p => p!.text).join(" ") : "");
    }
    const absent = () => names.get(runtime.value) + "가 이 컴퓨터에 설치되어 있지 않습니다.";
    const lacks = (id: string) => environment.value === "local" && missing.includes(id);
    /** A container brings its own tools. This computer has only what the user installed. */
    function drawTools() {
        for (const option of runtime.options) {
            const label = names.get(option.value) + (lacks(option.value) ? " (설치되지 않음)" : "");
            if (option.text !== label) option.text = label;
        }
        // An environment of an extension takes no agent, so what was chosen instead of one stays.
        if (named || !environment.value.includes("/")) runtime.value = named || !lacks(tool) ? tool : [...agents,"shell"].find(id => !lacks(id))!;
        toolNote.hidden = runtime.value === tool;
        toolNote.textContent = toolNote.hidden ? "" : "이 컴퓨터에 " + names.get(tool) + "가 없어 대신 고른 도구입니다.";
        toolRow.error(lacks(runtime.value) ? absent() : "");
    }
    /** Only combinations that the server can start. */
    function limitPlaces() {
        for (const option of environment.options) {
            const external = option.value.includes("/");
            option.disabled = option.value === "docker" ? runtime.value.includes("/") : external && agent();
        }
    }
    function draw() {
        limitPlaces();
        const possible = !replaced && [...environment.options].some(o => o.value === wanted.environment && !o.disabled);
        environment.value = possible ? wanted.environment : "local";
        drawTools();
        limitPlaces();
        const local = environment.value === "local", docker = environment.value === "docker";
        profileRow.hidden = settings.hidden = !docker;
        profile.value = docker ? wanted.profile : "default";
        if (docker && agent() && !looking) {
            looking = true;
            app.request<Accounts>("accountList").then(list => { connected = list; draw(); },() => undefined);
        }
        drawAccounts(docker);
        checkoutRow.hidden = project.checkouts.length < 2;
        folders.hidden = !local || !agent() || others.size < 2;
        for (const [id,{box,row}] of others) {
            row.hidden = id === checkout.value;
            if (row.hidden || folders.hidden) box.checked = false;
        }
        further.hidden = !docker && checkoutRow.hidden;
        const path = project.checkouts.find(c => c.id === checkout.value)?.path;
        const login = docker && profile.value !== "default" ? profile.value : "", folder = !checkoutRow.hidden && path ? folderName(path) : "";
        setText(summary,[login,folder].filter(Boolean).join(" · "));
        if (special() || noneLeft) further.open = true;
        note.textContent = notes[local ? "local" : docker ? "docker" : "extension"];
        // Last: it may choose this computer and draw again.
        container.show(docker);
        update();
    }
    let start: (() => Promise<Session>) | undefined, session: Session | undefined, asked: Promise<Session> | undefined;
    runtime.addEventListener("change",() => { named = true; tool = runtime.value; });
    environment.addEventListener("change",() => { open = replaced = false; why.hidden = true; wanted.environment = environment.value; });
    profile.addEventListener("change",() => { open = false; wanted.profile = profile.value; });
    // After the listeners above, which say what the user wants.
    for (const input of [runtime,environment,profile,account,checkout,...[...others.values()].map(o => o.box)])
        input.addEventListener("change",() => { start = undefined; draw(); });

    return {
        place,
        nodes:[toolRow.root,toolNote,field("실행 위치",environment).root,why,container.root,note,
            project.loose && h("p",{class:"ui-quiet"},"만든 파일은 " + project.checkouts[0].path + " 폴더에 저장됩니다."),further].filter(n => !!n),
        draw,
        focus() { runtime.focus(); },
        main() {
            return startButton(environment.value,container.state(),!!checkout.value,lacks(runtime.value) ? absent() : "");
        },
        /** Whoever closes the dialog meanwhile does not want a session any more. */
        async prepare() { if (environment.value === "docker") await container.ensure(); },
        async submit() {
            const chosen = [...others].filter(([,o]) => o.box.checked).map(([id]) => id);
            start ??= startSession({project:project.id,checkout:checkout.value,...(chosen.length ? {checkouts:chosen} : {}),
                environment:environment.value,runtime:runtime.value,profile:profile.value,...(account.value ? {account:account.value} : {})});
            try { session = await (asked = start()); }
            catch (error) {
                if (!undecided(error)) {
                    start = undefined;
                    // The container may have changed since it was looked at, whatever the refusal is about.
                    if (environment.value === "docker") container.look();
                }
                throw error;
            }
        },
        started:() => ({session,asked}),
        /** The dialog was closed. */
        end() { container.end(); },
    };
}
