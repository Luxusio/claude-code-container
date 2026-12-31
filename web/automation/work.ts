import { allSteps } from "../../src/automation/domain/rule.js";
import { createIntent, type Intent } from "../app/change";
import type { Definition, Json, Problem, RuleDetail, StepDefinition } from "./model";

/** `blocks`: one start and what is done after it. The others show the same rule with every detail. */
export type View = "blocks" | "edit" | "code" | "preview" | "runs";
/** One rule as the user edits it. What they type goes into the draft and nowhere else. The draft began from `rule`, the version
 *  of the server, and an answer of the server moves only `rule`, `saved` and `problems` on. To give the draft up, open a new Work. */
export interface Work {
    /** Missing until it was saved once. */
    rule?: RuleDetail;
    /** The wish to create it. */
    creating: Intent;
    name: string;
    project?: string;
    draft: Definition;
    /** What the server has, as `content` says it. */
    saved: string;
    /** What it was opened with. */
    first: string;
    problems: Problem[];
    /** Typed text that is not valid now, so that `draft` still has what was there before: the whole document, and output formats by step. */
    unread?: string;
    formats: Map<StepDefinition,string>;
    sample?: string;
    startIn?: string;
    /** The sentence it was made from, until it is left. */
    said?: string;
    /** The sentence did not say when it starts. */
    unclear?: "all" | "part";
    /** What the server was asked to create, while nobody knows whether it did. It answers the same request again with the rule of the first one. */
    asked?: Asked;
    /** What was sent last to be saved, for when its answer is lost. */
    sent?: string;
    /** The rule as somebody else changed it, while the user has changes of their own. Whose is kept, the user decides. */
    theirs?: RuleDetail;
    /** Somebody deleted the rule elsewhere, so nothing can be saved into it. */
    gone?: boolean;
    /** Of the webhook. The server says it only once, so it stays until the rule is left. */
    secret?: {text: string; shown: boolean};
}
/** What the user had at one moment. */
export interface Snapshot { value: Pick<Work,"name" | "project" | "draft">; text: string }
/** The first attempt to create a rule, with the rules that the list had before it. The new one is none of `others`. */
export interface Asked extends Snapshot { others: string[] }
export interface Opened { rule?: RuleDetail; name: string; project?: string; draft: Definition; problems?: Problem[]; said?: string; unclear?: "all" | "part" }

export const blank = (): Definition => ({trigger:{type:"manual",settings:{}},steps:[],limit:3});
export const content = (w: Work) => JSON.stringify([w.name,w.project,w.draft]);
/** `saved` with the name that the user gives it now. */
export function renamed(w: Work) {
    const [,project,draft] = JSON.parse(w.saved) as unknown[];
    return JSON.stringify([w.name,project,draft]);
}
export const snapshot = (w: Work): Snapshot => ({value:structuredClone({name:w.name,project:w.project,draft:w.draft}),text:content(w)});
/** `before`: the same rule as it was open until now. Its example, the project to start in and the secret stay. */
export function begin(value: Opened, before?: Work): Work {
    const w: Work = {creating:createIntent(),problems:[],formats:new Map(),...value,saved:"",first:"",
        sample:before?.sample,startIn:before?.startIn,secret:before?.secret};
    w.first = content(w);
    if (value.rule) w.saved = w.first;
    return w;
}
/** `sent` is what the server has now. Typing may have gone on meanwhile. */
export function answered(w: Work, rule: RuleDetail, sent: string) {
    w.rule = rule;
    w.theirs = undefined;
    w.sent = undefined;
    w.problems = rule.problems;
    w.saved = sent;
}
/** The same, however the parts of an object are ordered. */
const plain = (value: unknown): unknown => Array.isArray(value) ? value.map(plain) : typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value).filter(([,v]) => v !== undefined).sort(([a],[b]) => a < b ? -1 : 1).map(([k,v]) => [k,plain(v)])) : value;
const same = (a: unknown, b: unknown) => JSON.stringify(plain(a)) === JSON.stringify(plain(b));
/** The server says what the rule is now, and nobody asked for a change. `moved`: only its state is another one. `newer`: its content is
 *  too, and the user has nothing to lose. `both`: they have, so it waits in `theirs`. */
export function found(w: Work, rule: RuleDetail): "same" | "moved" | "newer" | "both" {
    const before = w.rule!, of = ({name,project,definition}: RuleDetail) => [name,project,definition];
    if (same(before,rule)) return "same";
    if (same(of(before),of(rule))) {
        w.rule = rule;
        w.problems = rule.problems;
        w.theirs = undefined;
        return "moved";
    }
    // The answer to the own change was lost.
    if (w.sent !== undefined) {
        const sent = JSON.parse(w.sent) as [unknown,unknown,unknown];
        const normalized = [typeof sent[0] === "string" ? sent[0].trim() : sent[0],sent[1],sent[2]];
        if (same(normalized,of(rule).map(v => v ?? null))) {
            answered(w,rule,w.sent);
            return "moved";
        }
    }
    if (!edited(w)) return "newer";
    w.theirs = rule;
    return "both";
}
/** A new rule that nobody has put anything into is no loss. */
const untouched = (w: Work) => !w.rule && !w.draft.steps.length && content(w) === w.first;
export const edited = (w: Work) => content(w) !== w.saved && !untouched(w) || !!unreadIn(w);

const unreadSteps = ({formats,draft}: Work) => allSteps(draft).filter(s => formats.has(s)).map(s => s.id).join(", ");
/** Which typed text the draft does not have, in words for the user. */
export function unreadIn(w: Work) {
    if (w.unread !== undefined) return "자동화 문서의 JSON을 확인하세요. 아직 반영하지 않았습니다.";
    const steps = unreadSteps(w);
    return steps ? `단계 ${steps}의 출력 형식 JSON을 확인하세요. 아직 반영하지 않았습니다.` : undefined;
}
/** The form and the whole document are two views of the draft. Text that only one of them has cannot go along to the other.
 *  Among the runs it waits. */
export function leftBehind(w: Work, next: View) {
    const lost = (where: string) => where + "의 JSON이 올바르지 않아 마지막에 고친 내용을 반영하지 못했습니다. 그 내용을 버릴까요?";
    if (w.unread !== undefined) return next !== "code" && next !== "runs" ? lost("전체 코드") : undefined;
    const steps = unreadSteps(w);
    return steps && next === "code" ? lost("단계 " + steps + "의 출력 형식") : undefined;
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
