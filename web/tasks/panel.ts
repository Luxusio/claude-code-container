import "./panel.css";
import { questions } from "../accounts/parts/question";
import { createIntent } from "../app/change";
import type { App, Panel, PanelModule } from "../app/contract";
import { createReading } from "../app/reading";
import { button, field, form, h, input, lateDrawing, notice, restFocus, row, select, textarea, timeText } from "../ui";
import { stepsField, titleField } from "./actions";
import { mountItem } from "./item";
import { progress, states, whyText, type TaskRow } from "./words";

/** `loose`: a folder that CCC made for a session without a project. Its name says nothing to the user. */
interface Named { id: string; name: string; loose?: true }
const order = ["attention","doing","todo"] as const, keptOpen = 10;

/** What agents and the user do in all projects. Agents report it themselves; CCC only adds what it knows about their sessions. */
function mountList(root: HTMLElement, app: App, tell: (tasks: ReadonlySet<string>, projects: ReadonlySet<string>) => void): Panel & {
    /** To the row of this task, or to the heading if it is gone. */
    focusOn(task: string): void;
    drop(task: string): void} {
    const problem = h("div"), heading = h("h2",{},"작업"), list = h("div"), reading = createReading(app), question = questions();
    let allDone = false;
    const add = button("작업 추가",() => void create(),{icon:"plus",kind:"quiet"});
    root.replaceChildren(h("div",{class:"tasks"},h("header",{},heading,add),problem,list));
    const found = reading.reader({of:() => "all",place:problem,events:["task.changed","session.*","agent.*","message.changed","inbox.changed","project.*"],every:30000,
        async read(_all,signal) {
            const [{tasks,unread = []},{projects}] = await Promise.all([app.request("taskList",{},signal),app.request("projectList",{},signal)]);
            return {tasks,unread,projects:projects.map(({id,name,loose}): Named => ({id,name:loose ? "프로젝트 없음" : name,...(loose ? {loose} : {})}))};
        },
        draw(now) {
            if (now) {
                const skipped = new Set(now.unread);
                tell(new Set(now.tasks.map(t => t.id)),new Set(now.projects.map(p => p.id).filter(id => !skipped.has(id))));
                drawLater();
            } else drawNow();
        }});
    const {now:drawNow,late:drawLater} = lateDrawing(list,draw);

    async function create() {
        const now = found.value();
        if (!now) return app.say(found.failure()
            ? "프로젝트 목록을 불러오지 못했습니다. 다시 읽은 뒤 시도하세요."
            : "프로젝트 목록을 불러오는 중입니다.",found.failure() ? "error" : "info");
        const projects = now.projects.filter(p => !p.loose), adding = createIntent();
        if (!projects.length) return app.say("먼저 프로젝트를 추가하세요.");
        const title = input({max:200}), shownTitle = titleField(title), steps = stepsField(textarea({rows:4}),"한 줄에 하나씩 적습니다. 비워 두어도 됩니다."), project = select(projects.map(p => ({value:p.id,label:p.name})),{label:"프로젝트"});
        await form({title:"작업 추가",about:"",action:"추가",signal:question.next(),failed:error => steps.failed(app,error),
            body:[shownTitle.root,field("프로젝트",project).root,steps.root],async submit() {
                const text = shownTitle.read(), task = {project:project.value,title:text,steps:steps.read().map(title => ({title}))};
                await app.change({about:"작업 ‘" + text + "’",of:{project:task.project},shown:() => true,done:() => "추가했습니다.",
                    run:send => found.during(() => adding.run(task,requestId => send("taskAdd",{...task,requestId})))});
            }});
    }

    function entry(t: TaskRow, names: Map<string,string>) {
        const {state,why,unsure} = t.shown, session = t.session && app.sessionName?.(t.project,t.session), above = t.parent && found.value()?.tasks.find(o => o.id === t.parent);
        const detail = [why ? whyText[why] : unsure ? "세션 상태를 확인할 수 없음" : state === "done" ? t.result : "",progress(t),above && "‘" + above.title + "’의 하위 작업",names.get(t.project),session,
            state === "done" && timeText(t.changed)].filter(Boolean).join(" · ");
        return [row({title:t.title,detail,tone:states[state].tone,state:states[state].label,data:{task:t.id,key:"task-" + t.id},open:() => app.open("tasks",{task:t.id})})];
    }
    function draw() {
        const now = found.value(), focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
        if (!now) return list.replaceChildren();
        const names = new Map(now.projects.map(p => [p.id,p.name])), group = (state: string) => now.tasks.filter(t => t.shown.state === state).sort((a,b) => b.changed - a.changed);
        const parts: HTMLElement[] = order.flatMap(state => {
            const own = group(state);
            return own.length ? [h("h3",{},states[state].label),...own.flatMap(t => entry(t,names))] : [];
        });
        const done = group("done"), listed = allDone ? done : done.slice(0,keptOpen);
        if (done.length) parts.push(h("h3",{},states.done.label),...listed.flatMap(t => entry(t,names)));
        if (listed.length < done.length) parts.push(button("이전 작업 " + (done.length - listed.length) + "개 더 보기",() => {
            allDone = true;
            drawNow();
            // The button is gone. What it showed comes next.
            focusOn(done[listed.length].id);
        },{kind:"quiet",data:{key:"more"}}));
        const unreadNames = [...new Set(now.unread.map(id => names.get(id)).filter((n): n is string => !!n))];
        const banner = now.unread.length ? [notice({kind:"state",text:unreadNames.length
            ? `일부 프로젝트의 작업을 읽지 못했습니다: ${unreadNames.join(", ")}`
            : `프로젝트 ${now.unread.length}개의 작업을 읽지 못했습니다.`})] : [];
        list.replaceChildren(...banner,...(parts.length ? parts : [h("p",{class:"ui-quiet"},now.unread.length
            ? "읽은 프로젝트에는 작업이 없습니다."
            : "작업이 없습니다. AI가 여러 단계로 나눈 일을 시작하면 여기에 표시됩니다. 대화는 홈에 있습니다.")]));
        if (focused) restFocus(rowOf(focused));
    }
    const rowOf = (key: string) => list.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) ?? heading, focusOn = (task: string) => restFocus(rowOf("task-" + task));
    const drop = (task: string) => {
        const now = found.value();
        if (!now || !now.tasks.some(t => t.id === task)) return;
        found.know({...now,tasks:now.tasks.filter(t => t.id !== task)});
        drawNow();
    };
    return {...reading.panel({setVisible(next) { question.setVisible(next); },dispose() { question.dispose(); root.replaceChildren(); }}),focusOn,drop};
}
/** The list of all tasks, or the page of the one that the scope names. */
export const mount: PanelModule["mount"] = (root,app,scope) => {
    const places = [h("div"),h("div")], item = mountItem(places[1],app,replace => app.open("tasks",{},replace ? {replace:true} : undefined),id => list.drop(id)), list = mountList(places[0],app,item.listed);
    let task = scope.task, visible = false, top = 0;
    root.replaceChildren(...places);
    function draw() {
        places[0].hidden = !!task;
        places[1].hidden = !task;
        item.show(task);
        list.setVisible(visible && !task);
        item.setVisible(visible && !!task);
    }
    draw();
    return {ready:task ? item.ready : list.ready,setVisible(next) { visible = next; draw(); },setScope(next) {
        const before = task, isInside = root.contains(document.activeElement);
        if (next.task === before) return;
        if (!before) top = root.scrollTop;
        task = next.task;
        draw();
        // The list is as the user left it, and whoever uses the keyboard goes on where they are.
        if (task) places[1].scrollTop = 0;
        root.scrollTop = task ? 0 : top;
        if (isInside && before && !task) list.focusOn(before); else if (isInside) item.focus();
    },
        dirty:() => !!item.dirty?.(),dispose() { list.dispose(); item.dispose(); root.replaceChildren(); }};
};
