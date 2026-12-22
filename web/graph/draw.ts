import "../app/work-tokens.css";
import "./draw.css";
import { activities, phases, runtimes, unknownResult } from "../sessions/parts/state";
import type { Tone } from "../ui";
import { layoutGraph, node, type Drawing, type Graph, type GraphView, type Placed } from "../../src/dashboard/domain/index.js";

export { runtimes };
const space = "http://www.w3.org/2000/svg";
function s(tag: string, attributes: Record<string,string | number>, ...children: Node[]) {
    const element = document.createElementNS(space,tag);
    for (const [key,value] of Object.entries(attributes)) element.setAttribute(key,String(value));
    element.append(...children);
    return element;
}
const text = (value: string, x: number, y: number, name = "") => { const t = s("text",{x,y,class:name}); t.textContent = value; return t; };
/** `length` counts Latin letters. Those of Korean, Chinese and Japanese are wider. */
function short(value: string, length: number) {
    let room = length, cut = "";
    for (const letter of value) {
        room -= letter >= "\u1100" ? 1.5 : 1;
        if (room < 0) return cut.slice(0,-1).trimEnd() + "…";
        cut += letter;
    }
    return value;
}
type Session = Graph["sessions"][number];
const activityTones: Record<keyof typeof activities,Tone> = {working:"good",waiting:"wait",ready:"new",idle:"off"};
/** The end of a terminal is not the end of a task. Only delegated work has an outcome, and only the user marks a session as done. */
export function stateOf(v: Pick<Session,"state" | "phase" | "completed" | "job" | "exitCode" | "runtime" | "activity">): {tone: Tone; label: string} {
    if (v.state === "lost") return {tone:"bad",label:"연결 유실"};
    if (v.state === "exited" && v.phase === "unknown") return {tone:"off",label:unknownResult};
    if (v.state === "unknown" || v.phase === "unknown") return {tone:"wait",label:"상태 미확인"};
    const outcome = v.job && v.state !== "running" && v.phase && v.phase !== "open" && v.phase !== "running" ? phases[v.phase] : undefined;
    if (v.phase === "cancelling" || outcome) return {tone:v.phase === "failed" ? "bad" : "off",label:outcome ?? phases.cancelling};
    if (v.state === "running") return v.activity ? {tone:activityTones[v.activity.state],label:activities[v.activity.state]} : {tone:"good",label:"실행 중"};
    if (v.completed) return {tone:"off",label:"완료로 표시함"};
    // A shell passes on the result of its last command, and Ctrl+C ends a CLI on purpose.
    const broken = v.exitCode && v.exitCode !== 130 && v.runtime !== "shell";
    return broken ? {tone:"bad",label:"오류로 종료됨"} : {tone:"off",label:"종료됨"};
}
export const helpersOf = (v: Session) => {
    const running = v.subagents?.filter(a => a.state === "running").length ?? 0;
    return v.subagents?.length ? "보조 " + (running ? running + "개 실행 중" : v.subagents.length + "개 종료") : "";
};

function edge({kind,from,to,silent}: Drawing["edges"][number]) {
    const w = node.width, y1 = from.y + node.height / 2, y2 = to.y + node.height / 2;
    const beside = to.x > from.x + w;
    const x1 = beside ? from.x + w : from.x, x2 = beside || to.x + w > from.x ? to.x : to.x + w;
    let d: string;
    if (kind === "created" && beside) { const m = x2 - 18; d = `M${x1} ${y1}H${m}V${y2}H${x2}`; }
    else {
        // A straight line would run behind the nodes of the same row.
        const bend = beside ? (x2 - x1) / 2 : -46, bow = beside && Math.abs(y1 - y2) < w / 4 ? 46 : 0;
        d = `M${x1} ${y1}C${x1 + bend} ${y1 + bow} ${x2 + (beside ? -bend : -46)} ${y2 + bow} ${x2} ${y2}`;
    }
    return s("path",{class:"edge " + kind + (silent ? " silent" : ""),d,"data-from":from.id,"data-to":to.id});
}
function box(item: Placed) {
    const {session,checkout} = item, state = session && stateOf(session);
    // A tool of an extension is known here only by its internal ID. Its session is named after it.
    const tool = session && runtimes[session.runtime];
    const title = session ? session.title : checkout!.name;
    const named = tool && !session!.title.includes(tool) ? tool : session?.id.slice(0,7);
    const helpers = session ? helpersOf(session) : "";
    const detail = session ? state!.label + " · " + (helpers || named)
        : checkout!.repository && checkout!.repository !== checkout!.name ? checkout!.repository : "작업 사본";
    const group = s("g",{class:"node " + (session ? "session" : "checkout") + (item.faint ? " faint" : ""),transform:`translate(${item.x} ${item.y})`,"data-id":item.id,role:"button",tabindex:-1,"aria-label":title + ", " + detail},
        s("rect",{width:node.width,height:node.height,rx:session ? 8 : 3}));
    if (session) group.append(s("circle",{cx:16,cy:18,r:4.5,class:"state " + state!.tone}));
    group.append(text(short(title,session ? 20 : 23),session ? 27 : 12,22),text(short(detail,24),session ? 27 : 12,38,"sub"));
    return group;
}
/** Draws everything once. Later changes of the selection only touch classes. */
export function drawGraph(graph: Graph, view: GraphView) {
    const drawing = layoutGraph(graph,view);
    const layer = s("g",{},...drawing.edges.map(edge),...drawing.headers.map(t => text(short(t.text,60),t.x,t.y,"head")),...drawing.nodes.map(box));
    const svg = s("svg",{viewBox:`0 0 ${Math.max(1,drawing.width)} ${Math.max(1,drawing.height)}`,role:"group","aria-label":"세션 관계"},layer) as SVGSVGElement;
    return {svg,layer,drawing};
}
