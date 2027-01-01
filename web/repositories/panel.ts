import "./panel.css";
import { questions } from "../accounts/parts/question";
import { createIntents } from "../app/change";
import { RequestError, type App, type PanelModule, type Scope, type Send } from "../app/contract";
import { explain, explainLine } from "../app/errors";
import { examplePath } from "../app/folder";
import { createReading } from "../app/reading";
import { badge, button, confirm, effects, empty, field, h, iconButton, input, notice, restFocus, row, section, select, setButton, setOptions,
    type ButtonOptions, type Child, type Field, type NoticeActions, type NoticeContent, type NoticeStep, type Tone } from "../ui";
import { hideTip, resting, showTip } from "../ui/atoms/tip";
import { pressing } from "../ui/organisms/late";
import { folderPlace, folderProblem, type FolderFacts } from "./parts/folder";
import { linkRepairs, some } from "./words";

interface Folder extends FolderFacts {
    checkout: string; repository?: string; inside?: string; sessions: number; copy?: string; base?: {ref: string; sha: string}; target?: string;
    head?: string; branch?: string; ahead?: number; behind?: number; changes?: number; operation?: string; emptySubmodules?: number;
}
interface Repository { id: string; kind: "folder" | "managed"; name: string; url?: string }
interface Other { copy: string; path: string; branch: string; state: string; missing: boolean; /** Its drive does not answer. */ away?: boolean; /** CCC works on it right now. */ making?: boolean }
interface Overview { folders: Folder[]; repositories: Repository[]; others: Other[] }
interface Provider { id: string; title: string }
interface Candidate { ref: string; sha: string }
/** `unknown`: Git could not answer, so CCC leaves the branch as it is. */
type BranchEnd = "deleted" | "kept" | "unknown";
interface Facts {
    path: string; branch: string; head?: string; branchEnd?: BranchEnd; missing: boolean; unpushed: number;
    submoduleWork: string[]; users: string[]; unreadable: string[]; nested: string[];
    files: string[]; commits: {sha: string; subject: string}[]; ignored: string[]; ignoredCount: number; tags: string[]; /** They stand still and go with the folder. */ containers?: string[]; contents: string; release?: string;
    /** Sessions that may work in the folder: CCC cannot find a folder that they were started with. */
    unlocated: {title: string; project: string}[];
    objections: {code: string; message?: string}[];
}
/** The folder that a working copy is merged into. */
interface Target { checkout: string; branch: string; source: string }
interface Remote { id: string; name: string; cloneUrl: string }

