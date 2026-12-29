import { roundOf, stateOf, type Merged as Compared, type Question as Kept } from "../../src/several/domain/index.js";

/** One question to several AIs, as the page shows it. */
export interface Part {
    tool: string;
    /** `needs`: only the user can go on there, for example with a sign-in. */
    state: "working" | "answered" | "needs" | "failed";
    answer?: string;
    /** What it does now, or why there is no answer. */
    note?: string;
    /** Why its run could not start or ended without an answer. */
    failure?: {code: string; text: string};
}
/** `by`: the tools whose answers say so. */
export interface Stance { text: string; by: string[]; /** The one that the summary recommends. */ advised?: boolean }
export interface Merged {
    advice: string;
    same: string[];
    different: {about: string; stances: Stance[]}[];
    only: {text: string; by: string; advised?: boolean}[];
    /** The AI that compared them. It was not told whose answer is whose. */ tool: string;
}
/** `unread`: the comparison could not be made. `at`: of the last words. */
export interface Question { id: string; title: string; text: string; parts: Part[]; at?: number; /** The last words, and what was said before them. */ asked?: string; earlier?: {text: string; parts: Part[]}[]; merging?: boolean; unread?: boolean; merged?: Merged }

export const names: Record<string,string> = {claude:"Claude",codex:"Codex",antigravity:"Antigravity",gemini:"Gemini"};
export const nameOf = (tool: string) => names[tool] ?? tool;
/** One line for the whole question. */
export function lineOf({parts,merging,merged,unread,earlier}: Question) {
    const open = parts.filter(p => p.state === "working"), needs = parts.filter(p => p.state === "needs" || p.state === "failed");
    if (merged) return merged.different.length ? "의견이 다른 부분 " + merged.different.length + "개" : earlier?.length ? "정리 끝남" : "의견이 모두 같음";
    if (merging) return "답을 비교하는 중";
    if (unread) return "답변 " + parts.length + "개";
    if (needs.length) return needs.map(p => nameOf(p.tool)).join(", ") + " 확인 필요";
    return "답 기다리는 중 " + (parts.length - open.length) + "/" + parts.length;
}
/** What the user takes from the comparison: for each difference a stance or their own words, and the single points. */
export interface Picks { stances: Map<number,number | string>; only: Set<number> }
/** Before the user has chosen anything: what the comparison recommends. */
export const advised = ({different,only}: Merged): Picks => ({
    stances:new Map(different.flatMap(({stances},i) => { const at = stances.findIndex(s => s.advised); return at < 0 ? [] : [[i,at] as const]; })),
    only:new Set(only.flatMap(({advised},i) => advised ? [i] : [])),
});
/** For the record that outlives the page. */
export const picksOut = ({stances,only}: Picks) => ({stances:[...stances],only:[...only]});
export function picksIn(value: unknown): Picks | undefined {
    const {stances,only} = (value ?? {}) as {stances?: unknown; only?: unknown};
    if (!Array.isArray(stances) || !Array.isArray(only)) return undefined;
    return {stances:new Map(stances.filter((s): s is [number,number | string] => Array.isArray(s) && typeof s[0] === "number" && ["number","string"].includes(typeof s[1]))),only:new Set(only.filter(i => typeof i === "number"))};
}
/** `say`: what a failure means for the user. */
export function shownOf(q: Kept, say: (failure: {code: string; text: string}, tool: string) => string): Question {
    const {merging,merged,at,text,parts} = roundOf(q), before = q.rounds.slice(0,-1);
    const shown = (all: typeof parts): Part[] => all.filter(p => !p.left).map(p => ({tool:p.tool,state:stateOf(p) as Part["state"],...(p.answer === undefined ? {} : {answer:p.answer}),...(p.failure ? {failure:p.failure,note:say(p.failure,p.tool)} : {})}));
    return {id:q.id,title:q.title,at,text:before.length ? q.rounds.map((r,i) => i + 1 + ". " + r.text).join("\n") : text,asked:text,earlier:before.map(r => ({text:r.text,parts:shown(r.parts).filter(p => p.answer !== undefined)})),...(merged ? {merged:merged as Compared} : merging ? merging.failed ? {unread:true} : {merging:true} : {}),
        parts:shown(parts)};
}
/** What the user takes from it, as words for the main conversation. A difference that they left open stays one. */
export function asWords({title,text,merged}: Question, {stances,only}: Picks) {
    if (!merged) return "";
    const list = (title: string, all: string[]) => all.length ? title + "\n" + all.map(t => "- " + t).join("\n") : "";
    return ["여러 AI에게 물어보고 정리한 내용입니다. 이 내용을 바탕으로 이어서 진행해 주세요.","물어본 것:" + (text.includes("\n") ? "\n" : " ") + (text.length > 4000 ? title : text),"추천: " + merged.advice,
        list("정한 것",merged.different.flatMap((d,i) => { const picked = stances.get(i); return picked === undefined ? [] : [d.about + ": " + (typeof picked === "string" ? picked.trim() : d.stances[picked].text)]; })),
        list("아직 정하지 않은 것",merged.different.flatMap((d,i) => stances.has(i) ? [] : [d.about + ": " + d.stances.map(s => s.text).join(" / ")])),
        list("함께 반영할 점",merged.only.flatMap((o,i) => only.has(i) ? [o.text] : [])),list("모두 같은 의견",merged.same)].filter(Boolean).join("\n\n");
}
/** How the words for several AIs are named while they are on their way, so that they can be sent again to the same ones. */
export const forSeveral = (tools: readonly string[]) => "several " + tools.join(" ");
export const severalIn = (tool: string | undefined) => tool?.startsWith("several ") ? tool.split(" ").slice(1) : undefined;
