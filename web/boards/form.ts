import { addWidget, freeId, updateWidget, type DashboardDocument, type WidgetEntry } from "../../src/dashboard/domain/index.js";
import { RequestError, type App, type Send } from "../app/contract";
import { failure } from "../app/failure";
import type { Catalog } from "../dashboard/widgets";
import { queryHelp, trackers, type Tracker } from "../integrations/model";
import { details, field, form, h, select, setOptions, textarea } from "../ui";
import { firstPrompt, runtimeNames, startRule } from "./rule";

interface Listing { items: {id: string; revision: number; builtin: boolean; doc: DashboardDocument}[]; selected: string }
interface Offers { connections: Tracker[]; automations: Catalog["automations"]; projects: Catalog["projects"] }
/** Choices that make an automation of their own. The others are automations of the user. */
const newWork = "new:";

/** Changes the dashboard that 홈 shows. The standard one only repeats what 홈 shows anyway, so the first list gets a new one. */
async function save(app: App, send: Send, change: (doc: DashboardDocument) => DashboardDocument) {
    for (let left = 3;; left--) {
        const {items,selected} = await app.request<Listing>("dashboardList",{kind:"dashboard"}), chosen = items.find(i => i.id === selected);
        const own = chosen && !chosen.builtin ? chosen : undefined;
        const from: DashboardDocument = own?.doc ?? {schemaVersion:1,id:freeId("home",items.map(i => i.id)),title:"내 홈",columns:12,widgets:[]};
        const doc = change(from), of = {kind:"dashboard",id:doc.id};
        try {
            await send("dashboardSave",{...of,base:own?.revision ?? 0,doc});
            if (!own) await send("dashboardSelect",of);
            return;
        } catch (error) {
            // Somebody else changed it. The list is put into what they left.
            if (!(error instanceof RequestError) || error.code !== "changed" || !left) throw error;
        }
    }
}

