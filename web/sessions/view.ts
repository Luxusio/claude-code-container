import type { App, PanelModule, Scope } from "../app/contract";
import { field, form } from "../app/dialogs";
import { folderName, h } from "../app/dom";
import { runtimes, sessionState } from "../app/labels";
import { page } from "../app/page";
import type { Project, Session } from "../app/store";
import { createSurface } from "../terminal/surface";
import { connectFolder } from "./create";
import { resumeLabel, resumeSession, resumeTitle } from "./resume";
import { relations } from "../app/tree";
import { button } from "../ui";
import { forkBlocked, forkSession } from "./fork";
import { pathBack } from "./parts/session";
import { withoutTerminal } from "./parts/state";
import { stopLabel, stopSession } from "./stop";
import { createWork } from "./work";
import "./view.css";

const states = {ready:"",missing:"폴더를 찾을 수 없음",replaced:"다른 폴더로 바뀜"};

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
    const rename = async () => {
        const name = h("input",{type:"text",required:true,maxLength:200,value:project.name});
        await form({title:"프로젝트 이름",action:"저장",body:[field("이름",name)],async submit() {
            const params = {project:project.id,name:name.value};
            await app.change({about:project.name + " 프로젝트 이름",done:() => "바꿨습니다.",run:send => send("projectRename",params)});
            await store.load();
        }});
    };
    const archive = async () => {
        if (!project.archived && !await app.confirm({title:"프로젝트를 보관할까요?",text:"목록에서 숨깁니다. 실행 중인 세션, 작업 사본, 파일은 그대로 유지됩니다.",action:"보관"})) return;
        await run("프로젝트 보관",project.archived ? "복원했습니다." : "보관했습니다.","projectArchive",{archived:!project.archived});
    };
    return h("div",{class:"overview"},h("h1",{},project.name),
        h("div",{class:"line"},!project.archived && h("button",{type:"button",class:"primary",data:{action:"new-session"},onclick:() => page().newSession(project.id)},"새 세션"),
            h("button",{type:"button",class:"plain",onclick:() => void rename()},"이름 변경"),h("button",{type:"button",class:"plain",onclick:() => void archive()},project.archived ? "복원" : "보관")),
        h("h2",{},"작업 사본"),...project.checkouts.map(c => h("div",{class:"checkout"},h("div",{},h("b",{},folderName(c.path)),h("code",{},c.path),c.state !== "ready" && h("small",{class:"warn"},states[c.state])),
            c.state !== "ready" && h("button",{type:"button",class:"plain",onclick:() => void connectFolder(app,project,c.id)},"새 위치 연결"),
            project.checkouts.length > 1 && h("button",{type:"button",class:"plain",onclick:async () => {
                const text = c.path + " 폴더와 파일은 삭제하지 않습니다.";
                if (await app.confirm({title:"연결을 해제할까요?",text,action:"연결 해제"})) await run(c.path + " 폴더","연결을 해제했습니다.","checkoutDisconnect",{checkout:c.id});
            }},"연결 해제"))),
        h("button",{type:"button",class:"plain",onclick:() => void connectFolder(app,project)},"＋ 폴더 연결"));
}

