import type { App, PanelModule, Scope } from "../app/contract";
import { folderName } from "../app/dom";
import { runtimes, sessionState } from "../app/labels";
import { folderLabel, showFolder } from "../app/folder";
import { worksElsewhere } from "../app/keyboard";
import { page } from "../app/page";
import type { Project, Session } from "../app/store";
import { createSurface } from "../terminal/surface";
import { connectFolder } from "./create";
import { archiveProject } from "./menu";
import { renameProject } from "./name";
import { resumeLabel, resumeSession, resumeTitle } from "./resume";
import { relations } from "../app/tree";
import { hasAutomation } from "../app/offered";
import { trustMeaning } from "../automation/trust";
import { button, empty, h, loading, restFocus, setTip } from "../ui";
import { toggle } from "../ui/atoms/toggle";
import { pressing } from "../ui/organisms/late";
import { stateDot } from "./parts/session";
import { pathBack } from "./parts/work";
import { reopens, reopenSession } from "./stop";
import { createWork } from "./work";
import { createProjectTalk } from "../threads/view";
import { createTalk } from "../talk/view";
import { choose, choice, offer, watchChoice } from "../talk/choice";
import "./view.css";

const states = {ready:"",missing:"폴더를 찾을 수 없음",replaced:"다른 폴더로 바뀜",away:"드라이브가 응답하지 않음"};

/** Why a session is not in the list. Only a list that was read can tell that it is gone. */
const absent = {
    read:"이 세션은 종료된 뒤 목록에서 제거되었습니다. 나눈 대화가 남아 있으면 프로젝트의 스레드 목록에서 이어갈 수 있습니다.",
    failed:"세션 목록을 읽지 못했습니다. 세션은 아직 실행 중일 수 있습니다. 목록을 자동으로 다시 읽습니다.",
};

/** `shown`: whether the overview of this project is on screen. A session of the project is shown in the same panel. */
function overview(app: App, project: Project, shown: () => boolean, signal?: AbortSignal) {
    const {store} = page();
    /** `about` is what changes in the project, and `done` how it ended. False: it did not, and the user knows. */
    const run = async (about: string, done: string, action: string, params: object) => {
        const of = {project:project.id};
        try {
            await app.change({about,of,shown,done:() => done,run:send => send(action,{...of,...params})});
        } catch (error) { app.failed(error); return false; }
        await store.load().catch(app.failed);
        return true;
    };
    const copyOf = (c: Project["checkouts"][number]) => h("div",{class:"checkout"},
        h("div",{},h("b",{},folderName(c.path)),h("code",{},c.path),
            c.origin && h("small",{class:"ui-quiet"},folderName(c.origin) + "의 워크트리" + (c.branch ? " · 브랜치 " + c.branch : "")),c.state !== "ready" && h("small",{class:"warn"},states[c.state])),
        c.state === "ready" && button(folderLabel,() => showFolder(app,project.id,c.id),{kind:"quiet",data:{key:"folder " + c.id}}),
        c.state !== "ready" && button("새 위치 연결",() => void connectFolder(app,project,c.id),{data:{key:"reconnect " + c.id}}),
        project.checkouts.length > 1 && button("연결 해제",() => void disconnect(c),{data:{key:"disconnect " + c.id}}));
    const disconnect = async (c: Project["checkouts"][number]) => {
        const sure = await app.confirm({signal,title:"연결을 해제할까요?",text:c.path + " 폴더와 파일은 삭제하지 않습니다.",action:"연결 해제"});
        if (sure && !signal?.aborted) await run(c.path + " 폴더","연결을 해제했습니다.","checkoutDisconnect",{checkout:c.id});
    };
    const name = button(project.name,() => void renameProject(app,project),{kind:"quiet",data:{key:"name " + project.id}});
    setTip(name,"이름 변경");
    const trusts = toggle("이 프로젝트에서 자동화 허용",{checked:!!project.trusted,onchange:trusted =>
        run("자동화 허용",trusted ? "허용했습니다." : "거두었습니다. 실행 중인 자동화는 다음 AI 블록 앞에서 기다립니다.","projectTrust",{trusted})});
    trusts.querySelector("input")!.dataset.key = "trust " + project.id;
    return h("div",{class:"overview"},h("div",{class:"overview-head"},h("h1",{},name),
            project.archived && button("복원",() => void archiveProject(app,project),{data:{key:"restore " + project.id}})),
        h("h2",{},"작업 사본"),...project.checkouts.map(copyOf),
        button("폴더 연결",() => void connectFolder(app,project),{icon:"plus",data:{key:"connect " + project.id}}),
        ...(hasAutomation() ? [h("h2",{},"자동화"),trusts,
        h("p",{class:"ui-quiet"},trustMeaning)] : []));
}

