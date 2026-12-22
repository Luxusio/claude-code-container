import "./panel.css";
import { RequestError, type App, type PanelModule } from "../app/contract";
import { explain } from "../app/errors";
import { button, confirm, field, h, iconButton, input, loading, menu, notice, row, section, select, tabs, textarea, timeText, toggle,
    type Child, type Tone } from "../ui";
import { visualEditor } from "./editor";
import { parsed, type Catalog, type Choices, type Definition, type Json, type Problem, type RuleDetail, type RuleSummary, type RunDetail, type RunSummary,
    type Sent, type StepDefinition } from "./model";
import { previewResult, type Preview } from "./preview";
import { runDetail, runList } from "./runs";

const blank = (): Definition => ({trigger:{type:"manual",settings:{}},steps:[],limit:3});
const noChoices: Choices = {checkouts:[],repositories:[],profiles:[],accounts:[]};
const runtimes: Record<string,string> = {claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
const everyProject = {value:"",label:"모든 프로젝트"};
interface Accounts { accounts: {id: string; runtime: string; alias: string}[]; profiles: {name: string; accounts: string[]}[] }
const views = [{id:"edit",label:"화면 편집"},{id:"code",label:"전체 코드"},{id:"preview",label:"미리보기"},{id:"runs",label:"실행 기록"}];
type View = "edit" | "code" | "preview" | "runs";
/** What is being edited. `rule` is missing until it was saved once. */
interface Work {
    rule?: RuleDetail;
    requestId: string;
    name: string;
    project?: string;
    draft: Definition;
    saved: string;
    problems: Problem[];
    /** Typed text that is not valid now, so that `draft` still has what was there before: the whole document, and output formats by step. */
    unread?: string;
    formats: Map<StepDefinition,string>;
    sample?: string;
    startIn?: string;
}

/** Which typed text the draft does not have, in words for the user. */
function unreadIn({unread,formats,draft}: Work) {
    if (unread !== undefined) return "자동화 문서의 JSON을 확인하세요. 아직 반영하지 않았습니다.";
    const step = draft.steps.find(s => formats.has(s));
    return step && `단계 ${step.id}의 출력 형식 JSON을 확인하세요. 아직 반영하지 않았습니다.`;
}

/** Until the user writes an example, it follows the chosen event. */
function example({sample,draft:{trigger:{type,settings:{event}}}}: Work) {
    if (sample !== undefined) return sample;
    const id = "00000000-0000-4000-8000-000000000000";
    let value: Json = {};
    if (type === "schedule") value = {scheduled:Date.now(),late:false};
    else if (type === "issue.assigned") value = {issue:{key:"ABC-123",title:"예시 이슈",url:"",status:"Open",fields:{}},connection:""};
    else if (type === "event" && event === "git.changed") value = {checkout:id,outside:true,head:"0000000",branch:"main",dirty:false};
    else if (type === "event" && String(event).startsWith("session.")) value = {session:id,runtime:"claude",known:true,exitCode:0};
    return JSON.stringify(value,null,2);
}
function reviewing({id,grants,code = ""}: StepDefinition) {
    return confirm({title:"코드 검토: " + id,action:"검토함",text:"허용한 작업: " + (grants?.join(", ") || "없음"),effects:h("pre",{class:"auto-review"},code)});
}
const sending = (sent: Sent[]) => confirm({title:"비밀 값과 함께 보내는 값",action:"확인함",
    text:"이 자동화는 확장에 저장한 비밀 값을 아래 값과 함께 사용합니다. 나중에 저장하는 비밀 값도 같습니다. 모르는 서비스나 서버를 가리키는 값이면 취소하세요.\n\n"
        + sent.map(s => s.title + ": " + s.value + (s.usual ? " (확장 설정: " + s.usual + ")" : "")).join("\n")});

export const mount: PanelModule["mount"] = (root, app: App, scope) => {
    let visible = false, disposed = false, turn = 0, stale = true, busy = false;
    let rules: RuleSummary[] = [], listed = false, projects: {id: string; name: string}[] = [], catalog: Catalog | undefined, choices = noChoices;
    let work: Work | undefined, view: View = "edit", run: string | undefined, importing = false;
    /** The rule that the user chose, until it was read. What finishes meanwhile must not take its place. */
    let opening: object | undefined;
    let editor: {dispose(): void; show?(problems: Problem[]): void} | undefined;
    /** The run on screen as it was read, so that an unchanged one is not drawn again. */
    let shownRuns = "";
    let project = scope.project;
    /** Shared by all forms and filled later. */
    const accounts: Choices["accounts"] = [], replies = new Map<string,string>();
    let accountsKnown = false;

    const side = h("nav",{class:"auto-list",attrs:{"aria-label":"자동화 목록"}});
    const head = h("header",{class:"auto-top"}), names = h("div",{class:"auto-bar auto-names"}), controls = h("div",{class:"auto-controls"});
    const body = h("div",{class:"auto-body"}), main = h("div",{class:"auto-main"},head,body);
    const trouble = h("div",{attrs:{role:"status"}}), told = h("div");
    /** Where there is no room for both, only one of the list and the opened thing is shown. */
    const split = h("div",{class:"auto-split",data:{show:"list"}},side,main);
    root.replaceChildren(h("div",{class:"auto"},split));
    const show = (part: "list" | "main") => { split.dataset.show = part; };
    const fill = (host: HTMLElement, ...content: Child[]) => host.replaceChildren(...content.filter((c): c is Node | string => !!c));

    const text = (w: Work) => JSON.stringify([w.name,w.project,w.draft]);
    const dirty = () => !!work && (text(work) !== work.saved || !!unreadIn(work));
    const onScreen = (w: Work | undefined) => work === w && !opening;
    const failed = (error: unknown, actions?: Parameters<App["failed"]>[1]) => { if (!disposed) app.failed(error,actions); };
    /** Something to correct, beside the buttons that need it. */
    const tell = (message = "") => fill(told,message && notice({kind:"input",text:message}));
    /** Nothing is saved or tried without all that was typed. */
    function refused(w: Work) {
        const reason = unreadIn(w);
        if (reason) tell(reason);
        return !!reason;
    }
    function showProblems(problems: Problem[]) {
        if (!work) return;
        work.problems = problems;
        if (view === "edit") editor?.show?.(problems);
        else if (work.unread === undefined && problems.some(p => !p.warning)) choose("edit");
        body.querySelector(".ui-notice.input")?.scrollIntoView({block:"nearest"});
    }
    /** One click, one request. */
    async function once(act: () => Promise<unknown>) {
        if (busy) return;
        const w = work;
        busy = true;
        tell();
        try { await act(); }
        catch (error) {
            const problems = error instanceof RequestError ? (error.details as {problems?: Problem[]} | undefined)?.problems : undefined;
            if (problems && onScreen(w)) showProblems(problems);
            failed(error,{check:refresh});
        } finally { busy = false; }
    }

    async function list() {
        ({rules} = await app.request<{rules: RuleSummary[]}>("automationList"));
        listed = true;
        if (!disposed) drawList();
    }
    /** Follows the list, because the form itself is not drawn again while somebody works in it. */
    function drawTrouble() {
        const reason = rules.find(r => r.id === work?.rule?.id)?.trouble;
        const message = reason ? "이 자동화는 지금 스스로 시작하지 못합니다. " + reason : "";
        if (trouble.textContent !== message) fill(trouble,message && notice({kind:"state",text:message}));
    }
    function ruleRow(r: RuleSummary) {
        const state = r.trouble ? "시작하지 못함" : r.enabled ? "켜짐" : "꺼짐";
        const tone: Tone = r.trouble ? "wait" : r.failed ? "bad" : r.enabled ? "good" : "off";
        const place = projects.find(p => p.id === r.project)?.name ?? "모든 프로젝트";
        const made = row({title:r.name,tone,state,stacked:true,selected:work?.rule?.id === r.id,open:() => leave(() => { void open(r.id); }),
            detail:[state,place,r.open && `진행 ${r.open}`,r.failed && `실패 ${r.failed}`,r.changed && "적용 전 변경 있음",r.next && "다음 " + timeText(r.next)]
                .filter(Boolean).join(" · ")});
        made.classList.add("auto-rule");
        return made;
    }
    function drawList() {
        drawTrouble();
        const start = button("새 자동화",() => leave(() => openWork({name:"새 자동화",project,draft:blank()})),{icon:"plus",kind:work || importing ? "plain" : "main"});
        const every = row({title:"전체 기록",selected:!work && !importing,open:() => leave(() => { close(); show("main"); void draw(); })});
        fill(side,h("div",{class:"auto-bar"},start,button("가져오기",() => leave(openImport),{kind:"quiet"})),every,...rules.map(ruleRow),
            !listed ? loading() : !rules.length && h("p",{class:"ui-quiet auto-none"},"아직 자동화가 없습니다. 새로 만들거나, 다른 곳에서 복사한 자동화를 가져오세요."));
    }
    async function leave(next: () => void) {
        const sure = !dirty() || await app.confirm({title:"저장하지 않은 변경",text:"저장하지 않은 변경을 버릴까요?",action:"버리기",danger:true});
        if (sure) next();
    }
    /** Leads to the runs of all rules, unless something else is opened afterwards. */
    function close() {
        editor?.dispose();
        editor = undefined;
        work = undefined;
        opening = undefined;
        importing = false;
        view = "runs";
        run = undefined;
        shownRuns = "";
        drawList();
        drawHead();
    }
    function openWork(value: {rule?: RuleDetail; name: string; project?: string; draft: Definition; problems?: Problem[]}) {
        const before = work?.rule?.id === value.rule?.id ? work : undefined;
        const w: Work = {requestId:crypto.randomUUID(),problems:[],formats:new Map(),...value,saved:"",sample:before?.sample,startIn:before?.startIn};
        w.saved = value.rule ? text(w) : "";
        work = w;
        opening = undefined;
        importing = false;
        view = "edit";
        run = undefined;
        turn++;
        drawList();
        show("main");
        // What is on screen still belongs to the rule before.
        main.inert = true;
        void loadChoices().then(() => {
            if (work !== w) return;
            drawHead();
            void draw();
        });
    }
    const adopt = (rule: RuleDetail) => openWork({rule,name:rule.name,project:rule.project,draft:structuredClone(rule.definition ?? blank()),
        problems:rule.problems});
    /** A slower answer for something the user already left is dropped. */
    async function open(id: string) {
        const mine = opening = {};
        // Nothing may be typed into what is about to be replaced.
        main.inert = true;
        try {
            const rule = await app.request<RuleDetail>("automationRead",{rule:id});
            if (!disposed && opening === mine) adopt(rule);
        } catch (error) {
            if (disposed || opening !== mine) return;
            opening = undefined;
            main.inert = false;
            // An answer for the rule on screen may have come meanwhile.
            drawHead();
            void draw();
            failed(error,{again:() => leave(() => { void open(id); })});
        }
    }

    /** `sent` is what the server has now. Typing may have gone on meanwhile, so the form is drawn again only if it says the same. */
    function stored(w: Work, rule: RuleDetail, sent: string) {
        w.rule = rule;
        w.problems = rule.problems;
        w.saved = sent;
        if (opening) return;
        drawHead(naming());
        if (!dirty()) void draw();
    }
    async function save() {
        const w = work!, {name,project,draft} = w, sent = text(w);
        const rule = w.rule ? await app.request<RuleDetail>("automationSave",{rule:w.rule.id,revision:w.rule.revision,name,project,draft})
            : await app.request<RuleDetail>("automationCreate",{requestId:w.requestId,name,project,draft});
        if (work === w) stored(w,rule,sent);
        await list();
        return rule;
    }
    async function apply() {
        const w = work!;
        if (refused(w)) return;
        let rule = dirty() || !w.rule ? await save() : w.rule;
        const sent = w.saved;
        if (rule.problems.some(p => !p.warning)) {
            if (!onScreen(w) || refused(w)) return;
            showProblems(rule.problems);
            tell("표시된 문제를 먼저 고치세요.");
            return;
        }
        // The settings of an extension may have changed since the form was opened.
        const now = await app.request<RuleDetail>("automationRead",{rule:rule.id});
        if (now.revision === rule.revision) rule = now;
        for (const {step,sent,hash} of rule.unread) {
            if (!await (sent ? sending(sent) : reviewing(rule.definition!.steps.find(s => s.id === step)!))) return;
            rule = await app.request<RuleDetail>("automationReview",{rule:rule.id,hashes:[hash]});
        }
        const applied = await app.request<RuleDetail>("automationActivate",{rule:rule.id,revision:rule.revision});
        // Shown last, because a click on the new buttons does nothing while this one still works.
        await list();
        if (work === w) stored(w,applied,sent);
        app.say("적용하고 켰습니다.");
    }
    async function enable(rule: RuleDetail) {
        await once(async () => {
            const next = await app.request<RuleDetail>("automationEnable",{rule:rule.id,enabled:!rule.enabled});
            Object.assign(rule,{enabled:next.enabled,revision:next.revision});
            await list();
        });
        // Also after a refusal: the switch shows what is true.
        if (work?.rule === rule) drawHead(naming());
    }
    async function start(w: Work, rule: RuleDetail) {
        const content = example(w);
        let input: Json;
        try { input = JSON.parse(content) as Json; }
        catch { tell("미리보기의 예시 이벤트 내용이 올바른 JSON이 아닙니다."); return; }
        const sure = await app.confirm({title:"직접 시작",text:"적용된 버전을 이 내용으로 실제 실행합니다.\n\n" + content.slice(0,2000),action:"실행"});
        if (!sure) return;
        const place = rule.needsProject ? {project:w.startIn} : {};
        const started = await app.request<{run: string}>("automationStart",{rule:rule.id,requestId:crypto.randomUUID(),input,...place});
        if (onScreen(w)) choose("runs",started.run);
    }
    async function remove(rule: RuleDetail) {
        const w = work;
        const sure = await app.confirm({title:"자동화 삭제",text:"새 이벤트를 받지 않습니다. 이미 시작한 실행과 기록은 남습니다.",action:"삭제",danger:true});
        if (!sure) return;
        await app.request("automationDelete",{rule:rule.id});
        const left = !onScreen(w);
        if (!left) {
            close();
            show("list");
        }
        await list();
        if (!left && !work) void draw();
    }

    function choose(next: View, opened?: string) {
        view = next;
        run = opened;
        drawHead();
        void draw();
    }
    /** Among the runs the unread text waits. The form and the preview need a document. */
    async function turnTo(next: View) {
        const w = work;
        if (w?.unread !== undefined && next !== "code" && next !== "runs") {
            const sure = await app.confirm({title:"저장하지 않은 변경",action:"버리기",danger:true,
                text:"전체 코드의 JSON이 올바르지 않아 마지막에 고친 내용을 반영하지 못했습니다. 그 내용을 버릴까요?"});
            if (!onScreen(w)) return;
            if (!sure) { drawHead(); return; }
            w.unread = undefined;
        }
        choose(next);
    }
    const back = () => {
        const made = button("← 자동화 목록",() => show("list"),{kind:"quiet"});
        made.classList.add("auto-back");
        return made;
    };
    const nameOf = (e: Element) => e.getAttribute("aria-label") ?? e.closest("button,label")?.textContent;
    const naming = () => document.activeElement instanceof HTMLInputElement && names.contains(document.activeElement);
    /** The keyboard stays on the control that led to the new state. `keepNames` leaves the name alone while somebody types it. */
    function drawHead(keepNames = false) {
        const active = document.activeElement, focused = active && head.contains(active) ? nameOf(active) : undefined;
        buildHead(keepNames);
        if (focused) [...head.querySelectorAll<HTMLElement>("button,input,select")].find(e => nameOf(e) === focused)?.focus();
    }
    function buildHead(keepNames: boolean) {
        tell();
        if (!work) return fill(head,back(),h("h2",{},importing ? "자동화 가져오기" : "전체 실행 기록"));
        const w = work, {rule} = w, options = projects.map(p => ({value:p.id,label:p.name}));
        if (!keepNames) {
            const name = input({label:"자동화 이름",value:w.name,max:200,oninput(v) { w.name = v; }});
            const place = select([everyProject,...options],{label:"프로젝트",value:w.project ?? "",onchange(v) {
                w.project = v || undefined;
                void loadChoices().then(() => { if (view === "edit") void draw(); });
            }});
            fill(names,name,place);
            fill(head,back(),names,controls);
        }
        const version = !rule ? "저장하지 않음" : !rule.active ? "아직 적용하지 않았습니다." : `적용한 버전 ${rule.active}${rule.draft ? " · 적용 전 변경 있음" : ""}`;
        const actions: Child[] = [];
        if (rule?.enabled) {
            // Neither the rule nor a start by hand names a project, and a step needs one.
            const missing = () => rule.needsProject && !w.startIn ? "시작할 프로젝트를 선택하세요." : "";
            const go = button("직접 시작",() => {
                if (missing()) { tell(missing()); return undefined; }
                return once(() => start(w,rule));
            });
            actions.push(rule.needsProject && select([{value:"",label:"시작할 프로젝트 선택"},...options],{label:"시작할 프로젝트",value:w.startIn ?? "",
                onchange(v) { w.startIn = v; tell(); }}),go);
        }
        // Among the runs nothing is edited, and the main button is the one that a run waits for.
        if (view !== "runs") {
            const keep = async () => { if (!refused(w)) await save(); };
            actions.push(button("저장",() => once(keep)),button("적용하고 켜기",() => once(apply),{kind:"main"}));
        }
        const more = rule && iconButton("more","자동화 메뉴");
        const {root:shown} = tabs("자동화 보기",views,{selected:view,panel:body,onselect:id => { void turnTo(id as View); },
            onagain() { if (run) choose("runs"); }});
        fill(controls,
            h("div",{class:"auto-bar"},!!rule?.active && toggle("켜짐",{checked:rule.enabled,onchange:() => enable(rule)}),h("span",{class:"ui-quiet"},version),
                h("div",{class:"auto-actions"},...actions,more)),told,trouble,shown);
        if (more) menu(more,() => [{label:"삭제",danger:true,run:() => void once(() => remove(rule))}]);
        drawTrouble();
    }

    /** The address that others send to, and its secret. */
    function webhook({rule,draft}: Work) {
        if (draft.trigger.type !== "webhook") return undefined;
        if (!rule?.webhook) return section("Webhook 주소",[],{hint:"저장하면 이 컴퓨터에서만 쓸 수 있는 주소가 만들어집니다."});
        const {before} = rule.webhook, secret = h("pre",{hidden:true});
        const moved = before && notice({kind:"state",title:"주소가 바뀌었습니다",
            text:"서버가 이전 포트를 쓸 수 없었습니다. 보통 다른 프로그램이 그 포트를 사용 중일 때 생깁니다. 보내는 쪽에 아래의 새 주소를 넣으세요.\n이전 주소: " + before},
        {next:{label:"새 주소로 바꿨음",run:() => once(async () => {
            rule.webhook = (await app.request<RuleDetail>("automationWebhookMoved",{rule:rule.id})).webhook;
            void draw();
        })}});
        const renew = button(rule.webhook.ready ? "비밀 값 다시 만들기" : "비밀 값 만들기",() => once(async () => {
            const sure = !rule.webhook!.ready
                || await app.confirm({title:"비밀 값 다시 만들기",text:"지금 쓰는 비밀 값은 바로 무효가 됩니다.",action:"다시 만들기",danger:true});
            if (!sure) return;
            const made = await app.request<{secret: string}>("automationWebhook",{rule:rule.id});
            // Whoever gets the new secret gets the new address with it. The server sees it the same way.
            rule.webhook = {url:rule.webhook!.url,ready:true};
            if (moved) moved.remove();
            secret.hidden = false;
            secret.textContent = "Authorization: Bearer " + made.secret + "\n(지금만 표시합니다)";
        }));
        return section("Webhook 주소",[moved,h("pre",{},rule.webhook.url),
            h("p",{class:"ui-quiet"},"POST로 보내고 X-CCC-Delivery에 전달 ID를 넣으세요. 같은 ID는 한 번만 실행합니다. "
                + "서버를 다시 켜도 주소는 보통 그대로입니다. 바뀌면 여기와 알림에 표시합니다."),secret,h("div",{class:"ui-actions"},renew)]);
    }
    function codeView(w: Work) {
        const problem = h("div"), host = h("div",{class:"auto-code whole"}), mine = turn;
        const mark = () => fill(problem,w.unread !== undefined && notice({kind:"input",text:unreadIn(w)!}));
        mark();
        fill(body,h("p",{class:"ui-quiet"},"화면 편집과 같은 문서입니다. 여기서 복사하거나 고칠 수 있습니다."),problem,host);
        import("../editor").then(({edit}) => {
            if (disposed || mine !== turn || !host.isConnected) return;
            const made = edit(host,"automation.json",w.unread ?? JSON.stringify(w.draft,null,2),() => {
                const source = made.text(), next = parsed(source), before = w.unread;
                if (next) w.draft = next;
                w.unread = next ? undefined : source;
                if ((before === undefined) !== !!next) mark();
            });
            editor = made;
        }).catch(failed);
    }
    function openImport() {
        close();
        importing = true;
        turn++;
        // A rule may still have been opening.
        main.inert = false;
        drawList();
        drawHead();
        show("main");
        const source = textarea({rows:16,code:true,oninput:() => content.error()});
        const content = field("가져올 내용",source,{hint:"전체 코드에서 복사한 내용을 붙여 넣으세요. 저장하고 코드를 검토해 켜기 전에는 실행하지 않습니다."});
        fill(body,content.root,h("div",{class:"ui-actions"},button("열기",() => {
            const draft = parsed(source.value);
            if (draft) openWork({name:"가져온 자동화",project,draft});
            else content.error("자동화 문서가 아닙니다. 전체 코드의 내용을 모두 복사했는지 확인하세요.");
        },{kind:"main"})));
        source.focus();
    }
    function preview(w: Work) {
        const result = h("div");
        const sample = textarea({rows:8,code:true,value:example(w),oninput(v) { w.sample = v; content.error(); }});
        const content = field("예시 이벤트 내용",sample,{hint:"이 이벤트로 실행할 내용을 보여줍니다. 세션을 시작하거나 외부에 쓰지 않습니다."});
        async function look() {
            if (refused(w)) return;
            let data: Json;
            try { data = JSON.parse(sample.value) as Json; }
            catch { content.error("올바른 JSON이 아닙니다."); return; }
            const {trigger} = w.draft, type = trigger.type === "event" ? String(trigger.settings.event) : trigger.type;
            const answer = await app.request<Preview>("automationPreview",{...(w.rule ? {rule:w.rule.id} : {}),project:w.project,draft:w.draft,
                event:{type,data}});
            fill(result,...previewResult(answer,title));
        }
        fill(body,content.root,h("div",{class:"ui-actions"},button("미리보기",() => once(look))),result);
    }
    const title = (type: string) => type === "code" ? "TypeScript 코드" : catalog?.operations.find(o => o.id === type)?.title ?? type;
    const startedBy = (type: string) => (catalog?.triggers.find(t => t.id === type) ?? catalog?.events.find(e => e.type === type))?.title ?? type;

    /** What is on screen stays until the answer is there, so an update does not flicker. */
    async function drawRuns(mine: number) {
        const rule = work?.rule?.id, id = run, place = JSON.stringify([rule,id]);
        if (!shownRuns.startsWith(place)) {
            fill(body,loading());
            shownRuns = "";
        }
        try {
            const answer = id ? await app.request<RunDetail>("automationRun",{run:id})
                : (await app.request<{runs: RunSummary[]}>("automationRuns",{...(rule ? {rule} : {}),limit:100})).runs;
            // The names of steps and events come with the catalog.
            const state = place + JSON.stringify(answer) + !!catalog;
            if (disposed || mine !== turn || shownRuns === state) return;
            const again = shownRuns.startsWith(place), scroll = again ? body.scrollTop : 0;
            const opened = again ? [...body.querySelectorAll<HTMLElement>("details[open]")].map(d => d.dataset.key) : [];
            const act = (action: string, params = {}) => once(async () => { await app.request(action,{run:id,...params}); await draw(); });
            const content = Array.isArray(answer) ? [runList(answer,!rule,startedBy,next => choose("runs",next))]
                : runDetail(answer,{app,title,startedBy,replies,act,leave:() => choose("runs")});
            fill(body,...content);
            for (const d of body.querySelectorAll("details")) if (opened.includes(d.dataset.key ?? "")) d.open = true;
            body.scrollTop = scroll;
            shownRuns = state;
        } catch (error) {
            if (disposed || mine !== turn) return;
            const shown = !shownRuns && explain(error);
            if (!shown) return failed(error,{again:draw});
            // Nothing else is on screen, so the failure stands where the runs would be.
            fill(body,id && h("div",{class:"auto-bar"},button("← 목록",() => choose("runs"),{kind:"quiet"})),notice(shown,{again:draw,check:draw}));
        }
    }
    async function draw() {
        if (disposed || importing) return;
        const mine = ++turn;
        editor?.dispose();
        editor = undefined;
        main.inert = !!opening;
        if (view === "runs" || !work) return drawRuns(mine);
        const w = work, scroll = shownRuns ? 0 : body.scrollTop;
        shownRuns = "";
        if (view === "code") return codeView(w);
        if (view === "preview") return preview(w);
        const form = h("div");
        fill(body,webhook(w),catalog ? form : loading());
        if (catalog) editor = visualEditor(form,w.draft,{catalog,choices,problems:w.problems,formats:w.formats,changed:() => undefined});
        body.scrollTop = scroll;
    }
    async function loadChoices() {
        const place = work?.project;
        const known = place ? await app.request<Choices>("automationChoices",{project:place}).catch(() => noChoices) : noChoices;
        // Another project was chosen meanwhile, and its own answer comes.
        if (place !== work?.project) return;
        choices = {...known,accounts};
    }
    /** Looking the logins up takes a while. No form waits for it. */
    async function loadAccounts() {
        accountsKnown = true;
        const known = await app.request<Accounts>("accountList").catch(() => { accountsKnown = false; return undefined; });
        if (!known || disposed) return;
        // The account has to belong to the profile of the step, so the profiles are part of the name.
        const profiles = (id: string) => known.profiles.filter(p => p.accounts.includes(id)).map(p => p.name).join(", ");
        accounts.splice(0,accounts.length,...known.accounts.map(a => ({id:a.id,
            label:[a.alias,runtimes[a.runtime] ?? a.runtime,profiles(a.id)].filter(Boolean).join(" · ")})));
        if (accounts.length && work && !main.contains(document.activeElement)) editor?.show?.(work.problems);
    }
    async function refresh() {
        stale = false;
        if (!accountsKnown) void loadAccounts();
        try {
            const [given,known] = await Promise.all([app.request<{projects: {id: string; name: string}[]}>("projectList"),
                app.request<Catalog>("automationCatalog"),list()]);
            if (disposed) return;
            const first = !catalog;
            projects = given.projects;
            catalog = known;
            await loadChoices();
            drawList();
            // Never replace a form that somebody is typing in. Only one that waited for its contents is drawn.
            if (first) drawHead();
            if (first || !work || view === "runs") await draw();
        } catch (error) {
            stale = true;
            const shown = !disposed && !listed && explain(error);
            if (shown) { fill(side,notice(shown,{again:refresh,check:refresh})); fill(body); } else failed(error,{again:refresh});
        }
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
        // The place in an answer that is being typed must not be lost.
        if (view === "runs" && body.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) timer = setTimeout(update,1000);
        else void refresh();
    }
    drawList();
    drawHead();
    fill(body,loading());
    return {
        setVisible(next) { visible = next; clearTimeout(timer); if (visible && stale) void refresh(); },
        setScope(next) { project = next.project; },
        dirty,
        dispose() {
            disposed = true;
            clearTimeout(timer);
            stop();
            stopAccounts();
            editor?.dispose();
            root.replaceChildren();
        },
    };
};
