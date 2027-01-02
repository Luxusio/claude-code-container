import "./panel.css";
import { questions } from "../accounts/parts/question";
import { createIntent } from "../app/change";
import { RequestError, type App, type PanelModule, type Scope, type Send } from "../app/contract";
import { explain } from "../app/errors";
import { keepScope } from "../app/last";
import { h, lateDrawing, loading, notice, toast } from "../ui";
import { pressing } from "../ui/organisms/late";
import { ruleActions } from "./actions";
import { choicesFrom, noChoices } from "./choices";
import { codeView, importView } from "./document";
import { visualEditor } from "./editor";
import { flowView } from "./flow";
import { keepPlace } from "./focus";
import { workHead } from "./head";
import { runHistory } from "./history";
import { ruleList } from "./list";
import { blockNames, type Catalog, type Problem, type RuleDetail, type RuleSummary } from "./model";
import { namesFrom } from "./names";
import { previewView } from "./preview";
import { madeByAgent } from "./made";
import { newerOf, prepare, preparedList, type PreparedAutomation } from "./prepared";
import { setupView } from "./setup";
import { share } from "./share";
import { setTask } from "./simple";
import type { Skill } from "./skills";
import { startView } from "./start";
import { readWish, type Wish } from "./wish";
import { webhookPart } from "./webhook";
import { answered, begin, blank, edited, found, giveUp, leftBehind, type Opened, type View, type Work } from "./work";

