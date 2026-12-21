import { RequestError, type PanelModule } from "../app/contract";

interface Live { id: string; project: string; projectName: string; title: string }
interface State {
    id: string; release: string; startedAt: number; now: number; pid: number; node: string; system: string;
    owner: {state: "running"; release?: string; protocol: number} | {state: "absent" | "silent" | "incompatible"};
    sessions: Live[];
    /** Finished sessions whose output is still kept. */
    ended: number;
    update?: {version: string};
    login: "on" | "off" | "other" | "blocked" | "stale" | "unknown" | "unsupported";
}
const logins: Record<State["login"], string> = {
    on:"다음 로그인부터 CCC 서버가 자동으로 시작됩니다. 지금 실행 중인 서버는 그대로 둡니다.",
    off:"꺼져 있습니다. 필요할 때 프로젝트 폴더에서 ccc agent serve로 시작합니다.",
    other:"다른 위치에 설치된 CCC를 시작하도록 저장되어 있습니다. 껐다가 다시 켜면 지금 CCC로 바뀝니다.",
    blocked:"macOS 시스템 설정에서 꺼져 있습니다. 껐다가 다시 켜거나 시스템 설정의 로그인 항목을 확인하세요.",
    stale:"저장된 Node.js가 없어져 다음 로그인에 시작되지 않습니다. 껐다가 다시 켜면 지금 Node.js로 바뀝니다.",
    unknown:"현재 설정을 읽지 못했습니다.",
    unsupported:"이 운영체제에서는 아직 지원하지 않습니다.",
};
// Style sheets of all panels share one page, so every name starts with `sys-`. `plain` and `primary` belong to the page.
const style = `.sys-panel{height:100%;overflow:auto;padding:24px clamp(16px,3vw,48px);box-sizing:border-box;line-height:1.55}
.sys-panel>*{max-width:690px}.sys-panel :is(h2,p,dl,dd,ul){margin:0}.sys-panel h2{font-size:15px}
.sys-panel section{padding:16px 0;border-bottom:1px solid var(--border,#38383b)}
.sys-panel dl{display:grid;grid-template-columns:minmax(90px,140px) minmax(0,1fr);gap:7px 14px;align-items:baseline;margin-top:10px}
.sys-panel dt,.sys-panel small{color:var(--muted,#a2a2a7)}.sys-panel small{font-size:12px}.sys-panel dd{overflow-wrap:anywhere}
.sys-panel .sys-line{display:flex;align-items:center;flex-wrap:wrap;gap:8px}.sys-panel .sys-grow{flex:1 1 220px;min-width:0}
.sys-panel ul{padding:8px 0 0;list-style:none}.sys-panel li button{padding:3px 0;color:inherit;background:none;border:0;font:inherit;text-decoration:underline;text-underline-offset:3px;cursor:pointer}
.sys-panel .sys-actions{padding-top:14px}.sys-panel .sys-news{padding:12px 14px;margin-top:12px;border:1px solid var(--border,#48484d);border-radius:8px}
.sys-panel [hidden]{display:none}.sys-panel [aria-disabled=true]{opacity:.5;cursor:default}
.sys-panel .sys-status:not(:empty){padding-top:12px}.sys-panel .sys-bad{color:var(--red,#ff9185)}
.sys-panel input[type=checkbox]{width:17px;height:17px;accent-color:#bbb}`;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, name = "", ...children: (Node | string)[]) {
    const element = document.createElement(tag);
    if (name) element.className = name;
    element.append(...children);
    return element;
}
function button(text: string, run: () => unknown, name = "plain") {
    const element = make("button",name,text);
    element.type = "button";
    element.onclick = () => void run();
    return element;
}
function duration(milliseconds: number) {
    const minutes = Math.max(0,Math.floor(milliseconds / 60000)), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
    return days ? days + "일 " + hours % 24 + "시간" : hours ? hours + "시간 " + minutes % 60 + "분" : minutes ? minutes + "분" : "1분 미만";
}
/** Unchanged text keeps its node, so a screen reader does not repeat it. */
function put(element: Element, text: string) { if (element.textContent !== text) element.textContent = text; }
const pause = (milliseconds: number) => new Promise(done => setTimeout(done,milliseconds));
/** The server may have carried out the request although no answer arrived. */
const lost = (error: unknown) => !(error instanceof RequestError) || ["offline","unconfirmed"].includes(error.code);

