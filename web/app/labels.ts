import type { Session } from "./store";

export const runtimes: Record<string,string> = {shell:"Shell",claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
const phases: Record<string,string> = {open:"실행 중",running:"작업 중",completed:"완료",failed:"실패",cancelling:"취소하는 중",cancelled:"취소됨",unknown:"상태 미확인"};

/** What the agent itself reported. Without a report a session is only "실행 중". */
export const activities = {working:"작업 중",waiting:"답변 필요",ready:"확인하세요",idle:"대기"};
type Tone = "running" | "ended" | "failed" | "unknown";

/** What is known about a session. "unknown" is never shown as ended or running. `mark` is the look of its dot. */
export function sessionState(s: Session): {tone: Tone; mark: Tone | keyof typeof activities; label: string; detail?: string} {
    const known = processState(s), activity = known.tone === "running" ? s.activity?.state : undefined;
    if (activity) return {...known,mark:activity,label:activities[activity]};
    return {...known,mark:known.label === phases.running ? "working" : known.tone};
}
/** The name first. Tool and number are the second part, unless they are all that is known. */
export function nameOf(s: Session): {name: string; tool?: string} {
    const tool = s.label ?? s.title, ending = " · " + tool;
    if (s.title === tool) return {name:tool};
    return {name:s.title.endsWith(ending) ? s.title.slice(0,-ending.length) : s.title,tool};
}
/** `query` in small letters. A session is known by its name, by what the tree shows beside it, and by its id. */
export const found = (s: Session, query: string) =>
    [s.title,s.label,runtimes[s.refs.runtime] ?? "Extension",s.id].filter(Boolean).join(" ").toLowerCase().includes(query);
function processState(s: Session): {tone: Tone; label: string; detail?: string} {
    if (s.state === "lost") return {tone:"failed",label:"연결 유실",detail:"터미널을 맡던 프로세스가 사라져 이 세션도 끝났습니다. 자동으로 다시 시작하지 않습니다."};
    if (s.state === "unknown") return {tone:"unknown",label:"상태 미확인",detail:"프로세스가 아직 실행 중일 수 있지만 화면에 다시 연결할 수 없습니다. 자동으로 다시 시작하지 않습니다."};
    if (s.agent && (s.mode === "pipe" || s.source === "external")) {
        const phase = s.agent.phase;
        return {tone:phase === "failed" ? "failed" : phase === "unknown" ? "unknown" : ["open","running","cancelling"].includes(phase) ? "running" : "ended",label:phases[phase] ?? phase};
    }
    if (s.state === "exited") return {tone:s.exitCode ? "failed" : "ended",label:s.exitCode === undefined ? "종료됨" : "종료됨 (코드 " + s.exitCode + ")"};
    return {tone:"running",label:"실행 중"};
}
