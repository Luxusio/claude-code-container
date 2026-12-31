import type { Blocked } from "../../src/account/domain/index.js";
import { accountProblem } from "../accounts/parts/blocked";
import { createStep } from "../app/change";
import type { Answers } from "../app/answers";
import type { App } from "../app/contract";
import { folderName, setText } from "../app/dom";
import { pluginRuntimes, type Choice } from "../app/plugins";
import { failure } from "../app/failure";
import { createFolders, folderFailure } from "../app/folders";
import { installs, lacking } from "../app/installs";
import { runtimes } from "../app/labels";
import { looseFolder } from "../app/loose";
import { page } from "../app/page";
import type { Project, Session } from "../app/store";
import { button, checkbox, choice, details, field, form, h, icon, input, loading, restFocus, select, setOptions, alterOption, type Select } from "../ui";
import { leaveDialog } from "../ui/organisms/held";
import { createContainer, said } from "./container";
import { lastChoice, rememberChoice } from "./last-choice";
import { startButton, type Main } from "./place";
import { toolName } from "./parts/state";
import { createSource } from "./source";
import { startSession, undecided } from "./start";

/** A dialog around the choice of one folder. The button names it. */
async function chooseFolder(app: App, options: {title: string; about: string; note: string; submit(path: string): Promise<void>; back?: Element | null}) {
    let main: (state: Main) => void = () => { /* until the dialog is there */ };
    function update() {
        const choice = folders.choice();
        main("path" in choice ? {label:choice.name + " 연결",blocked:""} : {label:"연결",blocked:choice.blocked});
    }
    const folders = createFolders(app,update);
    return form({title:options.title,about:options.about,action:"연결",back:options.back,body:[h("p",{class:"ui-quiet"},options.note),folders.root],
        opened(own) { main = own; update(); },
        failed(error) { folders.refused(error); return undefined; },
        async submit() {
            const choice = folders.choice();
            if ("path" in choice) await options.submit(choice.path);
        }});
}

/** One dialog for every new project: a name, and the folder with its files if there is one. Without a folder it gets a new one. */
export async function createProject(app: App, back?: Element | null) {
    let made: Project | undefined, isKnown = false, making = createStep<Project>(), main: (state: Main) => void = () => { /* until the dialog is there */ };
    const source = createSource(app,changed), name = input({max:100,placeholder:"프로젝트 이름",label:"프로젝트 이름",oninput:changed});
    /** The name that came with the folder. It goes with it, unless the user has written another one. */
    let given = "";
    /** Why the last choice was refused. It says nothing about another one. */
    let refused: {folder: string | undefined; shown: Element} | undefined;
    /** The folder that was asked for, and the projects before that. The news of a new project can arrive before the answer that made it. */
    let asked: {folder: string; before: Set<string>} | undefined;
    function changed() {
        const folder = source.folder(), next = folder ? folderName(folder).slice(0,100) : "";
        if (next !== given) {
            if (name.value.trim() === given) name.value = next;
            given = next;
        }
        if (refused && refused.folder !== folder) { refused.shown.remove(); refused = undefined; }
        main({label:"프로젝트 만들기",blocked:source.choosing() ? "소스 폴더를 먼저 고르세요." : name.value.trim() ? "" : "프로젝트 이름을 입력하세요."});
    }
    const accepted = await form({title:"프로젝트 만들기",about:"",action:"프로젝트 만들기",back,body:[h("div",{class:"project-name"},icon("folder"),name),source.root],
        opened(own) { main = own; changed(); },
        failed(error) {
            const shown = folderFailure(app,error);
            refused = shown && {folder:source.folder(),shown};
            return shown;
        },
        async submit() {
            const path = source.folder(), called = name.value.trim();
            if (path === undefined) asked = undefined;
            // Pressed again after a lost answer, the project can be there because of the first time.
            else if (asked?.folder !== path) asked = {folder:path,before:new Set(page().store.projects().map(p => p.id))};
            made = (await app.change({about:called + " 프로젝트",done:() => "만들었습니다.",
                run:send => path ? send<Project>("projectOpen",{path,name:called}) : making(called,requestId => send<Project>("projectCreate",{name:called,requestId}))})).value;
            isKnown = asked?.before.has(made.id) ?? false;
            page().store.put(made);
            await page().store.load();
        }});
    if (!accepted || !made) return;
    // It keeps its own name, whatever was just written.
    if (isKnown) app.say("이미 추가한 폴더라서 ‘" + made.name + "’ 프로젝트를 열었습니다.");
    // Whoever adds a project wants to work in it. Its main conversation is there without a question before it.
    app.select({project:made.id});
}

