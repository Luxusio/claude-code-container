import "./panel.css";
import { RequestError, type PanelModule, type Send } from "../app/contract";
import { explain } from "../app/errors";
import { button, h, loading, notice, row, section, setButton, toggle, type ButtonOptions, type Child, type NoticeContent } from "../ui";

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
function duration(milliseconds: number) {
    const minutes = Math.max(0,Math.floor(milliseconds / 60000)), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
    return days ? days + "일 " + hours % 24 + "시간" : hours ? hours + "시간 " + minutes % 60 + "분" : minutes ? minutes + "분" : "1분 미만";
}
/** Unchanged text keeps its node, so a screen reader does not repeat it. */
function put(element: Element, text: string) { if (element.textContent !== text) element.textContent = text; }
const pause = (milliseconds: number) => new Promise(done => setTimeout(done,milliseconds));
/** The server may have carried out the request although no answer arrived. */
const lost = (error: unknown) => error instanceof RequestError && (error.kind === "unsure" || error.code === "offline");
const waiting = "앞선 작업이 끝나면 누를 수 있습니다.", startAgain = "프로젝트 폴더에서 ccc agent serve를 실행하세요.";

function terminalText({owner,release,update}: State) {
    if (owner.state === "running") return (owner.release ? "버전 " + owner.release : "이전 버전")
        + (owner.release === release ? "" : ". 실행 중이거나 끝난 세션이 목록에 없을 때 서버를 다시 시작하면 바뀝니다.");
    if (owner.state === "absent") return "실행 중이 아님. 첫 세션을 열면 시작합니다.";
    if (owner.state === "silent") return "응답하지 않음. 세션은 계속 실행 중일 수 있습니다.";
    return update ? "새로 설치한 버전입니다. 서버를 다시 시작하면 연결됩니다."
        : "이 서버와 연결할 수 없는 다른 버전입니다. 세션은 계속 실행 중일 수 있습니다.";
}

