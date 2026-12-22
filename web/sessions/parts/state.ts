import type { Tone } from "../../ui";
import type { Origin } from "../../../src/terminal/domain/index.js";

/** What the parts have to know about a session. The list of the page gives it. */
export interface ShownSession {
    id: string;
    source: "ccc" | "external";
    title: string;
    label?: string;
    activity?: {state: keyof typeof activities; since: number};
    mode?: "pty" | "pipe";
    state: "running" | "exited" | "lost" | "unknown";
    exitCode?: number;
    createdAt?: number;
    origin?: Origin;
    pinned?: boolean;
    refs: {runtime: string};
    agent?: {phase: string; queued: number};
}
export interface Helper { id: string; type: string; state: "running" | "ended" }
/** Sessions and helpers below a session, at any depth, that still run, and how many of them wait for the user. */
export interface Work { running: number; waiting: number }

export const runtimes: Record<string,string> = {shell:"Shell",claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
export const phases: Record<string,string> = {open:"실행 중",running:"작업 중",completed:"완료",failed:"실패",cancelling:"취소하는 중",cancelled:"취소됨",unknown:"상태 미확인"};

/** Known to have ended, but not how. */
export const unknownResult = "종료됨 · 결과 미확인";
/** Stands in place of the terminal of a session that has none here. */
export function withoutTerminal(state: ShownSession["state"]) {
    if (state === "running") return "사용자의 터미널에서 직접 연 세션입니다. 화면과 입력은 그 터미널에 있습니다.";
    if (state === "unknown") return "CCC는 이 세션이 끝났는지 모릅니다. 화면에 다시 연결할 수 없습니다.";
    return "끝난 세션입니다. 출력은 더 이상 보관하지 않습니다.";
}

/** What the agent itself reported. Without a report a session is only "실행 중". */
export const activities = {working:"작업 중",waiting:"답변 필요",ready:"확인하세요",idle:"대기"};
type Process = "running" | "ended" | "failed" | "unknown";
export type Mark = Process | keyof typeof activities;

/** What is known about a session. "unknown" is never shown as ended or running. `mark` is the look of its dot. */
export function sessionState(s: ShownSession): {tone: Process; mark: Mark; label: string; detail?: string} {
    const known = processState(s), activity = known.tone === "running" ? s.activity?.state : undefined;
    if (activity) return {...known,mark:activity,label:activities[activity]};
    return {...known,mark:known.label === phases.running ? "working" : known.tone};
}
const tones: Record<Mark,Tone> = {running:"good",working:"good",ready:"good",waiting:"wait",unknown:"wait",failed:"bad",idle:"off",ended:"off"};
export const toneOf = (s: ShownSession) => tones[sessionState(s).mark];
/** The name first. Tool and number are the second part, unless they are all that is known. */
export function nameOf(s: Pick<ShownSession,"title" | "label">): {name: string; tool?: string} {
    const tool = s.label ?? s.title, ending = " · " + tool;
    if (s.title === tool) return {name:tool};
    return {name:s.title.endsWith(ending) ? s.title.slice(0,-ending.length) : s.title,tool};
}
/** An extension names its own runtimes. */
export const toolName = (runtime: string) => Object.hasOwn(runtimes,runtime) ? runtimes[runtime] : runtime;
/** `query` in small letters. A session is known by its name, by what the tree shows beside it, and by its id. */
export const found = (s: ShownSession, query: string) =>
    [s.title,s.label,runtimes[s.refs.runtime] ?? "Extension",s.id].filter(Boolean).join(" ").toLowerCase().includes(query);
function processState(s: ShownSession): {tone: Process; label: string; detail?: string} {
    if (s.state === "lost") return {tone:"failed",label:"연결 유실",detail:"터미널을 맡던 프로세스가 사라져 이 세션도 끝났습니다. 자동으로 다시 시작하지 않습니다."};
    if (s.state === "unknown") return {tone:"unknown",label:"상태 미확인",detail:"프로세스가 아직 실행 중일 수 있지만 화면에 다시 연결할 수 없습니다. 자동으로 다시 시작하지 않습니다."};
    // Its process is gone, so only what it did is unknown.
    if (s.state === "exited" && s.agent?.phase === "unknown") return {tone:"ended",label:unknownResult};
    if (s.agent && (s.mode === "pipe" || s.source === "external")) {
        const phase = s.agent.phase;
        return {tone:phase === "failed" ? "failed" : phase === "unknown" ? "unknown" : ["open","running","cancelling"].includes(phase) ? "running" : "ended",label:phases[phase] ?? phase};
    }
    if (s.state === "exited") return {tone:s.exitCode ? "failed" : "ended",label:s.exitCode === undefined ? "종료됨" : "종료됨 (코드 " + s.exitCode + ")"};
    return {tone:"running",label:"실행 중"};
}
