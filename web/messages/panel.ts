import type { App, Panel, PanelModule, Scope, Send } from "../app/contract";
import { setText } from "../app/dom";
import { failure } from "../app/failure";
import { badge, button, checkbox, empty, h, input, loading, select, setButton, setOptions, textarea, timeText,
    type Child, type Tone } from "../ui";
import { helperWords, sessionWords, type SessionFacts } from "../../src/agent/domain/index.js";
import { runtimes, toolName as nameOf } from "../sessions/parts/state";
import "../ui/molecules/layout.css";
import "./panel.css";

type State = "queued" | "received" | "processed" | "failed" | "undeliverable" | "unconfirmed";
interface Create { enabled: boolean; depth: number; children: number; runtimes: string[]; environments: string[] }
interface Known extends SessionFacts { id: string; title: string; runtime: string; receives: boolean }
interface Other extends Known { linked: boolean; relation?: "parent" | "child" }
interface Message { id: string; from: string; to: string; state: State; reason?: string; at: number; text?: string }
interface View {
    session: Known & {queued: number; delegates: boolean; create?: Create; environment?: string; parentMissing: boolean; subagents?: {id: string; type: string; state: "running" | "ended"}[]};
    others: Other[];
    messages: Message[];
}
const agents = ["claude","codex","antigravity"];
const places: Record<string,string> = {local:"이 컴퓨터",docker:"Docker 컨테이너"};
const states: Record<State,string> = {queued:"대기 중",received:"도구가 받음",processed:"처리함",failed:"처리하지 못함",undeliverable:"전달되지 않음",unconfirmed:"읽었는지 모름"};
const reasons: Record<string,string> = {ended:"읽기 전에 세션이 끝났습니다.",unlinked:"읽기 전에 연결이 해제되었습니다.",expired:"3일 동안 읽지 않아 지웠습니다.",lost:"서버가 바뀔 때 본문을 읽지 못했습니다. 다시 보내세요."};
const unsure: Record<string,string> = {ended:"확인하기 전에 세션이 끝났습니다.",unlinked:"확인하기 전에 연결이 해제되었습니다.",expired:"3일 동안 확인되지 않았습니다.",lost:"확인하기 전에 서버가 바뀌었습니다."};

const tones: Partial<Record<State,Tone>> = {queued:"wait",unconfirmed:"wait",processed:"good",failed:"bad",undeliverable:"bad"};

/** Finds a button again after its list was drawn anew. */
const lessSaved = "부모 세션에 없는 권한은 줄여서 저장했습니다. 더 허용하려면 부모 세션의 권한을 먼저 늘리세요.";
const keyed = (target: HTMLButtonElement, id: string) => { target.dataset.row = id; return target; };
/** Written by CCC for the agent. IDs of other messages cannot start like this. */
const ended = (m: Message) => m.id.startsWith("ended:");
const stateBadge = (s: Known) => { const {label,tone} = sessionWords(s); return badge(label,tone); };
const quiet = (text: string) => h("p",{class:"ui-quiet"},text);
const options = (names: Record<string,string>) => Object.entries(names).map(([value,label]) => ({value,label}));