export const mount: PanelModule["mount"] = (root, app) => {
    const page = make("div","sys-panel");
    root.append(make("style","",style),page);
    let visible = false, disposed = false, busy = false, turn = 0;
    let state: State | undefined, message = "", bad = false, blocking: Live[] = [];

    function say(text: string, problem = false, sessions: Live[] = []) { message = text; bad = problem; blocking = sessions; draw(); }
    /** Entries stay the same elements, so the keyboard focus survives a new state. */
    function sessionList() {
        const root = make("ul"), entries = new Map<string,{row: HTMLLIElement; open: HTMLButtonElement}>();
        return {root,show(sessions: Live[]) {
            root.hidden = !sessions.length;
            for (const [id,{row}] of entries) if (!sessions.some(s => s.id === id)) { row.remove(); entries.delete(id); }
            for (const s of sessions) {
                let entry = entries.get(s.id);
                if (!entry) {
                    const open = button("",() => app.select({project:s.project,session:s.id}),"");
                    entries.set(s.id,entry = {open,row:make("li","",open)});
                    root.append(entry.row);
                }
                put(entry.open,s.projectName + " · " + s.title);
            }
        }};
    }
    function facts(...rows: [string, Node][]) { return make("dl","",...rows.flatMap(([name,value]) => [make("dt","",name),make("dd","",value)])); }

    const status = make("p","sys-status");
    status.setAttribute("role","status");
    const blocked = sessionList(), running = sessionList();
    const again = button("다시 확인",() => load());
    const news = make("strong"), apply = button("다시 시작해서 적용",() => restart(),"primary");
    const notice = make("div","sys-news sys-line",make("div","sys-grow",news,make("p","","서버를 다시 시작하면 적용됩니다.")),apply);
    const version = make("span"), uptime = make("span"), environment = make("span"), terminals = make("span"), count = make("span"), login = make("small");
    const plain = button("다시 시작",() => restart()), off = button("서버 끄기",() => stopServer());
    const copy = button("링크 복사",async () => {
        try { await navigator.clipboard.writeText(location.origin + location.pathname); say("링크를 복사했습니다. 이 컴퓨터의 셸을 열 수 있는 링크이니 공유하지 마세요."); }
        catch { say("복사하지 못했습니다. 주소창의 주소를 복사하세요.",true); }
    });
    const toggle = make("input");
    toggle.type = "checkbox";
    toggle.onchange = () => void setLogin(toggle.checked);
    const details = make("div","",
        make("section","",facts(["버전",version],["주소",make("span","sys-line",location.origin,copy)],["실행 시간",uptime],["환경",environment]),
            make("p","sys-line sys-actions",plain,off,make("small","","실행 중인 세션은 끝나지 않습니다."))),
        make("section","",make("h2","","터미널 관리"),make("p","",make("small","","서버와 따로 실행되어 서버를 다시 시작해도 세션을 유지합니다.")),
            facts(["상태",terminals],["실행 중인 세션",count]),running.root),
        make("section","",make("label","sys-line",toggle,make("strong","","로그인할 때 시작")),make("p","",login)));
    page.append(make("h2","","서버"),notice,status,blocked.root,again,details);

    function draw() {
        if (disposed) return;
        status.classList.toggle("sys-bad",bad);
        put(status,message);
        blocked.show(blocking);
        again.hidden = Boolean(state) || !message;
        details.hidden = !state;
        const moved = !state?.update && document.activeElement === apply;
        notice.hidden = !state?.update;
        if (!state) return;
        const {owner,sessions,update} = state;
        if (update) put(news,update.version === state.release ? "CCC가 다시 설치되었습니다" : "CCC " + update.version + " 설치됨");
        plain.hidden = Boolean(update);
        if (moved) plain.focus();
        // Not `disabled`: that would take the keyboard focus away from the control in use.
        for (const control of [apply,plain,off]) control.setAttribute("aria-disabled",String(busy));
        put(version,state.release);
        put(uptime,duration(state.now - state.startedAt));
        put(environment,"Node.js " + state.node + " · " + state.system + " · PID " + state.pid);
        put(terminals,owner.state === "running" ? (owner.release ? "버전 " + owner.release : "이전 버전")
                + (owner.release === state.release ? "" : ". 실행 중이거나 끝난 세션이 목록에 없을 때 서버를 다시 시작하면 바뀝니다.")
            : owner.state === "absent" ? "실행 중이 아님. 첫 세션을 열면 시작합니다."
            : owner.state === "incompatible" ? (update ? "새로 설치한 버전입니다. 서버를 다시 시작하면 연결됩니다." : "이 서버와 연결할 수 없는 다른 버전입니다. 세션은 계속 실행 중일 수 있습니다.")
            : "응답하지 않음. 세션은 계속 실행 중일 수 있습니다.");
        put(count,owner.state === "silent" || owner.state === "incompatible" ? "확인할 수 없음" : sessions.length + "개");
        running.show(sessions);
        if (!busy) toggle.checked = !["off","unknown","unsupported"].includes(state.login);
        toggle.disabled = state.login === "unsupported" || state.login === "unknown";
        put(login,logins[state.login]);
    }
    async function load() {
        const mine = ++turn;
        try {
            const next = await app.request<State>("systemState");
            if (mine !== turn || disposed) return;
            if (next.id !== state?.id) { message = ""; blocking = []; } // about an earlier server
            state = next;
            draw();
        } catch (error) {
            if (mine === turn && visible && !disposed) say(lost(error) ? "서버에 연결하지 못했습니다." : (error as Error).message,true);
        }
    }
    async function setLogin(on: boolean) {
        if (busy) { toggle.checked = !on; return; }
        busy = true;
        draw();
        try {
            const {login} = await app.request<{login: State["login"]}>("systemLogin",{on});
            if (state) state.login = login;
            message = "";
        } catch (error) { message = lost(error) ? "바뀌었는지 확인하지 못했습니다." : (error as Error).message; bad = true; }
        busy = false;
        draw();
        if (message) void load();
    }
    async function stopServer() {
        if (busy) return;
        busy = true;
        if (await app.confirm({title:"서버를 끌까요?",text:"실행 중인 세션은 계속되지만 이 화면은 쓸 수 없습니다. 다시 열려면 프로젝트 폴더에서 ccc agent serve를 실행하세요.",action:"서버 끄기"})) {
            try { await app.request("systemStop"); say("서버를 껐습니다. 다시 열려면 프로젝트 폴더에서 ccc agent serve를 실행하세요."); }
            catch (error) { say(lost(error) ? "서버가 꺼졌는지 확인하지 못했습니다." : (error as Error).message,true); }
        }
        busy = false;
        draw();
    }
    async function restart() {
        if (!state || busy) return;
        const {id,release,sessions,update,ended} = state;
        const text = (sessions.length ? "실행 중인 세션 " + sessions.length + "개는 계속됩니다. " : "")
            + "이 화면은 잠시 끊겼다가 다시 연결됩니다."
            + (update && !sessions.length && ended ? " 끝난 세션의 화면 기록은 지워질 수 있습니다." : "");
        busy = true;
        if (!await app.confirm({title:"서버를 다시 시작할까요?",text,action:"다시 시작"})) { busy = false; return; }
        say("다시 시작하는 중입니다.");
        try { await app.request("systemRestart",{requestId:crypto.randomUUID()}); }
        catch (error) {
            if (!lost(error)) {
                busy = false;
                return say((error as Error).message,true,(error as RequestError & {details?: {sessions?: Live[]}}).details?.sessions);
            }
        }
        let next: State | undefined;
        for (const end = Date.now() + 40000; Date.now() < end && visible && !disposed; await pause(500)) {
            next = await app.request<State>("systemState").catch(() => undefined);
            if (next && next.id !== id) break;
        }
        busy = false;
        if (!visible) { message = ""; return; }
        if (next) state = next;
        if (next && next.id !== id) say("서버를 다시 시작했습니다." + (next.release === release ? "" : " 새 버전의 화면을 쓰려면 이 페이지를 새로고침하세요."));
        else say(next ? "서버가 바뀌지 않았습니다. 지금 서버는 계속 실행 중입니다."
            : "서버가 다시 연결되지 않습니다. 프로젝트 폴더에서 ccc agent serve를 실행하고 출력된 링크를 여세요. 세션은 계속 실행 중입니다.",true);
    }
    const stop = app.onEvents(["system.update","session.started","session.ended"],() => { if (visible && !busy) void load(); });
    return {
        setVisible(next) {
            if (next === visible) return;
            visible = next;
            if (visible && !busy) void load();
        },
        dispose() { disposed = true; visible = false; stop(); root.replaceChildren(); },
    };
};