/** The middle of the session screen: the terminal of a session, or the overview of a project. */
export const mount: PanelModule["mount"] = (root,app,first) => {
    let scope: Scope = first, visible = false, drawn = "", shown: string | undefined, visit = -1;
    const {store} = page();
    const surface = createSurface(app);
    const bar = h("div",{class:"bar"}), body = h("div",{class:"session-info",hidden:true});
    const path = h("div",{hidden:true}), work = createWork(app);
    const terminal = h("div",{class:"term"},path,bar,work.root,body,...surface.nodes);
    const project = h("div",{class:"project-view",hidden:true});
    root.append(terminal,project);

    async function complete(s: Session, completed: boolean) {
        const of = {project:s.project,session:s.id}, done = () => completed ? "완료로 표시했습니다." : "다시 목록에 표시했습니다.";
        try { await app.change({about:"‘" + s.title + "’ 세션",of,done,run:send => send("sessionComplete",{project:s.project,id:s.id,completed})}); }
        catch (error) { app.failed(error); }
        await store.loadSessions(s.project);
    }
    function sessionBar(s: Session, p?: Project) {
        const {mark,label} = sessionState(s), checkout = p?.checkouts.find(c => c.id === s.refs.cwdRef);
        const own = s.source === "ccc", ended = s.state !== "running";
        const {environment = ""} = s.refs, others = p?.checkouts.filter(c => c.id !== s.refs.cwdRef && s.refs.checkouts?.includes(c.id)) ?? [];
        const end = async () => { if (await stopSession(app,s) && scope.session === s.id) app.select(after(s)); };
        const stop = h("button",{type:"button",data:{action:"stop"},onclick:() => void end()},stopLabel(s));
        const place = environment === "docker" ? "Docker" : environment.includes("/") ? environment : "이 컴퓨터 · 사용자 권한 전체";
        bar.replaceChildren(h("i",{class:"dot " + mark}),h("b",{data:{state:s.state}},label),
            own ? h("span",{class:"badge " + (s.refs.environment ?? ""),title:environment === "docker" ? "프로젝트의 컨테이너에서 실행" : environment.includes("/") ? "Extension이 제공하는 실행 환경" : "이 컴퓨터의 사용자 권한 전체로 실행됩니다. CCC가 제한할 수 없습니다."},place) : "",
            own && s.refs.profile !== "default" ? h("span",{class:"badge"},s.refs.profile) : "",checkout ? h("span",{class:"quiet clip grow",title:[checkout,...others].map(c => c.path).join("\n")},folderName(checkout.path) + (others.length ? " 외 " + others.length + "개 폴더" : "")) : h("span",{class:"grow"}),
            ...(own ? [s.resumable === true && h("button",{type:"button",data:{action:"resume"},title:resumeTitle(s),onclick:() => void resumeSession(app,s)},resumeLabel(s)),
                ended && s.mode !== "pipe" && h("button",{type:"button",data:{action:"again"},onclick:() => page().newSession(s.project,s)},"같은 설정으로 새 세션"),
                s.fork && button("포크",() => void forkSession(app,s),{kind:"quiet",blocked:forkBlocked(s),data:{action:"fork"}}),
                h("button",{type:"button",data:{action:"archive"},title:"완료한 세션으로 표시하고 목록에서 접습니다. 실행 중이면 계속 실행됩니다. 세션 기록은 프로젝트마다 16개까지입니다. 가득 차면 보관하지 않은 끝난 세션부터 제거하고, 보관한 세션은 직접 제거할 때까지 목록에 둡니다. 보관해도 출력은 저장하지 않습니다. 실행 중인 세션이 하나도 없이 30분이 지나거나 컴퓨터를 다시 시작하면 출력은 사라집니다.",onclick:() => void complete(s,!s.completed)},s.completed ? "보관 해제" : "보관"),
                stop].filter(b => !!b) : ended ? [stop] : []));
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
            if (changed) project.replaceChildren(p ? overview(app,p,() => onScreen(p.id)) : h("p",{class:"empty"},"이 프로젝트를 찾을 수 없습니다."));
            return;
        }
        if (!s) {
            surface.show(undefined);
            path.hidden = true;
            work.show();
            bar.replaceChildren();
            body.hidden = false;
            body.replaceChildren(h("p",{class:"empty"},absent[store.listed(scope.project)]));
            return;
        }
        if (changed) sessionBar(s,p);
        drawPath(s);
        work.show(s);
        body.hidden = s.source === "ccc";
        if (s.source === "external") {
            surface.show(undefined);
            if (changed) body.replaceChildren(h("div",{class:"empty"},h("h2",{},runtimes[s.refs.runtime] ?? s.refs.runtime),
                h("p",{},withoutTerminal(s.state)),
                h("p",{class:"quiet"},"세션 ID " + s.id)));
        } else surface.show(s,chosen);
    }
    const off = store.on(draw);
    return {
        setVisible(next) { visible = next; surface.setVisible(next); if (next) draw(); },
        setScope(next) { scope = next; draw(); },
        dispose() { off(); work.dispose(); surface.dispose(); },
    };
};
