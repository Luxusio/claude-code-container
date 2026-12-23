import type { App, PanelModule, Scope } from "../app/contract";
import { folderName } from "../app/dom";
import { runtimes, sessionState } from "../app/labels";
import { page } from "../app/page";
import { rename as askName } from "../app/questions";
import type { Project, Session } from "../app/store";
import { createSurface } from "../terminal/surface";
import { connectFolder } from "./create";
import { resumeLabel, resumeSession, resumeTitle } from "./resume";
import { relations } from "../app/tree";
import { badge, button, empty, h, iconButton, menu, type MenuItem } from "../ui";
import { forkBlocked, forkSession } from "./fork";
import { stateDot } from "./parts/session";
import { pathBack } from "./parts/work";
import { stopLabel, stopSession } from "./stop";
import { createWork } from "./work";
import "./view.css";

const states = {ready:"",missing:"폴더를 찾을 수 없음",replaced:"다른 폴더로 바뀜"};

const archiving = "완료한 세션으로 표시하고 목록에서 접습니다. 실행 중이면 계속 실행됩니다. 세션 기록은 프로젝트마다 16개까지입니다. "
    + "가득 차면 보관하지 않은 끝난 세션부터 제거하고, 보관한 세션은 직접 제거할 때까지 목록에 둡니다. 보관해도 출력은 저장하지 않습니다. "
    + "실행 중인 세션이 하나도 없이 30분이 지나거나 컴퓨터를 다시 시작하면 출력은 사라집니다.";

/** Where a session runs. A place without protection stands out. */
function placeBadge(environment: string) {
    if (environment === "docker") return Object.assign(badge("Docker"),{title:"프로젝트의 컨테이너에서 실행"});
    if (environment.includes("/")) return Object.assign(badge(environment),{title:"플러그인이 제공하는 실행 환경"});
    return Object.assign(badge("이 컴퓨터 · 사용자 권한 전체","wait"),{title:"이 컴퓨터의 사용자 권한 전체로 실행됩니다. CCC가 제한할 수 없습니다."});
}

/** Why a session is not in the list. Only a list that was read can tell that it is gone. */
const absent = {
    read:"이 세션은 목록에 없습니다. 종료 후 제거되었습니다.",
    loading:"세션 목록을 불러오는 중입니다.",
    failed:"세션 목록을 읽지 못했습니다. 세션은 아직 실행 중일 수 있습니다. 목록을 자동으로 다시 읽습니다.",
};

/** `shown`: whether the overview of this project is on screen. A session of the project is shown in the same panel. */
function overview(app: App, project: Project, shown: () => boolean) {
    const {store} = page();
    /** `about` is what changes in the project, and `done` how it ended. */
    const run = async (about: string, done: string, action: string, params: object) => {
        const of = {project:project.id};
        try {
            await app.change({about,of,shown,done:() => done,run:send => send(action,{...of,...params})});
            await store.load();
        } catch (error) { app.failed(error); }
    };
    const rename = () => {
        const back = document.activeElement;
        return askName(app,{title:"프로젝트 이름",name:project.name,back,async submit(name) {
            const params = {project:project.id,name};
            await app.change({about:project.name + " 프로젝트 이름",done:() => "바꿨습니다.",run:send => send("projectRename",params)});
            await store.load();
        }});
    };
    const archive = async () => {
        if (!project.archived && !await app.confirm({title:"프로젝트를 보관할까요?",text:"목록에서 숨깁니다. 실행 중인 세션, 작업 사본, 파일은 그대로 유지됩니다.",action:"보관"})) return;
        await run("프로젝트 보관",project.archived ? "복원했습니다." : "보관했습니다.","projectArchive",{archived:!project.archived});
    };
    const copyOf = (c: Project["checkouts"][number]) => h("div",{class:"checkout"},
        h("div",{},h("b",{},folderName(c.path)),h("code",{},c.path),c.state !== "ready" && h("small",{class:"warn"},states[c.state])),
        c.state !== "ready" && button("새 위치 연결",() => void connectFolder(app,project,c.id)),
        project.checkouts.length > 1 && button("연결 해제",() => void disconnect(c)));
    const disconnect = async (c: Project["checkouts"][number]) => {
        const sure = await app.confirm({title:"연결을 해제할까요?",text:c.path + " 폴더와 파일은 삭제하지 않습니다.",action:"연결 해제"});
        if (sure) await run(c.path + " 폴더","연결을 해제했습니다.","checkoutDisconnect",{checkout:c.id});
    };
    return h("div",{class:"overview"},h("h1",{},project.name),
        h("div",{class:"line"},!project.archived && button("새 세션",() => page().newSession(project.id),{kind:"main",data:{action:"new-session"}}),
            button("이름 변경",() => void rename()),button(project.archived ? "복원" : "보관",() => void archive())),
        h("h2",{},"작업 사본"),...project.checkouts.map(copyOf),
        button("폴더 연결",() => void connectFolder(app,project),{icon:"plus"}));
}

