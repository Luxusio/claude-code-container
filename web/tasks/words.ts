import type { Entry, Shown, Task } from "../../src/task/domain/index.js";
import { register } from "../app/errors";
import type { Tone } from "../ui/atoms/badge";

/** The server words its refusals for agents. */
register("task",{
    changed:"그 사이에 작업이 바뀌었습니다. 바뀐 내용을 확인하고 다시 시도하세요.",
    "not-found":"이 작업은 이미 삭제되었습니다. 더 할 일은 없습니다.",
    limit:"작업이 너무 많습니다. 끝난 작업을 완료로 표시하거나 필요 없는 작업을 삭제하세요.",
    invalid:"작업을 이렇게 바꿀 수 없습니다. 바뀐 내용을 확인하고 다시 시도하세요.",
});
export type TaskRow = Omit<Task,"log" | "request" | "asked" | "pieces"> & {project: string; shown: Shown};

export const states: Record<Shown["state"],{label: string; tone: Tone}> = {
    attention:{label:"확인 필요",tone:"wait"},doing:{label:"진행 중",tone:"good"},todo:{label:"할 일",tone:"off"},done:{label:"완료",tone:"off"},
};
export const whyText: Record<NonNullable<Shown["why"]>,string> = {
    blocked:"에이전트가 더 진행할 수 없습니다",question:"답하지 않은 질문이 있습니다",waiting:"세션이 답변을 기다립니다",ended:"세션이 끝났지만 완료 보고가 없습니다",
};
/** Whether the user can give it to a new session: nobody works on it. `runs`: whether its session does. */
export const mayGive = (t: Pick<TaskRow,"session" | "shown">, runs: boolean) => (t.shown.state === "todo" || t.shown.why === "ended" || t.shown.why === "blocked") && !(t.session && runs);
/** Only finished steps count. Without steps there is nothing to count, and nothing is guessed. */
export function progress({steps}: Pick<Task,"steps">) {
    return steps.length ? `${steps.filter(s => s.done).length}/${steps.length} 단계` : "";
}
export const entryText: Record<Entry["what"],string> = {
    added:"등록",started:"진행 중으로 바꿈",paused:"할 일로 바꿈",step:"단계 완료","step-open":"단계 완료 취소",blocked:"진행할 수 없음",done:"완료",reopened:"다시 엶",edited:"내용 수정",given:"세션에 맡김",
};
