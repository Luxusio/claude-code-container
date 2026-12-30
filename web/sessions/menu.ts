import type { App, Scope } from "../app/contract";
import { folderLabel, showFolder } from "../app/folder";
import { page } from "../app/page";
import type { Project, Session } from "../app/store";
import type { MenuItem } from "../ui";
import { archiveOver, archiveTold } from "./archive-told";
import { forkBlocked, forkSession } from "./fork";
import { renameProject, renameSession } from "./name";
import { closes, closeSession, reopens, reopenSession, stopLabel, stopSession } from "./stop";
import { archived, waits as waiting } from "../app/tree";
import { toolName } from "./parts/state";
import type { FoundTalk } from "./past";
import { whyNotHere } from "./talk-archive";

const archiving = "완료한 세션으로 표시하고 설정의 보관한 대화로 옮깁니다. 실행 중이면 계속 실행됩니다. 도구가 보관 기능을 열어 두었으면 그 도구의 대화도 보관합니다. 보관하지 않은 세션 기록은 프로젝트마다 16개까지입니다. "
    + "가득 차면 끝난 지 가장 오래된 것부터 제거하고, 보관한 세션은 이 수에 넣지 않고 직접 제거할 때까지 둡니다. 보관해도 출력은 저장하지 않습니다. "
    + "실행 중인 세션이 하나도 없이 30분이 지나거나 컴퓨터를 다시 시작하면 출력은 사라집니다.";