export const mount: PanelModule["mount"] = (root, app) => {
    let visible = false, disposed = false, busy = false, turn = 0;
    let state: State | undefined, pressed: HTMLButtonElement | undefined;

    /** Entries stay the same elements, so the keyboard focus survives a new state. */
    function sessionList() {
        const root = h("div",{class:"sys-sessions",hidden:true}), entries = new Map<string,{text: string; row: HTMLElement}>();
        return {root,show(sessions: Live[]) {
            root.hidden = !sessions.length;
            for (const [id,{row}] of entries) if (!sessions.some(s => s.id === id)) {
                row.remove();
                entries.delete(id);
            }
            for (const {id,project,projectName,title} of sessions) {
                const text = JSON.stringify([projectName,title]), old = entries.get(id);
                if (old?.text === text) continue;
                const made = row({title,detail:projectName,tone:"good",state:"실행 중",open:() => app.select({project,session:id})});
                if (old) old.row.replaceWith(made);
                else root.append(made);
                entries.set(id,{text,row:made});
            }
        }};
    }
    /** While something runs, the other buttons say that they have to wait. */
    function act(label: string, run: () => unknown, options: ButtonOptions = {}) {
        const made: HTMLButtonElement = button(label,() => { pressed = made; return run(); },options);
        return made;
    }
    const facts = (...rows: [string, Child][]) => h("dl",{},...rows.flatMap(([name,value]) => [h("dt",{},name),h("dd",{},value)]));

    const status = h("p",{class:"sys-status",attrs:{role:"status"}}), wrong = h("div",{class:"sys-wrong"},loading());
    const blocked = sessionList(), running = sessionList();
    const apply = act("다시 시작해서 적용",() => restart(),{kind:"main"}), news = h("h3");
    const update = h("div",{class:"sys-news",hidden:true},h("div",{},news,h("p",{},"서버를 다시 시작하면 적용됩니다.")),apply);
    const version = h("span"), uptime = h("span"), environment = h("span"), terminals = h("span"), count = h("span");
    const plain = act("다시 시작",() => restart()), off = act("서버 끄기",() => stopServer(),{kind:"quiet"});
    off.classList.add("sys-off");
    const copy = button("링크 복사",async () => {
        try {
            await navigator.clipboard.writeText(location.origin + location.pathname);
            say("링크를 복사했습니다. 이 컴퓨터의 셸을 열 수 있는 링크이니 공유하지 마세요.");
        } catch { tell({kind:"state",title:"복사하지 못했습니다",text:"주소창의 주소를 복사하세요."}); }
    });
    const login = h("p",{class:"ui-quiet sys-login"}), start = toggle("컴퓨터에 로그인하면 CCC 서버도 시작",{onchange:setLogin});
    const box = start.querySelector("input")!;
    const details = h("div",{hidden:true},
        section("CCC 서버",[facts(["버전",version],["주소",h("span",{class:"sys-line"},location.origin,copy)],["실행 시간",uptime],["환경",environment]),
            h("div",{class:"ui-actions"},plain,h("span",{class:"ui-quiet"},"실행 중인 세션은 끝나지 않습니다."),off)]),
        section("터미널 관리",[facts(["상태",terminals],["실행 중인 세션",count]),running.root],
            {hint:"서버와 따로 실행되어 서버를 다시 시작해도 세션을 유지합니다."}),
        section("로그인할 때 시작",[start,login]));
    root.replaceChildren(h("div",{class:"sys-panel"},update,status,wrong,blocked.root,details));

    function clear() {
        put(status,"");
        wrong.replaceChildren();
        blocked.show([]);
    }
    function say(text: string) {
        put(status,text);
        wrong.replaceChildren();
        blocked.show([]);
    }
    function tell(content: NoticeContent, again?: () => unknown) {
        clear();
        wrong.append(notice(content,{again,check:refresh,...(state ? {close:clear} : {})}));
    }
    /** The sessions that stand in the way are listed below the reason. */
    function failed(error: unknown, again?: () => unknown) {
        const shown = explain(error);
        if (!shown) return;
        tell(shown,again);
        if (error instanceof RequestError) blocked.show((error.details as {sessions?: Live[]} | undefined)?.sessions ?? []);
    }

    function draw() {
        if (disposed || !state) return;
        details.hidden = false;
        const moved = !state.update && document.activeElement === apply;
        update.hidden = !state.update;
        if (state.update) put(news,state.update.version === state.release ? "CCC가 다시 설치되었습니다" : "CCC " + state.update.version + " 설치됨");
        plain.hidden = Boolean(state.update);
        if (moved) plain.focus();
        for (const control of [apply,plain,off]) setButton(control,{blocked:busy && control !== pressed ? waiting : ""});
        put(version,state.release);
        put(uptime,duration(state.now - state.startedAt));
        put(environment,"Node.js " + state.node + " · " + state.system + " · PID " + state.pid);
        put(terminals,terminalText(state));
        const unknown = state.owner.state === "silent" || state.owner.state === "incompatible";
        put(count,unknown ? "확인할 수 없음" : state.sessions.length + "개");
        running.show(state.sessions);
        if (!busy) box.checked = !["off","unknown","unsupported"].includes(state.login);
        // Where it cannot be changed, the text alone says why.
        start.hidden = state.login === "unsupported" || state.login === "unknown";
        put(login,logins[state.login]);
    }
    /** Tells whether the present state is shown now. */
    async function load(): Promise<boolean> {
        const mine = ++turn;
        try {
            const next = await app.request<State>("systemState");
            if (mine !== turn || disposed) return false;
            // What was said before is about an earlier server.
            if (next.id !== state?.id) clear();
            state = next;
            draw();
            return true;
        } catch (error) {
            if (mine === turn && visible && !disposed) failed(error,refresh);
            return false;
        }
    }
    async function refresh() { if (await load()) clear(); }
    async function setLogin(on: boolean) {
        if (busy) {
            box.checked = !on;
            return;
        }
        busy = true;
        pressed = undefined;
        draw();
        let problem: unknown;
        try {
            const {value:{login}} = await app.change({about:"로그인할 때 서버 시작",done:() => on ? "켰습니다." : "껐습니다.",
                run:send => send<{login: State["login"]}>("systemLogin",{on})});
            if (state) state.login = login;
            clear();
        } catch (error) { problem = error; }
        busy = false;
        draw();
        if (problem === undefined) return;
        await load();
        failed(problem);
    }
    async function stopServer() {
        if (busy) return;
        busy = true;
        draw();
        const text = "실행 중인 세션은 계속되지만 이 화면은 쓸 수 없습니다. 다시 열려면 " + startAgain;
        if (await app.confirm({title:"서버를 끌까요?",text,action:"서버 끄기"})) {
            try {
                // Without a server the footer says so wherever the user is.
                await app.change({about:"서버 끄기",done:() => undefined,run:send => send("systemStop")});
                say("서버를 껐습니다. 다시 열려면 " + startAgain);
            } catch (error) { failed(error); }
        }
        busy = false;
        draw();
    }
    async function restart() {
        if (!state || busy) return;
        busy = true;
        draw();
        await replaceServer(state);
        busy = false;
        draw();
    }
    async function replaceServer({id,release,sessions,update,ended}: State) {
        const text = (sessions.length ? "실행 중인 세션 " + sessions.length + "개는 계속됩니다. " : "")
            + "이 화면은 잠시 끊겼다가 다시 연결됩니다."
            + (update && !sessions.length && ended ? " 끝난 세션의 화면 기록은 지워질 수 있습니다." : "");
        if (!await app.confirm({title:"서버를 다시 시작할까요?",text,action:"다시 시작"})) return;
        say("다시 시작하는 중입니다.");
        // The footer tells wherever the user is that the server is gone, and that it is back.
        const run = (send: Send) => send("systemRestart",{requestId:crypto.randomUUID()});
        try { await app.change({about:"서버 다시 시작",done:() => undefined,run}); }
        catch (error) { if (!lost(error)) return failed(error); }
        let next: State | undefined;
        for (const end = Date.now() + 40000; Date.now() < end && visible && !disposed; await pause(500)) {
            next = await app.request<State>("systemState").catch(() => undefined);
            if (next && next.id !== id) break;
        }
        if (disposed || !visible) return clear();
        if (next) state = next;
        const newer = next && next.release !== release ? " 새 버전의 화면을 쓰려면 이 페이지를 새로고침하세요." : "";
        if (next && next.id !== id) return say("서버를 다시 시작했습니다." + newer);
        if (next) return tell({kind:"state",title:"서버가 바뀌지 않았습니다",text:"지금 서버는 계속 실행 중입니다."});
        tell({kind:"unsure",title:"서버가 다시 연결되지 않습니다",text:startAgain + " 그리고 출력된 링크를 여세요. 세션은 계속 실행 중입니다."});
    }
    const stop = app.onEvents(["system.update","session.started","session.ended"],() => { if (visible && !busy) void load(); });
    return {
        setVisible(next) {
            if (next === visible) return;
            visible = next;
            if (visible && !busy) void load();
        },
        dispose() {
            disposed = true;
            visible = false;
            stop();
            root.replaceChildren();
        },
    };
};
