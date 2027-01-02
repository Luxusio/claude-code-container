import "../assistant/panel.css";
import "../ui/tokens/work-tokens.css";
import "./applet.css";
import { createIntent } from "../app/change";
import { RequestError, type App, type Panel } from "../app/contract";
import { createDrafts } from "../app/drafts";
import { keepFocus } from "../app/dom";
import { createReading } from "../app/reading";
import { runText, type RunState } from "../automation/parts/run";
import { markdown } from "../assistant/markdown";
import { ring } from "../home/ring";
import type { Tell } from "../home/order";
import { mountNotices } from "../inbox/panel";
import { button, h, iconButton, lateDrawing, menu, notice, restFocus, timeText, bare } from "../ui";
import { pressing } from "../ui/organisms/late";
import { inputsOf } from "./inputs";
import type { Applet } from "./model";

interface Run extends RunState { id: string; createdAt: number; endedAt?: number; message?: string; subject?: {key: string}; sessions: {project: string; session: string}[]; wait?: RunState["wait"] & {question?: string} }
interface Full extends Run { event: {data?: {app?: {values?: Record<string,string>}}}; steps: {activity?: {output?: {answer?: string; shortened?: boolean}; error?: {message?: string}}}[] }
/** What the place around the app does for it. */
export interface Around { covers(sessions: string[]): void; open(): void; edit(): void; remove(): void; tell?: Tell }
const past = 20;
/** The fields on the page, by app, for values that come in later. */
const shownFields = new Map<string,() => void>();
/** What was given and not started yet, by app. A widget is made anew when its app or the page changes. */
const drafts = createDrafts<Record<string,string> | undefined>({fresh:() => undefined,written:Boolean,join:(_,later) => later,moved:(_,id) => shownFields.get(id)?.(),
    kept:{name:"applet",out:values => values,in:value => value as Record<string,string>}});

