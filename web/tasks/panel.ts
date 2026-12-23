import "./panel.css";
import type { Entry } from "../../src/task/domain/index.js";
import type { PanelModule } from "../app/contract";
import { failure } from "../app/failure";
import { createReading } from "../app/reading";
import { button, checkbox, details, field, form, h, input, row, select, textarea, timeText } from "../ui";
import { entryText, progress, states, whyText, type TaskRow } from "./words";

interface Named { id: string; name: string }
const order = ["attention","doing","todo"] as const, keptOpen = 10;

/** What agents and the user do in all projects. Agents report it themselves; CCC only adds what it knows about their sessions. */
export const mount: PanelModule["mount"] = (root,app,scope) => {
    const problem = h("div"), list = h("div"), reading = createReading(app);
    let opened = scope.task, history: {id: string; revision: number; log: Entry[]} | undefined, allDone = false;
    const add = button("작업 추가",() => void create(),{icon:"plus",kind:"quiet"});
    root.replaceChildren(h("div",{class:"tasks"},h("header",{},h("h2",{},"작업"),add),problem,list));
    const found = reading.reader({of:() => "all",place:problem,events:["task.changed","session.*","agent.*","message.changed","inbox.changed","project.*"],every:30000,
        async read(_all,signal) {
            const [{tasks},{projects}] = await Promise.all([app.request<{tasks: TaskRow[]}>("taskList",{},signal),app.request<{projects: Named[]}>("projectList",{},signal)]);
            return {tasks,projects:projects.map(({id,name}) => ({id,name}))};
        },
        draw});

    const known = (id: string) => found.value()?.tasks.find(t => t.id === id);
    /** Reads the history of the opened task once for each revision. */
    async function readHistory({id,project,revision}: TaskRow) {
        if (history?.id === id && history.revision === revision) return;
        try {
            const {task} = await app.request<{task?: {revision: number; log: Entry[]}}>("taskRead",{project,id});
            if (opened !== id || !task) return;
            history = {id,revision:task.revision,log:task.log};
            draw(found.value());
        } catch (error) { app.failed(error); }
    }
    async function change(t: TaskRow, wanted: object, done: string) {
        try {
            await app.change({about:"작업 ‘" + t.title + "’",of:{project:t.project},done:() => done,
                run:send => found.during(() => send("taskChange",{project:t.project,id:t.id,revision:t.revision,...wanted}))});
        } catch (error) { app.failed(error,{check:found.refresh}); }
    }
    async function remove(t: TaskRow) {
        if (!await app.confirm({title:"작업을 삭제할까요?",text:"‘" + t.title + "’과 그 기록을 삭제합니다. 세션과 파일은 그대로 있습니다. 되돌릴 수 없습니다.",action:"삭제",danger:true})) return;
        try {
            await app.change({about:"작업 ‘" + t.title + "’",of:{project:t.project},done:() => "삭제했습니다.",
                run:send => found.during(() => send("taskRemove",{project:t.project,id:t.id,revision:t.revision}))});
        } catch (error) { app.failed(error,{check:found.refresh}); }
    }
    /** One step in each line. A line that stays the same is the same step. */
    const lines = (text: string) => text.split("\n").map(line => line.trim()).filter(Boolean);
    async function edit(t: TaskRow) {
        const title = input({value:t.title,max:200}), steps = textarea({value:t.steps.map(s => s.title).join("\n"),rows:6});
        title.required = true;
        await form({title:"작업 수정",action:"저장",body:[field("제목",title).root,field("단계",steps,{hint:"한 줄에 하나씩 적습니다."}).root],failed:error => failure(app,error),async submit() {
            const left = [...t.steps], wanted = lines(steps.value).map(line => {
                const at = left.findIndex(s => s.title === line), same = at < 0 ? undefined : left.splice(at,1)[0];
                return same ? {id:same.id,title:line,done:same.done} : {title:line};
            });
            await app.change({about:"작업 ‘" + t.title + "’",of:{project:t.project},done:() => "저장했습니다.",
                run:send => found.during(() => send("taskChange",{project:t.project,id:t.id,revision:t.revision,title:title.value,steps:wanted}))});
        }});
    }
    async function create() {
        const projects = found.value()?.projects ?? [], requestId = crypto.randomUUID();
        if (!projects.length) return app.say("먼저 프로젝트를 추가하세요.");
        const title = input({max:200}), steps = textarea({rows:4}), project = select(projects.map(p => ({value:p.id,label:p.name})),{label:"프로젝트"});
        title.required = true;
        await form({title:"작업 추가",action:"추가",failed:error => failure(app,error),
            body:[field("제목",title).root,field("프로젝트",project).root,field("단계",steps,{hint:"한 줄에 하나씩 적습니다. 비워 두어도 됩니다."}).root],async submit() {
                await app.change({about:"작업 ‘" + title.value + "’",done:() => "추가했습니다.",
                    run:send => found.during(() => send("taskAdd",{project:project.value,title:title.value,steps:lines(steps.value).map(title => ({title})),requestId}))});
            }});
    }

    const by = (e: Entry, t: TaskRow) => e.by.kind === "user" ? "사용자" : app.sessionName?.(t.project,e.by.session) ?? "에이전트";
    function more(t: TaskRow) {
        const {shown:{state,why},reason,result,evidence,session,steps} = t, log = history?.id === t.id ? history.log : undefined;
        const step = (s: TaskRow["steps"][number]) => h("li",{},checkbox(s.title,{checked:s.done,onchange:done =>
            void change(t,{steps:steps.map(({id,title,done:was}) => ({id,title,done:id === s.id ? done : was}))},"바꿨습니다.")}));
        return h("div",{class:"task-more"},
            why && h("p",{},whyText[why] + (reason ? ": " + reason : ".")),
            steps.length > 0 && h("ul",{},...steps.map(step)),
            result && h("p",{},"결과: " + result),
            evidence && h("ul",{ariaLabel:"근거"},...evidence.map(line => h("li",{class:"ui-quiet"},line))),
            h("div",{class:"ui-actions"},
                state === "done" || why === "question" && t.state === "done" ? button("다시 열기",() => change(t,{state:"todo"},"다시 열었습니다.")) : button("완료로 표시",() => change(t,{state:"done"},"완료로 표시했습니다.")),
                session && button("세션 열기",() => app.select({project:t.project,session})),
                why === "question" && button("알림에서 답변",() => app.open("inbox")),
                button("수정",() => edit(t),{kind:"quiet"}),button("삭제",() => remove(t),{kind:"quiet"})),
            log && details("기록",[h("ul",{},...[...log].reverse().map(e => h("li",{class:"ui-quiet"},[timeText(e.at),by(e,t),entryText[e.what] + (e.text ? ": " + e.text : "")].join(" · "))))]));
    }
    function entry(t: TaskRow, names: Map<string,string>) {
        const {state,why,unsure} = t.shown, session = t.session && app.sessionName?.(t.project,t.session), above = t.parent && known(t.parent);
        const detail = [why ? whyText[why] : unsure ? "세션 상태를 확인할 수 없음" : state === "done" ? t.result : "",progress(t),above && "‘" + above.title + "’의 하위 작업",names.get(t.project),session,
            state === "done" && timeText(t.changed)].filter(Boolean).join(" · ");
        const isOpen = opened === t.id;
        const made = row({title:t.title,detail,tone:states[state].tone,state:states[state].label,expanded:isOpen,data:{task:t.id,key:"task-" + t.id},open() {
            opened = isOpen ? undefined : t.id;
            draw(found.value());
        }});
        if (!isOpen) return [made];
        void readHistory(t);
        return [made,more(t)];
    }
    function draw(now: {tasks: TaskRow[]; projects: Named[]} | undefined) {
        const focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
        const openLog = list.querySelector<HTMLDetailsElement>(".task-more details")?.open;
        if (!now) return list.replaceChildren();
        const names = new Map(now.projects.map(p => [p.id,p.name])), group = (state: string) => now.tasks.filter(t => t.shown.state === state).sort((a,b) => b.changed - a.changed);
        const parts: HTMLElement[] = order.flatMap(state => {
            const own = group(state);
            return own.length ? [h("h3",{},states[state].label),...own.flatMap(t => entry(t,names))] : [];
        });
        const done = group("done"), listed = allDone ? done : done.slice(0,keptOpen);
        if (done.length) parts.push(h("h3",{},states.done.label),...listed.flatMap(t => entry(t,names)));
        if (listed.length < done.length) parts.push(button("이전 작업 " + (done.length - listed.length) + "개 더 보기",() => { allDone = true; draw(found.value()); },{kind:"quiet"}));
        list.replaceChildren(...(parts.length ? parts : [h("p",{class:"ui-quiet"},"작업이 없습니다. 에이전트가 여러 단계의 일을 시작하면 여기에 표시됩니다.")]));
        const log = list.querySelector<HTMLDetailsElement>(".task-more details");
        if (log && openLog) log.open = true;
        if (focused) list.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus({preventScroll:true});
    }
    return reading.panel({dispose() { root.replaceChildren(); },setScope({task}) {
        if (!task || task === opened) return;
        opened = task;
        draw(found.value());
    }});
};
