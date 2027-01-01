import { questions } from "../accounts/parts/question";
import { createIntents } from "../app/change";
import type { App, Panel, PanelModule, Scope, Send } from "../app/contract";
import { setText } from "../app/dom";
import { createDrafts, joinTexts } from "../app/drafts";
import { page } from "../app/page";
import { createReading } from "../app/reading";
import type { Session } from "../app/store";
import { badge, button, checkbox, empty, h, input, select, setButton, setOptions, textarea, timeText,
    type Child, type Option, type Tone, details } from "../ui";
import { restFocus } from "../ui/atoms/rest";
import { closePopoverSilently } from "../ui/molecules/float";
import { unsendable } from "../ui/atoms/input";
import { pressing } from "../ui/organisms/late";
import { helperWords, sessionWords } from "../../src/agent/domain/index.js";
import { isJob, runtimes, sessionState, toolName as nameOf } from "../sessions/parts/state";
import "../ui/molecules/layout.css";
import "./panel.css";

type State = "queued" | "received" | "processed" | "failed" | "undeliverable" | "unconfirmed";
/** The form of the same, as the user left it. */
interface Permit { enabled: boolean; depth: string; children: string; runtimes: string[]; environments: string[] }
interface Create { enabled: boolean; depth: number; children: number; runtimes: string[]; environments: string[] }
interface Known { id: string; receives: boolean }
interface Relation extends Known { linked: boolean; relation?: "parent" | "child" }
/** What messages need to know of a session, and the session as the list of the page has it. */
type Other = Relation & {listed: Session};
/** A session of another project. Without a project it cannot be reached now. */
interface Distant extends Known { linked: boolean; project?: string }
interface Message { id: string; from: string; to: string; state: State; reason?: string; at: number; text?: string }
interface View {
    session: Known & {queued: number; delegates: boolean; create?: Create; environment?: string; parentMissing: boolean; subagents?: {id: string; type: string; state: "running" | "ended"}[]};
    others: Relation[];
    elsewhere: Distant[];
    messages: Message[];
}
const agents = ["claude","codex","antigravity"];
const places: Record<string,string> = {local:"이 컴퓨터",docker:"Docker 컨테이너"};
const states: Record<State,string> = {queued:"대기 중",received:"도구가 받음",processed:"처리함",failed:"처리하지 못함",undeliverable:"전달되지 않음",unconfirmed:"읽었는지 모름"};
const reasons: Record<string,string> = {ended:"읽기 전에 세션이 끝났습니다.",unlinked:"읽기 전에 연결이 해제되었습니다.",expired:"3일 동안 읽지 않아 지웠습니다.",lost:"서버가 바뀔 때 본문을 읽지 못했습니다. 다시 보내세요."};
const unsure: Record<string,string> = {ended:"확인하기 전에 세션이 끝났습니다.",unlinked:"확인하기 전에 연결이 해제되었습니다.",expired:"3일 동안 확인되지 않았습니다.",lost:"확인하기 전에 서버가 바뀌었습니다."};

const tones: Partial<Record<State,Tone>> = {queued:"wait",unconfirmed:"wait",processed:"good",failed:"bad",undeliverable:"bad"};

const lessSaved = "부모 세션에 없는 권한은 줄여서 저장했습니다. 더 허용하려면 부모 세션의 권한을 먼저 늘리세요.";
/** Written by CCC for the agent. IDs of other messages cannot start like this. */
const ended = (m: Message) => m.id.startsWith("ended:");
const stateBadge = (s: Session) => { const {label,tone} = sessionState(s); return badge(label,tone); };
const quiet = (text: string) => h("p",{class:"ui-quiet"},text);
const options = (names: Record<string,string>) => Object.entries(names).map(([value,label]) => ({value,label}));

interface Choice { runtime: string; mode: string; environment?: string }