/** An app where it stands: its inputs and one button, then how it goes, then the result in the same place. Opened, it also lists what it did before. */
export function mountApplet(root: HTMLElement, app: App, applet: Applet, {covers,open,edit,remove,tell}: Around): Panel {
    const {rule} = applet, reading = createReading(app), problem = h("div");
    const initial = ({name,kind,choices = [],optional}: Applet["inputs"][number]) => {
        const saved = applet.values?.[name] ?? "";
        if (kind !== "choice") return saved;
        return choices.includes(saved) ? saved : optional ? "" : choices[0] ?? "";
    };
    const same = (values: Record<string,string>) => applet.inputs.every(i => values[i.name] === initial(i));
    const clean = (raw: Record<string,string>) => Object.fromEntries(applet.inputs.map(i => {
        const v = raw[i.name] ?? applet.values?.[i.name] ?? "";
        return [i.name,i.kind === "choice" ? ((i.choices ?? []).includes(v) ? v : i.optional ? "" : i.choices?.[0] ?? "") : v];
    }));
    const syncDraft = (values: Record<string,string>) => {
        const kept = drafts.known(applet.id);
        if (same(values)) { if (kept !== undefined) drafts.forget(applet.id); }
        else if (kept !== undefined && JSON.stringify(kept) !== JSON.stringify(values)) drafts.set(applet.id,{...values});
    };
    const fields = inputsOf(applet.inputs,{...applet.values,...drafts.known(applet.id)},values => { if (same(values)) drafts.forget(applet.id); else drafts.set(applet.id,values); }), label = applet.action || "실행";
    syncDraft(fields.values);
    const come = () => { const values = drafts.known(applet.id); if (values) { fields.set({...applet.values,...values}); syncDraft(fields.values); } };
    shownFields.set(applet.id,come);
    /** The run on show. Without a choice the newest one. `fresh`: the user turned back to the inputs. */
    let chosen: string | undefined, startingRun: string | undefined, fresh = false, runs: Run[] = [], shown: Full | undefined, sending = false, askedCount = 0, disposed = false;
    let pending: {runs: Run[]; shown: Full | undefined} | undefined;
    const starting = createIntent();
    const start = button(label,undefined,{kind:"main",submit:true,data:{key:"start"},blocked:applet.enabled ? "" : "꺼져 있는 앱입니다."}), last = bare({class:"applet-last",data:{key:"last"},onclick() { chosen = undefined; startingRun = undefined; fresh = false; syncCovered(); void found.refresh(); draw(); }});
    const form = h("form",{class:"applet-form",onsubmit(event: SubmitEvent) { event.preventDefault(); void run(); }},fields.root,h("div",{class:"applet-foot"},fields.problem,last,start));
    const off = applet.enabled ? undefined : h("div",{class:"applet-off"},notice({kind:"state",title:"꺼져 있는 앱입니다",text:"이 앱의 자동화가 꺼져 있어 실행할 수 없습니다."},{next:{label:"다시 켜기",run:() => turnOn(),data:{key:"on"}}}));
    const now = h("div",{class:"applet-now",tabIndex:-1}), asks = h("div",{class:"applet-asks"}), answer = h("div",{class:"applet-result talk-answer",data:{key:"result",lateRest:""},attrs:{tabindex:"0",role:"region","aria-label":applet.name + " 결과"}}), state = h("div",{class:"applet-state",attrs:{role:"status"}});
    const foot = h("div",{class:"applet-foot"}), list = h("div",{class:"applet-past"});
    now.append(state,asks,answer,foot);
    const options = iconButton("more",applet.name + " 메뉴",undefined,{data:{key:"menu"}}), body = h("div",{class:"applet"},form,now,list);
    menu(options,() => [{label:"앱 설정",icon:"edit",run:edit},...(chosenRun()?.sessions.length ? [{label:"세션 열기",icon:"terminal",run:() => session()}] : []),{label:"앱 삭제",icon:"close",run:remove}]);
    const heading = h("h2",{},applet.name);
    root.replaceChildren(h("header",{},heading,iconButton("expand",applet.name + " 펼치기",open,{data:{expand:"",key:"expand"}}),options),problem,...(off ? [off] : []),body);

    const newest = () => runs.reduce<Run | undefined>((a,b) => a && a.createdAt >= b.createdAt ? a : b,undefined);
    const awaitingStart = () => startingRun !== undefined && chosen === startingRun && !runs.some(r => r.id === startingRun);
    const chosenRun = () => runs.find(r => r.id === chosen) ?? (awaitingStart() ? undefined : newest());
    function session() {
        const at = chosenRun()?.sessions.at(-1);
        if (at) app.select({project:at.project,session:at.session});
    }
    async function run() {
        if (sending || !applet.enabled || !fields.ready()) return;
        const raw = {...fields.values};
        const values = Object.fromEntries(Object.entries(raw).map(([k,v]) => [k,v.trim()]));
        sending = true;
        draw();
        try {
            const {value} = await app.change({about:applet.name,shown:() => !disposed && root.checkVisibility(),done:() => "시작했습니다. 끝나면 홈의 위젯에 결과가 나옵니다.",
                run:send => starting.run(values,requestId => send<{run: string}>("appletRun",{id:applet.id,requestId,values}))});
            drafts.forget(applet.id,current => JSON.stringify(current) === JSON.stringify(raw));
            if (disposed) return;
            chosen = value.run;
            startingRun = value.run;
            fresh = false;
            syncCovered();
            await found.refresh();
        } catch (error) {
            // They have just said no, so that is no failure.
            if (!disposed && !(error instanceof RequestError && error.code === "trust-needed")) app.failed(error,{check:found.refresh});
        } finally { sending = false; if (!disposed) draw(); }
    }
    async function turnOn() {
        // The page makes the widget anew when it hears of it.
        try { await app.change({about:applet.name,done:() => "켰습니다.",run:send => send("automationEnable",{rule,enabled:true})}); }
        catch (error) { if (!disposed) app.failed(error); }
    }
    async function cancel(id: string) {
        try { await app.change({about:applet.name,done:() => "중지했습니다.",run:send => found.during(() => send("automationCancel",{run:id}))}); }
        catch (error) { if (!disposed) app.failed(error,{check:found.refresh}); }
    }
    function again() {
        startingRun = undefined;
        fresh = true;
        from = undefined;
        syncCovered();
        draw();
        if (body.dataset.view !== "form") {
            restFocus(now.checkVisibility() ? now : heading);
            return;
        }
        // In a field of one line or select a second Enter would act or open a list.
        const first = fields.root.querySelector<HTMLElement>("input,textarea,.ui-select");
        restFocus(first?.matches("textarea") ? first : first ? fields.root : heading);
    }

    const over = (r: Run) => r.endedAt !== undefined || r.status === "failed";
    /** What the user pressed in the form before the run took its place. If there is no run after all, they are back at that. */
    let from: HTMLElement | undefined;
    function commitPending() {
        if (!pending) return;
        const next = pending;
        pending = undefined;
        runs = next.runs;
        shown = next.shown;
        if (startingRun && runs.some(r => r.id === startingRun)) startingRun = undefined;
        // Only the run currently shown inside this tile is covered here; concurrent runs still surface on Home.
        syncCovered();
    }
    /** Of the inputs and the run on show one can take the place of the other. The focus goes along, so that Tab and Escape still work here. */
    function draw() {
        if (disposed) return;
        const active = document.activeElement as HTMLElement | null, typing = form.contains(active), reading = now.contains(active), listing = list.contains(active);
        commitPending();
        keepFocus(body,undefined,drawAll);
        const after = document.activeElement as HTMLElement | null;
        const lostActive = !after || after === document.body || !after.isConnected || !after.checkVisibility();
        if (typing && !form.checkVisibility()) from = active ?? undefined;
        if (typing && (!form.checkVisibility() || lostActive) && now.checkVisibility() || reading && now.checkVisibility() && lostActive) restFocus(now);
        else if (typing && lostActive) restFocus(form.checkVisibility() ? form : heading);
        else if (reading && !now.checkVisibility()) { restFocus(from?.isConnected && from.checkVisibility() ? from : form); from = undefined; }
        else if (listing && (document.activeElement === document.body || !list.checkVisibility())) restFocus(list.checkVisibility() && list.childElementCount ? list : now.checkVisibility() ? now : form.checkVisibility() ? form : heading);
    }
    /** On large/expanded tiles `.applet-form` stays beside `.applet-now`, so typing in `.applet-form` must not freeze live updates to `.applet-now`/`.applet-past`. */
    const splitView = () => {
        const tile = root.closest<HTMLElement>(".tile");
        return !!tile && (tile.hasAttribute("data-open") || tile.dataset.size === "large");
    };
    let pendingSplit = false;
    const drawSplit = () => {
        if (pressedForm() || pressedList()) { pendingSplit = true; return; }
        pendingSplit = false;
        draw();
    };
    const typedBody = lateDrawing(body,draw);
    const typedNow = lateDrawing(now,drawSplit);
    const pressedForm = pressing(form,() => { if (pendingSplit && !disposed) typedNow.late(); });
    const pressedList = pressing(list,() => { if (pendingSplit && !disposed) typedNow.late(); });
    const late = () => {
        if (!body.isConnected) { typedBody.now(); return; }
        if (splitView()) typedNow.late();
        else typedBody.late();
    };
    function drawAll() {
        const pendingStart = sending || awaitingStart();
        const r = chosenRun(), latest = newest(), running = pendingStart || !!r && !over(r);
        body.dataset.view = running || r && !fresh ? "now" : "form";
        body.toggleAttribute("data-asked",!pendingStart && askedCount > 0);
        start.setAttribute("aria-busy",String(sending));
        last.hidden = !latest;
        last.textContent = latest ? "지난 결과 · " + timeText(latest.endedAt ?? latest.createdAt) : "";
        tell?.(undefined);
        list.replaceChildren(...(runs.length ? [h("h3",{},"지난 실행"),...[...runs].sort((a,b) => b.createdAt - a.createdAt).map(p =>
            bare({attrs:{"aria-pressed":String(!pendingStart && p.id === r?.id)},data:{run:p.id,key:"run:" + p.id},onclick() { chosen = p.id; startingRun = undefined; fresh = false; syncCovered(); void found.refresh(); draw(); }},
                h("span",{},p.subject?.key || applet.name),h("small",{},[p.status === "done" ? "" : runText(p),timeText(p.createdAt)].filter(Boolean).join(" · "))))] : []));
        if (pendingStart || !r) {
            state.replaceChildren(...(pendingStart ? [going("시작하는 중")] : []));
            answer.replaceChildren();
            answer.hidden = true;
            foot.replaceChildren(...(!sending && awaitingStart() ? [button("다시",again,{data:{again:"",key:"again"}})] : []));
            return;
        }
        // What was asked is what tells one result from another.
        const about = r.subject?.key, full = shown?.id === r.id ? shown : undefined;
        const text = full?.steps.find(s => s.activity?.output?.answer !== undefined)?.activity?.output;
        const waits = r.wait && r.status !== "event" ? r.wait.question ?? "" : "";
        if (running) state.replaceChildren(going(r.wait?.cause === "job" ? "작업 중" : runText(r),[about,timeText(r.createdAt) + " 시작"].filter(Boolean).join(" · ")),...(waits ? [h("p",{class:"ui-quiet"},waits)] : []));
        else if (r.status !== "done") state.replaceChildren(notice({kind:"state",title:runText(r),text:full?.steps.find(s => s.activity?.error)?.activity?.error?.message ?? r.message ?? "세션에서 어떻게 됐는지 확인하세요."}));
        else state.replaceChildren(...(about ? [h("p",{class:"applet-about"},about)] : []));
        answer.replaceChildren(...(!running && text?.answer ? [...(text.shortened ? [h("p",{class:"ui-quiet"},"앞부분이 잘렸습니다. 전체는 세션에 있습니다.")] : []),...markdown(text.answer)] : []));
        answer.hidden = !answer.childElementCount;
        foot.replaceChildren(h("span",{class:"ui-quiet"},running ? "" : timeText(r.endedAt ?? r.createdAt)),
            ...[r.sessions.length ? button(running ? "세션 보기" : "이어서 대화",session,{kind:"quiet",data:{key:"session"}}) : undefined,
                running ? button("중지",() => cancel(r.id),{kind:"quiet",data:{key:"cancel:" + r.id}}) : button("다시",again,{data:{again:"",key:"again"}})].filter(b => b !== undefined));
    }
    const going = (title: string, detail = "") => h("div",{class:"applet-going"},(() => { const made = ring(.28,{}); made.classList.add("applet-turning"); return made; })(),h("div",{},h("strong",{},title),detail && h("span",{class:"ui-quiet"},detail)));
    const notices = mountNotices(asks,app,{silent:true,lead:true,shows:n => !!n.session && !!chosenRun()?.sessions.some(s => s.session === n.session),key:() => { const s = chosenRun()?.sessions; return s?.length ? JSON.stringify(s) : undefined; },
        names:() => ({title:applet.name,detail:chosenRun()?.subject?.key ?? ""}),count(number) { askedCount = number; body.toggleAttribute("data-asked",!(sending || awaitingStart()) && number > 0); },left:() => restFocus(now.checkVisibility?.() !== false ? now : heading)});
    const syncCovered = () => {
        const r = chosenRun();
        covers(r && !over(r) ? r.sessions.map(s => s.session) : []);
        notices.setScope?.({});
    };
    const found = reading.reader({of:() => rule,place:problem,events:["automation.run"],every:60000,
        async read(rule,signal) {
            const {runs} = await app.request<{runs: Run[]}>("automationRuns",{rule,limit:past},signal);
            const at = runs.find(r => r.id === chosen) ?? (startingRun && chosen === startingRun ? undefined : runs.reduce<Run | undefined>((a,b) => a && a.createdAt >= b.createdAt ? a : b,undefined));
            return {runs,shown:at && over(at) ? await app.request<Full>("automationRun",{run:at.id},signal) : undefined};
        },
        draw(next) {
            pending = {runs:next?.runs ?? [],shown:next?.shown};
            late();
        }});
    const panel = reading.panel({});
    return {ready:panel.ready!,setScope:panel.setScope,dirty:() => { const kept = drafts.known(applet.id); return kept !== undefined && !same(clean(kept)) || !!notices.dirty?.(); },
        setVisible(next) { panel.setVisible(next); notices.setVisible(next); },
        dispose() { disposed = true; pending = undefined; if (shownFields.get(applet.id) === come) shownFields.delete(applet.id); panel.dispose(); notices.dispose(); covers([]); root.replaceChildren(); }};
}