export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, first: Scope): Panel => {
    let scope = first, visible = false, view: View | undefined, abort: AbortController | undefined, edited = false;
    /** Unsent text of every session. The fields themselves are never drawn again, so an open composition is safe. */
    const drafts = new Map<string,{message: string; task: string}>();
    /** A repeated attempt with the same content is the same request. */
    const requests = new Map<string,{meaning: string; id: string}>();
    /** The last question about each result that is shown. An answer to an earlier one does not count. */
    const asked = new Map<string,object>();
    const results = new Map<string,string>(), working = new Set<string>();
    const key = () => scope.session ?? "";
    const draft = () => { const d = drafts.get(key()) ?? {message:"",task:""}; drafts.set(key(),d); return d; };

    const channel = quiet(""), message = textarea({label:"보낼 메시지",max:8192,placeholder:"이 세션에 보낼 메시지",
        oninput(value) { draft().message = value; enable(); }});
    const send = button("보내기",() => { void sendMessage(); },{kind:"main"});
    const compose = h("div",{class:"msgs-list"},message,h("div",{class:"ui-actions"},send));
    const messages = h("div",{class:"msgs-list"}), children = h("div",{class:"msgs-list"}), helpers = h("div",{class:"msgs-list"}),
        links = h("div",{class:"msgs-list"});
    const task = textarea({label:"자식 세션이 할 일",max:8192,placeholder:"자식 세션이 할 일",oninput(value) { draft().task = value; enable(); }});
    const runtime = select(agents.map(value => ({value,label:runtimes[value]})),{label:"도구",onchange:enable});
    const mode = select([{value:"job",label:"한 번 실행"},{value:"terminal",label:"대화형 터미널"}],{label:"방식",onchange:enable});
    const place = select([{value:"",label:"부모와 같은 곳"},...options(places)],{label:"실행 위치"});
    const start = button("자식 만들기",() => { void startChild(); }), startNote = h("p",{class:"ui-problem",attrs:{role:"status"}});
    const nobody = {value:"",label:"세션 선택"}, peer = select([nobody],{label:"연결할 세션",onchange:enable});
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
        h("details",{class:"ui-details"},h("summary",{},name,note),h("section",{},...inside));
    const childNote = h("small",{class:"ui-quiet"}), linkNote = h("small",{class:"ui-quiet"}), createNote = h("small",{class:"ui-quiet"});
    /** Why the last reading failed, above what was known. It goes with the next one that works. */
    const unread = h("div",{hidden:true});
    const content = h("div",{class:"msgs"},unread,
        h("section",{},channel,compose,messages,quiet("본문은 전달되면 디스크에서 지웁니다. 전달된 메시지는 서버를 다시 시작하면 상태만 남습니다.")),
        part("자식 세션",childNote,children,helpers,task,h("div",{class:"msgs-row"},runtime,mode,place,start),startNote),
        part("메시지 연결",linkNote,links,linkForm),
        part("만들기 권한",createNote,permitNote,permitForm));
    root.replaceChildren(loading());

    const drawn = new Map<HTMLElement,string>();
    /** Equal content stays in place, with its focus and selection. */
    function fill(target: HTMLElement, data: unknown, build: () => Child[]) {
        const now = JSON.stringify(data);
        if (drawn.get(target) === now) return;
        drawn.set(target,now);
        const focused = target.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
        target.replaceChildren(...build().filter(c => !!c) as (Node | string)[]);
        if (!focused) return;
        // The same action of the same row, another one of that row, or at least this list.
        const row = [...target.querySelectorAll<HTMLElement>("[data-row]")].filter(b => b.dataset.row === focused.dataset.row);
        target.tabIndex = -1;
        (row.find(b => b.textContent === focused.textContent) ?? row.at(-1) ?? target).focus({preventScroll:true});
    }
    function touched() { edited = true; enable(); }
    function enable() {
        const busy = working.has(key()), interactive = mode.value === "terminal" && runtime.value === "antigravity";
        const once = interactive ? "Antigravity는 한 번 실행만 할 수 있습니다." : "", numbers = depth.control.checkValidity() && count.control.checkValidity();
        setText(startNote,once);
        setButton(send,{busy,blocked:message.value.trim() ? "" : "보낼 메시지를 입력하세요."});
        setButton(start,{busy,blocked:once || (task.value.trim() ? "" : "자식 세션이 할 일을 입력하세요.")});
        setButton(connect,{busy,blocked:peer.value ? "" : "연결할 세션을 고르세요."});
        setButton(save,{busy,blocked:!edited ? "바꾼 권한이 없습니다." : numbers ? "" : "단계는 0~3, 개수는 0~8로 입력하세요."});
    }
    function draw() {
        if (!view) return;
        const {session:s,others} = view;
        if (!content.isConnected) root.replaceChildren(content);
        setText(channel,!["claude","codex"].includes(s.runtime) ? nameOf(s.runtime) + "에는 메시지를 받을 통로가 없습니다. CCC가 터미널에 대신 입력하지 않습니다."
            : !s.receives ? sessionWords(s).label + ". 메시지를 받을 수 없습니다."
            : "입력 중인 글은 건드리지 않습니다. 다음에 입력을 보내거나 세션이 메시지함을 읽을 때 전달됩니다." + (s.queued ? " 지금 " + s.queued + "개가 기다립니다." : ""));
        compose.hidden = !s.receives;
        const name = (id: string) => id === "operator" ? "나" : id === s.id ? "이 세션" : others.find(o => o.id === id)?.title ?? "제거된 세션";
        const body = (m: Message) => !ended(m) ? m.text : others.find(o => o.id === m.from)?.phase === "unknown"
            ? "CCC가 결과를 확인할 수 없다고 알렸습니다." : "CCC가 작업이 끝났다고 알렸습니다.";
        const why = ({state,reason = ""}: Message) => state === "unconfirmed" ? "도구가 가져갔지만 읽었는지 알 수 없습니다. " + (unsure[reason] ?? "")
            : reasons[reason] ?? "";
        fill(messages,[view.messages,others.map(o => [o.id,o.title,o.phase])],() => view!.messages.length ? view!.messages.map(m => h("div",{class:"msgs-item"},
            h("div",{class:"msgs-row"},h("span",{class:"msgs-name"},name(m.from) + " → " + name(m.to)),badge(states[m.state],tones[m.state]),
                h("span",{class:"ui-quiet"},timeText(m.at))),
            m.reason && h("p",{class:"ui-problem"},why(m)),
            m.text === undefined ? quiet("본문은 남아 있지 않습니다.") : h("div",{class:"msgs-body"},body(m)))) : [quiet("주고받은 메시지가 없습니다.")]);

        const own = others.filter(o => o.relation === "child"), job = (c: Other, running: boolean) => c.job
            && (running ? c.phase === "running" : c.phase !== "running" && c.phase !== "cancelling");
        fill(children,[own,[...results]],() => own.length ? own.map(c => h("div",{class:"msgs-item"},
            h("div",{class:"msgs-row"},h("span",{class:"msgs-name"},c.title + " · " + nameOf(c.runtime)),
                stateBadge(c),
                keyed(button("열기",() => app.select({project:scope.project,session:c.id})),c.id),
                job(c,false) && keyed(button("결과",() => result(c.id)),c.id),
                job(c,true) && keyed(button("취소",() => { void cancel(c); }),c.id)),
            results.has(c.id) && h("div",{class:"msgs-body"},results.get(c.id)!))) : [quiet("만든 세션이 없습니다.")]);
        const runs = sessionWords({state:"running"}).label, busyChildren = own.filter(o => sessionWords(o).life === "running").length;
        setText(childNote,[own.length ? own.length + "개" : "",busyChildren ? busyChildren + "개 " + runs : ""].filter(Boolean).join(" · "));
        fill(helpers,s.subagents ?? [],() => s.subagents?.length ? [quiet("도구가 알린 내부 에이전트"),
            ...s.subagents.map(a => h("div",{class:"msgs-row"},h("span",{class:"msgs-name"},a.type || "이름 없음"),
                h("span",{class:"ui-quiet"},helperWords(a).label)))] : []);

        const connected = others.filter(o => o.linked), family = {parent:"부모",child:"자식"};
        setText(linkNote,connected.length ? connected.length + "개" : "");
        const none = s.receives ? "연결한 세션이 없습니다. 연결해야 세션끼리 메시지를 보낼 수 있습니다." : "이 세션은 연결할 수 없습니다.";
        fill(links,[connected,s.receives],() => connected.length ? connected.map(o => h("div",{class:"msgs-row"},
            h("span",{class:"msgs-name"},o.title + (o.relation ? " · " + family[o.relation] : "")),
            keyed(button("해제",() => { void link(o.id,false); }),o.id))) : [quiet(none)]);
        const candidates = others.filter(o => o.receives && !o.linked);
        linkForm.hidden = !s.receives;
        // An open list is left alone.
        const offered = [nobody,...candidates.map(o => ({value:o.id,label:o.title + (o.relation ? " · " + family[o.relation] : "")}))];
        if (document.activeElement !== peer && drawn.get(peer) !== JSON.stringify(offered)) {
            drawn.set(peer,JSON.stringify(offered));
            setOptions(peer,offered);
        }
        const create = s.delegates ? s.create : undefined;
        permitForm.hidden = !create;
        permitNote.hidden = !!create;
        setText(createNote,create ? create.enabled ? "허용" : "허용 안 함" : "");
        if (create && !edited) {
            boxOf(allowed).checked = create.enabled;
            depth.control.value = String(create.depth);
            count.control.value = String(create.children);
            for (const [id,row] of tools) boxOf(row).checked = create.runtimes.includes(id);
            for (const [id,row] of spots) boxOf(row).checked = create.environments.includes(id);
        }
        enable();
    }
    async function read() {
        if (!visible) return;
        abort?.abort();
        const mine = abort = new AbortController(), {project,session} = scope;
        if (!project || !session) { view = undefined; root.replaceChildren(empty("세션을 선택하세요.")); return; }
        try {
            const found = await app.request<View>("messageList",{project,session},mine.signal);
            if (mine.signal.aborted) return;
            view = found;
            unread.hidden = true;
            draw();
        } catch (error) {
            if (mine.signal.aborted) return;
            if (view) {
                unread.replaceChildren(failure(app,error,{again:read,check:read}) ?? "");
                unread.hidden = false;
                return;
            }
            root.replaceChildren(h("div",{class:"msgs"},failure(app,error),h("div",{class:"ui-actions"},button("다시 읽기",read))));
        }
    }
    /** Runs one change of the current session. True if the server confirmed it. */
    async function act<T>(what: string, done: string | ((value: T) => string),
        run: (send: Send, target: {project?: string; session?: string}) => Promise<T>): Promise<{value: T; told: boolean} | undefined> {
        const id = key(), {project,session} = scope;
        const title = project && session && app.sessionName?.(project,session);
        if (working.has(id)) return;
        working.add(id);
        draw();
        try {
            return await app.change({about:(title ? "‘" + title + "’ 세션의 " : "") + what,of:{project,session},
                done:typeof done === "string" ? () => done : done,run:send => run(send,{project,session})});
        }
        catch (error) {
            // The user has been told that the first attempt is unclear. Pressing again is a new one.
            if ((error as {code?: string}).code === "uncertain") requests.delete("task" + id);
            app.failed(error,{check:read});
            return undefined;
        }
        finally { working.delete(id); draw(); void read(); }
    }
    function requestId(kind: string, meaning: string) {
        const slot = kind + key(), earlier = requests.get(slot);
        if (earlier?.meaning === meaning) return earlier.id;
        const id = crypto.randomUUID();
        requests.set(slot,{meaning,id});
        return id;
    }
    /** Removes what was sent, unless the user went on writing. */
    function sent(id: string, field: "message" | "task", text: string) {
        requests.delete(field + id);
        const d = drafts.get(id);
        if (d?.[field] === text) d[field] = "";
        const element = field === "message" ? message : task;
        if (id === key() && element.value === text) element.value = "";
        enable();
    }
    async function sendMessage() {
        const text = message.value, id = key();
        if (await act("메시지","보냈습니다.",(send,target) => send("messageSend",{...target,text,requestId:requestId("message",text)}))) sent(id,"message",text);
    }
    async function startChild() {
        const text = task.value, id = key(), choice = {runtime:runtime.value,mode:mode.value,...(place.value ? {environment:place.value} : {})};
        const started = await act("작업 위임","시작했습니다.",(send,target) => send("delegateStart",
            {...target,...choice,task:text,requestId:requestId("task",JSON.stringify([text,choice]))}));
        if (started) sent(id,"task",text);
    }
    const link = (other: string, enabled: boolean) => act("세션 연결","바꿨습니다.",(send,target) => send("messageLink",{...target,other,enabled}));
    async function result(id: string) {
        const question = {};
        asked.set(id,question);
        try {
            const answer = await app.request<{result?: string; reading?: boolean}>("delegateResult",{project:scope.project,session:id});
            if (asked.get(id) !== question) return;
            results.set(id,answer.result || (answer.reading ? "결과를 읽는 중입니다." : "남긴 내용이 없습니다."));
            draw();
        } catch (error) { if (asked.get(id) === question) app.failed(error,{again:() => result(id)}); }
    }
    async function cancel(child: Other) {
        if (await app.confirm({title:"작업을 취소할까요?",text:child.title + "의 프로세스를 끝냅니다. 이미 바꾼 파일은 되돌리지 않습니다.",action:"작업 취소",danger:true}))
            await act("작업 " + child.title,"취소했습니다.",(send,{project}) => send("delegateCancel",{project,session:child.id}));
    }
    async function permit() {
        const chosen = (map: Map<string,HTMLElement>) => [...map].filter(([,row]) => boxOf(row).checked).map(([id]) => id);
        const create: Create = {enabled:boxOf(allowed).checked,depth:Number(depth.control.value),children:Number(count.control.value),
            runtimes:chosen(tools),environments:chosen(spots)};
        const local = (list?: string[]) => !!list?.includes("local"), id = key();
        const outside = create.enabled && local(create.environments) && !local(view?.session.create?.environments);
        const escapes = !!view && view.session.environment !== "local" && outside;
        if (escapes && !await app.confirm({title:"컨테이너 밖에서도 실행하게 할까요?",text:"이 세션이 만드는 자식은 컨테이너의 보호 없이 이 컴퓨터에서 바로 실행됩니다.",action:"허용",danger:true})) return;
        if (id !== key()) return;
        const done = ({reduced}: {reduced: boolean}) => reduced ? lessSaved : "저장했습니다.";
        const saved = await act("위임 권한",done,(send,target) => send<{reduced: boolean}>("delegatePermit",{...target,create}));
        if (!saved) return;
        if (saved.value.reduced && !saved.told) app.say(lessSaved);
        if (id !== key()) return;
        edited = false;
        void read();
    }
    const unwatch = app.onEvents(["message.changed","delegate.changed","session.started","session.ended","agent.activity"],(events,gap) => {
        if (gap || events.some(e => e.project === scope.project)) void read();
        // The server says so when the text that was still being read is there.
        for (const id of [...asked.keys()]) if (gap || events.some(e => e.type === "delegate.changed" && e.session === id)) void result(id);
    });
    enable();
    return {
        setVisible(next) { if (next === visible) return; visible = next; if (visible) void read(); else abort?.abort(); },
        setScope(next) {
            if (next.project === scope.project && next.session === scope.session) return;
            scope = next;
            view = undefined;
            unread.hidden = true;
            edited = false;
            results.clear();
            asked.clear();
            const d = drafts.get(key());
            message.value = d?.message ?? "";
            task.value = d?.task ?? "";
            root.replaceChildren(loading());
            void read();
        },
        dirty: () => edited || [...drafts.values()].some(d => d.message.trim() || d.task.trim()),
        dispose() { visible = false; abort?.abort(); unwatch(); root.replaceChildren(); },
    };
};
