/** The AIs that can be asked together. Each of them answers in a run of its own and knows nothing of the others. */
export const askable = ["claude","codex","antigravity"] as const;
export type Asked = typeof askable[number];
export const limits = {title:60,text:32_000,questions:40,tries:2,inline:12_000} as const;

export interface Failure { code: string; /** What the program or CCC said. */ text: string }
/** One AI in one round. `request`: the start of its run, which a repeated start finds again. */
export interface Part { tool: Asked; request: string; session?: string; answer?: string; failure?: Failure; /** The user goes on without it. */ left?: true }
/** `by`: the AIs whose answers say so. `advised`: the summary recommends it. */
export interface Stance { text: string; by: Asked[]; advised?: true }
export interface Merged {
    advice: string;
    same: string[];
    different: {about: string; stances: Stance[]}[];
    only: {text: string; by: Asked; advised?: true}[];
    /** The AI that compared them. It was not told whose answer is whose. */ tool: Asked;
}
export interface Merging { tool: Asked; request: string; session?: string; tries: number; /** It could not be read, or its run failed. */ failed?: true }
/** What the user asked at once, and what came of it. */
export interface Round { text: string; at: number; parts: Part[]; merging?: Merging; merged?: Merged }
export interface Place { environment: "local" | "docker"; profile: string }
export interface Question {
    id: string;
    title: string;
    place: Place;
    rounds: Round[];
    /** The conversation of each AI, once it is known. */
    talks: Partial<Record<Asked,string>>;
}
/** A conversation that the user goes on with alone, so it is a thread. `title` and `at`: of its question. */
export interface Opened { id: string; tool: Asked; title: string; at: number; place: Place }
/** What is kept of a project. */
export interface State { questions: Question[]; opened: Opened[] }
export type PartState = "working" | "answered" | "failed" | "left";
export const stateOf = ({answer,failure,left}: Part): PartState => left ? "left" : answer !== undefined ? "answered" : failure ? "failed" : "working";
export const roundOf = (q: Question) => q.rounds.at(-1)!;
export function titleOf(text: string) {
    const line = text.trim().split("\n")[0].trim().replace(/\s+/g," ");
    return line.length > limits.title ? line.slice(0,limits.title - 1) + "…" : line;
}
/** Nothing waits for an answer any more, and at least two can be compared. One that failed waits for the user. */
export function isReady({parts,merging}: Round) {
    const states = parts.map(stateOf);
    return !merging && !states.includes("working") && !states.includes("failed") && states.filter(s => s === "answered").length > 1;
}
