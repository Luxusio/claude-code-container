import "./panel.css";
import { RequestError, type App, type Panel, type PanelModule, type Scope } from "../app/contract";
import { explain } from "../app/errors";
import { badge, button, details, dot, effects, empty, field, form, h, iconButton, input, loading, menu, notice, section, select, table, timeText,
    type Child, type Field, type MenuItem } from "../ui";
import { profileName } from "./parts/profile";
import { questions } from "./parts/question";
import { remainingUsage, type Remaining } from "./parts/usage";
import { effectOf, names, place, pools, renewals, type Fact, type Runtime } from "./words";

interface Account {
    id: string; runtime: Runtime; alias: string; sources: string[]; renewal?: "host" | "cli"; state: "ready" | "changed" | "login"; expired?: boolean;
    renewalFailedAt?: number; sessions: number; limit?: {until?: number}; usage?: Remaining;
}
interface Profile { name: string; accounts: string[]; separate: boolean; connected: Runtime[]; routed: Runtime[] }
interface Login {
    runtime: Runtime; source: string; stable: boolean; renewal: "host" | "cli"; expired?: boolean; renewalFailedAt?: number; account?: string;
    connected: boolean; usage?: Remaining;
}
interface Resume { kept: "profile" | "container"; survivesContainer: boolean; otherAccount: boolean; readsRenewedLogin: boolean }
interface List { accounts: Account[]; logins: Login[]; profiles: Profile[]; resume: Record<Runtime,Resume> }
interface Preview { stamp: string; effects: Fact[] }
type Change = {kind: string} & Record<string,unknown>;

const fixInField = ["invalid","name-taken"];

