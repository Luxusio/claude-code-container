import type { Wait } from "../../src/automation/domain/run.js";
import type { Unread } from "../../src/dashboard/domain/index.js";
import { sessionWords } from "../../src/agent/domain/index.js";
import type { App, Panel } from "../app/contract";
import type { Computer } from "../app/computers";
import { page } from "../app/page";
import { nameOf, runtimes, sessionState, workTexts, type Helper, type ShownSession, type Work } from "../app/labels";
import { hasAutomation } from "../app/offered";
import { createReading } from "../app/reading";
import { partly, unreadLine } from "../app/unread";
import { archived, relations, treeRows, waits, type TreeSession } from "../app/tree";
import { runText, runTone } from "../automation/parts/run";
import { homes as shared } from "./homes";
import { progress, states, whyText, type TaskRow } from "../tasks/words";
import type { Tell } from "./order";
import { ring } from "./ring";
import { dot, type Tone } from "../ui/atoms/badge";
import { button } from "../ui/atoms/button";
import { h } from "../ui/element";
import { meter } from "../ui/atoms/meter";
import { bare } from "../ui/atoms/bare";

export type RunningSession = ShownSession & TreeSession & {project: string; projectName?: string; subagents?: Helper[]};
export interface OpenRun { id: string; name: string; status: string; wait?: Wait; project?: string; createdAt: number; sessions?: {project: string; session: string}[] }
/** One piece of work, however many sessions, tasks and automations belong to it. */
export interface Job {
    id: string; title: string; tone: Tone;
    /** Who does it, where and how that goes. */
    state: string;
    /** What comes next, or why it does not go on. */
    detail?: string;
    steps?: {done: number; all: number};
    /** Its session, or one below it, waits for an answer of the user. */
    asks?: true;
    session?: {project: string; session: string}; /** Where it is on the page of another computer. */ there?: {computer: string; at: string}; project?: string; task?: string; run?: string; at: number;
}

const works = (s: RunningSession) => (s.state === "running" || s.state === "unknown") && !archived(s);
/** The rows of the list on the left in which something runs, whoever waits for the user first, then the newest. What agents started is
 *  only counted, also below a session that has ended. */
export function shownSessions(sessions: RunningSession[]) {
    const asks = (s: RunningSession, below: Work) => Number(waits(s) || below.waiting > 0);
    return treeRows(sessions).active.flatMap(({session,work}) => session && (works(session) || work.running) ? [{session,below:work}] : [])
        .sort((a,b) => asks(b.session,b.below) - asks(a.session,a.below) || (b.session.createdAt ?? 0) - (a.session.createdAt ?? 0));
}
function ofTasks(tasks: TaskRow[]): Pick<Job,"detail" | "steps" | "tone"> {
    const steps = tasks.flatMap(t => t.steps), stuck = tasks.find(t => t.shown.state === "attention"), count = progress({steps}), next = steps.find(s => !s.done);
    return {tone:stuck ? "wait" : "good",...(steps.length ? {steps:{done:steps.filter(s => s.done).length,all:steps.length}} : {}),
        detail:stuck ? stuck.reason ?? (stuck.shown.why ? whyText[stuck.shown.why] : states.attention.label)
            : [tasks.length > 1 ? "작업 " + tasks.length + "개" : next?.title,count].filter(Boolean).join(" · ")};
}
/** Each piece of work once: a session with the tasks that it and the sessions below it report, and with the automation that opened it.
 *  Tasks of sessions that no longer run are listed only if they need the user or are not finished, and those nobody began not at all. */
export function jobs(sessions: RunningSession[], tasks: TaskRow[], runs: OpenRun[], names = new Map<string,string>()): Job[] {
    const {below} = relations(sessions), known = new Map(sessions.map(s => [s.id,s])), covered = new Set<string>(), result: Job[] = [];
    for (const {session:s,below:work} of shownSessions(sessions)) {
        const family = new Set([s,...below(s)].map(f => f.id)), own = tasks.filter(t => t.session && family.has(t.session) && t.shown.state !== "done");
        // Its work is done and reported. That its program is still open is said by the list on the left.
        if (!own.length && tasks.some(t => t.session === s.id) && !work.running && !waits(s) && s.activity?.state !== "working") continue;
        // Only what is listed stands for its automation.
        for (const id of family) covered.add(id);
        const {label,tone} = sessionState(s), asks = waits(s) || work.waiting > 0, told = own.length ? ofTasks(own) : undefined;
        result.push({id:s.id,title:own.length === 1 ? own[0].title : nameOf(s).name,...told,tone:asks || told?.tone === "wait" ? "wait" : tone,
            state:[runtimes[s.refs.runtime] ?? "플러그인",s.projectName,label,...(work.running ? Object.values(workTexts(work)) : [])].filter(Boolean).join(" · "),
            session:{project:s.project,session:s.id},project:s.project,...(asks ? {asks} : {}),...(own.length === 1 ? {task:own[0].id} : {}),at:s.createdAt ?? 0});
    }
    for (const t of tasks) if (t.shown.state !== "done" && t.shown.state !== "todo" && !(t.session && covered.has(t.session)))
        result.push({id:t.id,title:t.title,...ofTasks([t]),state:[names.get(t.project),states[t.shown.state].label].filter(Boolean).join(" · "),task:t.id,project:t.project,at:t.changed,
            ...(t.session && known.has(t.session) ? {session:{project:t.project,session:t.session}} : {})});
    for (const r of runs) {
        const job = result.find(j => j.session && r.sessions?.some(s => s.session === j.session!.session)), tone = runTone(r);
        // What the automation itself waits for is not known by the session.
        if (job) { if (tone === "wait" || tone === "bad") Object.assign(job,{tone,run:r.id,detail:"자동화: " + runText(r)}); }
        else if (!r.sessions?.some(s => covered.has(s.session))) result.push({id:r.id,title:r.name,tone,state:["자동화",r.project && names.get(r.project),runText(r)].filter(Boolean).join(" · "),run:r.id,...(r.project ? {project:r.project} : {}),at:r.createdAt});
    }
    const first = (j: Job) => Number(j.tone === "wait" || j.tone === "bad");
    return result.sort((a,b) => first(b) - first(a) || b.at - a.at);
}
/** What other computers of the user do, as they say it themselves: which project works or waits, not more. */
export const jobsThere = (computers: Computer[]): Job[] => computers.filter(c => c.state === "connected").flatMap(c => [
    ...c.projects.map(p => ({id:p.id,title:p.name,mark:p.mark,at:"p/" + p.id})),...c.recent.map(s => ({id:s.id,title:s.title,mark:s.mark,at:"p/" + s.project + "/" + s.id}))]
    .flatMap(({id,title,mark,at}) => { if (!mark) return []; const {label} = sessionWords({state:"running",activity:mark});
        return [{id:c.id + ":" + id,title,tone:mark === "waiting" ? "wait" as const : "good" as const,state:c.name + " · " + label,there:{computer:c.id,at},...(mark === "waiting" ? {asks:true as const} : {}),at:0}]; }));
