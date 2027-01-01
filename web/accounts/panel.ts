import "./panel.css";
import type { Account, Answers, Profile, RealAccount } from "../app/answers";
import { createIntent, createStep } from "../app/change";
import { RequestError, type App, type Panel, type PanelModule, type Scope } from "../app/contract";
import { explain } from "../app/errors";
import { failure } from "../app/failure";
import { setText } from "../app/dom";
import { page as screen } from "../app/page";
import { looseFolder } from "../app/loose";
import { repairable, repairLabel, repairs } from "../environments/repair";
import { createContainer, said } from "../sessions/container";
import { containerOf, type Ready } from "../sessions/place";
import { choose } from "../talk/choice";
import { createReading } from "../app/reading";
import { badge, button, details, effects, empty, field, form, h, iconButton, input, leaveDialog, menu, notice, restFocus, section, select,
    type Child, type Field, type MenuItem } from "../ui";
import { pressing } from "../ui/organisms/late";
import type { Blocked } from "../../src/account/domain/index.js";
import { accountProblem } from "./parts/blocked";
import { profileName } from "./parts/profile";
import { accountRow } from "./parts/row";
import { questions } from "./parts/question";
import type { Remaining } from "./parts/usage";
import { effectOf, names, place, type Fact, type Runtime } from "./words";

type List = Answers["accountList"];
interface Preview { stamp: string; effects: Fact[] }
type Change = {kind: string} & Record<string,unknown>;
interface Folder { id: string; name: string; checkouts: {id: string}[] }

const fixInField = ["invalid","invalid-name","name-taken"];
/** Only decides when a number is marked. It applies where the setting cannot be read. */
const usualLimit = 20;
const all: Runtime[] = ["claude","codex","antigravity"];

