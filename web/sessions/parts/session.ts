import "./session.css";
import { iconButton } from "../../ui/atoms/button";
import { icon, toolIcon } from "../../ui/atoms/icon";
import { h, type Child } from "../../ui/element";
import { contextMenu, type Items } from "../../ui/context";
import { nameOf, sessionState, shortAgo, workTexts, type Place, type ShownSession, type Work } from "./state";
import { bare } from "../../ui/atoms/bare";

/** The color of the dot says nothing to a screen reader, so the word has to stand beside it. */
export const stateDot = (s: ShownSession, tip?: string) => h("i",{class:"dot " + sessionState(s).mark,...(tip ? {tip} : {}),attrs:{"aria-hidden":"true"}});

/** One quiet line about the work below a session. */
export const workWords = (work: Work): Child[] => {
    const {running,waiting} = workTexts(work);
    return [h("span",{},running),...(waiting ? [" ",h("span",{class:"work-waits"},waiting)] : [])];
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
    /** Where it works, if that is not the main folder of the project. */
    place?: Place;
    depth: number;
    work: Work;
    project: string;
    open(): void;
    rename(): void;
    /** Below no project, so it begins where a project does. */
    alone?: boolean;
    /** Shows the list of the work below. */
    openWork(): void;
    /** For the right mouse button. */
    menu?: Items;
}
export function indented<T extends HTMLElement>(element: T, depth: number, more = 0) {
    element.style.paddingLeft = 24 + 14 * Math.min(depth,8) + more + "px";
    return element;
}

export const placeMark = (place?: Place) => place && h("span",{class:"place",tip:place.tip},icon(place.icon),h("span",{class:"clip"},place.text));

/** A session in the list on the left. Its `data-key` finds it again after the list was drawn anew. */
export function sessionRow(s: ShownSession, {depth,work,project,open,rename,openWork,alone,place,menu}: RowOptions): HTMLElement[] {
    const {label,mark} = sessionState(s), {name,tool} = nameOf(s), queued = s.agent?.queued ?? 0, inset = alone ? -14 : 0;
    const words = [name,tool,label,place?.text,queued > 0 ? "대기 메시지 " + queued + "개" : ""].filter(Boolean);
    const line = bare({class:"session" + (mark === "waiting" || mark === "ready" ? " unseen" : ""),tip:words.join(" · "),ariaLabel:words.join(", "),data:{key:"s:" + s.id,project},
        onclick:open,ondblclick:rename,
        attrs:{"aria-level":String(depth + 2)},
        onkeydown(event) { if (event.key === "F2") { event.preventDefault(); rename(); } }},
        toolIcon(s.refs.runtime),h("span",{class:"clip name"},name),placeMark(place),
        queued > 0 ? h("span",{class:"count",tip:"이 에이전트에 전달을 기다리는 메시지 " + queued + "개",attrs:{"aria-hidden":"true"}},String(queued)) : undefined,ending(s),stateDot(s,label));
    const row = h("div",{class:"session-row"},indented(line,depth,inset),iconButton("edit","세션 이름 바꾸기 (F2)",rename,{data:{key:"e:" + s.id}}));
    if (menu) contextMenu(row,menu);
    if (!work.running && !work.waiting) return [row];
    const below = bare({class:"work-line",tip:"이 세션이 맡긴 작업 보기",data:{key:"w:" + s.id,project},onclick:openWork},...workWords(work));
    const {running,waiting} = workTexts(work);
    below.ariaLabel = [name,running,waiting].filter(Boolean).join(", ");
    return [row,indented(below,depth,14 + inset)];
}
/** Stands in for a session that is no longer listed, above the work it left behind. */
export const orphansRow = (work: Work) => indented(h("div",{class:"work-line gone-parent",
    tip:"이 작업을 맡긴 세션은 목록에서 제거되었습니다."},...workWords(work)),0);
