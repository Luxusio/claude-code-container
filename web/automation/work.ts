import type { Definition, Json, Problem, RuleDetail, StepDefinition } from "./model";

export type View = "edit" | "code" | "preview" | "runs";
/** One rule as the user edits it. What they type goes into the draft and nowhere else. The draft began from `rule`, the version
 *  of the server, and an answer of the server moves only `rule`, `saved` and `problems` on. To give the draft up, open a new Work. */
export interface Work {
    /** Missing until it was saved once. */
    rule?: RuleDetail;
    requestId: string;
    name: string;
    project?: string;
    draft: Definition;
    /** What the server has, as `content` says it. */
    saved: string;
    problems: Problem[];
    /** Typed text that is not valid now, so that `draft` still has what was there before: the whole document, and output formats by step. */
    unread?: string;
    formats: Map<StepDefinition,string>;
    sample?: string;
    startIn?: string;
}
export interface Opened { rule?: RuleDetail; name: string; project?: string; draft: Definition; problems?: Problem[] }

export const blank = (): Definition => ({trigger:{type:"manual",settings:{}},steps:[],limit:3});
export const content = (w: Work) => JSON.stringify([w.name,w.project,w.draft]);
/** `before`: the same rule as it was open until now. Its example and the project to start in stay. */
export function begin(value: Opened, before?: Work): Work {
    const w: Work = {requestId:crypto.randomUUID(),problems:[],formats:new Map(),...value,saved:"",sample:before?.sample,startIn:before?.startIn};
    if (value.rule) w.saved = content(w);
    return w;
}
/** `sent` is what the server has now. Typing may have gone on meanwhile. */
export function answered(w: Work, rule: RuleDetail, sent: string) {
    w.rule = rule;
    w.problems = rule.problems;
    w.saved = sent;
}
export const edited = (w: Work) => content(w) !== w.saved || !!unreadIn(w);

const unreadStep = ({formats,draft}: Work) => draft.steps.find(s => formats.has(s));
/** Which typed text the draft does not have, in words for the user. */
export function unreadIn(w: Work) {
    if (w.unread !== undefined) return "자동화 문서의 JSON을 확인하세요. 아직 반영하지 않았습니다.";
    const step = unreadStep(w);
    return step && `단계 ${step.id}의 출력 형식 JSON을 확인하세요. 아직 반영하지 않았습니다.`;
}
/** The form and the whole document are two views of the draft. Text that only one of them has cannot go along to the other.
 *  Among the runs it waits. */
export function leftBehind(w: Work, next: View) {
    const lost = (where: string) => where + "의 JSON이 올바르지 않아 마지막에 고친 내용을 반영하지 못했습니다. 그 내용을 버릴까요?";
    if (w.unread !== undefined) return next === "edit" || next === "preview" ? lost("전체 코드") : undefined;
    const step = unreadStep(w);
    return step && next === "code" ? lost("단계 " + step.id + "의 출력 형식") : undefined;
}
export function giveUp(w: Work) {
    w.unread = undefined;
    w.formats.clear();
}

/** Until the user writes an example, it follows the chosen event. */
export function example({sample,draft:{trigger:{type,settings:{event}}}}: Work) {
    if (sample !== undefined) return sample;
    const id = "00000000-0000-4000-8000-000000000000";
    let value: Json = {};
    if (type === "schedule") value = {scheduled:Date.now(),late:false};
    else if (type === "issue.assigned") value = {issue:{key:"ABC-123",title:"예시 이슈",url:"",status:"Open",fields:{}},connection:""};
    else if (type === "event" && event === "git.changed") value = {checkout:id,outside:true,head:"0000000",branch:"main",dirty:false};
    else if (type === "event" && String(event).startsWith("session.")) value = {session:id,runtime:"claude",known:true,exitCode:0};
    return JSON.stringify(value,null,2);
}
