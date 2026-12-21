import { button, check, field, h, input, link, select } from "./dom";
import { describe, fieldsOf, isAdded, queryHelp, type Mapping, type Found, type Issue, type IssueRecord, type Linked, type MergeRequest, type State, type Watch } from "./model";
import type { Host, View } from "./panel";

type Draft = Omit<Watch,"id" | "status"> & {id?: string};
const shortName = (ref: string) => ref.replace(/^refs\/heads\//,"이 컴퓨터의 ").replace(/^refs\/tags\//,"태그 ");
const openly = (m: Mapping) => (m.solutions.length ? m.solutions : [m]).some(s => (s.environment ?? m.environment) === "local");
/** After these the server gave no result yet, or was not asked at all. */
const undecided: ReadonlySet<string | undefined> = new Set(["unconfirmed","offline","aborted"]);
const minutes = (seconds: number) => String(Math.round(seconds / 6) / 10);

export function issuesView(host: Host): View {
    const top = h("div"), form = h("div"), list = h("div"), others = h("div");
    const merges = new Map<string,HTMLElement>();
    let state: State | undefined, draft: Draft | undefined, saved = "", found: Found | undefined, searched: {connection: string; query: string} | undefined, turn = 0;
    const trackers = () => state!.connections.filter(c => c.tracks);
    const dirty = () => draft !== undefined && JSON.stringify(draft) !== saved;

    function choose(watch?: Watch) {
        const first = trackers()[0];
        if (!first) { draft = undefined; found = undefined; return; }
        const {status:_status,...rest} = watch ?? {connection:first.id,query:queryHelp(first.kind).initial,everySeconds:300,enabled:false,autoStart:false,status:undefined};
        draft = {...rest};
        saved = JSON.stringify(draft);
        found = undefined;
    }
    async function search(source?: HTMLButtonElement) {
        const {connection,query} = draft!, mine = ++turn;
        const answer = await host.act(() => host.request<Found>("integrationIssues",{connection,query}),source);
        // A later search, or another condition, owns the list now.
        if (!answer || mine !== turn || !host.alive()) return;
        found = answer;
        searched = {connection,query};
        drawList();
    }
    async function save(source: HTMLButtonElement) {
        const d = {...draft!};
        if (!(d.everySeconds >= 30 && d.everySeconds <= 86400)) return host.say("확인 간격은 0.5분에서 1440분 사이입니다.","error");
        await host.act(async () => {
            if (d.enabled && d.autoStart) {
                const {issues,complete} = await host.request<Found>("integrationIssues",{connection:d.connection,query:d.query});
                if (!await host.confirm({title:"자동 시작",text:"지금 조건에 맞는 이슈는 " + issues.length + (complete ? "" : "개 이상") + "입니다. 이 이슈와 앞으로 할당되는 이슈를 한 번에 " + state!.limit + "개까지 자동으로 시작합니다." + (openly(state!.mapping) ? " 이 컴퓨터에서 실행하는 이슈는 CCC가 격리하지 않습니다. 이슈를 쓴 사람의 내용으로 CLI가 내 파일과 로그인을 사용할 수 있습니다." : ""),action:"자동 시작 사용"})) return;
            }
            const next = await host.request<Watch>("integrationWatchSave",d);
            draft = {...d,id:next.id};
            saved = JSON.stringify(draft);
            await host.reload();
            drawForm();
            host.say("조건을 저장했습니다.");
        },source);
    }
    function drawForm() {
        if (!state || !draft) return form.replaceChildren(h("p",{},"연결된 이슈 서비스가 없습니다."),button("연결 추가",() => host.show("connections"),"ig-main"));
        const d = draft, kind = state.connections.find(c => c.id === d.connection)?.kind ?? "jira-cloud";
        const saveButton = button(d.id ? "조건 저장" : "새 조건 저장",() => void save(saveButton),"ig-main"), test = button("조회",() => void search(test));
        const query = h("textarea",{value:d.query,rows:2,spellcheck:false,oninput:() => { d.query = query.value; }});
        const status = state.watches.find(w => w.id === d.id)?.status;
        form.replaceChildren(h("div",{className:"ig-card"},
            h("div",{className:"ig-grid"},field("조건",select(d.id ?? "",[...state.watches.map((w): [string,string] => [w.id,(state!.connections.find(c => c.id === w.connection)?.name ?? "") + " · " + w.query.slice(0,60)]),["","새 조건"]],id => {
                choose(state!.watches.find(w => w.id === id) ?? undefined);
                if (!id) { d.id = undefined; }
                drawForm(); drawList();
                if (id) void search();
            })),field("연결",select(d.connection,trackers().map((c): [string,string] => [c.id,c.name]),id => {
                const before = queryHelp(kind).initial;
                d.connection = id;
                if (d.query === before) d.query = queryHelp(state!.connections.find(c => c.id === id)!.kind).initial;
                drawForm();
            }))),
            field(queryHelp(kind).label,query),
            h("div",{className:"ig-row"},check("새 이슈 감시",d.enabled,v => { d.enabled = v; if (!v) d.autoStart = false; drawForm(); }),
                d.enabled && check("찾은 이슈 자동 시작",d.autoStart,v => { d.autoStart = v; }),
                d.enabled && h("label",{className:"ig-check"},"확인 간격 (분)",input(minutes(d.everySeconds),v => { d.everySeconds = Math.round(Number(v) * 60); },{type:"number",min:"0.5",step:"0.5",ariaLabel:"확인 간격 (분)"}))),
            h("div",{className:"ig-row"},test,saveButton,d.id && button("조건 삭제",() => void host.act(async () => {
                await host.request("integrationWatchRemove",{id:d.id});
                draft = undefined;
                await host.reload();
            }),"ig-quiet")),
            status && h("p",{className:status.error ? "ig-bad" : ""},status.error ? "감시 오류: " + status.error + (status.nextAt ? " " + new Date(status.nextAt).toLocaleTimeString("ko-KR") + "에 다시 확인합니다." : "")
                : new Date(status.at).toLocaleTimeString("ko-KR") + " 확인 · 이슈 " + status.count + "개" + (status.complete ? "" : " 이상"))));
    }
    function drawTop() {
        const running = state!.records.filter(r => r.state === "starting" || r.main === "running").length, waiting = state!.records.filter(r => r.state === "waiting").length;
        let limit = state!.limit;
        const apply = button("적용",() => void host.act(async () => {
            if (!Number.isInteger(limit) || limit < 1 || limit > 50) return host.say("1에서 50 사이로 입력하세요.","error");
            await host.request("integrationLimitSave",{limit});
            await host.reload();
        },apply));
        const number = input(String(limit),v => { limit = Number(v); },{type:"number",min:"1",max:"50",ariaLabel:"동시에 개발할 이슈 수"});
        number.style.width = "70px";
        top.replaceChildren(h("div",{className:"ig-row"},h("b",{},"개발 중 " + running + " / " + state!.limit),waiting > 0 && h("span",{className:"ig-wait"},"대기 " + waiting),h("span",{},"동시에 개발할 이슈 수"),number,apply));
    }
    const start = (connection: string, key: string, source: HTMLButtonElement, copy?: "keep" | "new") => host.act(async () => {
        const record = await host.request<IssueRecord>("integrationIssueStart",{connection,key,...(copy ? {copy} : {})});
        await host.reload();
        if (record.state === "started" && record.plan && record.session) host.select(record.plan.project,record.session);
        else if (record.text) host.say(key + ": " + record.text,record.state === "failed" ? "error" : "info");
    },source);
    function actions(connection: string, key: string, r: IssueRecord | undefined, issue?: Issue) {
        const box = h("div",{className:"ig-actions"});
        const starter = (text: string, copy?: "keep" | "new") => { const b = button(text,() => void start(connection,key,b,copy),"ig-main"); return b; };
        const fields = fieldsOf(state!.mapping,connection);
        const settings = () => host.explain(issue?.fields[fields.solutionField] ?? [],issue?.fields[fields.cycleField] ?? []);
        if (r?.state === "started" && r.main !== "ended") box.append(button("세션 열기",() => host.select(r.plan!.project,r.session!),"ig-main"));
        else if (r?.state === "started") box.append(starter("새 세션 시작"));
        else if (r?.state === "starting") box.append(r.reason === "unconfirmed" ? starter("다시 확인") : "");
        else if (r?.state === "waiting" && r.reason === "copy") box.append(r.onlyNew ? starter("다시 확인") : starter("기존 작업으로 계속","keep"),starter("새 사본 만들기","new"));
        else if (r?.state === "waiting" && r.bases) box.append(...r.bases.choices.map(name => { const b = button(shortName(name) + " 사용",() => void decideBase(r,name,b),"ig-main"); return b; }),button("매핑 설정",settings));
        else if (r?.state === "waiting" && r.reason === "mapping" || !r && issue?.decision.state === "waiting") box.append(button("매핑 설정",settings,"ig-main"),starter(r ? "다시 확인" : "매핑 후 시작"));
        else if (r?.state === "waiting") box.append(starter("다시 확인"));
        else box.append(starter(r?.state === "failed" ? "다시 시작" : "시작"));
        if (r && (r.state === "waiting" || r.reason === "unconfirmed")) box.append(button("취소",() => void host.act(async () => {
            const now = await host.request<IssueRecord>("integrationIssueCancel",{id:r.id});
            await host.reload();
            if (now.state === "started") host.say(key + "의 세션이 이미 열려 있어 취소하지 않고 이슈에 연결했습니다.");
        }),"ig-quiet"));
        if (r?.checkouts?.length && r.state !== "starting") box.append(button("병합 요청",() => void links(r,issue)));
        return box;
    }
    /** The mapping stays the only place that names a base, so the choice is saved there. */
    const decideBase = (r: IssueRecord, name: string, source: HTMLButtonElement) => host.act(async () => {
        const mapping = JSON.parse(JSON.stringify(state!.mapping)) as Mapping;
        const rules = mapping.solutions.find(s => s.id === r.plan?.solution)?.repositories.flatMap(x => x.mode === "fork" ? x.bases : []).filter(b => b.branch === r.bases!.base) ?? [];
        if (!rules.length) return host.say("매핑이 바뀌었습니다. 매핑 설정에서 확인하세요.","error");
        for (const rule of rules) rule.branch = name;
        await host.request("integrationMappingSave",{mapping,revision:state!.revision});
        await host.reload();
        host.say("매핑의 기준 브랜치를 " + shortName(name) + "(으)로 바꿨습니다. 기다리던 이슈를 다시 확인합니다.");
    },source);
    async function links(r: IssueRecord, issue?: Issue) {
        if (merges.has(r.id)) { merges.delete(r.id); return drawList(); }
        const box = h("div",{className:"ig-wide"},"확인하는 중");
        merges.set(r.id,box);
        drawList();
        const answer = await host.act(() => host.request<{repositories: Linked[]}>("integrationMergeRequests",{id:r.id}));
        if (!host.alive()) return;
        if (!answer) { merges.delete(r.id); return drawList(); }
        box.replaceChildren(...answer.repositories.map(l => linked(r,l,issue)));
    }
    function linked(r: IssueRecord, l: Linked, issue?: Issue) {
        const short = !l.kind || isAdded(l.kind) ? "" : l.kind === "gitlab" ? "MR !" : "PR #", names = {open:"열림",merged:"병합됨",closed:"닫힘"};
        const show = (m: MergeRequest) => h("div",{},link(short + m.id,m.url)," " + names[m.state] + " · " + m.source + " → " + m.target);
        const box = h("div",{className:"ig-card"},h("b",{},l.repository ?? "저장소"),l.note && h("p",{},l.note),...(l.requests ?? []).map(show));
        if (!l.requests || l.requests.some(m => m.state === "open")) return box;
        // One ID for one intent: sent again after a lost answer, it finds the first result. Another target is another intent.
        const ids = new Map<string,string>();
        let title = (r.key + " " + (issue?.title ?? r.title ?? "")).trim().slice(0,255), target = l.target ?? "", body = "";
        const text = h("textarea",{rows:3,oninput:() => { body = text.value; }});
        const make = button(l.kind === "gitlab" ? "MR 만들기" : l.kind === "github" ? "PR 만들기" : "병합 요청 만들기",() => void host.act(async () => {
            if (!title.trim() || !target.trim()) return host.say("제목과 대상 브랜치를 입력하세요.","error");
            const to = target.trim(), requestId = ids.get(to) ?? crypto.randomUUID();
            ids.set(to,requestId);
            try { box.append(show(await host.request<MergeRequest>("integrationMergeCreate",{id:r.id,checkout:l.checkout,connection:l.connection,repository:l.repository,source:l.source,target:to,title,body,requestId}))); details.remove(); }
            catch (error) { if (!undecided.has((error as {code?: string}).code)) ids.delete(to); throw error; }
        },make),"ig-main");
        const details = h("details",{},h("summary",{},"새로 만들기 (" + l.source + ")"),h("p",{},"작업 브랜치를 먼저 push하세요."),
            field("제목",input(title,v => { title = v; })),field("대상 브랜치",input(target,v => { target = v; })),field("설명",text),h("div",{className:"ig-row"},make));
        box.append(details);
        return box;
    }
    /** Where the work of an issue is. The main session opens in the first folder. */
    function place(r: IssueRecord, c: NonNullable<IssueRecord["checkouts"]>[number]) {
        const path = host.projects().find(p => p.id === r.plan?.project)?.checkouts?.find(x => x.id === c.checkout)?.path;
        const shared = r.plan?.repositories.find(x => x.repository === c.repository)?.mode === "shared";
        return h("small",{className:"ig-wide",title:path ?? ""},(path?.split(/[\\/]/).pop() ?? "연결이 해제된 폴더") + (shared ? " (연결된 폴더)" : "") + (c.branch ? " · " + c.branch : "") + (c.base ? " → " + c.base : ""));
    }
    function row(connection: string, key: string, r: IssueRecord | undefined, issue?: Issue) {
        const status = r && describe(r), decision = issue?.decision;
        const note = r?.text ?? (!r && decision ? (decision.state === "waiting" ? "시작하면 대기합니다. " : "") + decision.explanation.at(-1) : undefined);
        return h("div",{className:"ig-item"},h("div",{className:"ig-title"},issue?.url || r?.url ? link(key,issue?.url || r!.url!) : h("b",{},key),(issue?.title ?? r?.title) ? " " + (issue?.title ?? r?.title) : "",issue && h("small",{},issue.status),status && h("small",{className:status.tone},status.text)),
            actions(connection,key,r,issue),note && h("p",{className:"ig-wide"},note),...(r?.checkouts ?? []).map(c => place(r!,c)),r && merges.get(r.id));
    }
    function drawList() {
        if (!state) return;
        const records = new Map(state.records.map(r => [r.id,r])), shown = new Set<string>();
        list.replaceChildren(...found ? [h("h3",{},"이슈 " + found.issues.length + (found.complete ? "" : "개 이상")),...found.issues.map(i => { shown.add(i.id); return row(searched!.connection,i.key,records.get(i.id),i); }),
            ...(found.issues.length ? [] : [h("p",{},"조건에 맞는 이슈가 없습니다.")])] : []);
        const rest = state.records.filter(r => !shown.has(r.id) && r.state !== "dismissed" && r.state !== "left").sort((a,b) => b.at - a.at).slice(0,100);
        others.replaceChildren(...rest.length ? [h("h3",{},found ? "시작했거나 대기 중인 다른 이슈" : "시작했거나 대기 중인 이슈"),...rest.map(r => row(r.connection,r.key,r))] : []);
    }
    return {
        element:h("section",{},top,form,list,others),dirty,
        update(next) {
            const before = state;
            state = next;
            const gone = draft && !next.connections.some(c => c.id === draft!.connection);
            const fresh = !before || !draft || gone;
            if (fresh) choose(next.watches[0]);
            // Do not take a half-typed query or number away.
            if (fresh || !dirty() && !form.contains(document.activeElement)) drawForm();
            if (!before || !top.contains(document.activeElement) || before.limit !== next.limit) drawTop();
            drawList();
            if (fresh && draft && next.connections.find(c => c.id === draft!.connection)?.token) void search();
        },
    };
}
