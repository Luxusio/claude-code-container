import type { WidgetEntry } from "../../src/dashboard/domain/index.js";
import type { App } from "../app/contract";
import type { Catalog, Content } from "../dashboard/widgets";
import { ring } from "../home/ring";
import { button, empty, h, lateDrawing, restFocus, row } from "../ui";
import { createIssues, type Issue } from "./source";
import { said, states, statusText } from "./words";

interface Act { label: string; blocked?: string; start?(again?: string): Promise<void>; open?(): void }
/** One issue: it leads to the page of the issue, or to the work on it, and behind it stands the one thing to do next.
 *  `grouped`: it stands among issues of the same state, and a ring shows how far running work is. */
export function issueRow({key,title,status,url,progress:p}: Issue, {label,blocked = "",start,open}: Act, grouped = false) {
    const actions = p && !p.over ? grouped && p.state === "doing" ? [p.steps && ring(p.steps.done / p.steps.all,{label:`${p.steps.all}단계 중 ${p.steps.done}단계 끝남`})]
            : [button(p.state === "attention" ? "확인" : "열기",open,{kind:"quiet",data:{key:key + ":open"}})]
        : p ? [button("열기",open,{kind:"quiet",data:{key:key + ":open"}}),button("다시 시작",() => start?.(p.run ?? ""),{kind:"quiet",blocked,data:{key:key + ":start"}})]
        : [button(label,() => start?.(),{blocked,data:{key:key + ":start"}})];
    const line = row({title,tip:title,stacked:true,detail:[key,p ? said(p,grouped && p.state === "doing" && !!p.steps) : statusText(status)].filter(Boolean).join(" · "),tone:p ? states[p.state].tone : "off",data:{issue:key,key:key + ":issue"},
        ...(p && grouped ? {open} : {href:url}),actions});
    line.dataset.key = key + ":row";
    return line;
}
/** Draws the rows again and leaves the place of the list where it was. */
export function redraw(content: HTMLElement, body: HTMLElement, rows: Node[]) {
    const top = body.scrollTop;
    content.replaceChildren(...rows);
    body.scrollTop = top;
}
/** Leaves the focus where it was in `area`. When a button is gone, because the work on its issue has begun or ended, the line of the issue gets it. */
export function keepAt(area: HTMLElement, draw: () => void) {
    const focused = document.activeElement, isInside = area.contains(focused), {key = ""} = isInside ? (focused as HTMLElement).dataset : {};
    draw();
    const isLost = () => isInside && (document.activeElement === document.body || !document.activeElement!.checkVisibility());
    if (!isLost()) return;
    const now = (wanted: string) => area.querySelector<HTMLElement>(`[data-key="${CSS.escape(wanted)}"]:not(:disabled)`), line = now(key.replace(/:\w+$/,":row"));
    if (!key.endsWith(":row")) now(key)?.focus({preventScroll:true});
    if (isLost() && line) restFocus(line);
    // The line is gone too, or folded away.
    if (isLost()) restFocus(area);
}

/** Issues of one search as a widget. Each starts the automation of the widget and shows how its work goes. */
export function mountIssues(body: HTMLElement, app: App, entry: WidgetEntry, catalog: Catalog, home: string | undefined): Content {
    const problem = h("div"), content = h("div",{class:"dash-content",data:{key:"issues"}});
    let found: Parameters<Parameters<typeof createIssues>[4]>[0];
    const {now:draw,late} = lateDrawing(content,() => keepAt(content,drawAll));
    const {reading,label,blocked,start,open,edit,stop} = createIssues(app,entry,catalog,problem,now => { found = now; if (now || content.isConnected) late(); else draw(); },home);
    function drawAll() {
        const now = found;
        if (!now) return content.replaceChildren();
        if ("setup" in now) return content.replaceChildren(empty(now.setup.text,now.setup.action ? {action:now.setup.action} : {}));
        const scrollBox = body.closest<HTMLElement>(".tile-body") ?? body;
        redraw(content,scrollBox,[...(now.issues.length ? now.issues.map(i => issueRow(i,{label,blocked,start:again => start(i,again),open:() => { if (i.progress) open(i.progress); }}))
            : [empty("조건에 맞는 이슈가 없습니다.")]),...(now.more ? [h("p",{class:"ui-quiet dash-foot"},"처음 " + now.issues.length + "개만 표시합니다.")] : [])]);
    }
    body.replaceChildren(problem,content,h("div",{class:"dash-further"},button("목록 설정",edit,{kind:"quiet",icon:"edit"})));
    const panel = reading.panel({dispose() { stop(); body.replaceChildren(); }});
    return {setVisible:panel.setVisible,dispose:panel.dispose,setScope() { /* the issues are the same in every project */ }};
}