/** Connects a folder as a project, or finds the project that has it. */
export async function openProject(app: App, path: string) {
    const {value:project} = await app.change({about:path + " 프로젝트 만들기",done:() => "만들었습니다.",run:send => send<Project>("projectOpen",{path})});
    page().store.put(project);
    await page().store.load();
    return project;
}

export async function connectFolder(app: App, project: Project, checkout?: string) {
    await chooseFolder(app,{title:checkout ? "폴더의 새 위치 연결" : "폴더 연결",about:checkout ?? project.id,
        note:checkout ? "폴더를 옮긴 뒤 새 위치를 알려줄 때 사용합니다." : "같은 프로젝트에서 함께 쓸 저장소나 작업 사본을 연결합니다.",async submit(path) {
            const params = {project:project.id,path,...(checkout ? {checkout} : {})};
            // It makes sure that the folder is the same repository, and has its own words for a refusal.
            if (checkout) await import("../repositories/words");
            await app.change({about:path + " 폴더 연결",done:() => "연결했습니다.",
                run:send => send(checkout ? "repositoryRelink" : "checkoutConnect",params)});
            await page().store.load();
        }});
}

/** A session without a project. It gets an empty folder of its own, which stays there with what is written into it. */
export async function createLoose(app: App, back?: Element | null) {
    const {store} = page();
    let loose: Project | undefined;
    return openSessionForm(app,{title:"프로젝트 없이 새 세션",about:"loose",back,async load(isClosed) {
        if (!loose) {
            loose = (await app.change({about:"새 세션",shown:() => true,done:() => undefined,run:send => looseFolder<Project>(send)})).value;
            store.put(loose);
            void store.load();
        }
        if (isClosed()) return undefined;
        const offered = await offers(app,loose.id);
        return isClosed() ? undefined : {project:loose,offered};
    }});
}


const agents = ["claude","codex","antigravity"];
export const notes = {
    local:"이 컴퓨터의 사용자 권한 전체로 실행됩니다. CCC가 파일, 네트워크, 프로세스 접근을 제한할 수 없습니다. 도구는 이 컴퓨터의 로그인을 사용합니다.",
    docker:"프로젝트 폴더, 프로필, SSH 키와 지원하는 도구의 로그인 폴더가 연결되고 네트워크는 열려 있습니다. 컨테이너는 중지할 때까지 계속 실행됩니다.",
    plugin:"플러그인이 이 컴퓨터의 사용자 권한으로 실행 명령을 만듭니다. 격리 범위는 그 환경에 따릅니다.",
};

/** Settings, profiles and plugins as they are now. Plugins may be unavailable. The built-in choices work without them.
 *  Without the saved place or the profiles there is nothing to start from: a default in their place could be another login. */
async function offers(app: App, project: string) {
    const {store} = page();
    const [options,{effective:usual},extended] = await Promise.all([store.loadOptions(),
        app.request("environmentList",{project}),
        pluginRuntimes(app).catch(() => ({runtimes:[],environments:[]}))]);
    return {...options,usual,extended};
}
type Offers = Awaited<ReturnType<typeof offers>>;

