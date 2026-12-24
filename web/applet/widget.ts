import "../assistant/panel.css";
import "../app/work-tokens.css";
import "./applet.css";
import { RequestError, type App, type Panel } from "../app/contract";
import { createReading } from "../app/reading";
import { askTrust } from "../automation/trust";
import { runText, type RunState } from "../automation/parts/run";
import { markdown } from "../assistant/markdown";
import { ring } from "../home/ring";
import type { Tell } from "../home/order";
import { mountNotices } from "../inbox/panel";
import { button, h, iconButton, menu, notice, timeText } from "../ui";
import { inputsOf } from "./inputs";
import type { Applet } from "./model";

interface Run extends RunState { id: string; createdAt: number; endedAt?: number; message?: string; subject?: {key: string}; sessions: {project: string; session: string}[]; wait?: RunState["wait"] & {question?: string} }
interface Full extends Run { event: {data?: {app?: {values?: Record<string,string>}}}; steps: {activity?: {output?: {answer?: string; shortened?: boolean}; error?: {message?: string}}}[] }
/** What the place around the app does for it. */
export interface Around { covers(sessions: string[]): void; open(): void; edit(): void; remove(): void; tell?: Tell }
const past = 20;

/** An app where it stands: its inputs and one button, then how it goes, then the result in the same place. Opened, it also lists what it did before. */
export function mountApplet(root: HTMLElement, app: App, applet: Applet, {covers,open,edit,remove,tell}: Around): Panel {
    const {rule} = applet, reading = createReading(app), problem = h("div");
    const fields = inputsOf(applet.inputs,applet.values), label = applet.action || "실행";
    /** The run on show. Without a choice the newest one. `fresh`: the user turned back to the inputs. */
    let chosen: string | undefined, fresh = false, runs: Run[] = [], shown: Full | undefined, sending = false;
    /** Without a certain answer, pressing again asks for the same run. */
    let request: {id: string; of: string} | undefined;
    const start = button(label,undefined,{kind:"main",submit:true}), last = h("button",{type:"button",class:"applet-last",onclick:() => { fresh = false; draw(); }});
    const form = h("form",{class:"applet-form",onsubmit(event: SubmitEvent) { event.preventDefault(); void run(); }},fields.root,h("div",{class:"applet-foot"},fields.problem,last,start));
    const now = h("div",{class:"applet-now"}), asks = h("div",{class:"applet-asks"}), answer = h("div",{class:"applet-result talk-answer",attrs:{tabindex:"0",role:"region","aria-label":applet.name + " 결과"}}), state = h("div",{class:"applet-state",attrs:{role:"status"}});
    const foot = h("div",{class:"applet-foot"}), list = h("div",{class:"applet-past"});
    now.append(state,asks,answer,foot);
    const options = iconButton("more",applet.name + " 메뉴"), body = h("div",{class:"applet"},form,now,list);
    menu(options,() => [{label:"앱 설정",icon:"edit",run:edit},...(chosenRun()?.sessions.length ? [{label:"세션 열기",icon:"terminal",run:() => session()}] : []),{label:"앱 삭제",icon:"close",run:remove}]);
    root.replaceChildren(h("header",{},h("h2",{},applet.name),iconButton("expand",applet.name + " 펼치기",open,{data:{expand:""}}),options),problem,body);

    const newest = () => runs.reduce<Run | undefined>((a,b) => a && a.createdAt >= b.createdAt ? a : b,undefined);
    const chosenRun = () => runs.find(r => r.id === chosen) ?? newest();
    function session() {
        const at = chosenRun()?.sessions.at(-1);
        if (at) app.select({project:at.project,session:at.session});
    }
    async function run() {
        if (sending || !fields.ready()) return;
        const values = {...fields.values}, of = JSON.stringify(values);
        if (request?.of !== of) request = {id:crypto.randomUUID(),of};
        const send = () => app.change({about:applet.name,shown:() => root.checkVisibility(),done:() => "시작했습니다. 끝나면 홈의 위젯에 결과가 나옵니다.",run:async send => {
            const ask = {id:applet.id,requestId:request!.id,values};
            try { return await send<{run: string}>("appletRun",ask); }
            catch (error) {
                if (!(error instanceof RequestError && error.code === "trust-needed") || !await askTrust(app,send,error)) throw error;
                return send<{run: string}>("appletRun",ask);
            }
        }});
        sending = true;
        draw();
        try {
            const {value} = await send();
            request = undefined;
            chosen = value.run;
            fresh = false;
            await found.refresh();
        } catch (error) {
            const open = error instanceof RequestError && (error.kind === "unsure" || error.uncertain || error.code === "offline");
            if (!open) request = undefined;
            // They have just said no, so that is no failure.
            if (!(error instanceof RequestError && error.code === "trust-needed")) app.failed(error,{check:found.refresh});
        } finally { sending = false; draw(); }
    }
    async function cancel(id: string) {
        try { await app.change({about:applet.name,done:() => "중지했습니다.",run:send => found.during(() => send("automationCancel",{run:id}))}); }
        catch (error) { app.failed(error,{check:found.refresh}); }
    }
    function again() { fresh = true; draw(); fields.root.querySelector<HTMLElement>("input,textarea,select")?.focus(); }

    const over = (r: Run) => r.endedAt !== undefined || r.status === "failed";
    function draw() {
        const r = chosenRun(), latest = newest(), running = sending || !!r && !over(r);
        body.dataset.view = running || r && !fresh ? "now" : "form";
        start.setAttribute("aria-busy",String(sending));
        last.hidden = !latest;
        last.textContent = latest ? "지난 결과 · " + timeText(latest.endedAt ?? latest.createdAt) : "";
        tell?.(undefined);
        list.replaceChildren(...(runs.length ? [h("h3",{},"지난 실행"),...[...runs].sort((a,b) => b.createdAt - a.createdAt).map(p =>
            h("button",{type:"button",attrs:{"aria-pressed":String(p.id === r?.id)},data:{run:p.id},onclick() { chosen = p.id; fresh = false; void found.refresh(); draw(); }},
                h("span",{},p.subject?.key || applet.name),h("small",{},[p.status === "done" ? "" : runText(p),timeText(p.createdAt)].filter(Boolean).join(" · "))))] : []));
        if (!r) { state.replaceChildren(...(sending ? [going("시작하는 중")] : [])); answer.replaceChildren(); foot.replaceChildren(); return; }
        // What was asked is what tells one result from another.
        const about = r.subject?.key, full = shown?.id === r.id ? shown : undefined;
        const text = full?.steps.find(s => s.activity?.output?.answer !== undefined)?.activity?.output;
        const waits = r.wait && r.status !== "event" ? r.wait.question ?? "" : "";
        if (running) state.replaceChildren(going(sending ? "시작하는 중" : r.wait?.cause === "job" ? "작업 중" : runText(r),[about,timeText(r.createdAt) + " 시작"].filter(Boolean).join(" · ")),...(waits ? [h("p",{class:"ui-quiet"},waits)] : []));
        else if (r.status !== "done") state.replaceChildren(notice({kind:"state",title:runText(r),text:full?.steps.find(s => s.activity?.error)?.activity?.error?.message ?? r.message ?? "세션에서 어떻게 됐는지 확인하세요."}));
        else state.replaceChildren(...(about ? [h("p",{class:"applet-about"},about)] : []));
        answer.replaceChildren(...(!running && text?.answer ? [...(text.shortened ? [h("p",{class:"ui-quiet"},"앞부분이 잘렸습니다. 전체는 세션에 있습니다.")] : []),...markdown(text.answer)] : []));
        answer.hidden = !answer.childElementCount;
        foot.replaceChildren(h("span",{class:"ui-quiet"},running ? "" : timeText(r.endedAt ?? r.createdAt)),
            ...(sending ? [] : [r.sessions.length ? button(running ? "세션 보기" : "이어서 대화",session,{kind:"quiet"}) : undefined,
                running ? button("중지",() => cancel(r.id),{kind:"quiet"}) : button("다시",again,{data:{again:""}})]).filter(b => b !== undefined));
    }
    const going = (title: string, detail = "") => h("div",{class:"applet-going"},(() => { const made = ring(.28,{}); made.classList.add("applet-turning"); return made; })(),h("div",{},h("strong",{},title),detail && h("span",{class:"ui-quiet"},detail)));
    const notices = mountNotices(asks,app,{silent:true,lead:true,shows:n => !!n.session && !!chosenRun()?.sessions.some(s => s.session === n.session),key:() => JSON.stringify([chosenRun()?.sessions]),
        names:() => ({title:applet.name,detail:chosenRun()?.subject?.key ?? ""}),count(number) { body.toggleAttribute("data-asked",number > 0); }});
    const found = reading.reader({of:() => rule,place:problem,events:["automation.run"],every:60000,
        async read(rule,signal) {
            const {runs} = await app.request<{runs: Run[]}>("automationRuns",{rule,limit:past},signal);
            const at = runs.find(r => r.id === chosen) ?? runs.reduce<Run | undefined>((a,b) => a && a.createdAt >= b.createdAt ? a : b,undefined);
            return {runs,shown:at && over(at) ? await app.request<Full>("automationRun",{run:at.id},signal) : undefined};
        },
        draw(next) {
            runs = next?.runs ?? [];
            shown = next?.shown;
            // The question of its session is asked here.
            covers(runs.flatMap(r => over(r) ? [] : r.sessions.map(s => s.session)));
            notices.setScope?.({});
            draw();
        }});
    const panel = reading.panel({});
    return {ready:panel.ready!,setScope:panel.setScope,dirty:() => notices.dirty?.() ?? false,
        setVisible(next) { panel.setVisible(next); notices.setVisible(next); },
        dispose() { panel.dispose(); notices.dispose(); covers([]); root.replaceChildren(); }};
}
