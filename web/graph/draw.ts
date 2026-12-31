import "../ui/tokens/work-tokens.css";
import "./draw.css";
import { helpersText, sessionWords } from "../../src/agent/domain/index.js";
import { runtimes } from "../sessions/parts/state";
import { edgeBend, layoutGraph, node, type Drawing, type Graph, type GraphView, type Placed } from "../../src/dashboard/domain/index.js";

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
        room -= letter >= "\u1100" ? 1.8 : 1;
        if (room < 0) return [...cut].slice(0,-1).join("").trimEnd() + "…";
        cut += letter;
    }
    return value;
}
type Session = Graph["sessions"][number];
/** The rows of the dashboard have the same fields. */
export const stateOf = ({activity,external,...facts}: Pick<Session,"state" | "phase" | "completed" | "job" | "exitCode" | "runtime" | "activity"> & {external?: boolean}) =>
    sessionWords({...facts,activity:activity?.state,outside:external});

function edge({kind,from,to,silent}: Drawing["edges"][number]) {
    const w = node.width, y1 = from.y + node.height / 2, y2 = to.y + node.height / 2;
    const right = from.x + w <= to.x, left = to.x + w <= from.x, across = right || left;
    const x1 = right ? from.x + w : from.x, x2 = left ? to.x + w : to.x;
    let d: string;
    if (kind === "created" && right) { const m = x2 - 18; d = `M${x1} ${y1}H${m}V${y2}H${x2}`; }
    else if (across) {
        // A straight line would run behind the nodes of the same row.
        const bend = (x2 - x1) / 2, bow = Math.abs(y1 - y2) < w / 4 ? edgeBend : 0;
        d = `M${x1} ${y1}C${x1 + bend} ${y1 + bow} ${x2 - bend} ${y2 + bow} ${x2} ${y2}`;
    } else {
        d = `M${x1} ${y1}C${x1 - edgeBend} ${y1} ${x2 - edgeBend} ${y2} ${x2} ${y2}`;
    }
    return s("path",{class:"edge " + kind + (silent ? " silent" : ""),d,"data-from":from.id,"data-to":to.id});
}
function box(item: Placed, own: boolean) {
    const {session,checkout} = item, state = session && stateOf(session);
    // A tool of a plugin is known here only by its internal ID. Its session is named after it.
    const tool = session && runtimes[session.runtime];
    const title = session ? session.title : checkout!.name;
    const named = tool && !session!.title.includes(tool) ? tool : session?.id.slice(0,7);
    const helpers = session ? helpersText(session.subagents ?? []) : "";
    const detail = session ? state!.label + " · " + (helpers || named)
        : checkout!.repository && checkout!.repository !== checkout!.name ? checkout!.repository : "작업 사본";
    const group = s("g",{class:"node " + (session ? "session" : "checkout") + (item.faint ? " faint" : "") + (own ? " own" : ""),transform:`translate(${item.x} ${item.y})`,"data-id":item.id,role:"button",tabindex:-1,"aria-pressed":"false","aria-label":title + ", " + detail + (own ? ", 이 세션" : "")},
        s("rect",{width:node.width,height:node.height,rx:session ? 8 : 3}));
    if (session) group.append(s("circle",{cx:16,cy:18,r:4.5,class:"state " + state!.tone}));
    group.append(text(short(title,session ? 20 : 23),session ? 27 : 12,22),text(short(detail,24),session ? 27 : 12,38,"sub"));
    return group;
}
/** Draws everything once. Later changes of the selection only touch classes. */
export function drawGraph(graph: Graph, view: GraphView) {
    const drawing = layoutGraph(graph,view);
    const layer = s("g",{},...drawing.edges.map(edge),...drawing.headers.map(t => text(short(t.text,60),t.x,t.y,"head")),...drawing.nodes.map(n => box(n,n.id === view.own)));
    const svg = s("svg",{viewBox:`0 0 ${Math.max(1,drawing.width)} ${Math.max(1,drawing.height)}`,role:"group","aria-label":"세션 관계"},layer) as SVGSVGElement;
    return {svg,layer,drawing};
}
