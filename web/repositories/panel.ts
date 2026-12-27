import "./panel.css";
import { RequestError, type App, type PanelModule, type Scope, type Send } from "../app/contract";
import { explain, register } from "../app/errors";
import { examplePath } from "../app/folder";
import { createReading } from "../app/reading";
import { badge, button, confirm, effects, empty, field, h, iconButton, input, notice, row, section, select, setButton, setOptions,
    type ButtonOptions, type Child, type Field, type NoticeActions, type NoticeContent, type NoticeStep, type Tone } from "../ui";
import { folderPlace, folderProblem, type FolderFacts } from "./parts/folder";

interface Folder extends FolderFacts {
    checkout: string; repository?: string; inside?: string; sessions: number; copy?: string; base?: {ref: string; sha: string}; target?: string;
    head?: string; branch?: string; ahead?: number; behind?: number; changes?: number; operation?: string; emptySubmodules?: number;
}
interface Repository { id: string; kind: "folder" | "managed"; name: string; url?: string }
interface Other { copy: string; path: string; branch: string; state: string; missing: boolean }
interface Overview { folders: Folder[]; repositories: Repository[]; others: Other[] }
interface Provider { id: string; title: string }
interface Candidate { ref: string; sha: string }
/** `unknown`: Git could not answer, so CCC leaves the branch as it is. */
type BranchEnd = "deleted" | "kept" | "unknown";
interface Facts {
    path: string; branch: string; head?: string; branchEnd?: BranchEnd; missing: boolean; unpushed: number;
    submoduleWork: string[]; users: string[]; unreadable: string[]; nested: string[];
    files: string[]; commits: {sha: string; subject: string}[]; ignored: string[]; ignoredCount: number; tags: string[]; contents: string; release?: string;
    /** Sessions that may work in the folder: CCC cannot find a folder that they were started with. */
    unlocated: {title: string; project: string}[];
    objections: {code: string}[];
}
/** The folder that a working copy is merged into. */
interface Target { checkout: string; branch: string; source: string }
interface Remote { id: string; name: string; cloneUrl: string }

const some = (names: string[]) => names.slice(0,5).join(", ") + (names.length > 5 ? " 등" : "");
/** What a failed request left behind or stumbled over. */
function traces({files,lock,left}: {files?: string[]; lock?: string; left?: string[]}) {
    return (files?.length ? "\n파일: " + some(files) : "") + (lock ? "\n실행 중인 Git이 없으면 이 파일을 지우고 이어서 준비하세요: " + lock : "")
        + (left?.length ? "\n작업이 있을 수 있어 남겨 둔 폴더: " + left.join(", ") : "");
}
/** Making a copy can end with any refusal and leave a folder, so every text can name what is left. */
const withTraces = (texts: Record<string,string>) => Object.fromEntries(Object.entries(texts).map(([code,text]) =>
    [code,(details: Record<string,unknown>) => text + traces(details)]));