interface SessionDialog {
    title: string;
    about: string;
    back?: Element | null;
    like?: Session;
    load(isClosed: () => boolean): Promise<{project: Project; offered: Offers} | undefined>;
}
async function openSessionForm(app: App, {title,about,back,like,load}: SessionDialog) {
    const {store} = page();
    const waiting = h("div",{class:"choices-loading",tabIndex:-1,autofocus:true},loading("선택할 항목을 불러오는 중","choices"));
    const body = h("div",{class:"choices"},waiting);
    let main: (state: Main) => void = () => { /* until the dialog is there */ }, closed = false, turn = 0;
    const update = () => main(choice?.main() ?? {label:"시작",blocked:"불러오는 중"});
    let loaded: Project | undefined, choice: ReturnType<typeof sessionChoice> | undefined;
    async function read() {
        const mine = ++turn, held = waiting.contains(document.activeElement);
        waiting.replaceChildren(loading("선택할 항목을 불러오는 중","choices"));
        if (held) waiting.focus({preventScroll:true});
        try {
            const result = await load(() => closed || mine !== turn);
            if (closed || mine !== turn || !result) return;
            loaded = result.project;
            const kept = waiting.contains(document.activeElement);
            choice = sessionChoice(app,loaded,result.offered,like,update);
            body.replaceChildren(...choice.nodes);
            choice.draw();
            if (kept) choice.focus();
        } catch (error) {
            if (closed || mine !== turn) return;
            const kept = waiting.contains(document.activeElement);
            waiting.replaceChildren(failure(app,error,{again:() => void read(),check:() => void read()}) ?? "");
            if (kept) waiting.focus({preventScroll:true});
        }
    }
    void read();
    const accepted = await form({title,about,action:"시작",back,body:[body],
        opened(own) { main = own; update(); },
        prepare:() => choice?.prepare(),
        submit:() => choice?.submit(),
        failed:error => error === said ? undefined : failure(app,error,{scope:choice?.place()})});
    closed = true;
    turn++;
    choice?.end();
    const {session,asked} = choice?.started() ?? {};
    if (accepted && session) return app.select({project:session.project,session:session.id});
    // Closing the dialog does not take back a request that is on its way.
    asked?.then(s => app.say("취소하기 전에 " + s.title + " 세션이 시작되었습니다. 프로젝트의 스레드 목록에서 열거나 종료하세요.","error"),error => {
        if (!undecided(error) || !loaded) return;
        const projectId = loaded.id;
        app.failed(error,{check:() => store.loadSessions(projectId)});
        void store.loadSessions(projectId);
    });
}
/** The dialog is there at once, and its choices as soon as they are known. A slow answer neither looks like a click that
 *  did nothing nor opens something later. `like`: starts with the choices of an earlier session. Otherwise with the saved
 *  environment of the project. `back` gets the focus if no session comes out of it. */
export async function createSession(app: App, projectId: string, like?: Session, back?: Element | null) {
    const project = page().store.project(projectId);
    if (!project) return;
    return openSessionForm(app,{title:project.loose ? "프로젝트 없이 새 세션" : project.name + "에 새 스레드",about:project.id,back,like,async load(isClosed) {
        const offered = await offers(app,projectId);
        return isClosed() ? undefined : {project,offered};
    }});
}

