import "./panel.css";
import { sessionWords } from "../../src/agent/domain/index.js";
import { RequestError, type App, type Panel, type PanelModule, type Scope } from "../app/contract";
import { explain } from "../app/errors";
import { setText } from "../app/dom";
import { createReading } from "../app/reading";
import { badge, button, details, effects, empty, field, form, h, iconButton, input, menu, notice, section, select, table,
    type Child, type Field, type MenuItem } from "../ui";
import type { Blocked } from "../../src/account/domain/index.js";
import { accountProblem } from "./parts/blocked";
import { profileName } from "./parts/profile";
import { accountRow } from "./parts/row";
import { questions } from "./parts/question";
import type { Remaining } from "./parts/usage";
import { effectOf, names, place, type Fact, type Runtime } from "./words";

interface Account {
    id: string; runtime: Runtime; alias: string; sources: string[]; blocked?: Blocked; renewalFailedAt?: number; sessions: number;
}
interface Profile { name: string; accounts: string[]; separate: boolean; connected: Runtime[]; routed: Runtime[] }
interface Login {
    runtime: Runtime; source: string; stable: boolean; renewal: "host" | "cli"; email?: string; account?: string; connected: boolean;
}
/** One account at its provider, with every place that holds a login of it. */
interface Real {
    key: string; runtime: Runtime; email?: string; account?: string; places: string[]; identified: boolean; renewalFailedAt?: number; usage?: Remaining;
}
interface Resume { kept: "profile" | "container"; survivesContainer: boolean; otherAccount: boolean; readsRenewedLogin: boolean }
interface List { real: Real[]; accounts: Account[]; logins: Login[]; profiles: Profile[]; resume: Record<Runtime,Resume> }
interface Preview { stamp: string; effects: Fact[] }
type Change = {kind: string} & Record<string,unknown>;

const fixInField = ["invalid","name-taken"];
/** Only decides when a number is marked. It applies where the setting cannot be read. */
const usualLimit = 20;
const all: Runtime[] = ["claude","codex","antigravity"];

