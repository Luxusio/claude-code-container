import { createIntents } from "../app/change";
import { arrange, keepPut } from "../app/dom";
import { statusText } from "../boards/words";
import { badge, button, details, empty, field, h, input, lateDrawing, restFocus, select, setButton, textarea, toggle } from "../ui";
import { pressing } from "../ui/organisms/late";
import { describe, fieldsOf, isAdded, queryHelp, withValue, type Elsewhere, type Found, type Issue, type IssueRecord, type Linked, type Mapping, type MergeRequest,
    type State, type Watch } from "./model";
import { drawAround, keyed, resting } from "./focus";
import type { Host, View } from "./panel";

type Draft = Omit<Watch,"id" | "status"> & {id?: string};
type Copy = "keep" | "new";
/** It goes on here, or an automation waits here for it. */
const holds = (r: IssueRecord | undefined) => r?.state === "starting" || r?.state === "waiting" && r.origin === "auto" && !r.watch || r?.state === "started" && r.main !== "ended";
const already = "홈에서 시작한 작업이 진행 중입니다.";
const requestStates = {open:"열림",merged:"병합됨",closed:"닫힘"};
const shortName = (ref: string) => ref.replace(/^refs\/heads\//,"이 컴퓨터의 ").replace(/^refs\/tags\//,"태그 ");
const openly = (m: Mapping) => (m.solutions.length ? m.solutions : [m]).some(s => (s.environment ?? m.environment) === "local");
const usualSeconds = 300, inRange = (seconds: number) => seconds >= 30 && seconds <= 86400;
const minutes = (seconds: number) => String(Math.round(seconds / 6) / 10);
const contentOf = ({connection,query,everySeconds,enabled,autoStart}: Draft) => JSON.stringify([connection,query,everySeconds,enabled,autoStart]);
const clock = (at: number) => new Date(at).toLocaleTimeString("ko-KR");
/** Addresses come from issues, which strangers can write. */
function link(text: string, address: string) {
    let safe = false;
    try { safe = ["https:","http:"].includes(new URL(address).protocol); } catch { /* shown as text */ }
    return safe ? h("a",{href:address,target:"_blank",rel:"noopener noreferrer"},text) : h("span",{},text);
}

export function issuesView(host: Host): View {
    const top = resting("top",h("div")), form = resting("form",h("div")), list = h("div"), others = h("div"), element = h("section",{},top,form,list,others);
    const topProblem = h("div",{class:"ig-problem"}), problem = h("div",{class:"ig-problem"});
    const merges = new Map<string,HTMLElement>();
    /** Of one issue each. They outlive the lines, which are drawn again with every change. */
    const problems = new Map<string,HTMLElement>(), busy = new Set<string>();
    /** How an issue stood when its last action was chosen. */
    const pressed = new Map<string,string>(), migrated = new Map<string,string>();
    let state: State | undefined, draft: Draft | undefined, saved = "";
    let found: Found | undefined, searched: {connection: string; query: string} | undefined, turn = 0, searchFailed = false, limitText: string | undefined, limitBad = false, limitSaving = 0;
    let everyBad = false, everyInput: HTMLInputElement | undefined, everyDraft: Draft | undefined, everyError: string | undefined;
    const clearEvery = () => { everyBad = false; everyInput = undefined; everyDraft = undefined; everyError = undefined; };
    const trackers = () => state!.connections.filter(c => c.tracks);
    const dirty = () => draft !== undefined && (JSON.stringify(draft) !== saved || everyBad);

    /** Tells the button of one draft from that of the next, also before it has an id. */
    let drafts = 0;
    function choose(watch?: Watch) {
        drafts++;
        turn++;
        problem.replaceChildren();
        clearEvery();
        const first = trackers()[0];
        found = undefined;
        searched = undefined;
        searchFailed = false;
        if (!first) { draft = undefined; return; }
        const {status:_status,...rest} = watch
            ?? {connection:first.id,query:queryHelp(first.kind).initial,everySeconds:usualSeconds,enabled:false,autoStart:false,status:undefined};
        draft = {...rest};
        saved = JSON.stringify(draft);
    }
    async function search() {
        if (!draft) return;
        const {connection,query} = draft, mine = ++turn;
        searchFailed = false;
        const answer = await host.act(() => host.request<Found>("integrationIssues",{connection,query}),{place:problem,again:search,current:() => mine === turn});
        // A later search, or another condition, owns the list now.
        if (mine !== turn || !host.alive()) return;
        if (!answer) { searchFailed = true; return; }
        found = answer;
        searched = {connection,query};
        drawList();
    }
    const stillHere = (own: Draft) => host.alive() && host.visible?.() !== false && !element.hidden && draft === own;
    async function agreed(d: Draft, own: Draft) {
        const {issues,complete} = await host.request<Found>("integrationIssues",{connection:d.connection,query:d.query});
        if (!stillHere(own)) return false;
        const text = "지금 조건에 맞는 이슈는 " + issues.length + (complete ? "개" : "개 이상") + "입니다. 이 이슈와 앞으로 할당되는 이슈를 한 번에 "
            + state!.limit + "개까지 자동으로 시작합니다."
            + (openly(state!.mapping) ? " 이 컴퓨터에서 실행하는 이슈는 CCC가 격리하지 않습니다. 이슈를 쓴 사람의 내용으로 AI 도구가 내 파일과 로그인을 사용할 수 있습니다." : "");
        return await host.confirm({title:"자동 시작",text,action:"자동 시작 사용"}) && stillHere(own);
    }
    /** `d` is what was there when the user pressed. They may go on with `own` meanwhile, or turn to another condition. */
    async function save(d: Draft, own: Draft) {
        if (d.enabled && d.autoStart && (!await agreed(d,own) || !host.alive())) return;
        const next = await host.carryOut("이슈 조건","조건을 저장했습니다.",send => send<Watch>("integrationWatchSave",d));
        const isShown = draft === own;
        if (isShown) {
            own.id = next.id;
            saved = JSON.stringify({...d,id:next.id});
            if (!everyBad) clearEvery();
        }
        await host.reload();
        if (isShown && draft === own && !dirty()) drawLater();
    }
    const usable = (of: State | undefined) => {
        const c = of?.connections.find(c => c.id === draft?.connection);
        return !!c?.token && c.tracks;
    };
    async function removeWatch(id: string) {
        const text = "이 조건으로 더 이상 이슈를 찾지 않습니다. 시작한 세션은 유지합니다.";
        if (!await host.confirm({title:"조건 삭제",text,action:"삭제",danger:true}) || !host.alive()) return;
        await host.carryOut("이슈 조건","조건을 지웠습니다.",send => send("integrationWatchRemove",{id}));
        if (state) state = {...state,watches:state.watches.filter(w => w.id !== id)};
        if (draft?.id === id) {
            choose(state?.watches[0]);
            if (host.alive()) {
                drawForm();
                drawList();
                if (draft?.id && usable(state)) void search();
            }
        }
        await host.reload();
    }
    function watchStatus({error,nextAt,at,count,complete}: NonNullable<Watch["status"]>) {
        if (!error) return h("p",{class:"ui-quiet"},clock(at) + " 확인 · 이슈 " + count + "개" + (complete ? "" : " 이상"));
        return h("p",{},badge("감시 오류","bad")," " + error + (nextAt ? " " + clock(nextAt) + "에 다시 확인합니다." : ""));
    }
    const {now:drawForm,late:drawLater} = lateDrawing(form,() => drawAround(form,makeForm));
    function makeForm() {
        if (everyDraft !== undefined && draft !== everyDraft) clearEvery();
        if (!state || !draft)
            return form.replaceChildren(empty("연결된 이슈 서비스가 없습니다.",{action:{label:"연결 추가",run:() => host.show("connections")}}));
        const d = draft, {connections,watches} = state;
        const kindOf = (id: string) => connections.find(c => c.id === id)?.kind ?? "jira-cloud", help = queryHelp(kindOf(d.connection));
        const nameOf = (w: Watch) => (connections.find(c => c.id === w.connection)?.name ?? "") + " · " + w.query.slice(0,60);
        const conditions = [...watches.map(w => ({value:w.id,label:nameOf(w)})),{value:"",label:"새 조건"}];
        const condition = select(withValue(conditions,d.id ?? ""),{value:d.id ?? "",async onchange(id) {
            if (dirty() && (!await host.confirm({title:"저장하지 않은 변경",text:"고친 조건을 저장하지 않았습니다. 변경을 버리고 다른 조건을 볼까요?",action:"버리기",danger:true}) || !host.alive())) return host.alive() ? drawForm() : undefined;
            choose(state!.watches.find(w => w.id === id));
            drawForm();
            drawList();
            if (draft?.id && usable(state)) void search();
        }});
        const connection = select(withValue(trackers().map(c => ({value:c.id,label:c.name})),d.connection),{value:d.connection,onchange(id) {
            d.connection = id;
            if (d.query === help.initial) d.query = queryHelp(kindOf(id)).initial;
            drawForm();
        }});
        const query = textarea({value:d.query,rows:2,max:4000,code:true,oninput(value) { d.query = value; }});
        const everyRange = "0.5분에서 1440분 사이로 입력하세요.";
        const reuse = everyBad && everyDraft === d ? everyInput : undefined;
        const number = reuse ?? input({type:"number",value:minutes(d.everySeconds)});
        number.step = "0.5";
        const every = field("확인 간격 (분)",keyed("watch-every",number),{error:everyError});
        number.oninput = () => {
            const raw = number.value.trim(), seconds = raw === "" ? 0 : Math.round(Number(raw) * 60);
            const bad = !!number.validity?.badInput || !Number.isFinite(seconds);
            everyBad = bad;
            everyError = undefined;
            if (bad) { everyInput = number; everyDraft = d; }
            else {
                everyInput = undefined;
                everyDraft = undefined;
                d.everySeconds = seconds;
            }
            every.error();
        };
        function checkAndSave() {
            const raw = number.value.trim(), seconds = raw === "" ? 0 : Math.round(Number(raw) * 60);
            const bad = everyBad || !!number.validity?.badInput || !Number.isFinite(seconds);
            if (bad) { everyBad = true; everyInput = number; everyDraft = d; }
            if (!bad && (!d.enabled || inRange(d.everySeconds))) return host.act(() => save({...d},d),{place:problem,about:() => draft});
            everyError = everyRange;
            every.error(everyRange);
            number.focus();
        }
        const {status} = watches.find(w => w.id === d.id) ?? {};
        form.replaceChildren(h("div",{class:"ig-card"},
            h("div",{class:"ig-grid"},field("조건",keyed("watch",condition)).root,field("연결",keyed("watch-connection",connection)).root),
            field(help.label,query).root,
            h("div",{class:"ig-row"},keyed("watch-on",toggle("새 이슈 감시",{checked:d.enabled,onchange(on) { 
                d.enabled = on;
                if (!on) {
                    d.autoStart = false;
                    // Its field goes, so nobody could correct it.
                    if (everyBad || !inRange(d.everySeconds)) d.everySeconds = watches.find(w => w.id === d.id)?.everySeconds ?? usualSeconds;
                    clearEvery();
                }
                drawForm();
            }})),
                d.enabled && keyed("watch-start",toggle("찾은 이슈 자동 시작",{checked:d.autoStart,onchange(on) { d.autoStart = on; }}))),
            d.enabled && h("div",{class:"ig-row"},every.root),
            h("div",{class:"ig-row"},button(d.id ? "조건 저장" : "새 조건 저장",checkAndSave,{kind:"main",data:{key:"save-watch:" + drafts}}),button("조회",search,{data:{key:"search:" + drafts}}),
                d.id && h("div",{class:"ig-apart"},button("조건 삭제",() => host.act(() => removeWatch(d.id!),{place:problem,about:() => draft}),{kind:"quiet",data:{key:"remove-watch:" + d.id}}))),
            problem,status && watchStatus(status)));
    }
    const topSummary = h("div",{class:"ig-row"});
    const limitNumber = input({type:"number",value:"",oninput(value) {
        limitBad = !!limitNumber.validity?.badInput;
        limitText = !limitBad && !limitSaving && value === String(state?.limit ?? "") ? undefined : value;
        limitField.error();
    }});
    const limitField = field("동시에 개발할 이슈 수",limitNumber);
    async function saveLimit(sent: string, limit: number) {
        limitSaving++;
        try {
            await host.carryOut("동시에 개발할 이슈 수","적용했습니다.",send => send("integrationLimitSave",{limit}));
            if (limitText === sent && !limitBad) limitText = undefined;
            await host.reload();
        } finally {
            limitSaving--;
        }
    }
    function applyLimit() {
        const bad = limitBad || !!limitNumber.validity?.badInput;
        const sent = limitText ?? String(state!.limit), limit = Number(sent);
        if (!bad && sent.trim() !== "" && Number.isInteger(limit) && limit >= 1 && limit <= 50) return host.act(() => saveLimit(sent,limit),{place:topProblem});
        limitField.error("1에서 50 사이로 입력하세요.");
        limitNumber.focus();
    }
    top.replaceChildren(topSummary,h("div",{class:"ig-row ig-limit"},limitField.root,button("적용",applyLimit,{data:{key:"apply-limit"}})),topProblem);
    const {now:drawTop,late:drawTopLater} = lateDrawing(top,() => makeTop());
    function makeTop() {
        const count = (is: (r: IssueRecord) => boolean) => state!.records.filter(is).length;
        const running = count(r => r.state === "starting" || r.main === "running"), waiting = count(r => r.state === "waiting");
        topSummary.replaceChildren(h("b",{},"개발 중 " + running + " / " + state!.limit),...(waiting > 0 ? [badge("대기 " + waiting,"wait")] : []));
        if (!limitBad && !limitNumber.validity?.badInput && limitText === undefined) limitNumber.value = String(state!.limit);
    }
    async function start(connection: string, key: string, copy?: Copy) {
        const done = (r: IssueRecord & {elsewhere?: Elsewhere}) => r.elsewhere ? already : r.state === "started" ? "세션을 시작했습니다." : r.text;
        const {value:record,told} = await host.change<IssueRecord & {elsewhere?: Elsewhere}>({about:key + " 이슈",done,
            run:send => send<IssueRecord & {elsewhere?: Elsewhere}>("integrationIssueStart",{connection,key,...(copy ? {copy} : {})})});
        if (record.elsewhere) {
            const shown = searched?.connection === connection ? found?.issues.find(i => i.key === key) : undefined;
            if (shown) { shown.elsewhere = record.elsewhere; if (host.alive()) drawList(); }
        }
        await host.reload();
        // Who looks at something else by then stays there.
        if (told) return;
        if (!host.alive() || !host.visible() || element.hidden) {
            const words = done(record);
            if (words) host.say(key + " 이슈: " + words);
            return;
        }
        if (record.elsewhere) {
            host.say(key + ": " + already);
            const {session} = record.elsewhere;
            return session && host.select(session.project,session.session);
        }
        if (record.state === "started" && record.plan && record.session) host.select(record.plan.project,record.session);
        else if (record.text) host.say(key + ": " + record.text);
    }
    async function cancel(r: IssueRecord) {
        const open = "세션이 이미 열려 있어 취소하지 않고 이슈에 연결했습니다.", about = r.key + " 이슈";
        const {value:now,told} = await host.change<IssueRecord>({about,done:end => end.state === "started" ? open : "취소했습니다.",
            run:send => send<IssueRecord>("integrationIssueCancel",{id:r.id})});
        await host.reload();
        if (now.state === "started" && !told) host.say(about + ": " + open);
    }
    function problemOf(id: string) {
        const known = problems.get(id) ?? h("div",{class:"ig-wide ig-problem"});
        problems.set(id,known);
        return known;
    }
    function standing(id: string) {
        const r = state!.records.find(x => x.id === id);
        return JSON.stringify([r?.state,r?.reason,r?.session]);
    }
    /** The issue went on in another way since its action failed, so that failure tells nothing any more. */
    function forgetProblems() {
        for (const [id,before] of pressed) if (!busy.has(id) && standing(id) !== before) {
            pressed.delete(id);
            problems.delete(id);
        }
    }
    function actions(id: string, connection: string, key: string, r: IssueRecord | undefined, issue?: Issue) {
        const made: HTMLButtonElement[] = [];
        const keyOf = (label: string) => ({key:"issue:" + id + ":" + label});
        function add(label: string, run: () => Promise<unknown>, quiet = false) {
            made.push(button(label,async () => {
                busy.add(id);
                pressed.set(id,standing(id));
                lock();
                try { await host.act(run,{place:problemOf(id)}); }
                finally {
                    const current = migrated.get(id) ?? id;
                    migrated.delete(id);
                    busy.delete(id);
                    busy.delete(current);
                    if (!problems.get(current)?.childNodes.length) {
                        pressed.delete(current);
                        problems.delete(current);
                    } else if (current !== id) {
                        pressed.set(current,standing(current));
                    }
                    if (current !== id) {
                        pressed.delete(id);
                        problems.delete(id);
                    }
                    redo(id);
                    redo(current);
                    drawList();
                }
            },{kind:quiet ? "quiet" : "plain",data:keyOf(label)}));
        }
        // The line may be drawn anew while it runs, and none of its other actions fits then.
        const lock = () => { for (const each of made) setButton(each,{busy:true}); };
        const starter = (label: string, copy?: Copy) => add(label,() => start(connection,key,copy));
        const fields = fieldsOf(state!.mapping,connection), open = (label: string, run: () => void) => { made.push(button(label,run,{data:keyOf(label)})); };
        const settings = () => open("매핑 설정",() => host.explain(issue?.fields[fields.solutionField] ?? [],issue?.fields[fields.cycleField] ?? []));
        const waiting = r?.state === "waiting", unconfirmed = r?.state === "starting" && r.reason === "unconfirmed";
        const other = holds(r) ? undefined : issue?.elsewhere;
        // A second session beside the one of 홈 would do the same work again.
        if (other) { if (other.session) open("세션 열기",() => host.select(other.session!.project,other.session!.session)); }
        else if (r?.state === "started" && r.main !== "ended") open("세션 열기",() => host.select(r.plan!.project,r.session!));
        else if (r?.state === "started") starter("새 세션 시작");
        else if (r?.state === "starting") { if (unconfirmed) starter("다시 확인"); }
        else if (waiting && r.reason === "copy") {
            if (r.onlyNew) starter("다시 확인"); else starter("기존 작업으로 계속","keep");
            starter("새 사본 만들기","new");
        } else if (waiting && r.bases) {
            for (const name of r.bases.choices) add(shortName(name) + " 사용",() => decideBase(id,r,name));
            settings();
        } else if (waiting && r.reason === "mapping" || !r && issue?.decision.state === "waiting") {
            settings();
            starter(r ? "다시 확인" : "매핑 후 시작");
        } else if (waiting) starter("다시 확인");
        else starter(r?.state === "failed" ? "다시 시작" : "시작");
        if (r?.checkouts?.length && r.state !== "starting") open("병합 요청",() => void links(r,issue));
        if (r && (waiting || unconfirmed)) add("취소",() => cancel(r),true);
        if (busy.has(id)) lock();
        return h("div",{class:"ui-actions"},...made);
    }
    /** The mapping stays the only place that names a base, so the choice is saved there. */
    async function decideBase(id: string, r: IssueRecord, name: string) {
        const mapping = JSON.parse(JSON.stringify(state!.mapping)) as Mapping;
        const repositories = mapping.solutions.find(s => s.id === r.plan?.solution)?.repositories ?? [];
        const {base,repository} = r.bases!, has = repositories.filter(x => x.mode === "fork" && (repository === undefined || x.repository === repository) && x.bases.some(b => b.branch === base));
        const rules = has.flatMap(x => x.bases).filter(b => b.branch === base);
        // An older record does not say which one it was, and the others may be right as they are.
        if (has.length !== 1) return host.wrong(problemOf(id),"매핑이 바뀌었습니다. 매핑 설정에서 확인하세요.");
        for (const rule of rules) rule.branch = name;
        await host.carryOut("솔루션 매핑","매핑의 기준 브랜치를 바꿨습니다: " + shortName(name) + ". 기다리던 이슈를 다시 확인합니다.",
            send => send("integrationMappingSave",{mapping,revision:state!.revision}));
        await host.reload();
    }
    const linksOf = (r: IssueRecord) => host.request<{repositories: Linked[]}>("integrationMergeRequests",{id:r.id});
    async function links(r: IssueRecord, issue?: Issue) {
        if (merges.delete(r.id)) return drawList();
        const box = h("div",{class:"ig-wide"}), wait = h("span",{class:"ui-quiet"},"확인하는 중");
        merges.set(r.id,box);
        drawList();
        async function retry(): Promise<void> {
            if (!host.alive()) return;
            if (merges.get(r.id) === box) return load();
            if (merges.has(r.id) || !lines.has(r.id)) return;
            const latest = state?.records.find(x => x.id === r.id);
            if (!latest?.checkouts?.length || latest.state === "starting") return;
            const latestIssue = searched?.connection === latest.connection ? found?.issues.find(i => i.key === latest.key) ?? issue : issue;
            await links(latest,latestIssue);
        }
        async function load(): Promise<void> {
            const answer = await host.act(() => {
                box.replaceChildren(wait);
                return linksOf(r);
            },{place:box,current:() => merges.get(r.id) === box,again:retry});
            if (!host.alive() || merges.get(r.id) !== box) return;
            if (answer) box.replaceChildren(...answer.repositories.map(l => linked(r,l,issue)));
            else if (wait.parentElement === box) { merges.delete(r.id); drawList(); }
        }
        await load();
    }
    function linked(r: IssueRecord, l: Linked, issue?: Issue): HTMLElement {
        const short = !l.kind || isAdded(l.kind) ? "" : l.kind === "gitlab" ? "MR !" : "PR #";
        const show = (m: MergeRequest) => h("div",{},link(short + m.id,m.url)," " + requestStates[m.state] + " · " + m.source + " → " + m.target);
        const box = h("div",{class:"ig-card"},h("p",{},h("b",{},l.repository ?? "저장소")),l.note && h("p",{},l.note),...(l.requests ?? []).map(show));
        if (!l.requests || l.requests.some(m => m.state === "open")) return box;
        // One ID for one intent: sent again after a lost answer, it finds the first result. Another target is another intent.
        const asking = createIntents(), place = h("div",{class:"ig-problem"});
        let title = (r.key + " " + (issue?.title ?? r.title ?? "")).trim().slice(0,255), target = l.target ?? "", body = "";
        const titleField = field("제목",input({value:title,max:255,oninput(v) { title = v; titleField.error(); }}));
        const targetField = field("대상 브랜치",input({value:target,max:200,code:true,oninput(v) { target = v; targetField.error(); }}));
        async function create(to: string) {
            const {checkout,connection,repository,source} = l;
            box.append(show(await host.carryOut(r.key + " 병합 요청","만들었습니다.",send => asking(to).run({title,body},requestId => send<MergeRequest>("integrationMergeCreate",
                {id:r.id,checkout,connection,repository,source,target:to,title,body,requestId})))));
            const hadFocus = fresh.contains(document.activeElement);
            fresh.remove();
            if (hadFocus && box.isConnected) restFocus(box);
        }
        async function look() {
            const inBox = box.isConnected;
            const wasInBox = inBox && box.contains(document.activeElement);
            const answer = await host.act(() => linksOf(r),{...(inBox ? {place,current:() => box.isConnected} : {}),again:look});
            if (!answer || !host.alive() || inBox && !box.isConnected) return;
            const now = answer.repositories.find(x => x.checkout === l.checkout);
            const open = !!now?.requests?.some(m => m.state === "open");
            if (!box.isConnected) {
                if (!merges.has(r.id) && lines.has(r.id)) {
                    const latest = state?.records.find(x => x.id === r.id);
                    if (latest?.checkouts?.length && latest.state !== "starting") {
                        const latestIssue = searched?.connection === latest.connection ? found?.issues.find(i => i.key === latest.key) ?? issue : issue;
                        const freshBox = h("div",{class:"ig-wide"},...answer.repositories.map(item => linked(latest,item,latestIssue)));
                        merges.set(r.id,freshBox);
                        drawList();
                    }
                }
                host.say(!now ? "병합 요청 상태를 확인하지 못했습니다." : r.key + (open ? " 열린 병합 요청이 있습니다." : " 열린 병합 요청이 아직 없습니다."));
                return;
            }
            const active = document.activeElement;
            const lost = !active || active === document.body || !active.isConnected;
            const keepFocus = wasInBox && lost || box.contains(active);
            if (open) {
                const next = linked(r,now!,issue);
                box.replaceWith(next);
                if (keepFocus && next.isConnected) restFocus(next);
                if (host.visible?.() === false || element.hidden) host.say(r.key + " 열린 병합 요청이 있습니다.");
            } else {
                if (now && box.isConnected) host.say("열린 병합 요청이 아직 없습니다.");
                if (keepFocus && box.isConnected && lost) restFocus(box);
            }
        }
        function make() {
            const to = target.trim();
            titleField.error(title.trim() ? "" : "제목을 입력하세요.");
            targetField.error(to ? "" : "대상 브랜치를 입력하세요.");
            if (title.trim() && to) return host.act(() => create(to),{place,check:look});
            (title.trim() ? targetField : titleField).root.querySelector("input")!.focus();
        }
        const label = l.kind === "gitlab" ? "MR 만들기" : l.kind === "github" ? "PR 만들기" : "병합 요청 만들기";
        const fresh = details("새로 만들기 (" + l.source + ")",[h("p",{class:"ui-quiet"},"작업 브랜치를 먼저 push하세요."),titleField.root,targetField.root,
            field("설명",textarea({rows:3,max:20000,oninput(v) { body = v; }})).root,place,h("div",{class:"ig-row"},button(label,make))]);
        box.append(fresh);
        return box;
    }
    /** Where the work of an issue is. The main session opens in the first folder. */
    function place(r: IssueRecord, c: NonNullable<IssueRecord["checkouts"]>[number]) {
        const path = host.projects().find(p => p.id === r.plan?.project)?.checkouts?.find(x => x.id === c.checkout)?.path;
        const shared = r.plan?.repositories.find(x => x.repository === c.repository)?.mode === "shared";
        const folder = (path?.split(/[\\/]/).pop() ?? "연결이 해제된 폴더") + (shared ? " (연결된 폴더)" : "");
        return h("small",{class:"ig-wide ui-quiet",tip:path ?? ""},folder + (c.branch ? " · " + c.branch : "") + (c.base ? " → " + c.base : ""));
    }
    /** Its buttons were changed where they are. */
    function redo(id: string) { const known = lines.get(id); if (known) known.key = ""; }
    /** The line of an issue stays the same element. What did not change in it is not touched: the user may be writing a merge request there. */
    const lines = new Map<string,{element: HTMLElement; key: string}>();
    function line(id: string, connection: string, key: string, r: IssueRecord | undefined, issue?: Issue) {
        const known = lines.get(id), box = r && merges.get(r.id), places = host.projects().find(p => p.id === r?.plan?.project)?.checkouts;
        const problemNode = problems.get(id);
        const now = JSON.stringify([connection,key,r,issue,busy.has(id),!!box,places,fieldsOf(state!.mapping,connection)]);
        if (known?.key === now && !!problemNode && [...known.element.children].includes(problemNode) && (!box || box.parentNode === known.element)) return known.element;
        // It takes the focus itself when the button that had it does not fit any more.
        const element = known?.element ?? h("div",{class:"ig-item",tabIndex:-1});
        drawAround(element,() => { arrange(element,parts(id,connection,key,r,issue)); });
        lines.set(id,{element,key:now});
        return element;
    }
    function parts(id: string, connection: string, key: string, r: IssueRecord | undefined, issue?: Issue) {
        const status = r && describe(r), decision = issue?.decision, url = issue?.url || r?.url, title = issue?.title ?? r?.title;
        const expected = decision && (decision.state === "waiting" ? "시작하면 대기합니다. " : "") + (decision.explanation.at(-1) ?? "");
        const note = !holds(r) && issue?.elsewhere ? already : r ? r.text : expected;
        return [h("div",{class:"ig-title"},url ? link(key,url) : h("b",{},key),title && h("span",{}," " + title),
                issue && h("small",{class:"ui-quiet"},statusText(issue.status)),status && badge(status.text,status.tone)),
            actions(id,connection,key,r,issue),note && h("p",{class:"ig-wide ui-quiet"},note),
            ...(r?.checkouts ?? []).map(c => place(r!,c)),problemOf(id),r && merges.get(r.id)].filter(e => e instanceof HTMLElement);
    }
    let isDue = false;
    const isPressed = pressing(element,() => { if (isDue) drawList(); });
    function drawList() {
        isDue = isPressed();
        if (!state || isDue) return;
        const isInside = [list,others].some(e => e.contains(document.activeElement));
        const records = new Map(state.records.map(r => [r.id,r])), shown = new Set<string>();
        for (const id of merges.keys()) {
            const r = records.get(id);
            if (!r?.checkouts?.length || r.state === "starting") merges.delete(id);
        }
        function adopt(before: string, after: string) {
            if (before === after) return;
            const wasBusy = busy.delete(before);
            if (lines.has(before) && !lines.has(after)) { lines.set(after,lines.get(before)!); lines.delete(before); }
            if (problems.has(before) && (wasBusy || !problems.get(after)?.childNodes.length)) {
                problems.set(after,problems.get(before)!);
                problems.delete(before);
            }
            if (wasBusy) { busy.add(after); migrated.set(before,after); }
            if (pressed.has(before)) { if (wasBusy || !pressed.has(after)) pressed.set(after,pressed.get(before)!); pressed.delete(before); }
        }
        /** Its record, also one that was made after the list was read. An issue without one is known by its connection and key. */
        function own(issue: Issue, connection: string) {
            const r = records.get(issue.record ?? "") ?? state!.records.find(x => x.connection === connection && x.key === issue.key);
            if (r) {
                shown.add(r.id);
                // Its first start gave it a record. It stays the same line, and keeps the focus.
                adopt(connection + " " + issue.key,r.id);
            }
            return line(r?.id ?? connection + " " + issue.key,connection,issue.key,r,issue);
        }
        const first = found ? [h("h3",{},"이슈 " + found.issues.length + "개" + (found.complete ? "" : " 이상")),
            ...found.issues.map(i => own(i,searched!.connection)),
            !found.issues.length && h("p",{class:"ui-quiet"},"조건에 맞는 이슈가 없습니다.")].filter(e => e !== false) : [];
        const rest = state.records.filter(r => !shown.has(r.id) && r.state !== "dismissed" && r.state !== "left").sort((a,b) => b.at - a.at).slice(0,100);
        const title = found ? "시작했거나 대기 중인 다른 이슈" : "시작했거나 대기 중인 이슈";
        const second = rest.length ? [h("h3",{},title),...rest.map(r => { adopt(r.connection + " " + r.key,r.id); return line(r.id,r.connection,r.key,r); })] : [];
        // A line can go from one list to the other, and must not be taken out on the way.
        for (const [parent,wanted] of [[list,first],[others,second]] as const) for (const [i,e] of wanted.entries()) if (e.isConnected && e.parentNode !== parent) keepPut(parent,e,parent.children[i] ?? null);
        arrange(list,first);
        arrange(others,second);
        if (isInside && document.activeElement === document.body) restFocus(first.length ? list : others);
        const drawn = new Set<Element>([...first,...second]);
        for (const [id,{element}] of lines) if (!drawn.has(element)) lines.delete(id);
        for (const id of merges.keys()) if (!lines.has(id)) merges.delete(id);
        for (const id of problems.keys()) if (!lines.has(id) && !busy.has(id)) {
            problems.delete(id);
            pressed.delete(id);
        }
    }
    return {
        element,dirty,
        update(next,reconnected = false) {
            const before = state;
            state = next;
            forgetProblems();
            const gone = draft && !next.connections.some(c => c.id === draft!.connection && (c.tracks || !!draft!.id));
            // Changed or removed in another window. What the user has begun to write stays.
            const own = (of: State | undefined) => of?.watches.find(w => w.id === draft?.id), was = own(before), now = own(next);
            const isOutdated = was !== undefined && !dirty() && contentOf(was) !== (now && contentOf(now)) && !(now && contentOf(draft!) === contentOf(now));
            const fresh = !before || !draft || gone || isOutdated;
            if (fresh) choose((isOutdated ? now : undefined) ?? next.watches[0]);
            // Do not take a half-typed query or number away.
            if (fresh) drawForm(); else drawLater();
            if (!before || before.limit !== next.limit && limitText === undefined && !limitBad) drawTop(); else drawTopLater();
            drawList();
            // A new connection is there a moment before its token.
            if (usable(next) && (fresh || !dirty() && (!usable(before) || reconnected && searchFailed))) void search();
        },
    };
}