/** The middle of the session screen: the terminal of a session, or the overview of a project. */
export const mount: PanelModule["mount"] = (root,app,first) => {
    let scope: Scope = first, visible = false, drawn = "", shown: string | undefined, visit = -1;
    const {store} = page();
    const surface = createSurface(app);
    // Only these two are drawn anew, so an open menu stays open while the session goes on.
    const about = h("div",{class:"about"}), next = h("div",{class:"next"}), more = iconButton("more","세션 메뉴",undefined,{data:{action:"session-menu"}});
    const bar = h("div",{class:"bar"},about,next,more), body = h("div",{class:"session-info",hidden:true});
    const path = h("div",{hidden:true}), work = createWork(app);
    const terminal = h("div",{class:"term"},path,bar,work.root,body,...surface.nodes);
    const project = h("div",{class:"project-view",hidden:true});
    root.append(terminal,project);
    menu(more,() => { const s = store.session(scope.project,scope.session); return s ? sessionMenu(s) : []; });

    async function complete(s: Session, completed: boolean) {
        const of = {project:s.project,session:s.id}, done = () => completed ? "완료로 표시했습니다." : "다시 목록에 표시했습니다.";
        try { await app.change({about:"‘" + s.title + "’ 세션",of,done,run:send => send("sessionComplete",{project:s.project,id:s.id,completed})}); }
        catch (error) { app.failed(error); }
        await store.loadSessions(s.project);
    }
    function sessionBar(s: Session, p?: Project) {
        const checkout = p?.checkouts.find(c => c.id === s.refs.cwdRef);
        const others = p?.checkouts.filter(c => c !== checkout && s.refs.checkouts?.includes(c.id)) ?? [];
        const own = s.source === "ccc", ended = s.state !== "running", {environment = "",profile} = s.refs;
        const quiet = (label: string, action: string, run: () => unknown, title = "") => Object.assign(button(label,run,{kind:"quiet",data:{action}}),{title});
        const folder = checkout && folderName(checkout.path), paths = checkout ? [checkout,...others].map(c => c.path).join("\n") : "";
        about.replaceChildren(...([stateDot(s),h("b",{data:{state:s.state}},sessionState(s).label),
            own && placeBadge(environment),
            own && profile && profile !== "default" && badge(profile),
            // The heading of the page names the project already.
            folder && (folder !== p?.name || others.length) && h("span",{class:"ui-quiet ui-clip",title:paths},folder + (others.length ? " 외 " + others.length + "개 폴더" : ""))]
            .filter(e => !!e)));
        about.title = paths;
        next.replaceChildren(...([own && s.resumable && quiet(resumeLabel(s),"resume",() => resumeSession(app,s),resumeTitle(s)),
            own && ended && s.mode !== "pipe" && quiet("같은 설정으로 새 세션","again",() => page().newSession(s.project,s))].filter(e => !!e)));
        more.hidden = !sessionMenu(s).length;
    }
    /** What is needed seldom, or ends something. */
    function sessionMenu(s: Session): MenuItem[] {
        const own = s.source === "ccc", item = (label: string, action: string, run: () => unknown, rest: Partial<MenuItem> = {}): MenuItem => ({label,run,data:{action},...rest});
        return [
            ...(own && s.fork ? [item("포크","fork",() => void forkSession(app,s),{blocked:forkBlocked(s)})] : []),
            ...(own ? [item(s.completed ? "보관 해제" : "보관","archive",() => complete(s,!s.completed),{title:archiving})] : []),
            ...(own || s.state !== "running" ? [item(stopLabel(s),"stop",() => void stop(s),{danger:true})] : []),
        ];
    }
    async function stop(s: Session) {
        if (await stopSession(app,s) && scope.session === s.id) app.select(after(s));
    }
    /** Where the user goes on when a session is removed: to the one it came from. */
    const after = ({project,parent}: Session) => ({project,...(parent && store.session(project,parent) ? {session:parent} : {})});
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
        const state = JSON.stringify([scope,p,s]);
        const changed = state !== drawn;
        drawn = state;
        // While it starts, a session is listed without its terminal. It takes the focus once that is there.
        const id = s ? s.source + " " + s.id : scope.session ? "missing" : "";
        const chosen = id !== shown || visit !== store.visits();
        shown = id;
        visit = store.visits();
        terminal.hidden = !scope.session;
        project.hidden = !!scope.session;
        if (!scope.session) {
            surface.show(undefined);
            const onScreen = (id: string) => scope.project === id && !scope.session;
            if (changed) project.replaceChildren(p ? overview(app,p,() => onScreen(p.id)) : empty("이 프로젝트를 찾을 수 없습니다."));
            return;
        }
        if (!s) {
            surface.show(undefined);
            path.hidden = true;
            work.show();
            about.replaceChildren();
            next.replaceChildren();
            more.hidden = true;
            body.hidden = false;
            body.replaceChildren(empty(absent[store.listed(scope.project)]));
            return;
        }
        if (changed) sessionBar(s,p);
        drawPath(s);
        work.show(s);
        body.hidden = s.source === "ccc";
        if (s.source === "external") {
            surface.show(undefined);
            if (changed) body.replaceChildren(empty(sessionState(s).text,{title:runtimes[s.refs.runtime] ?? s.refs.runtime}),
                h("p",{class:"ui-quiet session-id"},"세션 ID " + s.id));
        } else surface.show(s,chosen);
    }
    const off = store.on(draw);
    return {
        setVisible(next) { visible = next; surface.setVisible(next); if (next) draw(); },
        setScope(next) { scope = next; draw(); },
        dispose() { off(); work.dispose(); surface.dispose(); },
    };
};