export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, first: Scope): Panel => {
    let scope = first ?? {}, editing = 0;
    const question = questions();
    const problem = h("div",{class:"ui-stack"}), people = h("div",{class:"acct-list"}), profiles = h("div"), cards = new Map<string,{key: string; element: HTMLElement}>();
    const advanced = details("고급",[h("div",{class:"acct-top"},
        h("p",{class:"ui-quiet"},"프로필은 로그인과 설정을 나누어 쓰는 묶음입니다. 새 세션을 만들 때 고를 수 있습니다."),button("프로필 만들기",() => void create())),profiles]);
    const page = h("div",{class:"acct"},h("div",{class:"acct-top"},h("p",{class:"ui-quiet"},"세션이 쓰는 AI 계정과 남은 사용량입니다."),
        iconButton("refresh","사용량 새로 고침",() => usage.refresh()),button("계정 추가",() => void add(),{icon:"plus",data:{key:"add"}})),problem,people,advanced);
    root.append(page);

    const reading = createReading(app), accounts = reading.reader({of:() => "all",place:problem,
        events:["account.changed","session.started","session.ended"],
        async read(_all,signal) {
            const settings = app.request<{usage?: {warningPercent?: number}}>("settingsRead",{},signal).catch(() => undefined);
            const data = await app.request<List>("accountList",{},signal);
            return {data,warning:(await settings)?.usage?.warningPercent ?? usualLimit};
        },
        draw:() => draw()});
    /** Takes long, because logins may have to be renewed. The list knows the usage afterwards. The answer itself can be older than
     *  the list on the screen, so only its time counts. */
    const usage = reading.reader({of:() => "all",place:problem,waiting:"",
        read:(_all,signal) => app.request("accountUsage",{},signal).then(() => Date.now()),
        draw(at) { if (at !== undefined) void accounts.refresh(); }});
    const reload = async () => { await reading.refresh(); };

    /** A message stays on screen when the user leaves. What it offers happens here. */
    const here = (run: () => Promise<void>) => () => {
        app.open("accounts");
        return run();
    };
    const look = (change: Change) => app.request<Preview>("accountPreview",{change});
    /** Nothing while a field of the form says it. */
    const shownIn = (own?: Field) => (error: unknown): Child => {
        const shown = explain(error);
        if (!shown) return undefined;
        if (!own || !(error instanceof RequestError) || !fixInField.includes(error.code)) return notice(shown);
        own.error(shown.text);
        return undefined;
    };
    async function ask(options: Parameters<typeof form>[0]) {
        const opener = document.activeElement;
        editing++;
        try { return await form(options); }
        finally {
            editing--;
            if (opener instanceof HTMLElement && !opener.isConnected && document.activeElement === document.body) refocus(opener);
        }
    }
    /** Carries out what the user agreed to. After a lost answer nobody knows whether it happened, so nothing here repeats it. */
    async function apply(change: Change, preview: Preview, about: string) {
        try {
            const requestId = crypto.randomUUID();
            const {told} = await app.change({about,done:() => "적용했습니다.",
                run:send => accounts.during(() => send("accountApply",{change,stamp:preview.stamp,requestId}))});
            if (!told) app.say("적용했습니다.");
        } catch (error) {
            if (!(error instanceof RequestError) || !["unsure","defect"].includes(error.kind)) throw error;
            app.failed(error,{check:here(reload)});
        }
    }
    /** Shows what a change does and carries it out. If something changed meanwhile, the user sees the new effects and decides again. */
    async function review(change: Change, title: string, action = "적용", danger = false, signal = question.next()): Promise<void> {
        let preview: Preview;
        try { preview = await look(change); }
        catch (error) {
            if (!signal.aborted) app.failed(error,{again:here(() => review(change,title,action,danger))});
            return;
        }
        const shown = h("div",{class:"acct-preview"});
        const show = () => shown.replaceChildren(effects(preview.effects.map(effectOf)));
        show();
        // Not awaited: the button that opened it is not busy while the user reads.
        void ask({signal,title,action,danger,body:[shown],failed:shownIn(),async submit() {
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
        const next = await ask({signal,title:"프로필 만들기",action:"계속",body:[h("p",{class:"ui-quiet"},"프로필마다 Plugin, Skill, MCP 설정과 로그인을 나눌 수 있습니다."),own.root],
            opened(set) { main = set; update(); },failed:shownIn(own),submit:() => look(change())});
        if (next) await review(change(),change().profile + " 프로필 만들기","만들기",false,signal);
    }
    async function rename(account: Account) {
        const alias = input({max:60,value:account.alias,oninput:() => update()}), own = field("계정 별칭",alias);
        let main: (state: {blocked: string}) => void = () => undefined;
        const update = () => { own.error(); main({blocked:alias.value.trim() ? "" : "별칭을 입력하세요."}); };
        await ask({signal:question.next(),title:account.alias + " 이름 변경",action:"저장",body:[own.root],failed:shownIn(own),
            opened(set) { main = set; update(); },async submit() {
            const change = {kind:"rename",account:account.id,alias:alias.value.trim()};
            // It has no effects to agree to.
            await apply(change,await look(change),account.alias + " 이름 변경");
        }});
    }
    /** Logins that a profile does not use yet. One that only its own container can renew cannot serve another profile. */
    const offered = (data: List, profile: Profile) => data.logins.filter(l => l.stable && !(l.account && profile.accounts.includes(l.account) && l.connected))
        .map(login => ({login,usable:login.renewal === "host" || login.source === profile.name}));
    async function connect(data: List, profile: Profile) {
        const choices = offered(data,profile), key = (l: Login) => l.runtime + ":" + l.source;
        const chosen = select(choices.map(({login,usable}) => ({value:key(login),label:names[login.runtime] + " · " + place(login.source) + (login.email ? " · " + login.email : ""),
            ...(usable ? {} : {blocked:"자기 프로필에서만 쓸 수 있음"})})));
        const alias = input({max:60,placeholder:"예: 회사",oninput:() => update()}), own = field("계정 별칭",alias,{hint:"목록에서 계정을 구분하는 이름입니다."});
        let main: (state: {blocked: string}) => void = () => undefined;
        const update = () => { own.error(); main({blocked:alias.value.trim() ? "" : "별칭을 입력하세요."}); };
        const change = () => {
            const {login} = choices.find(c => key(c.login) === chosen.value)!;
            return {kind:"connect",profile:profile.name,runtime:login.runtime,source:login.source,alias:alias.value.trim()};
        };
        const signal = question.next();
        const next = await ask({signal,title:profile.name + "에 계정 연결",action:"계속",body:[field("연결할 로그인",chosen).root,own.root],
            opened(set) { main = set; update(); },failed:shownIn(own),submit:() => look(change())});
        if (next) await review(change(),change().alias + " 계정을 " + profile.name + "에 연결","적용",false,signal);
    }
    /** Where a CLI can be opened for a sign-in. Any folder will do, so nobody has to have a project. */
    async function anywhere() {
        const {projects} = await app.request<{projects: {id: string; name: string; archived?: boolean; loose?: boolean}[]}>("projectList");
        const open = projects.filter(p => !p.archived && !p.loose);
        return open.find(p => p.id === scope.project) ?? open[0];
    }
    /** Opens the CLI of the profile without choosing an account. Its own login screen does the rest. */
    async function openLogin(profile: string, runtime: Runtime, known?: {id: string}) {
        const project = known ?? (await app.change({about:names[runtime] + " 로그인",done:() => "로그인에 쓸 폴더를 만들었습니다.",run:send => send<{id: string}>("projectLoose")})).value;
        const params = {project:project.id,environment:"docker",runtime,profile,signIn:true,client:crypto.randomUUID(),requestId:crypto.randomUUID(),cols:100,rows:30};
        const {value:{id},told} = await app.change({about:names[runtime] + " 로그인",
            done:() => "로그인할 세션을 열었습니다. 왼쪽 목록에서 고르세요.",run:send => send<{id: string}>("sessionStart",params)});
        // Who went on to something else stays there.
        if (!told) app.select({project:project.id,session:id});
    }
    const steps = (runtime: Runtime) => names[runtime] + "의 로그인 화면을 Docker 컨테이너에서 엽니다. 거기서 로그인하면 이 목록에 나타납니다."
        + (runtime === "antigravity" ? "" : " 로그인 화면이 나오지 않으면 " + (runtime === "codex" ? "/logout을 입력한 뒤 다시 여세요." : "/login을 입력하세요."));
    async function signIn(profile: string, runtime: Runtime) {
        const signal = question.next();
        let at: Scope | undefined;
        try {
            const project = await anywhere();
            if (signal.aborted) return;
            at = {...(project ? {project:project.id} : {}),profile};
            if (await app.confirm({title:names[runtime] + " 로그인",action:"열기",text:steps(runtime),signal})) await openLogin(profile,runtime,project);
        } catch (error) { app.failed(error,{scope:at}); }
    }
    /** A profile holds one login of each service, so another account of the same service gets a profile of its own. */
    function placeFor(data: List, runtime: Runtime): {profile: string; made: boolean} {
        const taken = (name: string) => data.logins.some(l => l.runtime === runtime && l.source === name), known = data.profiles.map(p => p.name);
        // Nobody can tell whether a profile has an Antigravity login. Its CLI says so.
        if (runtime === "antigravity" || !taken("default")) return {profile:"default",made:!known.includes("default")};
        for (let n = 2; ; n++) {
            const profile = runtime + "-" + n;
            if (!known.includes(profile)) return {profile,made:true};
            if (!taken(profile)) return {profile,made:false};
        }
    }
    async function add(wanted: Runtime = "claude") {
        const data = accounts.value()?.data;
        if (!data) return;
        const service = select(all.map(value => ({value,label:names[value]})),{value:wanted,onchange:() => draw()}), signal = question.next();
        const note = h("p",{class:"ui-quiet"}), own = h("p",{class:"ui-quiet"});
        const chosen = () => service.value as Runtime;
        function draw() {
            const {profile} = placeFor(data!,chosen());
            setText(note,steps(chosen()));
            setText(own,profile === "default" ? "" : "지금 쓰는 " + names[chosen()] + " 계정은 그대로 두고, 새 계정은 프로필 " + profile + "에 따로 저장합니다. 새 세션의 고급에서 이 프로필을 고르면 새 계정을 씁니다.");
            own.hidden = profile === "default";
        }
        draw();
        await ask({signal,title:"계정 추가",action:"로그인 화면 열기",body:[field("서비스",service).root,note,own],failed:shownIn(),async submit() {
            const runtime = chosen(), {profile,made} = placeFor(data,runtime);
            const project = await anywhere();
            if (made && profile !== "default") {
                const change = {kind:"create",profile};
                await apply(change,await look(change),profile + " 프로필 만들기");
            }
            await openLogin(profile,runtime,project);
        }});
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
    const called = (real: Pick<Real,"email">, account?: Account) => account?.alias ?? real.email;

    /** One account. Says something about its login only if that does not work. */
    function realRow(data: List, real: Real, warning: number, alone: boolean, waiting: boolean) {
        const {runtime,places,usage:left} = real, account = data.accounts.find(a => a.id === real.account);
        const problem = account?.blocked && accountProblem(account.blocked);
        const lost = !account && (real.renewalFailedAt !== undefined || left?.state === "login");
        const profile = (account?.sources ?? places).find(source => source !== "mac"), helps = lost || !!problem?.signIn;
        // A profile has one Claude login. A sign-in there would end the one of the other account.
        const taken = runtime === "claude" && account?.blocked?.reason === "changed";
        const {email} = real, name = called(real,account);
        const text = [taken ? "이 프로필에는 지금 다른 Claude 계정이 로그인되어 있습니다. 그 계정을 쓰려면 고급의 계정 연결에서 바꾸고, 두 계정을 함께 쓰려면 새 프로필에 로그인하세요." : problem && problem.text,helps && !profile && elsewhere(runtime),!real.identified && "계정 이름은 이 로그인으로 세션을 한 번 실행하면 나타납니다."];
        const items = (): MenuItem[] => [...(account ? [{label:"이름 변경",run:() => rename(account)}] : []),
            ...(profile ? [{label:"다시 로그인",run:() => signIn(profile,runtime)}] : [])];
        return accountRow({service:names[runtime],name,detail:[name === email ? undefined : email,
            // The same address can belong to two accounts, and an unknown one has none.
            (!name || !alone) && places.map(place).join(", "),account?.sessions && "세션 " + account.sessions + "개 " + sessionWords({state:"running"}).label].filter(Boolean).join(" · "),
            status:problem?.badge ?? (lost ? "로그인 필요" : undefined),text:text.filter(Boolean).join(" "),usage:left,warning,waiting,
            actions:[taken ? button("새 프로필에 로그인",() => add(runtime),{data:{key:"add:" + real.key}}) : helps && profile && button("로그인",() => signIn(profile,runtime),{data:{key:"login:" + real.key}}),
                (account || profile) && more((name ?? names[runtime]) + " 계정 메뉴","real:" + real.key,items)]});
    }
    function accountItem(data: List, profile: Profile, account: Account, index: number) {
        const problem = account.blocked && accountProblem(account.blocked), real = data.real.find(r => r.account === account.id);
        // A sign-in that already happened at a place of this account.
        const fresh = data.logins.find(l => l.account === account.id && !l.connected && account.sources.includes(l.source));
        const use = () => review({kind:"connect",profile:profile.name,runtime:account.runtime,source:fresh!.source,alias:account.alias},account.alias + "에 새 로그인 사용");
        const order = () => review({kind:"order",profile:profile.name,accounts:[account.id,...profile.accounts.filter(id => id !== account.id)]},
            account.alias + "을(를) 먼저 선택");
        const release = () => review({kind:"disconnect",profile:profile.name,account:account.id},account.alias + " 연결 해제","연결 해제",true);
        const key = profile.name + ":" + account.id;
        return h("div",{class:"acct-item"},h("b",{},account.alias),
            h("span",{class:"ui-quiet"},[names[account.runtime],real?.email !== account.alias && real?.email].filter(Boolean).join(" · ")),
            problem ? badge(problem.badge,"wait") : account.renewalFailedAt !== undefined && badge("로그인 갱신 실패","wait"),h("span",{class:"acct-grow"}),
            fresh && button("새 로그인 사용",use,{data:{key:"use:" + key}}),
            more(account.alias + " 메뉴","menu:" + key,() => [...(index > 0 ? [{label:"먼저 선택",run:order}] : []),
                {label:"연결 해제",danger:true,run:release}]));
    }
    /** What this profile uses for a service without a connected account. */
    function ownLogin(data: List, profile: Profile, runtime: Runtime) {
        const login = data.logins.find(l => l.runtime === runtime && l.source === profile.name);
        const text = profile.routed.includes(runtime) ? "터미널에서 정한 계정을 씁니다. 여기서 계정을 연결하면 그 계정을 씁니다."
            : login && (login.email ?? "이 프로필에서 로그인한 계정");
        return text && h("div",{class:"acct-item"},h("b",{},names[runtime]),h("span",{class:"ui-quiet"},text));
    }
    function profileCard(data: List, profile: Profile) {
        const accounts = profile.accounts.map(id => data.accounts.find(a => a.id === id)).filter(a => a !== undefined);
        const blocked = offered(data,profile).some(o => o.usable) ? "" : "연결할 수 있는 로그인이 없습니다. 먼저 계정을 추가하세요.";
        const separate = () => review({kind:"separate",profile:profile.name,separate:!profile.separate},
            profile.name + (profile.separate ? " 설정을 홈 폴더와 공유" : " 설정 분리"));
        const uses = [...accounts.map((account,index) => accountItem(data,profile,account,index)),
            ...all.filter(runtime => !accounts.some(a => a.runtime === runtime)).map(runtime => ownLogin(data,profile,runtime))].filter(e => !!e);
        return section(profileName(profile.name),[...uses,!uses.length && h("p",{class:"ui-quiet"},"아직 로그인하지 않았습니다."),
            accounts.length > 1 && h("p",{class:"ui-quiet"},"한 프로필에 연결한 계정은 실행 중에 서로의 로그인을 읽을 수 있습니다. 확실히 나누려면 다른 프로필을 쓰세요."),
        ],{...(profile.separate ? {hint:"Plugin, Skill, MCP 설정을 따로 씁니다."} : {}),actions:[
            button("계정 연결",() => void connect(data,profile),{blocked,data:{key:"connect:" + profile.name}}),
            more(profile.name + " 프로필 메뉴","profile:" + profile.name,() => [{label:profile.separate ? "홈 폴더 설정 공유" : "설정 분리",run:separate}])]});
    }
    function resumeTable(resume: List["resume"]) {
        const rows = (Object.keys(names) as Runtime[]).map(runtime => {
            const r = resume[runtime];
            return [names[runtime],r.kept === "profile" ? "프로필" : "계정별 컨테이너 폴더",
                r.survivesContainer ? "이어갈 수 있음" : "파일만 남고 이어갈 수 없음",
                r.otherAccount ? "가능" : "확인되지 않음",r.readsRenewedLogin ? "읽음" : "대화 재개 필요"];
        });
        return details("대화를 이어갈 수 있는 범위",[h("div",{class:"acct-more"},
            table(["CLI","대화 파일 위치","컨테이너를 새로 만들면","다른 계정으로 이어가기","실행 중 갱신된 로그인"],rows,"대화를 이어갈 수 있는 범위"),
            h("p",{class:"ui-quiet"},"끝난 Docker 세션의 '대화 이어가기'는 CLI가 알려 준 대화 하나를 그 대화를 시작한 계정으로 엽니다. "
                + "이 컴퓨터에서 직접 실행한 세션은 컴퓨터에 지금 로그인된 계정으로 엽니다. "
                + "대화를 시작할 때 계정을 확인했고 지금 로그인이 그 계정이 아니면 열지 않지만, API 키를 쓰는 경우처럼 계정을 확인하지 못했으면 그대로 엽니다."),
            h("p",{class:"ui-quiet"},"Antigravity는 대화를 알려 주지 않아 마지막 대화를 엽니다. CLI 안의 목록에는 이 프로필의 다른 계정 대화도 나오며, 거기서 직접 고르면 CCC는 계정을 확인하거나 막지 않습니다."))]);
    }

    /** Finds the button that was drawn again. If what it was about is gone, the first button of the same card gets the focus. */
    function refocus(gone: HTMLElement) {
        const again = [...page.querySelectorAll<HTMLElement>("[data-key]")].find(e => e.dataset.key === gone.dataset.key);
        const card = gone.closest<HTMLElement>("[data-card]")?.dataset.card ?? "";
        (again ?? cards.get(card)?.element.querySelector<HTMLElement>("[data-key]"))?.focus({preventScroll:true});
    }
    /** Unchanged cards stay in place, so the focus survives an update. The cards wait while a menu in them is open. */
    function draw() {
        const now = accounts.value();
        if (!now || page.querySelector(".ui-menu:popover-open")) return;
        const {data,warning} = now, waiting = usage.value() === undefined;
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
            return card("r:" + real.key,[real,data.accounts.find(a => a.id === real.account),warning,alone,waiting && !real.usage],
                () => realRow(data,real,warning,alone,waiting && !real.usage));
        });
        const places = data.logins, shown = data.real.map(r => ({...r,usage:undefined}));
        const inside = data.profiles.map(p => card("p:" + p.name,[p,data.accounts.filter(a => p.accounts.includes(a.id)),places,shown],() => profileCard(data,p)));
        if (!rows.length) rows.push(empty("아직 로그인한 계정이 없습니다.",{action:{label:"계정 추가",run:() => void add()}}));
        fill(people,rows);
        fill(profiles,[...inside,card("resume",data.resume,() => resumeTable(data.resume))]);
        for (const [id,{element}] of cards) if (!element.isConnected) cards.delete(id);
        if (held && !held.isConnected) refocus(held);
    }
    function fill(host: HTMLElement, wanted: HTMLElement[]) {
        for (const [i,element] of wanted.entries()) if (host.childNodes[i] !== element) host.insertBefore(element,host.childNodes[i] ?? null);
        while (host.childNodes.length > wanted.length) host.lastChild!.remove();
    }
    return reading.panel({
        setVisible:question.setVisible,
        setScope(next) { scope = next; },
        dirty:() => editing > 0,
        dispose() {
            question.dispose();
            page.remove();
        },
    });
};
