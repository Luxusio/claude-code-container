import "./panel.css";
import { profilePicker, setProfiles } from "../accounts/parts/profile";
import { questions } from "../accounts/parts/question";
import { RequestError, type App, type Panel, type PanelModule, type Scope, type ServerEvent } from "../app/contract";
import { explain } from "../app/errors";
import { createReading, type Reader } from "../app/reading";
import { button, details, dot, field, form, h, iconButton, notice, section, select, setButton, setOptions, type Option, type Tone } from "../ui";
import { containerActions, containerStates, containerStatus, type ContainerState, type ContainerWork } from "./parts/container";
import { repairable, repairLabel, repairs } from "./repair";
import { explainCode } from "./words";

/** What the user chose. Without `profile` nobody picked one. */
interface Choice { environment: string; profile?: string }
interface List {
    environments: {id: string; title: string; source: string; prepares: boolean}[]; profiles: string[];
    standard: Choice; project: Choice | null; effective: Required<Choice>;
}
interface Operation extends ContainerWork { id: string; state: "running" | "done" | "failed" | "unconfirmed"; code?: string; message?: string }
interface Container { state: ContainerState; reason?: string; id?: string; outdated?: boolean; socket?: boolean; kept?: boolean }
interface Affected { key: string; title?: string; tool?: string; from: "page" | "terminal"; conversation: "kept" | "lost" | "unknown" }
interface Review { container: Container; sessions: Affected[]; files?: {total: number; moved: boolean; groups: {path: string; count: number}[]} | null }
interface State extends Review { operation: Operation | null; mise: string | null; newSocket: boolean }
/** A container whose folder is no longer connected or gone. */
interface Left extends Review { name: string; path: string; profile: string; operation: Operation | null }
interface Project { id: string; name: string; loose?: true; checkouts: {id: string; path: string; state: string}[] }
interface Consent { container?: string; accepted: string[]; requestId: string }
type Ending = "stop" | "replace";

const places: Record<string,string> = {docker:"Docker 컨테이너",local:"이 컴퓨터"};
const tools: Record<string,string> = {shell:"Shell",claude:"Claude",codex:"Codex",agy:"Antigravity",antigravity:"Antigravity",opencode:"OpenCode",command:"명령"};
const conversations = {kept:"진행 중인 작업은 끊기고 대화 기록은 남습니다",lost:"다시 이어서 열 수 없습니다",unknown:"이어서 열 수 있는지 알 수 없습니다"};
const unsure = (error: unknown) => error instanceof RequestError && ["unsure","defect"].includes(error.kind);

const named = (place: string, profile = "default") => place + " · 프로필 " + profile;
/** What stopping or replacing ends. Names and paths come from outside and are only ever set as text. */
function reviewed(purpose: Ending, {sessions,files}: Review): HTMLElement[] {
    const lines = (items: string[]) => h("ul",{},...items.map(text => h("li",{},text)));
    const ends = sessions.map(s => [s.title ?? tools[s.tool ?? ""] ?? s.tool ?? "알 수 없는 세션",s.from === "page" ? "웹" : "터미널",
        conversations[s.conversation]].join(" · "));
    const about = purpose === "stop" ? [h("p",{},"컨테이너 안의 파일은 남습니다. 다시 시작하면 그대로 쓸 수 있습니다.")] : [
        ...(!files ? [notice({kind:"state",text:"사라질 임시 파일을 확인하지 못했습니다. 프로젝트 폴더와 프로필 밖에 둔 파일은 모두 사라집니다."})]
            : files.total ? [h("div",{},h("strong",{},"사라지는 임시 파일 " + files.total + "개"),
                lines(files.groups.map(g => g.path + " · " + g.count + "개")))]
                : files.moved ? [] : [h("p",{},"사라지는 임시 파일이 없습니다.")]),
        ...(files?.moved ? [h("p",{},"Antigravity 대화 기록과 작업 파일은 먼저 ~/.gemini/ccc-kept로 옮깁니다. "
            + "파일은 남지만 새 컨테이너에서 대화를 이어가거나 그대로 쓸 수는 없습니다. "
            + "세션의 홈 폴더(~)와 ~/.gemini에 있는 로그인과 숨김 파일, 옮기지 못한 파일은 컨테이너와 함께 사라집니다.")] : []),
        h("p",{},"프로젝트 폴더, 프로필, mise로 설치한 도구는 남습니다.")];
    return [ends.length ? h("div",{},h("strong",{},"끝나는 세션 " + ends.length + "개"),lines(ends)) : h("p",{},"실행 중인 CCC 세션이 없습니다."),
        ...about,h("p",{class:"ui-quiet"},"CCC가 이 프로젝트에 띄운 테스트 기기도 함께 중지됩니다.")];
}

