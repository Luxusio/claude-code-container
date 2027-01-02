import type { App, PanelModule, Scope } from "../app/contract";
import { isProvider } from "../../src/agent/domain/session.js";
import { folderName } from "../app/dom";
import { runtimes, sessionState } from "../app/labels";
import { folderLabel, showFolder } from "../app/folder";
import { isWithin } from "../app/within";
import { wentElsewhere, worksElsewhere } from "../app/keyboard";
import { page } from "../app/page";
import type { Project, Session } from "../app/store";
import { createSurface } from "../terminal/surface";
import { connectFolder } from "./create";
import { archiveProject } from "./menu";
import { renameProject } from "./name";
import { resumeSession, resumeTitle } from "./resume";
import { relations } from "../app/tree";
import { hasAutomation } from "../app/offered";
import { trustMeaning } from "../automation/trust";
import { button, empty, h, loading, setTip } from "../ui";
import { markdown } from "../assistant/markdown";
import { toggle } from "../ui/atoms/toggle";
import { stateDot } from "./parts/session";
import { pathBack } from "./parts/work";
import { reopens, reopenSession } from "./stop";
import { isJob } from "./parts/state";
import { createResults, isLive, type Result } from "./results";
import { createWork } from "./work";
import { createProjectTalk } from "../threads/view";
import { createTalk } from "../talk/view";
import { createLent } from "../borrow/lent";
import { choose, choice, offer, watchChoice } from "../talk/choice";
import "./view.css";

const states = {ready:"",missing:"폴더를 찾을 수 없음",replaced:"다른 폴더로 바뀜",away:"드라이브가 응답하지 않음"};

/** Why a session is not in the list. Only a list that was read can tell that it is gone. */
const absent = {
    read:"이 세션은 목록에 없습니다. 종료 후 제거되었습니다.",
    failed:"세션 목록을 읽지 못했습니다. 세션은 아직 실행 중일 수 있습니다. 목록을 자동으로 다시 읽습니다.",
};

/** `shown`: whether the overview of this project is on screen. A session of the project is shown in the same panel. */
function overview(app: App, project: Project, shown: () => boolean) {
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
        c.state === "ready" && !isWithin() && button(folderLabel,() => showFolder(app,project.id,c.id),{kind:"quiet"}),
        c.state !== "ready" && button("새 위치 연결",() => void connectFolder(app,project,c.id)),
        project.checkouts.length > 1 && button("연결 해제",() => void disconnect(c)));
    const disconnect = async (c: Project["checkouts"][number]) => {
        const sure = await app.confirm({title:"연결을 해제할까요?",text:c.path + " 폴더와 파일은 삭제하지 않습니다.",action:"연결 해제"});
        if (sure) await run(c.path + " 폴더","연결을 해제했습니다.","checkoutDisconnect",{checkout:c.id});
    };
    const name = button(project.name,() => void renameProject(app,project),{kind:"quiet"});
    setTip(name,"이름 변경");
    return h("div",{class:"overview"},h("div",{class:"overview-head"},h("h1",{},name),
            project.archived && button("복원",() => void archiveProject(app,project))),
        h("h2",{},"작업 사본"),...project.checkouts.map(copyOf),
        button("폴더 연결",() => void connectFolder(app,project),{icon:"plus"}),
        ...(hasAutomation() ? [h("h2",{},"자동화"),toggle("이 프로젝트에서 자동화 허용",{checked:!!project.trusted,onchange:trusted =>
            run("자동화 허용",trusted ? "허용했습니다." : "거두었습니다. 실행 중인 자동화는 다음 AI 블록 앞에서 기다립니다.","projectTrust",{trusted})}),
        h("p",{class:"ui-quiet"},trustMeaning)] : []));
}

