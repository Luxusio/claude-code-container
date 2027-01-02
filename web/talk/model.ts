import type { Said } from "../../src/agent/application/said.js";
import { isApart, type Reach } from "../../src/agent/domain/reach.js";
import type { Next } from "../app/errors";
import type { Ask } from "../../src/agent/application/asks.js";
import { wakingWords } from "../../src/agent/domain/message.js";
import type { ShownNow } from "../../src/talk/application/shown.js";
import { toolName } from "../sessions/parts/state";
import { finder, isUnanswered, saidIn, whyNow, type TalkEntry, type Why } from "../../src/talk/domain/entry.js";

export type { Said, TalkEntry };
/** `entries` is missing if the page has them already. */
export interface Answer { state: string; /** Which one the session shows now. */ conversation?: string; entries?: TalkEntry[]; more?: boolean; missed?: number; /** The conversation was found and read. Until then nobody knows what is missing in it. */ readable?: boolean; asks?: (Ask & {/** CCC itself asks. */ own?: true})[]; shown?: ShownNow[]; listens: boolean; busy: boolean; /** Something half written stands in the terminal, so nothing can be typed there. */ drafts?: true; said: Said[]; entered: string[]; /** Taken back, perhaps in another window. */ taken?: string[] }
type Step = TalkEntry & {kind: "step"};
/** What the user sees as one thing. Steps in a row are one line, because what counts is the answer behind them. */
export type Part = Exclude<TalkEntry,Step> | {kind: "note"; what: "woken"; id: string; at: number} | {kind: "steps"; id: string; at: number; steps: Step[]};
export function parts(entries: readonly TalkEntry[]): Part[] {
    const out: Part[] = [];
    for (const e of entries) {
        const last = out.at(-1);
        // Of failures in a row the last one tells how it stands. Claude says in words of its own that it failed, and beside them whether it goes on.
        if (last?.kind === "failed" && (e.kind === "failed" || e.kind === "answer" && e.failed)) out.pop();
        if (e.kind === "user" && e.text === wakingWords) out.push({id:e.id,at:e.at,kind:"note",what:"woken"});
        else if (e.kind === "answer" && e.failed) out.push(e,{id:"why:" + e.id,at:e.at,kind:"failed",why:e.failed});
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
    [/^ToolSearch$/,"도구 찾기"],[/^EnterPlanMode$/,"계획 세우기"],[/^ExitPlanMode$/,"계획 보여 주기"],[/^Skill$/,"스킬 쓰기"]];
const ownVerbs: [RegExp,string][] = [[/^thread_(list|read)$/,"스레드 보기"],[/^thread_(start|message)$/,"스레드에 맡기기"],[/^thread_done$/,"스레드 정리"],[/^decision_(add|list)$/,"결정 사항"],[/^task_(add|update|list)$/,"할 일 정리"],
    [/^ask_agents$/,"다른 AI에게 묻기"],[/^get_agent_result$/,"답 읽기"],[/^cancel_agent$/,"맡긴 일 취소"],[/^spawn_agent$/,"일 나누기"],[/^list_child_agents$/,"맡긴 일 보기"],[/^(send_agent_message|get_message_states)$/,"메시지 보내기"],[/^(ask_user|notify_operator)$/,"질문"],
    [/^file_show$/,"파일 보여 주기"],[/^folder_request$/,"폴더 요청"],[/^(read_agent_inbox|report_agent_message)$/,"메시지 읽기"]];
/** The name of a tool of CCC itself. Another server can have one that is called the same. */
export const ownTool = (tool: string) => /^mcp__ccc_agent__(\w+)$/.exec(tool)?.[1];
export const verbOf = (tool: string) => (ownTool(tool) === undefined ? verbs : ownVerbs).find(([names]) => names.test(ownTool(tool) ?? tool))?.[1] ?? tool.replace(/^mcp__/,"").replaceAll("__"," · ");
/** What the agent does now. `last`: of the conversation. The number of a thread or task says nothing to the user. */
export const doingNow = (last: TalkEntry | undefined) => last?.kind === "step" && last.state === "running" ? [verbOf(last.tool),/^[0-9a-f-]{36}$/.test(last.about) ? "" : last.about].filter(Boolean).join(" · ") : "생각하는 중";
interface Given { id: string; parent?: string; state: string; createdAt?: number; refs: {runtime: string}; agent?: {job?: boolean; reads?: true} }
/** The jobs that a conversation has given away and that still run. */
export const awaited = <S extends Given>(sessions: readonly S[], id: string) => sessions.filter(s => s.parent === id && s.agent?.job === true && s.state === "running");
/** "Codex, Antigravity의 답을 기다리는 중 · 2분" */
export function awaitedWords(jobs: readonly Given[], now = Date.now()) {
    const since = Math.min(...jobs.map(s => s.createdAt ?? now)), minutes = Math.floor((now - since) / 60_000);
    return [...new Set(jobs.map(s => toolName(s.refs.runtime)))].join(", ") + "의 답을 기다리는 중" + (minutes > 0 ? " · " + minutes + "분" : "");
}
/** "파일 읽기 3 · 명령 실행 2", in the order in which each came first. */
export function summary(steps: readonly Step[]) {
    const counts = new Map<string,number>();
    for (const {tool} of steps) counts.set(verbOf(tool),(counts.get(verbOf(tool)) ?? 0) + 1);
    return [...counts].map(([verb,count]) => count > 1 ? verb + " " + count : verb).join(" · ");
}

/** What a session showed last is no longer what the conversation says: the session went on to another one, or this one went on in another program. */
export const isOutdated = (shown: Answer, {conversation,entries}: {conversation?: string; entries?: TalkEntry[]}) =>
    conversation !== undefined && shown.conversation !== undefined && shown.conversation !== conversation || (entries?.at(-1)?.at ?? 0) > (shown.entries?.at(-1)?.at ?? Infinity);

/** What stands above is still to be read, but the AI goes on without it. */
export const backWords = (to?: string) => to === undefined ? "처음으로 돌아가 다시 시작했습니다. 위의 대화는 AI가 기억하지 않습니다."
    : "‘" + to + "’까지의 대화로 돌아가 이어 갑니다. 그 뒤부터 여기까지의 대화는 AI가 기억하지 않습니다.";

/** Why the AI gave no answer, and what helps. */
export const failureOf = (why: Why, tool: string, runs: boolean) => ({
    resumes:tool + "의 사용량 한도에 도달해 멈췄습니다. 한도가 풀리면 스스로 이어서 하니 같은 말을 다시 보내지 않아도 됩니다.",
    model:tool + "에서 고른 모델을 쓸 수 없어 답하지 못했습니다. 터미널에서 /model로 다른 모델을 고른 뒤 다시 보내세요.",
    limit:tool + "의 사용량 한도에 도달해 답하지 못했습니다. 한도가 풀린 뒤 다시 보내세요.",
    login:tool + "의 로그인이 풀려 답하지 못했습니다. 계정 및 설정에서 로그인한 뒤 다시 보내세요.",
    connection:"AI 서버와 연결이 끊겨 답하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 보내세요.",
    other:tool + "가 답하지 못했습니다. 다시 보내고, 계속되면 까닭을 확인하세요."})[whyNow(why,runs)];

/** A message that the user wrote here. `lost`: neither the server nor the conversation knows it any more. */
export interface Own { id: string; text: string; at: number; /** The last entry of the conversation that the page knew then. */ after?: string; sent: boolean; failed?: string; /** Only the terminal takes it. */ isCommand?: true; /** Where the user can do something about the failure. */ next?: Next; /** A session was opened for it, so its CLI begins with it, unless the user says something else there first. */ opens?: true;
    /** The one that the user had chosen for it, where a new session gets it. */ tool?: string;
    /** The user loaded the page anew while it was on its way, so this page goes on with it, but only until then. */ goesOn?: number;
    /** The user chose this computer for it instead of the container. */ here?: true;
    /** The server has taken it. */ arrived?: true; /** The session that was opened for it, or goes on with it. */ session?: string;
    /** The user wants it sent again, and it is being taken back for that. If the answer to that is lost, the text must not go with it. */ again?: true;
    /** An earlier page left it behind, so nobody waits for an answer to it any more. */ left?: true }
/** Where the work of a session was cut off that was opened again at that time: before the first entry that came after it. */
export function cutOff(entries: readonly TalkEntry[], opened: number) {
    const i = entries.findIndex(e => e.at >= opened), before = i < 0 ? entries : entries.slice(0,i);
    return isUnanswered(before) ? {next:entries[i]?.id} : undefined;
}
/** Whether nothing since `at` is missing: the part of the conversation that is known begins before it. */
const reachesTo = ({entries = [],more}: Pick<Answer,"entries" | "more">, at: number) => !more || entries.some(e => e.at < at);
/** The user said other words in a new session before the ones that it was opened for, for example while Codex asked whether it may trust the folder. Codex then never gets those. */
export const beganOtherwise = (own: Own, {entries = [],more}: Pick<Answer,"entries" | "more">) =>
    reachesTo({entries,more},own.at) && entries.some(e => saidIn(e) !== undefined && e.at >= own.at) && !finder(entries)(own.text,own.at);
/** The CLI has taken it, and since then nothing at all came into the conversation: right after it, or for good if the CLI could not write, for example on a full disk. */
export function isUnwritten({id,at,after}: Pick<Own,"id" | "at" | "after">, {entered,entries = [],readable}: Pick<Answer,"entered" | "entries" | "readable">) {
    if (!readable) return false;
    // Its place tells too, because the clock of a phone or another computer that shows the page can be ahead.
    const known = after === undefined ? -1 : entries.findIndex(e => e.id === after);
    return entered.includes(id) && !entries.some((e,place) => e.at >= at || place > known);
}
/** A CLI writes at once, so later than this it could not. */
export const writesMs = 5000;
/** The CLI is done and wrote down what the user said, but nothing after it. On a full disk that happens to an answer that its terminal shows.
 *  Gives how long one still has to wait before that is certain. 0: the answer is missing. */
export function missesAnswerIn(entries: readonly TalkEntry[], isDone: boolean) {
    const last = entries.at(-1);
    return isDone && last !== undefined && saidIn(last) !== undefined ? Math.max(0,last.at + writesMs - Date.now()) : Infinity;
}
/** What still has to stand below the conversation: until its CLI has entered it, or longer if nobody can tell. */
export function pending(own: Iterable<Own>, now: Pick<Answer,"said" | "entered" | "entries" | "more" | "readable"> & {busy?: boolean}): (Own & {state: Reach | "sending" | "failed" | "unwritten"})[] {
    // The conversation can have it before its CLI says so.
    const has = finder(now.entries ?? []);
    const begins = (at: number) => { const since = (now.entries ?? []).filter(e => e.at >= at); return since.length > 0 && (!reachesTo(now,at) || !since.some(e => saidIn(e) !== undefined)); };
    const mine = new Map([...own].map(o => [o.id,o])), said = new Set(now.said.map(s => s.id)), out: ReturnType<typeof pending> = [];
    // The others were written in another window. Every window goes by when the server got them, or two would show them in another order than the agent gets them.
    const all: Own[] = [...now.said.map(({id,text,at}) => ({...mine.get(id) ?? {id,text,sent:true},at})),...[...mine.values()].filter(o => !said.has(o.id))].sort((a,b) => a.at - b.at);
    for (const o of all) {
        const reach = now.said.find(s => s.id === o.id)?.reach;
        // One that waits or was refused is not in the conversation. An equal one is another message.
        const isThere = !isApart(reach) && (has(o.text,o.at,o.after) || !reach && o.opens && o.sent && begins(o.at));
        if (!isThere && !reach && now.busy === false && isUnwritten(o,now) && Date.now() - o.at >= writesMs) { out.push({...o,state:"unwritten"}); continue; }
        if (isThere || !reach && now.entered.includes(o.id)) continue;
        out.push({...o,state:reach ?? (o.failed !== undefined ? "failed" : o.sent ? "unsure" : "sending")});
    }
    return out;
}
