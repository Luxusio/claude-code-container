import "./session.css";
import { iconButton } from "../../ui/atoms/button";
import { h, type Child } from "../../ui/element";
import { sessionWords } from "../../../src/agent/domain/index.js";
import { nameOf, runtimes, sessionState, type ShownSession, type Work } from "./state";

/** The color of the dot says nothing to a screen reader, so the word has to stand beside it. */
export const stateDot = (s: ShownSession) => h("i",{class:"dot " + sessionState(s).mark,attrs:{"aria-hidden":"true"}});
export const toolMark = (runtime: string) => h("i",{class:"logo " + (Object.hasOwn(runtimes,runtime) ? runtime : "extension"),attrs:{"aria-hidden":"true"}});

const waitingText = (count: number) => sessionWords({state:"running",activity:"waiting"}).label + " " + count;
const workText = ({running}: Work) => running ? "하위 작업 " + running : "하위 작업";
/** One quiet line about the work below a session. */
export const workWords = (work: Work): Child[] => [h("span",{},workText(work)),work.waiting ? h("span",{class:"work-waits"},waitingText(work.waiting)) : undefined];

/** The second part of a row: what the user has to know first, else the tool. */
function besides(s: ShownSession, tool?: string) {
    const {life,mark,label} = sessionState(s);
    if (mark === "waiting" || mark === "ready") return h("small",{class:mark},label);
    if (s.source === "external" && life === "running") return h("small",{},"외부 터미널");
    return life === "running" ? tool && h("small",{},tool) : h("small",{},label);
}
export interface RowOptions {
    depth: number;
    work: Work;
    project: string;
    open(): void;
    rename(): void;
    /** Shows the list of the work below. */
    openWork(): void;
    /** Shows what belongs to the session. Only for the one that is open: a line below each would double the list. */
    openRelations?(): void;
}
function indented<T extends HTMLElement>(element: T, depth: number, more = 0) {
    element.style.paddingLeft = 24 + 14 * Math.min(depth,8) + more + "px";
    return element;
}

/** A session in the list on the left. Its `data-key` finds it again after the list was drawn anew. */
export function sessionRow(s: ShownSession, {depth,work,project,open,rename,openWork,openRelations}: RowOptions): HTMLElement[] {
    const {label} = sessionState(s), {name,tool} = nameOf(s), words = [name,tool,label].filter(Boolean), queued = s.agent?.queued;
    const line = h("button",{type:"button",class:"session",title:words.join(" · "),ariaLabel:words.join(", "),data:{key:"s:" + s.id,project},
        onclick:open,ondblclick:rename,
        attrs:{"aria-level":String(depth + 2)},
        onkeydown(event) { if (event.key === "F2") { event.preventDefault(); rename(); } }},
        stateDot(s),toolMark(s.refs.runtime),h("span",{class:"names"},h("span",{class:"clip"},name),besides(s,tool)),
        queued ? h("span",{class:"count",title:"이 에이전트에 전달을 기다리는 메시지 " + queued + "개"},String(queued)) : undefined);
    const row = h("div",{class:"session-row"},indented(line,depth),iconButton("edit","세션 이름 바꾸기 (F2)",rename,{data:{key:"e:" + s.id}}));
    const relations = openRelations ? [indented(h("button",{type:"button",class:"work-line",title:"이 세션과 이어진 세션 보기",ariaLabel:name + ", 세션 관계",
        data:{key:"r:" + s.id,project},onclick:openRelations},"세션 관계"),depth,14)] : [];
    if (!work.running && !work.waiting) return [row,...relations];
    const below = h("button",{type:"button",class:"work-line",title:"이 세션이 맡긴 작업 보기",data:{key:"w:" + s.id,project},onclick:openWork},...workWords(work));
    below.ariaLabel = name + ", " + below.textContent;
    return [row,indented(below,depth,14),...relations];
}
/** Stands in for a session that is no longer listed, above the work it left behind. */
export const orphansRow = (work: Work) => indented(h("div",{class:"work-line gone-parent",
    title:"이 작업을 맡긴 세션은 목록에서 제거되었습니다."},...workWords(work)),0);
