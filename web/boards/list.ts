import type { WidgetEntry } from "../../src/dashboard/domain/index.js";
import type { Progress } from "../../src/board/domain/index.js";
import type { App } from "../app/contract";
import { register } from "../app/errors";
import { createReading } from "../app/reading";
import type { Catalog, Content } from "../dashboard/widgets";
import { trackers } from "../integrations/model";
import { button, empty, h, row } from "../ui";

register("board",{disabled:{text:"꺼져 있는 자동화입니다. 자동화 화면에서 켜세요.",next:{label:"자동화 열기",panel:"automation"}}});

export interface Issue { key: string; title: string; status: string; url: string }
interface Listed { connection: string; more: boolean; issues: (Issue & {progress?: Progress})[] }

export const states: Record<Progress["state"],{label: string; tone: "wait" | "good" | "off"}> = {
    attention:{label:"확인 필요",tone:"wait"},doing:{label:"진행 중",tone:"good"},done:{label:"완료",tone:"good"},ended:{label:"끝남",tone:"off"},
};
const why: Record<NonNullable<Progress["why"]>,string> = {
    failed:"자동화가 멈췄습니다",asks:"자동화가 답을 기다립니다",blocked:"에이전트가 더 진행할 수 없습니다",question:"답하지 않은 질문이 있습니다",
    waiting:"세션이 답변을 기다립니다",ended:"세션이 끝났지만 완료 보고가 없습니다",
};
/** The names that Jira, GitHub and GitLab begin with. Names that somebody chose stay as they are. */
const usual: Record<string,string> = {open:"열림",opened:"열림",reopened:"다시 열림",backlog:"백로그","to do":"할 일","selected for development":"개발 예정","in progress":"진행 중","in review":"검토 중",resolved:"해결됨",done:"완료",closed:"닫힘"};
export const statusText = (status: string) => { const name = status.toLowerCase(); return Object.hasOwn(usual,name) ? usual[name] : status; };
/** What the row says about the work. Nothing before it was started. */
export function said(p: Progress | undefined) {
    if (!p) return "";
    const {steps} = p, reason = p.why && why[p.why] || (p.state === "ended" ? "완료 보고가 없습니다" : "");
    return [states[p.state].label,steps && `${steps.done}/${steps.all} 단계`,reason,p.text].filter(Boolean).join(" · ");
}

interface Act { label: string; blocked?: string; start?(again?: string): Promise<void>; open?(): void }
/** One issue: it leads to the page of the issue, and behind it stands the one thing to do next. */
export function issueRow({key,title,status,url,progress:p}: Issue & {progress?: Progress}, {label,blocked = "",start,open}: Act) {
    const actions = p && !p.over ? [button(p.state === "attention" ? "확인" : "열기",open,{kind:"quiet",data:{key:key + ":open"}})]
        : p ? [button("열기",open,{kind:"quiet",data:{key:key + ":open"}}),button("다시 시작",() => start?.(p.run),{kind:"quiet",blocked,data:{key:key + ":start"}})]
        : [button(label,() => start?.(),{blocked,data:{key:key + ":start"}})];
    return row({title,tip:title,stacked:true,detail:[key,p ? said(p) : statusText(status)].join(" · "),tone:p ? states[p.state].tone : "off",data:{issue:key},href:url,actions});
}

