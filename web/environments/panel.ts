import { RequestError, type App, type PanelModule, type Scope } from "../app/contract";

interface Choice { environment: string; profile: string }
interface List { environments: {id: string; title: string; source: string; prepares: boolean}[]; profiles: string[]; standard: Choice; project: Choice | null; effective: Choice }
interface Operation { id: string; action: "prepare" | "stop" | "replace"; state: "running" | "done" | "failed" | "unconfirmed"; phase: string; at: number; code?: string; message?: string }
interface Container { state: "none" | "stopped" | "running" | "unavailable" | "unverified"; reason?: string; id?: string; outdated?: boolean; socket?: boolean; kept?: boolean }
interface Affected { key: string; title?: string; tool?: string; from: "page" | "terminal"; conversation: "kept" | "lost" | "unknown" }
interface Review { container: Container; sessions: Affected[]; files?: {total: number; groups: {path: string; count: number}[]} | null }
interface State extends Review { operation: Operation | null; mise: string | null; newSocket: boolean }
/** A container whose folder is no longer connected or gone. */
interface Left extends Review { name: string; path: string; profile: string; operation: Operation | null }
interface Project { id: string; name: string; checkouts: {id: string; path: string; state: string}[] }

const css = `
.environments{max-width:760px;padding:16px;overflow-wrap:anywhere;line-height:1.55}
.environments section{border:1px solid var(--border,#38383b);border-radius:8px;padding:14px;margin-bottom:14px}
.environments h2{font-size:15px;margin:0 0 8px}
.environments h3{font-size:13px;margin:12px 0 4px}
.environments p,.environments ul{margin:6px 0}
.environments ul{padding-left:18px}
.environments small{color:var(--muted,#aeaeb5)}
.environments .env-row{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:8px 0}
.environments label{display:grid;gap:3px;font-size:12px;color:var(--muted,#aeaeb5);min-width:0;max-width:100%}
.environments select{max-width:100%;min-width:130px;padding:5px;color:inherit;background:var(--input,#26262a);border:1px solid var(--border,#414146);border-radius:5px;font-size:13px}
.environments button{padding:6px 12px;color:inherit;background:#303033;cursor:pointer;border:1px solid var(--border,#414146);border-radius:5px}
.environments button:disabled{opacity:.5;cursor:default}
.environments .env-danger{color:#f29c9e;border-color:#7d4247}
.environments .env-warning{color:#e6be61}
.environments .env-state{font-weight:600}
.environments [tabindex="-1"]:focus{outline:none}
.environments .env-review{border:1px solid #7d4247;border-radius:6px;padding:10px 12px;margin-top:10px}
`;
const states = {none:"컨테이너 없음",stopped:"중지됨",running:"실행 중",unavailable:"Docker 사용 불가",unverified:"확인 불가"};
const phases: Record<string,string> = {waiting:"시작하는 중",checking:"컨테이너 확인 중",image:"이미지 준비 중. 처음에는 몇 분 걸릴 수 있습니다",starting:"컨테이너 시작 중",setup:"컨테이너 설정 중",stopping:"중지하는 중",removing:"기존 컨테이너 제거 중"};
const actions = {prepare:"준비",stop:"중지",replace:"교체"};
const tools: Record<string,string> = {shell:"셸",claude:"Claude",codex:"Codex",agy:"Antigravity",antigravity:"Antigravity",opencode:"OpenCode",command:"명령"};
const problems: Record<string,string> = {
    "engine-unavailable":"Docker를 사용할 수 없습니다. Docker를 시작한 뒤 다시 시도하세요.",
    "replace-needed":"기존 컨테이너가 현재 CCC 설정과 맞지 않아 시작하지 않았습니다. 그대로 두었습니다. 계속하려면 교체하세요.",
    "container-unverified":"이 프로젝트의 컨테이너인지 확인하지 못했습니다. 그대로 두었습니다.",
    changed:"확인하는 사이에 컨테이너나 세션이 바뀌었습니다. 영향받는 항목을 다시 확인하세요.",
    busy:"이 컨테이너의 다른 작업이 진행 중입니다.",
    "not-recreated":"기존 컨테이너는 제거했지만 새 컨테이너를 준비하지 못했습니다.",
    interrupted:"작업이 끝났는지 알 수 없습니다. 아래 현재 상태를 확인하세요.",
    unconfirmed:"작업이 끝났는지 알 수 없습니다. 아래 현재 상태를 확인하세요.",
    "prepare-failed":"컨테이너를 준비하지 못했습니다.",
    archived:"보관된 프로젝트입니다. 먼저 복원하세요.",
    "folder-missing":"프로젝트 폴더가 이동하거나 삭제됐습니다. 새 위치를 연결하세요.",
    "folder-replaced":"프로젝트 위치에 다른 폴더가 있습니다. 다시 연결하세요.",
};

