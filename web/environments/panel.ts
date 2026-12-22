import "./panel.css";
import { profilePicker, setProfiles } from "../accounts/parts/profile";
import { questions } from "../accounts/parts/question";
import { RequestError, type App, type Panel, type PanelModule, type Scope } from "../app/contract";
import { explain } from "../app/errors";
import { button, details, dot, field, form, h, iconButton, notice, section, select, setButton, setOptions, type Option, type Tone } from "../ui";
import { containerActions, containerStatus, type ContainerState, type ContainerWork } from "./parts/container";
import { explainCode } from "./words";

interface Choice { environment: string; profile: string }
interface List {
    environments: {id: string; title: string; source: string; prepares: boolean}[]; profiles: string[];
    standard: Choice; project: Choice | null; effective: Choice;
}
interface Operation extends ContainerWork { id: string; state: "running" | "done" | "failed" | "unconfirmed"; code?: string; message?: string }
interface Container { state: ContainerState; reason?: string; id?: string; outdated?: boolean; socket?: boolean; kept?: boolean }
interface Affected { key: string; title?: string; tool?: string; from: "page" | "terminal"; conversation: "kept" | "lost" | "unknown" }
interface Review { container: Container; sessions: Affected[]; files?: {total: number; groups: {path: string; count: number}[]} | null }
interface State extends Review { operation: Operation | null; mise: string | null; newSocket: boolean }
/** A container whose folder is no longer connected or gone. */
interface Left extends Review { name: string; path: string; profile: string; operation: Operation | null }
interface Project { id: string; name: string; checkouts: {id: string; path: string; state: string}[] }
interface Consent { container?: string; accepted: string[]; requestId: string }
type Ending = "stop" | "replace";

/** Antigravity keeps the conversations of a connected account there, also of sessions that ended. The rest of the name is a hash. */
const accountFolder = "/home/ccc/.ccc-mac-";
const places: Record<string,string> = {docker:"Docker 컨테이너",local:"이 컴퓨터"};
const tools: Record<string,string> = {shell:"Shell",claude:"Claude",codex:"Codex",agy:"Antigravity",antigravity:"Antigravity",opencode:"OpenCode",command:"명령"};
const conversations = {kept:"진행 중인 작업은 끊기고 대화 기록은 남습니다",lost:"다시 이어서 열 수 없습니다",unknown:"이어서 열 수 있는지 알 수 없습니다"};
/** Tells one failure from another. */
const identity = (error: unknown) => error instanceof RequestError ? [error.code,error.incident,error.original] : String(error);
const unsure = (error: unknown) => error instanceof RequestError && ["unsure","defect"].includes(error.kind);

const named = (place: string, profile = "default") => place + " · 프로필 " + profile;
/** What stopping or replacing ends. Names and paths come from outside and are only ever set as text. */
function reviewed(purpose: Ending, {sessions,files}: Review): HTMLElement[] {
    const lines = (items: string[]) => h("ul",{},...items.map(text => h("li",{},text)));
    const ends = sessions.map(s => [s.title ?? tools[s.tool ?? ""] ?? s.tool ?? "알 수 없는 세션",s.from === "page" ? "웹" : "터미널",
        conversations[s.conversation]].join(" · "));
    const lost = (path: string) => path.startsWith(accountFolder) ? "Antigravity 대화 기록과 작업 파일" : path;
    const about = purpose === "stop" ? [h("p",{},"컨테이너 안의 파일은 남습니다. 다시 시작하면 그대로 쓸 수 있습니다.")] : [
        !files ? notice({kind:"state",text:"사라질 임시 파일을 확인하지 못했습니다. 프로젝트 폴더와 프로필 밖에 둔 파일은 모두 사라집니다."})
            : files.total ? h("div",{},h("strong",{},"사라지는 임시 파일 " + files.total + "개"),lines(files.groups.map(g => lost(g.path) + " · " + g.count + "개")))
                : h("p",{},"사라지는 임시 파일이 없습니다."),
        h("p",{},"프로젝트 폴더, 프로필, mise로 설치한 도구는 남습니다.")];
    return [ends.length ? h("div",{},h("strong",{},"끝나는 세션 " + ends.length + "개"),lines(ends)) : h("p",{},"실행 중인 CCC 세션이 없습니다."),
        ...about,h("p",{class:"ui-quiet"},"CCC가 이 프로젝트에 띄운 테스트 기기도 함께 중지됩니다.")];
}

