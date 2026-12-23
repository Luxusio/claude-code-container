import type { PanelModule } from "../app/contract";
import { createReading } from "../app/reading";
import { progress, states, whyText, type TaskRow } from "../tasks/words";
import { button, h, row } from "../ui";

const shown = 8, order = ["attention","doing","todo"];
/** Tasks that are not done: what needs the user first, then the last changed. */
export const openTasks = (tasks: TaskRow[]) => tasks.filter(t => t.shown.state !== "done")
    .sort((a,b) => order.indexOf(a.shown.state) - order.indexOf(b.shown.state) || b.changed - a.changed);

export const mount: PanelModule["mount"] = (root, app) => {
    const problem = h("div"), list = h("div"), reading = createReading(app);
    root.replaceChildren(h("header",{},h("h2",{},"작업"),button("모두 보기",() => app.open("tasks",{}),{kind:"quiet"})),problem,list);
    reading.reader({of:() => "all",place:problem,events:["task.changed","session.*","agent.*","inbox.changed","project.*"],every:30000,
        async read(_all,signal) {
            const [{tasks},{projects}] = await Promise.all([app.request<{tasks: TaskRow[]}>("taskList",{},signal),
                app.request<{projects: {id: string; name: string}[]}>("projectList",{archived:true},signal)]);
            return {tasks:openTasks(tasks),names:projects.map(p => [p.id,p.name] as const)};
        },
        draw(now) {
            if (!now) return list.replaceChildren();
            const names = new Map(now.names), more = now.tasks.length - shown;
            const rows = now.tasks.slice(0,shown).map(t => {
                const {state,why} = t.shown;
                return row({title:t.title,tone:states[state].tone,state:states[state].label,data:{task:t.id},open:() => app.open("tasks",{task:t.id}),
                    detail:[why ? whyText[why] : states[state].label,progress(t),names.get(t.project)].filter(Boolean).join(" · ")});
            });
            list.replaceChildren(...(rows.length ? rows : [h("p",{class:"ui-quiet"},"진행 중인 작업이 없습니다.")]),
                ...(more > 0 ? [h("p",{class:"ui-quiet"},`그 밖에 ${more}개`)] : []));
        }});
    return reading.panel({dispose() { root.replaceChildren(); }});
};
