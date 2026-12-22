import "./session.css";
import { badge, button, h, iconButton, time, type Child } from "../../ui";
import { helperWords, sessionWords } from "../../../src/agent/domain/index.js";
import { nameOf, runtimes, sessionState, toolName, type Helper, type ShownSession, type Work } from "./state";

/** The color of the dot says nothing to a screen reader, so the word has to stand beside it. */
export const stateDot = (s: ShownSession) => h("i",{class:"dot " + sessionState(s).mark,attrs:{"aria-hidden":"true"}});
export const toolMark = (runtime: string) => h("i",{class:"logo " + (Object.hasOwn(runtimes,runtime) ? runtime : "extension"),attrs:{"aria-hidden":"true"}});

const waitingText = (count: number) => sessionWords({state:"running",activity:"waiting"}).label + " " + count;
const workText = ({running}: Work) => running ? "하위 작업 " + running : "하위 작업";
/** One quiet line about the work below a session. */
const workWords = (work: Work): Child[] => [h("span",{},workText(work)),work.waiting ? h("span",{class:"work-waits"},waitingText(work.waiting)) : undefined];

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
}
function indented<T extends HTMLElement>(element: T, depth: number, more = 0) {
    element.style.paddingLeft = 24 + 14 * Math.min(depth,8) + more + "px";
    return element;
}

/** A session in the list on the left. Its `data-key` finds it again after the list was drawn anew. */
export function sessionRow(s: ShownSession, {depth,work,project,open,rename,openWork}: RowOptions): HTMLElement[] {
    const {label} = sessionState(s), {name,tool} = nameOf(s), words = [name,tool,label].filter(Boolean), queued = s.agent?.queued;
    const line = h("button",{type:"button",class:"session",title:words.join(" · "),ariaLabel:words.join(", "),data:{key:"s:" + s.id,project},
        onclick:open,ondblclick:rename,
        attrs:{"aria-level":String(depth + 2)},
        onkeydown(event) { if (event.key === "F2") { event.preventDefault(); rename(); } }},
        stateDot(s),toolMark(s.refs.runtime),h("span",{class:"names"},h("span",{class:"clip"},name),besides(s,tool)),
        queued ? h("span",{class:"count",title:"이 에이전트에 전달을 기다리는 메시지 " + queued + "개"},String(queued)) : undefined);
    const row = h("div",{class:"session-row"},indented(line,depth),iconButton("edit","세션 이름 바꾸기 (F2)",rename,{data:{key:"e:" + s.id}}));
    if (!work.running && !work.waiting) return [row];
    const below = h("button",{type:"button",class:"work-line",title:"이 세션이 맡긴 작업 보기",data:{key:"w:" + s.id,project},onclick:openWork},...workWords(work));
    below.ariaLabel = name + ", " + below.textContent;
    return [row,indented(below,depth,14)];
}
/** Stands in for a session that is no longer listed, above the work it left behind. */
export const orphansRow = (work: Work) => indented(h("div",{class:"work-line gone-parent",
    title:"이 작업을 맡긴 세션은 목록에서 제거되었습니다."},...workWords(work)),0);

export interface CardOptions {
    work: Work;
    /** Only for a task that ended with an answer or a reason. */
    result?: string;
    open(): void;
    stop?(): unknown;
    /** Lists it on the left, or no longer. */
    pin?(pinned: boolean): unknown;
}
const key = (action: string, id: string) => ({data:{key:action + ":" + id}});
/** One session that another one started. */
export function subtaskCard(s: ShownSession, {work,result,open,stop,pin}: CardOptions) {
    const {life,mark,label} = sessionState(s), {name,tool} = nameOf(s);
    // Only an activity says when the present state began. Of any other state only the start of the session is known.
    const since = life === "running" ? s.activity?.since : undefined;
    const when = since !== undefined ? [time(since),"부터"] : s.createdAt !== undefined ? ["시작 ",time(s.createdAt)] : undefined;
    const what = h("span",{class:"work-state " + mark},label), below = work.running || work.waiting;
    const facts = h("div",{class:"work-facts"},what,when && h("span",{class:"work-since"},...when),
        h("span",{},tool ?? toolName(s.refs.runtime)),below ? h("span",{class:"work-below"},...workWords(work)) : undefined);
    const actions = h("div",{class:"work-actions"},button("열기",open,key("open",s.id)),stop && button("중지",stop,key("stop",s.id)),
        pin && button(s.pinned ? "왼쪽에서 빼기" : "왼쪽에 표시",() => pin(!s.pinned),{kind:"quiet",...key("pin",s.id)}));
    for (const action of actions.children) action.ariaLabel = name + " " + action.textContent;
    return h("li",{class:"work-card",data:{session:s.id}},stateDot(s),toolMark(s.refs.runtime),
        h("div",{class:"work-about"},h("b",{class:"ui-clip",title:name},name),facts),actions,
        result !== undefined && h("div",{class:"work-result",tabIndex:0,attrs:{role:"region","aria-label":name + " 결과"}},result));
}
/** An agent inside the program of the session. CCC has no terminal for it. */
export function helperCard(helper: Helper) {
    const {mark,label} = helperWords(helper);
    return h("li",{class:"work-card helper"},h("i",{class:"dot " + mark,attrs:{"aria-hidden":"true"}}),
        h("div",{class:"work-about"},h("b",{class:"ui-clip"},helper.type || "이름 없음"),
            h("div",{class:"work-facts"},h("span",{},label),badge("CLI 안의 보조 에이전트"))));
}
/** The line that opens and closes the list. It says that somebody waits also while it is closed. */
export function workToggle(work: Work, open: boolean, toggle: () => void) {
    return h("button",{type:"button",class:"work-toggle",onclick:toggle,data:{key:"work"},attrs:{"aria-expanded":String(open)}},
        h("span",{attrs:{"aria-hidden":"true"}},open ? "▾" : "▸"),...workWords(work));
}
/** The way from a session back to those it came from, the outermost first. */
export const pathBack = (above: ShownSession[], here: ShownSession, open: (id: string) => void) => h("nav",{class:"work-path",ariaLabel:"이 작업을 맡긴 세션"},
    ...above.flatMap(s => [h("button",{type:"button",class:"ui-clip",data:{key:"up:" + s.id},onclick:() => open(s.id)},nameOf(s).name),
        h("span",{attrs:{"aria-hidden":"true"}},"›")]),h("span",{class:"ui-clip",attrs:{"aria-current":"page"}},nameOf(here).name));