export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, first: Scope): Panel => {
    let scope = first ?? {}, editing = 0, visible = false;
    const question = questions();
    const goneEl = (el: HTMLElement) => !el.isConnected || el.style.visibility === "hidden";
    const problem = h("div",{class:"ui-stack"}), people = h("div",{class:"acct-list"}), profiles = h("div"), cards = new Map<string,{key: string; element: HTMLElement}>();
    const advanced = details("고급",[h("div",{class:"acct-top"},
        h("p",{class:"ui-quiet"},"프로필은 로그인과 설정을 나누어 쓰는 묶음입니다. 새 세션을 만들 때 고를 수 있습니다."),button("프로필 만들기",() => void create())),profiles]);
    const adding = button("계정 추가",() => add(),{icon:"plus",data:{key:"add"}});
    // Which profile a new account gets depends on the list.
    adding.style.visibility = "hidden";
    const page = h("div",{class:"acct"},h("div",{class:"acct-top"},h("p",{class:"ui-quiet"},"세션이 쓰는 AI 계정과 남은 사용량입니다."),
        adding),problem,people,advanced);
    root.append(page);
    // A list that comes while a button is held down would take the click away from it.
    const pressed = pressing(page,() => draw());

    const reading = createReading(app), accounts = reading.reader({of:() => "all",place:problem,
        events:["account.changed","session.ended","settings.changed"],
        // Nothing tells that a limit was reset, or that somebody signed in or out outside of CCC.
        every:60000,
        async read(_all,signal) {
            const settings = app.request<{usage?: {warningPercent?: number}}>("settingsRead",{},signal).catch(() => undefined);
            const data = await app.request("accountList",{},signal);
            return {data,warning:(await settings)?.usage?.warningPercent ?? usualLimit};
        },
        draw:() => draw()});
    const reload = async () => { await reading.refresh(); };

    /** A message stays on screen when the user leaves. What it offers happens here. */
    const again = (run: () => Promise<void>) => () => {
        app.open("accounts");
        return run();
    };
    const look = (change: Change) => app.request<Preview>("accountPreview",{change});
    /** Nothing while a field of the form says it. */
    const shownIn = (own?: Field) => (error: unknown): Child => {
        if (error === said) return undefined;
        const shown = explain(error);
        if (!shown) return undefined;
        // A step that leads here would only close the question.
        if (!own || !(error instanceof RequestError) || !fixInField.includes(error.code)) return shown.next?.panel === "accounts" ? notice(shown) : failure(app,error);
        own.error(shown.text);
        return undefined;
    };
    async function ask(options: Parameters<typeof form>[0]) {
        const opener = document.activeElement;
        editing++;
        try { return await form(options); }
        finally {
            editing--;
            // The browser takes the focus out of a closed dialog only with its next picture.
            const now = document.activeElement, free = now === document.body || !!now?.closest("dialog:not([open])");
            if (opener instanceof HTMLElement && goneEl(opener) && free) refocus(opener);
        }
    }
    /** Carries out what the user agreed to. After a lost answer nobody knows whether it happened, so nothing here repeats it. */
    async function apply(change: Change, preview: Preview, about: string): Promise<boolean> {
        try {
            const {told} = await app.change({about,done:() => "적용했습니다.",
                run:send => accounts.during(() => createIntent().run("",requestId => send("accountApply",{change,stamp:preview.stamp,requestId})))});
            if (!told) app.say("적용했습니다.");
            return true;
        } catch (error) {
            if (!(error instanceof RequestError) || !["unsure","defect"].includes(error.kind)) throw error;
            app.failed(error,{check:again(reload)});
            return false;
        }
    }
    /** Shows what a change does and carries it out. If something changed meanwhile, the user sees the new effects and decides again. */
    async function review(change: Change, title: string, action = "적용", danger = false, signal = question.next(), initial?: Preview): Promise<void> {
        if (signal.aborted) return;
        let preview: Preview;
        if (initial) preview = initial;
        else {
            try { preview = await look(change); }
            catch (error) {
                if (!signal.aborted) app.failed(error,{again:again(() => review(change,title,action,danger))});
                return;
            }
            if (signal.aborted) return;
        }
        const shown = h("div",{class:"acct-preview"});
        const show = () => shown.replaceChildren(effects(preview.effects.map(effectOf)));
        show();
        // Not awaited: the button that opened it is not busy while the user reads.
        void ask({signal,title,about:"",action,danger,body:[shown],failed:shownIn(),async submit() {
            try { await apply(change,preview,title); }
            catch (error) {
                if (error instanceof RequestError && error.code === "changed") { preview = await look(change); show(); }
                throw error;
            }
        }});
    }
    async function create() {
        const name = input({max:64,code:true,oninput:() => update()}), own = field("이름",name,{hint:"소문자, 숫자, 점, 하이픈, 밑줄을 쓸 수 있습니다."});
        let main: (state: {blocked: string}) => void = () => undefined;
        const update = () => { own.error(); main({blocked:name.value.trim() ? "" : "이름을 입력하세요."}); };
        const change = () => ({kind:"create",profile:name.value.trim()}), signal = question.next();
        let ready: {change: Change; preview: Preview} | undefined;
        const next = await ask({signal,title:"프로필 만들기",about:"",action:"계속",body:[h("p",{class:"ui-quiet"},"프로필마다 플러그인, Skill, MCP 설정과 로그인을 나눌 수 있습니다."),own.root],
            opened(set) { main = set; update(); },failed:shownIn(own),async submit() {
                const planned = change();
                ready = {change:planned,preview:await look(planned)};
            }});
        if (next && !signal.aborted && ready) await review(ready.change,String(ready.change.profile) + " 프로필 만들기","만들기",false,signal,ready.preview);
    }
    async function rename(account: Account) {
        const alias = input({max:60,value:account.alias,oninput:() => update()}), own = field("계정 별칭",alias);
        let main: (state: {blocked: string}) => void = () => undefined;
        const update = () => { own.error(); main({blocked:alias.value.trim() ? "" : "별칭을 입력하세요."}); };
        await ask({signal:question.next(),title:account.alias + " 이름 변경",about:account.id,action:"저장",body:[own.root],failed:shownIn(own),
            opened(set) { main = set; update(); },async submit() {
            const change = {kind:"rename",account:account.id,alias:alias.value.trim()};
            // It has no effects to agree to.
            await apply(change,await look(change),account.alias + " 이름 변경");
        }});
    }
    /** Logins of this profile that have no name yet, or another one than the connected account. */
    const offered = (data: List, profile: Profile) => data.logins.filter(l => l.source === profile.name && l.stable && !l.connected);
    async function connect(data: List, profile: Profile) {
        const choices = offered(data,profile);
        const chosen = select(choices.map(login => ({value:login.runtime,label:names[login.runtime] + (login.email ? " · " + login.email : "")})));
        const alias = input({max:60,placeholder:"예: 회사",oninput:() => update()}), own = field("계정 별칭",alias,{hint:"목록에서 계정을 구분하는 이름입니다."});
        let main: (state: {blocked: string}) => void = () => undefined;
        const update = () => { own.error(); main({blocked:alias.value.trim() ? "" : "별칭을 입력하세요."}); };
        const change = () => ({kind:"connect",profile:profile.name,runtime:chosen.value,alias:alias.value.trim()});
        const signal = question.next();
        let ready: {change: Change; preview: Preview} | undefined;
        const next = await ask({signal,title:profile.name + "에 계정 연결",about:"",action:"계속",body:[field("연결할 로그인",chosen).root,own.root],
            opened(set) { main = set; update(); },failed:shownIn(own),async submit() {
                const planned = change();
                ready = {change:planned,preview:await look(planned)};
            }});
        if (next && !signal.aborted && ready) await review(ready.change,String(ready.change.alias) + " 계정을 " + profile.name + "에 연결","적용",false,signal,ready.preview);
    }
    /** Where a CLI can be opened for a sign-in. Any folder that is there will do, so nobody has to have a project. */
    async function anywhere(signal?: AbortSignal) {
        const {projects} = await app.request("projectList",{},signal);
        const open = projects.filter(p => !p.archived && !p.loose && p.checkouts[0]?.state === "ready");
        return open.find(p => p.id === scope.project) ?? open[0];
    }
    /** The container of the profile in which the user signs in. The dialog around `root` prepares it, or says why that does not work.
     *  `local`: signing in on this computer would do as well. */
    function preparer(local?: () => void) {
        const root = h("div"), repair = repairs(app);
        let shown = "", container: ReturnType<typeof createContainer> | undefined, turn = 0;
        function end() { turn++; container?.end(); container = undefined; shown = ""; root.replaceChildren(); }
        async function ready({id,name,checkouts}: Folder, profile: string) {
            const at = {project:id,checkout:checkouts[0].id,profile}, wanted = JSON.stringify(at);
            if (wanted === shown) { if (container!.state().state === "blocked") container!.look(); }
            else {
                end();
                container = createContainer(app,name,() => at,() => ({project:id,profile}),{changed:() => undefined,...(local ? {local:() => { end(); local(); }} : {})});
                shown = wanted;
                root.append(container.root);
                container.show(true);
            }
            await container!.ensure();
        }
        /** Verifies Docker engine reachability on an existing profile before creating a brand-new profile. */
        async function probe({id,checkouts}: Folder, candidates: string[]) {
            const checkout = checkouts[0].id;
            const dockerReachable = (r: Ready) => r.ready !== false || r.reason === "none" || r.reason === "stopped" || r.reason === "busy" || r.reason === "replace-needed" || r.reason === "unverified";
            const statusText = (blocked: Ready) => !blocked.ready && blocked.reason === "profile-missing"
                ? "이 프로필이 없습니다. 계정 목록을 새로 확인한 뒤 다시 시도하세요."
                : containerOf(blocked).text;
            const ordered = (names: string[]) => names.includes("default") ? ["default",...names.filter(n => n !== "default")] : names;
            let profile = candidates[0];
            async function probeCandidates(initial: string[], checkTurn: number): Promise<Ready | undefined> {
                const tried = new Set<string>();
                let answer: Ready | undefined;
                const tryNames = async (names: string[]) => {
                    for (const name of names) {
                        if (tried.has(name)) continue;
                        tried.add(name);
                        profile = name;
                        answer = await app.request<Ready>("environmentReady",{project:id,checkout,profile:name,environment:"docker"});
                        if (checkTurn !== turn) return;
                        if (answer.ready !== false || answer.reason !== "profile-missing") return;
                    }
                };
                await tryNames(initial);
                if (checkTurn !== turn) return undefined;
                if (answer?.ready === false && answer.reason === "profile-missing") {
                    const ok = await accounts.refresh();
                    if (checkTurn !== turn) return undefined;
                    const live = ordered(accounts.value()?.data.profiles.map(p => p.name) ?? []);
                    if (ok && !live.length) return undefined;
                    await tryNames(live);
                    if (checkTurn !== turn) return undefined;
                }
                return answer;
            }
            const mine = ++turn;
            let answer: Ready | undefined;
            try { answer = await probeCandidates(candidates,mine); }
            catch (error) {
                if (mine !== turn) throw said;
                end();
                throw error;
            }
            if (mine !== turn) throw said;
            if (!answer || dockerReachable(answer)) { end(); return; }
            end();
            const shownTurn = turn;
            const status = h("span",{tabIndex:-1,attrs:{role:"status"}}), trouble = h("div",{class:"ui-stack"}), actions = h("div",{class:"ui-actions"});
            const box = h("div",{class:"container-state"},status,trouble,actions);
            const instead = () => local ? [button("이 컴퓨터에서 실행",() => { end(); local(); },{data:{action:"local"}})] : [];
            const drawBlocked = (blocked?: Ready, failed?: HTMLElement, refocus = false) => {
                const engine = !failed && blocked && !blocked.ready && blocked.reason === "unavailable" ? blocked.code ?? "engine-unavailable" : undefined;
                status.textContent = failed ? "" : blocked ? statusText(blocked) : "";
                trouble.replaceChildren(...(failed ? [failed] : []));
                const offers = [
                    button("다시 확인",() => void recheck(),{data:{action:"check"}}),
                    ...(engine && repairable(engine) ? [button(repairLabel,({currentTarget}) => { if (leaveDialog(currentTarget as Element)) void repair(id,checkout); },{data:{action:"repair"}})] : []),
                    ...instead(),
                ];
                actions.replaceChildren(...offers);
                if (refocus) offers[0].focus();
            };
            async function recheck() {
                const checkTurn = ++turn;
                const keepFocus = () => box.contains(document.activeElement) || document.activeElement === document.body;
                const fromBox = box.contains(document.activeElement);
                status.textContent = "Docker 상태를 확인하는 중입니다.";
                trouble.replaceChildren();
                actions.replaceChildren();
                if (fromBox) restFocus(status);
                try {
                    const known = ordered(accounts.value()?.data.profiles.map(p => p.name) ?? []);
                    const initial = known.includes(profile)
                        ? [profile,...known.filter(n => n !== profile)]
                        : known.length ? known : [profile];
                    const asked = probeCandidates(initial,checkTurn);
                    await Promise.allSettled([asked,new Promise(done => setTimeout(done,600))]);
                    const next = await asked;
                    if (checkTurn !== turn) return;
                    if (!next || dockerReachable(next)) {
                        status.textContent = !next ? "확인할 프로필이 없습니다. 다시 눌러 새 프로필을 만들 수 있습니다." : "Docker를 사용할 수 있습니다.";
                        trouble.replaceChildren();
                        actions.replaceChildren();
                        if (keepFocus()) restFocus(status);
                        return;
                    }
                    drawBlocked(next,undefined,keepFocus());
                } catch (error) {
                    if (checkTurn !== turn) return;
                    drawBlocked(undefined,failure(app,error,{scope:{project:id,profile}}),keepFocus());
                }
            }
            drawBlocked(answer);
            if (shownTurn === turn) root.replaceChildren(box);
            throw said;
        }
        return {root,ready,probe,end};
    }
    const ensureFolder = (folder: ReturnType<typeof createStep<Folder>>, runtime: Runtime, known?: Folder) =>
        known ? Promise.resolve(known) : app.change({about:names[runtime] + " 로그인",done:() => "로그인에 쓸 폴더를 만들었습니다.",run:send => folder("",() => looseFolder(send))}).then(r => r.value);
    /** Opens the CLI of the profile without choosing an account. Its own login screen does the rest. Pressing again goes on where it failed. */
    function opener(prepared: ReturnType<typeof preparer>, folder = createStep<Folder>()) {
        const starting = createIntent();
        return async (profile: string, runtime: Runtime, here: boolean, known?: Folder) => {
            const project = await ensureFolder(folder,runtime,known);
            if (!here) await prepared.ready(project,profile);
            const params = {project:project.id,...(here ? {environment:"local"} : {environment:"docker",profile,signIn:true}),runtime,client:screen().terminal.client,cols:100,rows:30};
            const {value:{id},told} = await app.change({about:names[runtime] + " 로그인",shown:() => visible,
                done:() => "로그인할 세션을 열었습니다. 프로젝트의 스레드 목록에서 고르세요.",run:send => starting.run(params,requestId => send<{id: string}>("sessionStart",{...params,requestId}))});
            // The user signs in in the terminal. The conversation would show nothing of it.
            choose(id,"terminal");
            // Who went on to something else stays there.
            if (!told) app.select({project:project.id,session:id});
        };
    }
    /** Whether new sessions of the user run on this computer. Then a new login belongs there too, and needs no Docker. */
    const isHere = async (project?: {id: string}, signal?: AbortSignal) => (await app.request("environmentList",project ? {project:project.id} : {},signal)).effective.environment === "local";
    const steps = (runtime: Runtime, here: boolean) => here ? names[runtime] + "를 이 컴퓨터에서 엽니다. 거기서 로그인하면 이 컴퓨터에서 실행하는 세션이 그 계정을 씁니다."
        + (runtime === "antigravity" ? "" : " 로그인 화면이 나오지 않으면 " + (runtime === "codex" ? "/logout을 입력한 뒤 다시 여세요." : "/login을 입력하세요.")) : names[runtime] + "의 로그인 화면을 Docker 컨테이너에서 엽니다. 거기서 로그인하면 이 목록에 나타납니다."
        + (runtime === "antigravity" ? "" : " 로그인 화면이 나오지 않으면 " + (runtime === "codex" ? "/logout을 입력한 뒤 다시 여세요." : "/login을 입력하세요."));
    /** Signs in again where the account is, wherever new sessions run. */
    async function signIn(profile: string, runtime: Runtime) {
        const signal = question.next();
        let at: Scope | undefined;
        try {
            const project = await anywhere(signal);
            if (signal.aborted) return;
            at = {...(project ? {project:project.id} : {}),profile};
            const prepared = preparer(), openLogin = opener(prepared);
            void ask({signal,title:names[runtime] + " 로그인",about:profile + " " + runtime,action:"열기",body:[h("p",{class:"ui-quiet"},steps(runtime,false)),prepared.root],failed:shownIn(),
                submit:() => openLogin(profile,runtime,false,project)}).finally(prepared.end);
        } catch (error) { if (!signal.aborted) app.failed(error,{scope:at,again:again(() => signIn(profile,runtime))}); }
    }
    /** A profile holds one login of each service, so another account of the same service gets a profile of its own. */
    function placeFor(data: List, runtime: Runtime, apart = false): {profile: string; made: boolean} {
        // An account that is signed out keeps its place, or its next sign-in would find another one there.
        const taken = (name: string) => [...data.logins.filter(l => l.source === name),...data.accounts.filter(a => a.places.includes(name))].some(l => l.runtime === runtime), known = data.profiles.map(p => p.name);
        if (!apart && !taken("default")) return {profile:"default",made:!known.includes("default")};
        for (let n = 2; ; n++) {
            const profile = runtime + "-" + n;
            if (!known.includes(profile)) return {profile,made:true};
            if (!taken(profile)) return {profile,made:false};
        }
    }
    /** `apart`: in a profile, because the user has asked for exactly that. */
    async function add(wanted: Runtime = "claude", apart = false) {
        const data = accounts.value()?.data;
        if (!data) return;
        const signal = question.next();
        let project: Awaited<ReturnType<typeof anywhere>>, here = false;
        try {
            project = await anywhere(signal);
            if (signal.aborted) return;
            here = !apart && await isHere(project,signal);
        } catch (error) {
            if (!signal.aborted) app.failed(error,{again:again(() => add(wanted,apart))});
            return;
        }
        if (signal.aborted) return;
        let shownProfile = "", submitting = false;
        const folder = createStep<Folder>(), createdProfiles = new Set<string>();
        const prepared = preparer(apart ? undefined : () => {
            here = true;
            drawDialog();
            // The pressed button is gone. This says what happens now instead.
            restFocus(note);
        }), openLogin = opener(prepared,folder);
        const service = select(all.map(value => ({value,label:names[value]})),{value:wanted,onchange:() => { if (submitting) return; prepared.end(); drawDialog(); }});
        const note = h("p",{class:"ui-quiet"}), own = h("p",{class:"ui-quiet"});
        const chosen = () => service.value as Runtime;
        function drawDialog() {
            const {profile} = placeFor(accounts.value()?.data ?? data!,chosen(),apart);
            shownProfile = profile;
            setText(note,steps(chosen(),here));
            setText(own,here || profile === "default" ? "" : "지금 쓰는 " + names[chosen()] + " 계정은 그대로 두고, 새 계정은 프로필 " + profile + "에 따로 저장합니다. 새 세션의 고급에서 이 프로필을 고르면 새 계정을 씁니다.");
            own.hidden = here || profile === "default";
        }
        drawDialog();
        // Not awaited, as in `review`.
        void ask({signal,title:"계정 추가",about:"",action:"로그인 화면 열기",body:[field("서비스",service).root,note,own,prepared.root],failed:shownIn(),async submit() {
            submitting = true;
            service.disabled = true;
            try {
                const currentData = accounts.value()?.data ?? data;
                const runtime = chosen(), {profile,made} = placeFor(currentData,runtime,apart);
                if (!here && profile !== shownProfile) {
                    prepared.end();
                    drawDialog();
                    throw new RequestError("changed","그 사이 계정 목록이 바뀌어 저장할 프로필이 달라졌습니다. 새 프로필을 확인한 뒤 다시 누르세요.",undefined,{kind:"state"});
                }
                let target: Folder | undefined = project, shouldCreate = made;
                if (!here && shouldCreate && profile !== "default" && !createdProfiles.has(profile)) {
                    const names = currentData.profiles.map(p => p.name);
                    const candidates = names.includes("default") ? ["default",...names.filter(n => n !== "default")] : names;
                    if (candidates.length) {
                        target = await ensureFolder(folder,runtime,target);
                        await prepared.probe(target,candidates);
                        const refreshed = accounts.value()?.data;
                        if (refreshed) {
                            const nextPlace = placeFor(refreshed,runtime,apart);
                            if (nextPlace.profile !== shownProfile) {
                                prepared.end();
                                drawDialog();
                                throw new RequestError("changed","그 사이 계정 목록이 바뀌어 저장할 프로필이 달라졌습니다. 새 프로필을 확인한 뒤 다시 누르세요.",undefined,{kind:"state"});
                            }
                            shouldCreate = nextPlace.made;
                        }
                    }
                    if (shouldCreate) {
                        const change = {kind:"create",profile};
                        if (!await apply(change,await look(change),profile + " 프로필 만들기")) return;
                        createdProfiles.add(profile);
                    }
                }
                await openLogin(profile,runtime,here,target);
            } finally {
                submitting = false;
                service.disabled = false;
            }
        }}).finally(prepared.end);
    }

    function more(label: string, key: string, items: () => MenuItem[]) {
        const opener = iconButton("more",label,undefined,{data:{key}});
        const around = h("span",{},opener);
        // An update waits while a menu is open, so it is drawn now.
        menu(opener,items).addEventListener("toggle",event => { if ((event as ToggleEvent).newState === "closed") draw(); });
        return around;
    }
    const elsewhere = (runtime: Runtime) => "이 컴퓨터에서 " + names[runtime] + "를 열어 다시 로그인하세요.";
    /** What the user calls an account: the name given here, otherwise its address. */
    const called = (real: Pick<RealAccount,"email">, account?: Account) => account?.alias ?? real.email;

    /** One account. Says something about its login only if that does not work. */
    function realRow(data: List, real: RealAccount, warning: number, alone: boolean) {
        const {runtime,places,usage:left} = real, account = data.accounts.find(a => a.id === real.account);
        const problem = account?.blocked && accountProblem(account.blocked);
        const sources = (account?.places ?? places).filter(source => source !== "mac");
        const reasonOf = (name: string) => account ? data.profiles.find(p => p.name === name && p.accounts.includes(account.id))?.blocked?.[runtime]?.reason : undefined;
        const isChanged = (name: string) => runtime === "claude" && reasonOf(name) === "changed";
        const changedProfile = runtime === "claude" && account ? data.profiles.find(p => p.accounts.includes(account.id) && p.blocked?.[runtime]?.reason === "changed")?.name : undefined;
        const takenProfile = changedProfile ?? sources[0], helps = !!problem?.signIn;
        // A profile has one Claude login. A sign-in there would end the one of the other account.
        const taken = runtime === "claude" && account?.blocked?.reason === "changed" && !!takenProfile;
        const profile = sources.find(source => reasonOf(source) === "login") ?? sources.find(source => !isChanged(source));
        const {email} = real, name = called(real,account);
        // Elsewhere it works (or is only rate-limited), so profiles refused for another reason are still named.
        const refused = account && (!problem || account.blocked?.reason === "limit")
            ? data.profiles.filter(p => p.accounts.includes(account.id) && p.blocked?.[runtime] && p.blocked[runtime]!.reason !== account.blocked?.reason)
            : [];
        const takenText = profile
            ? "프로필 " + takenProfile + "에는 지금 다른 Claude 계정이 로그인되어 있습니다. 그 계정을 쓰려면 고급의 계정 연결에서 바꾸고, 이 계정은 프로필 " + profile + "에서 다시 로그인할 수 있습니다."
            : "프로필 " + takenProfile + "에는 지금 다른 Claude 계정이 로그인되어 있습니다. 그 계정을 쓰려면 고급의 계정 연결에서 바꾸고, 두 계정을 함께 쓰려면 새 프로필에 로그인하세요.";
        const text = [taken ? takenText : problem && problem.text,helps && !taken && !profile && elsewhere(runtime),
            ...refused.map(p => "프로필 " + p.name + "에서는 쓸 수 없습니다: " + accountProblem(p.blocked![runtime]!).badge + ". 고급의 이 프로필에서 확인하세요."),!real.identified && "계정 이름은 이 로그인으로 세션을 한 번 실행하면 나타납니다."];
        const items = (): MenuItem[] => [...(account ? [{label:"이름 변경",run:() => rename(account)}] : []),
            ...(profile ? [{label:"다시 로그인",run:() => signIn(profile,runtime)}] : [])];
        const hideUsage = account?.blocked?.reason === "login" || account?.blocked?.reason === "changed";
        return accountRow({service:names[runtime],name,detail:[name === email ? undefined : email,
            // The same address can belong to two accounts, and an unknown one has none.
            (!name || !alone) && places.map(place).join(", ")].filter(Boolean).join(" · "),
            status:problem?.badge,text:text.filter(Boolean).join(" "),usage:hideUsage ? undefined : left,warning,
            actions:[helps && profile ? button("로그인",() => signIn(profile,runtime),{data:{key:"login:" + real.key}}) : taken && button("새 프로필에 로그인",() => add(runtime,true),{data:{key:"add:" + real.key}}),
                (account || profile) && more((name ?? names[runtime]) + " 계정 메뉴","real:" + real.key,items)]});
    }
    function accountItem(data: List, profile: Profile, account: Account) {
        const blocked = profile.blocked?.[account.runtime], problem = blocked && accountProblem(blocked), real = data.real.find(r => r.account === account.id);
        const release = () => review({kind:"disconnect",profile:profile.name,account:account.id},account.alias + " 연결 해제","연결 해제",true);
        return h("div",{class:"acct-item"},h("div",{},h("b",{},account.alias),
            h("span",{class:"ui-quiet"},[names[account.runtime],real?.email !== account.alias && real?.email].filter(Boolean).join(" · ")),
            problem && badge(problem.badge,"wait")),
            more(account.alias + " 메뉴","menu:" + profile.name + ":" + account.id,() => [{label:"연결 해제",danger:true,run:release}]));
    }
    /** What this profile uses for a service without a connected account. */
    function ownLogin(data: List, profile: Profile, runtime: Runtime) {
        const login = data.logins.find(l => l.runtime === runtime && l.source === profile.name);
        const text = login && (login.email ?? "이 프로필에서 로그인한 계정");
        return text && h("div",{class:"acct-item"},h("div",{},h("b",{},names[runtime]),h("span",{class:"ui-quiet"},text)));
    }
    function profileCard(data: List, profile: Profile) {
        const accounts = profile.accounts.map(id => data.accounts.find(a => a.id === id)).filter(a => a !== undefined);
        const unstable = data.logins.some(l => l.source === profile.name && !l.stable && !l.connected);
        const blocked = offered(data,profile).length ? "" : unstable
            ? "이 프로필의 로그인이 아직 확인되지 않았습니다. 이 프로필로 세션을 한 번 실행한 뒤 연결할 수 있습니다."
            : "이 프로필에 이름을 붙일 새 로그인이 없습니다. 먼저 이 프로필의 메뉴에서 로그인하세요.";
        const separate = () => review({kind:"separate",profile:profile.name,separate:!profile.separate},
            profile.name + (profile.separate ? " 설정을 홈 폴더와 공유" : " 설정 분리"));
        const open = all.filter(runtime => !data.logins.some(l => l.runtime === runtime && l.source === profile.name));
        const uses = [...accounts.map(account => accountItem(data,profile,account)),
            ...all.filter(runtime => !accounts.some(a => a.runtime === runtime)).map(runtime => ownLogin(data,profile,runtime))].filter(e => !!e);
        return section(profileName(profile.name),[...uses,!uses.length && h("p",{class:"ui-quiet"},"아직 로그인하지 않았습니다."),
        ],{...(profile.separate ? {hint:"플러그인, Skill, MCP 설정을 따로 씁니다."} : {}),actions:[
            button("계정 연결",() => void connect(data,profile),{blocked,data:{key:"connect:" + profile.name}}),
            more(profile.name + " 프로필 메뉴","profile:" + profile.name,() => [...open.map(runtime => ({label:names[runtime] + " 로그인",run:() => signIn(profile.name,runtime)})),
                {label:profile.separate ? "홈 폴더 설정 공유" : "설정 분리",run:separate}])]});
    }
    /** Finds the button that was drawn again. If what it was about is gone, its card gets the focus, or without it the list. */
    function refocus(gone: HTMLElement) {
        const again = [...page.querySelectorAll<HTMLElement>("[data-key]")].find(e => e.dataset.key === gone.dataset.key && e.style.visibility !== "hidden");
        const card = gone.closest<HTMLElement>("[data-card]")?.dataset.card ?? "";
        if (again) again.focus({preventScroll:true}); else restFocus(cards.get(card)?.element ?? (card.startsWith("p:") ? profiles : people));
    }
    /** Unchanged cards stay in place, so the focus survives an update. The cards wait while a menu in them is open or one of their buttons is held down. */
    function draw() {
        const now = accounts.value();
        if (!now || pressed() || page.querySelector(".ui-menu:popover-open")) return;
        const {data,warning} = now;
        const held = document.activeElement instanceof HTMLElement && page.contains(document.activeElement) ? document.activeElement : undefined;
        const card = (id: string, about: unknown, build: () => HTMLElement) => {
            const key = JSON.stringify(about);
            if (cards.get(id)?.key !== key) cards.set(id,{key,element:build()});
            const {element} = cards.get(id)!;
            element.dataset.card = id;
            return element;
        };
        const rows = [...data.real].sort((a,b) => all.indexOf(a.runtime) - all.indexOf(b.runtime)).map(real => {
            const alone = !data.real.some(r => r !== real && r.runtime === real.runtime && r.email === real.email);
            return card("r:" + real.key,[real,data.accounts.find(a => a.id === real.account),data.profiles.map(p => [p.name,p.blocked]),warning,alone],
                () => realRow(data,real,warning,alone));
        });
        const places = data.logins, shown = data.real.map(r => ({...r,usage:undefined}));
        const inside = data.profiles.map(p => card("p:" + p.name,[p,data.accounts.filter(a => p.accounts.includes(a.id)),places,shown],() => profileCard(data,p)));
        // An empty list offers it itself. The room of the button stays, so nothing moves.
        adding.style.visibility = rows.length ? "" : "hidden";
        if (!rows.length) rows.push(empty("아직 로그인한 계정이 없습니다.",{action:{label:"계정 추가",main:true,run:() => add()}}));
        fill(people,rows);
        fill(profiles,inside);
        for (const [id,{element}] of cards) if (!element.isConnected) cards.delete(id);
        if (held && goneEl(held)) refocus(held);
    }
    function fill(host: HTMLElement, wanted: HTMLElement[]) {
        for (const [i,element] of wanted.entries()) if (host.childNodes[i] !== element) host.insertBefore(element,host.childNodes[i] ?? null);
        while (host.childNodes.length > wanted.length) host.lastChild!.remove();
    }
    return reading.panel({
        setVisible(next) { visible = next; question.setVisible(next); },
        setScope(next) { scope = next; },
        dirty:() => editing > 0,
        dispose() {
            visible = false;
            question.dispose();
            page.remove();
        },
    });
};
