import type { Task } from "./parts/task";
import type { Definition, JsonObject, StepDefinition } from "./model";

/** The issue of the event, below what the user wrote. */
const issuePart = "\n\n이슈 {{issue.key}}: {{issue.title}}\n{{issue.url}}";
const job = "session.delegate", byMapping = "issue.start";
const aboutIssue = (d: Definition) => d.trigger.type === "issue.assigned";
const chooses = (step: StepDefinition) => step.type === byMapping && step.input.issue === "{{issue.key}}" && Object.keys(step.input).every(k => k === "issue" || k === "connection");

/** One job without conditions, so three lines say all of it. Anything else is shown step by step. */
export function isSimple({when,steps,failed,settings,profile}: Definition) {
    const [step] = steps;
    return !when && !failed && !settings && !profile && steps.length === 1 && !step.when && (chooses(step) || step.type === job
        && Object.entries(step.input).every(([key,value]) => key === "minutes" || key === "checkouts" || typeof value === "string"));
}
export function taskOf(d: Definition, project: string | undefined): Task {
    const [{type,input}] = d.steps, text = String(input.prompt ?? "");
    return {tool:String(input.runtime ?? "claude"),text:text.endsWith(issuePart) ? text.slice(0,-issuePart.length) : text,project,mapped:type === byMapping,
        environment:String(input.environment ?? "local")};
}
/** Keeps every value that the three lines do not show. */
export function setTask(d: Definition, {tool,text,mapped,environment}: Task) {
    const [step] = d.steps as (StepDefinition | undefined)[], {connection} = d.trigger.settings;
    if (mapped) {
        d.steps = [{id:"issue-start",type:byMapping,input:{issue:"{{issue.key}}",...(typeof connection === "string" && connection ? {connection} : {})}}];
        return;
    }
    const input: JsonObject = {...(step?.type === job ? step.input : {}),runtime:tool,environment};
    if (text.trim()) input.prompt = text + (aboutIssue(d) ? issuePart : "");
    else delete input.prompt;
    d.steps = [{...(step?.type === job ? step : {id:"session-delegate",type:job}),input}];
}
/** After another start was chosen: only an issue has a project of its own and values to pass on. */
export function follow(d: Definition, project: string | undefined) {
    const task = taskOf(d,project);
    setTask(d,{...task,mapped:task.mapped && aboutIssue(d)});
}

const letters = "일월화수목금토";
function daysText(days: unknown) {
    const list = Array.isArray(days) ? days as number[] : [], key = [...list].sort().join("");
    if (key === "0123456") return "매일";
    if (key === "12345") return "평일";
    if (key === "06") return "주말";
    return list.length ? "매주 " + [...list].sort((a,b) => (a + 6) % 7 - (b + 6) % 7).map(d => letters[d]).join("·") + "요일" : "요일을 고르세요";
}
const lasting = (minutes: number) => minutes % 60 ? minutes + "분" : minutes / 60 + "시간";
/** When it starts, in the words of the user, and what else is worth knowing about that. */
export function whenText({trigger:{type,settings}}: Definition, title: (id: string) => string): [string,string] {
    if (type === "schedule") return settings.every !== undefined ? [lasting(Number(settings.every)) + "마다","CCC가 켜져 있는 동안 실행합니다"]
        : [daysText(settings.days) + " " + String(settings.time ?? ""),"꺼져 있던 동안 놓친 실행은 " + (settings.missed === "skip" ? "건너뜁니다" : "켜졌을 때 한 번 합니다")];
    if (type === "issue.assigned") {
        const seconds = Number(settings.everySeconds) || 300;
        return ["내게 새 이슈가 배정되면",(seconds % 60 ? seconds + "초" : lasting(seconds / 60)) + "마다 확인"];
    }
    if (type === "manual") return ["직접 시작할 때","스스로 시작하지 않습니다"];
    if (type === "webhook") return ["외부 서비스가 알려 오면","Webhook"];
    return [title(type === "event" ? String(settings.event) : type),type === "event" ? "CCC 이벤트" : "확장이 알려 줍니다"];
}
