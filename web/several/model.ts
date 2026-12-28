/** One question to several AIs, as the page shows it. */
export interface Part {
    tool: string;
    /** `needs`: only the user can go on there, for example with a sign-in. */
    state: "working" | "answered" | "needs" | "failed";
    answer?: string;
    /** What it does now, or why there is no answer. */
    note?: string;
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
export interface Question { id: string; title: string; text: string; parts: Part[]; merging?: boolean; merged?: Merged }

export const names: Record<string,string> = {claude:"Claude",codex:"Codex",antigravity:"Antigravity",gemini:"Gemini"};
export const nameOf = (tool: string) => names[tool] ?? tool;
/** One line for the whole question. */
export function lineOf({parts,merging,merged}: Question) {
    const open = parts.filter(p => p.state === "working"), needs = parts.filter(p => p.state === "needs" || p.state === "failed");
    if (merged) return merged.different.length ? "의견이 다른 부분 " + merged.different.length + "개" : "의견이 모두 같음";
    if (merging) return "답을 비교하는 중";
    if (needs.length) return needs.map(p => nameOf(p.tool)).join(", ") + " 확인 필요";
    return "답변 " + (parts.length - open.length) + "/" + parts.length;
}
/** What the user takes from the comparison: for each difference a stance or their own words, and the single points. */
export interface Picks { stances: Map<number,number | string>; only: Set<number> }
/** Before the user has chosen anything: what the comparison recommends. */
export const advised = ({different,only}: Merged): Picks => ({
    stances:new Map(different.flatMap(({stances},i) => { const at = stances.findIndex(s => s.advised); return at < 0 ? [] : [[i,at] as const]; })),
    only:new Set(only.flatMap(({advised},i) => advised ? [i] : [])),
});
