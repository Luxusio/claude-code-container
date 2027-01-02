import "./panel.css";
import { profilePicker, setProfiles } from "../accounts/parts/profile";
import { questions } from "../accounts/parts/question";
import type { Answers } from "../app/answers";
import type { Project } from "../app/store";
import { createIntents } from "../app/change";
import { RequestError, type App, type Panel, type PanelModule, type Scope, type ServerEvent } from "../app/contract";
import { explain } from "../app/errors";
import { keepScope } from "../app/last";
import { folderName } from "../app/dom";
import { createReading, type Reader } from "../app/reading";
import { button, closeSelect, details, dot, field, form, h, iconButton, notice, restFocus, section, select, setButton, setOptions, toggle, type Option, type Select, type Tone } from "../ui";
import { pressing } from "../ui/organisms/late";
import { containerActions, containerStates, containerStatus, type ContainerWork } from "./parts/container";
import { confirmEnd, named, type Consent, type Container, type Ending, type Review } from "./end";
import { repairable, repairLabel, repairs } from "./repair";
import { explainCode, whyFailed } from "./words";

/** What the user chose. Without `profile` nobody picked one. */
type List = Answers["environmentList"];
interface Operation extends ContainerWork { id: string; state: "running" | "done" | "failed" | "unconfirmed"; code?: string; message?: string }
interface State extends Review { operation: Operation | null; mise: string | null; /** What a new container gets. */ newSocket: boolean; /** The server was started with it, for all folders. */ socketAlways: boolean; /** Folders of the computer that the user opened for it. */ folders?: {path: string; readonly?: true; /** Taken back, but a container may still have it. */ leaving?: true}[] }
/** A container whose folder is no longer connected or gone. */
interface Left extends Review { name: string; path: string; profile: string; operation: Operation | null }

