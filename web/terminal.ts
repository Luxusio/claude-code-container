import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import "./terminal.css";
import type { Rpc } from "./panel-host";

type Session = {id:string; title:string; exited:boolean};
type Output = {data:string; cursor:number; gap:boolean; exited:boolean; owner:boolean};

function screen(stage: HTMLElement, session: Session) {
    const host = document.createElement("div");
    host.className = "term-screen";
    stage.append(host);
    const term = new Terminal({
        allowProposedApi:false, disableStdin:true, scrollback:1000, cursorBlink:true,
        fontFamily:'"SFMono-Regular", Menlo, Consolas, monospace', fontSize:13, lineHeight:1.2,
        theme:{background:"#171719", foreground:"#dedee3", cursor:"#eeeeef", selectionBackground:"#495367"},
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    return {
        ...session, host, term, fit, owner:false, cursor:0, sentSize:"",
        drained:false, reading:false, writing:false, resizing:false, pending:"", ownershipVersion:0,
    };
}
type View = ReturnType<typeof screen>;

function measure(view: View) {
    const dimensions = view.fit.proposeDimensions();
    if (!dimensions || !Number.isFinite(dimensions.cols) || !Number.isFinite(dimensions.rows)) return;
    const cols = Math.max(2, Math.min(500, dimensions.cols));
    const rows = Math.max(2, Math.min(250, dimensions.rows));
    if (view.term.cols !== cols || view.term.rows !== rows) view.term.resize(cols,rows);
    return {cols,rows};
}

export function mount(root: HTMLElement, rpc: Rpc) {
    root.classList.add("ccc-terminal");
    root.innerHTML = '<div class="term-tools"><b>Local</b><button data-start>＋ 새 셸</button>' +
        '<button data-refresh title="세션 목록 새로고침" aria-label="세션 목록 새로고침">↻</button>' +
        '<button data-claim hidden>입력권 가져오기</button><button data-stop hidden>종료</button></div>' +
        '<div class="term-tabs" aria-label="로컬 세션"></div>' +
        '<div class="term-stage"><div class="term-empty"><strong>로컬 터미널</strong>' +
        '<p>새 셸을 열면 이 컴퓨터의 사용자 권한으로 프로젝트 폴더에서 실행됩니다.</p></div></div>' +
        '<div class="term-info"><span>호스트 직접 실행</span><small role="status"></small></div>';
    const stage = root.querySelector<HTMLElement>(".term-stage")!;
    const empty = root.querySelector<HTMLElement>(".term-empty")!;
    const tabs = root.querySelector<HTMLElement>(".term-tabs")!;
    const start = root.querySelector<HTMLButtonElement>("[data-start]")!;
    const refresh = root.querySelector<HTMLButtonElement>("[data-refresh]")!;
    const claim = root.querySelector<HTMLButtonElement>("[data-claim]")!;
    const stop = root.querySelector<HTMLButtonElement>("[data-stop]")!;
    const info = root.querySelector("small")!;
    const client = crypto.randomUUID();
    const views = new Map<string, View>();
    let active: View | undefined;
    let sessions: Session[] = [];
    let visible = false, busy = false, listed = false;
    let timer = 0, frame = 0;
    const shown = () => visible && !document.hidden && !!stage.clientHeight && !!stage.clientWidth;
    const canWrite = (v:View) => v.owner && !v.exited && views.get(v.id) === v;

    function status(text = "") {
        if (info.textContent !== text) info.textContent = text;
    }
    function controls() {
        empty.hidden = !!active;
        claim.hidden = !active || active.owner;
        stop.hidden = !active || !active.owner;
        stop.textContent = active?.exited ? "목록에서 제거" : "종료";
        for (const button of [start,refresh,claim,stop]) button.disabled = busy;
    }
    function ownership(v:View, owner:boolean, exited:boolean) {
        if (v.owner === owner && v.exited === exited) return;
        v.owner = owner;
        v.exited = exited;
        v.term.options.disableStdin = exited || !owner;
        v.sentSize = "";
        if (v !== active) return;
        controls();
        if (exited) {
            const entry = sessions.find(s=>s.id===v.id);
            if (entry) entry.exited = true;
            renderTabs();
        }
    }
    function renderTabs() {
        const buttons = sessions.map(s=>{
            const button = document.createElement("button");
            button.textContent = s.title + (s.exited ? " · 종료됨" : "");
            button.dataset.session = s.id;
            button.setAttribute("aria-pressed",String(active?.id === s.id));
            button.onclick = () => { if (!busy) select(s,true); };
            return button;
        });
        tabs.replaceChildren(...buttons);
        tabs.hidden = !buttons.length;
        buttons.find(b=>b.dataset.session===active?.id)?.scrollIntoView({block:"nearest",inline:"nearest"});
    }

    // Preserve input order, including composition commits and pasted text. A
    // failed write may already have reached the shell, so never replay it.
    async function flush(v:View) {
        if (v.writing) return;
        v.writing = true;
        try {
            while (canWrite(v) && v.pending) {
                let end = 4096;
                if (/[\uD800-\uDBFF]/.test(v.pending.charAt(end-1))) end--;
                const data = v.pending.slice(0,end);
                v.pending = v.pending.slice(end);
                await rpc("terminalInput",{id:v.id,client,data});
            }
        } catch {
            if (active === v) status("입력 전달을 확인하지 못했습니다. 셸을 확인하세요.");
        } finally { v.pending = ""; v.writing = false; }
    }

    async function resize(v:View) {
        if (!shown() || active !== v || v.resizing) return;
        const size = measure(v);
        if (!size || !canWrite(v)) return;
        const key = size.cols+"x"+size.rows;
        if (key === v.sentSize) return;
        v.resizing = true;
        try {
            await rpc("terminalResize",{id:v.id,client,...size});
            v.sentSize = key;
        } catch { if (active === v) status("셸 크기를 확인할 수 없습니다."); }
        finally { v.resizing = false; }
    }
    function schedule(v:View, delay:number) {
        if (active !== v || !shown()) return;
        clearTimeout(timer);
        timer = window.setTimeout(()=>read(v),delay);
    }
    async function read(v: View) {
        if (v.drained || v.reading || v !== active || !shown()) return;
        v.reading = true;
        let delay = 0;
        try {
            const version = v.ownershipVersion;
            const output = await rpc("terminalRead",{id:v.id,client,after:v.cursor}) as Output;
            if (v !== active || !shown()) return;
            if (version !== v.ownershipVersion) return;
            ownership(v,output.owner,output.exited);
            v.drained = output.exited;
            if (output.gap) {
                v.term.reset();
                status("이전 출력 일부가 보관 한도를 넘었습니다.");
            }
            if (output.data) {
                await new Promise<void>(done=>v.term.write(output.data,done));
                v.cursor = output.cursor;
            } else {
                if (output.exited) return;
                delay = 40;
            }
            void resize(v);
        } catch {
            if (active === v) status("연결을 확인하세요. 새로고침으로 목록을 갱신할 수 있습니다.");
            delay = 2000;
        } finally {
            v.reading = false;
            if (!v.drained) schedule(v,delay);
        }
    }
    function release(v:View) {
        views.delete(v.id);
        v.term.dispose();
        v.host.remove();
        if (active === v) active = undefined;
    }
    function select(s:Session, focus = false, prepared?:View) {
        clearTimeout(timer);
        if (active) active.host.hidden = true;
        let v = views.get(s.id);
        if (!v) {
            const created = prepared ?? screen(stage,s);
            Object.assign(created,{id:s.id,title:s.title,exited:s.exited});
            views.set(s.id,created);
            // xterm commits IME text on the next task. If the user switches
            // tabs in that interval, finish only that commit in its source PTY.
            let finishing = false;
            created.term.textarea?.addEventListener("compositionend",()=>{
                finishing = true;
                setTimeout(()=>{finishing=false;},0);
            });
            created.term.onData(data=>{
                if (!canWrite(created) || (!finishing && (active !== created || !shown()))) return;
                if (created.pending.length + data.length > 131072) {
                    status("입력이 너무 큽니다. 나눠서 붙여넣으세요.");
                    return;
                }
                created.pending += data;
                void flush(created);
            });
            v = created;
        }
        active = v;
        v.host.hidden = false;
        status();
        controls();
        renderTabs();
        void resize(v);
        void read(v);
        if (focus && shown()) v.term.focus();
    }
    async function action(run:()=>Promise<void>) {
        if (busy) return;
        busy = true;
        controls();
        try { await run(); }
        catch { status("처리 여부를 확인할 수 없습니다. 목록을 새로고침하세요."); }
        finally { busy = false; controls(); }
    }
    async function list() {
        const result = await rpc("terminalList") as {sessions:Session[]};
        sessions = result.sessions;
        listed = true;
        for (const v of views.values()) if (!sessions.some(s=>s.id===v.id)) release(v);
        const session = sessions.find(s=>s.id===active?.id) ?? sessions.find(s=>!s.exited) ?? sessions[0];
        if (session) select(session);
        else { status(); renderTabs(); }
    }
    refresh.onclick = () => action(list);
    start.onclick = () => action(async()=>{
        if (!shown()) return;
        const v = screen(stage,{id:"",title:"",exited:false});
        v.host.style.visibility = "hidden";
        try {
            const size = measure(v);
            if (!size) throw Error();
            const created = await rpc("terminalStart",{client,...size}) as Session;
            sessions.push(created);

            v.host.style.visibility = "";
            select(created,true,v);
            ownership(v,true,false);
        } catch (e) { release(v); throw e; }
        // Reconcile evictions with the server once the replay list is full.
        if (sessions.length > 16) await list();
    });
    claim.onclick = () => action(async()=>{
        const v = active;
        if (!v || !confirm("이 탭에서 입력권을 가져올까요? 다른 창은 읽기 전용으로 전환됩니다.")) return;
        await rpc("terminalClaim",{id:v.id,client});
        v.ownershipVersion++;
        ownership(v,true,v.exited);
        void resize(v);
        v.term.focus();
    });
    stop.onclick = () => action(async()=>{
        const v = active;
        if (!v || !confirm(v.exited ? "이 세션을 목록에서 제거할까요?" : "이 셸과 실행 중인 작업을 종료할까요?")) return;
        await rpc("terminalStop",{id:v.id,client});
        release(v);
        await list();
    });

    function wake() {
        clearTimeout(timer);
        cancelAnimationFrame(frame);
        if (!shown()) return;
        if (!listed) void action(list);
        else if (active) {
            void resize(active);
            void read(active);
        }
    }
    new ResizeObserver(()=>{
        cancelAnimationFrame(frame);
        if (shown()) frame = requestAnimationFrame(wake);
    }).observe(stage);
    return {setVisible(next:boolean) {
        if (next === visible) return;
        visible = next;
        wake();
    }};
}