/** The middle of the session screen: the terminal of a session, or the main conversation of a project. */
export const mount: PanelModule["mount"] = (root,app,first) => {
    let scope: Scope = first, visible = false, drawn = "", shown: string | undefined, visit = -1, from: Element | null = null, talked: string | undefined;
    const {store} = page();
    const surface = createSurface(app,() => draw(),(id,reviews) => { if (reviews) choose(id,"terminal"); else draw(); });
    const about = h("div",{class:"about"}), next = h("div",{class:"next"});
    const bar = h("div",{class:"bar",hidden:true},about,next), body = h("div",{class:"session-info",hidden:true});
    const path = h("div",{hidden:true}), work = createWork(app);
    const answerText = h("div",{class:"talk-log",tabIndex:0,attrs:{role:"region","aria-label":"답"}}), answer = h("div",{class:"session-talk session-answer",hidden:true},h("div",{class:"talk-page"},answerText));
    const results = createResults(app,() => draw());
    /** What came of a task without a terminal. Its program writes lines for other programs, which stay one press away. */
    function drawAnswer(s: Session, now: Result | undefined) {
        const key = JSON.stringify([s.id,now]);
        if (answerText.dataset.shown === key) return;
        answerText.dataset.shown = key;
        answerText.replaceChildren(now?.result ? h("article",{class:"talk-entry talk-turn"},h("div",{class:"talk-answer"},...markdown(now.result))) : loading(now ? "결과를 읽는 중입니다." : "답을 불러오는 중","talk"));
    }
    const talk = createTalk(app,{terminal:() => { const s = store.session(scope.project,scope.session); if (s) choose(s.id,"terminal"); },changed:() => draw()});
    const lent = createLent(app), terminal = h("div",{class:"term"},path,bar,work.root,lent.root,body,talk.own,talk.root,answer,...surface.nodes);
    const talks = (s: Session) => s.source === "ccc" && s.mode !== "pipe" && isProvider(s.refs.runtime);
    /** The conversation comes first wherever its CLI listens to it. Before that it can ask something that only its terminal shows.
     *  One that ended listens no more. After the page was opened anew its conversation is still what the user wants to see, not the last lines of its program.
     *  If the program gave up by itself, those lines say why; 130 is the Ctrl+C of the user. A conversation that was to go on has its earlier words also when that failed. */
    const silent = new Set<string>(), hasTalk = (s: Session) => talk.listens(s.id) || s.state !== "running" && (!s.exitCode || s.exitCode === 130) && !silent.has(s.id) && talk.known(s.id);
    function showsTalk(s: Session) {
        if (!talks(s)) return false;
        if (s.state === "running" && !talk.listens(s.id)) silent.add(s.id);
        const wanted = choice(s.id);
        // What the user is typing or answering right now stays in front of them.
        return wanted ? wanted === "talk" : hasTalk(s) && !surface.typing(s.id) && !surface.asks(s.id);
    }
    const threads = createProjectTalk(app,p => overview(app,p,() => scope.project === p.id && !scope.session)), missing = empty("이 프로젝트를 찾을 수 없습니다.");
    const project = h("div",{class:"project-view",hidden:true},threads.root,missing);
    root.append(terminal,project);

    /** While a session runs there is nothing to say about it here: the list on the left has its state and the heading its place. */
    function sessionBar(s: Session) {
        const own = s.source === "ccc", ended = s.state !== "running";
        const quiet = (label: string, action: string, run: () => unknown, tip = "") => button(label,run,{kind:"quiet",data:{action},tip});
        bar.hidden = !ended && !reopens(s);
        about.replaceChildren(stateDot(s),h("b",{data:{state:s.state}},reopens(s) ? "닫는 중 · 곧 종료됩니다" : sessionState(s).label));
        next.replaceChildren(...([reopens(s) && quiet("되살리기","reopen",() => reopenSession(app,s)),own && s.resumable && quiet("대화 이어가기","resume",() => resumeSession(app,s),resumeTitle(s)),
            own && ended && s.mode !== "pipe" && quiet("같은 설정으로 새 세션","again",() => page().newSession(s.project,s))].filter(e => !!e)));
    }
    function drawPath(s: Session) {
        const above = relations(store.sessions(s.project)).above(s), now = JSON.stringify([s.id,s.title,above.map(a => [a.id,a.title])]);
        path.hidden = !above.length;
        if (path.dataset.shown === now) return;
        path.dataset.shown = now;
        path.replaceChildren(...(above.length ? [pathBack(above,s,id => app.select({project:s.project,session:id}))] : []));
    }
    function draw() {
        if (!visible) return;
        const p = store.project(scope.project), s = store.session(scope.project,scope.session);
        const ended = s && isJob(s) && !isLive(s) ? s : undefined, result = ended && results.of(ended);
        const hasAnswer = !!ended && (!result || !!result.result || !!result.reading), isAnswer = hasAnswer && choice(ended.id) !== "terminal";
        const state = JSON.stringify([scope,p,s,result,isAnswer]);
        const changed = state !== drawn;
        drawn = state;
        // While it starts, a session is listed without its terminal. It takes the focus once that is there.
        const id = s ? s.source + " " + s.id : scope.session ? "missing" : "";
        // The user may have gone on to another place by then. The first time this panel itself was loaded meanwhile.
        const late = visit === -1, now = !late && visit !== store.visits();
        if (now) from = document.activeElement; else if (late) from = store.visitedFrom();
        const chosen = now || id !== shown && !(late ? wentElsewhere : worksElsewhere)(root,from);
        shown = id;
        visit = store.visits();
        terminal.hidden = !scope.session;
        lent.show(scope.session);
        project.hidden = !!scope.session;
        answer.hidden = !isAnswer;
        if (!scope.session || !s) { talk.show(undefined,false); offer(undefined); }
        if (!scope.session) {
            surface.show(undefined);
            threads.root.hidden = !p;
            missing.hidden = !!p;
            threads.show(p,chosen);
            threads.setVisible(visible);
            return;
        }
        threads.setVisible(false);
        if (!s) {
            surface.show(undefined);
            path.hidden = true;
            work.show();
            bar.hidden = true;
            body.hidden = false;
            const listed = store.listed(scope.project);
            body.replaceChildren(listed === "loading" ? loading("세션 목록을 불러오는 중") : empty(absent[listed]));
            return;
        }
        if (changed) sessionBar(s);
        drawPath(s);
        work.show(s);
        if (isAnswer) {
            drawAnswer(s,result);
            body.hidden = true;
            for (const node of surface.nodes) node.classList.add("behind");
            talk.show(undefined,false);
            surface.show(undefined);
            offer(s.source === "ccc" ? {session:s.id,other:"terminal"} : undefined);
            if (chosen) answerText.focus();
            return;
        }
        body.hidden = s.source === "ccc";
        if (s.source === "external") {
            talk.show(undefined,false);
            offer(undefined);
            surface.show(undefined);
            if (changed) body.replaceChildren(empty(sessionState(s).text,{title:runtimes[s.refs.runtime] ?? s.refs.runtime}),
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
            offer(isTalk ? {session:s.id,other:"terminal"} : hasAnswer || talk.listens(s.id) || talk.known(s.id) ? {session:s.id,other:"talk"} : undefined);
        }
    }
    const off = store.on(draw), offChoice = watchChoice(() => { shown = undefined; draw(); });
    return {
        setVisible(next) { visible = next; surface.setVisible(next); talk.setVisible(next); if (next) draw(); else threads.setVisible(false); },
        setScope(next) { scope = next; draw(); },
        dirty:() => talk.dirty() || threads.dirty(),
        dispose() { off(); offChoice(); results.dispose(); lent.dispose(); talk.dispose(); work.dispose(); threads.dispose(); surface.dispose(); },
    };
};