/** Issues of one search. Each starts the automation of the widget and shows how its work goes. */
export function mountIssues(body: HTMLElement, app: App, entry: WidgetEntry, catalog: Catalog): Content {
    const settings = (entry.settings ?? {}) as {connection?: unknown; query?: unknown; label?: unknown};
    const id = typeof entry.automationId === "string" ? entry.automationId : undefined, rule = catalog.automations.find(a => a.id === id);
    const label = typeof settings.label === "string" && settings.label.trim() || "개발 시작";
    const blocked = !id ? "이 목록의 설정에서 시작할 자동화를 고르세요." : !rule ? "이 컴퓨터에 없는 자동화입니다. 목록의 설정에서 다시 고르세요."
        : rule.enabled ? "" : "꺼져 있는 자동화입니다. 자동화 화면에서 켜세요.";
    const problem = h("div"), content = h("div",{class:"dash-content"}), foot = h("div",{class:"dash-further"}), reading = createReading(app);
    type Found = {setup: {text: string; action?: {label: string; run(): void}}} | Listed;
    let listed: Listed | undefined, now = new Map<string,Progress>();

    async function start(issue: Issue, again?: string) {
        if (!listed || !id) return;
        const {connection} = listed;
        if (again !== undefined && !await app.confirm({title:"다시 시작",text:issue.key + " 작업을 새로 시작합니다. 이전 세션과 변경은 그대로 둡니다.",action:"다시 시작"})) return;
        try {
            // Pressing again after a lost answer finds the same run, because the server knows what was started for the issue.
            const {value} = await following.during(() => app.change({about:issue.key,done:() => label + ": 시작했습니다.",
                run:send => send<{progress: Progress}>("boardStart",{connection,key:issue.key,automation:id,...(again === undefined ? {} : {again})})}));
            now.set(issue.key,value.progress);
            draw();
        } catch (error) { app.failed(error,{check:() => following.refresh()}); }
    }
    function open({session,run,task,why}: Progress) {
        if (run && (why === "failed" || why === "asks" || !session)) app.open("automation",{run,...(rule ? {automation:rule.id} : {})});
        else if (session) app.select(session);
        else if (task) app.open("tasks",{task});
    }
    function draw() {
        if (!listed) return;
        const focused = document.activeElement instanceof HTMLElement && content.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
        const top = body.scrollTop;
        content.replaceChildren(...(listed.issues.length ? listed.issues.map(i => {
            const progress = now.get(i.key);
            return issueRow({...i,progress},{label,blocked,start:again => start(i,again),open:() => { if (progress) open(progress); }});
        }) : [empty("조건에 맞는 이슈가 없습니다.")]),...(listed.more ? [h("p",{class:"ui-quiet dash-foot"},"처음 " + listed.issues.length + "개만 표시합니다.")] : []));
        body.scrollTop = top;
        if (focused) content.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
    }
    // Asking the service is slow and counted, so the progress is read by itself.
    reading.reader<string,Found>({of:() => "issues",place:problem,events:["integration.changed"],every:300000,
        async read(_all,signal) {
            const {connections,watches} = await trackers(app,signal), wanted = settings.connection, watch = watches.find(w => connections.some(c => c.id === w.connection));
            const at = wanted ? connections.find(c => c.id === wanted || c.name === wanted) : connections.find(c => c.id === watch?.connection) ?? connections[0];
            const connect = {label:"연동 설정 열기",run:() => app.open("integrations")};
            if (!at) return {setup:{text:wanted ? "‘" + String(wanted).slice(0,100) + "’ 연결이 이 컴퓨터에 없습니다. 연동 설정에서 연결하세요." : "연동 설정에서 이슈 서비스를 연결하세요.",action:connect}};
            const query = typeof settings.query === "string" && settings.query.trim() || (watches.find(w => w.connection === at.id)?.query ?? "");
            if (!query) return {setup:{text:"이 목록의 설정에서 이슈 조건을 입력하세요."}};
            return app.request<Listed>("boardIssues",{connection:at.id,query,...(entry.limit ? {limit:entry.limit} : {})},signal);
        },
        draw(found) {
            listed = found && "issues" in found ? found : undefined;
            now = new Map(listed?.issues.flatMap(i => i.progress ? [[i.key,i.progress] as const] : []));
            if (listed) draw();
            else content.replaceChildren(...(found && "setup" in found ? [empty(found.setup.text,found.setup.action ? {action:found.setup.action} : {})] : []));
            reading.moved();
        }});
    const following = reading.reader({of:() => listed?.issues.length ? {connection:listed.connection,keys:listed.issues.map(i => i.key)} : undefined,place:problem,waiting:"",
        events:["board.changed","automation.run","task.changed","session.*","agent.*","inbox.changed"],every:60000,
        read:(of,signal) => app.request<{progress: Record<string,Progress>}>("boardProgress",of,signal),
        draw(found) {
            if (!found) return;
            now = new Map(Object.entries(found.progress));
            draw();
        }});
    foot.append(button("목록 설정",async () => (await import("./form")).editBoard(app,entry),{kind:"quiet",icon:"edit"}));
    body.replaceChildren(problem,content,foot);
    const panel = reading.panel({dispose() { body.replaceChildren(); }});
    return {setVisible:panel.setVisible,dispose:panel.dispose,setScope() { /* the issues are the same in every project */ }};
}
