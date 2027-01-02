import "./panel.css";
import { sessionWords } from "../../src/agent/domain/index.js";
import { questions } from "../accounts/parts/question";
import { createIntent } from "../app/change";
import { RequestError, type PanelModule, type Send } from "../app/contract";
import { explain } from "../app/errors";
import { createReading, type Reader } from "../app/reading";
import { button, h, notice, restFocus, row, section, setButton, toggle, type ButtonOptions, type Child, type NoticeContent } from "../ui";
import { hideTip, resting, showTip } from "../ui/atoms/tip";
import { pressing } from "../ui/organisms/late";

interface Live { id: string; project: string; projectName: string; title: string }
interface State {
    id: string; release: string; startedAt: number; now: number; pid: number; node: string; system: string;
    owner: {state: "running"; release?: string; protocol: number} | {state: "absent" | "silent" | "incompatible"};
    sessions: Live[];
    /** Finished sessions whose output is still kept. */
    ended: number;
    update?: {version: string};
    login: "on" | "off" | "other" | "blocked" | "stale" | "outdated" | "unknown" | "unsupported";
}
const logins: Record<State["login"], string> = {
    on:"다음 로그인부터 CCC 서버가 자동으로 시작됩니다. 지금 실행 중인 서버는 그대로 둡니다.",
    off:"꺼져 있습니다. 필요할 때 프로젝트 폴더에서 ccc agent serve로 시작합니다.",
    other:"다른 위치에 설치된 CCC를 시작하도록 저장되어 있습니다. 껐다가 다시 켜면 지금 CCC로 바뀝니다.",
    blocked:"macOS 시스템 설정에서 꺼져 있습니다. 껐다가 다시 켜거나 시스템 설정의 로그인 항목을 확인하세요.",
    stale:"저장된 Node.js가 없어져 다음 로그인에 시작되지 않습니다. 껐다가 다시 켜면 지금 Node.js로 바뀝니다.",
    outdated:"다음 로그인부터 자동으로 시작되지만, 저장된 Docker나 AI 도구의 위치가 지금과 다릅니다. 껐다가 다시 켜면 지금 위치로 바뀝니다.",
    unknown:"현재 설정을 읽지 못했습니다.",
    unsupported:"이 운영체제에서는 아직 지원하지 않습니다.",
};
function duration(milliseconds: number) {
    const minutes = Math.max(0,Math.floor(milliseconds / 60000)), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
    return days ? days + "일 " + hours % 24 + "시간" : hours ? hours + "시간 " + minutes % 60 + "분" : minutes ? minutes + "분" : "1분 미만";
}
/** Unchanged text keeps its node, so a screen reader does not repeat it. */
function put(element: Element, text: string) { if (element.textContent !== text) element.textContent = text; }
const pause = (milliseconds: number, signal?: AbortSignal) => new Promise<void>(done => {
    if (signal?.aborted) return done();
    const stop = () => { clearTimeout(timer); done(); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort",stop); done(); },milliseconds);
    signal?.addEventListener("abort",stop,{once:true});
});
/** The server may have carried out the request although no answer arrived. One that it cannot be reached for was never sent. */
const lost = (error: unknown) => error instanceof RequestError && error.kind === "unsure";
const isOffline = (error: unknown): error is RequestError => error instanceof RequestError && error.code === "offline";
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
    let visible = false, inFront = false, busy = false, disposed = false;
    let restartingState: State | undefined, restartGen = 0, suppressRestartRead = false, refreshAfterRestart = false;
    const onScreen = () => !disposed && inFront;
    const question = questions(), restarting = createIntent();
    let polling: AbortController | undefined, pollRequest: AbortController | undefined, wakePolling: (() => void) | undefined;
    const stopPolling = () => {
        polling?.abort();
        polling = undefined;
        pollRequest?.abort();
        pollRequest = undefined;
        wakePolling?.();
        wakePolling = undefined;
    };
    const waitVisible = (signal: AbortSignal) => new Promise<void>(done => {
        if (signal.aborted || (!document.hidden && visible)) return done();
        const wake = () => {
            if (wakePolling === wake) wakePolling = undefined;
            signal.removeEventListener("abort",wake);
            done();
        };
        wakePolling = wake;
        signal.addEventListener("abort",wake,{once:true});
    });
    const onVisibility = () => {
        if (document.hidden) {
            pollRequest?.abort();
            pollRequest = undefined;
            return;
        }
        if (visible) wakePolling?.();
        else queueMicrotask(() => {
            if (!disposed && !document.hidden && !visible) { inFront = false; stopPolling(); }
        });
    };
    document.addEventListener("visibilitychange",onVisibility);
    /** `told`: the server that the messages are about. */
    let told = "", active: HTMLElement | undefined, wrongOffline = false, pendingOffline: RequestError | undefined;

    /** Entries stay the same elements, so the keyboard focus survives a new state. */
    function sessionList() {
        const root = h("div",{class:"sys-sessions",hidden:true}), entries = new Map<string,{text: string; row: HTMLElement}>();
        return {root,show(sessions: Live[]) {
            root.hidden = !sessions.length;
            for (const [id,{row}] of entries) if (!sessions.some(s => s.id === id)) {
                row.remove();
                entries.delete(id);
            }
            for (const {id,project,projectName,title:started} of sessions) {
                // The name that the user reads everywhere else. The server only knows the one from the start.
                const title = app.sessionName?.(project,id) ?? started;
                const text = JSON.stringify([projectName,title]), old = entries.get(id);
                if (old?.text === text) continue;
                const made = row({title,detail:projectName,tone:"good",state:sessionWords({state:"running"}).label,open:() => app.select({project,session:id})});
                if (old) {
                    const held = old.row.contains(document.activeElement);
                    old.row.replaceWith(made);
                    if (held) made.querySelector("button")!.focus({preventScroll:true});
                } else root.append(made);
                entries.set(id,{text,row:made});
            }
        }};
    }
    /** While something runs, the other buttons say that they have to wait. */
    function act(label: string, run: () => unknown, options: ButtonOptions = {}) {
        const made: HTMLButtonElement = button(label,() => { active = made; return run(); },options);
        return made;
    }
    const facts = (...rows: [string, Child][]) => h("dl",{},...rows.flatMap(([name,value]) => [h("dt",{},name),h("dd",{},value)]));

    const status = h("p",{class:"sys-status",attrs:{role:"status"}}), wrong = h("div",{class:"sys-wrong"}), problem = h("div",{class:"sys-wrong"});
    const blocked = sessionList(), running = sessionList();
    const apply = act("다시 시작해서 적용",() => restart(),{kind:"main"}), news = h("h3");
    const update = h("div",{class:"sys-news",hidden:true},h("div",{},news,h("p",{},"서버를 다시 시작하면 적용됩니다.")),apply);
    const version = h("span"), uptime = h("span"), environment = h("span"), terminals = h("span"), count = h("span");
    const plain = act("다시 시작",() => restart()), off = act("서버 끄기",() => stopServer(),{kind:"quiet"});
    off.classList.add("sys-off");
    const copied = h("span",{class:"ui-quiet",attrs:{role:"status"}});
    const copy = button("링크 복사",async () => {
        try {
            await navigator.clipboard.writeText(location.origin + location.pathname);
            if (!disposed) put(copied,"링크를 복사했습니다. 이 컴퓨터의 터미널을 열 수 있는 링크이니 공유하지 마세요.");
        } catch { if (!disposed) put(copied,"복사하지 못했습니다. 주소창의 주소를 복사하세요."); }
    });
    const login = h("p",{class:"ui-quiet sys-login"}), start = toggle("컴퓨터에 로그인하면 CCC 서버도 시작",{onchange:setLogin});
    const box = start.querySelector("input")!;
    const loginBlocked = () => busy && active !== box;
    const explainLogin = () => { if (loginBlocked()) showTip(box,waiting); };
    box.addEventListener("click",event => {
        if (!loginBlocked()) return;
        event.preventDefault();
        showTip(box,waiting);
    });
    start.addEventListener("pointerenter",event => { if (!resting(event)) explainLogin(); });
    start.addEventListener("pointerleave",() => hideTip(box));
    box.addEventListener("focus",() => { if (box.matches(":focus-visible")) explainLogin(); });
    box.addEventListener("blur",() => hideTip(box));
    box.addEventListener("keydown",event => { if (event.key === "Escape") hideTip(box); });
    const about = section("CCC 서버",[facts(["버전",version],["주소",h("span",{class:"sys-line"},location.origin,copy,copied)],["실행 시간",uptime],["환경",environment]),
            h("div",{class:"ui-actions"},plain,h("span",{class:"ui-quiet"},"실행 중인 세션은 끝나지 않습니다."),off)]);
    const details = h("div",{hidden:true},about,
        section("터미널 관리",[facts(["상태",terminals],["실행 중인 세션",count]),running.root],
            {hint:"서버와 따로 실행되어 서버를 다시 시작해도 세션을 유지합니다."}),
        section("로그인할 때 시작",[start,login]));
    root.replaceChildren(h("div",{class:"sys-panel"},update,status,wrong,blocked.root,problem,details));

    // A state that comes while a button is held down would take the click away from it.
    const pressed = pressing(root,() => draw());
    /** What had the focus can go with a change. No other button gets it then. */
    function kept(change: () => void) {
        const held = root.contains(document.activeElement) ? document.activeElement : null;
        change();
        if (held && (document.activeElement === document.body || held.isConnected && held.closest("[hidden]"))) restFocus(about);
    }
    const say = (text: string) => kept(() => {
        wrongOffline = false;
        put(status,text);
        wrong.replaceChildren();
        blocked.show([]);
    });
    const clear = () => say("");
    function tell(content: NoticeContent, again?: () => unknown) {
        clear();
        wrong.append(notice(content,{again,check:refresh,close:clear}));
    }
    /** The sessions that stand in the way are listed below the reason. */
    function failed(error: unknown, again?: () => unknown) {
        const shown = explain(error);
        if (!shown) { if (!disposed) clear(); return; }
        tell(shown,again);
        wrongOffline = isOffline(error);
        if (error instanceof RequestError) blocked.show((error.details as {sessions?: Live[]} | undefined)?.sessions ?? []);
    }

    const reading = createReading(app), server: Reader<State> = reading.reader<string,State>({of:() => "it",place:problem,events:["system.update","session.started","session.ended"],
        async read(_it,signal) {
            const held = restartingState;
            if (held) {
                if (suppressRestartRead) suppressRestartRead = false;
                else refreshAfterRestart = true;
                await Promise.resolve();
                return restartingState ?? server.value() ?? held;
            }
            const gen = restartGen;
            try {
                const state = await app.request<State>("systemState",{},signal);
                pendingOffline = undefined;
                if (gen === restartGen && wrongOffline) clear();
                return gen === restartGen ? state : restartingState ?? server.value() ?? state;
            } catch (error) {
                const keep = gen === restartGen ? undefined : restartingState ?? server.value();
                if (keep) return keep;
                if (isOffline(error)) {
                    if (pendingOffline) {
                        const write = pendingOffline;
                        pendingOffline = undefined;
                        throw write;
                    }
                    if (wrongOffline) clear();
                }
                throw error;
            }
        },
        draw(state) {
            if (!state) return;
            draw();
        }});
    const draw = () => kept(() => {
        const state = server.value();
        if (!state || pressed()) return;
        // What was said before is about an earlier server.
        if (state.id !== told && !restartingState) {
            wrongOffline = false;
            put(status,"");
            put(copied,"");
            wrong.replaceChildren();
            blocked.show([]);
            told = state.id;
        }
        details.hidden = false;
        update.hidden = !state.update;
        if (state.update) put(news,state.update.version === state.release ? "CCC가 다시 설치되었습니다" : "CCC " + state.update.version + " 설치됨");
        plain.hidden = Boolean(state.update);
        for (const control of [apply,plain,off]) setButton(control,{blocked:busy && control !== active ? waiting : ""});
        put(version,state.release);
        put(uptime,duration(state.now - state.startedAt));
        put(environment,"Node.js " + state.node + " · " + state.system + " · PID " + state.pid);
        put(terminals,terminalText(state));
        const unknown = state.owner.state === "silent" || state.owner.state === "incompatible";
        put(count,unknown ? "확인할 수 없음" : state.sessions.length + "개");
        running.show(state.sessions);
        if (loginBlocked()) {
            box.setAttribute("aria-disabled","true");
            box.setAttribute("aria-description",waiting);
        } else {
            box.removeAttribute("aria-disabled");
            box.removeAttribute("aria-description");
            hideTip(box);
        }
        if (!busy) box.checked = !["off","unknown","unsupported"].includes(state.login);
        // Where it cannot be changed, the text alone says why.
        start.hidden = state.login === "unsupported" || state.login === "unknown";
        put(login,logins[state.login]);
    });
    const sameOffline = (error: unknown) => isOffline(error) && isOffline(server.failure());
    /** For a write after which the state was read. One cause that also stops the reading is said once. */
    function once(error: unknown) { if (server.says(error) || sameOffline(error)) clear(); else failed(error); }
    async function refresh() { if (!restartingState && await server.refresh()) clear(); }
    async function setLogin(on: boolean) {
        if (busy) return false;
        busy = true;
        active = box;
        draw();
        try {
            await app.change<{login?: State["login"]}>({about:"로그인할 때 서버 시작",shown:onScreen,
                done:answer => {
                    const actual = answer?.login;
                    if (!actual || actual === (on ? "on" : "off")) return on ? "켰습니다." : "껐습니다.";
                    return logins[actual] ?? (on ? "켰습니다." : "껐습니다.");
                },
                run:send => server.during(async () => {
                    let answer: {login?: State["login"]};
                    try { answer = await send<{login?: State["login"]}>("systemLogin",{on}); }
                    catch (error) { if (isOffline(error)) pendingOffline = error; throw error; }
                    const current = server.value();
                    if (current && answer?.login) server.know({...current,login:answer.login});
                    return answer;
                })});
            clear();
        } catch (error) {
            once(error);
        } finally {
            pendingOffline = undefined;
            busy = false;
            active = undefined;
            if (!disposed) draw();
        }
    }
    async function stopServer() {
        if (busy) return;
        busy = true;
        draw();
        const text = "실행 중인 세션은 계속되지만 이 화면은 쓸 수 없습니다. 다시 열려면 " + startAgain;
        if (await app.confirm({signal:question.next(),title:"서버를 끌까요?",text,action:"서버 끄기"}) && !disposed && visible) {
            try {
                // Without a server the footer says so wherever the user is.
                await app.change({about:"서버 끄기",shown:onScreen,done:() => undefined,run:send => send("systemStop")});
                say("서버를 껐습니다. 다시 열려면 " + startAgain);
            } catch (error) { once(error); }
        }
        busy = false;
        active = undefined;
        if (!disposed) draw();
    }
    async function restart() {
        const state = server.value();
        if (!state || busy) return;
        busy = true;
        draw();
        try { await replaceServer(state); }
        catch (error) {
            if (server.says(error) || sameOffline(error)) clear();
            else failed(error,() => { if (busy) return; active = undefined; return restart(); });
        }
        busy = false;
        active = undefined;
        if (!disposed) draw();
    }
    async function replaceServer(state: State) {
        const {id,release,sessions,update,ended} = state;
        const text = (sessions.length ? "실행 중인 세션 " + sessions.length + "개는 계속됩니다. " : "")
            + "이 화면은 잠시 끊겼다가 다시 연결됩니다."
            + (update && !sessions.length && ended ? " 끝난 세션의 화면 기록은 지워질 수 있습니다." : "");
        if (!await app.confirm({signal:question.next(),title:"서버를 다시 시작할까요?",text,action:"다시 시작"}) || disposed || !visible) return;
        restartingState = server.value() ?? state;
        restartGen++;
        refreshAfterRestart = false;
        suppressRestartRead = true;
        void server.refresh();
        try {
            say("다시 시작하는 중입니다.");
            // The footer tells wherever the user is that the server is gone, and that it is back.
            const run = (send: Send) => restarting.run(id,requestId => send("systemRestart",{requestId}))
                .catch(error => { if (!lost(error)) throw error; });
            await app.change({about:"서버 다시 시작",shown:onScreen,done:() => undefined,run});
            stopPolling();
            const mine = polling = new AbortController();
            let next: State | undefined;
            try {
                const end = Date.now() + 40000;
                let checkedVisible = false;
                while (!disposed && inFront && !mine.signal.aborted && (Date.now() < end || !checkedVisible)) {
                    if (document.hidden || !visible) {
                        checkedVisible = false;
                        await waitVisible(mine.signal);
                        continue;
                    }
                    const req = pollRequest = new AbortController();
                    const onAbort = () => req.abort();
                    mine.signal.addEventListener("abort",onAbort,{once:true});
                    const left = end - Date.now();
                    const limit = checkedVisible ? Math.min(5000,Math.max(1,left)) : 5000;
                    const timeout = setTimeout(() => req.abort(),limit);
                    const aborted = new Promise<undefined>(done => {
                        if (req.signal.aborted) done(undefined);
                        else req.signal.addEventListener("abort",() => done(undefined),{once:true});
                    });
                    try {
                        next = await Promise.race([
                            app.request<State>("systemState",{},req.signal).catch(() => undefined),
                            aborted,
                        ]);
                    } finally {
                        clearTimeout(timeout);
                        mine.signal.removeEventListener("abort",onAbort);
                        if (pollRequest === req) pollRequest = undefined;
                    }
                    if (mine.signal.aborted) break;
                    if (document.hidden || !visible) continue;
                    checkedVisible = true;
                    if (next && next.id !== id) break;
                    if (Date.now() >= end) break;
                    await pause(500,mine.signal);
                }
            } finally {
                if (polling === mine) polling = undefined;
                pollRequest = undefined;
                wakePolling = undefined;
            }
            if (disposed || !inFront || mine.signal.aborted) return disposed ? undefined : clear();
            if (next) { told = next.id; restartGen++; server.know(next); refreshAfterRestart = false; }
            const newer = next && next.release !== release ? " 새 버전의 화면을 쓰려면 이 페이지를 새로고침하세요." : "";
            if (next && next.id !== id) return say("서버를 다시 시작했습니다." + newer);
            if (next) return tell({kind:"state",retryable:true,title:"서버가 바뀌지 않았습니다",text:"지금 서버는 계속 실행 중입니다. 잠시 뒤 다시 시도하거나 터미널에서 서버를 직접 다시 시작하세요."},() => { if (busy) return; active = undefined; return restart(); });
            refreshAfterRestart = false;
            tell({kind:"unsure",title:"서버가 다시 연결되지 않습니다",text:startAgain + " 그리고 출력된 링크를 여세요. 세션은 계속 실행 중입니다."});
        } finally {
            restartingState = undefined;
            suppressRestartRead = false;
            const needRefresh = refreshAfterRestart;
            refreshAfterRestart = false;
            if (needRefresh && !disposed && visible) void server.refresh();
        }
    }
    return reading.panel({
        setVisible(next) {
            if (!document.hidden) inFront = next;
            visible = next;
            question.setVisible(next);
            if (!next && !document.hidden) stopPolling();
            else if (next) wakePolling?.();
        },
        dispose() {
            disposed = true;
            visible = false;
            inFront = false;
            document.removeEventListener("visibilitychange",onVisibility);
            stopPolling();
            hideTip(box);
            question.dispose();
            root.replaceChildren();
        },
    });
};
