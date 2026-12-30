import type { Said } from "../../src/agent/application/said.js";
import { isApart, type Reach } from "../../src/agent/domain/reach.js";
import type { Next } from "../app/errors";
import type { Ask } from "../../src/agent/application/asks.js";
import { wakingWords } from "../../src/agent/domain/message.js";
import type { ShownNow } from "../../src/talk/application/shown.js";
import { finder, isUnanswered, saidIn, type TalkEntry } from "../../src/talk/domain/entry.js";

export type { Said, TalkEntry };
/** `entries` is missing if the page has them already. */
export interface Answer { state: string; entries?: TalkEntry[]; more?: boolean; missed?: number; asks?: (Ask & {/** CCC itself asks. */ own?: true})[]; shown?: ShownNow[]; listens: boolean; busy: boolean; said: Said[]; entered: string[]; /** Messages that the user took back, here or in another window. */ taken?: string[] }
type Step = TalkEntry & {kind: "step"};
/** What the user sees as one thing. Steps in a row are one line, because what counts is the answer behind them. */
export type Part = Exclude<TalkEntry,Step> | {kind: "note"; what: "woken"; id: string; at: number} | {kind: "steps"; id: string; at: number; steps: Step[]};
export function parts(entries: readonly TalkEntry[]): Part[] {
    const out: Part[] = [];
    for (const e of entries) {
        const last = out.at(-1);
        if (e.kind === "user" && e.text === wakingWords) out.push({id:e.id,at:e.at,kind:"note",what:"woken"});
        else if (e.kind !== "step") out.push(e);
        else if (last?.kind === "steps") last.steps.push(e);
        else out.push({kind:"steps",id:"steps:" + e.id,at:e.at,steps:[e]});
    }
    return out;
}

/** Tools that run a line of a shell. Claude has one of its own for Windows. */
export const commands = /^(Bash|PowerShell|shell|exec|exec_command|local_shell|write_stdin|wait)$/;
const verbs: [RegExp,string][] = [[/^(Read|NotebookRead|view_image)$/,"파일 읽기"],[/^(Edit|Write|MultiEdit|NotebookEdit|apply_patch)$/,"파일 고치기"],
    [commands,"명령 실행"],[/^(Grep|Glob|LS)$/,"찾아보기"],[/^(WebSearch|WebFetch|web_search)$/,"웹 찾아보기"],
    [/^(Task|Agent|spawn_agent)$/,"일 나누기"],[/^(TodoWrite|TaskCreate|TaskUpdate|update_plan)$/,"할 일 정리"],[/^(AskUserQuestion|request_user_input)$/,"질문"],
    [/^ToolSearch$/,"도구 찾기"]];
const ownVerbs: [RegExp,string][] = [[/^thread_(list|read)$/,"스레드 보기"],[/^thread_(start|message)$/,"스레드에 맡기기"],[/^thread_done$/,"스레드 정리"],[/^decision_(add|list)$/,"결정 사항"],[/^task_(add|update|list|show)$/,"할 일 정리"],
    [/^file_show$/,"파일 보여 주기"],[/^folder_request$/,"폴더 요청"],[/^(spawn_agent|list_child_agents|get_agent_result|cancel_agent)$/,"일 나누기"],
    [/^send_agent_message$/,"메시지 보내기"],[/^get_message_states$/,"메시지 확인"],[/^notify_operator$/,"알림 보내기"],[/^(automation_\w+|offer_automation)$/,"자동화"],[/^(app_skills|propose_app)$/,"앱 만들기"],
    [/^list_(projects|sessions)$/,"세션 보기"],[/^(start|message)_session$/,"세션에 맡기기"],[/^ask_user$/,"질문"],[/^(read_agent_inbox|report_agent_message)$/,"메시지 읽기"]];
/** The name of a tool of CCC itself. Another server can have one that is called the same. */
export const ownTool = (tool: string) => /^mcp__ccc_agent__(\w+)$/.exec(tool)?.[1];
export const verbOf = (tool: string) => (ownTool(tool) === undefined ? verbs : ownVerbs).find(([names]) => names.test(ownTool(tool) ?? tool))?.[1] ?? tool.replace(/^mcp__/,"").replaceAll("__"," · ");
/** What the agent does now. `last`: of the conversation. The number of a thread or task says nothing to the user. */
export const doingNow = (last: TalkEntry | undefined) => last?.kind === "step" && last.state === "running" ? [verbOf(last.tool),/^[0-9a-f-]{36}$/.test(last.about) ? "" : last.about].filter(Boolean).join(" · ") : "생각하는 중";
/** "파일 읽기 3 · 명령 실행 2", in the order in which each came first. */
export function summary(steps: readonly Step[]) {
    const counts = new Map<string,number>();
    for (const {tool} of steps) counts.set(verbOf(tool),(counts.get(verbOf(tool)) ?? 0) + 1);
    return [...counts].map(([verb,count]) => count > 1 ? verb + " " + count : verb).join(" · ");
}

