import type { Progress } from "../../src/board/domain/index.js";

export const states: Record<Progress["state"],{label: string; tone: "wait" | "good" | "off"}> = {
    attention:{label:"확인 필요",tone:"wait"},doing:{label:"진행 중",tone:"good"},done:{label:"완료",tone:"good"},ended:{label:"끝남",tone:"off"},
};
const why: Record<NonNullable<Progress["why"]>,string> = {
    failed:"자동화가 멈췄습니다",asks:"자동화가 답을 기다립니다",blocked:"에이전트가 더 진행할 수 없습니다",question:"답하지 않은 질문이 있습니다",
    waiting:"세션이 답변을 기다립니다",ended:"세션이 끝났지만 완료 보고가 없습니다",
};
/** The names that Jira, GitHub and GitLab begin with. Names that somebody chose stay as they are. */
const usual: Record<string,string> = {open:"열림",opened:"열림",reopened:"다시 열림",backlog:"백로그","to do":"할 일","selected for development":"개발 예정","in progress":"진행 중","in review":"검토 중",resolved:"해결됨",done:"완료",closed:"닫힘"};
export const statusText = (status: string) => { const name = status.toLowerCase(); return Object.hasOwn(usual,name) ? usual[name] : status; };
/** What the row says about the work. Nothing before it was started. `grouped`: the state itself is said above. */
export function said(p: Progress | undefined, grouped = false) {
    if (!p) return "";
    const {steps} = p, reason = p.why && why[p.why] || (p.state === "ended" ? "완료 보고가 없습니다" : "");
    return [!grouped && states[p.state].label,p.state === "doing" && p.next,steps && `${steps.done}/${steps.all} 단계`,reason,p.text].filter(Boolean).join(" · ");
}