const noFolder = "프로젝트의 폴더를 찾을 수 없습니다. 프로젝트의 ‘정보’에서 새 위치를 연결하세요.";
const checkoutState: Record<Exclude<Project["checkouts"][number]["state"],"ready">,string> = {
    away:"드라이브 응답 없음",
    replaced:"다른 폴더로 바뀜",
    missing:"폴더 없음",
};
function josa(word: string, batchim: string, open: string) {
    const last = word.trim().slice(-1), code = last.codePointAt(0) ?? 0;
    const has = code >= 0xac00 && code <= 0xd7a3 ? (code - 0xac00) % 28 !== 0 : /[lmn013678]$/i.test(last);
    return word + (has ? batchim : open);
}
/** Everything that is chosen for a new session, and its start. */
function sessionChoice(app: App, project: Project, offered: Offers, like: Session | undefined, update: () => void) {
    const {profiles,defaultTool,usual,extended} = offered;
    let {missing = []} = offered;
    const more = (list: Choice[]) => list.map(c => ({value:c.id,label:c.title}));
    const usualTool = defaultTool === "agy" ? "antigravity" : defaultTool, base = {tool:usualTool,...usual};
    const toolOptions = [...[...agents,"shell"].map(id => [id,runtimes[id]]).map(([value,label]) => ({value,label,logo:value})),...more(extended.runtimes).map(o => ({...o,logo:"plugin"}))];
    const names = new Map(toolOptions.map(o => [o.value,o.label]));
    const last = like ? {} : lastChoice(project.id,base), known = (value?: string) => value !== undefined && names.has(value) ? value : undefined;
    const runtime = choice("도구",toolOptions,{name:"runtime",value:like?.refs.runtime ?? known(last.runtime) ?? usualTool});
    /** The tool of the earlier session comes from a plugin that is not there now. The user chooses another one. */
    const goneTool = like && !known(like.refs.runtime) ? toolName(like.refs.runtime) + " 도구를 지금 쓸 수 없습니다. 플러그인이 꺼졌거나 제거되었습니다. 다른 도구를 고르거나 플러그인을 켜세요." : "";
    /** The tool the user wants. Until the user has named one, a tool that is not installed gives way to one that is. */
    let tool = goneTool ? like!.refs.runtime : runtime.value, named = !!like;
    const toolNote = h("p",{hidden:true});
    /** For the wanted tool, or for the first one if there is no agent at all. */
    const install = h("div",{hidden:true});
    let offeredInstall: string | undefined;
    const environment = select([{value:"local",label:"이 컴퓨터"},{value:"docker",label:"Docker 컨테이너"},...more(extended.environments)]);
    const closed = new Map(environment.offered.map(o => [o.value,o.blocked]));
    // What the user wants, also while another choice does not allow it. Otherwise a look at another tool would end in Local.
    const wanted = like?.refs.environment ? {environment:like.refs.environment,profile:like.refs.profile ?? "default"} : {...usual,...last.place};
    if (!environment.offered.some(o => o.value === wanted.environment)) wanted.environment = usual.environment;
    const profile = select([...profiles.map(p => ({value:p.id,label:p.name})),
        // Another profile in its place would be another login.
        ...(profiles.some(p => p.id === wanted.profile) ? [] : [{value:wanted.profile,label:wanted.profile,blocked:"사용할 수 없음"}])]);
    const ready = project.checkouts.filter(c => c.state === "ready");
    const before = like?.refs.cwdRef, offeredFolders = project.checkouts.map(c => ({value:c.id,label:c.path,blocked:c.state === "ready" ? undefined : checkoutState[c.state]}));
    const checkout = select([...offeredFolders,...(before === undefined || project.checkouts.some(c => c.id === before) ? [] : [{value:before,label:"이전 폴더",blocked:"연결이 해제됨"}])]);
    // Another folder in its place would be a surprise, so it stays chosen although nothing can start there.
    if (before !== undefined) checkout.value = before;
    // Without any that can be used, the first one says what is wrong with it.
    else if (!ready.length && project.checkouts.length) checkout.value = project.checkouts[0].id;
    /** Also if there is none to choose: every folder of the project is missing, or it has none. */
    const goneFolder = () => !checkout.offered.some(o => o.value === checkout.value && !o.blocked);
    const usualCheckout = ready[0]?.id;
    const others = new Map(ready.map(c => {
        const row = checkbox(c.path,{checked:!!like && c.id !== like.refs.cwdRef && !!like.refs.checkouts?.includes(c.id)});
        return [c.id,{box:row.querySelector("input")!,row}];
    }));
    const folders = h("fieldset",{class:"together"},h("legend",{},"함께 사용할 폴더"),...[...others.values()].map(o => o.row),
        h("small",{class:"ui-quiet"},"위 작업 사본에서 시작하고, 선택한 폴더도 읽고 바꿀 수 있습니다."));
    environment.name = "environment"; profile.name = "profile"; checkout.name = "checkout";
    const why = h("div",{class:"ui-stack why",hidden:true,attrs:{role:"status"}}), note = h("p",{class:"ui-quiet"});

    /** Until the user has chosen a place, one that does not work gives way to this computer. */
    let open = true;
    /** CCC took this computer because the wanted place does not work. That is shown, and no wish of the user. */
    let replaced = false;
    const target = () => ({project:project.id,checkout:checkout.value,profile:profile.value});
    /** For another panel. The usual profile is no choice of the user, and that panel finds it by itself. */
    const place = () => ({project:project.id,checkout:checkout.value,...(wanted.profile === usual.profile ? {} : {profile:wanted.profile})});
    let ended = false;
    const ac = new AbortController();
    const container = createContainer(app,project.name,target,place,{
        changed({state,label,instead,trouble}) {
            if (ended) return;
            if (label || !replaced) alterOption(environment,"docker",{label:"Docker 컨테이너" + (label && " (" + label + ")")});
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
            (further.open ? environment : further.querySelector<HTMLElement>("summary"))?.focus();
        },
    });
    function useLocal(instead: boolean) {
        open = false;
        replaced = instead;
        start = undefined;
        why.hidden = !instead;
        draw();
    }

    const profileRow = field("프로필",profile).root, checkoutRow = field("작업 사본",checkout).root, summary = h("span",{});
    const settings = button("실행 환경 열기",container.settings,{data:{action:"environments"}});
    const further = details("",[field("실행 위치",environment).root,note,profileRow,checkoutRow,folders,
        project.loose && h("p",{class:"ui-quiet"},"만든 파일은 " + project.checkouts[0].path + " 폴더에 저장됩니다."),settings].filter(n => !!n));
    further.classList.add("further");
    further.querySelector("summary")!.replaceChildren(summary," ",h("span",{class:"change"},"변경"));
    const nameIn = (list: Select) => list.offered.find(o => o.value === list.value)?.label ?? "";
    /** In one line all that differs from the usual, so nobody has to open the rest to find it. */
    function inLine() {
        const where = environment.value === "docker" ? "Docker에서 실행" : environment.value === "local" ? "이 컴퓨터에서 실행, 내 권한 전체"
            : nameIn(environment) + "에서 실행";
        const path = checkout.value !== usualCheckout && nameIn(checkout), more = [...others.values()].filter(o => o.box.checked).length;
        return [where,environment.value === "docker" && (profile.value !== "default" || nameIn(profile).includes("@")) && "프로필 " + nameIn(profile),
            path && folderName(path) + (goneFolder() ? " (사용할 수 없음)" : ""),more && "폴더 " + more + "개 더"].filter(Boolean).join(" · ");
    }

    // Only for a choice that needs it. Without an answer the start finds out.
    const noAccount = h("p",{class:"ui-problem",hidden:true});
    let connected: Answers["accountList"] | undefined, looking = false, account: string | undefined;
    const agent = () => agents.includes(runtime.value);
    function drawAccounts(docker: boolean) {
        const own = docker ? connected?.profiles.find(p => p.name === profile.value)?.accounts ?? [] : [];
        // A profile has one login of each tool, so choosing the profile is choosing the account.
        const used = connected?.accounts.find(a => own.includes(a.id) && a.runtime === runtime.value);
        for (const option of profile.offered) {
            const login = connected?.logins.find(l => l.runtime === runtime.value && l.source === option.value);
            const known = profiles.find(p => p.id === option.value);
            if (known) alterOption(profile,option.value,{label:known.name + (login?.email ? " · " + login.email : agent() && connected && !login ? " · 로그인 전" : "")});
        }
        account = used?.id;
        // The start decides for itself, because this can have changed since.
        setText(noAccount,used?.blocked ? accountProblem(used.blocked,used.alias + " 계정").text : "");
        noAccount.hidden = !noAccount.textContent;
    }
    const absent = () => josa(names.get(runtime.value) ?? runtime.value,"이","가") + " 이 컴퓨터에 설치되어 있지 않습니다.";
    const lacks = (id: string) => environment.value === "local" && missing.includes(id);
    /** A container brings its own tools. This computer has only what the user installed. */
    function drawTools() {
        for (const id of names.keys()) runtime.dim(id,lacks(id) ? "이 컴퓨터에 설치되지 않음" : "");
        // An environment of a plugin takes no agent, so what was chosen instead of one stays.
        if (named || !environment.value.includes("/")) runtime.value = named || !lacks(tool) ? tool : [...agents,"shell"].find(id => !lacks(id))!;
        setText(toolNote,!runtime.value ? goneTool : lacks(runtime.value) ? absent() : runtime.value === tool ? ""
            : "이 컴퓨터에 " + josa(names.get(tool) ?? tool,"이","가") + " 없어 " + josa(names.get(runtime.value) ?? runtime.value,"을","를") + " 골랐습니다.");
        toolNote.hidden = !toolNote.textContent;
        const wants = [tool,...agents].find(id => Object.hasOwn(installs,id) && lacks(id)), offered = lacks(tool) || agents.every(lacks) ? wants : undefined;
        const wasInInstall = install.contains(document.activeElement);
        install.hidden = offered === undefined;
        if (offered !== offeredInstall) {
            offeredInstall = offered;
            install.replaceChildren(...(offered !== undefined ? [h("p",{},lacking(offered)),button(installs[offered].name + " 설치",() => { if (leaveDialog(install)) app.open("install",{tool:offered}); })] : []));
            if (wasInInstall) restFocus(offered !== undefined ? install : install.parentElement ?? runtime.root);
        } else if (wasInInstall && install.hidden) {
            restFocus(install.parentElement ?? runtime.root);
        }
        // One text about the same thing is enough.
        if (offered === runtime.value) toolNote.hidden = true;
    }
    /** Only combinations that the server can start. */
    function limitPlaces() {
        for (const {value} of environment.offered) alterOption(environment,value,{blocked:value === "docker" && runtime.value.includes("/") ? "이 도구는 Docker에서 실행할 수 없음"
            : value.includes("/") && agent() ? "AI 도구는 여기서 실행할 수 없음" : closed.get(value)});
    }
    function draw() {
        if (ended) return;
        limitPlaces();
        const possible = !replaced && environment.offered.some(o => o.value === wanted.environment && !o.blocked);
        environment.value = possible ? wanted.environment : "local";
        drawTools();
        limitPlaces();
        const active = document.activeElement, hadFocus = (el: HTMLElement) => !!active && el.contains(active);
        const wasInProfile = hadFocus(profileRow), wasInSettings = hadFocus(settings);
        const wasInCheckout = hadFocus(checkoutRow), wasInFolders = hadFocus(folders);
        const focusedRow = [...others.values()].find(({row}) => hadFocus(row))?.row;
        const wasInContainer = hadFocus(container.root);
        const local = environment.value === "local", docker = environment.value === "docker";
        profileRow.hidden = settings.hidden = !docker;
        profile.value = docker ? wanted.profile : "default";
        if (docker && agent() && !looking) {
            looking = true;
            app.request("accountList",{},ac.signal).then(list => { if (ended) return; connected = list; draw(); },() => undefined);
        }
        drawAccounts(docker);
        // Nothing can start with it, so the choice of another one is in sight at once.
        if (docker && !profiles.some(p => p.id === profile.value)) further.open = true;
        if (goneFolder()) further.open = true;
        checkoutRow.hidden = checkout.offered.length < (goneFolder() ? 1 : 2);
        folders.hidden = !local || !agent() || others.size < 2;
        for (const [id,{box,row}] of others) {
            row.hidden = id === checkout.value;
            if (row.hidden || folders.hidden) box.checked = false;
        }
        if ((wasInProfile && profileRow.hidden) || (wasInSettings && settings.hidden)
            || (wasInCheckout && checkoutRow.hidden)
            || (wasInFolders && (folders.hidden || !!focusedRow?.hidden))) restFocus(further);
        setText(summary,inLine());
        note.textContent = notes[local ? "local" : docker ? "docker" : "plugin"];
        // Last: it may choose this computer and draw again.
        container.show(docker && !goneFolder());
        if (wasInContainer && container.root.hidden && (!document.activeElement || document.activeElement === document.body || document.activeElement === active)) restFocus(further);
        update();
    }
    // A tool was installed or removed while the dialog is open.
    const lookAgain = () => void page().store.loadOptions().then(now => { if (ended) return; const before = missing.join(); ({missing} = now); if (before !== missing.join()) draw(); },() => undefined);
    const offTools = app.onEvents(["tools.changed"],lookAgain);
    // Nobody tells of a tool that the user installs outside of CCC, so whoever comes back from there finds it.
    window.addEventListener("focus",lookAgain);
    let start: (() => Promise<Session>) | undefined, session: Session | undefined, asked: Promise<Session> | undefined;
    runtime.root.addEventListener("change",() => { named = true; tool = runtime.value; });
    environment.addEventListener("change",() => { open = replaced = false; why.hidden = true; wanted.environment = environment.value; });
    profile.addEventListener("change",() => { open = false; wanted.profile = profile.value; });
    // After the listeners above, which say what the user wants.
    for (const input of [runtime.root,environment,profile,checkout,...[...others.values()].map(o => o.box)])
        input.addEventListener("change",() => { start = undefined; draw(); });

    return {
        place,
        // What is learned later has its room from the beginning, so the buttons below never move away from the pointer.
        nodes:[runtime.root,further,h("div",{class:"start-state"},toolNote,install,why,noAccount,container.root)],
        draw,
        focus() { runtime.focus(); },
        main() {
            if (!runtime.value) return {label:"시작",blocked:"도구를 고르세요."};
            if (goneFolder()) {
                const current = project.checkouts.find(c => c.id === checkout.value);
                if (ready.length > 0) return {label:"시작",blocked:current?.state === "away" ? "이전 폴더의 드라이브가 응답하지 않습니다. 다른 작업 사본을 고르세요." : "이전 폴더를 쓸 수 없습니다. 다른 작업 사본을 고르세요."};
                const state = current?.state ?? (project.checkouts.some(c => c.state === "away") ? "away" : project.checkouts.some(c => c.state === "replaced") ? "replaced" : "missing");
                return {label:"시작",blocked:state === "away" ? "프로젝트의 드라이브가 응답하지 않습니다. 드라이브를 확인한 뒤 이 창을 다시 여세요."
                    : state === "replaced" ? "같은 경로에 다른 폴더가 있습니다. 프로젝트의 ‘정보’에서 새 위치를 연결하세요." : noFolder};
            }
            return startButton(environment.value,container.state(),!!checkout.value,lacks(runtime.value) ? absent() : "");
        },
        /** Whoever closes the dialog meanwhile does not want a session any more. */
        async prepare() { if (environment.value === "docker") await container.ensure(); },
        async submit() {
            const chosen = [...others].filter(([,o]) => o.box.checked).map(([id]) => id);
            start ??= startSession({project:project.id,checkout:checkout.value,...(chosen.length ? {checkouts:chosen} : {}),
                environment:environment.value,runtime:runtime.value,profile:profile.value,...(account ? {account} : {})});
            const mine = asked = start();
            try {
                session = await mine;
                rememberChoice(project.id,base,{runtime:tool,place:{...wanted}});
            }
            catch (error) {
                // The container may have changed since it was looked at, whatever the refusal is about.
                if (!undecided(error) && environment.value === "docker") container.look();
                throw error;
            } finally {
                if (asked === mine) asked = undefined;
            }
        },
        started:() => ({session,asked}),
        /** The dialog was closed. */
        end() { ended = true; ac.abort(); container.end(); offTools(); window.removeEventListener("focus",lookAgain); },
    };
}