/** Whoever waits for the user stands first. */
const together = (here: Job[], there: Job[]) => { const isFirst = (j: Job) => j.tone === "wait" || j.tone === "bad", all = [...here,...there]; return [...all.filter(isFirst),...all.filter(j => !isFirst(j))]; };
export async function readJobs(app: App, signal: AbortSignal) {
    const [{rows,unread = []},{runs},{tasks},{projects}] = await Promise.all([app.request<{rows: RunningSession[]; unread?: Unread[]}>("dashboardQuery",{query:"running"},signal),
        hasAutomation() ? app.request<{runs: OpenRun[]}>("automationRuns",{open:true,limit:50},signal) : {runs:[]},app.request("taskList",{},signal),
        app.request("projectList",{archived:true},signal)]);
    return {jobs:jobs(rows,tasks,runs,new Map(projects.map(p => [p.id,p.name]))),unread,hasTasks:tasks.length > 0};
}
function card(j: Job, app: App) {
    const open = () => j.there ? page().store.show({page:"computer",...j.there}) : j.run ? app.open("automation",{run:j.run}) : j.task ? app.open("tasks",{task:j.task}) : j.session && app.select(j.session);
    return bare({class:"ui-group home-job",data:{job:j.id,tone:j.tone},onclick:open},h("strong",{class:"ui-clip",tip:j.title},j.title),
        j.steps && (hasAutomation() ? ring(j.steps.done / j.steps.all,{label:`${j.steps.all}단계 중 ${j.steps.done}단계 끝남`}) : meter(j.steps.done,{max:j.steps.all,label:"끝낸 단계"})),j.detail && h("span",{class:"ui-quiet"},j.detail),
        h("span",{class:"home-state ui-quiet"},dot(j.tone),h("span",{class:"ui-clip"},j.state)));
}

/** `covered`: sessions whose work another part of the page shows. */
export function mountWork(root: HTMLElement, app: App, covered: () => ReadonlySet<string>, tell?: Tell): Panel {
    const homes = shared();
    const count = h("span",{class:"home-count"}), problem = h("div"), list = h("div",{class:"home-jobs"}), missing = unreadLine(app), reading = createReading(app);
    // What is listed here can be sessions alone, which that list does not have.
    const all = button("작업 모두 보기",() => app.open("tasks",{}),{kind:"quiet"});
    all.hidden = true;
    root.replaceChildren(h("header",{},h("h2",{},"진행 중"),count,all),problem,missing.root,list);
    let last: Awaited<ReturnType<typeof readJobs>> | undefined;
    reading.reader({of:() => [homes.key(),[...covered()]],place:problem,events:["session.*","project.*","agent.*","automation.run","task.changed","inbox.changed"],every:15000,
        async read(_all,signal) {
            const {jobs,unread,hasTasks} = await readJobs(app,signal);
            return {hasTasks,jobs:jobs.filter(j => homes.shows(j.project) && !(j.session && covered().has(j.session.session))),unread:unread.filter(p => homes.shows(p.id))};
        },
        draw(read) { last = read; draw(); }});
    function draw() {
        const read = last, now = read && together(read.jobs,jobsThere(page().computers.all())), unread = read?.unread;
        missing.show(unread);
        if (read) all.hidden = !read.hasTasks;
        root.toggleAttribute("data-none",!!now && !now.length && !unread?.length && covered().size > 0);
        count.textContent = now?.length ? String(now.length) : "";
        tell?.(now && {value:String(now.length),caption:partly("진행 중인 일",unread)});
        const focused = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement.dataset.job : undefined;
        list.replaceChildren(...(!now ? [] : now.length ? now.map(j => card(j,app)) : [h("p",{class:"ui-quiet"},unread?.length ? "읽은 프로젝트에는 진행 중인 일이 없습니다." : "진행 중인 일이 없습니다.")]));
        if (focused) list.querySelector<HTMLElement>(`[data-job="${CSS.escape(focused)}"]`)?.focus();
    }
    const off = page().computers.on(draw);
    return reading.panel({dispose() { off(); root.replaceChildren(); }});
}