/** Archives a session, or brings it back. `of`: what the user looks at while they do it, for a list of many projects nothing of one. */
export async function complete(app: App, s: Session, completed: boolean, of: Scope = {project:s.project,session:s.id}) {
    const tool = toolName(s.refs.runtime);
    const more = {tool:completed ? " " + tool + "의 대화도 보관했습니다." : "",ccc:"",refused:" " + tool + "의 대화는 바꾸지 못했습니다."};
    interface Done { conversation?: keyof typeof more }
    const done = ({conversation}: Done) => (completed ? "보관했습니다." + (s.state === "running" ? " 프로그램은 계속 실행됩니다." : "") : "보관을 해제했습니다.") + (conversation ? more[conversation] : "");
    try {
        const {value,told} = await app.change<Done>({about:"‘" + s.title + "’ 세션",of,done,run:send => send<Done>("sessionComplete",{project:s.project,id:s.id,completed})});
        if (told) archiveOver();
        else archiveTold(app,"‘" + s.title + "’ 세션" + (completed ? "을 " : "의 ") + done(value),completed ? {undo:() => complete(app,s,false)} : {open:() => app.select({project:s.project,session:s.id})});
    } catch (error) { app.failed(error,{about:"‘" + s.title + "’ 세션 " + (completed ? "보관:" : "보관 해제:")}); }
    await page().store.loadSessions(s.project);
}
/** Loose sessions in the exact order shown in the sidebar ("최근"): waiting first, newest first. */
function looseRows() {
    const {store} = page();
    const waits = (row: {work: {waiting: number}; session?: Session}) => row.work.waiting > 0 || !!row.session && waiting(row.session);
    const parts = store.projects().filter(p => p.loose && !p.archived).map(p => ({p,rows:store.rows(p.id).active})).reverse();
    return [...parts.filter(part => part.rows.some(waits)),...parts.filter(part => !part.rows.some(waits))]
        .flatMap(({p,rows}) => rows.flatMap(row => row.session ? [{project:p.id,session:row.session}] : []));
}
function listedBefore(s: Session): string[] {
    const {store} = page();
    if (store.project(s.project)?.loose) return looseRows().map(({session}) => session.id);
    return store.rows(s.project).active.flatMap(row => row.session ? [row.session.id] : []);
}
/** Picks the next running session (preferring running non-archived parent, then neighbor in list order) without jumping into dead or unrelated sessions. */
function selectNext(app: App, s: Session, before: string[]) {
    const {store} = page(), view = store.view();
    if (!("project" in view) || view.project !== s.project || view.session !== s.id) return;
    const parent = s.parent && s.parent !== s.id ? store.sessions(s.project).find(o => o.id === s.parent && !archived(o) && o.state === "running") : undefined;
    if (parent) return app.select({project:s.project,session:parent.id});
    const index = before.indexOf(s.id), loose = !!store.project(s.project)?.loose;
    if (index >= 0) {
        const after = loose
            ? looseRows().filter(({session}) => session.id !== s.id && session.state === "running")
            : store.rows(s.project).active.flatMap(row => row.session && row.session.id !== s.id && row.session.state === "running" ? [{project:s.project,session:row.session}] : []);
        const byId = new Map(after.map(item => [item.session.id,item]));
        const next = before.slice(index + 1).map(id => byId.get(id)).find(Boolean)
            ?? before.slice(0,index).reverse().map(id => byId.get(id)).find(Boolean)
            ?? after[0];
        if (next) return app.select({project:next.project,session:next.session.id});
    }
    if (!loose) return app.select({project:s.project});
    store.show({page:"home"});
}
async function stop(app: App, s: Session) {
    const before = listedBefore(s);
    if (!await stopSession(app,s)) return;
    selectNext(app,s,before);
}
/** The next session of the list, as when a tab is closed. */
async function close(app: App, s: Session) {
    const before = listedBefore(s);
    if (!await closeSession(app,s)) return;
    selectNext(app,s,before);
}
export async function archiveProject(app: App, project: Project) {
    const {id,archived:hidden} = project;
    if (!hidden && !await app.confirm({title:"프로젝트를 보관할까요?",text:"목록에서 숨깁니다. 실행 중인 세션, 작업 사본, 파일은 그대로 유지됩니다.",action:"보관"})) return;
    try {
        await app.change({about:"‘" + project.name + "’ 프로젝트 " + (hidden ? "복원" : "보관"),done:() => hidden ? "복원했습니다." : "보관했습니다.",run:send => send("projectArchive",{project:id,archived:!hidden})});
        await page().store.load();
    } catch (error) { app.failed(error); }
}
/** The same actions as for a session, in the same place and order. */
export const projectMenu = (app: App, project: Project): MenuItem[] => [
    {label:"이름 변경",data:{action:"rename"},run:() => void renameProject(app,project)},
    ...(project.checkouts.length ? [{label:folderLabel,data:{action:"folder"},run:() => showFolder(app,project.id,project.checkouts[0].id)}] : []),
    {label:project.archived ? "복원" : "보관",data:{action:"archive"},run:() => void archiveProject(app,project)},
];
/** What can be done with a conversation that a CLI keeps. */
export const talkMenu = (app: App, {path}: {path: string}, talk: FoundTalk, acts: {open(): void; archive(): void}): MenuItem[] => [
    ...(talk.archived ? [] : [{label:"이어가기",data:{action:"open"},run:acts.open,blocked:whyNotHere(talk)}]),
    {label:talk.archived ? "보관 해제" : "보관",data:{action:"archive"},run:acts.archive},
    copyPath(app,path),
];
/** What can be done with a folder that is no project yet. */
export const folderMenu = (app: App, path: string, acts: {open(): void; create(): void}): MenuItem[] => [
    {label:"새 스레드",data:{action:"new"},run:acts.create},{label:"프로젝트로 열기",data:{action:"open"},run:acts.open},copyPath(app,path),
];
const copyPath = (app: App, path: string): MenuItem => ({label:"폴더 경로 복사",data:{action:"path"},
    async run() {
        try {
            await navigator.clipboard.writeText(path);
            app.say("폴더 경로를 복사했습니다.");
        } catch { app.say("복사하지 못했습니다. 폴더 경로는 " + path + "입니다.","error"); }
    }});
/** What can be done with a session itself. The last one ends something. */
export function sessionMenu(app: App, s: Session): MenuItem[] {
    const own = s.source === "ccc", item = (label: string, action: string, run: () => unknown, rest: Partial<MenuItem> = {}): MenuItem => ({label,run,data:{action},...rest});
    return [
        ...(own ? [item("이름 변경","rename",() => void renameSession(app,s))] : []),
        ...(own && s.fork ? [item("포크","fork",() => void forkSession(app,s),{blocked:forkBlocked(s)})] : []),
        ...(own ? [item(s.completed ? "보관 해제" : "보관","archive",() => complete(app,s,!s.completed),{title:archiving})] : []),
        ...(own ? [item(folderLabel,"folder",() => showFolder(app,s.project,s.refs.cwdRef))] : []),
        ...(closes(s) ? [item("닫기","close",() => void close(app,s),{danger:true})]
            : reopens(s) ? [item("되살리기","reopen",() => void reopenSession(app,s))]
            : own || s.state !== "running" ? [item(stopLabel(s),"stop",() => void stop(app,s),{danger:true})] : []),
    ];
}
