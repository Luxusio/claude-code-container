import { RequestError, type PanelModule } from "../app/contract";

type Runtime = "claude" | "codex" | "antigravity";
interface Usage { state: "ready" | "unsupported" | "failed" | "login" | "limited"; checkedAt: number; measuredAt?: number; windows: {label: string; remaining: number; reset?: number}[] }
interface Account { id: string; runtime: Runtime; alias: string; sources: string[]; renewal?: "host" | "cli"; state: "ready" | "changed" | "login"; expired?: boolean; renewalFailedAt?: number; sessions: number; limit?: {until?: number}; usage?: Usage }
interface Profile { name: string; accounts: string[]; separate: boolean; connected: Runtime[]; routed: Runtime[] }
interface Login { runtime: Runtime; source: string; stable: boolean; renewal: "host" | "cli"; expired?: boolean; renewalFailedAt?: number; account?: string; connected: boolean; usage?: Usage }
interface Resume { kept: "profile" | "container"; survivesContainer: boolean; otherAccount: boolean; readsRenewedLogin: boolean }
interface List { accounts: Account[]; logins: Login[]; profiles: Profile[]; resume: Record<Runtime, Resume> }
interface Preview { stamp: string; effects: {fact: string; values?: string[]}[] }
type Change = {kind: string} & Record<string, unknown>;