const places: Record<string,string> = {docker:"Docker 컨테이너",local:"이 컴퓨터"};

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
    const reading = createReading(app), load = async () => { await reading.refresh(); };
    /** Without a choice of the user it is the container that a new session of the project would use in Docker. */
    const usual = ({effective,profiles}: List) => effective.environment === "local" && !profiles.includes(effective.profile)
        ? profiles.includes("default") ? "default" : profiles[0] ?? "default"
        : effective.profile;
    const chosen = () => projects.find(p => p.id === project);
    const checkoutOf = (proj: string | undefined = project, co: string | undefined = checkout) =>
        co ?? projects.find(p => p.id === proj)?.checkouts[0]?.id;
    function shownProfile() {
        const known = lists.value();
        return profile ?? (known && usual(known.list));
    }
    function target() {
        const shown = shownProfile();
        return {project,...(checkout ? {checkout} : {}),...(shown ? {profile:shown} : {})};
    }
    const canonical = (at: Scope = target()): Scope => {
        const co = checkoutOf(at.project,at.checkout);
        return {project:at.project,...(co ? {checkout:co} : {}),...(at.profile ? {profile:at.profile} : {})};
    };
    const canonicalKey = (at: Scope = target()) => JSON.stringify(canonical(at));
    const socketKey = (at: Scope = target()) => {
        const co = checkoutOf(at.project,at.checkout);
        return JSON.stringify({project:at.project,...(co ? {checkout:co} : {})});
    };
    /** Whether the panel still shows this container. The page only knows what it was opened with, and not what was chosen here. */
    const shows = (at: Scope) => canonicalKey() === canonicalKey(at);
    const question = questions();
    /** The project that the open question is about. None for a container that has no project any more. */
    let asked: string | undefined, askedLeft: string | undefined, askedEnd: Ending | undefined, visible = false, inFront = false, disposed = false;
    const onVisibility = () => { if (!document.hidden && !visible) inFront = false; };
    document.addEventListener("visibilitychange",onVisibility);
    const onScreen = () => !disposed && inFront;
    const repair = repairs(app,at => onScreen() && project === at.project && checkoutOf() === checkoutOf(at.project,at.checkout),() => { if (!disposed) draw(); });
    const syncScope = () => {
        if (!visible) return;
        keepScope({...(project ? {project} : {}),...(checkout ? {checkout} : {}),...(profile ? {profile} : {})},false);
    };
    const endQuestion = () => {
        asked = askedLeft = askedEnd = undefined;
        question.end();
    };
    const nextQuestion = (about?: string, left?: string, end?: Ending) => {
        asked = about;
        askedLeft = left;
        askedEnd = end;
        return question.next();
    };
    function turnTo(scope: Scope) {
        if (!scope.project) return;
        const sameFolder = scope.project === project && checkoutOf(scope.project,scope.checkout) === checkoutOf();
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
    const socketBusy = new Set<string>(), folderBusy = new Set<string>();
    const actionBusy = new Map<string,Set<symbol>>();
    function trackBusy(at: Scope, kind: "prepare" | "keep" | "replace" | "stop") {
        const key = JSON.stringify([canonical(at),kind]), token = Symbol();
        let set = actionBusy.get(key);
        if (!set) actionBusy.set(key,set = new Set());
        set.add(token);
        return () => {
            if (!set!.delete(token)) return;
            if (!set!.size) actionBusy.delete(key);
        };
    }
    let endingRefresh: {key: string; token: symbol} | undefined;
    let leaveSocket = () => undefined as void;
    const resetSocket = () => { const leave = leaveSocket; leaveSocket = () => undefined; leave(); };
    const selects: Select[] = [];
    const closeSelects = () => { for (const s of selects) closeSelect(s); };
    const move = (change: () => void) => {
        const active = document.activeElement;
        const focusedSelect = selects.find(s => (s.popoverTargetElement as HTMLElement | null)?.contains(active));
        due = false;
        closeSelects();
        if (focusedSelect && visible) focusedSelect.focus({preventScroll:true});
        endQuestion();
        resetSocket();
        change();
        looks = 0;
        endingRefresh = undefined;
        reading.moved();
        steady(drawAll);
        if (leftDue && !isHeld()) { leftDue = false; drawLeft(remaining.value() ?? []); }
    };
    const showProject = (id?: string) => {
        if (id && !projects.some(p => p.id === id)) {
            renew.delete(pickProject);
            if (pickProject.getAttribute("aria-expanded") === "true") due = true;
            else draw();
            return;
        }
        if (id !== project) { move(() => { project = id; checkout = undefined; profile = undefined; }); syncScope(); }
    };
    const pickProject = select([],{onchange:showProject,onclose:flushDue});
    const pickCheckout = select([],{onchange:id => {
        if (!chosen()?.checkouts.some(c => c.id === id)) {
            renew.delete(pickCheckout);
            if (pickCheckout.getAttribute("aria-expanded") === "true") due = true;
            else draw();
            return;
        }
        move(() => { checkout = id; }); syncScope();
    },onclose:flushDue});
    const pickProfile = profilePicker([],{onchange:name => {
        if (!offered?.profiles.includes(name)) {
            renew.delete(pickProfile);
            if (pickProfile.getAttribute("aria-expanded") === "true") due = true;
            else draw();
            return;
        }
        move(() => { profile = name; }); syncScope();
    },onclose:flushDue});
    selects.push(pickProject,pickCheckout,pickProfile);
    const status = containerStatus(), problem = h("div",{class:"ui-stack"}), wrong = h("div",{class:"ui-stack"});
    const facts = h("ul",{class:"env-facts"}), calm = h("ul",{class:"env-facts"}), notes = h("div",{class:"env-body"}), engine = h("div",{class:"ui-stack"}), nothing = h("div",{});
    const prepare = button("준비",() => void start("prepare"),{kind:"main",data:{key:"prepare"}}), keep = button("세션이 끝나도 계속 실행",() => void start("keep"),{data:{key:"keep"}});
    const replace = button("교체",() => void ask("replace"),{data:{key:"replace"}}), stop = button("중지",() => void ask("stop"),{data:{key:"stop"}});
    const apart = h("span",{class:"env-actions env-apart"},replace,stop), actions = h("div",{class:"env-actions"},prepare,keep,apart);
    const remains = h("div",{}), choices = {all:choiceRow(false),own:choiceRow(true)};
    const folderField = field("폴더",pickCheckout).root, profileField = h("div",{class:"env-row"},field("컨테이너의 프로필",pickProfile).root);
    const pickers = h("div",{class:"env-row"},field("프로젝트",pickProject).root,folderField);
    pickProject.dataset.key = "project";
    pickCheckout.dataset.key = "checkout";
    pickProfile.dataset.key = "profile";
    /** What the chosen place means, in one sentence. The rest is for whoever asks. */
    const meaning = placeMeaning(), ownMeaning = placeMeaning();
    /** A container is made with this access or without it. Whoever turns it on is told first what it means. */
    const docker = toggle("컨테이너에서 Docker 사용",{onchange:allowSocket}), access = h("div",{class:"env-access"},docker,
        h("small",{class:"ui-quiet"},"켜면 컨테이너 안의 AI와 프로그램이 이 컴퓨터의 Docker를 쓸 수 있고, Docker를 거쳐 모든 파일에 닿을 수 있습니다."));
    const opened = h("div",{class:"env-opened"});
    function openedFolder({path,readonly,leaving}: NonNullable<State["folders"]>[number], stopBlocked: string, stopBusy: boolean) {
        const raw = target(), at = canonical(raw), folderKey = socketKey(at), scopeKey = JSON.stringify(raw), busyKey = JSON.stringify([folderKey,path]), name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
        const closeFolder = async () => {
            if (folderBusy.has(busyKey)) return;
            folderBusy.add(busyKey);
            draw();
            try { await app.change({about:name + " 폴더 거두기",of:at,shown:() => onScreen() && socketKey() === folderKey,done:() => "폴더를 거뒀습니다.",run:request => request("environmentFolderClose",{...at,path})}); }
            catch (error) { app.failed(error,{check:here(load,at)}); }
            finally {
                try { if (!disposed && socketKey() === folderKey) await load(); }
                finally {
                    folderBusy.delete(busyKey);
                    if (!disposed) draw();
                }
            }
        };
        return h("div",{class:"env-left"},h("span",{},path),leaving ? h("span",{class:"ui-quiet"},"컨테이너에서 아직 쓰고 있을 수 있습니다. 컨테이너를 중지하면 끝납니다.") : !!readonly && h("span",{class:"ui-quiet"},"읽기만"),button(leaving ? "다시 거두기" : "거두기",() => { void closeFolder(); },{busy:folderBusy.has(busyKey),data:{key:"folder-" + scopeKey + "-" + path}}),!!leaving && states.value()?.container.state === "running" && button("컨테이너 중지",() => void ask("stop",at),{blocked:stopBlocked,busy:stopBusy,data:{key:"folder-stop-" + scopeKey + "-" + path}}));
    }
    async function allowSocket(allowed: boolean) {
        const at = canonical(), atKey = socketKey(at), send = async (signal?: AbortSignal) => {
            await app.change({about:"컨테이너의 Docker 사용",of:at,shown:() => !signal?.aborted && onScreen() && socketKey() === atKey,done:() => allowed ? "Docker 사용을 켰습니다." : "Docker 사용을 껐습니다.",
                run:request => request("environmentSocket",{...at,allowed})});
            if (!disposed && socketKey() === atKey) {
                const current = states.value();
                if (current) states.know({...current,newSocket:allowed});
            }
        };
        try {
            if (!allowed) {
                socketBusy.add(atKey);
                let left = false, release: (() => void) | undefined;
                const leftEarly = new Promise<void>(resolve => {
                    release = () => { left = true; resolve(); };
                    leaveSocket = release;
                });
                const done = (async () => {
                    let ok = false;
                    try { await send(); ok = true; }
                    catch (error) { app.failed(error,{check:here(load,at)}); }
                    finally {
                        try {
                            if (!disposed && socketKey() === atKey) await states.refresh();
                        } finally {
                            socketBusy.delete(atKey);
                            if (!disposed) draw();
                        }
                    }
                    return ok;
                })();
                const ok = await Promise.race([done,leftEarly.then(() => undefined)]);
                if (leaveSocket === release) leaveSocket = () => undefined;
                if (!left && ok === false && socketKey() === atKey) return false;
                return;
            }
            const signal = nextQuestion(project);
            const agreed = await form({signal,title:"컨테이너에서 Docker를 쓰게 할까요?",about:"",action:"켜기",danger:true,
                body:[h("p",{},"컨테이너 안의 AI와 프로그램이 이 컴퓨터의 Docker 전체를 제어할 수 있습니다. 그러면 프로젝트 밖의 파일도 허락 없이 읽고 고칠 수 있습니다."),
                    h("p",{},"믿을 수 있는 프로젝트에서 docker 명령이 꼭 필요할 때만 켜세요."),
                    h("p",{class:"ui-quiet"},"새로 만드는 컨테이너부터 적용됩니다. 이미 있는 컨테이너는 교체해야 합니다.")],
                failed(error) { const about = explain(error); return about && notice(about); },submit:() => send(signal)});
            recoverDialogFocus();
            const refreshSocket = async (markBusy: boolean) => {
                if (disposed || socketKey() !== atKey) return false;
                if (markBusy) socketBusy.add(atKey);
                let left = false, release: (() => void) | undefined;
                const leftEarly = new Promise<void>(resolve => {
                    release = () => { left = true; resolve(); };
                    leaveSocket = release;
                });
                const done = states.refresh().catch(() => false).finally(() => {
                    if (markBusy) socketBusy.delete(atKey);
                    if (!disposed) draw();
                });
                await Promise.race([done,leftEarly]);
                if (leaveSocket === release) leaveSocket = () => undefined;
                return !left && socketKey() === atKey;
            };
            if (!agreed) {
                if (signal.aborted || socketKey() !== atKey) return;
                return await refreshSocket(false) ? false : undefined;
            }
            await refreshSocket(true);
        } finally {
            setTimeout(() => { if (!disposed) draw(); });
        }
    }
    const more = details("자세히",[h("div",{class:"env-body"},calm,notes)]);
    const box = h("div",{class:"env-body env-container"},h("div",{class:"env-row env-state"},h("strong",{},"컨테이너"),status.root),profileField,problem,facts,access,opened,actions,more);
    const view = h("div",{class:"environments"},
        section("실행 위치",[h("div",{class:"env-body"},choices.all.root,meaning.root,engine)]),
        section("프로젝트별 설정",[h("div",{class:"env-body"},pickers,choices.own.root,ownMeaning.root,wrong,nothing,box)],
            {actions:[iconButton("refresh","새로 고침",load,{data:{key:"refresh"}})]}),
        remains);
    root.append(view);

    /** Where new sessions start, for all projects or for the chosen one. */
    function choiceRow(own: boolean) {
        const key = own ? "own-" : "standard-", now = () => own ? offered?.project : offered?.standard;
        const place = select([],{onchange:id => {
            const valid = !!offered && (!own || Boolean(project && lists.value()))
                && (id === "" ? own : offered.environments.some(e => e.id === id));
            if (!valid) {
                renew.delete(place);
                if (place.getAttribute("aria-expanded") === "true") due = true;
                else draw();
                return;
            }
            return save(id ? {environment:id} : null);
        },onclose:flushDue});
        const picker = profilePicker([],{onchange:name => {
            const current = now();
            const valid = !!offered && !!current && current.environment !== "local"
                && (!own || Boolean(project && lists.value()))
                && (name === "" ? own : offered.profiles.includes(name));
            if (!valid) {
                renew.delete(picker);
                if (picker.getAttribute("aria-expanded") === "true") due = true;
                else draw();
                return;
            }
            return save({environment:current.environment,profile:name || null});
        },onclose:flushDue});
        place.dataset.key = key + "environment";
        picker.dataset.key = key + "profile";
        selects.push(place,picker);
        const placeField = field(own ? "이 프로젝트의 새 세션" : "모든 프로젝트",place).root, profileField = field("프로필",picker).root;
        const row = h("div",{class:"env-row"},placeField,profileField);
        /** A profile only if the user picked it here, and `null` to follow all projects again. CCC finds the one that applies otherwise. */
        async function save(choice: {environment: string; profile?: string | null} | null) {
            const at = own ? {project} : {}, about = project, check = here(() => {
                if (own) showProject(about);
                return load();
            });
            try {
                await app.change({about:"새 세션의 실행 위치",of:at,shown:() => onScreen() && (!own || at.project === project),done:() => "저장했습니다.",
                    run:send => lists.during(() => send("environmentChoose",{...at,choice}))});
            }
            catch (error) {
                app.failed(error,{check});
                // Shows again what is saved.
                if (!disposed) {
                    renew.delete(place);
                    renew.delete(picker);
                    draw();
                }
            }
        }
        return {root:row,draw() {
            const list = offered;
            // The choice of another project is not known until it was read.
            const hideRow = !list || own && !(project && lists.value());
            if (hideRow && (place.getAttribute("aria-expanded") === "true" || picker.getAttribute("aria-expanded") === "true")) { due = true; return; }
            row.hidden = hideRow;
            if (!list || row.hidden) return;
            const choice = now(), options: Option[] = list.environments.map(e => ({value:e.id,label:places[e.id] ?? e.title}));
            if (own) options.unshift({value:"",label:"모든 프로젝트와 같게"});
            update(place,[options,choice],() => setOptions(place,options,choice?.environment ?? "","사용할 수 없음"));
            const profiles = list.profiles.map(name => ({name})), all = list.standard.profile ?? "default";
            // With one profile there is nothing to choose.
            if (picker.getAttribute("aria-expanded") === "true") due = true;
            else profileField.hidden = !choice || choice.environment === "local" || only(list,own ? choice.profile ?? all : choice.profile);
            // Its own entry for a profile that nobody picked: picking the one that applies now is a choice too, and stays when all projects change.
            const open = own ? "모든 프로젝트와 같게 (" + all + (list.profiles.includes(all) ? "" : ", 사용할 수 없음") + ")" : undefined;
            update(picker,[profiles,choice,open],() => setProfiles(picker,profiles,choice?.profile ?? (own ? "" : all),open));
        }};
    }
    /** When the control in use goes, the status says what happens next. Without it the heading above everything is left. */
    function steady(drawing: () => void) {
        const isInside = view.contains(document.activeElement);
        drawing();
        const at = document.activeElement;
        if (isInside && (!at || !view.contains(at) || at.closest("[hidden]"))) restFocus(box.hidden ? view.querySelector("h3")! : status.text);
    }
    function recoverDialogFocus() {
        if (disposed || !visible || document.querySelector("dialog[open]")) return;
        const at = document.activeElement;
        if (!at || at === document.body || at === document.documentElement) restFocus(box.hidden ? view.querySelector("h3")! : status.text);
    }
    const only = (list: List, profile = "default") => list.profiles.length < 2 && list.profiles.includes(profile);
    const preparing = createIntents(), renew = new Map<HTMLElement,string>();
    /** Fills an element only if what it shows changed. An open list would close otherwise. */
    function update(element: HTMLElement, about: unknown, fill: () => void) {
        const next = JSON.stringify(about);
        if (renew.get(element) === next) return;
        if (element.getAttribute("aria-expanded") === "true") { due = true; return; }
        renew.set(element,next);
        const held = element.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined, key = held?.dataset.key;
        fill();
        if (key !== undefined && !held!.isConnected) element.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus({preventScroll:true});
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
    /** A button that is held down would never get its click if it were drawn anew meanwhile. */
    let due = false, leftDue = false;
    function flushDue() {
        if (disposed || (!due && !leftDue) || isHeld()) return;
        const main = due, left = leftDue;
        due = leftDue = false;
        if (main) draw();
        if (left) drawLeft(remaining.value() ?? []);
    }
    const isHeld = pressing(view,flushDue);
    function draw() { if (isHeld()) due = true; else steady(drawAll); }
    function drawAll() {
        const state = states.value(), now = state?.container, folders = chosen()?.checkouts ?? [];
        if (pickProject.getAttribute("aria-expanded") === "true" || pickCheckout.getAttribute("aria-expanded") === "true") due = true;
        else pickers.hidden = !projects.length;
        update(pickProject,[projects.map(p => [p.id,p.name]),project],() => setOptions(pickProject,projects.map(p => ({value:p.id,label:p.name})),project));
        if (pickCheckout.getAttribute("aria-expanded") === "true") due = true;
        else folderField.hidden = folders.length < 2;
        // A path cut at its end would name every working copy the same.
        const names = folders.map(c => folderName(c.path)), labelOf = (path: string) => names.filter(name => name === folderName(path)).length > 1 ? path : folderName(path);
        update(pickCheckout,[folders,checkout],() => setOptions(pickCheckout,folders.map(c => ({value:c.id,label:labelOf(c.path)})),checkout ?? folders[0]?.id));
        const profiles = (offered?.profiles ?? []).map(name => ({name})), shown = shownProfile() ?? "default";
        if (offered) update(pickProfile,[profiles,shown],() => setProfiles(pickProfile,profiles,shown));
        if (pickProfile.getAttribute("aria-expanded") === "true") due = true;
        else profileField.hidden = !offered || only(offered,shown);
        drawStatus();
        const all = offered?.standard.environment, here = project ? lists.value()?.list.effective.environment : undefined, trouble = now?.state === "unavailable";
        meaning.show(all);
        ownMeaning.show(here === all ? undefined : here);
        // Docker is missing for every project, and only whoever wants to use it has to know.
        const engineCode = trouble && (all === "docker" || here === "docker" || profile !== undefined) ? now.reason?.startsWith("engine-") ? now.reason : "engine-unavailable" : undefined;
        const co = checkoutOf();
        const repairBusy = !!project && repair.busy(project,co);
        update(engine,[engineCode,project,co],() => engine.replaceChildren(...engineCode && project ? [notice(explainCode(engineCode),
            {again:load,...(repairable(engineCode) ? {next:{label:repairLabel,busy:repairBusy,data:{key:"repair:" + project + ":" + (co ?? "")},run:() => { void repair(project!,co); }}} : {})})] : []));
        const repairBtn = project ? engine.querySelector<HTMLButtonElement>(`[data-key="${CSS.escape("repair:" + project + ":" + (co ?? ""))}"]`) : null;
        if (repairBtn) setButton(repairBtn,{busy:repairBusy});
        const operation = state?.operation, {id,state:step} = operation ?? {};
        if (id && step !== "running") preparing(canonicalKey()).ended(id);
        update(problem,[!!lists.value(),projects.length,id,step,operation?.action,operation?.code,operation?.phase,operation?.message,
            now?.state,now?.reason,now?.id,now?.socket,state?.newSocket],() => problem.replaceChildren(...problems()));
        update(nothing,!!lists.value() && !projects.length,() => nothing.replaceChildren(...lists.value() && !projects.length ? [h("p",{class:"ui-quiet"},"먼저 프로젝트를 추가하세요.")] : []));
        const hideBox = !projects.length || !step && (trouble || here === "local" && now?.state === "none" && profile === undefined);
        if (hideBox && pickProfile.getAttribute("aria-expanded") === "true") due = true;
        else box.hidden = hideBox;
        const lines = state ? told(state) : [];
        for (const [list,own] of [[facts,lines.filter(l => !l[2])],[calm,lines.filter(l => l[2])]] as const)
            update(list,own,() => list.replaceChildren(...own.map(([text,tone]) => h("li",{},dot(tone),h("span",{},text)))));
        more.hidden = !state || trouble;
        update(notes,[state?.mise,folders.length > 1,!!state],() => notes.replaceChildren(...state ? further(state,folders.length > 1) : []));
        prepare.hidden = !(now?.state === "none" || (now?.empty || now?.state === "stopped") && !refused(state!));
        access.hidden = !state;
        const at = target(), work = running(), blocked = work ? "컨테이너 " + containerActions[work.action] + " 작업이 끝난 뒤 누를 수 있습니다." : "";
        const stopBusy = !!actionBusy.get(JSON.stringify([canonical(at),"stop"]))?.size;
        const openedNow = state?.folders ?? [];
        update(opened,[openedNow,at,canonical(at),now?.state === "running",blocked,stopBusy,openedNow.map(f => folderBusy.has(JSON.stringify([socketKey(at),f.path])))],() => opened.replaceChildren(...openedNow.length ? [h("strong",{},"열어 준 폴더"),...openedNow.map(f => openedFolder(f,blocked,stopBusy))] : []));
        const choice = docker.querySelector("input")!;
        if (state && choice.getAttribute("aria-busy") !== "true") {
            choice.checked = state.newSocket;
            choice.disabled = state.socketAlways || socketBusy.has(socketKey());
        }
        keep.hidden = !(now?.state === "running" && !now.kept && !now.empty && !refused(state!));
        stop.hidden = now?.state !== "running";
        replace.hidden = !now?.id;
        for (const [b,kind] of [[prepare,"prepare"],[keep,"keep"],[replace,"replace"],[stop,"stop"]] as const)
            setButton(b,{blocked,busy:!!actionBusy.get(JSON.stringify([canonical(at),kind]))?.size});
        setButton(prepare,{label:now?.state === "stopped" ? "시작" : "준비"});
        apart.hidden = stop.hidden && replace.hidden;
        actions.hidden = [prepare,keep,apart].every(b => b.hidden);
        choices.all.draw();
        choices.own.draw();
    }
    function operationNotice(operation: Operation, check: () => unknown, next?: {label: string; run(): unknown}) {
        const about = explainCode(operation.code ?? (operation.state === "unconfirmed" ? "unconfirmed" : "prepare-failed"));
        const ended = about.kind === "unsure" ? about : {...about,title:"지난 " + containerActions[operation.action] + " 작업을 끝내지 못했습니다"};
        const said = notice(ended,{check,...(next ? {next} : {})});
        const why = whyFailed(operation);
        if (why) said.append(h("p",{},why));
        // What Docker or CCC said, for whoever wants to look for the cause.
        else if (operation.message) said.append(details("자세히",[h("p",{class:"ui-quiet"},operation.message)]));
        return said;
    }
    function problems(): HTMLElement[] {
        const found: HTMLElement[] = [], state = states.value(), operation = state?.operation, now = state?.container;
        // The state of the container says that it has to be replaced, and the button stands there.
        const told = operation?.code === "replace-needed" && state && refused(state);
        if (operation && !told && (operation.state === "failed" || operation.state === "unconfirmed")) {
            const next = operation.code === "replace-needed" && now?.id ? {label:"교체 내용 확인",run:() => ask("replace")}
                : operation.code === "container-restart" && now?.state === "running" ? {label:"컨테이너 중지",run:() => ask("stop")} : undefined;
            found.push(operationNotice(operation,load,next));
        }
        if (now?.state === "unverified") found.push(notice({kind:"state",title:"컨테이너를 확인하지 못했습니다",
            text:"같은 이름의 컨테이너가 있지만 이 프로젝트의 것인지 확인하지 못했습니다. CCC는 이 컨테이너를 바꾸지 않습니다."}));
        return found;
    }
    /** It controls Docker although the user does not allow it. Everything else is used as it is. */
    const refused = ({container:{socket},newSocket}: State) => socket === true && !newSocket;
    /** The container was made with the other choice about Docker. */
    const differs = ({container:{id,socket},newSocket}: State) => id !== undefined && socket !== undefined && socket !== newSocket;
    function told(state: State): [text: string, tone: Tone, calm?: true][] {
        const {container:now,sessions,newSocket,socketAlways} = state, found: [string,Tone,true?][] = [];
        const after = now.kept === undefined ? "세션이 모두 끝난 뒤에도 계속 실행될지 확인하지 못했습니다."
            : now.kept ? "세션이 모두 끝나도 계속 실행됩니다. 필요 없으면 직접 중지하세요." : "CCC 세션이 모두 끝나면 함께 중지됩니다.";
        if (now.state === "running") found.push(["실행 중인 세션 " + sessions.length + "개",sessions.length ? "good" : "off"],[after,"off"]);
        if (now.empty) found.push(["지금 프로젝트 폴더가 컨테이너에 연결되어 있지 않습니다. 준비를 누르면 연결합니다.","wait"]);
        if (now.outdated) found.push(["더 새로운 이미지가 있습니다. 지금 컨테이너도 그대로 쓸 수 있습니다. 새 이미지는 교체해야 적용됩니다.","off"]);
        if (now.socket) found.push(["지금 컨테이너는 이 컴퓨터의 Docker 전체를 제어할 수 있습니다."
            + (newSocket ? "" : " 끄려면 교체하세요. 그 전에는 새 세션을 시작하지 않습니다."),"wait"]);
        else if (differs(state)) found.push(["지금 컨테이너에서는 아직 Docker를 쓸 수 없습니다. 교체하면 쓸 수 있습니다.","wait"]);
        if (socketAlways) found.push(["CCC 서버가 CCC_DOCKER_SOCKET=1로 시작돼 모든 폴더에서 Docker 사용이 켜져 있습니다. 여기서는 끌 수 없습니다.","wait"]);
        return found;
    }
    function further({mise}: State, several: boolean): HTMLElement[] {
        const tools = mise ? [h("p",{class:"ui-quiet"},"도구 버전 파일이 있습니다: " + mise + ". 준비할 때 이 파일을 신뢰하거나 실행하지 않습니다."),
            details("이 파일의 도구를 쓰려면",[h("div",{class:"env-more"},
                h("p",{},"내용을 확인한 뒤 터미널 세션에서 mise trust와 mise install을 실행하세요. 웹의 Claude, Codex, Antigravity 세션은 신뢰하기 전에는 이 파일을 무시합니다."),
                h("p",{},"터미널에서 직접 실행한 ccc는 이 파일을 신뢰하고 도구를 설치합니다."))])]
            : [h("p",{class:"ui-quiet"},"mise.toml이 없습니다. 이미지에 있는 도구를 사용합니다.")];
        return several ? [...tools,details("컨테이너는 폴더 하나만 연결합니다",[h("div",{class:"env-more"},
            h("p",{},"컨테이너에는 만들 때 정한 폴더만 연결됩니다. 프로젝트의 여러 폴더를 한 세션에서 쓰려면 이 컴퓨터에서 직접 실행하거나, 그 폴더들이 바로 들어 있는 상위 폴더를 프로젝트에 연결하세요."),
            h("p",{},"원본 저장소와 작업 사본이 섞인 상위 폴더는 준비할 수 없습니다."))])] : tools;
    }
    function drawLeft(left: Left[]) {
        if (isHeld()) { leftDue = true; return; }
        steady(() => update(remains,left,() => {
            remains.replaceChildren(...left.length ? [section("목록에 없는 폴더의 컨테이너",[h("div",{class:"env-body"},...left.flatMap(leftRow))],
            {hint:"폴더의 연결을 해제했거나, 폴더가 이동 또는 삭제됐거나, 프로젝트를 보관했지만 컨테이너는 계속 실행 중이거나 아직 남아 있을 수 있습니다."})] : []);
        }));
    }
    function leftRow(item: Left): HTMLElement[] {
        const stopping = item.operation?.state === "running";
        const look = async () => {
            if (!await remaining.refresh()) return undefined;
            return remaining.value()?.find(l => l.name === item.name && l.container.state === "running");
        };
        const {state} = item.container, isKnown = state === "running";
        const stop = () => button("중지",() => {
            const signal = nextQuestion(undefined,item.name);
            const send = (consent: Consent) => app.change({about:named(item.path,item.profile) + " 컨테이너",shown:() => !signal.aborted && onScreen(),done:() => "중지를 시작했습니다.",
                run:request => request("environmentStopLeft",{name:item.name,...consent})});
            void askEnd(signal,"stop",named(item.path,item.profile),item,send,look,remaining);
        },{data:{key:"left-stop-" + item.name},blocked:stopping ? "이미 중지하는 중입니다." : ""});
        const again = () => button("다시 확인",() => remaining.refresh(),{data:{key:"left-check-" + item.name}});
        const row = h("div",{class:"env-left"},h("span",{},item.path + (item.profile === "default" ? "" : " · " + item.profile)),
            stopping && h("span",{class:"ui-quiet"},"중지하는 중"),
            !isKnown && !stopping && h("span",{class:"ui-quiet"},containerStates[state][0] + " · 아직 실행 중일 수 있습니다"),
            isKnown || stopping ? stop() : again());
        const failed = item.operation && (item.operation.state === "failed" || item.operation.state === "unconfirmed")
            ? operationNotice(item.operation,() => remaining.refresh()) : undefined;
        return failed ? [row,failed] : [row];
    }
    const own = (event: ServerEvent) => !event.project || event.project === project;
    const lists: Reader<{projects: Project[]; project?: string; list: List}> = reading.reader({of:() => project ?? "",place:wrong,waiting:"",
        events:["environment.chosen","project.changed"],about:own,failed:() => drawStatus(),
        async read(wanted,signal) {
            // The folder of a session without a project is listed only if the user came from there.
            const projects = (await app.request("projectList",{},signal)).projects.filter(p => !p.loose || p.id === wanted);
            const chosen = projects.find(p => p.id === wanted) ?? projects[0];
            return {projects,project:chosen?.id,list:await app.request("environmentList",chosen ? {project:chosen.id} : {},signal)};
        },
        draw(now) {
            if (now) {
                const prevCheckout = checkoutOf();
                const turned = project !== now.project, hadProject = project !== undefined, moved = !profile && offered && usual(offered) !== usual(now.list);
                if (turned) {
                    project = now.project;
                    checkout = profile = undefined;
                    if (hadProject) syncScope();
                }
                projects = now.projects;
                offered = now.list;
                // Disconnected meanwhile. With one folder left there would be no list to choose another one from.
                const goneCheckout = !!checkout && !chosen()?.checkouts.some(c => c.id === checkout);
                if (goneCheckout) {
                    checkout = undefined;
                    syncScope();
                }
                const switchedCheckout = !turned && prevCheckout !== undefined && prevCheckout !== checkoutOf();
                // It was about a container that is not shown any more. One without a project stays.
                if (turned || moved || goneCheckout || switchedCheckout) {
                    resetSocket();
                    looks = 0;
                    endingRefresh = undefined;
                    if (asked) endQuestion();
                }
            }
            draw();
        }});
    const states: Reader<State> = reading.reader({of:() => lists.value() && project ? {at:target(),key:canonical()} : undefined,place:wrong,waiting:"",
        events:["environment.changed","environment.chosen","session.started","session.ended","project.changed"],about:own,failed:() => drawStatus(),
        read:({at},signal) => app.request<State>("environmentState",at,signal),
        draw(state) {
            if (!submittingEnd && askedEnd && asked === project && state && (askedEnd === "stop" ? state.container.state !== "running" : !state.container.id)) endQuestion();
            draw();
        },
        // After its last session a container stops within seconds, and nothing reports that.
        every() {
            const state = states.value(), ending = !running() && state?.container.state === "running" && !state.container.kept && !state.sessions.length;
            looks = ending ? looks + 1 : 0;
            return ending && looks <= 6 ? 2000 : undefined;
        }});
    /** Reads only the saved progress. Docker is asked again when the operation ends. */
    const progress = reading.reader({of:() => running() && {at:target(),key:canonical(),id:running()!.id},place:wrong,waiting:"",every:1000,
        async read({at},signal) {
            const {operation} = await app.request<{operation: Operation | null}>("environmentOperation",at,signal);
            return {operation,at:Date.now()};
        },
        draw(now) {
            if (!now) { endingRefresh = undefined; return drawStatus(); }
            if (now.operation?.state !== "running") {
                const key = JSON.stringify([canonical(),running()?.id]);
                if (endingRefresh?.key === key) return;
                const token = Symbol();
                endingRefresh = {key,token};
                void states.refresh().finally(() => { if (endingRefresh?.token === token) endingRefresh = undefined; });
            } else drawStatus();
        }});
    const remaining = reading.reader({of:() => "all",place:wrong,waiting:"",events:["environment.changed","project.changed"],
        read:async (_all,signal) => (await app.request<{containers: Left[]}>("environmentLeft",{},signal)).containers,
        draw(left = []) {
            if (!submittingEnd && askedLeft && !left.some(l => l.name === askedLeft && l.container.state === "running")) endQuestion();
            drawLeft(left);
        }});

    let submittingEnd = 0;
    const whileSubmitting = async <T>(run: () => Promise<T>) => {
        submittingEnd++;
        try { return await run(); }
        finally { submittingEnd--; }
    };
    const askEnd = (signal: AbortSignal, purpose: Ending, name: string, shown: Review, send: (consent: Consent) => Promise<unknown>,
        look: () => Promise<Review | undefined>, reader: Reader<unknown>, at?: Scope) =>
        confirmEnd(app,{signal,purpose,name,shown,send:consent => whileSubmitting(() => reader.during(() => send(consent))),look:() => whileSubmitting(look),check:here(async () => { await reader.refresh(); },at)}).finally(recoverDialogFocus);
    async function ask(purpose: Ending, given: Scope = target()): Promise<void> {
        const at = canonical(given);
        const look = (abort?: AbortSignal) => app.request<Review>("environmentReview",{...at,purpose},abort);
        // Docker can take a moment. The question must not open over another container or another page.
        const signal = nextQuestion(at.project,undefined,purpose);
        const release = trackBusy(at,purpose);
        const onAbort = () => { release(); if (!disposed) draw(); };
        signal.addEventListener("abort",onAbort,{once:true});
        draw();
        let shown: Review;
        try { shown = await look(signal); }
        catch (error) {
            if (!signal.aborted) app.failed(error,{again:here(() => ask(purpose,at),at),check:here(load,at)});
            return;
        } finally {
            signal.removeEventListener("abort",onAbort);
            release();
            if (!disposed) draw();
        }
        if (signal.aborted) return;
        // Removed or out of reach meanwhile. There is nothing to agree to, and the panel says how it is now.
        if (!shown.container.id || purpose === "stop" && shown.container.state !== "running") return load();
        const folders = chosen()?.checkouts ?? [], folder = folders.find(c => c.id === at.checkout) ?? folders[0];
        const place = [chosen()?.name,folders.length > 1 && folder?.path].filter(Boolean).join(" · ");
        const send = (consent: Consent) => app.change({about:named(place,at.profile) + " 컨테이너",of:at,shown:() => !signal.aborted && onScreen() && shows(at),
            done:() => (purpose === "stop" ? "중지" : "교체") + "를 시작했습니다.",
            run:request => request(purpose === "stop" ? "environmentStop" : "environmentReplace",{...at,...consent})});
        // Not awaited: the button that opened the question is not busy while the user reads.
        void askEnd(signal,purpose,named(place,at.profile),shown,send,() => look(),states,at);
    }
    async function start(kind: "prepare" | "keep") {
        const at = canonical();
        if (actionBusy.get(JSON.stringify([at,kind]))?.size) return;
        const folders = chosen()?.checkouts ?? [], folder = folders.find(c => c.id === at.checkout) ?? folders[0];
        const release = trackBusy(at,kind), check = here(load,at);
        const about = named(folder?.path ?? "프로젝트 폴더",at.profile) + " 컨테이너 준비";
        draw();
        try {
            await app.change({about,of:at,shown:() => onScreen() && shows(at),done:() => "시작했습니다.",
                run:send => states.during(() => preparing(canonicalKey(at)).run(at,requestId => send("environmentPrepare",{...at,requestId})))});
        }
        catch (error) { app.failed(error,{check}); }
        finally { release(); if (!disposed) draw(); }
    }
    return reading.panel({
        setVisible(next) {
            if (!document.hidden) inFront = next;
            visible = next;
            if (!next) closeSelects();
            question.setVisible(next);
        },
        setScope:turnTo,
        dispose() {
            disposed = true;
            visible = false;
            inFront = false;
            closeSelects();
            document.removeEventListener("visibilitychange",onVisibility);
            asked = askedLeft = askedEnd = undefined;
            resetSocket();
            question.dispose();
            root.replaceChildren();
        },
    });
};
