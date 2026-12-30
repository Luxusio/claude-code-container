import { createIntent, createStep } from "../app/change";
import type { App, Panel } from "../app/contract";
import { failure } from "../app/failure";
import { looseFolder } from "../app/loose";
import { createReading } from "../app/reading";
import { taskActions } from "../tasks/actions";
import type { TaskRow } from "../tasks/words";
import { button, iconButton } from "../ui/atoms/button";
import { input } from "../ui/atoms/input";
import { select } from "../ui/molecules/select";
import { h } from "../ui/element";
import { field } from "../ui/molecules/field";
import { form } from "../ui/organisms/form";
import { row } from "../ui/molecules/layout";
import { lasting } from "./lasting";
import type { Tell } from "./order";
import { homes as shared } from "./homes";

interface Named { id: string; name: string; loose?: true }
const shown = 8, nowhere = "none";
/** The field itself says what is wrong. */
const silent = new Error("The field says it.");
/** What the user wrote down for later. One press gives it to a session. */
export function mount(root: HTMLElement, app: App, tell?: Tell): Panel {
    const homes = shared(), count = h("span",{class:"home-count"}), problem = h("div"), list = h("div"), heading = h("h2",{},"내 할 일"), reading = createReading(app), closed = new AbortController();
    const add = iconButton("plus","할 일 추가",() => create());
    root.replaceChildren(h("header",{},heading,count,add),problem,list);
    let known: {tasks: TaskRow[]; projects: Named[]} | undefined;
    const drawn = lasting(list,heading,() => list.replaceChildren(...rows()));
    const found = reading.reader({of:() => homes.key(),place:problem,events:["task.changed","project.*"],every:60000,
        async read(_all,signal) {
            const [{tasks},{projects}] = await Promise.all([app.request("taskList",{},signal),app.request("projectList",{},signal)]);
            // What an agent noted belongs to its own work.
            return {tasks:tasks.filter(t => t.shown.state === "todo" && !t.session && homes.shows(t.project)).sort((a,b) => b.changed - a.changed),
                projects:projects.map(({id,name,loose}): Named => ({id,name,...(loose ? {loose} : {})}))};
        },
        draw(now) {
            count.textContent = now?.tasks.length ? String(now.tasks.length) : "";
            tell?.(now && {value:String(now.tasks.length),caption:"적어 둔 일"});
            known = now;
            if (now || list.isConnected) drawn.late(); else drawn.now();
        }});
    function rows() {
        if (!known) return [];
        const names = new Map(known.projects.map(p => [p.id,p.loose ? "프로젝트 없음" : p.name])), more = known.tasks.length - shown;
        return [...(known.tasks.length ? known.tasks.slice(0,shown).map(t => row({title:t.title,tip:t.title,stacked:true,tone:"off",detail:names.get(t.project) ?? "",data:{todo:t.id,key:"todo:" + t.id},
            open:() => app.open("tasks",{task:t.id}),actions:[button("맡기기",() => give(t),{data:{give:t.id,key:"give:" + t.id}})]})) : [h("p",{class:"ui-quiet"},"적어 둔 일이 없습니다.")]),
            ...(more > 0 ? [button(`${more}개 더 보기`,() => app.open("tasks",{}),{kind:"quiet",data:{key:"more"}})] : [])];
    }
    const {give} = taskActions(app,found);
    let creating = false;
    async function create() {
        if (creating || closed.signal.aborted) return;
        creating = true;
        try {
            const listed = found.value()?.projects ?? (await app.request("projectList",{},closed.signal).then(r => r.projects,() => []));
            if (closed.signal.aborted) return;
            const projects = listed.filter(p => !p.loose), adding = createIntent(), making = createStep<{id: string}>();
            const title = input({max:200,oninput:() => titled.error()}), titled = field("할 일",title), place = select([...projects.filter(p => homes.shows(p.id)).map(p => ({value:p.id,label:p.name})),{value:nowhere,label:"프로젝트 없음"}]);
            title.required = true;
            await form({title:"할 일 추가",about:"",action:"추가",signal:closed.signal,failed:error => error === silent ? undefined : failure(app,error),body:[titled.root,field("프로젝트",place).root],
                // The browser takes spaces for a title, the server does not.
                prepare() { if (!title.value.trim()) { titled.error("할 일을 입력하세요."); title.focus(); throw silent; } },
                async submit() {
                    const text = title.value.trim();
                    await app.change({about:"할 일 ‘" + text + "’",done:() => "추가했습니다.",run:send => found.during(async () => {
                        const project = place.value === nowhere ? (await making("",() => looseFolder(send))).id : place.value;
                        const task = {project,title:text};
                        await adding.run(task,requestId => send("taskAdd",{...task,requestId}));
                    })});
                }});
        } finally { creating = false; }
    }
    return reading.panel({dispose() { closed.abort(); root.replaceChildren(); }});
}
