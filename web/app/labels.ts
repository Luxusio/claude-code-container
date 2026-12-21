import type { Session } from "./store";

export const runtimes: Record<string,string> = {shell:"Shell",claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
const phases: Record<string,string> = {open:"실행 중",running:"작업 중",completed:"완료",failed:"실패",cancelling:"취소하는 중",cancelled:"취소됨",unknown:"상태 미확인"};

/** What is known about a session. "unknown" is never shown as ended or running. */
export function sessionState(s: Session): {tone: "running" | "ended" | "failed" | "unknown"; label: string; detail?: string} {
    if (s.state === "lost") return {tone:"failed",label:"연결 유실",detail:"터미널을 맡던 프로세스가 사라져 이 세션도 끝났습니다. 자동으로 다시 시작하지 않습니다."};
    if (s.state === "unknown") return {tone:"unknown",label:"상태 미확인",detail:"프로세스가 아직 실행 중일 수 있지만 화면에 다시 연결할 수 없습니다. 자동으로 다시 시작하지 않습니다."};
    if (s.agent && (s.mode === "pipe" || s.source === "external")) {
        const phase = s.agent.phase;
        return {tone:phase === "failed" ? "failed" : phase === "unknown" ? "unknown" : ["open","running","cancelling"].includes(phase) ? "running" : "ended",label:phases[phase] ?? phase};
    }
    if (s.state === "exited") return {tone:s.exitCode ? "failed" : "ended",label:s.exitCode === undefined ? "종료됨" : "종료됨 (코드 " + s.exitCode + ")"};
    return {tone:"running",label:"실행 중"};
}