/** Names, paths and messages come from outside. They are only ever set as text. */
function add<K extends keyof HTMLElementTagNameMap>(parent: Node, tag: K, text = "", cls = "") {
    const item = document.createElement(tag);
    item.textContent = text;
    if (cls) item.className = cls;
    parent.appendChild(item);
    return item;
}
function select(parent: Node, key: string, title: string, options: [value: string, text: string][], value: string, change: (value: string) => void) {
    const label = add(parent,"label",title), input = add(label,"select");
    input.dataset.key = key;
    for (const [id,text] of options) add(input,"option",text).value = id;
    // A saved choice may no longer be offered. Showing another one instead would be wrong.
    if (!options.some(([id]) => id === value)) { const gone = add(input,"option",value + " (사용할 수 없음)"); gone.value = value; gone.disabled = true; }
    input.value = value;
    input.onchange = () => change(input.value);
    return input;
}

export const mount: PanelModule["mount"] = (root, app: App, first: Scope) => {
    let visible = false, disposed = false, turn = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let projects: Project[] = [], list: List | undefined, state: State | undefined, failure = "", known = false;
    let review: (Review & {purpose: "stop" | "replace"}) | undefined, working = false;
    let left: Left[] = [], leaving: string | undefined, leftFailure = "";
    let project = first.project, checkout = first.checkout, profile = first.profile;
    const target = () => ({project,...(checkout ? {checkout} : {}),...(profile ? {profile} : {})});
    const view = add(root,"div","","environments");
    add(root,"style",css);
    const choices = add(view,"div"), box = add(view,"section");
    add(box,"h2","Docker 컨테이너");
    const places = add(box,"div"), line = add(box,"p"), status = add(line,"span","","env-state"), elapsed = add(line,"small"), body = add(box,"div");
    // One element for the whole life of the panel. Screen readers announce only changes of an element they know.
    status.setAttribute("role","status"); status.tabIndex = -1; status.dataset.key = "status";
    const remains = add(view,"div"), local = add(view,"section");
    add(local,"h2","Local에서 제한할 수 없는 것");
    add(local,"p","Local 세션은 이 컴퓨터에서 내 계정 권한으로 그대로 실행됩니다.");
    const limits = add(local,"ul");
    for (const text of ["프로젝트 밖의 파일도 읽고 고칠 수 있습니다.","이 컴퓨터의 로그인 정보, SSH 키, 다른 프로세스에 접근할 수 있습니다.","네트워크 접속과 CPU, 메모리 사용을 제한하지 않습니다.","CCC 프로필로 로그인을 나눌 수 없습니다. 이 컴퓨터의 로그인을 사용합니다."]) add(limits,"li",text);
    add(local,"p","분리가 필요하면 Docker를 선택하세요. Docker에서도 프로젝트 폴더는 그대로 연결되고 네트워크는 열려 있습니다.");

    const drawn = new Map<HTMLElement,string>();
    /** Key of the control that gets the focus as soon as it is there and enabled. */
    let wanted: string | undefined;
    function focus() {
        if (wanted === undefined) return;
        // The user already moved on. Only this panel ever focuses the status line.
        const active = document.activeElement;
        if (active && active !== document.body && active !== status) return void (wanted = undefined);
        const item = [...view.querySelectorAll<HTMLElement>("[data-key]")].find(e => e.dataset.key === wanted);
        if (!item || (item as HTMLButtonElement).disabled) return;
        wanted = undefined;
        item.focus();
    }
    /** For the control the user just pressed: the next draw replaces it. */
    function go(key: string) {
        if (document.activeElement instanceof HTMLElement && view.contains(document.activeElement)) document.activeElement.blur();
        wanted = key;
    }
    /** Draws only after a change of `content`, and keeps the focus on the same control. */
    function show(host: HTMLElement, content: unknown, draw: () => void) {
        const next = JSON.stringify(content);
        if (drawn.get(host) !== next) {
            drawn.set(host,next);
            const active = document.activeElement;
            if (active instanceof HTMLElement && host.contains(active)) wanted ??= active.dataset.key;
            host.replaceChildren();
            draw();
        }
        focus();
    }
    const say = (item: HTMLElement, text: string) => { if (item.textContent !== text) item.textContent = text; };

    const explain = (error: unknown) => {
        const code = error instanceof RequestError ? error.code : "";
        return problems[code] ?? (error as Error).message;
    };
    const busy = () => working || state?.operation?.state === "running";
    function button(parent: Node, key: string, text: string, run: () => void, cls = "", disabled = busy()) {
        const item = add(parent,"button",text,cls);
        item.type = "button";
        item.dataset.key = key;
        item.disabled = disabled;
        item.onclick = run;
        return item;
    }

    const drawChoices = () => show(choices,[list,project],() => {
        if (!list) return;
        const {environments,profiles,standard,project:own} = list;
        const pick = (parent: Node, key: string, now: Choice | null, save: (choice: Choice | null) => void) => {
            const row = add(parent,"div","","env-row");
            const options = environments.map(e => [e.id,e.title] as [string,string]);
            select(row,key + "environment","실행 환경",now === null || parent !== all ? [["","전역 기본값 사용"],...options] : options,now?.environment ?? "",id =>
                save(id ? {environment:id,profile:id === "local" ? "default" : now?.profile ?? "default"} : null));
            if (now && now.environment !== "local") select(row,key + "profile","프로필",profiles.map(p => [p,p]),now.profile,p => save({...now,profile:p}));
        };
        const save = (id: string | undefined) => (choice: Choice | null) => void app.request<List>("environmentChoose",{...(id ? {project:id} : {}),choice})
            .then(() => load(),error => { app.say(explain(error),"error"); drawn.delete(choices); drawChoices(); });
        const all = add(choices,"section");
        add(all,"h2","새 세션의 기본 환경");
        pick(all,"standard-",standard,save(undefined));
        if (project) {
            const mine = add(choices,"section");
            add(mine,"h2","이 프로젝트의 환경");
            pick(mine,"own-",own,save(project));
            add(mine,"small","이미 실행 중인 세션은 시작할 때의 환경을 유지합니다.");
        }
    });

    function drawReview(parent: Node, shown: NonNullable<typeof review>, run: (consent: {container?: string; accepted: string[]}) => void, cancel: () => void) {
        const box = add(parent,"div","","env-review"), {purpose,sessions,files} = shown;
        const title = add(box,"h2",purpose === "stop" ? "컨테이너를 중지할까요?" : "컨테이너를 교체할까요?");
        title.tabIndex = -1; title.dataset.key = "question";
        if (sessions.length) {
            add(box,"p","끝나는 세션 " + sessions.length + "개");
            const rows = add(box,"ul");
            for (const s of sessions) add(rows,"li",[s.title ?? tools[s.tool ?? ""] ?? s.tool ?? "알 수 없는 세션",s.from === "page" ? "웹" : "터미널",
                {kept:"진행 중인 작업은 끊기고 대화 기록은 남습니다",lost:"다시 이어서 열 수 없습니다",unknown:"이어서 열 수 있는지 알 수 없습니다"}[s.conversation]].join(" · "));
        } else add(box,"p","실행 중인 CCC 세션이 없습니다.");
        if (purpose === "stop") add(box,"p","컨테이너 안의 파일은 남습니다. 다시 시작하면 그대로 쓸 수 있습니다.");
        else {
            if (files === null || files === undefined) add(box,"p","사라질 임시 파일을 확인하지 못했습니다. 프로젝트 폴더와 프로필 밖에 둔 파일은 모두 사라집니다.","env-warning");
            else if (files.total) {
                add(box,"p","사라지는 임시 파일 " + files.total + "개","env-warning");
                const rows = add(box,"ul");
                for (const g of files.groups) add(rows,"li",g.path + " · " + g.count + "개");
            } else add(box,"p","사라지는 임시 파일이 없습니다.");
            add(box,"p","프로젝트 폴더, 프로필, mise로 설치한 도구는 남습니다.");
        }
        add(box,"small","CCC가 이 프로젝트에 띄운 테스트 기기도 함께 중지됩니다.");
        const row = add(box,"div","","env-row");
        button(row,"confirm",sessions.length ? "세션을 끝내고 " + actions[purpose] : actions[purpose],() => run({container:shown.container.id,accepted:sessions.map(s => s.key)}),"env-danger",working);
        button(row,"cancel","취소",cancel,"",working);
    }

    const progress = (o: Operation) => actions[o.action] + " 중 · " + (phases[o.phase] ?? o.phase);
    function drawStatus() {
        const operation = state?.operation, running = operation?.state === "running";
        say(status,!projects.length ? known ? "프로젝트 없음" : failure ? "확인하지 못했습니다." : "확인하는 중입니다."
            : running ? progress(operation) : state ? states[state.container.state] : failure ? "확인하지 못했습니다." : "확인하는 중입니다.");
        // Outside the status element, or every second would be read aloud.
        say(elapsed,running ? " · " + Math.max(0,Math.round((Date.now() - operation.at) / 1000)) + "초" : "");
    }
    function drawContainer() {
        const move = (change: () => void) => { change(); state = undefined; review = undefined; failure = ""; void load(); };
        show(places,[projects,project,checkout,profile,list?.profiles],() => {
            if (!projects.length) return;
            const row = add(places,"div","","env-row"), chosen = projects.find(p => p.id === project);
            select(row,"project","프로젝트",projects.map(p => [p.id,p.name]),project ?? "",id => move(() => { project = id; checkout = undefined; profile = undefined; }));
            if (chosen && chosen.checkouts.length > 1) select(row,"checkout","폴더",chosen.checkouts.map(c => [c.id,c.path]),checkout ?? chosen.checkouts[0].id,id => move(() => { checkout = id; }));
            if (list) select(row,"profile","프로필",list.profiles.map(p => [p,p]),profile ?? "default",p => move(() => { profile = p; }));
        });
        drawStatus();
        const o = state?.operation;
        // The phase and its time are part of the status line, not of this block.
        show(body,[known,projects.length > 0,failure,review,working,state && {...state,operation:o && [o.id,o.action,o.state,o.code,o.message]}],drawBody);
    }
    function drawBody() {
        if (known && !projects.length) add(body,"p","먼저 프로젝트를 추가하세요.");
        if (failure) add(body,"p",failure,"env-warning").setAttribute("role","alert");
        if (state) drawState(state);
        const buttons = add(body,"div","","env-row"), now = state?.container;
        if (now?.state === "none") button(buttons,"prepare","준비",() => void act("prepare"));
        if (now?.state === "stopped" && !now.outdated) button(buttons,"prepare","시작",() => void act("prepare"));
        if (now?.state === "running" && !now.kept) button(buttons,"prepare","세션이 끝나도 계속 실행",() => void act("prepare"));
        if (now?.state === "running") button(buttons,"stop","중지",() => void ask("stop"));
        if (now?.id) button(buttons,"replace","교체",() => void ask("replace"));
        button(buttons,"refresh","새로 고침",() => void load());
        if (review && state?.operation?.state !== "running") {
            const {purpose} = review;
            drawReview(body,review,consent => void act(purpose,consent),() => { review = undefined; go(purpose); drawContainer(); });
        }
    }
    function drawState({container:now,sessions,operation,mise,newSocket}: State) {
        if (operation && (operation.state === "failed" || operation.state === "unconfirmed")) {
            add(body,"p","지난 " + actions[operation.action] + " 작업: " + (problems[operation.code ?? ""] ?? "끝내지 못했습니다."),"env-warning");
            if (operation.message) { const more = add(body,"details"); add(more,"summary","자세히"); add(more,"small",operation.message); }
        }
        if (now.state === "unavailable") add(body,"p",now.reason === "not-docker" ? "웹에서는 Docker 컨테이너만 준비할 수 있습니다. 지금은 다른 컨테이너 프로그램이 선택돼 있습니다." : "Docker가 설치돼 실행 중인지 확인한 뒤 새로 고치세요.");
        if (now.state === "unverified") add(body,"p","같은 이름의 컨테이너가 있지만 이 프로젝트의 것인지 확인하지 못했습니다. CCC는 이 컨테이너를 바꾸지 않습니다.","env-warning");
        const facts = add(body,"ul");
        if ((projects.find(p => p.id === project)?.checkouts.length ?? 0) > 1) add(facts,"li","컨테이너는 만들 때 정한 폴더 하나만 연결합니다. 프로젝트의 여러 폴더를 한 세션에서 쓰려면 이 컴퓨터에서 직접 실행하거나, 그 폴더들이 바로 들어 있는 상위 폴더를 프로젝트에 연결하세요. 원본 저장소와 작업 사본이 섞인 상위 폴더는 준비할 수 없습니다.");
        if (now.state === "running") {
            add(facts,"li",now.kept ? "세션이 모두 끝나도 계속 실행됩니다. 필요 없으면 직접 중지하세요." : "CCC 세션이 모두 끝나면 함께 중지됩니다.");
            add(facts,"li","실행 중인 세션 " + sessions.length + "개");
        }
        if (now.outdated) add(facts,"li",now.state === "running" ? "더 새로운 이미지가 있습니다. 지금 세션은 계속 쓸 수 있습니다. 새 이미지는 교체해야 적용됩니다." : "이미지가 오래됐습니다. 시작하려면 교체하세요.","env-warning");
        if (now.socket) add(facts,"li","Docker 소켓이 연결돼 있습니다. 안에서 이 컴퓨터의 Docker 전체를 제어할 수 있습니다.","env-warning");
        else if (now.id) add(facts,"li","Docker 소켓은 연결돼 있지 않습니다.");
        if (newSocket) add(facts,"li","CCC 서버가 CCC_DOCKER_SOCKET=1로 시작됐습니다. 새 컨테이너에는 Docker 소켓이 연결됩니다.","env-warning");
        add(facts,"li",mise ? "도구 버전 파일 " + mise + "이 있습니다. 준비할 때 이 파일을 신뢰하거나 실행하지 않습니다. 웹의 Claude, Codex, Antigravity 세션도 신뢰하기 전에는 이 파일을 무시합니다. 내용을 확인한 뒤 셸에서 mise trust와 mise install을 실행하세요. 터미널에서 직접 실행한 ccc는 이 파일을 신뢰하고 도구를 설치합니다."
            : "mise.toml이 없습니다. 이미지에 있는 도구를 사용합니다.");
    }
    const drawLeft = () => show(remains,[left,leaving,leftFailure,working],() => {
        if (!left.length && !leftFailure) return;
        const box = add(remains,"section");
        add(box,"h2","연결이 끊긴 폴더의 컨테이너");
        if (leftFailure) add(box,"p",leftFailure,"env-warning").setAttribute("role","alert");
        if (left.length) add(box,"p","폴더의 연결을 해제했거나 폴더가 이동 또는 삭제됐지만 컨테이너는 계속 실행 중입니다.");
        for (const item of left) {
            const stopping = item.operation?.state === "running", key = "left-" + item.name;
            const row = add(box,"div","","env-row");
            add(row,"span",item.path + (item.profile === "default" ? "" : " · " + item.profile));
            if (stopping) add(row,"small","중지하는 중");
            button(row,key,"중지",() => { leaving = item.name; go("question"); drawLeft(); },"",working || stopping);
            if (leaving === item.name && !stopping) drawReview(box,{...item,purpose:"stop"},consent => void stopLeft(item.name,consent),() => { leaving = undefined; go(key); drawLeft(); });
        }
    });
    async function loadLeft() {
        try {
            const {containers} = await app.request<{containers: Left[]}>("environmentLeft");
            if (!visible || disposed) return;
            left = containers;
        } catch (error) { if (!visible || disposed) return; leftFailure = explain(error); }
        drawLeft();
    }
    async function stopLeft(name: string, consent: object) {
        working = true; leftFailure = ""; drawLeft();
        try { await app.request("environmentStopLeft",{name,...consent,requestId:crypto.randomUUID()}); leaving = undefined; }
        catch (error) { leftFailure = explain(error); }
        working = false;
        if (visible && !disposed) await loadLeft();
    }

    async function load() {
        const mine = ++turn;
        clearTimeout(timer);
        const current = () => mine === turn && visible && !disposed;
        if (!leaving) leftFailure = "";
        void loadLeft();
        try {
            projects = (await app.request<{projects: Project[]}>("projectList")).projects;
            if (!current()) return;
            known = true;
            if (!projects.some(p => p.id === project)) { project = projects[0]?.id; checkout = undefined; }
            const found = await app.request<List>("environmentList",project ? {project} : {});
            if (!current()) return;
            list = found;
            profile ??= found.effective.environment === "docker" ? found.effective.profile : "default";
            drawChoices(); drawContainer();
            if (!project) { failure = ""; return drawContainer(); }
            const next = await app.request<State>("environmentState",target());
            if (!current()) return;
            state = next; failure = "";
        } catch (error) {
            if (!current()) return;
            state = undefined; failure = explain(error);
        }
        drawContainer();
        if (state?.operation?.state === "running") poll();
    }
    /** Reads only the saved progress. Docker is asked again when the operation ends. */
    function poll() {
        clearTimeout(timer);
        const mine = turn;
        timer = setTimeout(() => void (async () => {
            try {
                const {operation} = await app.request<{operation: Operation | null}>("environmentOperation",target());
                if (mine !== turn || !visible || disposed) return;
                if (operation?.state !== "running") return void load();
                // Only this line changes. Drawing everything again would take the focus away.
                if (state) state.operation = operation;
                drawStatus();
            } catch { if (mine !== turn || !visible || disposed) return; }
            poll();
        })(),1000);
    }
    async function ask(purpose: "stop" | "replace") {
        const mine = turn;
        working = true; drawContainer();
        try {
            const found = await app.request<Review>("environmentReview",{...target(),purpose});
            if (mine === turn) { review = {...found,purpose}; wanted = "question"; }
        } catch (error) { if (mine === turn) failure = explain(error); }
        working = false;
        if (!disposed) drawContainer();
    }
    async function act(action: Operation["action"], consent: object = {}) {
        const mine = turn;
        // The pressed button is about to disappear. The status line tells what happens next.
        working = true; failure = ""; go("status"); drawContainer();
        try {
            await app.request("environment" + action[0].toUpperCase() + action.slice(1),{...target(),...consent,requestId:crypto.randomUUID()});
            working = false;
            if (mine === turn) { review = undefined; await load(); }
        } catch (error) {
            working = false;
            if (mine !== turn || disposed) return;
            if (error instanceof RequestError && error.code === "changed" && action !== "prepare") { await ask(action); failure = explain(error); drawContainer(); return; }
            review = undefined;
            await load();
            failure = explain(error); drawContainer();
        }
    }
    const unsubscribe = app.onEvents(["environment.changed","environment.chosen","session.started","session.ended","project.changed"],events => {
        // An open question keeps what the user is reading. The server compares again before it acts.
        if (!visible || working) return;
        if (!review && !leaving && (!events.length || events.some(e => !e.project || e.project === project))) void load();
        else if (events.some(e => e.type === "environment.changed" || e.type === "project.changed")) void loadLeft();
    });
    return {
        setVisible(next) {
            if (next === visible) return;
            visible = next;
            if (visible) void load(); else { turn++; clearTimeout(timer); }
        },
        setScope(scope) {
            if (!scope.project || (scope.project === project && scope.checkout === checkout && (!scope.profile || scope.profile === profile))) return;
            project = scope.project; checkout = scope.checkout; profile = scope.profile; state = undefined; review = undefined; failure = "";
            if (visible) void load(); else turn++;
        },
        dispose() { disposed = true; turn++; clearTimeout(timer); unsubscribe(); root.replaceChildren(); },
    };
};
