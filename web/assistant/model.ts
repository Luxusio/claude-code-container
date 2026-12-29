import type { Doing, Status as Running } from "../../src/assistant/application/assistant.js";
import type { Entry } from "../../src/assistant/domain/index.js";
import type { Progress } from "../../src/board/domain/index.js";
import { register } from "../app/errors";
import { installNext, lacking } from "../app/installs";
import type { Tone } from "../ui/atoms/badge";

export type { Entry };
/** `notice`: the entry that waits for the user to go on or to try again. */
export type Status = Running & {notice?: string};
export type Going = Omit<Progress,"why"> & {why?: Progress["why"] | "setup" | "quiet"; evidence?: string[]};
export interface Page { entries: Entry[]; work: Record<string,Going>; /** Whether each automation is on. A deleted one is missing. */ rules: Record<string,boolean>; more: boolean }
export interface Conversation extends Page {
    agreed: boolean; status: Status; working: number; seen?: string; missed: {done: number; attention: number; questions: number; answers: number};
}

export const words = register("assistant",{
    "runtime-missing":{text:lacking("claude"),next:installNext("claude")},
    limit:"기다리는 메시지가 너무 많습니다. 메인 에이전트가 답한 뒤 다시 보내세요.",
    changed:"이 질문에는 이미 다른 답을 보냈습니다. 더 할 일은 없습니다.",
    "not-found":"이 질문은 이미 끝나 답할 수 없습니다. 알릴 것이 있으면 새 메시지로 보내세요.",
    conflict:"같은 메시지가 다른 내용으로 이미 처리되었습니다. 다시 써서 보내세요.",
    "not-agreed":"메인 에이전트 사용에 먼저 동의해야 합니다. 안내에서 동의한 뒤 다시 보내세요.",
});
const doing: Record<Doing,string> = {looking:"세션을 찾는 중",starting:"세션을 시작하는 중",writing:"세션에 메시지를 보내는 중",asking:"물어볼 것을 정리하는 중"};
/** What goes on now, in one line. Empty: nothing to say. */
export function statusText({status,working,entries}: Pick<Conversation,"status" | "working" | "entries">) {
    if (status.state === "starting") return "Claude를 시작하는 중";
    if (status.state === "setup") return "Claude가 아직 답하지 않습니다. 터미널에서 묻는 것이 있으면 답해 주세요.";
    if (status.state === "thinking") return status.doing ? doing[status.doing] : "생각하는 중";
    if (entries.some(e => e.kind === "question" && e.answer === undefined)) return "결정을 기다립니다";
    return working ? `세션 ${working}개가 일하는 중` : "";
}
export const reasons: Record<NonNullable<Going["why"]>,string> = {
    failed:"자동화가 실패했습니다",asks:"승인이나 확인을 기다립니다",blocked:"더 진행할 수 없습니다",question:"답하지 않은 질문이 있습니다",
    waiting:"답변을 기다립니다",ended:"세션이 끝났지만 완료 보고가 없습니다",setup:"시작 화면에서 확인을 기다립니다. 세션을 열어 확인하세요",
    quiet:"보고 없이 멈춰 있습니다. 세션을 열어 확인하세요",
};
export const goings: Record<Going["state"],{label: string; tone: Tone}> = {
    attention:{label:"확인 필요",tone:"wait"},doing:{label:"진행 중",tone:"good"},done:{label:"완료",tone:"good"},ended:{label:"보고 없이 끝남",tone:"off"},
};
export const said = ({state,steps,why}: Going) =>
    [goings[state].label,steps && `${steps.done}/${steps.all} 단계`,state === "attention" && why && reasons[why]].filter(Boolean).join(" · ");
/** What happened since the user looked last. Counted by CCC, without the agent. */
export function missedText({done,attention,questions}: Conversation["missed"]) {
    const parts = [done && `끝난 일 ${done}개`,attention && `확인할 일 ${attention}개`,questions && `기다리는 질문 ${questions}개`].filter(Boolean);
    return parts.length ? "지난번 이후 " + parts.join(", ") : "";
}
/** The entries that the page has, with the newest page of the server. Entries are only added at the end, so an earlier page stays right.
 *  A gap would hide something, so then the page begins again with what is new. */
export function joined(known: Entry[], newest: Entry[]): {entries: Entry[]; kept: boolean} {
    const at = newest.length ? known.findIndex(e => e.id === newest[0].id) : -1;
    return at > 0 ? {entries:[...known.slice(0,at),...newest],kept:true} : {entries:newest,kept:at === 0};
}