async function offers(app: App): Promise<Offers> {
    const [{connections},{automations,projects}] = await Promise.all([trackers(app),app.request<Catalog>("dashboardCatalog")]);
    return {connections,automations,projects};
}
/** Asks for a new list of issues, or changes the one of `entry`. */
export async function editBoard(app: App, entry?: WidgetEntry): Promise<void> {
    let found: Offers;
    try { found = await offers(app); } catch (error) { return app.failed(error,{again:() => editBoard(app,entry)}); }
    const {connections,automations,projects} = found;
    if (!connections.length) {
        const go = await app.confirm({title:"이슈 서비스 연결",text:"Jira, GitHub, GitLab 중 하나를 먼저 연결해야 이슈를 볼 수 있습니다.",action:"연동 설정 열기"});
        return go ? app.open("integrations") : undefined;
    }
    const settings = {...entry?.settings as {connection?: string; query?: string} | undefined};
    const used = connections.find(c => c.id === settings.connection || c.name === settings.connection), first = used ?? connections[0];
    let connection = first, own = "";
    const mine = () => queryHelp(connection.kind).initial;
    own = settings.query ?? "";

    const query = textarea({rows:2,max:5000,code:true,value:own,oninput(value) { own = value; asked.error(); }}), asked = field("조건",query);
    const which = select([],{value:"mine",onchange:drawIssues});
    function drawIssues() {
        const known = mine();
        setOptions(which,[...(known ? [{value:"mine",label:"내게 배정된 이슈"}] : []),{value:"own",label:"직접 쓴 조건"}],which.value);
        asked.root.hidden = which.value !== "own";
        asked.root.querySelector("label")!.textContent = queryHelp(connection.kind).label;
        if (which.value === "own" && !own) query.value = own = known;
    }
    const service = select(connections.map(c => ({value:c.id,label:c.name})),{value:first.id,onchange(id) { connection = connections.find(c => c.id === id)!; own = ""; drawIssues(); }});
    const prompt = textarea({rows:7,max:8000,value:firstPrompt,oninput:() => wanted.error()}), wanted = field("첫 메시지",prompt,{hint:"{{issue.key}}처럼 쓴 자리에 이슈의 값이 들어갑니다."});
    const project = select(projects.map(p => ({value:p.id,label:p.name})));
    const chosen = typeof entry?.automationId === "string" ? entry.automationId : newWork + "claude";
    const action = select([...Object.entries(runtimeNames).map(([id,name]) => ({value:newWork + id,label:name + "로 개발 시작"})),...automations.map(a => ({value:a.id,label:"자동화: " + a.title,...(a.enabled ? {} : {blocked:"꺼짐"})}))],
        {value:chosen,missing:"이 컴퓨터에 없음",onchange:drawAction});
    const makes = () => action.value.startsWith(newWork);
    const place = h("div",{class:"ui-stack"},projects.length === 1 ? undefined : field("프로젝트",project).root,
        h("p",{class:"ui-quiet"},"이슈마다 새 작업 사본에서 시작합니다. 실행 환경이 ‘이 컴퓨터’인 프로젝트에서는 에이전트가 내 권한으로 실행됩니다."),
        details("에이전트에게 보낼 말",[wanted.root]));
    function drawAction() { place.hidden = !makes(); }
    which.value = "";
    setOptions(which,[{value:"mine",label:""},{value:"own",label:""}],!own || own === mine() ? "mine" : "own");
    drawIssues();
    drawAction();

    /** The same content asks for the same automation, so trying again after a lost answer makes no second one. */
    let request = {of:"",id:""};
    async function made(send: Send) {
        const at = projects.find(p => p.id === project.value)!, [{effective},{repositories}] = await Promise.all([
            app.request<{effective: {environment: string}}>("environmentList",{project:at.id}),app.request<{repositories: {id: string}[]}>("repositoryList",{project:at.id})]);
        const rule = startRule({project:at,runtime:action.value.slice(newWork.length) as "claude" | "codex",environment:effective.environment,prompt:prompt.value.trim()},repositories.map(r => r.id)), of = JSON.stringify(rule);
        if (request.of !== of) request = {of,id:crypto.randomUUID()};
        let now = await send<{id: string; revision: number; active?: number; problems: {message: string; warning?: boolean}[]; unread: {hash: string}[]}>("automationCreate",{requestId:request.id,...rule});
        const wrong = now.problems.find(p => !p.warning);
        if (wrong) throw new RequestError("invalid",wrong.message,undefined,{kind:"input"});
        // The user has seen the text that is sent and pressed the button for it.
        if (now.unread.length) now = await send("automationReview",{rule:now.id,hashes:now.unread.map(u => u.hash)});
        if (now.active === undefined) await send("automationActivate",{rule:now.id,revision:now.revision});
        return now.id;
    }
    const heading = entry ? "이슈 목록 설정" : "이슈 목록 만들기", noProject = !projects.length;
    await form({title:heading,action:entry ? "저장" : "만들기",body:[
        ...(connections.length > 1 || settings.connection && !used ? [field("서비스",service).root] : []),
        field("보여 줄 이슈",which).root,asked.root,field("‘개발 시작’을 누르면",action).root,place],
        prepare() {
            const text = which.value === "own" ? own.trim() : mine();
            if (!text) { asked.error("이슈를 찾을 조건을 입력하세요."); query.focus(); throw silent; }
            if (makes() && noProject) throw new RequestError("invalid","먼저 왼쪽에서 프로젝트를 만드세요.",undefined,{kind:"input"});
            if (makes() && !prompt.value.trim()) { wanted.error("에이전트에게 보낼 말을 입력하세요."); throw silent; }
        },
        async submit() {
            await app.change({about:"이슈 목록",done:() => entry ? "저장했습니다." : "홈에 이슈 목록을 추가했습니다.",async run(send) {
                const automationId = makes() ? await made(send) : action.value;
                const change = {automationId,settings:{...entry?.settings as object | undefined,connection:connection.name,query:which.value === "own" ? own.trim() : mine()}};
                await save(app,send,doc => {
                    if (entry && doc.widgets.some(w => w.id === entry.id)) return updateWidget(doc,entry.id,change);
                    const next = addWidget(doc,"ccc.issues",[Math.min(12,doc.columns),5]);
                    return updateWidget(next,next.widgets.at(-1)!.id,{...change,title:"이슈"});
                });
            }});
        },
        failed:error => error === silent ? undefined : failure(app,error)});
}
/** The field itself says what is wrong. */
const silent = new Error("The field says it.");