export const mount: PanelModule["mount"] = (root, app: App, scope) => {
    let visible = false, disposed = false, turn = 0, stale = true;
    let rules: RuleSummary[] = [], listed = false, catalog: Catalog | undefined, catalogKey = "";
    const projects: {id: string; name: string}[] = [];
    /** What the fields offer, and the project it belongs to. */
    let choices = noChoices, choicesOf: string | undefined, choicesTurn = 0, choicesSettled = 0;
    /** The rule waiting for `loadChoices()` to settle (after moving projects or opening while another `loadChoices()` supersedes). */
    let choicesWaiting: Work | undefined;
    const choicesReady = (w = work) => !!w && choicesSettled > 0 && w.project === choicesOf && choicesSettled === choicesTurn;
    let work: Work | undefined, view: View = "runs", run: string | undefined, importing = false;
    /** The rule that the user chose, until it was read. What finishes meanwhile must not take its place. */
    let opening: {id: string} | undefined;
    let editor: {dispose(): void; show?(problems: Problem[]): void; renew?(): void; follow?(): void} | undefined, editorOf: Work | undefined, hook: {root: HTMLElement; show(): void} | undefined;
    /** The first question, before there is a rule. */
    let asking: {draw(): void; dirty(): boolean; dispose?(): void} | undefined;
    /** What a new rule can build on. Nothing for what could not be read: then the rule says itself what it lacks. */
    let ground: {tool: string; /** Where the agents of the project usually work. */ environment?: string; connections?: number; solutions?: number} = {tool:"claude"};
    let project = scope.project;
    /** Where there is one project only, nobody has to choose it. */
    const only = () => projects.length === 1 ? projects[0].id : undefined;
    /** Grows with everything the user does in `main`. An answer opens another view only if nothing was done since its question. */
    let used = 0;
    let prepared: PreparedAutomation[] = [];
    const offers = choicesFrom(app), question = questions();
    /** A form that is open writes the names into its own fields. */
    const names = namesFrom(app,() => { calm(() => { if (!disposed && view === "blocks") editor?.renew?.(); }); });

    const side = h("nav",{class:"auto-list",attrs:{"aria-label":"자동화 목록"}});
    const body = h("div",{class:"auto-body"});
    const head = workHead({panel:body,now,back:() => work && view === "blocks" ? toList() : void listShown(() => show("list")),moved,renamed:w => { if (view === "blocks") void actions.rename(w); },turnTo:next => { void turnTo(next); },runList:() => choose("runs"),
        save:w => actions.save(w),apply:w => actions.apply(w),enable:(w,rule,on) => actions.enable(w,rule,on),start:(w,rule) => actions.start(w,rule),
        share:w => catalog && share(app,{rule:w.rule?.id ?? "",name:w.name,definition:w.draft,catalog,choices,signal:question.next()}).catch(failed),remove:(w,rule) => { void actions.remove(w,rule); }});
    const origin = h("div",{class:"auto-origin"}), main = h("div",{class:"auto-main"},head.root,origin,body);
    for (const type of ["pointerdown","keydown","input"]) main.addEventListener(type,() => { used++; },true);
    /** Where there is no room for both, only one of the list and the opened thing is shown. */
    const unreadHost = h("div",{class:"auto-unread"});
    const split = h("div",{class:"auto-split",data:{show:"list"}},side,main);
    root.replaceChildren(h("div",{class:"auto"},unreadHost,split));
    /** Drawings for an answer that came while the user presses something or holds a menu open. What is drawn anew under a press never gets the click. */
    const waits: (() => void)[] = [];
    const openMenu = () => !!split.querySelector(".ui-menu:popover-open");
    const flush = () => { if (!disposed && !pressed() && !openMenu()) for (const draw of waits.splice(0)) draw(); };
    const pressed = pressing(split,flush);
    split.addEventListener("toggle",event => {
        if ((event as ToggleEvent).newState === "closed") setTimeout(flush);
    },true);
    const calm = (draw: () => void) => { if (pressed() || openMenu()) waits.push(draw); else draw(); };
    const released = () => new Promise<void>(calm);
    const show = (part: "list" | "main") => { split.dataset.show = part; };
    /** What a block is called, also in its runs and in the preview. */
    const title = (type: string) => blockNames[type] ?? catalog?.operations.find(o => o.id === type)?.title ?? type;
    const startedBy = (type: string) => (catalog?.triggers.find(t => t.id === type) ?? catalog?.events.find(e => e.type === type))?.title ?? type;
    const drawHead = (answer?: boolean) => {
        const w = work, draw = () => {
            if (work !== w || disposed) return;
            const back = keepPlace(main,() => head.root);
            head.draw(answer);
            drawOrigin();
            editor?.follow?.();
            hook?.show();
            back();
        };
        if (answer) calm(draw); else draw();
    };
    const drawAsking = () => calm(() => {
        const back = keepPlace(body);
        asking?.draw();
        back();
    });
    const actions = ruleActions({app,head:{...head,draw:drawHead},question,onScreen,used:() => used,listed:() => rules.map(r => r.id),stored,showProblems,started,
        renewed,moved:w => { calm(() => { if (onScreen(w)) hook?.show(); }); },removed,replaced:(rule,incoming) => {
            if (!incoming) { void open(rule); return; }
            calm(() => {
                const {work:w,rule:next} = incoming;
                if (!onScreen(w) || !w.rule || next.revision < w.rule.revision) return;
                const state = found(w,next);
                if (state === "newer") replace(next);
                else {
                    if (state === "both") w.rule = {...w.rule,enabled:next.enabled};
                    drawHead(true);
                    if (state === "moved" && (view === "edit" || view === "blocks") && editorOf === w) editor?.show?.(w.problems);
                }
            });
        },list,refresh,failed});
    const history = runHistory(body,{app,title,startedBy,named:() => !!catalog,again:() => draw(false),open:id => choose("runs",id),released,failed,ask:question.next});

    function drawOrigin() {
        const w = work, rule = w?.rule;
        if (w?.gone) return origin.replaceChildren(notice({kind:"state",title:"다른 곳에서 이 자동화를 삭제했습니다",text:"여기서 바꾼 내용은 더 이상 저장할 수 없습니다."},
            {next:{label:"자동화 목록 보기",run:toList}}));
        origin.replaceChildren(w?.theirs ? notice({kind:"state",title:"다른 곳에서 이 자동화를 바꿨습니다",text:"아직 저장하지 않은 내 변경이 있습니다. 어느 내용을 쓸지 고르세요."},
            {next:[{label:"저장된 내용으로 바꾸기",run:() => leave(() => { if (w.theirs && onScreen(w)) replace(w.theirs); })},{label:"내 내용으로 저장",run:() => w.theirs ? actions.save(w,w.theirs) : undefined}]}) : "",w && rule && madeByAgent(rule,{off:() => actions.enable(w,rule,false),remove:() => actions.remove(w,rule),
            undo:() => leave(() => { void actions.undo(w,rule); })}) || "",rule && newerOf(rule,prepared,use) || "");
    }
    const replace = (rule: RuleDetail) => openWork({rule,name:rule.name,project:rule.project,draft:structuredClone(rule.definition ?? blank()),problems:rule.problems},view);
    /** What is open may have been stopped or changed elsewhere: by CCC, an agent or another window. */
    async function reread() {
        const w = work, id = w?.rule?.id;
        if (!w || !id || opening) return;
        await actions.settled(id);
        if (!onScreen(w)) return;
        let gone = false;
        const rule = await app.request<RuleDetail>("automationRead",{rule:id}).catch((error: unknown) => {
            if (error instanceof RequestError && error.code === "not-found") gone = true;
            return undefined;
        });
        if (gone) {
            do {
                await actions.settled(id);
                await released();
            } while (actions.busy(w));
            if (!onScreen(w)) return;
            w.gone = true;
            w.theirs = undefined;
            drawHead(true);
            return;
        }
        // Without an answer everything stays. Newer than this is what the user has done meanwhile.
        if (!rule || !onScreen(w) || rule.revision < w.rule!.revision) return;
        do {
            await actions.settled(id);
            await released();
        } while (actions.busy(w));
        if (!onScreen(w) || rule.revision < w.rule!.revision) return;
        const now = found(w,rule);
        if (now === "newer") replace(rule);
        else if (now !== "same") {
            drawHead(true);
            if (now === "moved" && (view === "edit" || view === "blocks") && editorOf === w) editor?.show?.(w.problems);
        }
    }
    /** Makes a copy of an automation that a plugin carries. */
    function use(item: PreparedAutomation) {
        void prepare(item,{app,projects,project,names,choices:offers.of,onAccounts:offers.onAccounts,signal:question.next(),made:rule => { if (!disposed) void leave(() => { close(); void open(rule); }); }}).catch(failed);
    }
    function now() {
        return {work,view,run,importing,projects,trouble:rules.find(r => r.id === work?.rule?.id)?.trouble};
    }
    const dirty = () => work ? edited(work) : !!asking?.dirty();
    function onScreen(w: Work | undefined) { return work === w && !opening && !disposed; }
    function failed(error: unknown, actions?: Parameters<App["failed"]>[1]) { if (!disposed) app.failed(error,actions); }
    function showProblems(w: Work, problems: Problem[], free: boolean) {
        w.problems = problems;
        calm(() => tellProblems(w,problems,free));
    }
    function tellProblems(w: Work, problems: Problem[], free: boolean) {
        if (!onScreen(w)) return;
        const wrong = problems.some(p => !p.warning);
        if (view === "edit" || view === "blocks") editor?.show?.(problems);
        else if (wrong && free && w.unread === undefined) choose("blocks");
        if (wrong && view !== "edit" && view !== "blocks") return head.tell("먼저 고칠 문제가 있습니다.",{label:"블록에서 보기",run:() => turnTo("blocks")});
        if (wrong) head.tell("표시된 문제를 먼저 고치세요.");
        if (free) body.querySelector(".ui-notice.input")?.scrollIntoView({block:"nearest"});
    }
    function started(id: string, free: boolean) {
        if (free) choose("runs",id);
        else head.tell("실행을 시작했습니다.",{label:"실행 보기",run:() => choose("runs",id)},"info");
    }
    function renewed(w: Work) {
        if (onScreen(w)) calm(() => {
            if (!onScreen(w)) return;
            if (hook) hook.show();
            else head.tell("새 비밀 값을 만들었습니다. 이전 비밀 값은 더 이상 쓸 수 없습니다.",{label:"비밀 값 보기",run:() => { void turnTo("edit"); }},"info");
        });
        else if (work !== w || disposed) ended(w);
    }
    /** The Work is left. A secret that nobody saw is lost with it. */
    function ended(w: Work | undefined) {
        if (!w?.secret || w.secret.shown) return;
        toast(notice({kind:"state",title:"비밀 값을 표시하지 못했습니다",text:"‘" + w.name + "’ 자동화의 비밀 값을 새로 만들었지만 그 사이 다른 화면을 열었습니다. "
            + "이전 비밀 값은 더 이상 쓸 수 없습니다. 보내는 쪽에 넣을 값이 필요하면 이 자동화를 열고 다시 만드세요."}),{stay:true});
    }
    let listing = 0;
    async function list(send: Send = app.request) {
        const mine = ++listing, answer = await send<{rules: RuleSummary[]}>("automationList");
        // A later question knows more, also if its answer came first.
        if (mine !== listing) return;
        ({rules} = answer);
        listed = true;
        // The first time everything else must be there too: with no rules the start takes the place of the list.
        if (catalog) calm(() => { if (!disposed) drawList(); });
    }
    function drawList() {
        head.drawTrouble();
        editor?.follow?.();
        const back = keepPlace(side);
        side.replaceChildren(...ruleList({rules,listed,projects,opened:work ? {rule:work.rule?.id} : importing ? {} : undefined},{
            create,
            importing:() => leave(openImport),
            everyRun:() => leave(() => { close(); show("main"); void draw(); }),
            open:id => leave(() => { void open(id); }),
        }));
        back();
    }
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    /** What the user asked an agent for, until there is an automation for it. */
    let wished = "";
    const create = () => leave(() => openStart(wished));
    /** The first screen takes the whole width: nothing beside it helps to answer the question. */
    function openStart(text = "") {
        const ready = h("div"), all = () => ready.replaceChildren(preparedList(prepared,use) || "");
        all();
        const view = startView({zone,text,prepared:ready,...(rules.length ? {back:toList} : {}),
            has:need => need === "slack" ? catalog?.triggers.some(t => t.id === "slack/message") ? "ready" : "connect"
                : !catalog?.triggers.some(t => t.id === "issue.assigned") ? "missing" : ground.connections === 0 ? "connect" : "ready",
            connect:need => app.open(need === "slack" ? "plugins" : "integrations"),
            said:text => informed(() => { openSetup(text.trim()); }),example:wish => informed(() => { void make(wish); }),
            empty:() => informed(() => openWork({name:"새 자동화",project:project ?? only(),draft:blank()}))});
        alone({...view,draw() { view.draw(); all(); }});
        view.focus();
    }
    let informTurn = 0;
    /** Whoever answers at once is faster than the first reading, and an answer needs the projects. */
    function informed(act: () => void) {
        const asked = asking, mine = ++informTurn;
        if (catalog) return act();
        const follow = (wait: Promise<void>) => {
            void wait.then(() => {
                if (disposed || asking !== asked || mine !== informTurn) return;
                if (catalog) return act();
                if (wait !== reading) follow(reading);
            });
        };
        follow(stale ? refresh() : reading);
    }
    const settingUp = createIntent();
    /** An agent makes the rule. Whoever wants none gets a first version from the words alone. */
    function openSetup(text: string) {
        wished = text;
        const wish = readWish(text,projects,zone), {mentions} = wish, isOpen = mentions !== undefined && mentions !== project;
        // A name that may be an ordinary word starts nothing in another project without a question.
        alone(setupView({text,...(isOpen ? {likely:project ?? mentions} : {}),project:wish.project ?? (isOpen ? undefined : project) ?? only(),runtime:wish.tool ?? (ground.tool === "codex" ? "codex" : "claude")},
            {app,calm,starting:settingUp,projects,made(rule) { wished = ""; close(); void open(rule); },again:openStart,back:toList,alone:(text,chosen) => { wished = ""; void make(chosen ? {...wish,project:chosen} : wish,text); }}));
    }
    /** Keeps the current history entry in sync with the open rule or run without pushing new entries. */
    function syncPlace() {
        if (!visible || disposed) return;
        const next: Scope = {};
        if (project) next.project = project;
        if (run) next.run = run;
        else if (work?.rule?.id) next.automation = work.rule.id;
        else if (opening) next.automation = opening.id;
        keepScope(next,false);
    }
    /** Something before there is a rule, over the whole width. */
    function alone(view: NonNullable<typeof asking> & {root: HTMLElement}) {
        const back = keepPlace(split,() => body.querySelector("h2"));
        close();
        turn++;
        main.inert = body.inert = false;
        asking = view;
        syncPlace();
        layOut();
        head.root.replaceChildren();
        body.removeAttribute("role");
        body.removeAttribute("aria-labelledby");
        body.replaceChildren(view.root);
        show("main");
        back();
    }
    /** Makes the rule at once and leaves it off. The user reads it and turns it on. */
    async function make({trigger,task,name,tool,project:named,mentions,partly}: Wish, said?: string) {
        const place = named ?? project ?? mentions ?? only(), {solutions} = ground, asked = asking;
        // The settings of the integrations choose for an issue as soon as they have a rule for that. A named project counts more.
        const mapped = trigger?.type === "issue.assigned" && !!solutions && !named;
        let standard: {effective: {environment: string}} | undefined;
        if (place && !mapped) {
            try { standard = await app.request("environmentList",{project:place}); }
            catch (error) { if (!disposed && asking === asked) failed(error); return; }
        }
        if (disposed || asking !== asked) return;
        const draft = {...blank(),...(trigger ? {trigger:structuredClone(trigger)} : {}),limit:1,notify:true};
        setTask(draft,{tool:tool ?? ground.tool,text:task,mapped,environment:standard ? (standard.effective.environment === "docker" ? "docker" : "local") : "docker"});
        openWork({name,project:mapped ? undefined : place,draft,...(said ? {said} : {}),...(!trigger || partly ? {unclear:trigger ? "part" as const : "all" as const} : {})});
        await actions.save(work!);
    }
    /** Where the list would only distract, it is away. */
    function layOut() { drawOrigin(); split.toggleAttribute("data-alone",!!asking || !!work && view === "blocks"); }
    /** From a screen that stands alone, so what was on it ends. */
    const toList = () => leave(() => { listShown(() => { close(); show("list"); void draw(); }); });
    /** The keyboard goes to the line of what was open. */
    function listShown(act: () => void) {
        const at = rules.findIndex(r => r.id === work?.rule?.id), back = keepPlace(split,() => side.querySelectorAll<HTMLElement>(".auto-rule")[at] ?? side);
        act();
        back();
    }
    let leaving = 0;
    async function leave(next: () => void) {
        const mine = ++leaving;
        // What is saved by itself right now is not lost, so nobody is asked about it.
        if (work && dirty()) await actions.kept(work);
        if (disposed || mine !== leaving) return;
        const sure = !dirty() || await app.confirm({title:"저장하지 않은 변경",text:"저장하지 않은 변경을 버릴까요?",action:"버리기",danger:true,signal:question.next()});
        if (sure && !disposed && mine === leaving) next();
    }
    /** Leads to the runs of all rules, unless something else is opened afterwards. */
    function close() {
        question.end();
        editor?.dispose();
        editor = editorOf = undefined;
        ended(work);
        work = undefined;
        choicesWaiting = undefined;
        asking?.dispose?.();
        asking = undefined;
        opening = undefined;
        importing = false;
        view = "runs";
        run = undefined;
        history.forget();
        syncPlace();
        layOut();
        drawList();
        head.draw();
    }
    const placeKept = () => keepPlace(split,() => head.root);
    function openWork(value: Opened, at: View = "blocks", back = placeKept()) {
        const before = work?.rule && work.rule.id === value.rule?.id ? work : undefined;
        const keepRun = before && at === "runs" ? run : undefined;
        if (!keepRun) question.end();
        if (!before) ended(work);
        const w = work = begin(value,before);
        choicesWaiting = undefined;
        opening = undefined;
        importing = false;
        asking?.dispose?.();
        asking = undefined;
        view = at;
        run = keepRun;
        const openTurn = ++turn;
        syncPlace();
        layOut();
        drawList();
        show("main");
        // What is on screen still belongs to the rule before.
        if (!keepRun) main.inert = true;
        void loadChoices().then(() => {
            if (!onScreen(w)) return;
            if (turn !== openTurn) {
                if (view === "runs") drawHead(true);
                back();
                return;
            }
            head.draw(!!keepRun);
            void draw(!!keepRun);
            back();
        });
    }
    /** A slower answer for something the user already left is dropped. */
    async function open(id: string) {
        const mine = opening = {id}, back = placeKept();
        syncPlace();
        // Nothing may be typed into what is about to be replaced.
        main.inert = true;
        try {
            // A new rule may be in the list before the Work that made it knows its ID.
            await actions.known(id);
            if (disposed || opening !== mine) return;
            if (work?.rule?.id !== id) question.end();
            // What still changes this rule comes first. A version read before its end would be out of date at once.
            await actions.settled(id);
            if (disposed || opening !== mine) return;
            const rule = await app.request<RuleDetail>("automationRead",{rule:id});
            if (disposed || opening !== mine) return;
            openWork({rule,name:rule.name,project:rule.project,draft:structuredClone(rule.definition ?? blank()),problems:rule.problems},"blocks",back);
        } catch (error) {
            if (disposed || opening !== mine) return;
            opening = undefined;
            syncPlace();
            main.inert = false;
            // An answer for the rule on screen may have come meanwhile.
            if (!asking) head.draw();
            void draw();
            back();
            failed(error,{again:() => leave(() => { void open(id); })});
        }
    }

    /** Shows what the server has now around what the user edits, and never draws that again. */
    function stored(w: Work, rule: RuleDetail, sent: string) {
        const first = !w.rule;
        answered(w,rule,sent);
        if (first && work === w) syncPlace();
        calm(() => {
            if (!onScreen(w)) return;
            drawHead(true);
            if (view === "edit" || view === "blocks") editor?.show?.(w.problems);
            // Until now this was the list of all rules.
            if (first && view === "runs" && !run) void draw();
        });
    }
    async function removed(w: Work, rule: string, send: Send) {
        // Nobody needs the secret of a deleted rule.
        w.secret = undefined;
        // Choosing the same rule again meanwhile leads nowhere any more.
        const left = work !== w || !!opening && opening.id !== rule;
        if (!left) {
            const back = keepPlace(split,() => side);
            close();
            show("list");
            back();
        }
        try { await list(send); }
        finally { if (!left && !work && !opening && !disposed) void draw(); }
    }

    function choose(next: View, opened?: string) {
        question.end();
        // Among the runs the history finds the place itself, because they come later.
        const back = next === "runs" && (view === "runs" || !work) ? undefined : keepPlace(main,() => run === undefined && head.root.querySelector<HTMLElement>("[role=tab][aria-selected=true]") || head.root);
        view = next;
        run = opened;
        syncPlace();
        layOut();
        head.draw();
        void draw();
        back?.();
    }
    async function turnTo(next: View) {
        const w = work, lost = w && leftBehind(w,next);
        if (w && lost) {
            const sure = await app.confirm({title:"저장하지 않은 변경",action:"버리기",danger:true,text:lost,signal:question.next()});
            if (!onScreen(w)) return;
            if (!sure) { head.draw(); return; }
            giveUp(w);
        }
        choose(next);
    }
    /** Another project offers other values. Until they are there nothing may be typed into the form that they replace. */
    function moved(w: Work) {
        choicesWaiting = w;
        body.inert = view === "edit";
        editor?.follow?.();
        void loadChoices();
    }
    function openImport() {
        close();
        importing = true;
        turn++;
        syncPlace();
        // A rule may still have been opening.
        main.inert = body.inert = false;
        drawList();
        head.draw();
        show("main");
        const {source,content} = importView(draft => openWork({name:"가져온 자동화",project,draft}));
        body.replaceChildren(...content);
        source.focus();
    }
    async function draw(late = false) {
        if (disposed || importing || asking) return;
        const mine = ++turn, current = () => !disposed && mine === turn;
        editor?.dispose();
        editor = editorOf = hook = undefined;
        main.inert = !!opening;
        body.inert = view === "edit" && !!work && !choicesReady(work);
        if (work && (view === "edit" || view === "blocks")) {
            if (!choicesReady(work)) choicesWaiting = work;
            else if (choicesWaiting === work) choicesWaiting = undefined;
        }
        if (view === "runs" || !work) return history.draw(work?.rule?.id,run,current,late);
        const w = work, scroll = history.shows() ? 0 : body.scrollTop;
        history.forget();
        if (view === "code") return body.replaceChildren(...codeView(w,{current,made(view) { editor = view; },failed}));
        if (view === "preview") return body.replaceChildren(...previewView(w,app,{title,ready:() => !actions.refused(w),failed}));
        const form = h("div"), webhook = hook = webhookPart(w,actions);
        if (view === "blocks" && catalog) {
            editorOf = w;
            const shown = editor = flowView(w,head.bar,{catalog,choices:() => choices,choicesReady:() => choicesReady(w),projects,title:startedBy,calm,crew:() => ({runtime:ground.tool,environment:ground.environment ?? "docker"}),
                lacks:() => w.draft.trigger.type.startsWith("issue.") && ground.connections === 0 ? "연결 필요: 설정의 연동에서 이슈 서비스를 연결하세요" : undefined,
                ran:() => rules.find(r => r.id === w.rule?.id)?.last !== undefined,skills:async project => (await app.request<{skills: Skill[]}>("pluginSkills",project ? {project} : {})).skills,
                moved,open:panel => app.open(panel),advanced:() => { void turnTo("edit"); },history:() => choose("runs"),preview:() => { void turnTo("preview"); },
                keep:w => actions.keep(w),apply:w => actions.apply(w),attempt:w => actions.attempt(w),ask:question.next,triggerChanged:() => webhook.show(),failed});
            return body.replaceChildren(shown.root,webhook.root);
        }
        body.replaceChildren(webhook.root,catalog ? form : loading(undefined,"form"));
        if (catalog) { editorOf = w; editor = visualEditor(form,w.draft,{catalog,choices,problems:w.problems,formats:w.formats,ask:question.next,changed:() => webhook.show()}); }
        body.scrollTop = scroll;
    }
    async function loadChoices() {
        const mine = ++choicesTurn, place = work?.project;
        const [found,standard] = await Promise.all([
            offers.of(place).catch(() => noChoices),
            place ? app.request("environmentList",{project:place}).catch(() => undefined) : undefined,
        ]);
        // Another project was chosen meanwhile, and its own answer comes.
        if (disposed || place !== work?.project || mine !== choicesTurn) return;
        choices = found;
        ground.environment = standard ? (standard.effective.environment === "docker" ? "docker" : "local") : undefined;
        choicesOf = place;
        choicesSettled = mine;
        const active = work, waiting = choicesWaiting;
        if (!active || !onScreen(active)) return;
        const needsEdit = waiting === active && view === "edit";
        const needsBlocks = view === "blocks" && editorOf === active;
        if (waiting === active) choicesWaiting = undefined;
        if (needsEdit || needsBlocks) {
            calm(() => {
                if (!onScreen(active) || !choicesReady(active)) return;
                if (view === "edit" && needsEdit) void draw();
                else if (view === "blocks" && editorOf === active) editor?.renew?.();
            });
        }
    }
    const renewal = lateDrawing(main,() => { if (!disposed && work && editorOf === work) editor?.renew?.(); });
    async function loadAccounts() {
        const more = await offers.loadAccounts();
        if (more) renewal.late();
    }
    async function loadGround() {
        const [page,links] = await Promise.all([app.request("pageOptions").catch(() => undefined),
            app.request<{connections: unknown[]; mapping: {solutions: unknown[]}}>("integrationState").catch(() => undefined)]);
        if (disposed) return;
        ground = {
            ...ground,
            ...(page ? {tool:page.defaultTool === "codex" ? "codex" : "claude"} : {}),
            ...(links ? {connections:links.connections.length,solutions:links.mapping.solutions.length} : {}),
        };
        if (page || links) drawAsking();
    }
    let reading = Promise.resolve(), readingTurn = 0;
    function refresh() { return reading = read(); }
    async function read() {
        const mine = ++readingTurn;
        stale = false;
        const keepUnread = () => keepPlace(unreadHost,() => asking ? body.querySelector("h2") ?? body : head.root.checkVisibility() ? head.root : side);
        void loadAccounts();
        void loadGround();
        try {
            const [given,known,carried] = await Promise.all([app.request("projectList"),
                app.request<Catalog>("automationCatalog"),
                app.request<{automations: PreparedAutomation[]}>("pluginAutomations").catch(() => ({automations:[]})),list()]);
            if (disposed || mine !== readingTurn) return;
            await loadChoices();
            await released();
            if (disposed || mine !== readingTurn) return;
            const first = !catalog;
            const nextProjects = given.projects.filter(p => !p.loose);
            const projectsChanged = !first && JSON.stringify(projects) !== JSON.stringify(nextProjects);
            projects.splice(0,projects.length,...nextProjects);
            const nextCatalogKey = JSON.stringify(known);
            const catalogChanged = !first && nextCatalogKey !== catalogKey;
            catalogKey = nextCatalogKey;
            if (catalog) {
                for (const k of Object.keys(catalog)) if (!(k in known) && k !== "names") delete (catalog as unknown as Record<string,unknown>)[k];
                Object.assign(catalog,known,{names});
            } else catalog = {...known,names};
            prepared = carried.automations;
            const backUnread = keepUnread();
            unreadHost.replaceChildren();
            backUnread();
            const back = keepPlace(main,() => head.root);
            drawOrigin();
            back();
            drawList();
            void reread();
            // Never replace a form that somebody is typing in. Only one that waited for its contents is drawn.
            if (asking) return drawAsking();
            // With nothing to list the first question says better what this is for.
            if (first && !rules.length && !work && !opening && !importing && !run) return openStart(wished);
            if (first) head.draw();
            if (!work || view === "runs" || first && (view === "edit" || view === "blocks")) await draw(true);
            else if ((projectsChanged || catalogChanged) && work && editorOf === work && (view === "blocks" || view === "edit")) renewal.late();
        } catch (error) {
            if (disposed || mine !== readingTurn) return;
            stale = true;
            const shown = explain(error);
            if (!shown) return;
            const told = notice(shown,{again:refresh,check:refresh});
            const keepBody = !!asking || !!work || !!opening || importing || run !== undefined || split.dataset.show === "main" || history.shows();
            if (!catalog) {
                if (listed) drawList();
                else side.replaceChildren();
                if (!keepBody) body.replaceChildren();
                else if (work && !editor && (view === "blocks" || view === "edit")) for (const child of [...body.children]) if (child !== hook?.root) child.remove();
            }
            const backUnread = keepUnread();
            unreadHost.replaceChildren(told);
            backUnread();
        }
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = app.onEvents(["automation.run","automation.rules","plugin.changed"],() => {
        stale = true;
        clearTimeout(timer);
        // Many steps may finish at once. Read their state together, and only while somebody looks.
        if (visible) timer = setTimeout(update,300);
    });
    const stopAccounts = app.onEvents(["account.changed"],() => { offers.forgetAccounts(); stale = true; if (visible) void loadAccounts(); });
    function update() {
        if (!visible) return;
        // The place in an answer that is being typed, or an open menu/select, must not be lost.
        const at = document.activeElement;
        const inRuns = (view === "runs" || !work) && at instanceof HTMLElement && body.contains(at)
            && (at.matches("input:not([type=checkbox],[type=radio],[type=file]),textarea") || at.isContentEditable || at.ariaExpanded === "true" || !!at.closest(".ui-menu:popover-open"));
        if (inRuns || openMenu() || at instanceof HTMLElement && head.root.contains(at) && at.ariaExpanded === "true") timer = setTimeout(update,1000);
        else void refresh();
    }
    /** Another page leads to a new rule, one rule or one run. */
    function asked({automation,run:wanted,create:fresh,list:every}: Scope) {
        if (fresh) void create();
        else if (every) { if (work || importing || run !== undefined || asking && rules.length) void toList(); }
        else if (wanted && run !== wanted) void leave(() => { close(); show("main"); choose("runs",wanted); });
        else if (automation && (opening?.id ?? work?.rule?.id) !== automation) void leave(() => { void open(automation); });
    }
    drawList();
    head.draw();
    body.replaceChildren(loading());
    asked(scope);
    return {
        setVisible(next) {
            visible = next;
            question.setVisible(next);
            clearTimeout(timer);
            if (visible && stale) void refresh();
        },
        setScope(next) {
            project = next.project;
            asked(next);
        },
        dirty,
        dispose() {
            disposed = true;
            waits.length = 0;
            asking?.dispose?.();
            ended(work);
            question.dispose();
            clearTimeout(timer);
            stop();
            stopAccounts();
            history.dispose();
            editor?.dispose();
            root.replaceChildren();
        },
    };
};