const names: Record<Runtime, string> = {claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
const place = (source: string) => source === "mac" ? "이 Mac의 로그인" : "Profile " + source + "의 로그인";
const states = {ready:"로그인 저장됨",changed:"다른 계정으로 바뀜",login:"로그인 필요"};
const pools: Record<Runtime, string> = {claude:"CCC_CLAUDE_ACCOUNTS",codex:"CCC_CODEX_ACCOUNTS",antigravity:"CCC_AGY_ACCOUNTS"};
const renewals = {host:"이 컴퓨터에서 한 번만 갱신",cli:"컨테이너 안의 CLI가 갱신"};
const missing = {ready:"",unsupported:"사용량 조회를 지원하지 않는 로그인",failed:"조회 실패. 한도에 도달했다는 뜻은 아닙니다",login:"다시 로그인해야 조회할 수 있음",limited:"조회 횟수 제한. 잠시 뒤 다시 확인하세요"};
const facts: Record<string, (value: string) => string> = {
    "same-login":v => "이미 연결한 " + v + "과(와) 같은 계정입니다. 하나로 합치고 한도와 세션 수를 함께 셉니다.",
    "replaces-login":v => "이 자리에 있던 " + v + " 계정의 연결을 대신합니다. CCC가 옮겨 보관하던 로그인이면 지워지므로, 다시 쓰려면 새로 로그인해야 합니다.",
    "chooses-connected":v => "이제 이 Profile의 새 " + v + " 세션은 연결한 계정 중에서만 고릅니다. Profile 자체 로그인도 쓰려면 따로 연결하세요.",
    "renewal-host":() => "로그인은 이 컴퓨터에서 갱신하고 세션에는 단기 인증만 전달합니다.",
    "renewal-cli":() => "로그인은 컨테이너 안의 CLI가 직접 갱신합니다. 여러 세션이 동시에 만료되면 한 세션이 실패할 수 있습니다.",
    "login-moves":v => "Profile " + v + "의 Codex 로그인 파일(auth.json)을 컨테이너가 볼 수 없는 이 컴퓨터의 폴더로 옮깁니다. 지금 이 로그인으로 실행 중인 Codex가 있으면 먼저 끝내세요. 끝내지 않으면 다시 로그인해야 할 수 있습니다.",
    "login-copy":() => "그 Profile에는 스스로 갱신할 수 없는 단기 인증만 남깁니다. Claude 세션, Shell, 스크립트에서 부른 Codex는 이 인증을 쓰며, 이 Profile의 Docker 세션이나 Shell을 CCC로 새로 열 때 만료된 인증을 갱신합니다. 갱신이 늦어지면 기다리지 않고 엽니다.",
    "login-back":() => "연결을 해제하면 로그인 파일을 원래 자리로 돌려놓습니다. 그 자리에 다른 로그인이 있으면 해제하기 전에 알려 드립니다. 이전 버전의 CCC로 돌아가려면 먼저 연결을 해제하세요. 그대로 돌아가면 단기 인증이 끝난 뒤 다시 로그인해야 합니다.",
    "login-returns":v => "옮겨 보관하던 Codex 로그인 파일을 Profile " + v + "에 돌려놓습니다. 이후에는 컨테이너 안의 Codex가 갱신합니다. 실행 중인 Codex 세션은 지금 받은 인증이 끝나면 새로 시작해야 할 수 있습니다.",
    "login-newer":v => "Profile " + v + "에 같은 계정으로 새로 로그인한 파일이 있어 그것을 남깁니다. 옮겨 보관하던 이전 로그인은 지웁니다.",
    "login-waits":v => "Profile " + v + "에 지금 다른 로그인이 있어 그것을 그대로 두고, 옮겨 보관하던 로그인은 이 컴퓨터에 남겨 둡니다. 그 다른 로그인에서 로그아웃하면 남겨 둔 로그인을 다시 쓰고, 다른 로그인을 계정으로 연결하면 남겨 둔 로그인을 지웁니다.",
    "login-dropped":v => "Profile " + v + "에서 연결을 해제할 때 이 컴퓨터에 남겨 둔 다른 계정의 로그인을 지웁니다. 그 계정을 다시 쓰려면 새로 로그인해야 합니다.",
    "login-stays":() => "저장된 로그인은 지우거나 바꾸지 않습니다.",
    "running-stay":() => "실행 중인 세션의 계정은 바뀌지 않습니다.",
    "own-login-again":v => "새 " + v + " 세션은 다시 이 Profile 자체 로그인을 씁니다.",
    "home-servers-leave":v => "홈 폴더에서 복사한 MCP 서버를 이 Profile에서 뺍니다: " + v,
    "home-servers-return":v => "홈 폴더의 MCP 서버를 이 Profile에도 다시 복사합니다: " + v,
    "own-servers-stay":v => "이 Profile에 남는 MCP 서버: " + v + ". 필요 없으면 분리한 뒤 세션에서 지우세요.",
    "own-servers-leave":() => "이 Profile에만 등록한 Claude MCP 서버는 다음 시작 때 지워집니다.",
    "own-folders":() => "Codex Skill 폴더와 Antigravity 폴더도 바뀝니다. 기존 폴더의 내용은 지우지 않습니다.",
    "container-replaced":() => "이 Profile의 컨테이너는 세션을 모두 끝낸 뒤 다시 만들어야 합니다. 그 전에는 새 세션이 시작되지 않을 수 있습니다.",
    "antigravity-separate":() => "별도 설정을 쓰는 동안에는 Antigravity에 이 Profile용으로 따로 로그인해야 합니다.",
    "folder-created":() => "빈 Profile을 만듭니다. Plugin, Skill, MCP는 처음부터 다른 Profile과 나뉩니다. 첫 세션에서 로그인하세요.",
};
const codes: Record<string, string> = {
    changed:"미리 본 뒤 상태가 바뀌었습니다. 내용을 다시 확인하세요.",
    unconfirmed:"적용 여부를 확인하지 못했습니다. 아래 목록에서 현재 상태를 확인하세요.",
    "account-renewal":"CCC가 보관한 로그인을 지금 갱신하고 있습니다. 잠시 뒤 다시 시도하세요.",
    "account-login":"여기에 쓸 수 있는 로그인이 없습니다. 먼저 로그인하세요.",
    "account-unidentified":"어느 계정인지 아직 알 수 없습니다. 그 Profile에서 CLI를 한 번 실행한 뒤 다시 시도하세요.",
    unsupported:"이 로그인은 컨테이너만 갱신할 수 있어 자기 Profile에서만 쓸 수 있습니다.",
    conflict:"이미 쓰는 Profile 이름입니다.",
    "older-server":"이전 버전의 CCC 서버가 이 프로젝트를 맡고 있습니다. 그 서버를 끝낸 뒤 다시 시도하세요.",
    invalid:"소문자, 숫자, 점, 하이픈, 밑줄로 64자까지 쓸 수 있습니다.",
    "state-unreadable":"저장된 계정 설정이 손상되어 그대로 두었습니다.",
};
// Styles are global in the page, so every name here starts with "acct".
const style = `.acct{padding:16px;overflow:auto;height:100%;box-sizing:border-box;line-height:1.5}
.acct :is(h3,h4,p){margin:0}.acct section{border:1px solid var(--border,#414144);border-radius:8px;padding:14px;margin:12px 0}
.acct-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.acct-grow{flex:1 1 170px;min-width:0;overflow-wrap:anywhere}
.acct section>*+.acct-row{margin-top:10px}.acct small{color:var(--muted,#a5a5aa)}.acct-item{border-top:1px solid var(--border,#414144);padding:10px 0;margin-top:10px}
.acct-bad{color:#ffb4a8}.acct-window{display:grid;grid-template-columns:minmax(80px,auto) minmax(60px,180px) auto;gap:10px;align-items:center;justify-content:start}
.acct meter{width:100%}.acct details{margin-top:14px}.acct section.acct-preview{border-color:#8db7fb}.acct ul{margin:8px 0;padding-left:20px}
.acct :is(button,input,select){font:inherit;padding:4px 10px;border:1px solid var(--border,#5a5a5e);border-radius:6px}.acct table{border-collapse:collapse;margin-top:8px;display:block;overflow-x:auto}.acct :is(td,th){text-align:left;padding:4px 14px 4px 0;font-weight:400}`;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
}
function row(...nodes: Node[]) { const node = element("div","","acct-row"); node.append(...nodes); return node; }
const time = (at: number) => new Date(at).toLocaleString("ko-KR",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});

