import { job, startedFrom, type Catalog, type Definition, type JsonObject, type StepDefinition } from "./model";

/** The issue of the event, below what the user wrote. */
export const issuePart = "\n\n이슈 {{issue.key}}: {{issue.title}}\n{{issue.url}}";
const byMapping = "issue.start";
const aboutIssue = (d: Definition) => d.trigger.type === "issue.assigned";

/** What an agent is asked to do. */
export interface Task {
    tool: string;
    text: string;
    /** `local` or `docker`. */
    environment: string;
    /** Tool, text and project come from the settings of the integrations, by the issue. */
    mapped?: boolean;
}
/** Makes this the only block. */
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
const letters = "일월화수목금토";
function daysText(days: unknown) {
    const list = Array.isArray(days) ? days as number[] : [], key = [...list].sort().join("");
    if (key === "0123456") return "매일";
    if (key === "12345") return "평일";
    if (key === "06") return "주말";
    return list.length ? "매주 " + [...list].sort((a,b) => (a + 6) % 7 - (b + 6) % 7).map(d => letters[d]).join("·") + "요일" : "요일을 고르세요";
}
/** The time zone, if the clock of the user shows another time. */
const elsewhere = (zone: unknown) => typeof zone === "string" && zone && zone !== Intl.DateTimeFormat().resolvedOptions().timeZone ? " (" + zone + " 시간)" : "";
const lasting = (minutes: number) => minutes % 60 ? minutes + "분" : minutes / 60 + "시간";
/** When it starts, in the words of the user, and what else is worth knowing about that. */
export function whenText(d: Definition, title: (id: string) => string, catalog?: Pick<Catalog,"triggers" | "names">): [string,string] {
    const {type,settings} = d.trigger;
    if (type === "schedule") return settings.every !== undefined ? [Number(settings.every) >= 1 ? lasting(Number(settings.every)) + "마다" : "간격을 적으세요","CCC가 켜져 있는 동안 실행합니다"]
        : [daysText(settings.days) + " " + String(settings.time ?? "") + elsewhere(settings.zone),"꺼져 있던 동안 놓친 실행은 " + (settings.missed === "skip" ? "건너뜁니다" : "켜졌을 때 한 번 합니다")];
    if (type === "issue.assigned") {
        const seconds = Number(settings.everySeconds) || 300;
        return ["내게 새 이슈가 배정되면",(seconds % 60 ? seconds + "초" : lasting(seconds / 60)) + "마다 확인"];
    }
    const from = startedFrom(d);
    if (from) return [from === "issue" ? "이슈 목록에서 시작 버튼을 누르면" : "홈의 앱에서 시작하면","스스로 시작하지 않습니다"];
    if (type === "manual") return ["직접 시작할 때","스스로 시작하지 않습니다"];
    if (type === "webhook") return ["외부 서비스가 알려 오면","Webhook"];
    const own = catalog?.triggers.find(t => t.id === type)?.settings?.flatMap(s => settings[s.key] === undefined || settings[s.key] === "" ? [] : [s.title + ": " + (settings[s.key] === "*" ? "모두" : s.choicesFrom && catalog.names ? catalog.names.of(s.choicesFrom,settings,String(settings[s.key])) : String(settings[s.key]))]);
    if (own?.length) return [title(type),own.join(" · ")];
    return [title(type === "event" ? String(settings.event) : type),type === "event" ? "CCC 이벤트" : "플러그인이 알려 줍니다"];
}
