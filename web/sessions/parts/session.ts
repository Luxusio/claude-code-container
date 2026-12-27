import "./session.css";
import { iconButton } from "../../ui/atoms/button";
import { h, type Child } from "../../ui/element";
import { nameOf, runtimes, sessionState, shortAgo, workTexts, type ShownSession, type Work } from "./state";

/** The color of the dot says nothing to a screen reader, so the word has to stand beside it. */
export const stateDot = (s: ShownSession) => h("i",{class:"dot " + sessionState(s).mark,attrs:{"aria-hidden":"true"}});
export const toolMark = (runtime: string) => h("i",{class:"logo " + (Object.hasOwn(runtimes,runtime) ? runtime : "plugin"),attrs:{"aria-hidden":"true"}});

/** One quiet line about the work below a session. */
export const workWords = (work: Work): Child[] => {
    const {running,waiting} = workTexts(work);
    return [h("span",{},running),waiting ? h("span",{class:"work-waits"},waiting) : undefined];
};

/** Before the mark at the end of a row: a word for what is unusual, else when it last did something. What goes on or needs the user has only its mark. */
function ending(s: ShownSession) {
    const {life,mark,label} = sessionState(s);
    if (mark === "waiting" || mark === "ready" || mark === "working") return;
    if (s.source === "external" && life === "running") return h("small",{},"다른 터미널");
    if (life !== "running" || mark === "failed") return h("small",{class:mark},label);
    return s.activity && h("small",{data:{since:String(s.activity.since)}},shortAgo(s.activity.since));
}
/** Time goes on while the list stays as it is. */
export function tellTimes(list: ParentNode) {
    for (const e of list.querySelectorAll<HTMLElement>("small[data-since]")) {
        const text = shortAgo(Number(e.dataset.since));
        if (e.textContent !== text) e.textContent = text;
    }
}
export interface RowOptions {
    depth: number;
    work: Work;
    project: string;
    open(): void;
    rename(): void;
    /** Below no project, so it begins where a project does. */
    alone?: boolean;
    /** Shows the list of the work below. */
    openWork(): void;
}
export function indented<T extends HTMLElement>(element: T, depth: number, more = 0) {
    element.style.paddingLeft = 24 + 14 * Math.min(depth,8) + more + "px";
    return element;
}

/** A session in the list on the left. Its `data-key` finds it again after the list was drawn anew. */
export function sessionRow(s: ShownSession, {depth,work,project,open,rename,openWork,alone}: RowOptions): HTMLElement[] {
    const {label,mark} = sessionState(s), {name,tool} = nameOf(s), words = [name,tool,label].filter(Boolean), queued = s.agent?.queued, inset = alone ? -14 : 0;
    const line = h("button",{type:"button",class:"session" + (mark === "waiting" || mark === "ready" ? " unseen" : ""),title:words.join(" · "),ariaLabel:words.join(", "),data:{key:"s:" + s.id,project},
        onclick:open,ondblclick:rename,
        attrs:{"aria-level":String(depth + 2)},
        onkeydown(event) { if (event.key === "F2") { event.preventDefault(); rename(); } }},
        toolMark(s.refs.runtime),h("span",{class:"clip name"},name),
        queued ? h("span",{class:"count",title:"이 에이전트에 전달을 기다리는 메시지 " + queued + "개"},String(queued)) : undefined,ending(s),Object.assign(stateDot(s),{title:label}));
    const row = h("div",{class:"session-row"},indented(line,depth,inset),iconButton("edit","세션 이름 바꾸기 (F2)",rename,{data:{key:"e:" + s.id}}));
    if (!work.running && !work.waiting) return [row];
    const below = h("button",{type:"button",class:"work-line",title:"이 세션이 맡긴 작업 보기",data:{key:"w:" + s.id,project},onclick:openWork},...workWords(work));
    below.ariaLabel = name + ", " + below.textContent;
    return [row,indented(below,depth,14 + inset)];
}
/** Stands in for a session that is no longer listed, above the work it left behind. */
export const orphansRow = (work: Work) => indented(h("div",{class:"work-line gone-parent",
    title:"이 작업을 맡긴 세션은 목록에서 제거되었습니다."},...workWords(work)),0);