export const mount: PanelModule["mount"] = (root, app, first) => {
    const css = element("style",style), page = element("div","","acct");
    root.append(css,page);
    let scope = first ?? {};
    let visible = false, disposed = false, stale = true, busy = false, list: List | undefined;
    /** `problem`: why a change failed. `failed`: why the list or the usage could not be read. */
    let problem = "", failed = "";
    const running: {accountList?: AbortController; accountUsage?: AbortController} = {};
    /** `usageDue`: the usage still has to be asked for once. `lists` counts the lists that arrived. */
    let usageDue = false, lists = 0;
    let pending: {change: Change; title: string; preview: Preview; requestId: string} | undefined;
    const typed = new Map<string,string>();

    const explain = (error: unknown) => error instanceof RequestError ? codes[error.code] ?? error.message : "서버에 연결하지 못했습니다.";
    /** A newer request replaces only one of the same kind. The usage can take long, and events load the list meanwhile. */
    async function load(action: "accountList" | "accountUsage", afterUsage = false) {
        running[action]?.abort();
        const current = running[action] = new AbortController(), before = lists;
        if (action === "accountList") stale = false;
        else usageDue = false;
        try {
            const answer = await app.request<List>(action,{},current.signal);
            if (current.signal.aborted) return;
            // The usage is known now, but the rest of this answer can be older than the list on screen.
            if (action === "accountUsage" && lists !== before) return void await load("accountList",true);
            list = answer;
            failed = "";
            if (action === "accountList") {
                lists++;
                // The usage was asked for earlier. The user may still read why a change failed meanwhile.
                if (!afterUsage) problem = "";
            }
        } catch (error) {
            if (current.signal.aborted) return;
            failed = explain(error);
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
        await load("accountList");
    }
    async function ask(change: Change, title: string) {
        if (busy) return;
        busy = true;
        try { pending = {change,title,preview:await app.request<Preview>("accountPreview",{change}),requestId:crypto.randomUUID()}; problem = ""; }
        catch (error) { pending = undefined; problem = explain(error); }
        finally { busy = false; }
        draw();
        page.querySelector<HTMLElement>(".acct-preview button")?.focus();
    }
    async function apply() {
        if (!pending || busy) return;
        busy = true;
        draw();
        const {change,title,preview,requestId} = pending;
        let failure = "";
        try {
            await app.request("accountApply",{change,stamp:preview.stamp,requestId});
            pending = undefined;
            typed.clear();
            app.say("적용했습니다.");
        } catch (error) {
            failure = explain(error);
            pending = undefined;
            if (error instanceof RequestError && error.code === "changed") { busy = false; await ask(change,title); }
        } finally { busy = false; }
        await load("accountList");
        // The list loaded, but the user still has to read why the change failed.
        if (failure) { problem = failure; draw(); }
    }
    function button(text: string, run: () => void) { const node = element("button",text); node.type = "button"; node.disabled = busy; node.onclick = run; return node; }
    function field(key: string, label: string, initial = "") {
        const node = element("input");
        node.setAttribute("aria-label",label);
        node.dataset.key = key;
        node.placeholder = label;
        node.maxLength = 64;
        node.value = typed.get(key) ?? initial;
        node.oninput = () => { typed.set(key,node.value); };
        return node;
    }
    function usage(value: Usage | undefined) {
        const node = element("div");
        if (!value) { node.append(element("small","사용량을 아직 확인하지 않음")); return node; }
        for (const {label,remaining,reset} of value.windows) {
            const line = element("div","","acct-window"), meter = element("meter");
            meter.max = 100;
            meter.value = remaining;
            meter.setAttribute("aria-label",label + " 잔여량");
            line.append(element("span",label),meter,element("span",remaining + "% 남음" + (reset ? " · " + time(reset) + " 초기화" : " · 초기화 시각 미제공")));
            node.append(line);
        }
        if (value.state !== "ready") node.append(element("small",missing[value.state] + " · "));
        node.append(element("small","마지막 확인 " + time(value.checkedAt) + (value.windows.length && value.measuredAt && value.state !== "ready" ? " · 위 수치는 " + time(value.measuredAt) + " 기준" : "")));
        return node;
    }
    /** Opens the CLI of the profile without choosing an account. Its own login screen does the rest. */
    async function signIn(profile: string, runtime: Runtime) {
        try {
            const {projects} = await app.request<{projects: {id: string; name: string; archived?: boolean}[]}>("projectList");
            const open = projects.filter(p => !p.archived), project = open.find(p => p.id === scope.project) ?? open[0];
            if (!project) return app.say("먼저 프로젝트를 추가하세요.","error");
            if (!await app.confirm({title:names[runtime] + " 로그인",action:"열기",text:"프로젝트 " + project.name + "의 Docker 컨테이너에서 Profile " + profile + "의 " + names[runtime] + "를 엽니다. 거기서 로그인한 뒤 이 화면에서 상태를 확인하세요." + (runtime === "antigravity" ? "" : " 로그인 화면이 나오지 않으면 " + (runtime === "codex" ? "/logout을 입력한 뒤 다시 여세요." : "/login을 입력하세요."))})) return;
            const {id} = await app.request<{id: string}>("sessionStart",{project:project.id,environment:"docker",runtime,profile,signIn:true,client:crypto.randomUUID(),requestId:crypto.randomUUID(),cols:100,rows:30});
            app.select({project:project.id,session:id});
        } catch (error) { app.say(explain(error),"error"); }
    }
    /** What is known about a stored login, without asking anyone. */
    function health({expired,renewalFailedAt}: Pick<Account,"expired" | "renewalFailedAt">) {
        const failed = renewalFailedAt === undefined ? "" : "갱신 실패 (" + time(renewalFailedAt) + ")";
        return {failed,text:(expired ? "로그인 만료됨" + (failed ? "" : " · 다음에 쓸 때 갱신") : states.ready) + (failed && " · " + failed)};
    }
    function accountRow(data: List, profile: Profile, account: Account, index: number) {
        const node = element("div","","acct-item");
        const {failed,text} = health(account);
        const status = element("span",account.state !== "ready" ? states[account.state] : text,account.state === "ready" && !failed ? "" : "acct-bad");
        const title = element("div","","acct-grow");
        title.append(element("b",account.alias),document.createTextNode(" " + names[account.runtime] + " · "),status,document.createTextNode(" · 실행 중 " + account.sessions + "개"));
        const actions = [];
        // The place where a sign-in helps, and a sign-in that already happened there.
        const signInAt = account.sources.find(source => source !== "mac"), fresh = data.logins.find(l => l.account === account.id && !l.connected && account.sources.includes(l.source));
        if (fresh) actions.push(button("새 로그인 사용",() => void ask({kind:"connect",profile:profile.name,runtime:account.runtime,source:fresh.source,alias:account.alias},account.alias + "에 새 로그인 사용")));
        else if (signInAt && (account.state !== "ready" || failed)) actions.push(button("로그인",() => void signIn(signInAt,account.runtime)));
        if (index > 0) actions.push(button("먼저 선택",() => {
            const accounts = [account.id,...profile.accounts.filter(id => id !== account.id)];
            void ask({kind:"order",profile:profile.name,accounts},account.alias + "을(를) 먼저 선택");
        }));
        const key = "alias:" + profile.name + ":" + account.id;
        if (typed.has(key)) {
            const input = field(key,"계정 별칭",account.alias);
            actions.push(input,button("이름 저장",() => { if (input.value.trim()) void ask({kind:"rename",account:account.id,alias:input.value.trim()},"별칭을 " + input.value.trim() + "(으)로 변경"); }),
                button("취소",() => { typed.delete(key); draw(); }));
        } else actions.push(button("이름 변경",() => { typed.set(key,account.alias); draw(); }));
        actions.push(button("연결 해제",() => void ask({kind:"disconnect",profile:profile.name,account:account.id},account.alias + " 연결 해제")));
        if (account.limit) title.append(element("div","한도에 도달해 자동 선택에서 제외" + (account.limit.until ? " · " + time(account.limit.until) + "까지" : ""),"acct-bad"));
        node.append(row(title,...actions),element("small",(account.sources.map(place).join(", ") || "로그인 위치 없음") + (account.renewal ? " · " + renewals[account.renewal] : "")),usage(account.usage));
        if (!signInAt && (account.state !== "ready" || failed)) node.append(element("small","이 Mac에서 " + names[account.runtime] + " CLI로 다시 로그인하세요."));
        return node;
    }
    function profileCard(data: List, profile: Profile) {
        const node = element("section"), heading = element("h3",profile.name === "default" ? "default (기본)" : profile.name,"acct-grow");
        node.append(row(heading,element("small",profile.separate ? "별도 설정" : "홈 폴더와 설정 공유"),
            button(profile.separate ? "홈 폴더 설정 공유" : "설정 분리",() => void ask({kind:"separate",profile:profile.name,separate:!profile.separate},profile.name + (profile.separate ? " 설정을 홈 폴더와 공유" : " 설정 분리")))));
        const accounts = profile.accounts.map(id => data.accounts.find(a => a.id === id)).filter(a => a !== undefined);
        for (const runtime of profile.routed) node.append(element("p",names[runtime] + "는 환경 변수 " + pools[runtime] + "가 계정을 고릅니다. 여기에 계정을 연결하면 연결이 우선합니다."));
        if (!accounts.length && !profile.routed.length) node.append(element("small","연결한 계정이 없습니다. 이 Profile 자체 로그인을 그대로 씁니다."));
        accounts.forEach((account,index) => node.append(accountRow(data,profile,account,index)));
        if (accounts.length > 1) node.append(element("small","이 Profile의 Docker 세션은 한 컨테이너에서 같은 사용자로 실행됩니다. 서로의 단기 인증을 읽을 수 있으므로, 계정을 확실히 나누려면 다른 Profile을 쓰세요."));
        const choices = data.logins.filter(l => l.stable && !(l.account && profile.accounts.includes(l.account) && l.connected) && (l.renewal === "host" || l.source === profile.name));
        if (choices.length) {
            const select = element("select"), key = "connect:" + profile.name;
            select.setAttribute("aria-label",profile.name + "에 연결할 로그인");
            select.dataset.key = key + ":login";
            for (const login of choices) { const option = element("option",names[login.runtime] + " · " + place(login.source)); option.value = login.runtime + ":" + login.source; select.append(option); }
            if (typed.has(key + ":login")) select.value = typed.get(key + ":login")!;
            select.onchange = () => { typed.set(key + ":login",select.value); };
            const alias = field(key,"계정 별칭");
            node.append(row(select,alias,button("계정 연결",() => {
                const login = choices.find(l => l.runtime + ":" + l.source === select.value);
                if (!alias.value.trim()) { alias.focus(); return app.say("구분할 별칭을 입력하세요.","error"); }
                if (login) void ask({kind:"connect",profile:profile.name,runtime:login.runtime,source:login.source,alias:alias.value.trim()},alias.value.trim() + " 계정을 " + profile.name + "에 연결");
            })));
        }
        const elsewhere = data.logins.filter(l => l.stable && l.renewal === "cli" && l.source !== profile.name && l.source !== "mac");
        if (elsewhere.length) node.append(element("small","여기에 연결할 수 없음: " + elsewhere.map(l => names[l.runtime] + " · " + place(l.source)).join(", ") + ". 자기 Profile의 컨테이너만 갱신할 수 있는 로그인입니다."));
        return node;
    }
    function previewCard() {
        const node = element("section","","acct-preview"), effects = element("ul");
        node.append(element("h3",pending!.title),element("small","아직 적용하지 않았습니다."));
        for (const {fact,values} of pending!.preview.effects) effects.append(element("li",facts[fact]?.(values?.join(", ") ?? "") ?? fact));
        node.append(effects,row(button("적용",() => void apply()),button("취소",() => { pending = undefined; draw(); })));
        return node;
    }
    function resumeTable(data: List) {
        const node = element("details"), table = element("table");
        node.append(element("summary","대화를 이어갈 수 있는 범위"));
        const line = (tag: "th" | "td", ...cells: string[]) => { const tr = element("tr"); tr.append(...cells.map(text => element(tag,text))); table.append(tr); };
        line("th","CLI","대화 파일 위치","컨테이너를 새로 만들면","다른 계정으로 이어가기","실행 중 갱신된 로그인");
        for (const runtime of Object.keys(names) as Runtime[]) {
            const r = data.resume[runtime];
            line("td",names[runtime],r.kept === "profile" ? "Profile" : "계정별 컨테이너 폴더",r.survivesContainer ? "파일이 남음" : "파일이 사라짐",r.otherAccount ? "가능" : "확인되지 않음",r.readsRenewedLogin ? "읽음" : "대화 재개 필요");
        }
        node.append(table,element("p","끝난 Docker 세션의 '대화 이어가기'는 CLI가 알려 준 대화 하나를 그 대화를 시작한 계정으로 엽니다. 이 컴퓨터에서 직접 실행한 세션은 컴퓨터에 지금 로그인된 계정으로 엽니다. 대화를 시작할 때 계정을 확인했고 지금 로그인이 그 계정이 아니면 열지 않지만, API 키를 쓰는 경우처럼 계정을 확인하지 못했으면 그대로 엽니다. Antigravity는 대화를 알려 주지 않아 마지막 대화를 엽니다. CLI 안의 목록에는 이 Profile의 다른 계정 대화도 나오며, 거기서 직접 고르면 CCC는 계정을 확인하거나 막지 않습니다."));
        return node;
    }
    let composing = false, due = false;
    // Replacing a field while a Korean syllable is being composed would split it.
    page.addEventListener("compositionstart",() => { composing = true; });
    page.addEventListener("compositionend",() => { composing = false; if (due) setTimeout(draw); });
    function draw() {
        if (disposed || !visible) return;
        due = composing;
        if (due) return;
        const scroll = page.scrollTop, open = page.querySelector("details")?.open;
        const used = [...page.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-key]")].find(node => node === document.activeElement);
        const head = row(element("small","Profile과 계정 선택은 Docker 세션에 적용됩니다. 이 컴퓨터에서 직접 실행하는 Agent는 컴퓨터에 로그인된 계정을 씁니다.","acct-grow"),
            button("사용량 확인",() => {
                problem = "";
                void load("accountUsage");
            }));
        const nodes: Node[] = [head];
        for (const text of new Set([problem,failed])) if (text) {
            const alert = element("p",text,"acct-bad");
            alert.setAttribute("role","alert");
            nodes.push(alert);
        }
        if (pending) nodes.push(previewCard());
        if (!list) nodes.push(failed ? button("다시 시도",() => void reload()) : element("p","불러오는 중…"));
        else {
            const data = list;
            nodes.push(...data.profiles.map(profile => profileCard(data,profile)));
            const name = field("create","새 Profile 이름");
            nodes.push(row(name,button("Profile 만들기",() => { if (name.value) void ask({kind:"create",profile:name.value},name.value + " Profile 만들기"); })));
            const free = data.logins.filter(l => !l.account);
            if (free.length) {
                const section = element("section");
                section.append(element("h4","연결하지 않은 로그인"));
                for (const login of free) {
                    const item = element("div","","acct-item");
                    const {failed,text} = health(login), title = element("div",names[login.runtime] + " · " + place(login.source) + " · ","acct-grow");
                    title.append(element("span",text,failed ? "acct-bad" : ""));
                    item.append(row(title,...(login.source !== "mac" && (login.expired || login.usage?.state === "login") ? [button("로그인",() => void signIn(login.source,login.runtime))] : [])));
                    if (login.source === "mac" && failed) item.append(element("small","이 Mac에서 " + names[login.runtime] + " CLI로 다시 로그인하세요."));
                    if (!login.stable) item.append(element("small","어느 계정인지 아직 알 수 없습니다. 그 Profile에서 CLI를 한 번 실행하세요."));
                    item.append(usage(login.usage));
                    section.append(item);
                }
                nodes.push(section);
            }
            nodes.push(resumeTable(data));
        }
        page.replaceChildren(...nodes);
        const details = page.querySelector("details");
        if (details && open) details.open = true;
        // An answer that arrives while the user types must not take the field away.
        const same = used && [...page.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-key]")].find(node => node.dataset.key === used.dataset.key);
        same?.focus({preventScroll:true});
        if (used instanceof HTMLInputElement && same instanceof HTMLInputElement) same.setSelectionRange(used.selectionStart,used.selectionEnd);
        page.scrollTop = scroll;
    }
    const off = app.onEvents(["account.changed","session.started","session.ended"],() => {
        stale = true;
        // Redrawing now would take the text field away from the user.
        if (visible && !busy && !page.contains(document.activeElement)) void load("accountList");
    });
    return {
        setVisible(next) {
            if (visible === next) return;
            visible = next;
            if (!next) {
                stopLoading();
                stale = true;
                return;
            }
            draw();
            if (stale) void reload();
        },
        setScope(next) { scope = next; },
        dirty:() => pending !== undefined || [...typed].some(([key,value]) => value.trim() !== "" && !key.endsWith(":login") && !key.startsWith("alias:")),
        dispose() { disposed = true; stopLoading(); off(); page.remove(); css.remove(); },
    };
};
