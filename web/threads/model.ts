import { sessionWords } from "../../src/agent/domain/index.js";
import type { Ask } from "../../src/agent/application/asks.js";
import type { Decision, Thread } from "../../src/thread/domain/index.js";
import { talkRuntimes } from "../../src/agent/domain/conversation.js";
import { relations, treeRows, type TreeSession } from "../app/tree";
import { ownTool, type TalkEntry } from "../talk/model";
import { toolName } from "../sessions/parts/state";

export interface ShownThread extends Thread { /** Why it waits. */ why?: string; /** What its CLI wants to know now. */ asks?: Ask[] }
export interface Read {
    /** `talk`: no session shows the main conversation now. The next words open it again. `empty`: ended before a conversation began. `gone`: CLI file missing. `open`: held by another program. */
    main?: {session?: string; conversation?: string; talk?: Thread["talk"] & {id: string; at: number}; tool: string; runs: boolean; empty?: true; gone?: true; open?: true};
    turns: number;
    stopped: boolean;
    most: number;
    threads: ShownThread[];
    /** Some conversations of before could not be read. */
    incomplete?: true;
    /** There are earlier ones. */
    older?: true;
    decisions: (Omit<Decision,"over"> & {thread?: string})[];
}
/** Whether the main entry represents a real conversation that would be continued (not a session that exited before any conversation started). */
export const continuesMain = (main: Read["main"]) => !!main && !main.empty;
/** Identity of the continuing main conversation/session the page last saw, or "" if none. */
export const mainIdOf = (main: Read["main"]) => continuesMain(main) ? main!.talk?.id ?? main!.conversation ?? main!.session ?? "" : "";
/** Whether `main` still matches the identity `seen` (or still runs under `seenSession` after `/clear` or restore, mirroring server `matchesMain`). */
export const matchesMain = (main: Read["main"], seen: string, seenSession?: string, restored?: string) => continuesMain(main)
    ? seen !== "" && (main!.talk?.id === seen || main!.session === seen || main!.conversation === seen
        || (main!.session !== undefined && restored !== undefined && restored === seen)
        || (seenSession !== undefined && main!.runs && main!.session !== undefined && (main!.session === seenSession || (restored !== undefined && restored === seenSession))))
    : seen === "";
export type State = Thread["state"];
/** `running`: its program is open and waits for the next words. A thread that rests has none, and the next words open one. */
type Place = State | "elsewhere" | "running" | "closing" | "lost";
/** The same words as for a session. */
export const stateWords: Record<Place,string> = {elsewhere:"다른 곳에서 열림",lost:"이어갈 수 없음",running:sessionWords({state:"running"}).label,closing:"닫는 중",waiting:sessionWords({state:"running",activity:"waiting"}).label,working:sessionWords({state:"running",activity:"working"}).label,
    resting:"이어갈 수 있음",done:sessionWords({state:"exited",job:true,phase:"completed"}).label};
/** Another program has it open, so nothing can be said to it from here. */
export const isElsewhere = ({open,runs}: Pick<ShownThread,"open" | "runs">) => !!open && !runs;
/** What the user is told about a thread, the same wherever it stands. */
export const placeOfThread = (t: ShownThread): Place => isElsewhere(t) ? "elsewhere"
    : t.closed && t.runs ? "closing"
    : (t.empty || t.gone) && t.state !== "waiting" && t.state !== "working" ? "lost"
    : t.state === "resting" ? t.runs ? "running" : t.unopenable ? "lost" : "resting" : t.state;