function placeMeaning() {
    const text = h("p",{class:"ui-quiet"}), limits = details("CCC가 제한할 수 없는 것",[h("div",{class:"env-more"},h("ul",{},...["프로젝트 밖의 파일도 읽고 고칠 수 있습니다.",
        "이 컴퓨터의 로그인 정보, SSH 키, 다른 프로세스에 접근할 수 있습니다.","네트워크 접속과 CPU, 메모리 사용을 제한하지 않습니다.",
        "CCC 프로필로 로그인을 나눌 수 없습니다. 이 컴퓨터의 로그인을 사용합니다."].map(line => h("li",{},line))),
    h("p",{},"분리가 필요하면 Docker 컨테이너를 선택하세요. 거기서도 프로젝트 폴더와 SSH 키, 지원하는 도구의 로그인 폴더는 그대로 연결되고 네트워크는 열려 있습니다."))]);
    const root = h("div",{class:"env-body",hidden:true},text,limits);
    return {root,show(place?: string) {
        const said = place === "docker" ? "프로젝트마다 컨테이너를 따로 만들고, 세션은 그 안에서 실행됩니다."
            : place === "local" ? "컨테이너 없이 내 계정 권한으로 그대로 실행됩니다. CCC는 파일, 로그인 정보, 네트워크 접근을 제한하지 못합니다." : "";
        root.hidden = !said;
        limits.hidden = place !== "local";
        if (text.textContent !== said) text.textContent = said;
    }};
}