export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, first: Scope): Panel => {
    let scope = first ?? {}, visible = false, disposed = false, stale = true, editing = 0, warning = 20;
    let list: List | undefined, failed: unknown;
    const question = questions();
    const running: {accountList?: AbortController; accountUsage?: AbortController} = {};
    /** `usageDue`: the usage still has to be asked for once. `lists` counts the lists that arrived. */
    let usageDue = false, lists = 0;
    const problem = h("div",{class:"ui-stack"}), content = h("div",{},loading()), cards = new Map<string,{key: string; element: HTMLElement}>();
    const page = h("div",{class:"acct"},h("div",{class:"acct-top"},
        h("p",{class:"ui-quiet"},"여기서 연결한 계정은 Docker 컨테이너의 세션이 씁니다. 이 컴퓨터에서 직접 실행하는 세션은 컴퓨터에 로그인된 계정을 씁니다."),
        button("프로필 만들기",() => void create()),button("사용량 확인",() => load("accountUsage"))),problem,content);
    root.append(page);

    /** A newer request replaces only one of the same kind. The usage can take long, and events load the list meanwhile. */
    async function load(action: "accountList" | "accountUsage"): Promise<void> {
        running[action]?.abort();
        const current = running[action] = new AbortController(), before = lists;
        if (action === "accountList") stale = false;
        else usageDue = false;
        try {
            const answer = await app.request<List>(action,{},current.signal);
            if (current.signal.aborted) return;
            // The usage is known now, but the rest of this answer can be older than the list on screen.
            if (action === "accountUsage" && lists !== before) return void await load("accountList");
            list = answer;
            failed = undefined;
            if (action === "accountList") lists++;
        } catch (error) {
            if (current.signal.aborted) return;
            failed = error;
        }
        draw();
        if (usageDue && visible && !failed) void load("accountUsage");
    }
    function stopLoading() {
        running.accountList?.abort();
        running.accountUsage?.abort();
    }
    async function reload() {
        usageDue = true;
        // Only decides when a number is marked. Without it the usual limit applies.
        void app.request<{usage?: {warningPercent?: number}}>("settingsRead").then(s => {
            warning = s.usage?.warningPercent ?? warning;
            draw();
        },() => undefined);
        await load("accountList");
    }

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
            const {told} = await app.change({about,done:() => "적용했습니다.",
                run:send => send("accountApply",{change,stamp:preview.stamp,requestId:crypto.randomUUID()})});
            if (!told) app.say("적용했습니다.");
        } catch (error) {
            if (!(error instanceof RequestError) || !["unsure","defect"].includes(error.kind)) throw error;
            app.failed(error,{check:here(reload)});
        }
        void load("accountList");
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
        const chosen = select(choices.map(({login,usable}) => ({value:key(login),label:names[login.runtime] + " · " + place(login.source),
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
    /** Opens the CLI of the profile without choosing an account. Its own login screen does the rest. */
    async function signIn(profile: string, runtime: Runtime) {
        const signal = question.next();
        try {
            const {projects} = await app.request<{projects: {id: string; name: string; archived?: boolean}[]}>("projectList");
            if (signal.aborted) return;
            const open = projects.filter(p => !p.archived), project = open.find(p => p.id === scope.project) ?? open[0];
            if (!project) return app.say("먼저 프로젝트를 추가하세요.");
            const otherwise = runtime === "antigravity" ? "" : " 로그인 화면이 나오지 않으면 "
                + (runtime === "codex" ? "/logout을 입력한 뒤 다시 여세요." : "/login을 입력하세요.");
            const text = "프로젝트 " + project.name + "의 Docker 컨테이너에서 프로필 " + profile + "의 " + names[runtime]
                + "를 엽니다. 거기서 로그인한 뒤 이 화면에서 상태를 확인하세요." + otherwise;
            if (!await app.confirm({title:names[runtime] + " 로그인",action:"열기",text,signal})) return;
            const params = {project:project.id,environment:"docker",runtime,profile,signIn:true,
                client:crypto.randomUUID(),requestId:crypto.randomUUID(),cols:100,rows:30};
            const {value:{id},told} = await app.change({about:names[runtime] + " 로그인",
                done:() => "프로젝트 " + project.name + "에 로그인할 세션을 열었습니다. 왼쪽 목록에서 고르세요.",
                run:send => send<{id: string}>("sessionStart",params)});
            // Who went on to something else stays there.
            if (!told) app.select({project:project.id,session:id});
        } catch (error) { app.failed(error); }
    }

    function more(label: string, key: string, items: () => MenuItem[]) {
        const opener = iconButton("more",label,undefined,{data:{key}});
        const around = h("span",{},opener);
        // An update waits while a menu is open, so it is drawn now.
        menu(opener,items).addEventListener("toggle",event => { if ((event as ToggleEvent).newState === "closed") draw(); });
        return around;
    }
    /** What is known about a stored login, without asking anyone. */
    function health({expired,renewalFailedAt}: Pick<Account,"expired" | "renewalFailedAt">) {
        if (renewalFailedAt !== undefined) return {failed:true,text:"갱신 실패 (" + timeText(renewalFailedAt) + ")" + (expired ? " · 로그인 만료됨" : "")};
        return {failed:false,text:expired ? "로그인 만료됨 · 다음에 쓸 때 갱신" : "로그인 저장됨"};
    }
    const elsewhere = (runtime: Runtime) => h("p",{class:"ui-quiet"},"이 컴퓨터에서 " + names[runtime] + " CLI로 다시 로그인하세요.");
    const left = (usage?: Remaining) => usage ? remainingUsage(usage,warning) : h("span",{class:"ui-quiet"},"사용량을 아직 확인하지 않음");

    function accountItem(data: List, profile: Profile, account: Account, index: number) {
        const {failed,text} = health(account), ready = account.state === "ready", trouble = !ready || failed;
        // The place where a sign-in helps, and a sign-in that already happened there.
        const signInAt = account.sources.find(source => source !== "mac");
        const fresh = data.logins.find(l => l.account === account.id && !l.connected && account.sources.includes(l.source));
        const use = () => review({kind:"connect",profile:profile.name,runtime:account.runtime,source:fresh!.source,alias:account.alias},account.alias + "에 새 로그인 사용");
        const order = () => review({kind:"order",profile:profile.name,accounts:[account.id,...profile.accounts.filter(id => id !== account.id)]},
            account.alias + "을(를) 먼저 선택");
        const release = () => review({kind:"disconnect",profile:profile.name,account:account.id},account.alias + " 연결 해제","연결 해제",true);
        const key = profile.name + ":" + account.id;
        const status = !ready ? badge(account.state === "login" ? "로그인 필요" : "다른 계정으로 바뀜","wait")
            : failed ? badge(text,"wait") : account.limit && badge("한도 도달","wait");
        const limit = account.limit && "자동 선택에서 제외됩니다" + (account.limit.until ? " · " + timeText(account.limit.until) + "까지" : "") + ".";
        const origin = [ready && !failed && text,account.sources.map(place).join(", ") || "로그인 위치 없음",account.renewal && renewals[account.renewal]];
        return h("div",{class:"acct-item"},h("div",{class:"acct-head"},dot(trouble || account.limit ? "wait" : "good"),h("b",{},account.alias),
            h("span",{class:"ui-quiet"},names[account.runtime] + (account.sessions ? " · 세션 " + account.sessions + "개 실행 중" : "")),status,
            h("span",{class:"acct-grow"}),
            fresh ? button("새 로그인 사용",use,{data:{key:"use:" + key}})
                : signInAt && trouble && button("로그인",() => signIn(signInAt,account.runtime),{data:{key:"login:" + key}}),
            more(account.alias + " 메뉴","menu:" + key,() => [...(index > 0 ? [{label:"먼저 선택",run:order}] : []),{label:"이름 변경",run:() => rename(account)},
                {label:"연결 해제",danger:true,run:release}])),
        limit && h("p",{class:"ui-quiet"},limit),left(account.usage),h("span",{class:"ui-quiet"},origin.filter(Boolean).join(" · ")),
        !signInAt && trouble && elsewhere(account.runtime));
    }
    function profileCard(data: List, profile: Profile) {
        const accounts = profile.accounts.map(id => data.accounts.find(a => a.id === id)).filter(a => a !== undefined);
        const blocked = offered(data,profile).some(o => o.usable) ? ""
            : "연결할 수 있는 로그인이 없습니다. 먼저 이 컴퓨터나 이 프로필의 세션에서 로그인하세요.";
        const separate = () => review({kind:"separate",profile:profile.name,separate:!profile.separate},
            profile.name + (profile.separate ? " 설정을 홈 폴더와 공유" : " 설정 분리"));
        return section(profileName(profile.name),[
            ...profile.routed.map(runtime => h("p",{},names[runtime] + "는 환경 변수 " + pools[runtime] + "가 계정을 고릅니다. 여기에 계정을 연결하면 연결이 우선합니다.")),
            !accounts.length && !profile.routed.length && h("p",{class:"ui-quiet"},"연결한 계정이 없습니다. 이 프로필 자체 로그인을 그대로 씁니다."),
            ...accounts.map((account,index) => accountItem(data,profile,account,index)),
            accounts.length > 1 && h("p",{class:"ui-quiet"},"이 프로필의 Docker 세션은 한 컨테이너에서 같은 사용자로 실행됩니다. 서로의 단기 인증을 읽을 수 있으므로, 계정을 확실히 나누려면 다른 프로필을 쓰세요."),
        ],{hint:profile.separate ? "별도 설정을 씁니다." : "홈 폴더와 설정을 공유합니다.",actions:[
            button("계정 연결",() => void connect(data,profile),{blocked,data:{key:"connect:" + profile.name}}),
            more(profile.name + " 프로필 메뉴","profile:" + profile.name,() => [{label:profile.separate ? "홈 폴더 설정 공유" : "설정 분리",run:separate}])]});
    }
    function freeLogins(logins: Login[]) {
        return section("연결하지 않은 로그인",logins.map(login => {
            const {failed,text} = health(login), again = login.source !== "mac" && (login.expired || login.usage?.state === "login");
            return h("div",{class:"acct-item"},h("div",{class:"acct-head"},dot(failed || again ? "wait" : "off"),h("b",{},names[login.runtime]),
                h("span",{class:"ui-quiet"},place(login.source) + (failed ? "" : " · " + text)),failed && badge(text,"wait"),h("span",{class:"acct-grow"}),
                again && button("로그인",() => signIn(login.source,login.runtime),{data:{key:"login:" + login.source + ":" + login.runtime}})),
            left(login.usage),login.source === "mac" && failed && elsewhere(login.runtime),
            !login.stable && h("p",{class:"ui-quiet"},"어느 계정인지 아직 알 수 없습니다. 그 프로필에서 CLI를 한 번 실행하세요."));
        }),{hint:"프로필의 '계정 연결'에서 고를 수 있습니다."});
    }
    function resumeTable(resume: List["resume"]) {
        const rows = (Object.keys(names) as Runtime[]).map(runtime => {
            const r = resume[runtime];
            return [names[runtime],r.kept === "profile" ? "프로필" : "계정별 컨테이너 폴더",r.survivesContainer ? "파일이 남음" : "파일이 사라짐",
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
        const again = [...content.querySelectorAll<HTMLElement>("[data-key]")].find(e => e.dataset.key === gone.dataset.key);
        const card = gone.closest<HTMLElement>("[data-card]")?.dataset.card ?? "";
        (again ?? cards.get(card)?.element.querySelector<HTMLElement>("[data-key]"))?.focus({preventScroll:true});
    }
    /** Unchanged cards stay in place, so the focus survives an update. The cards wait while a menu in them is open. */
    function draw() {
        if (disposed || !visible) return;
        const shown = failed === undefined ? undefined : explain(failed);
        problem.replaceChildren(...shown ? [notice(shown,{again:reload,check:reload})] : []);
        if (!list) return content.replaceChildren(...shown ? [] : [loading()]);
        if (content.querySelector(".ui-menu:popover-open")) return;
        const data = list, free = data.logins.filter(l => !l.account), wanted: HTMLElement[] = [];
        const card = (id: string, about: unknown, build: () => HTMLElement) => {
            const key = JSON.stringify(about);
            if (cards.get(id)?.key !== key) cards.set(id,{key,element:build()});
            const {element} = cards.get(id)!;
            element.dataset.card = id;
            wanted.push(element);
        };
        const places = data.logins.map(login => ({...login,usage:undefined}));
        for (const p of data.profiles) card("p:" + p.name,[p,data.accounts.filter(a => p.accounts.includes(a.id)),places,warning],() => profileCard(data,p));
        if (!data.profiles.length) wanted.push(empty("프로필이 없습니다.",{action:{label:"프로필 만들기",run:create}}));
        if (free.length) card("free",[free,warning],() => freeLogins(free));
        card("resume",data.resume,() => resumeTable(data.resume));
        const held = document.activeElement instanceof HTMLElement && content.contains(document.activeElement) ? document.activeElement : undefined;
        for (const [i,element] of wanted.entries()) if (content.childNodes[i] !== element) content.insertBefore(element,content.childNodes[i] ?? null);
        while (content.childNodes.length > wanted.length) content.lastChild!.remove();
        for (const [id,{element}] of cards) if (!element.isConnected && !wanted.includes(element)) cards.delete(id);
        if (held && !held.isConnected) refocus(held);
    }
    const off = app.onEvents(["account.changed","session.started","session.ended"],() => {
        stale = true;
        if (visible) void load("accountList");
    });
    return {
        setVisible(next) {
            if (visible === next) return;
            visible = next;
            question.setVisible(next);
            if (!next) {
                stopLoading();
                stale = true;
                return;
            }
            draw();
            if (stale) void reload();
        },
        setScope(next) { scope = next; },
        dirty:() => editing > 0,
        dispose() { disposed = true; question.dispose(); stopLoading(); off(); page.remove(); },
    };
};