export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, first: Scope): Panel => {
    let visible = false, disposed = false, turn = 0, looks = 0, asking = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let projects: Project[] = [], known = false, list: List | undefined, state: State | undefined, failure: unknown;
    let left: Left[] = [], leftFailure: unknown;
    let project = first.project, checkout = first.checkout, profile = first.profile;
    const target = () => ({project,...(checkout ? {checkout} : {}),...(profile ? {profile} : {})});
    const chosen = () => projects.find(p => p.id === project);
    const question = questions();
    /** The project that the open question is about. None for a container that has no project any more. */
    let asked: string | undefined;
    const nextQuestion = (about?: string) => {
        asked = about;
        return question.next();
    };
    function turnTo(scope: Scope) {
        const sameFolder = scope.project === project && scope.checkout === checkout;
        if (!scope.project || sameFolder && (!scope.profile || scope.profile === profile)) return;
        project = scope.project;
        checkout = scope.checkout;
        profile = scope.profile;
        state = undefined;
        failure = undefined;
        question.end();
        if (visible) void load(); else turn++;
    }
    /** A message stays on screen when the user leaves. What it offers happens here, with the container it is about. */
    const here = (run: () => Promise<void>, at = target()) => () => {
        turnTo(at);
        app.open("environments",at);
        return run();
    };

    // Controls stay the same elements for the whole life of the panel, so an update never takes the focus or an open list away.
    const move = (change: () => void) => { question.end(); change(); state = undefined; failure = undefined; void load(); };
    const pickProject = select([],{onchange:id => move(() => { project = id; checkout = undefined; profile = undefined; })});
    const pickCheckout = select([],{onchange:id => move(() => { checkout = id; })});
    const pickProfile = profilePicker([],{onchange:name => move(() => { profile = name; })});
    const status = containerStatus(), problem = h("div",{class:"ui-stack"}), facts = h("ul",{class:"env-facts"}), notes = h("div",{});
    const prepare = button("준비",() => start(),{kind:"main",data:{key:"prepare"}}), keep = button("세션이 끝나도 계속 실행",() => start(),{data:{key:"keep"}});
    const replace = button("교체",() => ask("replace"),{data:{key:"replace"}}), stop = button("중지",() => ask("stop"),{data:{key:"stop"}});
    const apart = h("span",{class:"env-actions env-apart"},replace,stop), actions = h("div",{class:"env-actions"},prepare,keep,apart);
    const remains = h("div",{}), choices = {all:choiceRow(false),own:choiceRow(true)};
    const folderField = field("폴더",pickCheckout).root;
    const pickers = h("div",{class:"env-row"},field("프로젝트",pickProject).root,folderField,field("프로필",pickProfile).root);
    pickProject.dataset.key = "project";
    pickCheckout.dataset.key = "checkout";
    pickProfile.dataset.key = "profile";
    const local = section("이 컴퓨터에서 직접 실행할 때",[h("div",{class:"env-body"},
        h("p",{},"컨테이너 없이 이 컴퓨터에서 내 계정 권한으로 그대로 실행됩니다. CCC는 파일, 로그인 정보, 네트워크 접근을 제한하지 못합니다."),
        details("제한할 수 없는 것",[h("div",{class:"env-more"},h("ul",{},...["프로젝트 밖의 파일도 읽고 고칠 수 있습니다.",
            "이 컴퓨터의 로그인 정보, SSH 키, 다른 프로세스에 접근할 수 있습니다.","네트워크 접속과 CPU, 메모리 사용을 제한하지 않습니다.",
            "CCC 프로필로 로그인을 나눌 수 없습니다. 이 컴퓨터의 로그인을 사용합니다."].map(text => h("li",{},text))),
        h("p",{},"분리가 필요하면 Docker 컨테이너를 선택하세요. 거기서도 프로젝트 폴더는 그대로 연결되고 네트워크는 열려 있습니다."))]))]);
    const view = h("div",{class:"environments"},
        section("Docker 컨테이너",[h("div",{class:"env-body"},pickers,status.root,problem,facts,actions,notes)],
            {actions:[iconButton("refresh","새로 고침",() => load(),{data:{key:"refresh"}})]}),
        remains,
        section("새 세션의 실행 위치",[h("div",{class:"env-body"},choices.all.root,choices.own.root)],{hint:"이미 실행 중인 세션은 시작한 곳에서 계속 실행됩니다."}),
        local);
    root.append(view);

    /** Where new sessions start, for all projects or for the chosen one. */
    function choiceRow(own: boolean) {
        const key = own ? "own-" : "standard-", now = () => own ? list?.project : list?.standard;
        const place = select([],{onchange:id => save(id ? {environment:id,profile:id === "local" ? "default" : now()?.profile ?? "default"} : null)});
        const picker = profilePicker([],{onchange:name => save({environment:now()!.environment,profile:name})});
        place.dataset.key = key + "environment";
        picker.dataset.key = key + "profile";
        const placeField = field("모든 프로젝트",place).root, profileField = field("프로필",picker).root, title = placeField.querySelector("label")!;
        const row = h("div",{class:"env-row"},placeField,profileField);
        async function save(choice: Choice | null) {
            const at = own ? {project} : {};
            try {
                await app.change({about:"새 세션의 실행 위치",of:at,shown:() => !own || at.project === project,done:() => "저장했습니다.",
                    run:send => send("environmentChoose",{...at,choice})});
                await load();
            }
            // Shows again what is saved.
            catch (error) { app.failed(error,{check:here(load)}); renew.clear(); draw(); }
        }
        return {root:row,draw() {
            row.hidden = own && !project;
            if (!list || row.hidden) return;
            const choice = now(), options: Option[] = list.environments.map(e => ({value:e.id,label:places[e.id] ?? e.title}));
            title.textContent = own ? "이 프로젝트 (" + (chosen()?.name ?? "") + ")" : "모든 프로젝트";
            if (own) options.unshift({value:"",label:"모든 프로젝트와 같게"});
            update(place,[options,choice],() => setOptions(place,options,choice?.environment ?? "","사용할 수 없음"));
            profileField.hidden = !choice || choice.environment === "local";
            update(picker,[list.profiles,choice],() => setProfiles(picker,list!.profiles.map(name => ({name})),choice?.profile ?? "default"));
        }};
    }
    const renew = new Map<HTMLElement,string>();
    /** Fills an element only if what it shows changed. An open list would close otherwise. */
    function update(element: HTMLElement, about: unknown, fill: () => void) {
        const next = JSON.stringify(about);
        if (renew.get(element) === next) return;
        renew.set(element,next);
        fill();
    }

    const running = () => state?.operation?.state === "running" ? state.operation : undefined;
    function drawStatus() {
        const work = running();
        if (state && projects.length) return status.show(state.container.state,work,Date.now());
        status.show({text:known && !projects.length ? "프로젝트 없음" : failure === undefined ? "확인하는 중입니다." : "확인하지 못했습니다."});
    }
    function draw() {
        if (disposed) return;
        const held = document.activeElement, now = state?.container, folders = chosen()?.checkouts ?? [];
        pickers.hidden = !projects.length;
        update(pickProject,[projects.map(p => [p.id,p.name]),project],() => setOptions(pickProject,projects.map(p => ({value:p.id,label:p.name})),project));
        folderField.hidden = folders.length < 2;
        update(pickCheckout,[folders,checkout],() => setOptions(pickCheckout,folders.map(c => ({value:c.id,label:c.path})),checkout ?? folders[0]?.id));
        if (list) update(pickProfile,[list.profiles,profile],() => setProfiles(pickProfile,list!.profiles.map(name => ({name})),profile ?? "default"));
        drawStatus();
        update(problem,[known,projects.length,identity(failure),state?.operation?.id,state?.operation?.state,now?.state,now?.reason],() => problem.replaceChildren(...problems()));
        const lines = state ? told(state) : [];
        update(facts,lines,() => facts.replaceChildren(...lines.map(([text,tone]) => h("li",{},dot(tone),h("span",{},text)))));
        update(notes,[state?.mise,folders.length > 1,!!state],() => notes.replaceChildren(...state ? further(state,folders.length > 1) : []));
        prepare.hidden = !(now?.state === "none" || now?.state === "stopped" && !now.outdated);
        keep.hidden = !(now?.state === "running" && !now.kept);
        stop.hidden = now?.state !== "running";
        replace.hidden = !now?.id;
        const work = running(), blocked = work ? "컨테이너 " + containerActions[work.action] + " 작업이 끝난 뒤 누를 수 있습니다." : "";
        for (const b of [prepare,keep,replace,stop]) setButton(b,{blocked});
        setButton(prepare,{label:now?.state === "stopped" ? "시작" : "준비"});
        apart.hidden = stop.hidden && replace.hidden;
        actions.hidden = [prepare,keep,apart].every(b => b.hidden);
        // The button that was pressed is gone. The status tells what happens next.
        if (held instanceof HTMLElement && actions.contains(held) && held.closest("[hidden]")) status.text.focus({preventScroll:true});
        choices.all.draw();
        choices.own.draw();
        drawLeft();
    }
    function problems(): HTMLElement[] {
        const found: HTMLElement[] = [], shown = failure === undefined ? undefined : explain(failure), operation = state?.operation, now = state?.container;
        if (known && !projects.length) found.push(h("p",{class:"ui-quiet"},"먼저 프로젝트를 추가하세요."));
        if (shown) found.push(notice(shown,{again:load,check:load}));
        if (operation && (operation.state === "failed" || operation.state === "unconfirmed")) {
            const about = explainCode(operation.code ?? "prepare-failed"), again = operation.code === "replace-needed" && now?.id;
            const ended = about.kind === "unsure" ? about : {...about,title:"지난 " + containerActions[operation.action] + " 작업을 끝내지 못했습니다"};
            const said = notice(ended,{check:load,...(again ? {next:{label:"교체 내용 확인",run:() => ask("replace")}} : {})});
            // What Docker or CCC said, for whoever wants to look for the cause.
            if (operation.message) said.append(details("자세히",[h("p",{class:"ui-quiet"},operation.message)]));
            found.push(said);
        }
        if (now?.state === "unavailable") found.push(notice(explainCode(now.reason?.startsWith("engine-") ? now.reason : "engine-unavailable"),{again:load}));
        if (now?.state === "unverified") found.push(notice({kind:"state",title:"컨테이너를 확인하지 못했습니다",
            text:"같은 이름의 컨테이너가 있지만 이 프로젝트의 것인지 확인하지 못했습니다. CCC는 이 컨테이너를 바꾸지 않습니다."}));
        return found;
    }
    function told({container:now,sessions,newSocket}: State): [text: string, tone: Tone][] {
        const found: [string,Tone][] = [];
        if (now.state === "running") found.push(["실행 중인 세션 " + sessions.length + "개",sessions.length ? "good" : "off"],
            [now.kept ? "세션이 모두 끝나도 계속 실행됩니다. 필요 없으면 직접 중지하세요." : "CCC 세션이 모두 끝나면 함께 중지됩니다.","off"]);
        if (now.outdated) found.push([now.state === "running" ? "더 새로운 이미지가 있습니다. 지금 세션은 계속 쓸 수 있습니다. 새 이미지는 교체해야 적용됩니다."
            : "이미지가 오래됐습니다. 시작하려면 교체하세요.","wait"]);
        if (now.socket) found.push(["Docker 소켓이 연결돼 있습니다. 안에서 이 컴퓨터의 Docker 전체를 제어할 수 있습니다.","wait"]);
        else if (now.id) found.push(["Docker 소켓은 연결돼 있지 않습니다.","off"]);
        if (newSocket) found.push(["CCC 서버가 CCC_DOCKER_SOCKET=1로 시작됐습니다. 새 컨테이너에는 Docker 소켓이 연결됩니다.","wait"]);
        return found;
    }
    function further({mise}: State, several: boolean): HTMLElement[] {
        const tools = mise ? [h("p",{class:"ui-quiet"},"도구 버전 파일 " + mise + "이 있습니다. 준비할 때 이 파일을 신뢰하거나 실행하지 않습니다."),
            details("이 파일의 도구를 쓰려면",[h("div",{class:"env-more"},
                h("p",{},"내용을 확인한 뒤 Shell 세션에서 mise trust와 mise install을 실행하세요. 웹의 Claude, Codex, Antigravity 세션은 신뢰하기 전에는 이 파일을 무시합니다."),
                h("p",{},"터미널에서 직접 실행한 ccc는 이 파일을 신뢰하고 도구를 설치합니다."))])]
            : [h("p",{class:"ui-quiet"},"mise.toml이 없습니다. 이미지에 있는 도구를 사용합니다.")];
        return several ? [...tools,details("컨테이너는 폴더 하나만 연결합니다",[h("div",{class:"env-more"},
            h("p",{},"컨테이너에는 만들 때 정한 폴더만 연결됩니다. 프로젝트의 여러 폴더를 한 세션에서 쓰려면 이 컴퓨터에서 직접 실행하거나, 그 폴더들이 바로 들어 있는 상위 폴더를 프로젝트에 연결하세요."),
            h("p",{},"원본 저장소와 작업 사본이 섞인 상위 폴더는 준비할 수 없습니다."))])] : tools;
    }
    function drawLeft() {
        update(remains,[left,identity(leftFailure)],() => {
            const held = remains.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
            const shown = leftFailure === undefined ? undefined : explain(leftFailure);
            remains.replaceChildren(...left.length || shown ? [section("연결이 끊긴 폴더의 컨테이너",[h("div",{class:"env-body"},
                shown && notice(shown,{again:loadLeft,check:loadLeft}),...left.map(leftRow))],
            {hint:"폴더의 연결을 해제했거나 폴더가 이동 또는 삭제됐지만 컨테이너는 계속 실행 중입니다."})] : []);
            if (held) (remains.querySelector<HTMLElement>(`[data-key="${CSS.escape(held)}"]`) ?? status.text).focus({preventScroll:true});
        });
    }
    function leftRow(item: Left) {
        const stopping = item.operation?.state === "running";
        const send = (consent: Consent) => app.change({about:named(item.path,item.profile) + " 컨테이너",done:() => "중지를 시작했습니다.",
            run:request => request("environmentStopLeft",{name:item.name,...consent})});
        const look = async () => {
            await loadLeft();
            return left.find(l => l.name === item.name);
        };
        return h("div",{class:"env-left"},h("span",{},item.path + (item.profile === "default" ? "" : " · " + item.profile)),
            stopping && h("span",{class:"ui-quiet"},"중지하는 중"),
            button("중지",() => void confirmEnd(nextQuestion(),"stop",named(item.path,item.profile),item,send,look,loadLeft),
                {data:{key:"left-" + item.name},blocked:stopping ? "이미 중지하는 중입니다." : ""}));
    }
    async function loadLeft() {
        try {
            const {containers} = await app.request<{containers: Left[]}>("environmentLeft");
            if (!visible || disposed) return;
            left = containers;
            leftFailure = undefined;
        } catch (error) {
            if (!visible || disposed) return;
            leftFailure = error;
        }
        drawLeft();
    }

    async function load(): Promise<void> {
        const mine = ++turn;
        clearTimeout(timer);
        const current = () => mine === turn && visible && !disposed;
        void loadLeft();
        try {
            const found = (await app.request<{projects: Project[]}>("projectList")).projects;
            if (!current()) return;
            projects = found;
            known = true;
            if (asked && !projects.some(p => p.id === asked)) question.end();
            if (!projects.some(p => p.id === project)) { project = projects[0]?.id; checkout = undefined; }
            const offered = await app.request<List>("environmentList",project ? {project} : {});
            if (!current()) return;
            list = offered;
            profile ??= offered.effective.environment === "docker" ? offered.effective.profile : "default";
            failure = undefined;
            draw();
            if (!project) return;
            const next = await app.request<State>("environmentState",target());
            if (!current()) return;
            state = next;
        } catch (error) {
            if (!current()) return;
            state = undefined;
            failure = error;
        }
        draw();
        if (running()) return poll();
        // After its last session a container stops within seconds, and nothing reports that.
        const ending = state?.container.state === "running" && !state.container.kept && !state.sessions.length;
        looks = ending ? looks + 1 : 0;
        if (ending && looks <= 6) timer = setTimeout(() => { if (!asking) void load(); },2000);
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
                if (state) state.operation = operation;
                drawStatus();
            } catch { if (mine !== turn || !visible || disposed) return; }
            poll();
        })(),1000);
    }

    /** Shows what ends and carries it out. If something changed meanwhile, the user sees that and decides again.
     *  After a lost answer nobody knows whether it happened, so nothing here repeats it. */
    async function confirmEnd(signal: AbortSignal, purpose: Ending, name: string, shown: Review, send: (consent: Consent) => Promise<unknown>,
        look: () => Promise<Review | undefined>, after: () => Promise<void>) {
        const box = h("div",{class:"env-review"}), check = here(after);
        const label = () => (shown.sessions.length ? "세션을 끝내고 " : "") + containerActions[purpose];
        let main: (state: {label: string}) => void = () => undefined;
        const show = () => { box.replaceChildren(...reviewed(purpose,shown)); main({label:label()}); };
        show();
        asking++;
        try {
            await form({signal,title:purpose === "stop" ? "컨테이너를 중지할까요?" : "컨테이너를 교체할까요?",action:label(),danger:true,
                body:[h("p",{},h("strong",{},name)),box],
                opened(set) { main = set; },
                failed(error) { const about = explain(error); return about && notice(about); },
                async submit() {
                    try { await send({container:shown.container.id,accepted:shown.sessions.map(s => s.key),requestId:crypto.randomUUID()}); }
                    catch (error) {
                        if (unsure(error)) return app.failed(error,{check});
                        const now = error instanceof RequestError && error.code === "changed" ? await look() : undefined;
                        if (now) { shown = now; show(); }
                        throw error;
                    }
                }});
        } finally { asking--; }
        if (!disposed && visible) await after();
    }
    async function ask(purpose: Ending, at = target()): Promise<void> {
        const look = () => app.request<Review>("environmentReview",{...at,purpose});
        // Docker can take a moment. The question must not open over another container or another page.
        const signal = nextQuestion(at.project);
        let shown: Review;
        try { shown = await look(); }
        catch (error) {
            if (!signal.aborted) app.failed(error,{again:here(() => ask(purpose,at),at),check:here(load,at)});
            return;
        }
        if (signal.aborted) return;
        const folders = chosen()?.checkouts ?? [], folder = folders.find(c => c.id === at.checkout) ?? folders[0];
        const place = [chosen()?.name,folders.length > 1 && folder?.path].filter(Boolean).join(" · ");
        const send = (consent: Consent) => app.change({about:named(place,at.profile) + " 컨테이너",
            done:() => (purpose === "stop" ? "중지" : "교체") + "를 시작했습니다.",
            run:request => request(purpose === "stop" ? "environmentStop" : "environmentReplace",{...at,...consent})});
        // Not awaited: the button that opened the question is not busy while the user reads.
        void confirmEnd(signal,purpose,named(place,at.profile),shown,send,look,load);
    }
    async function start() {
        const check = here(load), at = target(), folder = chosen()?.checkouts.find(c => c.id === at.checkout);
        const shown = () => JSON.stringify(target()) === JSON.stringify(at), about = named(folder?.path ?? "프로젝트 폴더",at.profile) + " 컨테이너 준비";
        try {
            await app.change({about,of:{project:at.project},shown,done:() => "시작했습니다.",
                run:send => send("environmentPrepare",{...at,requestId:crypto.randomUUID()})});
        }
        catch (error) { app.failed(error,{check}); }
        await load();
    }
    const unsubscribe = app.onEvents(["environment.changed","environment.chosen","session.started","session.ended","project.changed"],events => {
        // An open question keeps what the user is reading. The server compares again before it acts.
        if (!visible || asking) return;
        if (!events.length || events.some(e => !e.project || e.project === project)) void load();
        else if (events.some(e => e.type === "environment.changed" || e.type === "project.changed")) void loadLeft();
    });
    draw();
    return {
        setVisible(next) {
            if (next === visible) return;
            visible = next;
            question.setVisible(next);
            if (visible) void load(); else { turn++; clearTimeout(timer); }
        },
        setScope:turnTo,
        dispose() { disposed = true; question.dispose(); turn++; clearTimeout(timer); unsubscribe(); root.replaceChildren(); },
    };
};
