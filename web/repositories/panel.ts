import { RequestError, type App, type PanelModule, type Scope } from "../app/contract";

type Folder = {checkout: string; path: string; state: "ready" | "missing" | "replaced"; repository?: string; links?: string; inside?: string; sessions: number; copy?: string;
    base?: {ref: string; sha: string}; target?: string; head?: string; branch?: string; ahead?: number; behind?: number; changes?: number; operation?: string; emptySubmodules?: number; unreadable?: boolean};
type Repository = {id: string; kind: "folder" | "managed"; name: string; url?: string};
type Other = {copy: string; path: string; branch: string; state: string; missing: boolean};
type Overview = {folders: Folder[]; repositories: Repository[]; others: Other[]};
type Candidate = {ref: string; sha: string};
type Facts = {path: string; branch: string; head?: string; branchEnd?: "deleted" | "kept";
    missing: boolean; changes: number; unpushed: number; sessions: number; submoduleWork: string[]; nested: string[]; files: string[]; commits: {sha: string; subject: string}[];
    ignored: string[]; ignoredCount: number; contents: string; objections: {code: string; message: string}[]};
type Remote = {id: string; name: string; cloneUrl: string; defaultBranch?: string};

const css = `
.repos{height:100%;overflow:auto;padding:14px 16px;font-size:13px;line-height:1.5;container-type:inline-size}
.repos [hidden]{display:none!important}
.repos h3{font-size:13px;margin:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.repos section{padding:12px 0;border-bottom:1px solid var(--border,#38383b)}
.repos .repos-line{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.repos .repos-line>h3{flex:0 1 auto;min-width:0}
.repos .repos-end{margin-left:auto}
.repos small,.repos .repos-note{color:var(--muted,#a5a5ad);font-size:12px}
.repos .repos-folder{padding:9px 0 2px 10px;margin-top:8px;border-left:2px solid var(--border,#38383b)}
.repos .repos-path{overflow-wrap:anywhere;font:12px/1.5 ui-monospace,monospace;color:var(--muted,#a5a5ad)}
.repos .repos-path+.repos-line,.repos .repos-path+.repos-note{margin-top:5px}
.repos .repos-warn{color:#e6be61}
.repos button{font:inherit;color:inherit;font-size:12px;padding:4px 9px;border:1px solid var(--border,#48484d);border-radius:5px;background:transparent;cursor:pointer}
.repos button:hover:not(:disabled){background:#8882}
.repos button:disabled{opacity:.5;cursor:default}
.repos form{display:flex;flex-wrap:wrap;gap:8px;align-items:end;margin-top:8px}
.repos label{display:grid;gap:3px;flex:1 1 170px;min-width:0;font-size:12px}
.repos :is(input,select){font:inherit;color:inherit;min-width:0;width:100%;box-sizing:border-box;padding:5px 7px;border:1px solid var(--border,#48484d);border-radius:5px;background:transparent}
.repos option{color:initial}
.repos .repos-status{min-height:20px;overflow-wrap:anywhere}
.repos .repos-status:not(:empty){position:sticky;top:-14px;z-index:1;margin:0 -16px;padding:6px 16px;background:#181819}
.repos .repos-status[data-kind=error]{color:#f29c9e}
.repos .repos-found{display:block;width:100%;text-align:left;margin-top:5px}
`;
/** What the user can do next. Codes without an entry keep the message of the server. */
const messages: Record<string,string> = {
    "base-missing":"기준 브랜치나 커밋을 찾을 수 없습니다. 이름을 확인하세요.",
    "base-ambiguous":"같은 이름의 기준이 서로 다른 커밋을 가리킵니다. 하나를 고르세요.",
    "default-missing":"원격 저장소의 기본 브랜치를 알 수 없습니다. 기준 브랜치를 입력하거나 서버에서 기본 브랜치를 지정하세요.",
    "branch-in-use":"이 브랜치는 다른 폴더에서 사용 중입니다. 다른 이름을 쓰세요.",
    "branch-exists":"같은 이름의 브랜치가 이미 있고 이 기준을 포함하지 않습니다. 다른 이름을 쓰세요.",
    "branch-invalid":"브랜치 이름으로 쓸 수 없습니다. 글자, 숫자, /, -를 사용하세요.",
    "folder-in-way":"만들 위치에 이미 폴더가 있습니다. 폴더를 옮기거나 다른 브랜치 이름을 쓰세요.",
    "folder-missing":"폴더를 찾을 수 없습니다. 경로를 확인하세요. 이미 연결된 폴더라면 새 위치를 연결하거나 정리한 뒤 다시 시도하세요.",
    "folder-replaced":"이 위치에 다른 폴더가 있습니다. 새 위치를 연결하세요.",
    "folder-taken":"이미 다른 프로젝트에 연결된 폴더입니다.",
    "folder-invalid":"폴더의 전체 경로를 입력하세요.",
    "links-broken":"폴더 위치와 Git 연결 정보가 다릅니다. CCC는 이 정보를 고치지 않습니다. 그 폴더에서 git worktree repair를 실행한 뒤 다시 시도하세요.",
    "different-repository":"같은 저장소가 아닙니다. 기존 연결을 해제하고 새 폴더로 연결하세요.",
    "url-invalid":"저장소 주소를 확인하세요. 예: https://host/group/name.git. 주소에 로그인 정보는 넣지 않습니다.",
    "login-required":"이 컴퓨터의 Git 로그인으로 저장소를 열 수 없습니다. 평소 쓰는 Git 또는 SSH 로그인을 확인하세요.",
    "host-unknown":"SSH가 아직 이 서버를 모릅니다. 터미널에서 한 번 접속해 서버 키를 확인하세요.",
    "remote-unreachable":"원격 저장소를 읽을 수 없습니다. 주소와 네트워크를 확인하세요.",
    "source-missing":"CCC가 복제한 원본 폴더가 없어졌습니다. ~/.ccc/repositories에 되돌려 놓은 뒤 다시 시도하세요.",
    "git-missing":"Git을 찾을 수 없습니다. Git을 설치한 뒤 다시 시도하세요.",
    "filter-local":"이 저장소에만 정의된 Git 필터가 필요합니다. CCC는 허용하지 않은 프로그램을 실행하지 않습니다. Git 패널에서 명령을 확인해 허용하거나 필터를 내 Git 전역 설정에 등록한 뒤 다시 시도하세요.",
    "files-changed":"시작 커밋과 내용이 다른 파일이 있습니다. 그대로 이어서 준비하면 덮어쓰게 됩니다. 파일을 옮기거나 지운 뒤 다시 시도하세요.",
    "no-shared":"함께 쓰는 폴더가 연결되어 있지 않습니다. 원래 폴더를 다시 연결하거나 따로 작업하세요.",
    "repository-empty":"아직 커밋이 없는 저장소입니다. 첫 커밋을 올린 뒤 추가하세요.",
    "in-use":"이 폴더를 쓰는 세션이나 컨테이너를 먼저 종료하세요.",
    dirty:"커밋하지 않은 변경이 있습니다.",
    unpushed:"다른 곳에 없는 커밋이 있습니다. 먼저 push하거나 로컬에서 합치세요.",
    "submodule-work":"서브모듈에 다른 곳에 없는 작업이 있습니다.",
    locked:"잠긴 worktree입니다. Git에서 잠금을 푸세요.",
    operation:"진행 중인 Git 작업을 먼저 끝내거나 중단하세요.",
    unfinished:"아직 준비 중인 사본입니다. 끝난 뒤 다시 시도하세요. 계속 이 상태면 이어서 준비를 누르세요.",
    "not-ours":"CCC가 만든 폴더가 아니어서 정리하지 않습니다.",
    nested:"다른 작업 폴더가 안에 있습니다. 먼저 정리하거나 옮기세요.",
    "last-folder":"프로젝트의 마지막 폴더입니다. 계속 쓰려면 다른 폴더를 먼저 연결한 뒤 정리하세요. 더 쓰지 않으면 프로젝트를 보관하세요.",
    changed:"확인한 뒤 내용이 바뀌었습니다. 다시 확인하세요.",
    "no-target":"되돌아갈 기준 브랜치를 알 수 없습니다.",
    busy:"다른 작업이 이 저장소를 사용 중입니다. 잠시 뒤 다시 시도하세요.",
    "unknown-repository":"이 프로젝트에 연결되지 않은 저장소입니다. 목록을 새로고침하세요.",
    "unknown-checkout":"연결이 해제된 폴더입니다. 목록을 새로고침하세요.",
    "unknown-copy":"이미 정리된 작업 사본입니다.",
    "unknown-project":"프로젝트를 찾을 수 없습니다. 다시 선택하세요.",
    "unknown-provider":"이 저장소 서비스는 지금 사용할 수 없습니다.",
    "state-unreadable":"CCC의 저장된 상태를 읽을 수 없습니다. 파일은 그대로 두었습니다.",
    "state-newer":"더 새로운 CCC가 저장한 상태입니다. CCC를 업데이트하세요.",
    failed:"요청을 끝내지 못했습니다. 다시 시도하세요.",
    invalid:"요청을 처리하지 못했습니다. 입력을 확인하고 다시 시도하세요.",
    unconfirmed:"완료 여부를 확인할 수 없습니다. 목록을 새로고침해 상태를 확인하세요.",
    "provider-failed":"저장소 서비스가 응답하지 않습니다. 설정에서 연결을 확인하세요.",
};
function explain(error: unknown) {
    if (!(error instanceof RequestError)) return "요청을 확인할 수 없습니다. 연결을 확인하세요.";
    // Only Git itself knows what went wrong here.
    const text = error.code === "git-failed" ? "Git이 작업을 끝내지 못했습니다. 원인을 해결한 뒤 다시 시도하세요. (" + error.message + ")" : messages[error.code] ?? error.message;
    const {left,files,lock} = (error.details ?? {}) as {left?: string[]; files?: string[]; lock?: string};
    return text + (files?.length ? " 파일: " + some(files) : "") + (lock ? " 실행 중인 Git이 없으면 이 파일을 지우고 이어서 준비하세요: " + lock : "") + (left?.length ? " 작업이 있을 수 있어 남겨 둔 폴더: " + left.join(", ") : "");
}
const some = (names: string[]) => names.slice(0,5).join(", ") + (names.length > 5 ? " 등" : "");
const short = (ref: string) => /^[0-9a-f]{40,64}$/.test(ref) ? ref.slice(0,8) : ref.replace(/^refs\/(heads|remotes|tags)\//,"");

function add<K extends keyof HTMLElementTagNameMap>(parent: Node, tag: K, cls = "", text = "") {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    item.textContent = text;
    parent.appendChild(item);
    return item;
}
function field(form: HTMLElement, title: string, placeholder: string, required = false) {
    const label = add(form,"label","",title), input = add(label,"input");
    input.placeholder = placeholder;
    input.required = required;
    input.autocomplete = "off";
    input.spellcheck = false;
    return input;
}

export const mount: PanelModule["mount"] = (root,app: App,first: Scope) => {
    const box = add(root,"div","repos");
    add(box,"style","",css);
    const head = add(box,"div","repos-line");
    add(head,"h3","","저장소");
    const refresh = add(head,"button","repos-end","새로고침");
    const status = add(box,"div","repos-status repos-note");
    status.setAttribute("role","status");
    const list = add(box,"div");
    const forkBox = add(box,"section"), moveBox = add(box,"section"), folderBox = add(box,"section"), addBox = add(box,"section");
    let scope = first, visible = false, stale = true, generation = 0, working = false, disposed = false;

    function say(text = "", error = false) { status.textContent = text; status.dataset.kind = error ? "error" : ""; }
    /** One write at a time. Buttons come back when the real answer is known. */
    async function work(text: string, run: () => Promise<string | void>) {
        if (working || !scope.project) return;
        const project = scope.project;
        working = true;
        lock();
        say(text);
        let result: string | void, failed = false;
        try { result = await run(); }
        catch (error) { result = explain(error); failed = true; }
        working = false;
        if (disposed) return;
        lock();
        if (scope.project !== project) return;
        await load();
        say(result ?? "",failed);
    }
    const lock = () => { for (const button of box.querySelectorAll("button")) button.disabled = working; };
    /** A lost answer or an unknown outcome keeps the ID, so pressing again asks for the same thing and not for a second one.
     *  Every other refusal is final for its ID: the server would repeat it although the cause is gone. */
    function intents() {
        let key = "", id = "";
        return async <T>(action: string, input: object): Promise<T> => {
            const now = JSON.stringify([action,input]);
            if (key !== now || !id) { key = now; id = crypto.randomUUID(); }
            try { const value = await app.request<T>(action,{...input,requestId:id}); id = ""; return value; }
            catch (error) { if (error instanceof RequestError && !["unconfirmed","aborted","offline"].includes(error.code)) id = ""; throw error; }
        };
    }
    const write = {fork:intents(),add:intents(),target:intents(),clean:intents()};
    function button(parent: Node, text: string, run: () => void) {
        const item = add(parent,"button","",text);
        item.type = "button";
        item.disabled = working;
        item.onclick = run;
        return item;
    }

    // Branch off
    forkBox.hidden = true;
    const forkTitle = add(forkBox,"h3"), forkForm = add(forkBox,"form");
    const base = field(forkForm,"기준 브랜치 또는 커밋","비우면 현재 커밋"), branch = field(forkForm,"새 브랜치 이름","비우면 자동");
    const choices = add(forkBox,"div","repos-line");
    add(forkForm,"button","","작업 사본 만들기");
    button(forkForm,"취소",() => { forkBox.hidden = true; });
    add(forkBox,"p","repos-note","커밋된 내용에서 시작합니다. 커밋하지 않은 변경은 원래 폴더에만 남습니다.");
    let forking: Repository | undefined;
    function openFork(repository: Repository) {
        forking = repository;
        forkTitle.textContent = repository.name + " 따로 작업";
        base.placeholder = repository.kind === "managed" ? "비우면 원격 기본 브랜치" : "비우면 현재 커밋";
        base.value = branch.value = "";
        choices.replaceChildren();
        forkBox.hidden = false;
        base.focus();
    }
    const makeFork = (offline = false) => {
        const repository = forking, project = scope.project;
        if (!repository) return;
        void work("작업 사본을 만드는 중…",async () => {
            choices.replaceChildren();
            try {
                const made = await write.fork<{path: string; branch: string}>("repositoryFork",{project,repository:repository.id,...(base.value.trim() ? {base:base.value.trim()} : {}),...(branch.value.trim() ? {branch:branch.value.trim()} : {}),...(offline ? {offline} : {})});
                forkBox.hidden = true;
                return made.branch + " 브랜치로 만들었습니다. 세션을 시작할 때 이 폴더를 고르세요.";
            } catch (error) {
                const {candidates,known} = ((error instanceof RequestError ? error.details : undefined) ?? {}) as {candidates?: Candidate[]; known?: Candidate};
                if (known) button(choices,"마지막으로 받은 " + short(known.ref) + "  " + known.sha.slice(0,8) + "에서 만들기",() => makeFork(true));
                for (const {ref,sha} of candidates ?? []) button(choices,short(ref) + "  " + sha.slice(0,8) + (ref.startsWith("refs/remotes/") ? "  원격" : "  로컬"),() => { base.value = ref; choices.replaceChildren(); });
                throw error;
            }
        });
    };
    forkForm.onsubmit = event => { event.preventDefault(); makeFork(); };

    // New place of a folder
    moveBox.hidden = true;
    add(moveBox,"h3","","옮긴 폴더 다시 연결");
    const movePath = add(moveBox,"div","repos-path"), moveForm = add(moveBox,"form"), place = field(moveForm,"새 위치","/Users/me/project",true);
    add(moveForm,"button","","연결");
    button(moveForm,"취소",() => { moveBox.hidden = true; });
    let moving: Folder | undefined;
    moveForm.onsubmit = event => {
        event.preventDefault();
        const folder = moving, project = scope.project;
        if (folder) void work("폴더를 확인하는 중…",async () => {
            await app.request("repositoryRelink",{project,checkout:folder.checkout,path:place.value.trim()});
            moveBox.hidden = true;
            return "새 위치로 연결했습니다.";
        });
    };

    // Connect a folder of this computer
    const connectFolder = (place: string) => {
        const project = scope.project;
        void work("폴더를 연결하는 중…",async () => { await app.request("checkoutConnect",{project,path:place}); path.value = ""; return "폴더를 연결했습니다."; });
    };
    add(folderBox,"h3","","내 폴더 연결");
    const folderForm = add(folderBox,"form"), path = field(folderForm,"폴더 경로","/Users/me/project",true);
    add(folderForm,"button","","연결");
    add(folderBox,"p","repos-note","현재 브랜치와 변경을 그대로 둡니다. 연결을 해제해도 폴더는 지우지 않습니다.");
    folderForm.onsubmit = event => { event.preventDefault(); connectFolder(path.value.trim()); };

    // Managed repository
    add(addBox,"h3","","원격 저장소 추가");
    const addForm = add(addBox,"form"), url = field(addForm,"저장소 주소","https://host/group/name.git",true);
    add(addForm,"button","","추가");
    add(addBox,"p","repos-note","CCC가 원본을 한 번만 복제하고, 이 프로젝트용 작업 폴더를 만듭니다.");
    const addRepository = (address: string) => {
        const project = scope.project;
        void work("저장소를 복제하는 중… 크기에 따라 몇 분 걸릴 수 있습니다.",async () => {
            const {name} = await write.add<{name: string}>("repositoryAdd",{project,url:address});
            url.value = "";
            results.replaceChildren();
            return name + " 저장소를 추가했습니다.";
        });
    };
    addForm.onsubmit = event => { event.preventDefault(); addRepository(url.value.trim()); };
    const search = add(addBox,"form"), service = add(add(search,"label","","서비스에서 찾기"),"select"), query = field(search,"이름","저장소 이름");
    add(search,"button","","찾기");
    const results = add(addBox,"div");
    search.hidden = true;
    search.onsubmit = event => {
        event.preventDefault();
        void work("저장소를 찾는 중…",async () => {
            results.replaceChildren();
            const {repositories} = await app.request<{repositories: Remote[]}>("repositorySearch",{provider:service.value,query:query.value.trim()});
            for (const item of repositories) {
                const row = button(results,item.name,() => addRepository(item.cloneUrl));
                row.classList.add("repos-found");
                row.title = item.cloneUrl;
            }
            return repositories.length ? "추가할 저장소를 고르세요." : "찾은 저장소가 없습니다.";
        });
    };
    async function loadProviders() {
        const {providers} = await app.request<{providers: {id: string; title: string}[]}>("repositoryProviders").catch(() => ({providers:[]}));
        const chosen = service.value;
        service.replaceChildren();
        for (const {id,title} of providers) add(service,"option","",title).value = id;
        if (providers.some(p => p.id === chosen)) service.value = chosen;
        search.hidden = !providers.length;
    }

    function clean(copy: string) {
        const project = scope.project;
        void work("정리할 수 있는지 확인하는 중…",async () => {
            const facts = await app.request<Facts>("repositoryInspect",{project,copy});
            if (facts.objections.length) {
                const lines = facts.objections.map(o => messages[o.code] ?? o.message);
                if (facts.commits.length) lines.push("커밋: " + facts.commits.slice(0,5).map(c => c.sha.slice(0,8) + " " + c.subject).join(", ") + (facts.unpushed > 5 ? " 외 " + (facts.unpushed - 5) + "개" : ""));
                if (facts.files.length) lines.push("파일: " + some(facts.files));
                if (facts.submoduleWork.length) lines.push("서브모듈: " + facts.submoduleWork.join(", "));
                if (facts.nested.length) lines.push("안에 있는 폴더: " + facts.nested.slice(0,5).join(", "));
                throw new RequestError("refused",lines.join(" "));
            }
            const deletesBranch = facts.branchEnd === "deleted";
            const ends = {
                deleted:" CCC가 만든 " + facts.branch + " 로컬 브랜치도 지웁니다. 커밋은 다른 브랜치나 태그에 남아 있습니다.",
                kept:" " + facts.branch + " 브랜치는 남습니다.",
            };
            const folder = facts.missing ? "폴더는 이미 없습니다. 목록에서 지웁니다." : facts.path + " 폴더를 지웁니다.";
            const text = folder + (facts.branchEnd ? ends[facts.branchEnd] : "")
                + (facts.ignoredCount ? " Git이 무시하는 파일 " + facts.ignoredCount + "개 항목도 함께 지워지고 되돌릴 수 없습니다: " + facts.ignored.slice(0,20).join(", ")
                    + (facts.ignoredCount > 20 ? " 외 " + (facts.ignoredCount - 20) + "개" : "") : "");
            if (!await app.confirm({title:"작업 사본 정리",text,action:"정리",danger:true})) return;
            say("정리하는 중…");
            const seen = {...(facts.head ? {head:facts.head} : {}),contents:facts.contents,deletesBranch};
            const {branch} = await write.clean<{branch?: "deleted" | "kept"}>("repositoryClean",{project,copy,...seen});
            const done = "작업 사본을 정리했습니다.";
            if (branch) return done + " " + facts.branch + (branch === "deleted" ? " 로컬 브랜치도 지웠습니다." : " 브랜치는 남겼습니다.");
            // The answer was lost, for example because the server ended.
            return done + (facts.branchEnd ? " " + facts.branch + " 브랜치가 남았는지는 Git 패널에서 확인하세요." : "");
        });
    }
    function disconnect(folder: Folder) {
        const project = scope.project;
        void work("연결을 해제하는 중…",async () => {
            if (!await app.confirm({title:"연결 해제",text:folder.path + " 연결만 해제합니다. 폴더와 변경은 그대로 남습니다.",action:"연결 해제"})) return;
            await app.request("checkoutDisconnect",{project,checkout:folder.checkout});
            return "연결을 해제했습니다. 폴더는 그대로 있습니다.";
        });
    }
    function merge(folder: Folder) {
        const project = scope.project;
        void work("합칠 폴더를 찾는 중…",async () => {
            const find = (create?: true) => write.target<{checkout: string; branch: string; source: string}>("repositoryTarget",{project,checkout:folder.checkout,create});
            const found = await find().catch(async error => {
                if (!(error instanceof RequestError) || error.code !== "target-folder") throw error;
                const {branch,path} = error.details as {branch: string; path: string};
                const text = branch + " 브랜치를 쓰는 폴더가 없습니다. 합칠 폴더 " + path + "를 새로 만듭니다. 이 폴더를 정리할 때까지 다른 폴더에서는 " + branch + " 브랜치로 전환할 수 없습니다.";
                return await app.confirm({title:"합칠 폴더 만들기",text,action:"만들기"}) ? find(true) : undefined;
            });
            if (!found) return;
            const {checkout,branch:into,source} = found;
            app.open("git",{project,checkout});
            return into + " 폴더를 Git에 열었습니다. 거기서 " + source + " 브랜치를 합친 뒤 이 사본을 정리하세요.";
        });
    }
    let connected = new Set<string>();
    function drawFolder(parent: Node, folder: Folder, alone: boolean) {
        const row = add(parent,"div","repos-folder"), line = add(row,"div","repos-line");
        const ready = folder.state === "ready" && !folder.links && !folder.unreadable;
        if (folder.state !== "ready") add(line,"span","repos-warn",folder.state === "missing" ? "폴더를 찾을 수 없음" : "다른 폴더로 바뀜");
        else if (folder.links) add(line,"span","repos-warn",folder.links === "source-missing" ? "Git 원본을 찾을 수 없음" : "Git 연결 위치가 다름");
        else if (folder.unreadable) add(line,"span","repos-warn","Git 상태를 읽을 수 없음");
        else if (folder.changes !== undefined) {
            add(line,"strong","",folder.branch ?? "브랜치 없음 " + (folder.head?.slice(0,8) ?? ""));
            add(line,"span",folder.changes ? "repos-warn" : "repos-note",folder.changes ? "변경 " + folder.changes : "변경 없음");
            if (folder.ahead || folder.behind) add(line,"span","repos-note",[folder.ahead ? "앞섬 " + folder.ahead : "",folder.behind ? "뒤처짐 " + folder.behind : ""].filter(Boolean).join(" · "));
            if (folder.operation) add(line,"span","repos-warn",folder.operation + " 진행 중");
        }
        if (folder.sessions) add(line,"span","repos-note","세션 " + folder.sessions);
        if (folder.copy) add(line,"span","repos-note","CCC 작업 사본" + (folder.base ? " · 기준 " + short(folder.base.ref) + " " + folder.base.sha.slice(0,8) : ""));
        add(row,"div","repos-path",folder.path);
        if (folder.inside) add(row,"div","repos-note","저장소 " + folder.inside + "의 하위 폴더입니다. Git과 작업 사본은 저장소 폴더를 연결하면 쓸 수 있습니다.");
        if (folder.emptySubmodules) add(row,"div","repos-note","서브모듈 " + folder.emptySubmodules + "개가 비어 있습니다. 필요하면 이 폴더에서 git submodule update --init을 실행하세요.");
        const tools = add(row,"div","repos-line");
        if (ready && folder.repository) button(tools,"Git",() => app.open("git",{project:scope.project,checkout:folder.checkout}));
        if (ready && folder.target) button(tools,"로컬에서 합치기",() => merge(folder));
        if (folder.state !== "ready") button(tools,"새 위치 연결",() => { moving = folder; movePath.textContent = folder.path; place.value = ""; moveBox.hidden = false; place.focus(); });
        if (folder.inside && !connected.has(folder.inside)) button(tools,"저장소 폴더 연결",() => connectFolder(folder.inside!));
        if (folder.copy) button(tools,"정리",() => clean(folder.copy!));
        if (!alone) button(tools,"연결 해제",() => disconnect(folder));
    }
    function draw({folders,repositories,others}: Overview) {
        const page = document.createDocumentFragment(), alone = folders.length === 1;
        connected = new Set(folders.map(f => f.path));
        for (const repository of repositories) {
            const section = add(page,"section"), line = add(section,"div","repos-line");
            add(line,"h3","",repository.name).title = repository.url ?? repository.name;
            add(line,"small","",repository.kind === "managed" ? "CCC 관리" : "내 저장소");
            button(line,"따로 작업",() => openFork(repository)).classList.add("repos-end");
            for (const folder of folders) if (folder.repository === repository.id) drawFolder(section,folder,alone);
        }
        for (const [title,plain] of [["저장소의 하위 폴더",folders.filter(f => !f.repository && f.inside)],["Git 없는 폴더",folders.filter(f => !f.repository && !f.inside)]] as const) if (plain.length) {
            const section = add(page,"section");
            add(section,"h3","",title);
            for (const folder of plain) drawFolder(section,folder,alone);
        }
        if (others.length) {
            const section = add(page,"section");
            add(section,"h3","","연결되지 않은 작업 사본");
            for (const other of others) {
                const row = add(section,"div","repos-folder"), line = add(row,"div","repos-line");
                add(line,"strong","",other.branch);
                add(line,"span","repos-warn",other.missing ? "폴더 없음" : other.state === "planned" ? "준비가 중단됨" : other.state === "removing" ? "정리가 중단됨" : "연결 해제됨");
                add(row,"div","repos-path",other.path);
                const tools = add(row,"div","repos-line");
                if (other.state === "planned") button(tools,"이어서 준비",() => void work("이어서 준비하는 중…",async () => { await app.request("repositoryResume",{project:scope.project,copy:other.copy}); return "작업 사본을 준비했습니다."; }));
                else if (other.state === "ready" && !other.missing) button(tools,"다시 연결",() => void work("연결하는 중…",async () => { await app.request("checkoutConnect",{project:scope.project,path:other.path}); return "다시 연결했습니다."; }));
                button(tools,"정리",() => clean(other.copy));
            }
        }
        list.replaceChildren(page);
    }
    async function load() {
        stale = true;
        if (!visible || disposed) return;
        const request = ++generation, {project} = scope;
        for (const part of [folderBox,addBox]) part.hidden = !project;
        if (!project) { list.replaceChildren(); return say("프로젝트를 선택하세요."); }
        try {
            const [overview] = await Promise.all([app.request<Overview>("repositoryList",{project}),loadProviders()]);
            if (request !== generation || disposed) return;
            stale = false;
            draw(overview);
            if (status.dataset.kind !== "error" && !working) say();
        } catch (error) { if (request === generation && !disposed) say(explain(error),true); }
    }
    refresh.onclick = () => { say("확인하는 중…"); void load(); };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = app.onEvents(["repository.changed","project.changed","git.changed","session.started","session.ended"],(events,gap) => {
        if (!gap && !events.some(e => !e.project || e.project === scope.project)) return;
        stale = true;
        clearTimeout(timer);
        if (visible && !working) timer = setTimeout(() => void load(),200);
    });
    return {
        setVisible(next) { const shown = next && !visible; visible = next; if (shown && stale) void load(); },
        setScope(next) {
            const changed = next.project !== scope.project;
            scope = next;
            if (!changed) return;
            generation++;
            forking = moving = undefined;
            forkBox.hidden = moveBox.hidden = true;
            list.replaceChildren();results.replaceChildren();
            say();
            void load();
        },
        dirty:() => [base,branch,place,path,url].some(i => i.value.trim() !== "" && !i.closest("section")!.hidden),
        dispose() { disposed = true; generation++; clearTimeout(timer); stop(); box.remove(); },
    };
};
