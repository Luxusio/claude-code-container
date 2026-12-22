import { RequestError, type App, type PanelModule } from "../app/contract";
import { add, area, button, css, input, select, time } from "./dom";
import { visualEditor } from "./editor";
import { stateText, type Catalog, type Choices, type Definition, type Json, type Problem, type RuleDetail, type RuleSummary, type RunDetail, type RunSummary, type Sent, type StepDefinition } from "./model";

const empty = (): Definition => ({trigger:{type:"manual",settings:{}},steps:[],limit:3});
const noChoices: Choices = {checkouts:[],repositories:[],profiles:[],accounts:[]};
const runtimes: Record<string,string> = {claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
interface Accounts { accounts: {id: string; runtime: string; alias: string}[]; profiles: {name: string; accounts: string[]}[] }
type View = "edit" | "code" | "preview" | "runs";
/** What is being edited. `rule` is missing until it was saved once. */
interface Work { rule?: RuleDetail; requestId: string; name: string; project?: string; draft: Definition; saved: string; problems: Problem[]; sample?: string; startIn?: string }

/** Until the user writes an example, it follows the chosen event. */
function example({sample,draft:{trigger}}: Work) {
    const {event} = trigger.settings;
    return sample ?? JSON.stringify(trigger.type === "schedule" ? {scheduled:Date.now(),late:false} : trigger.type === "issue.assigned" ? {issue:{key:"ABC-123",title:"예시 이슈",url:"",status:"Open",fields:{}},connection:""} : trigger.type !== "event" ? {} : event === "git.changed" ? {checkout:"00000000-0000-4000-8000-000000000000",outside:true,head:"0000000",branch:"main",dirty:false} : String(event).startsWith("session.")
        ? {session:"00000000-0000-4000-8000-000000000000",runtime:"claude",known:true,exitCode:0} : {},null,2);
}

export const mount: PanelModule["mount"] = (root, app: App, scope) => {
    root.classList.add("auto");
    add(root,"style","",css);
    const side = add(root,"nav","auto-list"), main = add(root,"div","auto-main");
    side.setAttribute("aria-label","자동화 목록");
    let visible = false, disposed = false, turn = 0, stale = true;
    let rules: RuleSummary[] = [], projects: {id: string; name: string}[] = [], catalog: Catalog | undefined, choices = noChoices;
    let work: Work | undefined, view: View = "edit", run: string | undefined;
    let editor: {dispose(): void; show?(problems: Problem[]): void} | undefined;
    let project = scope.project;
    /** Shared by all forms and filled later. */
    const accounts: Choices["accounts"] = [];
    let accountsKnown = false;

    const text = (w: Work) => JSON.stringify([w.name,w.project,w.draft]);
    const dirty = () => !!work && text(work) !== work.saved;
    const failed = (error: unknown) => { if (!disposed) app.say(error instanceof RequestError || error instanceof Error ? error.message : "요청을 처리하지 못했습니다.","error"); };
    const problemsOf = (error: unknown) => (error instanceof RequestError ? (error.details as {problems?: Problem[]} | undefined)?.problems : undefined);
    /** A slower answer for something the user already left is dropped. */
    async function latest<T>(load: () => Promise<T>, show: (value: T) => void) {
        const mine = ++turn;
        try { const value = await load(); if (!disposed && mine === turn) show(value); }
        catch (error) { if (mine === turn) failed(error); }
    }
    let busy = false;
    /** One click, one request. */
    async function once(act: () => Promise<unknown>) {
        if (busy) return;
        busy = true;
        try { await act(); } catch (error) { const p = problemsOf(error); if (p && work) { work.problems = p; editor?.show?.(p); } failed(error); } finally { busy = false; }
    }

    async function list() {
        ({rules} = await app.request<{rules: RuleSummary[]}>("automationList"));
        if (!disposed) drawList();
    }
    /** Follows the list, because the form itself is not drawn again while somebody works in it. */
    let trouble: HTMLElement | undefined;
    function drawTrouble() {
        const text = rules.find(r => r.id === work?.rule?.id)?.trouble;
        if (!trouble) return;
        trouble.hidden = !text;
        trouble.textContent = text ? "이 자동화는 지금 스스로 시작하지 못합니다. " + text : "";
    }
    function drawList() {
        drawTrouble();
        side.replaceChildren();
        const bar = add(side,"div","auto-bar");
        button(bar,"새 자동화",() => leave(() => openWork({name:"새 자동화",project,draft:empty()})),"auto-primary");
        button(bar,"가져오기",() => leave(importing));
        button(bar,"전체 기록",() => leave(() => { close(); view = "runs"; run = undefined; void draw(); }));
        if (!rules.length) add(side,"p","auto-muted","자동화가 없습니다.");
        for (const r of rules) {
            const item = button(side,"",() => leave(() => void open(r.id)),"auto-rule");
            item.setAttribute("aria-pressed",String(work?.rule?.id === r.id));
            add(item,"b","",r.name);
            const place = projects.find(p => p.id === r.project)?.name ?? "모든 프로젝트";
            if (r.trouble) item.append(" "), add(item,"span","auto-problem","시작하지 못함");
            add(item,"small","",[r.enabled ? "켜짐" : "꺼짐",place,r.open ? `진행 ${r.open}` : "",r.failed ? `실패 ${r.failed}` : "",r.changed ? "적용 전 변경 있음" : "",r.next ? "다음 " + time(r.next) : ""].filter(Boolean).join(" · "));
        }
    }
    async function leave(next: () => void) {
        if (dirty() && !await app.confirm({title:"저장하지 않은 변경",text:"저장하지 않은 변경을 버릴까요?",action:"버리기",danger:true})) return;
        next();
    }
    function close() { editor?.dispose(); editor = undefined; work = undefined; }
    function openWork(value: {rule?: RuleDetail; name: string; project?: string; draft: Definition; problems?: Problem[]}, keep = false) {
        const sample = work?.rule?.id === value.rule?.id && work ? work.sample : undefined;
        work = {requestId:crypto.randomUUID(),problems:[],...value,saved:"",sample};
        work.saved = value.rule ? text(work) : "";
        if (!keep) { view = "edit"; run = undefined; }
        drawList();
        // What is on screen still belongs to the rule before.
        main.inert = true;
        void loadChoices().then(draw);
    }
    const adopt = (rule: RuleDetail, keep = false) => openWork({rule,name:rule.name,project:rule.project,draft:structuredClone(rule.definition ?? empty()),problems:rule.problems},keep);
    const open = (id: string) => latest(() => app.request<RuleDetail>("automationRead",{rule:id}),rule => adopt(rule));

    async function save() {
        const w = work!, {name,project,draft} = w;
        const rule = w.rule ? await app.request<RuleDetail>("automationSave",{rule:w.rule.id,revision:w.rule.revision,name,project,draft})
            : await app.request<RuleDetail>("automationCreate",{requestId:w.requestId,name,project,draft});
        // Typing went on while the answer was under way. Keep it.
        if (work === w) { const now = text(w); w.rule = rule; w.problems = rule.problems; w.saved = JSON.stringify([name,project,draft]); if (now === w.saved) void draw(); }
        await list();
        return rule;
    }
    const reviewing = ({id,grants,code}: StepDefinition) => ({title:"코드 검토: " + id,action:"검토함",text:"허용한 작업: " + (grants?.join(", ") || "없음") + "\n\n" + code});
    const sending = (sent: Sent[]) => ({title:"비밀 값과 함께 보내는 값",action:"확인함",
        text:"이 자동화는 Extension에 저장한 비밀 값을 아래 값과 함께 사용합니다. 나중에 저장하는 비밀 값도 같습니다. 모르는 서비스나 서버를 가리키는 값이면 취소하세요.\n\n"
            + sent.map(s => s.title + ": " + s.value + (s.usual ? " (Extension 설정: " + s.usual + ")" : "")).join("\n")});
    async function apply() {
        let rule = dirty() || !work!.rule ? await save() : work!.rule!;
        if (rule.problems.some(p => !p.warning)) { app.say("표시된 문제를 먼저 고치세요.","error"); return; }
        // The settings of an extension may have changed since the form was opened.
        const now = await app.request<RuleDetail>("automationRead",{rule:rule.id});
        if (now.revision === rule.revision) rule = now;
        if (rule.unread.length) {
            for (const {step,sent,hash} of rule.unread) {
                if (!await app.confirm(sent ? sending(sent) : reviewing(rule.definition!.steps.find(s => s.id === step)!))) return;
                rule = await app.request<RuleDetail>("automationReview",{rule:rule.id,hashes:[hash]});
            }
        }
        const applied = await app.request<RuleDetail>("automationActivate",{rule:rule.id,revision:rule.revision});
        // Shown last, because a click on the new buttons does nothing while this one still works.
        await list();
        adopt(applied);
        app.say("적용하고 켰습니다.");
    }

    function toolbar(w: Work) {
        const bar = add(main,"div","auto-bar");
        input(bar,"자동화 이름",w.name,v => { w.name = v; });
        select(bar,"프로젝트",[{id:"",label:"모든 프로젝트"},...projects.map(p => ({id:p.id,label:p.name}))],w.project ?? "",v => { w.project = v || undefined; void loadChoices().then(draw); });
        button(bar,"저장",() => once(save));
        button(bar,"적용하고 켜기",() => once(apply),"auto-primary");
        const {rule} = w;
        if (rule?.active) button(bar,rule.enabled ? "끄기" : "켜기",() => once(async () => {
            const next = await app.request<RuleDetail>("automationEnable",{rule:rule.id,enabled:!rule.enabled});
            Object.assign(rule,{enabled:next.enabled,revision:next.revision});
            await list(); void draw();
        }));
        // Neither the rule nor a start by hand names a project, and a step needs one.
        if (rule?.enabled && rule.needsProject) select(bar,"시작할 프로젝트",[{id:"",label:"시작할 프로젝트 선택"},...projects.map(p => ({id:p.id,label:p.name}))],w.startIn ?? "",v => { w.startIn = v; });
        if (rule?.enabled) button(bar,"직접 시작",() => once(async () => {
            if (rule.needsProject && !w.startIn) throw new Error("시작할 프로젝트를 선택하세요.");
            let input: Json;
            try { input = JSON.parse(example(w)) as Json; } catch { throw new Error("미리보기의 예시 내용이 올바른 JSON이 아닙니다."); }
            if (!await app.confirm({title:"직접 시작",text:"적용된 버전을 이 내용으로 실제 실행합니다.\n\n" + example(w).slice(0,2000),action:"실행"})) return;
            ({run} = await app.request<{run: string}>("automationStart",{rule:rule.id,requestId:crypto.randomUUID(),input,...(rule.needsProject ? {project:w.startIn} : {})}));
            view = "runs"; void draw();
        }));
        if (rule) button(bar,"삭제",() => once(async () => {
            if (!await app.confirm({title:"자동화 삭제",text:"새 이벤트를 받지 않습니다. 이미 시작한 실행과 기록은 남습니다.",action:"삭제",danger:true})) return;
            await app.request("automationDelete",{rule:rule.id});
            close(); await list(); void draw();
        }),"auto-danger");
        trouble = add(main,"p","auto-problem");
        trouble.setAttribute("role","status");
        drawTrouble();
        const tabs = add(main,"div","auto-bar");
        tabs.setAttribute("role","tablist");
        for (const [id,label] of [["edit","화면 편집"],["code","전체 코드"],["preview","미리보기"],["runs","실행 기록"]] as [View,string][]) {
            const tab = button(tabs,label,() => { view = id; run = undefined; void draw(); },view === id ? "auto-primary" : "");
            tab.setAttribute("role","tab"); tab.setAttribute("aria-selected",String(view === id));
        }
        if (rule) add(tabs,"span","auto-muted",rule.active ? `적용한 버전 ${rule.active}${rule.draft ? " · 적용 전 변경 있음" : ""}` : "아직 적용하지 않았습니다.");
    }
    function webhook(w: Work) {
        const {rule} = w;
        if (w.draft.trigger.type !== "webhook") return;
        const box = add(main,"section","auto-card");
        add(box,"b","","Webhook 주소");
        if (!rule?.webhook) { add(box,"p","auto-muted","저장하면 이 컴퓨터에서만 쓸 수 있는 주소가 만들어집니다."); return; }
        const moved: HTMLElement[] = [];
        if (rule.webhook.before) moved.push(
            add(box,"p","auto-problem","서버가 이전 포트를 쓸 수 없어 주소가 바뀌었습니다. 보통 다른 프로그램이 그 포트를 사용 중일 때 생깁니다. 보내는 쪽에 아래의 새 주소를 넣으세요."),
            add(box,"p","auto-muted","이전 주소: " + rule.webhook.before));
        add(box,"pre","",rule.webhook.url);
        if (rule.webhook.before) moved.push(button(box,"새 주소로 바꿨음",() => once(async () => { rule.webhook = (await app.request<RuleDetail>("automationWebhookMoved",{rule:rule.id})).webhook; void draw(); }),"auto-primary"));
        add(box,"p","auto-muted","POST로 보내고 X-CCC-Delivery에 전달 ID를 넣으세요. 같은 ID는 한 번만 실행합니다. 서버를 다시 켜도 주소는 보통 그대로입니다. 바뀌면 여기와 Inbox에 표시합니다.");
        const shown = add(box,"pre"); shown.hidden = true;
        button(box,rule.webhook.ready ? "비밀 값 다시 만들기" : "비밀 값 만들기",() => once(async () => {
            if (rule.webhook!.ready && !await app.confirm({title:"비밀 값 다시 만들기",text:"지금 쓰는 비밀 값은 바로 무효가 됩니다.",action:"다시 만들기",danger:true})) return;
            const {secret} = await app.request<{secret: string}>("automationWebhook",{rule:rule.id});
            // Whoever gets the new secret gets the new address with it. The server sees it the same way.
            rule.webhook = {url:rule.webhook!.url,ready:true};
            for (const e of moved) e.remove();
            shown.hidden = false; shown.textContent = "Authorization: Bearer " + secret + "\n(지금만 표시합니다)";
        }));
    }
    function codeView(w: Work) {
        add(main,"p","auto-muted","화면 편집과 같은 문서입니다. 여기서 복사하거나 고칠 수 있습니다.");
        const note = add(main,"p","auto-problem"), host = add(main,"div","auto-code");
        host.style.height = "60vh";
        const mine = turn;
        void import("../editor").then(({edit}) => {
            if (disposed || mine !== turn || !host.isConnected) return;
            editor = edit(host,"automation.json",JSON.stringify(w.draft,null,2),() => {
                try { w.draft = parsed((editor as unknown as {text(): string}).text()); note.textContent = ""; } catch { note.textContent = "JSON을 확인하세요. 아직 반영하지 않았습니다."; }
            });
        }).catch(failed);
    }
    function parsed(source: string): Definition {
        const value = JSON.parse(source) as Definition;
        // The server checks everything else. This is what the form needs to draw it.
        if (!value?.trigger?.settings || !Array.isArray(value.steps) || !value.steps.every(s => s && typeof s.id === "string" && typeof s.type === "string" && s.input && typeof s.input === "object")) throw new Error("자동화 문서가 아닙니다.");
        return value;
    }
    function importing() {
        close(); main.replaceChildren(); main.inert = false; drawList(); turn++;
        add(main,"h3","","자동화 가져오기");
        add(main,"p","auto-muted","전체 코드에서 복사한 내용을 붙여 넣으세요. 저장하고 코드를 검토해 켜기 전에는 실행하지 않습니다.");
        let source = "";
        area(main,"가져올 내용","",v => { source = v; },16);
        button(main,"열기",() => { try { openWork({name:"가져온 자동화",project,draft:parsed(source)}); } catch (error) { failed(error); } },"auto-primary");
    }
    function preview(w: Work) {
        add(main,"p","auto-muted","예시 이벤트로 실행할 내용을 보여줍니다. 세션 시작이나 외부 쓰기는 하지 않습니다.");
        area(main,"예시 이벤트 내용",example(w),v => { w.sample = v; },8);
        const result = add(main,"div");
        button(main,"미리보기",() => once(async () => {
            let data: Json;
            try { data = JSON.parse(example(w)) as Json; } catch { throw new Error("예시 이벤트가 올바른 JSON이 아닙니다."); }
            const type = w.draft.trigger.type === "event" ? String(w.draft.trigger.settings.event) : w.draft.trigger.type;
            const names = {ready:"실행 예정",skipped:"건너뜀",stops:"여기서 끝남",waits:"답변이나 시간을 기다림",later:"앞 단계 결과 필요",invalid:"문제 있음",unavailable:"미리보기 불가"};
            const {matches,steps} = await app.request<{matches: boolean; steps: {step: string; operation: string; effect: string; state: keyof typeof names; input?: Json; shows?: Json; text?: string; calls?: {operation: string; effect: string; input: Json; shows?: Json}[]}[]}>(
                "automationPreview",{...(w.rule ? {rule:w.rule.id} : {}),project:w.project,draft:w.draft,event:{type,data}});
            result.replaceChildren();
            if (!matches) add(result,"p","auto-problem","이 이벤트는 조건에 맞지 않아 실행하지 않습니다.");
            for (const s of steps) {
                const box = add(result,"section","auto-card"), head = add(box,"div","auto-head");
                add(head,"strong","",title(s.operation) + " · " + s.step);
                add(head,"span","auto-state",names[s.state] + (s.effect === "write" ? " · 쓰기 권한" : "")).dataset.state = s.state === "invalid" ? "failed" : "";
                if (s.text) add(box,"p",s.state === "invalid" ? "auto-error" : "auto-muted",s.text);
                if (s.input !== undefined) json(box,"입력",s.input);
                if (s.shows !== undefined) json(box,"예상 내용",s.shows);
                for (const c of s.calls ?? []) json(box,"코드가 요청할 작업: " + title(c.operation) + (c.effect === "write" ? " · 쓰기 권한" : ""),c.shows === undefined ? c.input : {입력:c.input,예상:c.shows});
            }
        }),"auto-primary");
        main.append(result);
    }
    const title = (type: string) => type === "code" ? "TypeScript 코드" : catalog?.operations.find(o => o.id === type)?.title ?? type;
    const startedBy = (type: string) => (catalog?.triggers.find(t => t.id === type) ?? catalog?.events.find(e => e.type === type))?.title ?? type;
    const about = ({subject}: Pick<RunSummary,"subject">) => subject ? [subject.key,subject.title].filter(Boolean).join(" ") : "";
    function json(parent: Node, label: string, value: unknown) { add(parent,"small","auto-muted",label); add(parent,"pre","",typeof value === "string" ? value : JSON.stringify(value,null,2)); }

    async function runs(host: HTMLElement, rule?: string) {
        const {runs:rows} = await app.request<{runs: RunSummary[]}>("automationRuns",{...(rule ? {rule} : {}),limit:100});
        if (!host.isConnected) return;
        host.className = "auto-runs";
        if (!rows.length) add(host,"p","auto-muted","실행 기록이 없습니다.");
        for (const r of rows) {
            const row = button(host,"",() => { run = r.id; void draw(); });
            add(row,"span","auto-state",stateText(r.status,r.wait)).dataset.state = r.status;
            // The ID of the event is in the detail. Here it would only hide what the run is about.
            add(row,"span","",[rule ? "" : r.name,about(r) || startedBy(r.event.type)].filter(Boolean).join(" · "));
            add(row,"small","auto-muted",time(r.createdAt));
        }
    }
    async function detail(host: HTMLElement, id: string) {
        const r = await app.request<RunDetail>("automationRun",{run:id});
        if (!host.isConnected) return;
        const act = (action: string, params: object = {}) => once(async () => { await app.request(action,{run:id,...params}); void draw(); });
        const bar = add(host,"div","auto-bar");
        button(bar,"← 목록",() => { run = undefined; void draw(); });
        add(bar,"b","",[r.name,about(r)].filter(Boolean).join(" · "));
        add(bar,"span","auto-state",stateText(r.status,r.wait)).dataset.state = r.status;
        if (!r.endedAt) {
            if (r.status === "paused") button(bar,"계속",() => act("automationResume"),"auto-primary"); else button(bar,"일시정지",() => act("automationPause"));
            button(bar,"실행 취소",async () => { if (await app.confirm({title:"실행 취소",text:"다음 단계를 실행하지 않고, 맡긴 작업이 아직 진행 중이면 끝냅니다. 이미 연 터미널 세션과 외부 작업은 그대로 남습니다.",action:"실행 취소",danger:true})) void act("automationCancel"); },"auto-danger");
        }
        add(host,"p","auto-muted",`규칙 버전 ${r.version} · ${startedBy(r.event.type)} · 이벤트 ${r.event.id} · 실행 ${r.id} · ${time(r.createdAt)}${r.endedAt ? " – " + time(r.endedAt) : ""}`);
        if (r.message) add(host,"p","auto-muted",r.message);
        json(host,"이벤트 내용",r.event.data);
        for (const s of r.steps) {
            const a = s.activity, box = add(host,"section","auto-card" + (s.id.includes("/") ? " auto-nested" : "")), head = add(box,"div","auto-head");
            add(head,"strong","",(s.title || title(s.type)) + " · " + s.id);
            const state = !a ? "실행 전" : a.state === "waiting" ? stateText(a.wait!.reason,a.wait) : {started:r.endedAt ? "결과 확인 안 됨" : "실행 중",ready:"실행 대기",done:a.how === "reconciled" ? "완료 · 이전 결과 확인" : a.how === "confirmed" ? "완료 · 사용자가 확인" : "완료",failed:"실패",skipped:"건너뜀"}[a.state];
            add(head,"span","auto-state",state).dataset.state = a?.wait?.reason ?? a?.state ?? "";
            if (!a || a.state === "skipped") continue;
            const lost = (a.error?.details as {session?: unknown} | undefined)?.session;
            // A step such as the start of an issue may choose the project itself. A step that waits or failed may name its session too.
            const {session = a.session ?? lost,project:place = r.project,answer,untrusted} = (a.output ?? {}) as {session?: unknown; project?: unknown; answer?: unknown; untrusted?: unknown};
            if (a.error) { add(box,"p","auto-error",a.error.message); if (a.error.details !== undefined && lost === undefined) json(box,"자세한 내용",a.error.details); }
            if (a.note) add(box,"p","auto-muted",a.note);
            if (a.wait) {
                if (a.wait.question) add(box,"p","",a.wait.question);
                if (a.wait.until) add(box,"p","auto-muted","다시 확인: " + time(a.wait.until));
                const wait = a.wait.id;
                if (["answer","approval","unconfirmed"].includes(a.wait.reason)) {
                    const answers = add(box,"div","auto-bar");
                    for (const c of a.wait.choices ?? []) button(answers,c.label,() => act("automationAnswer",{wait,choice:c.id}));
                    if (a.wait.reason === "answer") { let reply = ""; input(answers,"답변","",v => { reply = v; }); button(answers,"답변 보내기",() => act("automationAnswer",{wait,text:reply}),"auto-primary"); }
                }
            }
            if (a.state === "failed" && !r.endedAt) button(box,"이 단계부터 다시 실행",() => act("automationRetry",{step:s.id,group:a.group}),"auto-primary");
            if (untrusted && typeof answer === "string") json(box,"에이전트의 답변 · CCC가 확인하지 않은 글입니다",answer);
            if (typeof session === "string" && session && typeof place === "string") button(box,"세션 열기",() => app.select({project:place,session}));
            for (const t of a.target ? [a.target] : a.targets ?? []) add(box,"p","auto-muted",`대상 ${t.branch ?? ""} ${t.head ?? "SHA 확인 안 됨"} · 작업 폴더 ${t.checkout}`);
            const more = add(box,"details"); add(more,"summary","",`기록 · 시도 ${a.attempts.length}회`);
            json(more,"입력",a.input);
            if (a.output !== undefined) json(more,"결과",a.output);
            json(more,"요청 ID",a.requestId);
            json(more,"시도",a.attempts.map(t => `${time(t.at)}${t.endedAt ? " – " + time(t.endedAt) : ""} ${{finished:"완료",failed:"실패",waiting:"대기"}[t.result ?? "finished"] ?? ""}${t.result ? "" : " (결과 없음)"} ${t.message ?? ""}`).join("\n"));
        }
    }
    async function draw() {
        if (disposed) return;
        const mine = ++turn, scroll = main.scrollTop;
        editor?.dispose(); editor = undefined;
        main.replaceChildren(); main.inert = false;
        if (work) toolbar(work);
        if (view === "runs" || !work) {
            const host = add(main,"div");
            if (!work) add(host,"h3","","전체 실행 기록");
            try { await (run ? detail(host,run) : runs(host,work?.rule?.id)); if (mine === turn) main.scrollTop = scroll; } catch (error) { if (mine === turn) failed(error); }
            return;
        }
        if (view === "code") return codeView(work);
        if (view === "preview") return preview(work);
        webhook(work);
        const w = work;
        if (catalog) { editor = visualEditor(add(main,"div"),w.draft,{catalog,choices,problems:w.problems,changed:() => undefined}); main.scrollTop = scroll; }
    }
    async function loadChoices() { choices = {...work?.project ? await app.request<Choices>("automationChoices",{project:work.project}).catch(() => noChoices) : noChoices,accounts}; }
    /** Looking the logins up takes a while. No form waits for it. */
    async function loadAccounts() {
        accountsKnown = true;
        const known = await app.request<Accounts>("accountList").catch(() => { accountsKnown = false; return undefined; });
        if (!known || disposed) return;
        // The account has to belong to the profile of the step, so the profiles are part of the name.
        accounts.splice(0,accounts.length,...known.accounts.map(a => ({id:a.id,label:[a.alias,runtimes[a.runtime] ?? a.runtime,known.profiles.filter(p => p.accounts.includes(a.id)).map(p => p.name).join(", ")].filter(Boolean).join(" · ")})));
        if (accounts.length && work && !main.contains(document.activeElement)) editor?.show?.(work.problems);
    }
    async function refresh() {
        stale = false;
        if (!accountsKnown) void loadAccounts();
        try {
            const [given,known] = await Promise.all([app.request<{projects: {id: string; name: string}[]}>("projectList"),app.request<Catalog>("automationCatalog"),list()]);
            if (disposed) return;
            projects = given.projects; catalog = known;
            await loadChoices();
            drawList();
            // Never replace a form that somebody is typing in.
            if (!work || view === "runs") await draw();
        } catch (error) { stale = true; failed(error); }
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = app.onEvents(["automation.run","automation.rules"],() => {
        stale = true;
        clearTimeout(timer);
        // Many steps may finish at once. Read their state together, and only while somebody looks.
        if (visible) timer = setTimeout(update,300);
    });
    const stopAccounts = app.onEvents(["account.changed"],() => { accountsKnown = false; stale = true; });
    function update() {
        if (!visible) return;
        // An answer that is being typed must not disappear.
        if (view === "runs" && main.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) timer = setTimeout(update,1000);
        else void refresh();
    }
    return {
        setVisible(next) { visible = next; clearTimeout(timer); if (visible && stale) void refresh(); },
        setScope(next) { project = next.project; },
        dirty,
        dispose() { disposed = true; clearTimeout(timer); stop(); stopAccounts(); editor?.dispose(); root.replaceChildren(); root.classList.remove("auto"); },
    };
};
