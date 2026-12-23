import "./panel.css";
import { questions } from "../accounts/parts/question";
import type { App, PanelModule, Scope, Send } from "../app/contract";
import { explain } from "../app/errors";
import { h, loading, notice, toast } from "../ui";
import { ruleActions } from "./actions";
import { choicesFrom, noChoices } from "./choices";
import { codeView, importView } from "./document";
import { visualEditor } from "./editor";
import { workHead } from "./head";
import { runHistory } from "./history";
import { ruleList } from "./list";
import type { Catalog, Problem, RuleDetail, RuleSummary } from "./model";
import { previewView } from "./preview";
import { webhookPart } from "./webhook";
import { answered, begin, blank, edited, giveUp, leftBehind, type Opened, type View, type Work } from "./work";

export const mount: PanelModule["mount"] = (root, app: App, scope) => {
    let visible = false, disposed = false, turn = 0, stale = true;
    let rules: RuleSummary[] = [], listed = false, projects: {id: string; name: string}[] = [], catalog: Catalog | undefined;
    /** What the fields offer, and the project it belongs to. */
    let choices = noChoices, choicesOf: string | undefined;
    let work: Work | undefined, view: View = "edit", run: string | undefined, importing = false;
    /** The rule that the user chose, until it was read. What finishes meanwhile must not take its place. */
    let opening: {id: string} | undefined;
    let editor: {dispose(): void; show?(problems: Problem[]): void; renew?(): void} | undefined, hook: {show(): void} | undefined;
    let project = scope.project;
    /** Grows with everything the user does in `main`. An answer opens another view only if nothing was done since its question. */
    let used = 0;
    const offers = choicesFrom(app), question = questions();

    const side = h("nav",{class:"auto-list",attrs:{"aria-label":"자동화 목록"}});
    const body = h("div",{class:"auto-body"});
    const head = workHead({panel:body,now,back:() => show("list"),moved,turnTo:next => { void turnTo(next); },runList:() => choose("runs"),
        save:w => actions.save(w),apply:w => actions.apply(w),enable:(w,rule) => actions.enable(w,rule),start:(w,rule) => actions.start(w,rule),
        remove:(w,rule) => { void actions.remove(w,rule); }});
    const main = h("div",{class:"auto-main"},head.root,body);
    for (const type of ["pointerdown","keydown","input"]) main.addEventListener(type,() => { used++; },true);
    /** Where there is no room for both, only one of the list and the opened thing is shown. */
    const split = h("div",{class:"auto-split",data:{show:"list"}},side,main);
    root.replaceChildren(h("div",{class:"auto"},split));
    const show = (part: "list" | "main") => { split.dataset.show = part; };
    const title = (type: string) => type === "code" ? "TypeScript 코드" : catalog?.operations.find(o => o.id === type)?.title ?? type;
    const startedBy = (type: string) => (catalog?.triggers.find(t => t.id === type) ?? catalog?.events.find(e => e.type === type))?.title ?? type;
    const actions = ruleActions({app,head,question,onScreen,used:() => used,listed:() => rules.map(r => r.id),stored,showProblems,started,
        renewed,moved:w => { if (onScreen(w)) hook?.show(); },removed,list,refresh,failed});
    const history = runHistory(body,{app,title,startedBy,named:() => !!catalog,again:draw,open:id => choose("runs",id),failed});

    function now() {
        return {work,view,run,importing,projects,trouble:rules.find(r => r.id === work?.rule?.id)?.trouble};
    }
    const dirty = () => !!work && edited(work);
    function onScreen(w: Work | undefined) { return work === w && !opening && !disposed; }
    function failed(error: unknown, actions?: Parameters<App["failed"]>[1]) { if (!disposed) app.failed(error,actions); }
    function showProblems(w: Work, problems: Problem[], free: boolean) {
        w.problems = problems;
        if (!onScreen(w)) return;
        const wrong = problems.some(p => !p.warning);
        if (view === "edit") editor?.show?.(problems);
        else if (wrong && free && w.unread === undefined) choose("edit");
        if (wrong && view !== "edit") return head.tell("먼저 고칠 문제가 있습니다.",{label:"화면 편집에서 보기",run:() => turnTo("edit")});
        if (wrong) head.tell("표시된 문제를 먼저 고치세요.");
        if (free) body.querySelector(".ui-notice.input")?.scrollIntoView({block:"nearest"});
    }
    function started(id: string, free: boolean) {
        if (free) choose("runs",id);
        else head.tell("실행을 시작했습니다.",{label:"실행 보기",run:() => choose("runs",id)},"info");
    }
    function renewed(w: Work) {
        if (onScreen(w)) hook?.show();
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
        if (!disposed) drawList();
    }
    /** Why the last reading failed, above what was known. It goes with the next one that works. */
    let unread: HTMLElement | undefined;
    function drawList() {
        head.drawTrouble();
        side.replaceChildren(...(unread ? [unread] : []),...ruleList({rules,listed,projects,opened:work ? {rule:work.rule?.id} : importing ? {} : undefined},{
            create,
            importing:() => leave(openImport),
            everyRun:() => leave(() => { close(); show("main"); void draw(); }),
            open:id => leave(() => { void open(id); }),
        }));
    }
    const create = () => leave(() => openWork({name:"새 자동화",project,draft:blank()}));
    async function leave(next: () => void) {
        const sure = !dirty() || await app.confirm({title:"저장하지 않은 변경",text:"저장하지 않은 변경을 버릴까요?",action:"버리기",danger:true});
        if (sure) next();
    }
    /** Leads to the runs of all rules, unless something else is opened afterwards. */
    function close() {
        question.end();
        editor?.dispose();
        editor = undefined;
        ended(work);
        work = undefined;
        opening = undefined;
        importing = false;
        view = "runs";
        run = undefined;
        history.forget();
        drawList();
        head.draw();
    }
    function openWork(value: Opened) {
        question.end();
        const before = work?.rule && work.rule.id === value.rule?.id ? work : undefined;
        if (!before) ended(work);
        const w = work = begin(value,before);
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
            head.draw();
            void draw();
        });
    }
    /** A slower answer for something the user already left is dropped. */
    async function open(id: string) {
        const mine = opening = {id};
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
            openWork({rule,name:rule.name,project:rule.project,draft:structuredClone(rule.definition ?? blank()),problems:rule.problems});
        } catch (error) {
            if (disposed || opening !== mine) return;
            opening = undefined;
            main.inert = false;
            // An answer for the rule on screen may have come meanwhile.
            head.draw();
            void draw();
            failed(error,{again:() => leave(() => { void open(id); })});
        }
    }

    /** Shows what the server has now around what the user edits, and never draws that again. */
    function stored(w: Work, rule: RuleDetail, sent: string) {
        const first = !w.rule;
        answered(w,rule,sent);
        if (!onScreen(w)) return;
        head.draw(true);
        hook?.show();
        if (view === "edit") editor?.show?.(w.problems);
        // Until now this was the list of all rules.
        if (first && view === "runs" && !run) void draw();
    }
    async function removed(w: Work, rule: string, send: Send) {
        // Nobody needs the secret of a deleted rule.
        w.secret = undefined;
        // Choosing the same rule again meanwhile leads nowhere any more.
        const left = work !== w || !!opening && opening.id !== rule;
        if (!left) {
            close();
            show("list");
        }
        await list(send);
        if (!left && !work) void draw();
    }

    function choose(next: View, opened?: string) {
        view = next;
        run = opened;
        head.draw();
        void draw();
    }
    async function turnTo(next: View) {
        const w = work, lost = w && leftBehind(w,next);
        if (w && lost) {
            const sure = await app.confirm({title:"저장하지 않은 변경",action:"버리기",danger:true,text:lost});
            if (!onScreen(w)) return;
            if (!sure) { head.draw(); return; }
            giveUp(w);
        }
        choose(next);
    }
    /** Another project offers other values. Until they are there nothing may be typed into the form that they replace. */
    function moved(w: Work) {
        body.inert = view === "edit";
        void loadChoices().then(() => { if (work === w && w.project === choicesOf && view === "edit") void draw(); });
    }
    function openImport() {
        close();
        importing = true;
        turn++;
        // A rule may still have been opening.
        main.inert = body.inert = false;
        drawList();
        head.draw();
        show("main");
        const {source,content} = importView(draft => openWork({name:"가져온 자동화",project,draft}));
        body.replaceChildren(...content);
        source.focus();
    }
    async function draw() {
        if (disposed || importing) return;
        const mine = ++turn, current = () => !disposed && mine === turn;
        editor?.dispose();
        editor = hook = undefined;
        main.inert = !!opening;
        body.inert = view === "edit" && !!work && work.project !== choicesOf;
        if (view === "runs" || !work) return history.draw(work?.rule?.id,run,current);
        const w = work, scroll = history.shows() ? 0 : body.scrollTop;
        history.forget();
        if (view === "code") return body.replaceChildren(...codeView(w,{current,made(view) { editor = view; },failed}));
        if (view === "preview") return body.replaceChildren(...previewView(w,app,{title,ready:() => !actions.refused(w),failed}));
        const form = h("div"), webhook = hook = webhookPart(w,actions);
        body.replaceChildren(webhook.root,catalog ? form : loading());
        if (catalog) editor = visualEditor(form,w.draft,{catalog,choices,problems:w.problems,formats:w.formats,changed:() => undefined});
        body.scrollTop = scroll;
    }
    async function loadChoices() {
        const place = work?.project, found = await offers.of(place);
        // Another project was chosen meanwhile, and its own answer comes.
        if (place !== work?.project) return;
        choices = found;
        choicesOf = place;
    }
    async function loadAccounts() {
        const more = await offers.loadAccounts();
        if (more && !disposed && !main.contains(document.activeElement)) editor?.renew?.();
    }
    async function refresh() {
        stale = false;
        void loadAccounts();
        try {
            const [given,known] = await Promise.all([app.request<{projects: {id: string; name: string; loose?: true}[]}>("projectList"),
                app.request<Catalog>("automationCatalog"),list()]);
            if (disposed) return;
            const first = !catalog;
            projects = given.projects.filter(p => !p.loose);
            catalog = known;
            await loadChoices();
            unread = undefined;
            drawList();
            // Never replace a form that somebody is typing in. Only one that waited for its contents is drawn.
            if (first) head.draw();
            if (!work || view === "runs" || first && view === "edit") await draw();
        } catch (error) {
            stale = true;
            const shown = !disposed && explain(error);
            if (!shown) return;
            const told = notice(shown,{again:refresh,check:refresh});
            if (listed) {
                unread = told;
                return drawList();
            }
            side.replaceChildren(told);
            body.replaceChildren();
        }
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = app.onEvents(["automation.run","automation.rules"],() => {
        stale = true;
        clearTimeout(timer);
        // Many steps may finish at once. Read their state together, and only while somebody looks.
        if (visible) timer = setTimeout(update,300);
    });
    const stopAccounts = app.onEvents(["account.changed"],() => { offers.forgetAccounts(); stale = true; });
    function update() {
        if (!visible) return;
        // The place in an answer that is being typed must not be lost.
        if (view === "runs" && body.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) timer = setTimeout(update,1000);
        else void refresh();
    }
    /** Another page leads to a new rule, one rule or one run. */
    function asked({automation,run:wanted,create:fresh}: Scope) {
        if (fresh) void create();
        else if (wanted) void leave(() => { close(); show("main"); choose("runs",wanted); });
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
            ended(work);
            question.dispose();
            clearTimeout(timer);
            stop();
            stopAccounts();
            editor?.dispose();
            root.replaceChildren();
        },
    };
};
