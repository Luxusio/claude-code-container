import { addWidget, updateWidget, type WidgetEntry } from "../../src/dashboard/domain/index.js";
import { RequestError, type App, type Send } from "../app/contract";
import { failure } from "../app/failure";
import type { Catalog } from "../dashboard/widgets";
import { homes } from "../home/homes";
import { settingsOf } from "../home/order";
import { queryHelp, trackers, type Tracker } from "../integrations/model";
import { checkbox, details, field, form, h, select, setOptions, textarea } from "../ui";
import { connectionOf } from "./source";
import { createRuleMaker } from "./making";
import { firstPrompt, runtimeNames, startRule } from "./rule";

interface Offers { connections: Tracker[]; automations: Catalog["automations"]; projects: Catalog["projects"] }
/** Choices that make an automation of their own. The others are automations of the user. */
const newWork = "new:";

async function offers(app: App, signal?: AbortSignal): Promise<Offers> {
    const [{connections},{automations},{projects}] = await Promise.all([trackers(app,signal),app.request<Catalog>("dashboardCatalog",{},signal),app.request("projectList",{},signal)]);
    // The folder of a session without a project is no place for an issue.
    return {connections,automations,projects:projects.filter(p => !p.loose)};
}
/** Asks for a new list of issues, or changes the one of `entry`. `home`: where that stands or shall stand, whatever the page shows when it is saved. */
export async function editBoard(app: App, entry?: WidgetEntry, home = homes().current()?.id, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    let found: Offers;
    try { found = await offers(app,signal); } catch (error) { if (!signal?.aborted) app.failed(error,{again:() => editBoard(app,entry,home,signal)}); return; }
    if (signal?.aborted) return;
    const {connections,automations,projects} = found;
    if (!connections.length) {
        const go = await app.confirm({title:"이슈 서비스 연결",text:"Jira, GitHub, GitLab 중 하나를 먼저 연결해야 이슈를 볼 수 있습니다.",action:"연동 설정 열기",signal});
        return go && !signal?.aborted ? app.open("integrations") : undefined;
    }
    const settings = {...entry?.settings as {connection?: string; connectionName?: string; query?: string} | undefined};
    const used = connectionOf(connections,settings), first = used ?? connections[0];
    let connection = first, own = "";
    const mine = () => queryHelp(connection.kind).initial;
    own = settings.query ?? "";

    const query = textarea({rows:2,max:5000,code:true,value:own,oninput(value) {
        own = value;
        asked.error();
        if (which.value !== "own" && value.trim() && value !== mine()) {
            which.value = "own";
            drawIssues();
        }
    }}), asked = field("조건",query);
    const which = select([],{value:"mine",onchange:drawIssues});
    function drawIssues() {
        const known = mine();
        setOptions(which,[...(known ? [{value:"mine",label:"내게 배정된 이슈"}] : []),{value:"own",label:"직접 쓴 조건"}],which.value);
        asked.root.hidden = which.value !== "own";
        asked.root.querySelector("label")!.textContent = queryHelp(connection.kind).label;
        asked.error();
        if (which.value === "own" && !own) query.value = own = known;
    }
    const service = select(connections.map(c => ({value:c.id,label:c.name})),{value:first.id,onchange(id) { connection = connections.find(c => c.id === id)!; own = ""; drawIssues(); }});
    const prompt = textarea({rows:7,max:8000,value:firstPrompt,oninput:() => wanted.error()}), wanted = field("첫 메시지",prompt,{hint:"{{issue.key}}처럼 쓴 자리에 이슈의 값이 들어갑니다."});
    const saying = details("에이전트에게 보낼 말",[wanted.root]);
    const project = select(projects.map(p => ({value:p.id,label:p.name})));
    const chosen = typeof entry?.automationId === "string" ? entry.automationId : newWork + "claude";
    const action = select([...Object.entries(runtimeNames).map(([id,name]) => ({value:newWork + id,label:name + "로 개발 시작"})),...automations.map(a => ({value:a.id,label:"자동화: " + a.title,...(a.enabled ? {} : {blocked:"꺼짐"})}))],
        {value:chosen,missing:"이 컴퓨터에 없음",onchange:drawAction});
    const makes = () => action.value.startsWith(newWork);
    const place = h("div",{class:"ui-stack"},projects.length === 1 ? undefined : field("프로젝트",project).root,
        h("p",{class:"ui-quiet"},"이슈마다 새 작업 사본에서 시작합니다. 실행 환경이 ‘이 컴퓨터’인 프로젝트에서는 에이전트가 내 권한으로 실행됩니다."),
        saying);
    function drawAction() { place.hidden = !makes(); }
    which.value = "";
    setOptions(which,[{value:"mine",label:""},{value:"own",label:""}],!own || own === mine() ? "mine" : "own");
    drawIssues();
    drawAction();

    const making = createRuleMaker();
    async function made(send: Send) {
        const at = projects.find(p => p.id === project.value)!, [{effective},{repositories}] = await Promise.all([
            app.request("environmentList",{project:at.id},signal),app.request<{repositories: {id: string}[]}>("repositoryList",{project:at.id},signal)]);
        const rule = startRule({project:at,runtime:action.value.slice(newWork.length) as "claude" | "codex",environment:effective.environment,prompt:prompt.value.trim()},repositories.map(r => r.id));
        return making.make(send,rule);
    }
    const heading = entry ? "이슈 목록 설정" : "이슈 목록 만들기", noProject = !projects.length;
    const widgetId = entry?.id ?? "issues-" + Array.from(crypto.getRandomValues(new Uint32Array(2)),n => n.toString(36)).join("");
    const saved = await form({title:heading,about:[home,entry?.id].join(" "),action:entry ? "저장" : "만들기",signal,body:[
        ...(connections.length > 1 || settings.connection && !used ? [field("서비스",service).root] : []),
        field("보여 줄 이슈",which).root,asked.root,field("‘개발 시작’을 누르면",action).root,place],
        prepare() {
            const text = which.value === "own" ? own.trim() : mine();
            if (!text) { asked.error("이슈를 찾을 조건을 입력하세요."); query.focus(); throw silent; }
            if (makes() && noProject) throw new RequestError("invalid","먼저 왼쪽에서 프로젝트를 만드세요.",undefined,{kind:"input"});
            if (makes() && !prompt.value.trim()) { saying.open = true; wanted.error("에이전트에게 보낼 말을 입력하세요."); prompt.focus(); throw silent; }
        },
        async submit() {
            await app.change({about:"이슈 목록",done:() => entry ? "저장했습니다." : "홈에 이슈 목록을 추가했습니다.",async run(send) {
                const automationId = makes() ? await made(send) : action.value;
                const change = {automationId,settings:{...entry?.settings as object | undefined,connection:connection.id,connectionName:connection.name,query:which.value === "own" ? own.trim() : mine()}};
                await making.use(automationId,() => homes().save(send,doc => {
                    if (doc.widgets.some(w => w.id === widgetId)) return updateWidget(doc,widgetId,change);
                    if (entry) throw new RequestError("not-found","이 위젯은 그 사이 삭제되었습니다.",undefined,{kind:"state"});
                    const next = addWidget(doc,"ccc.issues",[Math.min(12,doc.columns),5],widgetId);
                    const id = next.widgets.at(-1)!.id, made = updateWidget(next,id,{...change,title:"이슈"});
                    // The user works through the first one, so it comes first. Another one comes last.
                    return doc.widgets.some(w => w.type === "ccc.issues") ? made : {...made,home:{...doc.home as object | undefined,main:"widget:" + id}};
                },home));
            }});
        },
        failed:error => error === silent ? undefined : failure(app,error)});
    if (making.left()) await app.change({about:"이슈 목록",done:() => undefined,run:send => making.drop(send)});
}
/** The field itself says what is wrong. */
const silent = new Error("The field says it.");
