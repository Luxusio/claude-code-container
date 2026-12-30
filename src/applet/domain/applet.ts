import { maximumPrompt } from "../../agent/domain/index.js";

/** A command that the user kept typing to an agent, as a small app on 홈: a few inputs, one button and the result in the same place. */
export const icons = ["spark","report","review","check","write","search","chart","chat","code","calendar"] as const;
export type AppletIcon = typeof icons[number];
/** `bare`: the only input, passed on without its name because the skill names it itself. */
export interface AppletInput { name: string; kind: "text" | "long" | "choice"; choices?: string[]; hint?: string; optional?: true; bare?: true }
/** What the agent does: a skill that already says how, or the instructions themselves. */
export type AppletWork = {skill: {plugin?: string; skill: string}} | {task: string};
/** What the user decides about an app. */
export interface AppletDraft {
    name: string;
    icon: AppletIcon;
    /** On its button. */
    action?: string;
    project: string;
    runtime: "claude" | "codex";
    work: AppletWork;
    inputs: AppletInput[];
}
/** `rule`: the automation that runs it. It follows from the app and is never edited by itself. `values`: what was given last. */
export interface Applet extends AppletDraft { id: string; revision: number; rule: string; at: number; values?: Record<string,string> }

export const maximumInputs = 6, longestValue = 8000;
/** What an agent or the page has written wrong, in the words of the user. Undefined if it can be kept. */
export function problemOf({inputs,work}: Pick<AppletDraft,"inputs" | "work">): string | undefined {
    const names = inputs.map(i => i.name.trim());
    if (new Set(names).size < names.length) return "입력칸의 이름이 겹칩니다.";
    const empty = inputs.find(i => i.kind === "choice" && !i.choices?.length);
    if (empty) return empty.name.trim() + ": 고를 수 있는 값을 하나 이상 적으세요.";
    if (inputs.length > 1 && inputs.some(i => i.bare)) return "이름 없이 넘기는 입력칸은 하나만 있을 때 쓸 수 있습니다.";
    if ("task" in work && work.task.includes("{{")) return "맡길 일에는 {{를 쓸 수 없습니다.";
    if ("task" in work && work.task.trim().startsWith("-")) return "맡길 일은 -로 시작할 수 없습니다. 앞에 한 문장을 쓰거나 다른 기호를 쓰세요.";
    return undefined;
}
/** The first input that the user still has to fill in, or that says something the app does not offer. */
export function wrongValue({inputs}: Pick<AppletDraft,"inputs">, values: Record<string,string>): {name: string; text: string} | undefined {
    for (const {name,kind,choices,optional} of inputs) {
        const value = values[name]?.trim() ?? "";
        if (!value && !optional) return {name,text:"입력하세요."};
        if (value.length > longestValue) return {name,text:"8,000자까지 쓸 수 있습니다."};
        if (value && kind === "choice" && !choices!.includes(value)) return {name,text:"목록에서 고르세요."};
    }
    return undefined;
}
/** What the user gave, as the agent reads it: text, so that every CLI and every skill understands it. A skill can do without any. */
export function given({inputs}: Pick<AppletDraft,"inputs">, values: Record<string,string>): string {
    const all = inputs.flatMap(i => { const value = values[i.name]?.trim(); return value ? [{...i,value}] : []; });
    return all.map(({name,value,bare}) => bare ? value : name + (value.includes("\n") ? ":\n" : ": ") + value).join("\n");
}
export const asked = (applet: Pick<AppletDraft,"inputs">, values: Record<string,string>) => given(applet,values) || "입력 없이 실행했습니다.";
/** What is wrong with the values as a whole, once they stand in the message to the agent. */
export function unfit(applet: Pick<AppletDraft,"inputs" | "work">, values: Record<string,string>): string | undefined {
    const message = "skill" in applet.work
        ? promptOf(applet.work).replace(skillInput,() => given(applet,values))
        : promptOf(applet.work).replace(placeholder,() => asked(applet,values));
    const first = applet.inputs.find(i => values[i.name]?.trim());
    if (message.startsWith("-")) return (first?.name ?? "입력") + ": -로 시작할 수 없습니다. 앞에 다른 말을 쓰세요.";
    if (message.length <= maximumPrompt) return undefined;
    const length = ({name}: AppletInput) => values[name]?.trim().length ?? 0, longest = applet.inputs.reduce((a,b) => length(b) > length(a) ? b : a);
    return `${longest.name}: 입력이 모두 합쳐 ${(message.length - maximumPrompt).toLocaleString("ko-KR")}자 깁니다. 줄여서 다시 실행하세요.`;
}
/** What a run is about, for lists and for the title of its session: the values alone. */
export const summary = ({inputs}: Pick<AppletDraft,"inputs">, values: Record<string,string>) =>
    inputs.flatMap(i => values[i.name]?.trim() || []).join(", ").replace(/\s+/g," ").slice(0,60);

const shown = "\n\n(Your result is shown in a small window in CCC. Put the outcome first, in short Markdown and in the language of the user.)\n\n";
const placeholder = "{{app.ask}}", skillInput = "{{app.input}}", promptOf = (work: AppletWork) => "skill" in work ? skillInput : work.task.trim() + shown + placeholder;
/** One block, started by hand. The condition keeps every other place from starting it without its inputs. */
export function ruleOf({name,project,runtime,work}: AppletDraft, {environment,profile}: {environment: "local" | "docker"; profile: string}) {
    const place = {runtime,environment,...(environment === "docker" ? {profile} : {})};
    const input = {...place,...("skill" in work ? {skill:work.skill} : {}),prompt:promptOf(work)};
    return {name,project,draft:{trigger:{type:"manual",settings:{}},when:[{value:placeholder,is:"exists"}],limit:3,steps:[{id:"work",type:"session.delegate",title:name,input}]}};
}