/** A message that the user wrote here. `lost`: neither the server nor the conversation knows it any more. */
export interface Own { id: string; text: string; at: number; sent: boolean; failed?: string; /** Only the terminal takes it. */ isCommand?: true; /** Where the user can do something about the failure. */ next?: Next; /** A session was opened for it, so its CLI begins with it, unless the user says something else there first. */ opens?: true;
    /** The server has taken it. */ arrived?: true; /** The session that was opened for it, or goes on with it. */ session?: string;
    /** Main conversation moved on to another session/conversation while this message was still unconfirmed. Runtime-only. */ detached?: true;
    /** Previous send failed with `unsure`, so the server may already have this message. */ unsure?: true;
    /** An earlier page left it behind, so nobody waits for an answer to it any more. */ left?: true;
    /** Shown-picture pins to mark with `talkMark` once this comment message reaches the server. */ mark?: {file: string; pins: {x: number; y: number; text: string}[]} }
/** Where the work of a session was cut off that was opened again at that time: before the first entry that came after it. */
export function cutOff(entries: readonly TalkEntry[], opened: number) {
    const i = entries.findIndex(e => e.at >= opened), before = i < 0 ? entries : entries.slice(0,i);
    return isUnanswered(before) ? {next:entries[i]?.id} : undefined;
}
/** Whether nothing since `at` is missing: the part of the conversation that is known begins before it. */
const reachesTo = ({entries = [],more}: Pick<Answer,"entries" | "more">, at: number) => !more || entries.some(e => e.at < at);
/** A send that failed definitively in this page (not unsure and not left behind by a closed page) never reached the server. */
export const isDefinitelyFailed = (o: Own) => o.failed !== undefined && !o.unsure && !o.left;
/** Whether a session's conversation or server state confirms that this message was delivered (excluding taken-back-only messages). */
export function deliveredIn(own: Own, now: Pick<Answer,"said" | "entered" | "entries" | "more">): boolean {
    const reach = now.said.find(s => s.id === own.id)?.reach;
    if (reach !== undefined) return reach === "entered" || reach === "waiting" || reach === "handed";
    if (now.entered.includes(own.id)) return true;
    if (isDefinitelyFailed(own)) return false;
    const entries = now.entries ?? [];
    if (finder(entries)(own.text,own.at)) return true;
    return !!own.opens && !!now.more && !reachesTo(now,own.at) && entries.some(e => e.at >= own.at);
}
/** Whether a session's conversation or server state confirms that this message arrived or was taken back elsewhere (and was not refused, kept, or left unsure). */
export function arrivedIn(own: Own, now: Pick<Answer,"said" | "entered" | "taken" | "entries" | "more">): boolean {
    return deliveredIn(own,now) || !!now.taken?.includes(own.id);
}
/** The user said other words in a new session before the ones that it was opened for, for example while Codex asked whether it may trust the folder. Codex then never gets those. */
export const beganOtherwise = (own: Own, {entries = [],more}: Pick<Answer,"entries" | "more">) =>
    reachesTo({entries,more},own.at) && entries.some(e => saidIn(e) !== undefined && e.at >= own.at) && !finder(entries)(own.text,own.at);
/** What still has to stand below the conversation: until its CLI has entered it, or longer if nobody can tell. */
export function pending(own: Iterable<Own>, now: Pick<Answer,"said" | "entered" | "taken" | "entries" | "more">): (Own & {state: Reach | "sending" | "failed"})[] {
    // The conversation can have it before its CLI says so.
    const has = finder(now.entries ?? []);
    const begins = (at: number) => { const since = (now.entries ?? []).filter(e => e.at >= at); return since.length > 0 && (!reachesTo(now,at) || !since.some(e => saidIn(e) !== undefined)); };
    const mine = [...own], known = new Set(mine.map(o => o.id)), out: ReturnType<typeof pending> = [];
    // The others were written in another window.
    const all: Own[] = [...mine,...now.said.filter(s => !known.has(s.id)).map(({id,text,at}) => ({id,text,at,sent:true}))].sort((a,b) => a.at - b.at);
    for (const o of all) {
        const reach = now.said.find(s => s.id === o.id)?.reach;
        // One that waits, was refused, or failed definitively before reaching the server is not in the conversation. An equal one is another message.
        const isThere = !isApart(reach) && !(!reach && isDefinitelyFailed(o)) && (has(o.text,o.at) || !reach && o.opens && o.sent && begins(o.at));
        if (isThere || !reach && (now.entered.includes(o.id) || now.taken?.includes(o.id))) continue;
        out.push({...o,state:reach ?? (o.failed !== undefined ? "failed" : o.sent ? "unsure" : "sending")});
    }
    return out;
}