/** The middle of the session screen: the terminal of a session, or the main conversation of a project. */
export const mount: PanelModule["mount"] = (root,app,first) => {
    let scope: Scope = first, visible = false, drawn = "", barred = "", told = "", shown: string | undefined, visit = -1, from: Element | null = null, talked: string | undefined;
    const closed = new AbortController();
    const {store} = page();
    const surface = createSurface(app,() => draw(),(id,reviews) => { if (reviews) choose(id,"terminal"); else draw(); });
    const about = h("div",{class:"about"}), next = h("div",{class:"next"});
    const bar = h("div",{class:"bar",hidden:true},about,next), body = h("div",{class:"session-info",hidden:true});
    const path = h("div",{hidden:true}), work = createWork(app);
    work.setVisible(false);
    let barDue = false;
    const barHeld = pressing(bar,() => {
        if (!barDue || closed.signal.aborted || !visible) return;
        barDue = false;
        const current = store.session(scope.project,scope.session);
        if (current) sessionBar(current);
    });
    const talk = createTalk(app,{terminal:() => { const s = store.session(scope.project,scope.session); if (s) choose(s.id,"terminal"); },changed:() => draw()});
    const terminal = h("div",{class:"term"},path,bar,work.root,body,talk.own,talk.root,...surface.nodes);
    const talks = (s: Session) => s.source === "ccc" && s.mode !== "pipe" && (s.refs.runtime === "claude" || s.refs.runtime === "codex");
    /** The conversation comes first wherever its CLI listens to it. Before that it can ask something that only its terminal shows.
     *  One that ended listens no more. After the page was opened anew its conversation is still what the user wants to see, not the last lines of its program.
     *  If the program gave up by itself, those lines say why; 130 is the Ctrl+C of the user. A conversation that was to go on has its earlier words also when that failed. */
    const silent = new Set<string>(), hasTalk = (s: Session) => talk.listens(s.id) || s.state !== "running" && (!s.exitCode || s.exitCode === 130) && !silent.has(s.id) && talk.known(s.id);
    function showsTalk(s: Session) {
        if (!talks(s)) return false;
        if (s.state === "running") {
            if (talk.listens(s.id)) silent.delete(s.id); else silent.add(s.id);
        }
        const wanted = choice(s.id);
        // What the user is typing or answering right now stays in front of them.
        return wanted ? wanted === "talk" : hasTalk(s) && !surface.typing(s.id) && !surface.asks(s.id);
    }
    const threads = createProjectTalk(app,p => overview(app,p,() => scope.project === p.id && !scope.session,closed.signal)), missing = empty("이 프로젝트를 찾을 수 없습니다.");
    const project = h("div",{class:"project-view",hidden:true},threads.root,missing);
    root.append(terminal,project);

    /** While a session runs there is nothing to say about it here: the list on the left has its state and the heading its place. */
    function sessionBar(s: Session) {
        if (barHeld()) { barDue = true; return; }
        barDue = false;
        const own = s.source === "ccc", ended = s.state !== "running", reopen = reopens(s);
        const at = document.activeElement, wasInBar = bar.contains(at);
        bar.hidden = !ended && !reopen;
        const {mark,label} = sessionState(s);
        const now = JSON.stringify([s.project,s.id,own,ended,reopen,s.state,mark,reopen ? "" : label,!!s.resumable,s.mode,s.refs.runtime,s.refs.environment]);
        // What is drawn anew under the pointer never gets the click.
        if (barred === now) {
            if (wasInBar && bar.hidden && document.activeElement === document.body) restFocus(terminal);
            return;
        }
        barred = now;
        const held = next.contains(at) ? (at as HTMLElement).dataset.action : undefined;
        const latest = () => store.session(s.project,s.id) ?? s;
        const quiet = (label: string, action: string, run: () => unknown, tip = "") =>
            button(label,run,{kind:"quiet",data:{action,key:"session-bar:" + action + ":" + s.id},tip});
        about.replaceChildren(stateDot(s),h("b",{data:{state:s.state}},reopen ? "닫는 중 · 곧 종료됩니다" : label));
        next.replaceChildren(...([reopen && quiet("되살리기","reopen",() => reopenSession(app,latest())),own && s.resumable && quiet(resumeLabel(s),"resume",() => resumeSession(app,latest()),resumeTitle(s)),
            own && ended && s.mode !== "pipe" && quiet("같은 설정으로 새 세션","again",() => page().newSession(s.project,latest()))].filter(e => !!e)));
        if (held !== undefined && !bar.hidden) restFocus(next.querySelector<HTMLElement>(`[data-action="${held}"]`) ?? about);
        else if (wasInBar && bar.hidden && document.activeElement === document.body) restFocus(terminal);
    }
    function drawPath(s: Session) {
        const above = relations(store.sessions(s.project)).above(s), now = JSON.stringify([s.id,s.title,above.map(a => [a.id,a.title])]);
        const at = document.activeElement, wasInPath = path.contains(at);
        const heldKey = wasInPath && at instanceof HTMLElement ? at.dataset.key : undefined;
        path.hidden = !above.length;
        if (path.dataset.shown === now) {
            if (wasInPath && path.hidden && document.activeElement === document.body) restFocus(terminal);
            return;
        }
        path.dataset.shown = now;
        path.replaceChildren(...(above.length ? [pathBack(above,s,id => app.select({project:s.project,session:id}))] : []));
        if (wasInPath) {
            const target = heldKey ? path.querySelector<HTMLElement>(`[data-key="${CSS.escape(heldKey)}"]`) : null;
            restFocus(target ?? (path.hidden ? terminal : path));
        }
    }
    function draw() {
        if (!visible) return;
        const p = store.project(scope.project), s = store.session(scope.project,scope.session);
        const state = JSON.stringify([scope,p,s]);
        const changed = state !== drawn;
        drawn = state;
        // While it starts, a session is listed without its terminal. It takes the focus once that is there.
        const id = s ? s.source + " " + s.id : scope.session ? "missing" : "";
        // The user may have gone on to another panel by then. The first time this panel itself was loaded meanwhile.
        const now = visit !== -1 && visit !== store.visits();
        if (now) from = document.activeElement;
        const chosen = now || id !== shown && !worksElsewhere(root,from);
        shown = id;
        visit = store.visits();
        terminal.hidden = !scope.session;
        project.hidden = !!scope.session;
        if (!scope.session || !s) { talk.show(undefined,false); offer(undefined); }
        if (!scope.session) {
            surface.show(undefined);
            work.show();
            threads.root.hidden = !p;
            missing.hidden = !!p;
            threads.show(p,chosen);
            threads.setVisible(visible);
            return;
        }
        threads.setVisible(false);
        if (!s) {
            // The keyboard is in what goes away now.
            const at = document.activeElement, held = terminal.contains(at) && !body.contains(at);
            surface.show(undefined);
            path.hidden = true;
            work.show();
            bar.hidden = true;
            barDue = false;
            body.hidden = false;
            const listed = !p && store.listed() === "read" ? "missing" : store.listed(scope.project);
            const now = [scope.project,listed,!p].join();
            if (told !== now) {
                const at = document.activeElement, again = body.contains(at), onButton = again && at instanceof Element && !!at.closest("button");
                body.replaceChildren(listed === "loading" ? loading("세션 목록을 불러오는 중")
                    : listed === "missing" ? empty("이 프로젝트를 찾을 수 없습니다.")
                    : empty(absent[listed],listed === "read" && p ? {action:{label:"프로젝트 열기",run:() => { app.select({project:p.id}); }}} : {}));
                if (again) restFocus(onButton ? body.querySelector("button") ?? body : body);
            }
            told = now;
            if (held) restFocus(body);
            return;
        }
        told = "";
        if (changed) sessionBar(s);
        drawPath(s);
        work.show(s);
        body.hidden = s.source === "ccc";
        if (s.source === "external") {
            talk.show(undefined,false);
            offer(undefined);
            surface.show(undefined);
            if (changed) body.replaceChildren(empty(sessionState(s).text,{title:Object.hasOwn(runtimes,s.refs.runtime) ? runtimes[s.refs.runtime] : "플러그인"}),
                h("p",{class:"ui-quiet session-id"},"세션 ID " + s.id));
        } else {
            const isTalk = showsTalk(s);
            // The conversation has taken the place of the terminal of the same session, and with it the keyboard.
            const here = chosen || isTalk && talked === "terminal " + s.id && !worksElsewhere(root,from);
            talked = (isTalk ? "talk " : "terminal ") + s.id;
            // Only what is on screen can take the focus.
            for (const node of surface.nodes) node.classList.toggle("behind",isTalk);
            talk.show(talks(s) ? s : undefined,isTalk,here);
            surface.show(isTalk ? undefined : s,chosen);
            offer(isTalk ? {session:s.id,other:"terminal"} : talk.listens(s.id) || talk.known(s.id) ? {session:s.id,other:"talk"} : undefined);
        }
    }
    const off = store.on(draw), offChoice = watchChoice(() => { shown = undefined; draw(); });
    return {
        setVisible(next) {
            visible = next;
            surface.setVisible(next);
            talk.setVisible(next);
            if (next) { draw(); work.setVisible(true); }
            else { work.setVisible(false); threads.setVisible(false); }
        },
        setScope(next) { scope = next; draw(); },
        dirty:() => talk.dirty() || threads.dirty(),
        dispose() { closed.abort(); off(); offChoice(); talk.dispose(); work.dispose(); threads.dispose(); surface.dispose(); },
    };
};