export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, first: Scope): Panel => {
    /** The pickers keep what they offer while something else is read. */
    let projects: Project[] = [], offered: List | undefined;
    /** `profile` is only what the user chose, or the one of a container whose notice led the user here. */
    let {project,checkout,profile} = first, looks = 0;
    const repair = repairs(app);
    const reading = createReading(app), load = async () => { await reading.refresh(); };
    /** Without a choice of the user it is the container that a new session of the project would use in Docker. */
    const usual = ({effective}: List) => effective.profile;
    function shownProfile() {
        const known = lists.value();
        return profile ?? (known && usual(known.list));
    }
    function target() {
        const shown = shownProfile();
        return {project,...(checkout ? {checkout} : {}),...(shown ? {profile:shown} : {})};
    }
    const chosen = () => projects.find(p => p.id === project);
    const question = questions();
    /** The project that the open question is about. None for a container that has no project any more. */
    let asked: string | undefined;
    const nextQuestion = (about?: string) => {
        asked = about;
        return question.next();
    };
    function turnTo(scope: Scope) {
        if (!scope.project) return;
        const sameFolder = scope.project === project && scope.checkout === checkout;
        // Without a profile it is about the container of new sessions, not about the one the user looked at before.
        const sameProfile = scope.profile ? scope.profile === shownProfile() : !profile;
        if (sameFolder && sameProfile) return;
        move(() => ({project,checkout,profile} = scope));
    }
    /** A message stays on screen when the user leaves. What it offers happens here. `at`: the container it is about. Without
     *  one nothing is turned: the profile on screen is not a choice of the user, and must not become one this way. */
    const here = (run: () => Promise<void>, at?: Scope) => () => {
        if (at) turnTo(at);
        app.open("environments",at);
        return run();
    };

    // Controls stay the same elements for the whole life of the panel, so an update never takes the focus or an open list away.
    const move = (change: () => void) => {
        question.end();
        change();
        reading.moved();
    };
    const showProject = (id?: string) => {
        if (id !== project) move(() => { project = id; checkout = undefined; profile = undefined; });
    };
    const pickProject = select([],{onchange:showProject});
    const pickCheckout = select([],{onchange:id => move(() => { checkout = id; })});
    const pickProfile = profilePicker([],{onchange:name => move(() => { profile = name; })});
    const status = containerStatus(), problem = h("div",{class:"ui-stack"}), wrong = h("div",{class:"ui-stack"});
    const facts = h("ul",{class:"env-facts"}), calm = h("ul",{class:"env-facts"}), notes = h("div",{class:"env-body"}), engine = h("div",{class:"ui-stack"}), nothing = h("div",{});
    const prepare = button("준비",() => start(),{kind:"main",data:{key:"prepare"}}), keep = button("세션이 끝나도 계속 실행",() => start(),{data:{key:"keep"}});
    const replace = button("교체",() => ask("replace"),{data:{key:"replace"}}), stop = button("중지",() => ask("stop"),{data:{key:"stop"}});
    const apart = h("span",{class:"env-actions env-apart"},replace,stop), actions = h("div",{class:"env-actions"},prepare,keep,apart);
    const remains = h("div",{}), choices = {all:choiceRow(false),own:choiceRow(true)};
    const folderField = field("폴더",pickCheckout).root, profileField = h("div",{class:"env-row"},field("컨테이너의 프로필",pickProfile).root);
    const pickers = h("div",{class:"env-row"},field("프로젝트",pickProject).root,folderField);
    pickProject.dataset.key = "project";
    pickCheckout.dataset.key = "checkout";
    pickProfile.dataset.key = "profile";
    /** What the chosen place means, in one sentence. The rest is for whoever asks. */
    const meaning = placeMeaning(), ownMeaning = placeMeaning();
    const more = details("자세히",[h("div",{class:"env-body"},calm,notes)]);
    const box = h("div",{class:"env-body env-container"},h("div",{class:"env-row env-state"},h("strong",{},"컨테이너"),status.root),profileField,problem,facts,actions,more);
    const view = h("div",{class:"environments"},
        section("새 세션을 실행할 곳",[h("div",{class:"env-body"},choices.all.root,meaning.root,engine)]),
        section("프로젝트별 설정",[h("div",{class:"env-body"},pickers,choices.own.root,ownMeaning.root,wrong,nothing,box)],
            {actions:[iconButton("refresh","새로 고침",load,{data:{key:"refresh"}})]}),
        remains);
    root.append(view);

    /** Where new sessions start, for all projects or for the chosen one. */
    function choiceRow(own: boolean) {
        const key = own ? "own-" : "standard-", now = () => own ? offered?.project : offered?.standard;
        const place = select([],{onchange:id => save(id ? {environment:id} : null)});
        const picker = profilePicker([],{onchange:name => save({environment:now()!.environment,profile:name || null})});
        place.dataset.key = key + "environment";
        picker.dataset.key = key + "profile";
        const placeField = field(own ? "이 프로젝트의 새 세션" : "모든 프로젝트",place).root, profileField = field("프로필",picker).root;
        const row = h("div",{class:"env-row"},placeField,profileField);
        /** A profile only if the user picked it here, and `null` to follow all projects again. CCC finds the one that applies otherwise. */
        async function save(choice: {environment: string; profile?: string | null} | null) {
            const at = own ? {project} : {}, about = project, check = here(() => {
                if (own) showProject(about);
                return load();
            });
            try {
                await app.change({about:"새 세션의 실행 위치",of:at,shown:() => !own || at.project === project,done:() => "저장했습니다.",
                    run:send => lists.during(() => send("environmentChoose",{...at,choice}))});
            }
            catch (error) {
                app.failed(error,{check});
                // Shows again what is saved.
                renew.clear();
                draw();
            }
        }
        return {root:row,draw() {
            const list = offered;
            // The choice of another project is not known until it was read.
            row.hidden = !list || own && !(project && lists.value());
            if (!list || row.hidden) return;
            const choice = now(), options: Option[] = list.environments.map(e => ({value:e.id,label:places[e.id] ?? e.title}));
            if (own) options.unshift({value:"",label:"모든 프로젝트와 같게"});
            update(place,[options,choice],() => setOptions(place,options,choice?.environment ?? "","사용할 수 없음"));
            // With one profile there is nothing to choose.
            profileField.hidden = !choice || choice.environment === "local" || only(list,choice.profile);
            const profiles = list.profiles.map(name => ({name})), all = list.standard.profile ?? "default";
            // Its own entry for a profile that nobody picked: picking the one that applies now is a choice too, and stays when all projects change.
            const open = own ? "모든 프로젝트와 같게 (" + all + (list.profiles.includes(all) ? "" : ", 사용할 수 없음") + ")" : undefined;
            update(picker,[profiles,choice,open],() => setProfiles(picker,profiles,choice?.profile ?? (own ? "" : all),open));
        }};
    }
    const only = (list: List, profile = "default") => list.profiles.length < 2 && list.profiles.includes(profile);
    const renew = new Map<HTMLElement,string>();
    /** Fills an element only if what it shows changed. An open list would close otherwise. */
    function update(element: HTMLElement, about: unknown, fill: () => void) {
        const next = JSON.stringify(about);
        if (renew.get(element) === next) return;
        renew.set(element,next);
        fill();
    }

    const running = () => {
        const operation = states.value()?.operation;
        return operation?.state === "running" ? operation : undefined;
    };
    function drawStatus() {
        const state = states.value(), nobody = lists.value() && !projects.length;
        const latest = progress.value()?.operation;
        if (state) return status.show(state.container.state,latest?.state === "running" ? latest : running(),Date.now());
        const failed = (states.failure() ?? lists.failure()) !== undefined;
        status.show({text:nobody ? "프로젝트 없음" : failed ? "확인하지 못했습니다." : "확인하는 중입니다."});
    }
    function draw() {
        const state = states.value(), held = document.activeElement, now = state?.container, folders = chosen()?.checkouts ?? [];
        pickers.hidden = !projects.length;
        update(pickProject,[projects.map(p => [p.id,p.name]),project],() => setOptions(pickProject,projects.map(p => ({value:p.id,label:p.name})),project));
        folderField.hidden = folders.length < 2;
        update(pickCheckout,[folders,checkout],() => setOptions(pickCheckout,folders.map(c => ({value:c.id,label:c.path})),checkout ?? folders[0]?.id));
        const profiles = (offered?.profiles ?? []).map(name => ({name})), shown = shownProfile() ?? "default";
        if (offered) update(pickProfile,[profiles,shown],() => setProfiles(pickProfile,profiles,shown));
        profileField.hidden = !offered || only(offered,shown);
        drawStatus();
        const all = offered?.standard.environment, here = offered?.effective.environment, trouble = now?.state === "unavailable";
        meaning.show(all);
        ownMeaning.show(here === all ? undefined : here);
        // Docker is missing for every project, and only whoever wants to use it has to know.
        const engineCode = trouble && (all === "docker" || here === "docker" || profile !== undefined) ? now.reason?.startsWith("engine-") ? now.reason : "engine-unavailable" : undefined;
        update(engine,[engineCode,project],() => engine.replaceChildren(...engineCode && project ? [notice(explainCode(engineCode),
            {again:load,...(repairable(engineCode) ? {next:{label:repairLabel,run:() => repair(project!)}} : {})})] : []));
        const {id,state:step} = state?.operation ?? {};
        update(problem,[!!lists.value(),projects.length,id,step,now?.state,now?.reason],() => problem.replaceChildren(...problems()));
        update(nothing,!!lists.value() && !projects.length,() => nothing.replaceChildren(...lists.value() && !projects.length ? [h("p",{class:"ui-quiet"},"먼저 프로젝트를 추가하세요.")] : []));
        box.hidden = !projects.length || !step && (trouble || here === "local" && now?.state === "none" && profile === undefined);
        const lines = state ? told(state) : [];
        for (const [list,own] of [[facts,lines.filter(l => !l[2])],[calm,lines.filter(l => l[2])]] as const)
            update(list,own,() => list.replaceChildren(...own.map(([text,tone]) => h("li",{},dot(tone),h("span",{},text)))));
        more.hidden = !state || trouble;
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
    }
    function problems(): HTMLElement[] {
        const found: HTMLElement[] = [], state = states.value(), operation = state?.operation, now = state?.container;
        if (operation && (operation.state === "failed" || operation.state === "unconfirmed")) {
            const about = explainCode(operation.code ?? "prepare-failed"), again = operation.code === "replace-needed" && now?.id;
            const ended = about.kind === "unsure" ? about : {...about,title:"지난 " + containerActions[operation.action] + " 작업을 끝내지 못했습니다"};
            const said = notice(ended,{check:load,...(again ? {next:{label:"교체 내용 확인",run:() => ask("replace")}} : {})});
            // What Docker or CCC said, for whoever wants to look for the cause.
            if (operation.message) said.append(details("자세히",[h("p",{class:"ui-quiet"},operation.message)]));
            found.push(said);
        }
        if (now?.state === "unverified") found.push(notice({kind:"state",title:"컨테이너를 확인하지 못했습니다",
            text:"같은 이름의 컨테이너가 있지만 이 프로젝트의 것인지 확인하지 못했습니다. CCC는 이 컨테이너를 바꾸지 않습니다."}));
        return found;
    }
    function told({container:now,sessions,newSocket}: State): [text: string, tone: Tone, calm?: true][] {
        const found: [string,Tone,true?][] = [];
        const after = now.kept === undefined ? "세션이 모두 끝난 뒤에도 계속 실행될지 확인하지 못했습니다."
            : now.kept ? "세션이 모두 끝나도 계속 실행됩니다. 필요 없으면 직접 중지하세요." : "CCC 세션이 모두 끝나면 함께 중지됩니다.";
        if (now.state === "running") found.push(["실행 중인 세션 " + sessions.length + "개",sessions.length ? "good" : "off"],[after,"off"]);
        if (now.outdated) found.push([now.state === "running" ? "더 새로운 이미지가 있습니다. 지금 세션은 계속 쓸 수 있습니다. 새 이미지는 교체해야 적용됩니다."
            : "이미지가 오래됐습니다. 시작하려면 교체하세요.","wait"]);
        if (now.socket) found.push(["Docker 소켓이 연결돼 있습니다. 안에서 이 컴퓨터의 Docker 전체를 제어할 수 있습니다."
            + (newSocket ? "" : " 새 세션을 시작하려면 교체하세요."),"wait"]);
        else if (now.id) found.push(["Docker 소켓은 연결돼 있지 않습니다.","off",true]);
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
    function drawLeft(left: Left[]) {
        update(remains,left,() => {
            const held = remains.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
            remains.replaceChildren(...left.length ? [section("연결이 끊긴 폴더의 컨테이너",[h("div",{class:"env-body"},...left.map(leftRow))],
            {hint:"폴더의 연결을 해제했거나 폴더가 이동 또는 삭제됐지만 컨테이너는 계속 실행 중이거나 실행 중일 수 있습니다."})] : []);
            if (held) (remains.querySelector<HTMLElement>(`[data-key="${CSS.escape(held)}"]`) ?? status.text).focus({preventScroll:true});
        });
    }
    function leftRow(item: Left) {
        const stopping = item.operation?.state === "running";
        const send = (consent: Consent) => app.change({about:named(item.path,item.profile) + " 컨테이너",done:() => "중지를 시작했습니다.",
            run:request => request("environmentStopLeft",{name:item.name,...consent})});
        const look = async () => {
            await remaining.refresh();
            return remaining.value()?.find(l => l.name === item.name && l.container.state === "running");
        };
        const {state} = item.container, isKnown = state === "running";
        const stop = () => button("중지",() => void confirmEnd(nextQuestion(),"stop",named(item.path,item.profile),item,send,look,remaining),
            {data:{key:"left-" + item.name},blocked:stopping ? "이미 중지하는 중입니다." : ""});
        const again = () => button("다시 확인",() => remaining.refresh(),{data:{key:"left-" + item.name}});
        return h("div",{class:"env-left"},h("span",{},item.path + (item.profile === "default" ? "" : " · " + item.profile)),
            stopping && h("span",{class:"ui-quiet"},"중지하는 중"),
            !isKnown && !stopping && h("span",{class:"ui-quiet"},containerStates[state][0] + " · 아직 실행 중일 수 있습니다"),
            isKnown || stopping ? stop() : again());
    }
    const own = (event: ServerEvent) => !event.project || event.project === project;
    const lists: Reader<{projects: Project[]; project?: string; list: List}> = reading.reader({of:() => project ?? "",place:wrong,waiting:"",
        events:["environment.chosen","project.changed"],about:own,
        async read(wanted,signal) {
            // The folder of a session without a project is listed only if the user came from there.
            const projects = (await app.request<{projects: Project[]}>("projectList",{},signal)).projects.filter(p => !p.loose || p.id === wanted);
            const chosen = projects.find(p => p.id === wanted) ?? projects[0];
            return {projects,project:chosen?.id,list:await app.request<List>("environmentList",chosen ? {project:chosen.id} : {},signal)};
        },
        draw(now) {
            if (now) {
                const turned = project !== now.project, moved = !profile && offered && usual(offered) !== usual(now.list);
                // It was about a container that is not shown any more. One without a project stays.
                if (asked && (turned || moved)) question.end();
                if (turned) {
                    project = now.project;
                    checkout = profile = undefined;
                }
                projects = now.projects;
                offered = now.list;
            }
            draw();
        }});
    const states: Reader<State> = reading.reader({of:() => lists.value() && project ? target() : undefined,place:wrong,waiting:"",
        events:["environment.changed","session.started","session.ended","project.changed"],about:own,
        read:(at,signal) => app.request<State>("environmentState",at,signal),
        draw:() => draw(),
        // After its last session a container stops within seconds, and nothing reports that.
        every() {
            const state = states.value(), ending = !running() && state?.container.state === "running" && !state.container.kept && !state.sessions.length;
            looks = ending ? looks + 1 : 0;
            return ending && looks <= 6 ? 2000 : undefined;
        }});
    /** Reads only the saved progress. Docker is asked again when the operation ends. */
    const progress = reading.reader({of:() => running() && {...target(),id:running()!.id},place:wrong,waiting:"",every:1000,
        async read({id:_id,...at},signal) {
            const {operation} = await app.request<{operation: Operation | null}>("environmentOperation",at,signal);
            return {operation,at:Date.now()};
        },
        draw(now) {
            if (now && now.operation?.state !== "running") void states.refresh(); else drawStatus();
        }});
    const remaining = reading.reader({of:() => "all",place:wrong,waiting:"",events:["environment.changed","project.changed"],
        read:async (_all,signal) => (await app.request<{containers: Left[]}>("environmentLeft",{},signal)).containers,
        draw:(left = []) => drawLeft(left)});

    /** Shows what ends and carries it out. If something changed meanwhile, the user sees that and decides again.
     *  After a lost answer nobody knows whether it happened, so nothing here repeats it. */
    async function confirmEnd(signal: AbortSignal, purpose: Ending, name: string, shown: Review, send: (consent: Consent) => Promise<unknown>,
        look: () => Promise<Review | undefined>, reader: Reader<unknown>, at?: Scope) {
        const box = h("div",{class:"env-review"}), check = here(async () => { await reader.refresh(); },at);
        const label = () => (shown.sessions.length ? "세션을 끝내고 " : "") + containerActions[purpose];
        let main: (state: {label: string}) => void = () => undefined;
        const show = () => { box.replaceChildren(...reviewed(purpose,shown)); main({label:label()}); };
        show();
        // What the user is reading stays. The server compares again before it acts.
        const title = purpose === "stop" ? "컨테이너를 중지할까요?" : "컨테이너를 교체할까요?";
        await reader.during(() => form({signal,title,action:label(),danger:true,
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
            }}));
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
        void confirmEnd(signal,purpose,named(place,at.profile),shown,send,look,states,at);
    }
    async function start() {
        const at = target(), check = here(load,at), folder = chosen()?.checkouts.find(c => c.id === at.checkout);
        const shown = () => JSON.stringify(target()) === JSON.stringify(at), about = named(folder?.path ?? "프로젝트 폴더",at.profile) + " 컨테이너 준비";
        try {
            await app.change({about,of:{project:at.project},shown,done:() => "시작했습니다.",
                run:send => states.during(() => send("environmentPrepare",{...at,requestId:crypto.randomUUID()}))});
        }
        catch (error) { app.failed(error,{check}); }
    }
    return reading.panel({
        setVisible:question.setVisible,
        setScope:turnTo,
        dispose() {
            question.dispose();
            root.replaceChildren();
        },
    });
};
