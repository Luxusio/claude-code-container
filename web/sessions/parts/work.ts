import "./work.css";
import { helperWords } from "../../../src/agent/domain/index.js";
import { badge, button, h, time } from "../../ui";
import { toolIcon } from "../../ui/atoms/icon";
import { stateDot, workWords } from "./session";
import { nameOf, sessionState, toolName, type Helper, type ShownSession, type Work } from "./state";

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
    const actions = h("div",{class:"work-actions"},button("열기",open,{kind:"quiet",...key("open",s.id)}),stop && button("중지",stop,{kind:"quiet",...key("stop",s.id)}),
        pin && button(s.pinned ? "왼쪽에서 빼기" : "왼쪽에 표시",() => pin(!s.pinned),{kind:"quiet",...key("pin",s.id)}));
    for (const action of actions.children) action.ariaLabel = name + " " + action.textContent;
    return h("li",{class:"work-card",data:{session:s.id}},stateDot(s),toolIcon(s.refs.runtime),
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
