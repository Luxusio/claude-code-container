import { runtimes } from "../../sessions/parts/state";
import { button, choice, field, h, select, textarea } from "../../ui";
import { newId } from "../../ui/element";

/** What an agent is asked to do. It knows nothing about rules, so anything that hands work to an agent can use it. */
export interface Task {
    tool: string;
    text: string;
    project?: string;
    /** `local` or `docker`. */
    environment: string;
    /** Tool, text and project come from the settings of the integrations, by the issue. */
    mapped?: boolean;
}
export interface TaskOptions {
    projects: {id: string; name: string}[];
    /** The work is about an issue, so the settings of the integrations can choose for it. */
    issues?: boolean;
    changed(task: Task): void;
    settings(): void;
}
const mappedValue = "mapped";
export const placeText = (environment: string) => environment === "docker" ? "Docker 컨테이너에서 실행" : "이 컴퓨터에서 실행, 내 권한 전체";

export function taskChoice(task: Task, {projects,issues,changed,settings}: TaskOptions) {
    const now = {...task}, set = (next: Partial<Task>) => { changed(Object.assign(now,next)); };
    const tools = ["claude","codex",...(["claude","codex"].includes(now.tool) ? [] : [now.tool])];
    const tool = choice("도구",tools.map(id => ({value:id,label:runtimes[id] ?? id,logo:id})),{name:newId(),value:now.tool});
    tool.root.addEventListener("change",() => set({tool:tool.value}));
    const text = field("할 일",textarea({rows:4,max:30000,value:now.text,placeholder:"예: 바뀐 내용을 짧게 요약해 줘",oninput:value => set({text:value})}));
    const own = h("div",{},tool.root,text.root);
    const chosen = h("div",{class:"auto-mapped"},h("p",{class:"ui-quiet"},"이슈마다 연동 설정에서 정한 프로젝트, 도구와 시작 명령으로 터미널 세션을 엽니다."),
        button("연동 설정 열기",settings));
    const options = [...(issues ? [{value:mappedValue,label:"이슈에 맞는 프로젝트 (연동 설정)"}] : []),...(now.project ? [] : [{value:"",label:"프로젝트 선택"}]),
        ...projects.map(p => ({value:p.id,label:p.name}))];
    const place = field("프로젝트",select(options,{value:now.mapped ? mappedValue : now.project ?? "",onchange(value) {
        set({mapped:value === mappedValue,project:value === mappedValue ? undefined : value || undefined});
        draw();
    }})), where = h("p",{class:"ui-quiet"},placeText(now.environment));
    function draw() { own.hidden = where.hidden = !!now.mapped; chosen.hidden = !now.mapped; }
    draw();
    return h("div",{class:"auto-task"},own,place.root,chosen,where);
}
