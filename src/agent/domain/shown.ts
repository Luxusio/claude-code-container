import type { ProgramState, TerminalState } from "../../terminal/domain/index.js";
import type { ActivityState } from "./activity.js";
import type { Phase, Subagent } from "./session.js";

/** What a running program does. A program without hooks can also say that it failed and goes on. */
export type ShownActivity = ActivityState | "failed";
/** The same words for a program that reports by itself, whatever it is. */
export const activityOf: Record<ProgramState,ShownActivity> = {working:"working",blocked:"waiting",done:"ready",error:"failed",idle:"idle"};

/** All that CCC knows about the state of a session. Nothing else decides about its words. */
export interface SessionFacts {
    /** Whether its process runs, from the terminal owner. */
    state: TerminalState;
    /** What the coordinator knows. A shell has none. */
    phase?: string;
    /** Delegated work. Only this has a result, and only `phase` says which. */
    job?: boolean;
    exitCode?: number;
    runtime?: string;
    /** Marked by the user. */
    completed?: boolean;
    /** What the CLI itself reported last. It counts only while the process runs. */
    activity?: ShownActivity;
    /** CCC has neither a terminal nor output of it. */
    outside?: boolean;
}
type Life = "running" | "ended" | "unknown";
/** The look of its dot. */
export type SessionMark = Life | "failed" | ActivityState;
export interface SessionWords {
    /** Whether the process runs, as far as it is known. */
    life: Life;
    mark: SessionMark;
    tone: "good" | "wait" | "bad" | "new" | "off";
    label: string;
    /** The same as a sentence, with what follows from it for the user. */
    text: string;
}

const tones: Record<SessionMark,SessionWords["tone"]> = {running:"good",working:"good",waiting:"wait",ready:"new",idle:"off",ended:"off",failed:"bad",unknown:"wait"};
const words = (life: Life, mark: SessionMark, label: string, text: string): SessionWords => ({life,mark,tone:tones[mark],label,text});

const running = words("running","running","실행 중","프로그램이 실행 중입니다.");
const busy = words("running","working","작업 중","에이전트가 작업하고 있습니다.");
const activities: Record<ShownActivity,SessionWords> = {
    working:busy,
    waiting:words("running","waiting","답변 필요","에이전트가 답변을 기다립니다."),
    ready:words("running","ready","확인하세요","에이전트가 답변을 마쳤습니다."),
    idle:words("running","idle","대기","에이전트가 다음 지시를 기다립니다."),
    failed:words("running","failed","오류 발생","프로그램이 오류를 알렸습니다."),
};
const cancelling = words("running","running","취소하는 중","작업을 취소하고 있습니다.");
const outcomes: Partial<Record<Phase,SessionWords>> = {
    completed:words("ended","ended","완료","작업이 끝났습니다."),
    failed:words("ended","failed","실패","작업이 실패했습니다."),
    cancelled:words("ended","ended","취소됨","작업이 취소되었습니다."),
};
const noResult = words("ended","ended","종료됨 · 결과 미확인","프로그램은 끝났지만 작업의 결과를 확인하지 못했습니다.");
const readingResult = words("ended","ended","종료됨 · 결과 확인 중","프로그램이 끝났고 CCC가 작업의 결과를 읽고 있습니다.");
/** Phases of a task whose result the coordinator has not told yet. It reads the result only after the end of the process. */
const undecided: Phase[] = ["open","running","cancelling"];
const lost = words("ended","failed","연결 유실","터미널을 맡던 프로세스가 사라져 이 세션도 끝났습니다.");
const unknown = words("unknown","unknown","상태 미확인","프로세스가 아직 실행 중일 수 있지만 화면에 다시 연결할 수 없습니다. 자동으로 다시 시작하지 않습니다.");
const marked = words("ended","ended","완료로 표시함","사용자가 완료로 표시한 세션입니다.");
/** The sentence for a session without a terminal here. */
function elsewhere({life,text}: SessionWords, job = false) {
    if (life === "ended") return text + " 출력은 더 이상 보관하지 않습니다.";
    if (life === "unknown") return "CCC는 이 세션이 끝났는지 모릅니다. 화면에 다시 연결할 수 없습니다.";
    return job ? text : "사용자의 터미널에서 직접 연 세션입니다. 화면과 입력은 그 터미널에 있습니다.";
}

/** Ctrl+C, the user's own way to end a CLI. */
const interrupted = 130;
function closed({exitCode,runtime}: SessionFacts) {
    if (!exitCode) return words("ended","ended","종료됨","프로그램이 끝났습니다.");
    // A shell passes on the result of its last command.
    if (exitCode === interrupted || runtime === "shell") return words("ended","ended","종료됨 (코드 " + exitCode + ")","프로그램이 끝났습니다 (종료 코드 " + exitCode + ").");
    if (exitCode === 137) return words("ended","failed","강제로 종료됨","메모리가 부족하거나 외부에서 중단해 프로그램이 강제로 종료되었습니다.");
    if (exitCode === 143 || exitCode === 129) return words("ended","failed","외부에서 종료됨","외부 종료 신호를 받아 프로그램이 종료되었습니다.");
    return words("ended","failed","오류로 종료됨 (코드 " + exitCode + ")","프로그램이 오류로 끝났습니다 (종료 코드 " + exitCode + ").");
}
/** Whoever reports in a shell is no agent. */
const ofProgram = (found: SessionWords, runtime?: string) => runtime === "shell" ? {...found,text:found.text.replace("에이전트가","프로그램이")} : found;
/** The process decides first. The agent only says what a running one does and what came of a task. */
function known(facts: SessionFacts): SessionWords {
    const {state,phase,job,activity,completed} = facts;
    if (state === "unknown") return unknown;
    if (state === "running") {
        if (phase === "cancelling") return cancelling;
        if (activity && Object.hasOwn(activities,activity)) return ofProgram(activities[activity],facts.runtime);
        return job && phase === "running" ? busy : running;
    }
    const outcome = job && phase !== undefined && Object.hasOwn(outcomes,phase) ? outcomes[phase as Phase] : undefined;
    if (outcome) return outcome;
    if (state === "lost") return lost;
    if (job && phase === "unknown") return noResult;
    if (job && undecided.includes(phase as Phase)) return readingResult;
    return completed ? marked : closed(facts);
}
/** The words, the tone and the sentence for a session, wherever one is shown. Nothing else writes them. */
export function sessionWords(facts: SessionFacts): SessionWords {
    const found = known(facts);
    return facts.outside ? {...found,text:elsewhere(found,facts.job)} : found;
}
/** The same for an agent inside the program of a session. */
export const helperWords = ({state}: Pick<Subagent,"state">) => state === "running" ? running : closed({state:"exited"});
/** How many run or, if none does, how many there were. */
export function helpersText(helpers: Pick<Subagent,"state">[]) {
    const count = helpers.filter(helper => helper.state === "running").length;
    if (!helpers.length) return "";
    return "보조 " + (count || helpers.length) + "개 " + (count ? running : closed({state:"exited"})).label;
}
/** An agent that no other session started is the main agent of the user. 홈 shows it, and nothing lists or reports it as a session. */
export const isMainAgent = ({origin,parent}: {origin?: string; parent?: string}) => origin === "agent" && parent === undefined;
