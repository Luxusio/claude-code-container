import "./line.css";
import type { App } from "../app/contract";
import { createReading } from "../app/reading";
import { h, lateDrawing, restFocus, row } from "../ui";
import { progress, states, whyText, type TaskRow } from "./words";

/** What a session works on, beside its name. `show` names the session. */
export function createTaskLine(app: App) {
    const root = h("div",{class:"task-line",hidden:true}), problem = h("div",{hidden:true}), reading = createReading(app);
    let at: {project: string; session: string} | undefined, own: TaskRow[] = [];
    const {now,late} = lateDrawing(root,draw);
    reading.reader({of:() => at,place:problem,waiting:"",events:["task.changed","session.*","agent.activity","inbox.changed"],about:e => !e.project || e.project === at?.project,
        async read({project,session},signal) {
            const {tasks} = await app.request("taskList",{project},signal);
            return tasks.filter(t => t.session === session && t.shown.state !== "done").sort((a,b) => b.changed - a.changed);
        },
        draw(found) { own = found ?? []; if (found) late(); else now(); }});
    function draw() {
        const wasInside = root.contains(document.activeElement);
        root.hidden = !own.length;
        if (!own.length) {
            root.replaceChildren();
            const host = root.parentElement;
            if (wasInside && host && host.checkVisibility?.() !== false) restFocus(host);
            return;
        }
        const [t] = own, next = t.steps.find(s => !s.done), {state,why} = t.shown;
        root.replaceChildren(row({title:t.title,tone:states[state].tone,state:states[state].label,data:{task:t.id,key:t.id},open:() => app.open("tasks",{task:t.id}),
            detail:[why ? whyText[why] : states[state].label,progress(t),next && "다음: " + next.title,own.length > 1 && "그 밖에 " + (own.length - 1) + "개"].filter(Boolean).join(" · ")}));
    }
    const panel = reading.panel({});
    return {root,setVisible:panel.setVisible,dispose:panel.dispose,
        show(next?: {project: string; session: string}) {
            if (next?.project === at?.project && next?.session === at?.session) return;
            at = next;
            reading.moved();
        }};
}
