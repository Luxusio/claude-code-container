import type { App, Panel, PanelModule, Scope } from "../app/contract";
import "./panel.css";

type State = "queued" | "received" | "processed" | "failed" | "undeliverable" | "unconfirmed";
interface Create { enabled: boolean; depth: number; children: number; runtimes: string[]; environments: string[] }
interface Known { id: string; title: string; runtime: string; state: string; phase?: string; mode?: "job" | "terminal"; receives: boolean }
interface Other extends Known { linked: boolean; relation?: "parent" | "child" }
interface Message { id: string; from: string; to: string; state: State; reason?: string; at: number; text?: string }
interface View {
    session: Known & {queued: number; delegates: boolean; create?: Create; environment?: string; parentMissing: boolean; subagents?: {id: string; type: string; state: string}[]};
    others: Other[];
    messages: Message[];
}
const runtimes: Record<string,string> = {claude:"Claude",codex:"Codex",antigravity:"Antigravity",shell:"Shell"};
/** An extension names its own runtimes. */
const nameOf = (runtime: string) => runtimes[runtime] ?? runtime;
const agents = ["claude","codex","antigravity"];
const places: Record<string,string> = {local:"이 컴퓨터",docker:"Docker"};
const states: Record<State,string> = {queued:"대기 중",received:"도구가 받음",processed:"처리함",failed:"처리하지 못함",undeliverable:"전달되지 않음",unconfirmed:"읽었는지 모름"};
const reasons: Record<string,string> = {ended:"읽기 전에 세션이 끝났습니다.",unlinked:"읽기 전에 연결이 해제되었습니다.",expired:"3일 동안 읽지 않아 지웠습니다.",lost:"서버가 바뀔 때 본문을 읽지 못했습니다. 다시 보내세요."};
const unsure: Record<string,string> = {ended:"확인하기 전에 세션이 끝났습니다.",unlinked:"확인하기 전에 연결이 해제되었습니다.",expired:"3일 동안 확인되지 않았습니다.",lost:"확인하기 전에 서버가 바뀌었습니다."};
const phases: Record<string,string> = {open:"열려 있음",running:"작업 중",completed:"완료",failed:"실패",cancelling:"취소하는 중",cancelled:"취소됨",unknown:"결과 미확인"};

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string | false | undefined)[]): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    Object.assign(element,props);
    for (const child of children) if (child) element.append(child);
    return element;
}
/** Unavailable buttons keep the keyboard focus, so they are marked instead of disabled. */
function button(text: string, run: () => void, className = "") {
    const element = h("button",{type:"button",className,onclick() { if (element.ariaDisabled !== "true") run(); }},text);
    return element;
}
const allow = (target: HTMLButtonElement, possible: boolean) => { target.ariaDisabled = String(!possible); };
/** Finds a button again after its list was drawn anew. */
const keyed = (target: HTMLButtonElement, id: string) => { target.dataset.row = id; return target; };
/** Written by CCC for the agent. IDs of other messages cannot start like this. */
const ended = (m: Message) => m.id.startsWith("ended:");
const when = (at: number) => new Date(at).toLocaleString("ko-KR",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
const phaseOf = (s: Known) => s.mode === "terminal" && s.phase === "completed" ? "끝남" : s.phase ? phases[s.phase] : s.state === "running" ? "열려 있음" : s.state === "exited" ? "끝남" : "상태 미확인";

export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, first: Scope): Panel => {
    let scope = first, visible = false, view: View | undefined, abort: AbortController | undefined, edited = false;
    /** Unsent text of every session. The fields themselves are never drawn again, so an open composition is safe. */
    const drafts = new Map<string,{message: string; task: string}>();
    /** A repeated attempt with the same content is the same request. */
    const requests = new Map<string,{meaning: string; id: string}>();
    const results = new Map<string,string>(), busy = new Set<string>();
    const key = () => scope.session ?? "";
    const draft = () => { const d = drafts.get(key()) ?? {message:"",task:""}; drafts.set(key(),d); return d; };
    const problem = (error: unknown) => { if ((error as {code?: string}).code !== "aborted" && (error as Error).name !== "AbortError") app.say((error as Error).message,"error"); };

    const empty = h("p",{className:"msgs-quiet"},"불러오는 중…"), channel = h("p",{className:"msgs-quiet"});
    const message = h("textarea",{ariaLabel:"보낼 메시지",maxLength:8192,placeholder:"이 세션에 보낼 메시지",oninput() { draft().message = message.value; enable(); }});
    const send = button("보내기",() => void sendMessage(),"msgs-main"), compose = h("div",{className:"msgs-list"},message,h("div",{className:"msgs-row"},send));
    const messages = h("div",{className:"msgs-list"}), children = h("div",{className:"msgs-list"}), helpers = h("div",{className:"msgs-list"}), links = h("div",{className:"msgs-list"});
    const task = h("textarea",{ariaLabel:"자식 세션이 할 일",maxLength:8192,placeholder:"자식 세션이 할 일",oninput() { draft().task = task.value; enable(); }});
    const option = (value: string, text: string) => h("option",{value},text);
    const runtime = h("select",{ariaLabel:"도구",onchange:enable},...agents.map(id => option(id,runtimes[id])));
    const mode = h("select",{ariaLabel:"방식",onchange:enable},option("job","한 번 실행"),option("terminal","대화형 터미널"));
    const place = h("select",{ariaLabel:"실행 위치"},option("","부모와 같은 곳"),...Object.entries(places).map(([id,name]) => option(id,name)));
    const start = button("자식 만들기",() => void startChild(),"msgs-main"), startNote = h("p",{className:"msgs-warn"});
    const peer = h("select",{ariaLabel:"연결할 세션",onchange:enable}), connect = button("연결",() => void link(peer.value,true));
    const linkForm = h("div",{className:"msgs-row"},peer,connect);
    const check = (name: string) => h("input",{type:"checkbox",name,onchange:touched});
    const allowed = check("enabled"), depth = h("input",{type:"number",required:true,min:"0",max:"3",oninput:touched}), count = h("input",{type:"number",required:true,min:"0",max:"8",oninput:touched});
    const runtimeBoxes = new Map(agents.map(id => [id,check(id)])), placeBoxes = new Map(Object.keys(places).map(id => [id,check(id)]));
    const save = button("권한 저장",() => void permit()), permitNote = h("p",{className:"msgs-quiet"},"이 세션은 스스로 다른 세션을 만들 수 없습니다. 위에서 직접 만들 수 있습니다.");
    const boxes = (map: Map<string,HTMLInputElement>, names: Record<string,string>) => [...map].map(([id,box]) => h("label",{},box,names[id]));
    const permitForm = h("fieldset",{},h("label",{},allowed,"다른 세션을 만들 수 있음"),
        h("div",{className:"msgs-row"},h("label",{},"아래로 ",depth,"단계"),h("label",{},"동시에 ",count,"개")),
        h("div",{className:"msgs-row"},...boxes(runtimeBoxes,runtimes)),h("div",{className:"msgs-row"},...boxes(placeBoxes,places)),
        h("p",{className:"msgs-quiet"},"줄이면 이 세션의 자식에게도 바로 적용됩니다. 이미 실행 중인 세션은 계속됩니다. 다시 늘려도 이미 있는 자식의 권한은 늘지 않습니다. 부모 세션보다 많이 허용할 수는 없습니다."),h("div",{className:"msgs-row"},save));
    /** Closed until the user needs it. The note says what is inside. */
    const part = (name: string, note: HTMLElement, ...inside: HTMLElement[]) => h("details",{},h("summary",{},name,note),h("section",{},...inside));
    const childNote = h("small"), linkNote = h("small"), createNote = h("small");
    const content = h("div",{className:"msgs"},
        h("section",{},channel,compose,messages,h("p",{className:"msgs-quiet"},"본문은 전달되면 디스크에서 지웁니다. 전달된 메시지는 서버를 다시 시작하면 상태만 남습니다.")),
        part("자식 세션",childNote,children,helpers,task,h("div",{className:"msgs-row"},runtime,mode,place,start),startNote),
        part("메시지 연결",linkNote,links,linkForm),
        part("만들기 권한",createNote,permitNote,permitForm));
    root.replaceChildren(empty);

    const drawn = new Map<HTMLElement,string>();
    /** Equal content stays in place, with its focus and selection. */
    function fill(target: HTMLElement, data: unknown, build: () => (Node | string)[]) {
        const now = JSON.stringify(data);
        if (drawn.get(target) === now) return;
        drawn.set(target,now);
        const focused = target.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
        target.replaceChildren(...build());
        if (!focused) return;
        // The same action of the same row, another one of that row, or at least this list.
        const row = [...target.querySelectorAll<HTMLElement>("[data-row]")].filter(b => b.dataset.row === focused.dataset.row);
        target.tabIndex = -1;
        (row.find(b => b.textContent === focused.textContent) ?? row.at(-1) ?? target).focus({preventScroll:true});
    }
    function touched() { edited = true; enable(); }
    function enable() {
        const own = busy.has(key());
        allow(send,!own && !!message.value.trim());
        const interactive = mode.value === "terminal" && runtime.value === "antigravity";
        startNote.textContent = interactive ? "Antigravity는 한 번 실행만 할 수 있습니다." : "";
        allow(start,!own && !!task.value.trim() && !interactive);
        allow(connect,!own && !!peer.value);
        allow(save,!own && edited && depth.checkValidity() && count.checkValidity());
    }
    function draw() {
        if (!view) return;
        const {session:s,others} = view;
        if (!content.isConnected) root.replaceChildren(content);
        const live = s.phase === "open" || s.phase === "running";
        channel.textContent = !["claude","codex"].includes(s.runtime) ? nameOf(s.runtime) + "에는 메시지를 받을 통로가 없습니다. CCC가 터미널에 대신 입력하지 않습니다."
            : !live ? "끝난 세션입니다. 메시지를 받을 수 없습니다."
            : "입력 중인 글은 건드리지 않습니다. 다음에 입력을 보내거나 세션이 메시지함을 읽을 때 전달됩니다." + (s.queued ? " 지금 " + s.queued + "개가 기다립니다." : "");
        compose.hidden = !s.receives;
        const name = (id: string) => id === "operator" ? "나" : id === s.id ? "이 세션" : others.find(o => o.id === id)?.title ?? "제거된 세션";
        fill(messages,[view.messages,others.map(o => [o.id,o.title,o.phase])],() => view!.messages.length ? view!.messages.map(m => h("div",{className:"msgs-item"},
            h("div",{className:"msgs-row"},h("span",{className:"msgs-name"},name(m.from) + " → " + name(m.to)),h("span",{className:"msgs-state msgs-" + m.state},states[m.state]),h("span",{className:"msgs-quiet"},when(m.at))),
            m.reason && h("p",{className:"msgs-warn"},m.state === "unconfirmed" ? "도구가 가져갔지만 읽었는지 알 수 없습니다. " + (unsure[m.reason] ?? "") : reasons[m.reason] ?? ""),
            m.text === undefined ? h("p",{className:"msgs-quiet"},"본문은 남아 있지 않습니다.") : h("div",{className:"msgs-body"},!ended(m) ? m.text : others.find(o => o.id === m.from)?.phase === "unknown" ? "CCC가 결과를 확인할 수 없다고 알렸습니다." : "CCC가 작업이 끝났다고 알렸습니다."))) : [h("p",{className:"msgs-quiet"},"주고받은 메시지가 없습니다.")]);

        const own = others.filter(o => o.relation === "child");
        fill(children,[own,[...results]],() => own.length ? own.map(c => h("div",{className:"msgs-item"},
            h("div",{className:"msgs-row"},h("span",{className:"msgs-name"},c.title + " · " + nameOf(c.runtime)),h("span",{className:"msgs-state" + (c.phase === "failed" ? " msgs-failed" : "")},phaseOf(c)),
                keyed(button("열기",() => app.select({project:scope.project,session:c.id})),c.id),
                c.mode === "job" && c.phase !== "running" && c.phase !== "cancelling" && keyed(button("결과",() => void result(c.id)),c.id),
                c.mode === "job" && c.phase === "running" && keyed(button("취소",() => void cancel(c)),c.id)),
            results.has(c.id) && h("div",{className:"msgs-body"},results.get(c.id)!))) : [h("p",{className:"msgs-quiet"},"만든 세션이 없습니다.")]);
        const busyChildren = own.filter(o => o.phase === "running").length;
        childNote.textContent = [own.length ? own.length + "개" : "",busyChildren ? busyChildren + "개 작업 중" : ""].filter(Boolean).join(" · ");
        fill(helpers,s.subagents ?? [],() => s.subagents?.length ? [h("p",{className:"msgs-quiet"},"도구가 알린 내부 에이전트"),...s.subagents.map(a => h("div",{className:"msgs-row"},h("span",{className:"msgs-name"},a.type || "이름 없음"),h("span",{className:"msgs-quiet"},a.state === "running" ? "실행 중" : "끝남")))] : []);

        const connected = others.filter(o => o.linked), family = {parent:"부모",child:"자식"};
        linkNote.textContent = connected.length ? connected.length + "개" : "";
        fill(links,[connected,s.receives],() => connected.length ? connected.map(o => h("div",{className:"msgs-row"},h("span",{className:"msgs-name"},o.title + (o.relation ? " · " + family[o.relation] : "")),
            keyed(button("해제",() => void link(o.id,false)),o.id))) : [h("p",{className:"msgs-quiet"},s.receives ? "연결한 세션이 없습니다. 연결해야 세션끼리 메시지를 보낼 수 있습니다." : "이 세션은 연결할 수 없습니다.")]);
        const candidates = others.filter(o => o.receives && !o.linked);
        linkForm.hidden = !s.receives;
        if (document.activeElement !== peer) {
            const chosen = peer.value;
            fill(peer,candidates.map(o => [o.id,o.title]),() => [option("","세션 선택"),...candidates.map(o => option(o.id,o.title + (o.relation ? " · " + family[o.relation] : "")))]);
            peer.value = candidates.some(o => o.id === chosen) ? chosen : "";
        }
        const create = s.delegates ? s.create : undefined;
        permitForm.hidden = !create;
        permitNote.hidden = !!create;
        createNote.textContent = create ? create.enabled ? "허용" : "허용 안 함" : "";
        if (create && !edited) {
            allowed.checked = create.enabled;
            depth.value = String(create.depth);
            count.value = String(create.children);
            for (const [id,box] of runtimeBoxes) box.checked = create.runtimes.includes(id);
            for (const [id,box] of placeBoxes) box.checked = create.environments.includes(id);
        }
        enable();
    }
    async function read() {
        if (!visible) return;
        abort?.abort();
        const mine = abort = new AbortController(), {project,session} = scope;
        if (!project || !session) { view = undefined; root.replaceChildren(empty); empty.textContent = "세션을 선택하세요."; return; }
        try {
            const found = await app.request<View>("messageList",{project,session},mine.signal);
            if (mine.signal.aborted) return;
            view = found;
            draw();
        } catch (error) {
            if (mine.signal.aborted) return;
            if (view) return problem(error);
            root.replaceChildren(empty);
            empty.replaceChildren((error as Error).message + " ",button("다시 시도",() => void read()));
        }
    }
    /** Runs one change of the current session. True if the server confirmed it. */
    async function act<T>(run: (target: {project?: string; session?: string}) => Promise<T>): Promise<{value: T} | undefined> {
        const id = key();
        if (busy.has(id)) return;
        busy.add(id);
        draw();
        try { return {value:await run({project:scope.project,session:scope.session})}; }
        catch (error) {
            // The user has been told that the first attempt is unclear. Pressing again is a new one.
            if ((error as {code?: string}).code === "uncertain") requests.delete("task" + id);
            problem(error);
            return undefined;
        }
        finally { busy.delete(id); draw(); void read(); }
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
        if (await act(target => app.request("messageSend",{...target,text,requestId:requestId("message",text)}))) sent(id,"message",text);
    }
    async function startChild() {
        const text = task.value, id = key(), choice = {runtime:runtime.value,mode:mode.value,...(place.value ? {environment:place.value} : {})};
        if (await act(target => app.request("delegateStart",{...target,...choice,task:text,requestId:requestId("task",JSON.stringify([text,choice]))}))) sent(id,"task",text);
    }
    const link = (other: string, enabled: boolean) => act(target => app.request("messageLink",{...target,other,enabled}));
    async function result(id: string) {
        try {
            const {result:text} = await app.request<{result?: string}>("delegateResult",{project:scope.project,session:id});
            results.set(id,text || "남긴 내용이 없습니다.");
            draw();
        } catch (error) { problem(error); }
    }
    async function cancel(child: Other) {
        if (await app.confirm({title:"작업을 취소할까요?",text:child.title + "의 프로세스를 끝냅니다. 이미 바꾼 파일은 되돌리지 않습니다.",action:"작업 취소",danger:true}))
            await act(({project}) => app.request("delegateCancel",{project,session:child.id}));
    }
    async function permit() {
        const chosen = (map: Map<string,HTMLInputElement>) => [...map].filter(([,box]) => box.checked).map(([id]) => id);
        const create: Create = {enabled:allowed.checked,depth:Number(depth.value),children:Number(count.value),runtimes:chosen(runtimeBoxes),environments:chosen(placeBoxes)};
        const id = key(), escapes = !!view && view.session.environment !== "local" && create.enabled && create.environments.includes("local") && !view.session.create?.environments.includes("local");
        if (escapes && !await app.confirm({title:"컨테이너 밖에서도 실행하게 할까요?",text:"이 세션이 만드는 자식은 컨테이너의 보호 없이 이 컴퓨터에서 바로 실행됩니다.",action:"허용",danger:true})) return;
        if (id !== key()) return;
        const saved = await act(target => app.request<{reduced: boolean}>("delegatePermit",{...target,create}));
        if (!saved) return;
        if (saved.value.reduced) app.say("부모 세션에 없는 권한은 줄여서 저장했습니다. 더 허용하려면 부모 세션의 권한을 먼저 늘리세요.");
        if (id !== key()) return;
        edited = false;
        void read();
    }
    const unwatch = app.onEvents(["message.changed","delegate.changed","session.started","session.ended"],(events,gap) => {
        if (gap || events.some(e => e.project === scope.project)) void read();
    });
    enable();
    return {
        setVisible(next) { if (next === visible) return; visible = next; if (visible) void read(); else abort?.abort(); },
        setScope(next) {
            if (next.project === scope.project && next.session === scope.session) return;
            scope = next;
            view = undefined;
            edited = false;
            results.clear();
            const d = drafts.get(key());
            message.value = d?.message ?? "";
            task.value = d?.task ?? "";
            empty.textContent = "불러오는 중…";
            root.replaceChildren(empty);
            void read();
        },
        dirty: () => edited || [...drafts.values()].some(d => d.message.trim() || d.task.trim()),
        dispose() { visible = false; abort?.abort(); unwatch(); root.replaceChildren(); },
    };
};