const short = (ref: string) => /^[0-9a-f]{40,64}$/.test(ref) ? ref.slice(0,8) : ref.replace(/^refs\/(heads|remotes|tags)\//,"");
const waiting = "앞선 작업이 끝나면 누를 수 있습니다.";
const operationNames: Record<string,string> = {merge:"병합",rebase:"리베이스","cherry-pick":"체리픽",revert:"되돌리기",bisect:"이진 탐색",am:"패치 적용"};

/** Why nothing was done, and where the user can do something about it. */
interface Refusal { content: NoticeContent; next?: NoticeStep }
type Outcome = string | Refusal | undefined;
/** Sends a write. What the panel knows stays until its effect was read, and the buttons come back before that. */
type Hold = <T>(act: () => Promise<T>) => Promise<T>;
interface Work {
    /** After it went well, and only if the user is still at this panel. What it returns takes the place of the outcome. */
    then?(): string | undefined;
    /** Only for reading, or for a request that carries its request ID. A form that is still open is sent as it is by then: the user may
     *  have corrected it. */
    repeat?: true | {form: Form; asks(): boolean};
    /** The user typed the path of a folder, so one that is not there is a mistake too. Elsewhere a folder went missing that was there. */
    typesPath?: boolean;
    /** Where the user can correct this mistake. */
    at?(error: RequestError): Field | undefined;
}
/** A form above the list. One is open at a time. */
interface Form { root: HTMLElement; first: HTMLElement; inputs: HTMLInputElement[]; fields: Field[] }

export const mount: PanelModule["mount"] = (root,app: App,first: Scope) => {
    let scope = first, visible = false, inFront = false, disposed = false;
    const onVisibility = () => { if (!document.hidden && !visible) inFront = false; };
    document.addEventListener("visibilitychange",onVisibility);
    const question = questions();
    let pressed: HTMLButtonElement | undefined, opened: Form | undefined, opener: HTMLElement | undefined;
    let connected = new Set<string>();
    /** What is running for each project, and the latest turn of each project. */
    const doing = new Map<string,string>(), turns = new Map<string,number>();
    const busyHere = () => !!scope.project && doing.has(scope.project);

    const said = h("p",{attrs:{role:"status"}}), wrong = h("div"), outdated = h("div"), slot = h("div");
    const list = h("div",{class:"repos-list",tabIndex:-1});
    const adding = act("원격 저장소 추가",() => open(addForm),{kind:"main"}), connecting = act("내 폴더 연결",() => open(folderForm));
    const refresh = iconButton("refresh","새로고침",() => overview.refresh());
    const bar = h("div",{class:"repos-bar"},adding,connecting,refresh);
    const box = h("div",{class:"repos"},bar,h("div",{class:"repos-status"},said,wrong,outdated),h("div",{class:"repos-body"},slot,list));
    root.append(box);

    /** The one place that says what is going on, how it went or why it failed. */
    function show(content: string | HTMLElement = "") {
        const inside = wrong.contains(document.activeElement);
        said.textContent = typeof content === "string" ? content : "";
        wrong.replaceChildren(...typeof content === "string" ? [] : [content]);
        // The button of the notice that was pressed went with it.
        if (inside) restFocus(opened?.root.querySelector("h3") ?? list);
    }
    const check = async () => { if (await overview.refresh()) show(); };
    function failure(error: unknown, {again}: NoticeActions = {}) {
        const shown = explain(error);
        if (!shown) return undefined;
        const {next} = shown;
        // A way that leads to this panel leads nowhere.
        const way = next?.panel === "repositories" ? undefined : next;
        return notice(shown,{again,check,close:() => show(),
            next:way && {label:way.label,run:() => app.open(way.panel,way.scope)}});
    }
    /** A button of this panel. While something runs in this project, its other actions wait; pure navigation stays open. */
    function act(label: string, run: () => unknown, options: ButtonOptions = {}) {
        const nav = options.data?.nav === "true";
        const made: HTMLButtonElement = button(label,() => { if (!nav) pressed = made; return run(); },{...options,blocked:!nav && busyHere() ? waiting : ""});
        return made;
    }
    function lock() {
        const locked = busyHere();
        for (const b of box.querySelectorAll<HTMLButtonElement>(".ui-button,button.ui-row-main")) {
            if (b === pressed || b.dataset.nav === "true") continue;
            setButton(b,{blocked:locked ? waiting : ""});
        }
    }
    /** The user went on to something else. Who only looks at another tab of the browser comes back. */
    const left = (project?: string) => disposed || scope.project !== project || !inFront;
    /** The next step of what runs. */
    function says(project: string | undefined, text: string) {
        if (project && doing.has(project)) doing.set(project,text);
        if (!left(project)) show(text);
    }
    /** `about` names what it changes, for a user who is somewhere else at the end. */
    function change(about: string, text: string, run: (send: Send) => Promise<Outcome>, options?: Work) {
        const {project} = scope, here = () => scope.project === project, done = (outcome: Outcome) => typeof outcome === "object" ? {...outcome.content,...(outcome.next ? {next:outcome.next} : {})} : outcome;
        return work(text,async (hold,latest) => {
            const {value} = await app.change({about,of:{project},shown:() => here() && latest(),done,run:send => hold(() => run(send))});
            return value;
        },options);
    }
    /** One thing at a time per project. Buttons come back when the real answer is known. */
    async function work(text: string, run: (hold: Hold, latest: () => boolean) => Promise<Outcome>, options: Work = {}): Promise<void> {
        const {project} = scope, {repeat,typesPath = false,at,then} = options;
        if (!project || doing.has(project)) return;
        doing.set(project,text);
        lock();
        show(text);
        const mine = (turns.get(project) ?? 0) + 1;
        turns.set(project,mine);
        const latest = () => turns.get(project) === mine;
        // What it found can be pressed at once, while the list is still read again.
        const free = () => {
            if (latest()) doing.delete(project);
            if (scope.project === project) {
                lock();
                pressed = undefined;
            }
        };
        const hold: Hold = act => overview.during(() => act().finally(free));
        let result: Outcome, error: unknown, failed = false;
        try {
            result = await run(hold,latest);
            if (result !== undefined && latest() && !left(project)) result = then?.() ?? result;
        }
        catch (thrown) { error = thrown; failed = true; }
        // Something that only reads holds nothing.
        if (latest() && doing.has(project)) free();
        // The page has told how a change ended.
        if (disposed || !latest() || scope.project !== project) return;
        const refusal = failed && error instanceof RequestError ? error : undefined;
        const isMistake = refusal?.kind === "input" || typesPath && refusal?.code === "folder-missing";
        const place = !isMistake || refusal.code.startsWith("unknown-") ? undefined : at?.(refusal);
        if (place) {
            const shown = explain(error);
            place.error(shown ? explainLine(shown) : undefined);
            place.root.querySelector("input")?.focus();
        }
        const refused = typeof result === "object" && notice(result.content,{close:() => show(),next:result.next});
        const again = repeat ? () => repeat !== true && repeat.asks() ? repeat.form.root.querySelector("form")!.requestSubmit() : work(text,run,options) : undefined;
        // One cause that also stops the reading is said once.
        const known = failed && overview.says(error);
        show(place || known ? "" : failed ? failure(error,{again}) : refused || (result as string | undefined) || "");
    }
    const wishes = createIntents();
    const write = <T>(send: Send, action: string, target: string, params: object) => wishes(action + "\0" + target).run(params,requestId => send<T>(action,{...params,requestId}));

    /** One opening of a form. An answer belongs to the opening that asked, not to a later one of the same form. */
    let opening: object | undefined;
    const submits: HTMLButtonElement[] = [];
    function asker() {
        const mine = opening;
        return () => !!mine && opening === mine;
    }
    function open(form: Form) {
        opening = {};
        results.replaceChildren();
        // The button that opened it is the one in use, also if it lies in the list.
        const from = document.activeElement;
        if (opened !== form) opener = from instanceof HTMLElement && box.contains(from) ? from : undefined;
        for (const input of form.inputs) input.value = "";
        for (const field of form.fields) field.error();
        for (const b of submits) if (form.root.contains(b)) setButton(b,{busy:false});
        opened = form;
        if (form === addForm) flushProviders();
        slot.replaceChildren(form.root);
        // Its buttons were out of reach if something began or ended while it was closed.
        lock();
        bar.hidden = true;
        show();
        form.first.focus();
    }
    function close() {
        if (!opened) return;
        const inside = opened.root.contains(document.activeElement);
        for (const b of submits) if (opened.root.contains(b)) setButton(b,{busy:false});
        opened = opening = undefined;
        const serviceMenu = service.popoverTargetElement as HTMLElement | null;
        if (serviceMenu?.matches(":popover-open")) serviceMenu.hidePopover();
        if (service.getAttribute("aria-expanded") === "true" && !serviceMenu?.matches(":popover-open")) service.setAttribute("aria-expanded","false");
        slot.replaceChildren();
        bar.hidden = false;
        if (!busyHere()) show();
        if (inside) {
            // The list may have been drawn anew meanwhile.
            const same = opener?.isConnected ? opener : inList(opener?.dataset.key);
            if (same) same.focus(); else restFocus(list);
        }
        flushProviders();
    }
    const inList = (key?: string) => key === undefined ? undefined : [...list.querySelectorAll<HTMLElement>("[data-key]")].find(b => b.dataset.key === key);
    function entry(action: string, send: () => Promise<void> | undefined, content: Child[], after: Child[] = [], cancel = true) {
        const accept = button(action,undefined,{kind:cancel ? "main" : "plain",submit:true});
        submits.push(accept);
        return h("form",{noValidate:true,async onsubmit(event: SubmitEvent) {
            event.preventDefault();
            if (busyHere()) return;
            const mine = opening;
            pressed = accept;
            setButton(accept,{busy:true});
            try { await send(); }
            finally {
                if (opening === mine) setButton(accept,{busy:false});
                if (pressed === accept) pressed = undefined;
            }
        }},...content,h("div",{class:"ui-actions"},accept,cancel && act("취소",close)),...after);
    }
    /** What the user typed, or nothing after saying at the field that it is needed. */
    function needed(field: Field, input: HTMLInputElement, text: string) {
        const value = input.value.trim();
        if (value) return value;
        field.error(text);
        input.focus();
        return undefined;
    }
    function typing(label: string, placeholder: string, hint?: string) {
        const control = input({placeholder,code:true,oninput:() => made.error()}), made: Field = field(label,control,hint ? {hint} : {});
        return {control,field:made};
    }
    const formRoot = (title: Child, ...content: Child[]) => h("section",{class:"ui-section repos-form"},h("header",{},title),...content);

    // A new working copy
    let forking: Repository | undefined;
    const base = typing("기준 브랜치 또는 커밋",""), branch = typing("새 브랜치 이름","비우면 자동"), choices = h("div",{class:"ui-actions"});
    const forkTitle = h("h3");
    const forkForm: Form = {inputs:[base.control,branch.control],fields:[base.field,branch.field],first:base.control,
        root:formRoot(forkTitle,entry("만들기",() => makeFork(),[h("div",{class:"repos-fields two"},base.field.root,branch.field.root),choices],
            [h("p",{class:"ui-quiet"},"커밋된 내용에서 시작합니다. 커밋하지 않은 변경은 원래 폴더에만 남습니다.")]))};
    function openFork(repository: Repository) {
        forking = repository;
        forkTitle.textContent = repository.name + " 작업 사본 만들기";
        base.control.placeholder = repository.kind === "managed" ? "비우면 원격 기본 브랜치" : "비우면 현재 커밋";
        choices.replaceChildren();
        open(forkForm);
    }
    function clearChoices() {
        const inside = choices.contains(document.activeElement);
        choices.replaceChildren();
        // Not the field: a second Enter there would make the copy.
        if (inside) restFocus(forkTitle);
    }
    /** `asked`: the base that this is an answer about. */
    function offer(error: unknown, asked: string) {
        const {candidates = [],known} = ((error instanceof RequestError ? error.details : undefined) ?? {}) as {candidates?: Candidate[]; known?: Candidate};
        choices.replaceChildren(...known ? [act("마지막으로 받은 " + short(known.ref) + " " + known.sha.slice(0,8) + "에서 만들기",() => makeFork(asked))] : [],
            ...candidates.map(({ref,sha}) => act(short(ref) + " " + sha.slice(0,8) + (ref.startsWith("refs/remotes/") ? " 원격" : ref.startsWith("refs/tags/") ? " 태그" : " 로컬"),() => {
                base.control.value = ref;
                base.field.error();
                clearChoices();
            })));
    }
    /** `known`: goes on with what was last received of this base, without asking the remote. */
    function makeFork(known?: string) {
        const repository = forking, {project} = scope;
        if (!repository) return undefined;
        const offline = known !== undefined, from = known ?? base.control.value.trim(), name = branch.control.value.trim();
        const params = {project,repository:repository.id,...(from ? {base:from} : {}),...(name ? {branch:name} : {}),...(offline ? {offline} : {})};
        const asks = asker();
        return change(repository.name + (name ? " " + name : "") + " 작업 사본 만들기","작업 사본을 만드는 중입니다.",async send => {
            if (asks()) clearChoices();
            try {
                const made = await write<{branch: string}>(send,"repositoryFork",project + "\0" + repository.id,params);
                if (asks()) close();
                return made.branch + " 브랜치로 만들었습니다. 세션을 시작할 때 이 폴더를 고르세요.";
            } catch (error) {
                if (asks()) offer(error,from);
                throw error;
            }
        },{repeat:offline ? true : {form:forkForm,asks},at({code,details}) {
            if (!asks()) return undefined;
            const aboutBase = code.startsWith("base-") || code === "default-missing" || (details as {field?: string} | undefined)?.field === "base";
            return aboutBase ? base.field : branch.field;
        }});
    }

    // The new address of a repository that CCC cloned
    let moved: Repository | undefined;
    const target = typing("새 주소","https://host/group/name.git","같은 저장소인지 확인한 뒤 바꿉니다. 작업 폴더와 로컬 브랜치는 그대로 두고, 원격 브랜치는 새 주소의 것으로 바뀝니다. 이 저장소를 쓰는 다른 프로젝트에도 적용됩니다.");
    const addressTitle = h("h3");
    const addressForm: Form = {inputs:[target.control],fields:[target.field],first:target.control,root:formRoot(addressTitle,entry("바꾸기",() => {
        const repository = moved, {project} = scope, asks = asker(), url = needed(target.field,target.control,"저장소 주소를 입력하세요.");
        if (!repository || !url) return undefined;
        return change(repository.name + " 저장소 주소 바꾸기","새 주소의 저장소를 확인하는 중입니다.",async send => {
            await send("repositoryAddress",{project,repository:repository.id,url});
            if (asks()) close();
            return "저장소 주소를 바꿨습니다.";
        },{at:() => asks() ? target.field : undefined});
    },[target.field.root]))};
    function openAddress(repository: Repository) {
        moved = repository;
        addressTitle.textContent = repository.name + " 저장소 주소 바꾸기";
        open(addressForm);
    }

    // The new place of a folder that was moved
    let moving: Folder | undefined;
    const place = typing("새 위치",examplePath("project")), movePath = h("div",{class:"folder-path"});
    const moveForm: Form = {inputs:[place.control],fields:[place.field],first:place.control,root:formRoot(h("h3",{},"옮긴 폴더 다시 연결"),movePath,
        entry("연결",() => {
            const folder = moving, {project} = scope, asks = asker(), path = needed(place.field,place.control,"폴더의 전체 경로를 입력하세요.");
            if (!folder || !path) return undefined;
            return change(path + " 폴더 연결","폴더를 확인하는 중입니다.",async send => {
                await send("repositoryRelink",{project,checkout:folder.checkout,path});
                if (asks()) close();
                return "새 위치로 연결했습니다.";
            },{typesPath:true,at:() => asks() ? place.field : undefined});
        },[place.field.root]))};
    function openMove(folder: Folder) {
        moving = folder;
        movePath.textContent = folder.path;
        open(moveForm);
    }

    // A folder of this computer
    const path = typing("폴더 경로",examplePath("project"),"현재 브랜치와 변경을 그대로 둡니다. 연결을 해제해도 폴더는 지우지 않습니다.");
    const folderForm: Form = {inputs:[path.control],fields:[path.field],first:path.control,root:formRoot(h("h3",{},"내 폴더 연결"),entry("연결",() => {
        const value = needed(path.field,path.control,"폴더의 전체 경로를 입력하세요.");
        return value ? connectFolder(value,asker()) : undefined;
    },[path.field.root]))};
    /** `asks`: whether the form that asked is still open. Without one it was pressed in the list, and any open form is about something else. */
    function connectFolder(place: string, asks = () => false) {
        const {project} = scope;
        return change(place + " 폴더 연결","폴더를 연결하는 중입니다.",async send => {
            await send("checkoutConnect",{project,path:place});
            if (asks()) close();
            return "폴더를 연결했습니다.";
        },{typesPath:true,at:() => asks() ? path.field : undefined});
    }

    // A repository that CCC manages
    const url = typing("저장소 주소","https://host/group/name.git","CCC가 원본을 한 번만 복제하고, 이 프로젝트용 작업 폴더를 만듭니다.");
    const service = select([],{onclose:() => flushProviders()}), query = typing("이름","저장소 이름"), results = h("div");
    function find() {
        const asks = asker();
        return work("저장소를 찾는 중입니다.",async () => {
            if (!asks()) return undefined;
            results.replaceChildren();
            const params = {provider:service.value,query:query.control.value.trim()};
            try {
                const {repositories} = await app.request<{repositories: Remote[]}>("repositorySearch",params);
                if (!asks()) return undefined;
                results.replaceChildren(...repositories.map(({name,cloneUrl}) => {
                    const item = row({title:name,detail:cloneUrl,open:() => addRepository(cloneUrl)});
                    const main = item.querySelector<HTMLButtonElement>("button.ui-row-main");
                    if (main) {
                        const explainBlocked = () => {
                            const reason = main.getAttribute("aria-disabled") === "true" && main.getAttribute("aria-description");
                            if (reason) showTip(main,reason);
                        };
                        main.addEventListener("pointerenter",event => { if (!resting(event)) explainBlocked(); });
                        main.addEventListener("focus",() => { if (main.matches(":focus-visible")) explainBlocked(); });
                        main.addEventListener("click",event => {
                            if (main.getAttribute("aria-disabled") !== "true") return;
                            event.preventDefault();
                            event.stopImmediatePropagation();
                            explainBlocked();
                        },{capture:true});
                        for (const end of ["pointerleave","blur"]) main.addEventListener(end,() => hideTip(main));
                        main.addEventListener("keydown",event => { if (event.key === "Escape") hideTip(main); });
                    }
                    return item;
                }));
                return repositories.length ? "추가할 저장소를 고르세요." : "찾은 저장소가 없습니다.";
            } catch (error) {
                // Nobody waits for what a closed form was looking for.
                if (!asks()) return undefined;
                throw error;
            }
        },{repeat:true,at:() => asks() ? query.field : undefined});
    }
    const search = entry("찾기",find,[h("div",{class:"repos-fields two"},field("서비스에서 찾기",service).root,query.field.root)],[results],false);
    search.classList.add("repos-search");
    search.hidden = true;
    const addForm: Form = {inputs:[url.control,query.control],fields:[url.field,query.field],first:url.control,
        root:formRoot(h("h3",{},"원격 저장소 추가"),entry("추가",() => {
            const address = needed(url.field,url.control,"저장소 주소를 입력하세요.");
            return address ? addRepository(address,true) : undefined;
        },[url.field.root]),search)};
    /** `typed`: in the form, and not picked from what a service has. */
    function addRepository(address: string, typed = false) {
        const {project} = scope, asks = asker();
        return change(address + " 저장소 추가","저장소를 복제하는 중입니다. 크기에 따라 몇 분 걸릴 수 있습니다.",async send => {
            const {name} = await write<{name: string}>(send,"repositoryAdd",project + "\0" + address,{project,url:address});
            if (asks()) close();
            return name + " 저장소를 추가했습니다.";
        },{repeat:typed ? {form:addForm,asks} : true,at:() => typed && asks() ? url.field : undefined});
    }
    let pendingProviders: Provider[] | undefined;
    const flushProviders = () => {
        const at = document.activeElement;
        if (disposed || !pendingProviders || service.isConnected && service.getAttribute("aria-expanded") === "true" || !pendingProviders.length && search.isConnected && at && search.contains(at)) return;
        const next = pendingProviders;
        pendingProviders = undefined;
        offerProviders(next);
    };
    search.addEventListener("focusout",() => setTimeout(flushProviders));
    function offerProviders(providers: Provider[]) {
        const at = document.activeElement;
        if (service.isConnected && service.getAttribute("aria-expanded") === "true" || !providers.length && search.isConnected && at && search.contains(at)) {
            pendingProviders = providers;
            return;
        }
        pendingProviders = undefined;
        setOptions(service,providers.map(({id,title}) => ({value:id,label:title})));
        search.hidden = !providers.length;
    }

    /** All reasons at once, each with what it is about. */
    function refused({objections,commits,unpushed,files,submoduleWork,users,unreadable,nested,release}: Facts, project?: string, folder?: Folder): Refusal {
        const lines = objections.map(({code,message = ""}) => explain(new RequestError(code,message,undefined,{action:"repositoryClean"}))!.text);
        const subjects = commits.slice(0,5).map(c => c.sha.slice(0,8) + " " + c.subject).join(", ");
        if (commits.length) lines.push("커밋: " + subjects + (unpushed > 5 ? " 외 " + (unpushed - 5) + "개" : ""));
        if (files.length) lines.push("파일: " + some(files));
        if (submoduleWork.length) lines.push("서브모듈: " + submoduleWork.join(", "));
        if (users.length) lines.push("사용하는 폴더: " + some(users));
        if (unreadable.length) lines.push("읽지 못하는 저장소: " + some(unreadable));
        if (nested.length) lines.push("안에 있는 폴더: " + some(nested));
        if (release) lines.push(release);
        const inGit = folder && objections.some(({code}) => ["dirty","unpushed","operation"].includes(code));
        return {content:{kind:"state",title:"아직 정리할 수 없습니다",text:lines.join("\n")},
            next:inGit ? {label:"변경 열기",run:() => openGit(project,folder.checkout)} : undefined};
    }
    function losses({path,branch,branchEnd,missing,ignored,ignoredCount,tags,unlocated,containers = []}: Facts) {
        const ends: Record<BranchEnd,{text: string; tone: Tone}> = {
            deleted:{text:"CCC가 만든 " + branch + " 로컬 브랜치도 지웁니다. 커밋은 다른 브랜치나 태그에 남아 있습니다.",tone:"wait"},
            kept:{text:branch + " 브랜치는 남습니다.",tone:"good"},
            unknown:{text:"Git에서 " + branch + " 브랜치의 상태를 확인할 수 없습니다. CCC는 이 브랜치를 지우지 않습니다.",tone:"wait"},
        };
        const items: {text: string; tone: Tone}[] = [missing ? {text:"폴더는 이미 없습니다. 목록에서 지웁니다.",tone:"off"} : {text:path + " 폴더를 지웁니다.",tone:"bad"}];
        if (branchEnd) items.push(ends[branchEnd]);
        if (ignoredCount) items.push({tone:"bad",text:"Git이 무시하는 파일 " + ignoredCount + "개 항목도 함께 지워지고 되돌릴 수 없습니다: "
            + ignored.slice(0,20).join(", ") + (ignoredCount > 20 ? " 외 " + (ignoredCount - 20) + "개" : "")});
        if (tags.length) items.push({tone:"bad",text:"다른 곳에 없는 다음 커밋도 함께 지워지고 되찾을 수 없습니다: " + tags.join(", ")});
        if (containers.length) items.push({tone:"bad",text:"이 폴더에서 쓰던 멈춘 컨테이너도 함께 지웁니다. 그 안에 따로 설치한 프로그램과 파일은 사라집니다: " + containers.join(", ")});
        if (unlocated.length) items.push({tone:"bad",text:"작업 폴더를 찾을 수 없는 세션이 이 폴더에서 작업하고 있을 수 있습니다: "
            + some(unlocated.map(({title,project}) => title + " (프로젝트 " + project + ")")) + ". 그렇다면 정리하지 말고 먼저 그 세션을 끝내세요."});
        return effects(items);
    }
    const openGit = (project: string | undefined, checkout: string, merge?: string) => app.open("git",{project,checkout,...(merge ? {merge} : {})});
    function clean(copy: string, path: string, folder?: Folder) {
        const {project} = scope;
        return change(path + " 작업 사본","정리할 수 있는지 확인하는 중입니다.",async send => {
            const facts = await send<Facts>("repositoryInspect",{project,copy});
            if (facts.objections.length) return refused(facts,project,folder);
            // A question about it never opens over something else.
            if (left(project)) return "정리하지 않았습니다. 정리하려면 저장소 화면에서 다시 누르고 지워지는 내용을 확인하세요.";
            if (!await confirm({signal:question.next(),title:"작업 사본을 정리할까요?",effects:losses(facts),action:"정리",danger:true}) || left(project)) return undefined;
            says(project,"정리하는 중입니다.");
            const seen = {...(facts.head ? {head:facts.head} : {}),contents:facts.contents,missing:facts.missing,deletesBranch:facts.branchEnd === "deleted"};
            const {branch,left:rest} = await write<{branch?: BranchEnd; left?: string}>(send,"repositoryClean",project + "\0" + copy,{project,copy,...seen});
            const ends: Record<BranchEnd,string> = {
                deleted:" 로컬 브랜치도 지웠습니다.",
                kept:" 브랜치는 남겼습니다.",
                unknown:" 브랜치가 남았는지는 확인하지 못했습니다. 변경 화면에서 확인하세요.",
            };
            return "작업 사본을 정리했습니다." + (branch ? " " + facts.branch + ends[branch] : "")
                + (rest ? " " + rest : "");
        });
    }
    /** For a copy that cannot be cleaned up, or whose folder the user wants to keep. Asks nothing outside, so it always works. */
    function forget({copy,path,branch,state,missing}: Other) {
        const {project} = scope;
        return change(path + " 작업 사본","",async send => {
            const whole = path + " 폴더와 그 안의 파일은 그대로 남습니다.";
            const rest = path + " 폴더에 남은 파일은 지우지 않습니다. 정리가 중단되어 일부 파일은 이미 지워졌을 수 있습니다.";
            const present = state === "removing" ? rest : whole;
            const effects = [missing ? "폴더는 이미 없습니다." : present,
                "Git에 있는 " + branch + " 브랜치와 작업 폴더 등록은 지우지 않습니다. 필요 없으면 Git에서 직접 지우세요."];
            if (!await app.confirm({signal:question.next(),title:"목록에서만 뺄까요?",text:effects.join(" "),action:"목록에서 빼기"}) || left(project)) return undefined;
            says(project,"목록에서 빼는 중입니다.");
            const {left:remaining} = await send<{left?: "folder" | "rest" | "nothing"}>("repositoryForget",{project,copy});
            if (!remaining) return "이미 목록에 없는 작업 사본입니다.";
            const ends = {folder:"폴더는 그대로 있습니다.",rest:"남은 파일은 그대로 두었습니다.",nothing:"Git에 남은 것은 그대로 두었습니다."};
            return "목록에서 뺐습니다. " + ends[remaining];
        });
    }
    function disconnect({checkout,path}: Folder) {
        const {project} = scope;
        return change(path + " 폴더","",async send => {
            if (!await app.confirm({signal:question.next(),title:"연결을 해제할까요?",text:path + " 폴더와 변경은 그대로 남습니다.",action:"연결 해제"}) || left(project)) return undefined;
            says(project,"연결을 해제하는 중입니다.");
            await send("checkoutDisconnect",{project,checkout});
            return "연결을 해제했습니다. 폴더는 그대로 있습니다.";
        });
    }
    function merge(folder: Folder) {
        const {project} = scope;
        let found: Target | undefined;
        return change(folder.path + " 합치기","합칠 폴더를 찾는 중입니다.",async send => {
            const {checkout} = folder;
            const find = (create?: true) =>
                write<Target>(send,"repositoryTarget",project + "\0" + checkout,{project,checkout,create});
            let unasked = false;
            found = await find().catch(async error => {
                if (!(error instanceof RequestError) || error.code !== "target-folder") throw error;
                unasked = left(project);
                if (unasked) return undefined;
                const {branch,path} = error.details as {branch: string; path: string};
                const text = branch + " 브랜치를 쓰는 폴더가 없습니다. 합칠 폴더를 새로 만듭니다: " + path + ". 이 폴더를 정리할 때까지 다른 폴더에서는 "
                    + branch + " 브랜치로 전환할 수 없습니다.";
                return await app.confirm({signal:question.next(),title:"합칠 폴더를 만들까요?",text,action:"만들기"}) && !left(project) ? find(true) : undefined;
            });
            if (unasked) return "합칠 폴더가 없어 새로 만들지 먼저 정해야 합니다. 저장소 화면에서 로컬에서 합치기를 다시 누르세요.";
            return found && found.branch + " 폴더를 찾았습니다. Git에서 이 폴더를 열고 " + found.source + " 브랜치를 합친 뒤 작업 사본을 정리하세요.";
        },{then() {
            if (!found) return undefined;
            openGit(project,found.checkout,found.source);
            return found.branch + " 폴더를 Git에 열고 " + found.source + " 브랜치를 합칠지 물었습니다. 합친 뒤에는 이 작업 사본을 정리하세요.";
        }});
    }
    function resume({copy,path}: Other) {
        const {project} = scope;
        return change(path + " 작업 사본","이어서 준비하는 중입니다.",async send => {
            await send("repositoryResume",{project,copy});
            return "작업 사본을 준비했습니다.";
        });
    }

    const quiet = (text: string) => h("span",{class:"ui-quiet"},text);
    /** `id` names the thing in the list, so that the keyboard stays on the same button when the list is drawn anew. */
    const inRow = (id: string) => (label: string, run: () => unknown, kind?: ButtonOptions["kind"]) => act(label,run,{kind,data:{key:id + " " + label}});
    function gitMarks({changes,ahead,behind,operation}: Folder): Child[] {
        if (changes === undefined) return [];
        const distance = [ahead ? "앞섬 " + ahead : "",behind ? "뒤처짐 " + behind : ""].filter(Boolean).join(" · ");
        return [changes ? badge("변경 " + changes,"wait") : quiet("변경 없음"),operation && badge((operationNames[operation] ?? operation) + " 진행 중","wait"),distance && quiet(distance)];
    }
    function folderRow(folder: Folder, alone: boolean) {
        const {checkout,copy,inside,base:from,sessions,emptySubmodules} = folder, make = inRow(checkout), ready = !folderProblem(folder);
        const title = ready && folder.changes !== undefined ? folder.branch ?? "브랜치 없음 " + (folder.head?.slice(0,8) ?? "") : undefined;
        return h("div",{class:"repos-folder"},folderPlace(folder,{title,marks:[...ready ? gitMarks(folder) : [],sessions > 0 && quiet("세션 " + sessions)]}),
            copy && h("p",{class:"ui-quiet"},"CCC 작업 사본" + (from ? " · 기준 " + short(from.ref) + " " + from.sha.slice(0,8) : "")),
            inside && h("p",{class:"ui-quiet"},"저장소 " + inside + "의 하위 폴더입니다. Git과 작업 사본은 저장소 폴더를 연결하면 쓸 수 있습니다."),
            folder.links && h("p",{class:"ui-quiet"},linkRepairs[folder.links]),
            !!emptySubmodules && h("p",{class:"ui-quiet"},"서브모듈 " + emptySubmodules + "개가 비어 있습니다. 필요하면 이 폴더에서 git submodule update --init을 실행하세요."),
            // What Git says about a folder that it cannot read stands there.
            h("div",{class:"ui-actions"},(ready || folder.state === "ready" && folder.unreadable) && folder.repository && act("Git 열기",() => openGit(scope.project,checkout),{data:{key:checkout + " Git 열기",nav:"true"}}),
                ready && folder.target && make("로컬에서 합치기",() => merge(folder)),
                folder.state !== "ready" && make("새 위치 연결",() => openMove(folder)),
                inside && !connected.has(inside) && make("저장소 폴더 연결",() => connectFolder(inside)),
                h("div",{class:"repos-apart"},copy && make("정리",() => clean(copy,folder.path,folder),"quiet"),
                    !alone && make("연결 해제",() => disconnect(folder),"quiet"))));
    }
    function otherRow(other: Other) {
        const make = inRow(other.copy), {path,branch,state,missing,away,making} = other;
        const stopped = making ? "준비하는 중" : away ? "드라이브가 응답하지 않음" : missing ? "폴더 없음" : state === "planned" ? "준비가 중단됨" : state === "removing" ? "정리가 중단됨" : undefined;
        return h("div",{class:"repos-folder"},folderPlace({path,state:"ready"},{title:branch,marks:[stopped ? badge(stopped,"wait") : badge("연결 해제됨")]}),
            // Nothing can be done with it before it is complete, and the list is read again then.
            !making && h("div",{class:"ui-actions"},state === "planned" && make("이어서 준비",() => resume(other)),
                state === "ready" && !missing && !away && make("다시 연결",() => connectFolder(path)),
                h("div",{class:"repos-apart"},make("정리",() => clean(other.copy,path),"quiet"),
                    make("목록에서 빼기",() => forget(other),"quiet"))));
    }
    function draw(overview: Overview) {
        const {folders,repositories,others} = overview, alone = folders.length === 1;
        connected = new Set(folders.map(f => f.path));
        const rows = (some: Folder[]) => some.map(f => folderRow(f,alone));
        const origin = ({kind,url}: Repository) => kind === "managed" ? "CCC 관리" + (url ? " · " + url : "") : "내 저장소";
        const parts = repositories.map(r => section(r.name,rows(folders.filter(f => f.repository === r.id)),{hint:origin(r),
            actions:[r.kind === "managed" && inRow(r.id)("주소 바꾸기",() => openAddress(r),"quiet"),inRow(r.id)("작업 사본 만들기",() => openFork(r))].filter(b => b !== false)}));
        const inside = folders.filter(f => !f.repository && f.inside), plain = folders.filter(f => !f.repository && !f.inside);
        if (inside.length) parts.push(section("저장소의 하위 폴더",rows(inside)));
        if (plain.length) parts.push(section("Git 없는 폴더",rows(plain)));
        if (others.length) parts.push(section("연결되지 않은 작업 사본",others.map(otherRow)));
        const {activeElement} = document, key = list.contains(activeElement) ? (activeElement as HTMLElement).dataset.key : undefined;
        list.replaceChildren(...parts);
        if (key !== undefined) restFocus(inList(key) ?? list);
    }
    function clearList() {
        const active = document.activeElement;
        const hadFocus = active !== null && active !== list && list.contains(active);
        list.replaceChildren(...scope.project ? [] : [empty("왼쪽 목록에서 프로젝트를 선택하세요.")]);
        if (hadFocus) restFocus(list);
    }
    /** What came while a button of the list was held down. It would never get its click if it were drawn anew then. */
    let due: Overview | null | undefined;
    const isHeld = pressing(list,() => {
        if (disposed || due === undefined) return;
        const next = due;
        due = undefined;
        if (next === null) clearList();
        else draw(next);
    });
    const reading = createReading(app), overview = reading.reader({of:() => scope.project,place:outdated,
        events:["repository.changed","project.changed","git.changed","session.started","session.ended"],
        about:event => !event.project || event.project === scope.project,
        async read(project,signal) {
            // Searching is an extra. The address can always be typed.
            const extra = app.request<{providers: Provider[]}>("repositoryProviders",{},signal).then(r => r.providers,() => undefined);
            const found = await app.request<Overview>("repositoryList",{project},signal);
            return {found,providers:await extra};
        },
        draw(now) {
            const hideBar = !scope.project || !!opened;
            const active = document.activeElement;
            const barHadFocus = hideBar && active !== null && bar.contains(active);
            bar.hidden = hideBar;
            if (barHadFocus) restFocus(opened?.first ?? list);
            if (isHeld()) {
                if (now?.providers !== undefined) offerProviders(now.providers);
                due = now ? now.found : null;
                return;
            }
            due = undefined;
            if (!now) return clearList();
            if (now.providers !== undefined) offerProviders(now.providers);
            draw(now.found);
        }});
    return reading.panel({
        setVisible(next) {
            if (!document.hidden) inFront = next;
            visible = next;
            question.setVisible(next);
        },
        setScope(next) {
            const changed = next.project !== scope.project;
            scope = next;
            if (!changed) return;
            question.end();
            due = undefined;
            forking = moved = undefined;
            moving = undefined;
            pressed = undefined;
            close();
            results.replaceChildren();
            lock();
            show(scope.project ? doing.get(scope.project) ?? "" : "");
        },
        dirty:() => !!opened?.inputs.some(i => i.value.trim() !== ""),
        dispose() {
            disposed = true;
            visible = false;
            inFront = false;
            document.removeEventListener("visibilitychange",onVisibility);
            doing.clear();
            turns.clear();
            question.dispose();
            box.remove();
        },
    });
};