// The message of the server holds the name of the other project.
const taken = {"folder-taken":"이미 다른 프로젝트에 연결된 폴더입니다. 그 프로젝트에서 쓰거나 다른 폴더를 고르세요."};
register("checkout",taken);
register("repository",{...taken,...withTraces({
    "base-missing":"기준 브랜치나 커밋을 찾을 수 없습니다. 이름을 확인하세요.",
    "base-ambiguous":"같은 이름의 기준이 서로 다른 커밋을 가리킵니다. 하나를 고르세요.",
    "default-missing":"원격 저장소의 기본 브랜치를 알 수 없습니다. 기준 브랜치를 입력하거나 서버에서 기본 브랜치를 지정하세요.",
    "branch-in-use":"이 브랜치는 다른 폴더에서 사용 중입니다. 다른 이름을 쓰세요.",
    "branch-exists":"같은 이름의 브랜치가 이미 있고 이 기준을 포함하지 않습니다. 다른 이름을 쓰세요.",
    "branch-invalid":"브랜치 이름으로 쓸 수 없습니다. 글자, 숫자, /, -를 사용하세요.",
    "folder-in-way":"만들 위치에 이미 폴더가 있습니다. 폴더를 옮기거나 다른 브랜치 이름을 쓰세요.",
    "folder-missing":"폴더를 찾을 수 없습니다. 경로를 확인하세요. 이미 연결된 폴더라면 새 위치를 연결하거나 정리한 뒤 다시 시도하세요.",
    "links-broken":"폴더 위치와 Git 연결 정보가 다릅니다. CCC는 이 정보를 고치지 않습니다. 그 폴더에서 git worktree repair를 실행한 뒤 다시 시도하세요.",
    "different-repository":"같은 저장소가 아닙니다. 기존 연결을 해제하고 새 폴더로 연결하세요.",
    "url-invalid":"저장소 주소를 확인하세요. 예: https://host/group/name.git. 주소에 로그인 정보는 넣지 않습니다.",
    "login-required":"이 컴퓨터의 Git 로그인으로 저장소를 열 수 없습니다. 평소 쓰는 Git 또는 SSH 로그인을 확인하세요.",
    "host-unknown":"SSH가 아직 이 서버를 모릅니다. 터미널에서 한 번 접속해 서버 키를 확인하세요.",
    "remote-unreachable":"원격 저장소를 읽을 수 없습니다. 주소와 네트워크를 확인하세요.",
    "source-missing":"CCC가 복제한 원본 폴더가 없어졌습니다. ~/.ccc/repositories에 되돌려 놓은 뒤 다시 시도하세요.",
    "git-missing":"Git을 찾을 수 없습니다. Git을 설치한 뒤 다시 시도하세요.",
    "files-changed":"시작 커밋과 내용이 다른 파일이 있습니다. 그대로 이어서 준비하면 덮어쓰게 됩니다. 파일을 옮기거나 지운 뒤 다시 시도하세요.",
    "no-shared":"함께 쓰는 폴더가 연결되어 있지 않습니다. 원래 폴더를 다시 연결하거나 작업 사본을 만드세요.",
    "repository-empty":"아직 커밋이 없는 저장소입니다. 첫 커밋을 올린 뒤 추가하세요.",
    "in-use":"이 폴더를 쓰는 세션이나 컨테이너를 먼저 종료하세요.",
    "files-open":"다른 프로그램이 이 폴더나 안의 파일을 사용하고 있습니다. 그 폴더를 연 터미널과 프로그램을 닫은 뒤 다시 시도하세요.",
    dirty:"커밋하지 않은 변경이 있습니다. 커밋하거나 버린 뒤 다시 시도하세요.",
    unpushed:"다른 곳에 없는 커밋이 있습니다. 먼저 Push하거나 로컬에서 합치세요.",
    "submodule-work":"서브모듈에 다른 곳에 없는 작업이 있습니다. 그 서브모듈에서 커밋하고 Push한 뒤 다시 시도하세요.",
    "used-elsewhere":"다른 폴더가 이 사본 안의 저장소를 사용합니다. 정리하면 그 폴더를 Git으로 쓸 수 없습니다. 그 폴더를 먼저 정리하세요.",
    "not-readable":"Git이 읽지 못하는 저장소가 안에 있어 무엇이 사라지는지 알 수 없어 정리하지 않습니다. 폴더를 열어 내용을 확인하고 필요 없으면 직접 지우세요.",
    locked:"Git에서 잠근 작업 사본입니다. 그 폴더에서 git worktree unlock을 실행한 뒤 다시 시도하세요.",
    operation:"진행 중인 Git 작업을 먼저 끝내거나 중단하세요.",
    unfinished:"아직 준비 중인 작업 사본입니다. 끝난 뒤 다시 시도하세요. 계속 이 상태면 이어서 준비를 누르세요.",
    "not-ours":"CCC가 만든 폴더가 아니어서 정리하지 않습니다. 필요 없으면 직접 지우세요.",
    nested:"다른 작업 폴더가 안에 있습니다. 먼저 정리하거나 옮기세요.",
    "last-folder":"프로젝트의 마지막 폴더입니다. 계속 쓰려면 다른 폴더를 먼저 연결한 뒤 정리하세요. 더 쓰지 않으면 프로젝트를 보관하세요.",
    changed:"확인한 뒤 내용이 바뀌었습니다. 다시 확인하세요.",
    "no-target":"되돌아갈 기준 브랜치를 알 수 없습니다. 변경 화면에서 브랜치를 직접 고르세요.",
    busy:"다른 작업이 이 저장소를 사용 중입니다. 잠시 뒤 다시 시도하세요.",
    "unknown-repository":"이 프로젝트에 연결되지 않은 저장소입니다. 목록을 새로고침하세요.",
    "unknown-checkout":"연결이 해제된 폴더입니다. 목록을 새로고침하세요.",
    "unknown-copy":"이미 정리된 작업 사본입니다. 더 할 일은 없습니다.",
    "unknown-provider":"이 저장소 서비스는 지금 사용할 수 없습니다. 설정에서 연결을 확인하세요.",
    unconfirmed:"끝났는지 확인하지 못했습니다. 목록에서 현재 상태를 확인하세요.",
}),
    "git-failed":details => "원인을 해결한 뒤 다시 시도하세요." + (details.reason ? "\nGit의 답: " + details.reason : "") + traces(details),
    "provider-failed":({service}) => (service ? service + "에서 답을 받지 못했습니다. " : "") + "설정에서 연결을 확인하세요.",
    "filter-local":{next:{label:"변경 열기",panel:"git"},text:details => "이 저장소에만 정의된 Git 필터가 필요합니다. CCC는 허용하지 않은 프로그램을 실행하지 않습니다. "
        + "변경 화면에서 명령을 확인해 허용하거나 필터를 내 Git 전역 설정에 등록한 뒤 다시 시도하세요." + traces(details)},
});
const short = (ref: string) => /^[0-9a-f]{40,64}$/.test(ref) ? ref.slice(0,8) : ref.replace(/^refs\/(heads|remotes|tags)\//,"");
const waiting = "앞선 작업이 끝나면 누를 수 있습니다.";

/** Why nothing was done, and where the user can do something about it. */
interface Refusal { content: NoticeContent; next?: NoticeStep }
type Outcome = string | Refusal | undefined;
/** Sends a write. What the panel knows stays until its effect was read, and the buttons come back before that. */
type Hold = <T>(act: () => Promise<T>) => Promise<T>;
interface Work {
    /** After it went well, and only if the user is still at this panel. What it returns takes the place of the outcome. */
    then?(): string | undefined;
    /** Only for reading, or for a request that carries its request ID. */
    repeat?: boolean;
    /** Where the user can correct this mistake. */
    at?(error: RequestError): Field | undefined;
}
/** A form above the list. One is open at a time. */
interface Form { root: HTMLElement; first: HTMLElement; inputs: HTMLInputElement[]; fields: Field[] }

export const mount: PanelModule["mount"] = (root,app: App,first: Scope) => {
    let scope = first, working = false, turn = 0, visible = false, disposed = false;
    let pressed: HTMLButtonElement | undefined, opened: Form | undefined, opener: HTMLElement | undefined;
    let connected = new Set<string>();

    const said = h("p",{attrs:{role:"status"}}), wrong = h("div"), outdated = h("div"), slot = h("div");
    const list = h("div",{class:"repos-list",tabIndex:-1});
    const adding = act("원격 저장소 추가",() => open(addForm),{kind:"main"}), connecting = act("내 폴더 연결",() => open(folderForm));
    const refresh = iconButton("refresh","새로고침",() => overview.refresh());
    const bar = h("div",{class:"repos-bar"},adding,connecting,refresh);
    const box = h("div",{class:"repos"},bar,h("div",{class:"repos-status"},said,wrong,outdated),h("div",{class:"repos-body"},slot,list));
    root.append(box);

    /** The one place that says what is going on, how it went or why it failed. */
    function show(content: string | HTMLElement = "") {
        said.textContent = typeof content === "string" ? content : "";
        wrong.replaceChildren(...typeof content === "string" ? [] : [content]);
    }
    const check = async () => { if (await overview.refresh()) show(); };
    function failure(error: unknown, {again}: NoticeActions = {}) {
        const shown = explain(error);
        if (!shown) return undefined;
        const {next} = shown;
        return notice(shown,{again,check,close:() => show(),
            next:next && {label:next.label,run:() => app.open(next.panel,next.scope)}});
    }
    /** A button of this panel. While something runs, the others say that they have to wait. */
    function act(label: string, run: () => unknown, options: ButtonOptions = {}) {
        const made: HTMLButtonElement = button(label,() => { pressed = made; return run(); },{...options,blocked:working ? waiting : ""});
        return made;
    }
    function lock() {
        for (const b of box.querySelectorAll<HTMLButtonElement>(".ui-button")) if (b !== pressed) setButton(b,{blocked:working ? waiting : ""});
    }
    /** The user went on to something else. Who only looks at another tab of the browser comes back. */
    const left = (project?: string) => disposed || scope.project !== project || !visible && !document.hidden;
    /** `about` names what it changes, for a user who is somewhere else at the end. */
    function change(about: string, text: string, run: (send: Send) => Promise<Outcome>, options?: Work) {
        const {project} = scope, here = () => scope.project === project, done = (outcome: Outcome) => typeof outcome === "object" ? outcome.content : outcome;
        return work(text,async (hold,latest) => {
            const {value} = await app.change({about,of:{project},shown:() => here() && latest(),done,run:send => hold(() => run(send))});
            return value;
        },options);
    }
    /** One thing at a time. Buttons come back when the real answer is known. */
    async function work(text: string, run: (hold: Hold, latest: () => boolean) => Promise<Outcome>, options: Work = {}): Promise<void> {
        const {project} = scope, {repeat = false,at,then} = options;
        if (working || !project) return;
        working = true;
        lock();
        show(text);
        const mine = ++turn, latest = () => mine === turn;
        // What it found can be pressed at once, while the list is still read again.
        const free = () => {
            working = false;
            lock();
            pressed = undefined;
        };
        const hold: Hold = act => overview.during(() => act().finally(free));
        let result: Outcome, error: unknown, failed = false;
        try {
            result = await run(hold,latest);
            if (result !== undefined && latest() && !left(project)) result = then?.() ?? result;
        }
        catch (thrown) { error = thrown; failed = true; }
        // Something that only reads holds nothing.
        if (latest() && working) free();
        // The page has told how a change ended.
        if (disposed || !latest() || scope.project !== project) return;
        const refusal = failed && error instanceof RequestError ? error : undefined;
        const place = refusal?.kind !== "input" || refusal.code.startsWith("unknown-") ? undefined : at?.(refusal);
        if (place) {
            place.error(explain(error)?.text);
            place.root.querySelector("input")?.focus();
        }
        const refused = typeof result === "object" && notice(result.content,{close:() => show(),next:result.next});
        const again = repeat ? () => work(text,run,options) : undefined;
        // One cause that also stops the reading is said once.
        const known = failed && overview.says(error);
        show(place || known ? "" : failed ? failure(error,{again}) : refused || (result as string | undefined) || "");
    }
    /** A lost answer or an unknown outcome keeps the ID, so pressing again asks for the same thing and not for a second one.
     *  Every other refusal is final for its ID: the server would repeat it although the cause is gone. */
    function intents() {
        let key = "", id = "";
        return async <T>(send: Send, action: string, params: object): Promise<T> => {
            const now = JSON.stringify([action,params]);
            if (key !== now || !id) {
                key = now;
                id = crypto.randomUUID();
            }
            try {
                const value = await send<T>(action,{...params,requestId:id});
                id = "";
                return value;
            } catch (error) {
                if (error instanceof RequestError && !["unconfirmed","aborted","offline"].includes(error.code)) id = "";
                throw error;
            }
        };
    }
    const write = {fork:intents(),add:intents(),target:intents(),clean:intents()};

    /** One opening of a form. An answer belongs to the opening that asked, not to a later one of the same form. */
    let opening: object | undefined;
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
        opened = form;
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
        opened = opening = undefined;
        slot.replaceChildren();
        bar.hidden = false;
        if (inside) (opener?.isConnected ? opener : adding).focus();
    }
    function entry(action: string, send: () => Promise<void> | undefined, content: Child[], after: Child[] = [], cancel = true) {
        const accept = button(action,undefined,{kind:cancel ? "main" : "plain",submit:true});
        return h("form",{noValidate:true,async onsubmit(event: SubmitEvent) {
            event.preventDefault();
            if (working) return;
            pressed = accept;
            setButton(accept,{busy:true});
            try { await send(); }
            finally {
                setButton(accept,{busy:false});
                pressed = undefined;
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
    function offer(error: unknown) {
        const {candidates = [],known} = ((error instanceof RequestError ? error.details : undefined) ?? {}) as {candidates?: Candidate[]; known?: Candidate};
        choices.replaceChildren(...known ? [act("마지막으로 받은 " + short(known.ref) + " " + known.sha.slice(0,8) + "에서 만들기",() => makeFork(true))] : [],
            ...candidates.map(({ref,sha}) => act(short(ref) + " " + sha.slice(0,8) + (ref.startsWith("refs/remotes/") ? " 원격" : " 로컬"),() => {
                base.control.value = ref;
                base.field.error();
                choices.replaceChildren();
                base.control.focus();
            })));
    }
    function makeFork(offline = false) {
        const repository = forking, {project} = scope;
        if (!repository) return undefined;
        const from = base.control.value.trim(), name = branch.control.value.trim();
        const params = {project,repository:repository.id,...(from ? {base:from} : {}),...(name ? {branch:name} : {}),...(offline ? {offline} : {})};
        const asks = asker();
        return change(repository.name + (name ? " " + name : "") + " 작업 사본 만들기","작업 사본을 만드는 중입니다.",async send => {
            if (asks()) choices.replaceChildren();
            try {
                const made = await write.fork<{branch: string}>(send,"repositoryFork",params);
                if (asks()) close();
                return made.branch + " 브랜치로 만들었습니다. 세션을 시작할 때 이 폴더를 고르세요.";
            } catch (error) {
                if (asks()) offer(error);
                throw error;
            }
        },{repeat:true,at({code,details}) {
            if (!asks()) return undefined;
            const aboutBase = code.startsWith("base-") || code === "default-missing" || (details as {field?: string} | undefined)?.field === "base";
            return aboutBase ? base.field : branch.field;
        }});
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
            },{at:() => asks() ? place.field : undefined});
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
        return value ? connectFolder(value) : undefined;
    },[path.field.root]))};
    function connectFolder(place: string) {
        const {project} = scope, asks = asker();
        return change(place + " 폴더 연결","폴더를 연결하는 중입니다.",async send => {
            await send("checkoutConnect",{project,path:place});
            if (asks()) close();
            return "폴더를 연결했습니다.";
        },{at:() => asks() ? path.field : undefined});
    }

    // A repository that CCC manages
    const url = typing("저장소 주소","https://host/group/name.git","CCC가 원본을 한 번만 복제하고, 이 프로젝트용 작업 폴더를 만듭니다.");
    const service = select([]), query = typing("이름","저장소 이름"), results = h("div");
    function find() {
        const asks = asker();
        return work("저장소를 찾는 중입니다.",async () => {
            if (asks()) results.replaceChildren();
            const params = {provider:service.value,query:query.control.value.trim()};
            try {
                const {repositories} = await app.request<{repositories: Remote[]}>("repositorySearch",params);
                if (!asks()) return undefined;
                results.replaceChildren(...repositories.map(({name,cloneUrl}) => row({title:name,detail:cloneUrl,open:() => addRepository(cloneUrl)})));
                return repositories.length ? "추가할 저장소를 고르세요." : "찾은 저장소가 없습니다.";
            } catch (error) {
                // Nobody waits for what a closed form was looking for.
                if (!asks()) return undefined;
                throw error;
            }
        },{repeat:true,at:() => query.field});
    }
    const search = entry("찾기",find,[h("div",{class:"repos-fields two"},field("서비스에서 찾기",service).root,query.field.root)],[results],false);
    search.classList.add("repos-search");
    search.hidden = true;
    const addForm: Form = {inputs:[url.control,query.control],fields:[url.field,query.field],first:url.control,
        root:formRoot(h("h3",{},"원격 저장소 추가"),entry("추가",() => {
            const address = needed(url.field,url.control,"저장소 주소를 입력하세요.");
            return address ? addRepository(address) : undefined;
        },[url.field.root]),search)};
    function addRepository(address: string) {
        const {project} = scope, asks = asker();
        return change(address + " 저장소 추가","저장소를 복제하는 중입니다. 크기에 따라 몇 분 걸릴 수 있습니다.",async send => {
            const {name} = await write.add<{name: string}>(send,"repositoryAdd",{project,url:address});
            if (asks()) close();
            return name + " 저장소를 추가했습니다.";
        },{repeat:true,at:() => asks() ? url.field : undefined});
    }
    function offerProviders(providers: Provider[]) {
        setOptions(service,providers.map(({id,title}) => ({value:id,label:title})));
        search.hidden = !providers.length;
    }

    /** All reasons at once, each with what it is about. */
    function refused({objections,commits,unpushed,files,submoduleWork,users,unreadable,nested,release}: Facts, project?: string, folder?: Folder): Refusal {
        const lines = objections.map(({code}) => explain(new RequestError(code,"",undefined,{action:"repositoryClean"}))!.text);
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
    function losses({path,branch,branchEnd,missing,ignored,ignoredCount,tags,unlocated}: Facts) {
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
        if (unlocated.length) items.push({tone:"bad",text:"작업 폴더를 찾을 수 없는 세션이 이 폴더에서 작업하고 있을 수 있습니다: "
            + some(unlocated.map(({title,project}) => title + " (프로젝트 " + project + ")")) + ". 그렇다면 정리하지 말고 먼저 그 세션을 끝내세요."});
        return effects(items);
    }
    const openGit = (project: string | undefined, checkout: string) => app.open("git",{project,checkout});
    function clean(copy: string, path: string, folder?: Folder) {
        const {project} = scope;
        return change(path + " 작업 사본","정리할 수 있는지 확인하는 중입니다.",async send => {
            const facts = await send<Facts>("repositoryInspect",{project,copy});
            if (facts.objections.length) return refused(facts,project,folder);
            // A question about it never opens over something else.
            if (left(project)) return "정리하지 않았습니다. 정리하려면 저장소 화면에서 다시 누르고 지워지는 내용을 확인하세요.";
            if (!await confirm({title:"작업 사본을 정리할까요?",effects:losses(facts),action:"정리",danger:true})) return undefined;
            if (!left(project)) show("정리하는 중입니다.");
            const seen = {...(facts.head ? {head:facts.head} : {}),contents:facts.contents,deletesBranch:facts.branchEnd === "deleted"};
            const {branch} = await write.clean<{branch?: BranchEnd}>(send,"repositoryClean",{project,copy,...seen});
            const ends: Record<BranchEnd,string> = {
                deleted:" 로컬 브랜치도 지웠습니다.",
                kept:" 브랜치는 남겼습니다.",
                unknown:" 브랜치가 남았는지는 확인하지 못했습니다. Git 패널에서 확인하세요.",
            };
            return "작업 사본을 정리했습니다." + (branch ? " " + facts.branch + ends[branch] : "");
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
            if (!await app.confirm({title:"목록에서만 뺄까요?",text:effects.join(" "),action:"목록에서 빼기"})) return undefined;
            if (!left(project)) show("목록에서 빼는 중입니다.");
            const {left:remaining} = await send<{left?: "folder" | "rest" | "nothing"}>("repositoryForget",{project,copy});
            if (!remaining) return "이미 목록에 없는 작업 사본입니다.";
            const ends = {folder:"폴더는 그대로 있습니다.",rest:"남은 파일은 그대로 두었습니다.",nothing:"Git에 남은 것은 그대로 두었습니다."};
            return "목록에서 뺐습니다. " + ends[remaining];
        });
    }
    function disconnect({checkout,path}: Folder) {
        const {project} = scope;
        return change(path + " 폴더","",async send => {
            if (!await app.confirm({title:"연결을 해제할까요?",text:path + " 폴더와 변경은 그대로 남습니다.",action:"연결 해제"})) return undefined;
            if (!left(project)) show("연결을 해제하는 중입니다.");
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
                write.target<Target>(send,"repositoryTarget",{project,checkout,create});
            let unasked = false;
            found = await find().catch(async error => {
                if (!(error instanceof RequestError) || error.code !== "target-folder") throw error;
                unasked = left(project);
                if (unasked) return undefined;
                const {branch,path} = error.details as {branch: string; path: string};
                const text = branch + " 브랜치를 쓰는 폴더가 없습니다. 합칠 폴더 " + path + "를 새로 만듭니다. 이 폴더를 정리할 때까지 다른 폴더에서는 "
                    + branch + " 브랜치로 전환할 수 없습니다.";
                return await app.confirm({title:"합칠 폴더를 만들까요?",text,action:"만들기"}) ? find(true) : undefined;
            });
            if (unasked) return "합칠 폴더가 없어 새로 만들지 먼저 정해야 합니다. 저장소 화면에서 로컬에서 합치기를 다시 누르세요.";
            return found && found.branch + " 폴더를 찾았습니다. Git에서 이 폴더를 열고 " + found.source + " 브랜치를 합친 뒤 작업 사본을 정리하세요.";
        },{then() {
            if (!found) return undefined;
            openGit(project,found.checkout);
            return found.branch + " 폴더를 Git에 열었습니다. 거기서 " + found.source + " 브랜치를 합친 뒤 이 작업 사본을 정리하세요.";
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
        return [changes ? badge("변경 " + changes,"wait") : quiet("변경 없음"),operation && badge(operation + " 진행 중","wait"),distance && quiet(distance)];
    }
    function folderRow(folder: Folder, alone: boolean) {
        const {checkout,copy,inside,base:from,sessions,emptySubmodules} = folder, make = inRow(checkout), ready = !folderProblem(folder);
        const title = ready && folder.changes !== undefined ? folder.branch ?? "브랜치 없음 " + (folder.head?.slice(0,8) ?? "") : undefined;
        return h("div",{class:"repos-folder"},folderPlace(folder,{title,marks:[...ready ? gitMarks(folder) : [],sessions > 0 && quiet("세션 " + sessions)]}),
            copy && h("p",{class:"ui-quiet"},"CCC 작업 사본" + (from ? " · 기준 " + short(from.ref) + " " + from.sha.slice(0,8) : "")),
            inside && h("p",{class:"ui-quiet"},"저장소 " + inside + "의 하위 폴더입니다. Git과 작업 사본은 저장소 폴더를 연결하면 쓸 수 있습니다."),
            !!emptySubmodules && h("p",{class:"ui-quiet"},"서브모듈 " + emptySubmodules + "개가 비어 있습니다. 필요하면 이 폴더에서 git submodule update --init을 실행하세요."),
            h("div",{class:"ui-actions"},ready && folder.repository && make("Git 열기",() => openGit(scope.project,checkout)),
                ready && folder.target && make("로컬에서 합치기",() => merge(folder)),
                folder.state !== "ready" && make("새 위치 연결",() => openMove(folder)),
                inside && !connected.has(inside) && make("저장소 폴더 연결",() => connectFolder(inside)),
                h("div",{class:"repos-apart"},copy && make("정리",() => clean(copy,folder.path,folder),"quiet"),
                    !alone && make("연결 해제",() => disconnect(folder),"quiet"))));
    }
    function otherRow(other: Other) {
        const make = inRow(other.copy), {path,branch,state,missing} = other;
        const stopped = missing ? "폴더 없음" : state === "planned" ? "준비가 중단됨" : state === "removing" ? "정리가 중단됨" : undefined;
        return h("div",{class:"repos-folder"},folderPlace({path,state:"ready"},{title:branch,marks:[stopped ? badge(stopped,"wait") : badge("연결 해제됨")]}),
            h("div",{class:"ui-actions"},state === "planned" && make("이어서 준비",() => resume(other)),
                state === "ready" && !missing && make("다시 연결",() => connectFolder(path)),
                h("div",{class:"repos-apart"},make("정리",() => clean(other.copy,path),"quiet"),
                    make("목록에서 빼기",() => forget(other),"quiet"))));
    }
    function draw(overview: Overview) {
        const {folders,repositories,others} = overview, alone = folders.length === 1;
        connected = new Set(folders.map(f => f.path));
        const rows = (some: Folder[]) => some.map(f => folderRow(f,alone));
        const origin = ({kind,url}: Repository) => kind === "managed" ? "CCC 관리" + (url ? " · " + url : "") : "내 저장소";
        const parts = repositories.map(r => section(r.name,rows(folders.filter(f => f.repository === r.id)),{hint:origin(r),
            actions:[inRow(r.id)("작업 사본 만들기",() => openFork(r))]}));
        const inside = folders.filter(f => !f.repository && f.inside), plain = folders.filter(f => !f.repository && !f.inside);
        if (inside.length) parts.push(section("저장소의 하위 폴더",rows(inside)));
        if (plain.length) parts.push(section("Git 없는 폴더",rows(plain)));
        if (others.length) parts.push(section("연결되지 않은 작업 사본",others.map(otherRow)));
        const {activeElement} = document, key = list.contains(activeElement) ? (activeElement as HTMLElement).dataset.key : undefined;
        list.replaceChildren(...parts);
        const same = (b: HTMLElement) => b.dataset.key === key;
        if (key !== undefined) ([...list.querySelectorAll<HTMLElement>("[data-key]")].find(same) ?? list).focus({preventScroll:true});
    }
    const reading = createReading(app), overview = reading.reader({of:() => scope.project,place:outdated,
        events:["repository.changed","project.changed","git.changed","session.started","session.ended"],
        about:event => !event.project || event.project === scope.project,
        async read(project,signal) {
            // Searching is an extra. The address can always be typed.
            const extra = app.request<{providers: Provider[]}>("repositoryProviders",{},signal).catch(() => ({providers:[]}));
            const found = await app.request<Overview>("repositoryList",{project},signal);
            return {found,providers:(await extra).providers};
        },
        draw(now) {
            bar.hidden = !scope.project || !!opened;
            if (!now) return list.replaceChildren(...scope.project ? [] : [empty("왼쪽 목록에서 프로젝트를 선택하세요.")]);
            offerProviders(now.providers);
            draw(now.found);
        }});
    return reading.panel({
        setVisible(next) { visible = next; },
        setScope(next) {
            const changed = next.project !== scope.project;
            scope = next;
            if (!changed) return;
            forking = moving = undefined;
            close();
            results.replaceChildren();
            show();
        },
        dirty:() => !!opened?.inputs.some(i => i.value.trim() !== ""),
        dispose() {
            disposed = true;
            box.remove();
        },
    });
};