export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, first: Scope): Panel => {
    /** `scope`: the page of a project shows its main conversation, so the messages there are those of that session. */
    let given = first, scope = first, visible = false, disposed = false;
    const question = questions();
    const {store} = page();
    /** Unsent text of every session. The fields themselves are never drawn again, so an open composition is safe. */
    const drafts = createDrafts<{message: string; task: string; permit?: Permit; /** With what the user started the child, whose answer never came. */ choice?: Choice}>({
        fresh:() => ({message:"",task:""}),
        written:d => !!(d.message.trim() || d.task.trim() || d.permit),
        join:(a,b) => ({message:joinTexts(a.message,b.message),task:joinTexts(a.task,b.task),permit:a.permit ?? b.permit,choice:b.choice ?? a.choice}),
        moved:(_,to) => { if (to === key()) restore(); },
        kept:{name:"messages",out:d => d.message.trim() || d.task.trim() ? {message:d.message,task:d.task,choice:d.task.trim() ? d.choice : undefined} : undefined,unkept:d => !!d.permit,
            in(value) { const {message = "",task = "",choice} = (value ?? {}) as Partial<{message: string; task: string; choice: Choice}>; return {message,task,choice}; }},
    });
    /** A repeated attempt with the same content is the same request. */
    const wishes = createIntents("messages");
    /** The last question about each result that is shown. An answer to an earlier one does not count. */
    const asked = new Map<string,object>();
    const results = new Map<string,string>(), staleResults = new Set<string>(), stalePermit = new Set<string>(), working = new Set<string>(), pendingCancel = new Set<string>();
    const key = () => scope.session ?? "";
    const draft = () => drafts.of(key()), edited = () => !!drafts.known(key())?.permit;

    const channel = quiet(""), message = textarea({label:"보낼 메시지",placeholder:"이 세션에 보낼 메시지",
        oninput(value) { draft().message = value; drafts.save(); enable(); }});
    const send = button("보내기",() => { void sendMessage(); },{kind:"main"});
    const compose = h("div",{class:"msgs-list"},message,h("div",{class:"ui-actions"},send));
    const messages = h("div",{class:"msgs-list"}), children = h("div",{class:"msgs-list"}), helpers = h("div",{class:"msgs-list"}),
        links = h("div",{class:"msgs-list"});
    const task = textarea({label:"자식 세션이 할 일",placeholder:"자식 세션이 할 일",oninput(value) { draft().task = value; drafts.save(); enable(); }});
    const runtime = select(agents.map(value => ({value,label:runtimes[value]})),{label:"도구",onchange:enable});
    const mode = select([{value:"job",label:"한 번 실행"},{value:"terminal",label:"대화형 터미널"}],{label:"방식",onchange:enable});
    const place = select([{value:"",label:"부모와 같은 곳"},...options(places)],{label:"실행 위치"});
    const start = button("자식 만들기",() => { void startChild(); }), startNote = h("p",{class:"ui-problem",attrs:{role:"status"}});
    let pendingPeers: Option[] | undefined;
    function flushPeers() {
        if (disposed || !pendingPeers || peer.getAttribute("aria-expanded") === "true") return;
        const next = pendingPeers;
        pendingPeers = undefined;
        const offeredKey = JSON.stringify(next);
        if (drawn.get(peer) !== offeredKey) {
            drawn.set(peer,offeredKey);
            setOptions(peer,next);
        }
        enable();
    }
    const nobody = {value:"",label:"세션 선택"}, peer = select([nobody],{label:"연결할 세션",onchange:enable,onclose:flushPeers});
    const selects = [peer,runtime,mode,place];
    const listOf = (s: HTMLButtonElement) => s.popoverTargetElement as HTMLElement | null;
    function closeSelect(s: HTMLButtonElement) {
        if (s === peer) pendingPeers = undefined;
        const list = listOf(s);
        if (list?.matches?.(":popover-open")) closePopoverSilently(list);
        s.setAttribute("aria-expanded","false");
    }
    const closeSelects = () => { for (const s of selects) closeSelect(s); };
    const connect = button("연결",() => { void link(peer.value,true); }), linkForm = h("div",{class:"msgs-row"},peer,connect);
    const boxOf = (row: HTMLElement) => row.querySelector("input")!;
    const allowed = checkbox("다른 세션을 만들 수 있음",{onchange:touched});
    function number(before: string, after: string, highest: number) {
        const control = input({type:"number",range:[0,highest],oninput:touched});
        control.required = true;
        return {control,row:h("label",{class:"msgs-number"},before + " ",control,after)};
    }
    const depth = number("아래로","단계",3), count = number("동시에","개",8);
    const rows = (names: string[], of: Record<string,string>) => new Map(names.map(id => [id,checkbox(of[id],{onchange:touched})]));
    const tools = rows(agents,runtimes), spots = rows(Object.keys(places),places);
    const save = button("권한 저장",() => { void permit(); });
    const permitNote = quiet("이 세션은 스스로 다른 세션을 만들 수 없습니다. 위에서 직접 만들 수 있습니다.");
    const permitForm = h("div",{class:"msgs-list"},allowed,h("div",{class:"msgs-row"},depth.row,count.row),h("div",{class:"msgs-row"},...tools.values()),
        h("div",{class:"msgs-row"},...spots.values()),quiet("줄이면 이 세션의 자식에게도 바로 적용됩니다. 이미 실행 중인 세션은 계속됩니다. "
            + "다시 늘려도 이미 있는 자식의 권한은 늘지 않습니다. 부모 세션보다 많이 허용할 수는 없습니다."),h("div",{class:"ui-actions"},save));
    /** Closed until the user needs it. The note says what is inside. */
    const part = (name: string, note: HTMLElement, ...inside: HTMLElement[]) =>
        details([name," ",note],[h("section",{},...inside)]);
    const childNote = h("small",{class:"ui-quiet"}), linkNote = h("small",{class:"ui-quiet"}), createNote = h("small",{class:"ui-quiet"});
    const content = h("div",{class:"msgs"},
        h("section",{},channel,compose,messages,quiet("본문은 전달되면 디스크에서 지웁니다. 전달된 메시지는 서버를 다시 시작하면 상태만 남습니다.")),
        part("자식 세션",childNote,children,helpers,task,h("div",{class:"msgs-row"},runtime,mode,place,start),startNote),
        part("메시지 연결",linkNote,links,linkForm),
        part("만들기 권한",createNote,permitNote,permitForm));
    const problem = h("div",{class:"msgs-problem"}), body = h("div");
    problem.hidden = true;
    root.replaceChildren(problem,body);

    /** What is below `problem`: nothing while the first answer is on its way. */
    let below: HTMLElement | undefined;
    const noSession = empty("세션을 선택하세요."), noTalk = empty("아직 열린 대화가 없습니다. 말을 걸면 여기에 메시지와 권한이 나옵니다.");
    function showBelow(next: HTMLElement | undefined) {
        if (next === below) return;
        const active = document.activeElement;
        const hadFocus = !!active && (body.contains(active) || (below === content && selects.some(s => listOf(s)?.contains(active))));
        if (below === content && next !== content) closeSelects();
        below = next;
        body.replaceChildren(...(next ? [next] : []));
        if (hadFocus) restFocus(next ?? body);
    }
    const drawn = new Map<HTMLElement,string>();
    /** Equal content stays in place, with its focus and selection. */
    function fill(target: HTMLElement, data: unknown, build: () => Child[]) {
        const now = JSON.stringify(data);
        if (drawn.get(target) === now) return;
        drawn.set(target,now);
        const focused = target.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
        target.replaceChildren(...build().filter(c => !!c) as (Node | string)[]);
        if (!focused) return;
        // The same action of the same row, or this list.
        const focusedKey = focused.dataset.key;
        restFocus((focusedKey !== undefined ? [...target.querySelectorAll<HTMLElement>("[data-key]")].find(b => b.dataset.key === focusedKey) : undefined) ?? target);
    }
    const chosen = (map: Map<string,HTMLElement>) => [...map].filter(([,row]) => boxOf(row).checked).map(([id]) => id);
    function touched() {
        draft().permit = {enabled:boxOf(allowed).checked,depth:depth.control.value,children:count.control.value,runtimes:chosen(tools),environments:chosen(spots)};
        enable();
    }
    function showPermit({enabled,depth:down,children:most,runtimes:used,environments}: Permit | Create) {
        boxOf(allowed).checked = enabled;
        depth.control.value = String(down);
        count.control.value = String(most);
        for (const [id,row] of tools) boxOf(row).checked = used.includes(id);
        for (const [id,row] of spots) boxOf(row).checked = environments.includes(id);
    }
    /** Another session is shown, with what was written for it. */
    function restore() {
        const known = drafts.known(key());
        message.value = known?.message ?? "";
        task.value = known?.task ?? "";
        if (known?.choice) [runtime.value,mode.value,place.value] = [known.choice.runtime,known.choice.mode,known.choice.environment ?? ""];
        else [runtime.value,mode.value,place.value] = [agents[0],"job",""];
        if (known?.permit) showPermit(known.permit);
        enable();
    }
    function enable() {
        const busy = working.has(key()), interactive = mode.value === "terminal" && runtime.value === "antigravity";
        const once = interactive ? "Antigravity는 한 번 실행만 할 수 있습니다." : "", numbers = depth.control.checkValidity() && count.control.checkValidity();
        setText(startNote,once);
        setButton(send,{busy,blocked:unsendable(message.value,8192,"보낼 메시지를 입력하세요.")});
        setButton(start,{busy,blocked:once || unsendable(task.value,8192,"자식 세션이 할 일을 입력하세요.")});
        setButton(connect,{busy,blocked:peer.value ? "" : "연결할 세션을 고르세요."});
        setButton(save,{busy,blocked:!edited() ? "바꾼 권한이 없습니다." : numbers ? "" : "단계는 0~3, 개수는 0~8로 입력하세요."});
        for (const b of [...children.querySelectorAll("button"),...links.querySelectorAll("button")])
            if (b.dataset.work) setButton(b,{busy:busy || pendingCancel.has(b.dataset.key!)});
    }
    /** A session of any project, for a name. */
    function anywhere(id: string) {
        for (const at of store.projects()) {
            const listed = store.session(at.id,id);
            if (listed) return {listed,at};
        }
        return undefined;
    }
    /** A project that CCC made for one session has the name of that session. */
    const distantName = (id: string) => {
        const found = anywhere(id);
        return found && found.listed.title + (found.at.loose ? "" : " · " + found.at.name);
    };
    const pressed = pressing(content,() => { draw(); });
    function draw() {
        // What is made anew under a press never gets its click.
        if (disposed || pressed()) return;
        const view = conversation.value(), self = view && store.session(scope.project,key());
        // Before the first answer `problem` says what happens. A session that was removed has nothing to say.
        if (!view || !self) return showBelow(!scope.session ? (given.project && !given.session ? main.value() && noTalk : noSession) : view !== undefined ? noSession : undefined);
        // Each of the two answers may be the newer one. Nothing reaches a program that has ended.
        const receives = (known: Known, listed: Session) => known.receives && sessionState(listed).life === "running";
        const s = {...view.session,receives:receives(view.session,self)}, tool = self.refs.runtime;
        const others = view.others.flatMap((o): Other[] => {
            const listed = store.session(scope.project,o.id);
            return listed ? [{...o,listed,receives:receives(o,listed)}] : [];
        });
        showBelow(content);
        setText(channel,!["claude","codex"].includes(tool) ? nameOf(tool) + "에는 메시지를 받을 통로가 없습니다. CCC가 터미널에 대신 입력하지 않습니다."
            : !s.receives ? sessionState(self).label + ". 메시지를 받을 수 없습니다."
            : "입력 중인 글은 건드리지 않습니다. 다음에 입력을 보내거나 세션이 메시지함을 읽을 때 전달됩니다." + (s.queued ? " 지금 " + s.queued + "개가 기다립니다." : ""));
        const wasInCompose = !s.receives && compose.contains(document.activeElement);
        compose.hidden = !s.receives;
        if (wasInCompose) restFocus(channel);
        const name = (id: string) => id === "operator" ? "나" : id === "main-agent" ? "메인 에이전트" : id === "ccc" ? "CCC" : id === s.id ? "이 세션" : store.session(scope.project,id)?.title ?? distantName(id) ?? "제거된 세션";
        const bodyOf = (m: Message) => !ended(m) ? m.text : store.session(scope.project,m.from)?.agent?.phase === "unknown"
            ? "CCC가 결과를 확인할 수 없다고 알렸습니다." : "CCC가 작업이 끝났다고 알렸습니다.";
        const why = ({state,reason = ""}: Message) => state === "unconfirmed" ? "도구가 가져갔지만 읽었는지 알 수 없습니다. " + (unsure[reason] ?? "")
            : reasons[reason] ?? "";
        const told = view.messages.map(m => [m,name(m.from),name(m.to),bodyOf(m)]);
        fill(messages,told,() => view.messages.length ? view.messages.map(m => h("div",{class:"msgs-item"},
            h("div",{class:"msgs-row"},h("span",{class:"msgs-name"},name(m.from) + " → " + name(m.to)),badge(states[m.state],tones[m.state]),
                h("span",{class:"ui-quiet"},timeText(m.at))),
            m.reason && h("p",{class:"ui-problem"},why(m)),
            m.text === undefined ? quiet("본문은 남아 있지 않습니다.") : h("div",{class:"msgs-body",tabIndex:0},bodyOf(m)),
            // The user reads what CCC wrote for the agent.
            m.from === "ccc" && !ended(m) && m.text !== undefined && quiet("AI가 읽는 글이라 영어로 씁니다."))) : [quiet("주고받은 메시지가 없습니다.")]);

        const own = others.filter(o => o.relation === "child");
        const job = ({listed}: Other, running: boolean) => {
            const phase = listed.agent?.phase, active = phase === "running" || phase === "cancelling";
            return isJob(listed) && (running ? phase === "running" && sessionState(listed).life === "running" : !active);
        };
        const id = key(), busy = working.has(id);
        const labelButton = (b: HTMLButtonElement, label: string) => { b.setAttribute("aria-label",label); return b; };
        const rows = own.map(c => [c.id,c.listed.title,c.listed.refs.runtime,sessionState(c.listed),job(c,true),job(c,false)]);
        fill(children,[id,rows,[...results]],() => own.length ? own.map(c => {
            const cancelKey = "cancel:" + id + ":" + c.id;
            return h("div",{class:"msgs-item"},
                h("div",{class:"msgs-row"},h("span",{class:"msgs-name"},c.listed.title + " · " + nameOf(c.listed.refs.runtime)),
                    stateBadge(c.listed),
                    labelButton(button("열기",() => app.select({project:scope.project,session:c.id}),{data:{key:"open:" + id + ":" + c.id}}),c.listed.title + " 열기"),
                    job(c,false) && labelButton(button("결과",() => result(c.id),{data:{key:"result:" + id + ":" + c.id}}),c.listed.title + " 결과"),
                    job(c,true) && labelButton(button("취소",() => cancel(c,cancelKey),{busy:busy || pendingCancel.has(cancelKey),data:{key:cancelKey,work:"1"}}),c.listed.title + " 취소")),
                results.has(c.id) && h("div",{class:"msgs-body",tabIndex:0},results.get(c.id)!));
        }) : [quiet("만든 세션이 없습니다.")]);
        const runs = sessionWords({state:"running"}).label, busyChildren = own.filter(o => sessionState(o.listed).life === "running").length;
        setText(childNote,[own.length ? own.length + "개" : "",busyChildren ? busyChildren + "개 " + runs : ""].filter(Boolean).join(" · "));
        fill(helpers,s.subagents ?? [],() => s.subagents?.length ? [quiet("도구가 알린 내부 에이전트"),
            ...s.subagents.map(a => h("div",{class:"msgs-row"},h("span",{class:"msgs-name"},a.type || "이름 없음"),
                h("span",{class:"ui-quiet"},helperWords(a).label)))] : []);

        const connected = others.filter(o => o.linked), family = {parent:"부모",child:"자식"};
        const titled = ({listed,relation}: Other) => listed.title + (relation ? " · " + family[relation] : "");
        const distant = view.elsewhere.filter(o => o.linked).map(o => ({id:o.id,name:distantName(o.id) ?? (o.project ? "보관한 프로젝트의 세션" : "지금 연결할 수 없는 프로젝트의 세션")}));
        const joined = [...connected.map(o => ({id:o.id,name:titled(o)})),...distant];
        setText(linkNote,joined.length ? joined.length + "개" : "");
        const none = s.receives ? "연결한 세션이 없습니다. 연결해야 세션끼리 메시지를 보낼 수 있습니다. 다른 프로젝트의 세션도 연결할 수 있습니다." : "이 세션은 연결할 수 없습니다.";
        fill(links,[id,joined,s.receives],() => joined.length ? joined.map(o => h("div",{class:"msgs-row"},
            h("span",{class:"msgs-name"},o.name),
            labelButton(button("해제",() => link(o.id,false),{busy,data:{key:"unlink:" + id + ":" + o.id,work:"1"}}),o.name + " 연결 해제"))) : [quiet(none)]);
        const candidates = others.filter(o => o.receives && !o.linked);
        const peerMenu = listOf(peer);
        const wasInLink = !s.receives && (linkForm.contains(document.activeElement) || (peerMenu != null && peerMenu.contains(document.activeElement)));
        if (!s.receives) closeSelect(peer);
        linkForm.hidden = !s.receives;
        if (wasInLink) restFocus(links);
        // An open list is left alone.
        /** By project. Those without one come last. */
        const place = ({at}: {at: {name: string; loose?: true}}) => (at.loose ? "1" : "0") + at.name;
        const farther = view.elsewhere.flatMap(o => {
            const found = !o.linked && o.receives ? anywhere(o.id) : undefined;
            return found && sessionState(found.listed).life === "running" ? [found] : [];
        }).sort((a,b) => place(a).localeCompare(place(b))).map(({listed,at}) => ({value:listed.id,label:listed.title,group:at.loose ? "프로젝트 없이 연 세션" : at.name}));
        const offered = [nobody,...candidates.map(o => ({value:o.id,label:titled(o)})),...farther];
        if (peer.getAttribute("aria-expanded") === "true") {
            pendingPeers = offered;
        } else {
            pendingPeers = undefined;
            const offeredKey = JSON.stringify(offered);
            if (drawn.get(peer) !== offeredKey) {
                drawn.set(peer,offeredKey);
                setOptions(peer,offered);
            }
        }
        const create = s.delegates ? s.create : undefined;
        const wasInPermit = !create && permitForm.contains(document.activeElement);
        const wasOnPermitNote = !!create && permitNote.contains(document.activeElement);
        permitForm.hidden = !create;
        permitNote.hidden = !!create;
        if (wasInPermit) restFocus(permitNote);
        else if (wasOnPermitNote) restFocus(permitForm);
        setText(createNote,create ? create.enabled ? "허용" : "허용 안 함" : "");
        if (create && !edited() && !stalePermit.has(id)) showPermit(create);
        enable();
    }
    const reading = createReading(app);
    const main = reading.reader<string,{session?: string}>({
        place:problem,
        of:() => given.session ? undefined : given.project,
        read:async (project,signal) => ({session:(await app.request<{main?: {session?: string}}>("threadRead",{project},signal)).main?.session}),
        events:["thread.changed","session.started","session.ended"],
        about:e => !e.project || e.project === given.project,
        draw(value) {
            const next = given.session ? given : {...given,session:value?.session};
            if (next.project !== scope.project || next.session !== scope.session) question.end();
            scope = next;
            reading.moved();
            draw();
        },
    });
    /** Null: the session was removed. */
    const conversation = reading.reader<{project: string; session: string},View | null>({
        place:problem,
        of:() => scope.project && scope.session ? {project:scope.project,session:scope.session} : undefined,
        async read(of,signal) {
            try {
                const answer = await app.request<View>("messageList",of,signal);
                if (!signal.aborted && stalePermit.delete(of.session)) queueMicrotask(() => { if (!disposed && of.session === key()) draw(); });
                return answer;
            } catch (error) {
                // The list of the page tells the user, so this view only ends.
                if ((error as {code?: string}).code === "not-found") { if (!signal.aborted) stalePermit.delete(of.session); return null; }
                throw error;
            }
        },
        events:["message.changed","delegate.changed","session.started","session.ended","agent.activity"],
        // A session of any project can become one to link with, or stop being one.
        about:e => e.project === scope.project || e.type === "session.started" || e.type === "session.ended",
        draw(value) {
            const hadSelectFocus = value === undefined && selects.some(s => listOf(s)?.contains(document.activeElement));
            if (value === undefined) {
                results.clear();
                asked.clear();
                staleResults.clear();
                peer.value = "";
                closeSelects();
                drawn.delete(peer);
                restore();
            }
            draw();
            if (hadSelectFocus && (!document.activeElement || document.activeElement === document.body)) restFocus(below ?? body);
        },
    });
    /** Runs one change of the current session. True if the server confirmed it. */
    async function act<T>(what: string, done: string | ((value: T) => string),
        run: (send: Send, target: {project?: string; session?: string}) => Promise<T>): Promise<{value: T; told: boolean} | undefined> {
        const id = key(), {project,session} = scope;
        const title = project && session && app.sessionName?.(project,session);
        if (working.has(id)) return;
        working.add(id);
        draw();
        const once = () => app.change({about:(title ? "‘" + title + "’ 세션의 " : "") + what,of:{project,session},
            shown:() => !disposed && (visible || !!document.hidden) && scope.project === project && scope.session === session,
            done:typeof done === "string" ? () => done : done,run:send => run(send,{project,session})}).finally(() => working.delete(id));
        try { return await conversation.during(once); }
        catch (error) {
            app.failed(error,{about:"‘" + what + "’:",check:conversation.refresh});
            return undefined;
        }
        finally { if (!disposed) draw(); }
    }
    /** Removes what was sent, unless the user went on writing. */
    function sent(own: () => ReturnType<typeof draft>, field: "message" | "task", text: string, choice?: Choice) {
        const d = own();
        let changed = false;
        if (field === "task" && d.choice && d.choice === choice) { d.choice = undefined; changed = true; }
        if (d[field].trim() === text) { d[field] = ""; changed = true; }
        if (changed) drafts.save();
        if (disposed) return;
        const element = field === "message" ? message : task;
        if (drafts.known(key()) === d && element.value.trim() === text) element.value = "";
        enable();
    }
    async function sendMessage() {
        const text = message.value.trim(), id = key();
        if (!text || working.has(id)) return;
        const own = drafts.hold(id);
        await act("메시지","보냈습니다.",async (send,target) => {
            await wishes("message " + id).run(text,requestId => send("messageSend",{...target,text,requestId}));
            sent(own,"message",text);
        });
    }
    async function startChild() {
        const text = task.value.trim(), id = key(), choice = {runtime:runtime.value,mode:mode.value,...(place.value ? {environment:place.value} : {})};
        if (!text || working.has(id)) return;
        const own = drafts.hold(id);
        own().choice = choice;
        drafts.save();
        await act("작업 위임","시작했습니다.",async (send,target) => {
            await wishes("task " + id).run([text,choice],requestId => send("delegateStart",{...target,...choice,task:text,requestId}));
            sent(own,"task",text,choice);
        });
    }
    const link = (other: string, enabled: boolean) => act("세션 연결","바꿨습니다.",(send,target) => send("messageLink",{...target,other,enabled}));
    async function result(id: string, origin?: {project: string | undefined; owner: string}) {
        if (disposed) return;
        const project = scope.project, owner = key();
        if (origin && (origin.project !== project || origin.owner !== owner)) return;
        staleResults.delete(id);
        const question = {};
        asked.set(id,question);
        try {
            const answer = await app.request<{result?: string; reading?: boolean}>("delegateResult",{project,session:id});
            if (disposed || asked.get(id) !== question || scope.project !== project || key() !== owner) return;
            results.set(id,answer.result || (answer.reading ? "결과를 읽는 중입니다." : "남긴 내용이 없습니다."));
            draw();
        } catch (error) {
            if (!disposed && asked.get(id) === question && scope.project === project && key() === owner)
                app.failed(error,{again:() => result(id,{project,owner})});
        }
    }
    async function cancel(child: Other, cancelKey: string) {
        const id = key();
        if (working.has(id) || disposed) return;
        pendingCancel.add(cancelKey);
        try {
            if (!await app.confirm({signal:question.next(),title:"작업을 취소할까요?",text:child.listed.title + "의 프로세스를 끝냅니다. 이미 바꾼 파일은 되돌리지 않습니다.",action:"작업 취소",danger:true})) return;
            if (disposed || id !== key()) return;
            await act("작업 " + child.listed.title,"취소했습니다.",(send,{project}) => send("delegateCancel",{project,session:child.id}));
        } finally {
            pendingCancel.delete(cancelKey);
            if (!disposed) enable();
        }
    }
    async function permit() {
        const id = key();
        if (working.has(id) || disposed) return;
        const own = drafts.hold(id), meant = own().permit;
        const create: Create = {enabled:boxOf(allowed).checked,depth:Number(depth.control.value),children:Number(count.control.value),
            runtimes:chosen(tools),environments:chosen(spots)};
        const view = conversation.value();
        const local = (list?: string[]) => !!list?.includes("local");
        const outside = create.enabled && local(create.environments) && !local(view?.session.create?.environments);
        const escapes = !!view && view.session.environment !== "local" && outside;
        if (escapes && !await app.confirm({signal:question.next(),title:"컨테이너 밖에서도 실행하게 할까요?",text:"이 세션이 만드는 자식은 컨테이너의 보호 없이 이 컴퓨터에서 바로 실행됩니다.",action:"허용",danger:true})) return;
        if (disposed || id !== key()) return;
        const done = ({reduced}: {reduced: boolean}) => reduced ? lessSaved : "저장했습니다.";
        const saved = await act("위임 권한",done,async (send,target) => {
            const answer = await send<{reduced: boolean}>("delegatePermit",{...target,create});
            if (!disposed && !answer.reduced) {
                stalePermit.delete(id);
                const current = conversation.value();
                if (current && current.session.id === id) conversation.know({...current,session:{...current.session,create}});
            }
            return answer;
        });
        if (!saved) return;
        // What was changed meanwhile is not saved.
        if (own().permit === meant) own().permit = undefined;
        if (disposed) return;
        if (saved.value.reduced && !saved.told) app.say(lessSaved);
        if (saved.value.reduced && (conversation.failure() !== undefined || !visible || id !== key())) stalePermit.add(id);
        if (id === key()) draw();
    }
    const unwatch = [
        store.on(() => { if (visible) draw(); }),
        app.onEvents(["delegate.changed"],(events,gap) => {
            // The server says so when the text that was still being read is there.
            for (const id of [...asked.keys()]) if (gap || events.some(e => e.session === id)) {
                if (visible) void result(id);
                else staleResults.add(id);
            }
        }),
    ];
    enable();
    return reading.panel({
        setVisible(next) {
            visible = next;
            question.setVisible(next);
            if (next) {
                // The list may have changed meanwhile, also if the next answer is the same.
                draw();
                for (const id of [...staleResults]) if (asked.has(id)) void result(id);
                staleResults.clear();
            } else {
                closeSelects();
            }
        },
        setScope(next) {
            const same = next.project === given.project && next.session === given.session;
            given = next;
            if (!same) {
                question.end();
                scope = next;
            }
        },
        dirty:() => drafts.written(),
        dispose() {
            disposed = true;
            visible = false;
            closeSelects();
            asked.clear();
            results.clear();
            staleResults.clear();
            stalePermit.clear();
            pendingCancel.clear();
            question.dispose();
            drafts.end();
            for (const stop of unwatch) stop();
            root.replaceChildren();
        },
    });
};