export const wordOf = (t: ShownThread) => stateWords[placeOfThread(t)];
/** What needs the user comes first. A group without threads is left out. */
export const groups = (threads: readonly ShownThread[]) => (["waiting","working","running","closing","resting","elsewhere","lost","done"] as const).flatMap(state => {
    const own = threads.filter(t => placeOfThread(t) === state);
    return own.length ? [{state,threads:own}] : [];
});
/** One line below the title. */
export function lineOf(t: ShownThread) {
    const {state,text,why,asks,words,app,unopenable,empty,gone,failed,cut,closed,runs} = t, elsewhere = isElsewhere(t);
    if (closed && runs) return "잠시 뒤 프로그램이 종료됩니다";
    if (!elsewhere && state === "waiting") return text ?? (asks?.length ? asks[0].choices?.[0]?.question ?? "허락을 기다립니다" : why === "stuck" ? "막혔습니다" : "답을 기다립니다");
    if (!elsewhere && state === "working") return text ?? "일하는 중";
    if (text && !(elsewhere && (state === "waiting" || state === "working"))) return text;
    if (failed) return "답하지 못했습니다. 터미널에서 이어가면 까닭을 볼 수 있습니다.";
    if (cut) return "프로그램이 꺼져 하던 일이 끊겼습니다. 이어서 해 달라고 말하면 계속합니다.";
    if (app) return "앱에서 나눈 대화";
    if (unopenable) return "지금 컨테이너의 도구에 없는 대화";
    if (empty) return "대화가 시작되기 전에 종료되었습니다. 터미널에서 까닭을 확인할 수 있습니다.";
    if (gone) return "대화 기록 파일이 없어 이어갈 수 없습니다.";
    const saidLabel = words?.saidBy === "main" ? "메인 대화가 맡긴 일: " : words?.saidBy === "assistant" ? "메인 에이전트가 맡긴 일: " : "내 마지막 말: ";
    return words?.answer ? "마지막 답: " + words.answer : words?.said ? saidLabel + words.said : "";
}
/** Only these take what the user writes here. The others open in their terminal or their app. */
export const talksHere = ({tool,app,runs,asked}: Pick<ShownThread,"tool" | "app" | "runs" | "asked">) => !app && (tool === "claude" || tool === "codex" || isAsked({tool,runs,asked}));
/** Every message to it is a run of its own, so no session shows the conversation, unless it is open in a terminal. */
export const isAsked = ({tool,runs,asked}: Pick<ShownThread,"tool" | "runs" | "asked">) => tool === "antigravity" && (!runs || asked === true);

export interface Made { thread?: ShownThread; title: string; how: "started" | "sent" }
/** The threads that steps of the main conversation started or wrote to. */
export function madeBy(steps: readonly (TalkEntry & {kind: "step"})[], threads: readonly ShownThread[]): Made[] {
    return steps.flatMap(({tool,about,state,at}): Made[] => {
        if (state === "failed" || state === "refused" || !about) return [];
        if (ownTool(tool) === "thread_start") {
            // Its answer has the ID, but the conversation only keeps what was asked. Of several with one name the one that began next is meant.
            const same = threads.filter(t => t.byMain && (t.startedAs ?? t.title) === about);
            const thread = same.sort((a,b) => Math.abs(a.at - at) - Math.abs(b.at - at))[0] as ShownThread | undefined;
            return [{thread,title:thread?.title || about,how:"started"}];
        }
        if (ownTool(tool) !== "thread_message") return [];
        const thread = threads.find(t => t.id === about || t.session === about);
        return thread ? [{thread,title:thread.title || toolName(thread.tool) + " 대화",how:"sent"}] : [];
    });
}

/** What stands below the threads: sessions that hold no conversation, and those in other terminals. The extra shells of a session are in its
 *  terminal tool, but one that goes on after its session is over, or beside the main conversation, has no thread that leads to it. */
export function terminalsOf<S extends TreeSession & {refs: {runtime: string}}>(sessions: S[], threads: readonly Pick<ShownThread,"open" | "tool" | "session">[]): S[] {
    const open = new Set(threads.filter(t => t.open).map(t => t.tool)), reached = new Set(threads.map(t => t.session)), {shells} = relations(sessions);
    const own = treeRows(sessions).active.flatMap(({session:s}) => s && (s.source === "external" ? !open.has(s.refs.runtime) : !(talkRuntimes as readonly string[]).includes(s.refs.runtime)) ? [s] : []);
    return [...own,...sessions.filter(s => !reached.has(s.id)).flatMap(s => shells(s.id))];
}
