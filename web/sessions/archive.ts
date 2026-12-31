import "./archive.css";
import type { Answers } from "../app/answers";
import { createReading } from "../app/reading";
import type { PanelModule } from "../app/contract";
import { folderName } from "../app/dom";
import { homeOf, homeOfFolder, placeIn, placeOfCheckout, type Home } from "../app/family";
import { page } from "../app/page";
import { holds } from "../app/search";
import type { Project, Session } from "../app/store";
import { put } from "../app/tree";
import { button, empty, h, input, restFocus, row, section, select, setOptions, time } from "../ui";
import { icon, toolIcon } from "../ui/atoms/icon";
import { closePopoverSilently } from "../ui/molecules/float";
import { pressing } from "../ui/organisms/late";
import { archiveProject, complete } from "./menu";
import type { FoundTalk } from "./past";
import { nameOf, sessionState, talkName, toolName } from "./parts/state";
import { archiveTalk } from "./talk-archive";
import { olderWords, onArchive, openTalk, type TalkFolder } from "./talks";

type Answer = Answers["conversationFolders"];
/** One thing that was archived: a conversation that a CLI keeps, or a session of CCC. */
type Item = {at: number; name: string} & ({folder: TalkFolder; talk: FoundTalk} | {session: Session});
/** What was archived of one project. */
interface Group { id: string; name: string; path?: string; items: Item[] }
/** So many of one project stand there before the user asks for all. */
const first = 10;

/** By project, the one with the newest conversation first. */
export function groupsOf(folders: TalkFolder[], projects: Project[], sessions: Session[]): Group[] {
    const groups = new Map<string,Group>();
    function add(id: string, named: Omit<Group,"id" | "items">, item: Item) {
        const group = groups.get(id) ?? {id,...named,items:[]};
        group.items.push(item);
        groups.set(id,group);
    }
    const loose = {name:"프로젝트 없음"};
    const addTo = (home: Home, item: Item) => "path" in home ? add(home.path,{name:folderName(home.path),path:home.path},item)
        : home.project.loose ? add("loose",loose,item) : add(home.project.id,{name:home.project.name},item);
    for (const session of sessions) if (put(session)) {
        const project = projects.find(p => p.id === session.project), item = {at:session.activity?.since ?? session.createdAt ?? 0,name:nameOf(session).name,session};
        if (project) addTo(homeOf(project,projects),item);
    }
    for (const folder of folders) for (const talk of folder.talks) if (talk.archived) {
        const item = {at:talk.at,name:talkName(talk),folder,talk};
        if (folder.loose) add("loose",loose,item);
        else addTo(homeOfFolder(folder,projects),item);
    }
    const all = [...groups.values()];
    for (const {items} of all) items.sort((a,b) => b.at - a.at);
    return all.sort((a,b) => b.items[0].at - a.items[0].at);
}

/** Everything that was archived, to find it again and to bring it back. */
export const mount: PanelModule["mount"] = (root,app) => {
    const {store} = page(), open = new Set<string>();
    let answer: Answer | undefined, drawn = "", pending = false, disposed = false;
    const busy = new Set<string>();
    const search = input({type:"search",label:"보관한 대화 검색",placeholder:"보관한 대화 검색",oninput:() => draw(true)}), chosen = select([],{label:"프로젝트",onchange:() => draw(true),onclose:() => flushOptions()});
    const tools = h("div",{class:"put-tools"},search,chosen), problem = h("div",{class:"ui-stack"}), list = h("div",{class:"put-list"});
    // With nothing left to press, the focus stays in this part and does not go back to the beginning of the page.
    const own = h("div",{tabIndex:-1,class:"put-page"},h("p",{class:"ui-quiet"},"보관한 대화는 스레드 목록에 나오지 않습니다. 보관을 해제하면 원래 자리로 돌아갑니다."),tools,problem,list);
    root.append(own);
    const pressed = pressing(list,() => {
        if (!pending || disposed) return;
        pending = false;
        draw();
    });
    const selectBusy = () => chosen.getAttribute("aria-expanded") === "true";
    function closeChosen() {
        const popover = chosen.popoverTargetElement as HTMLElement | null;
        if (popover?.matches?.(":popover-open")) closePopoverSilently(popover);
        chosen.setAttribute("aria-expanded","false");
    }
    let pendingOptions = false;
    const flushOptions = () => {
        if (disposed || !pendingOptions || selectBusy()) return;
        if (answer) draw(); else pendingOptions = false;
    };
    const reading = createReading(app), talks = reading.reader({of:() => "all",place:problem,waiting:"보관한 대화를 찾는 중",events:["conversation.archived"],every:60_000,
        read:(_all,signal) => app.request("conversationFolders",{},signal),draw(value) { answer = value; draw(); }});

    /** Each thing once at a time. One tool takes seconds, and the others need not wait for it. */
    async function doing(what: string, work: () => Promise<unknown>) {
        if (busy.has(what)) return;
        busy.add(what);
        try { await work(); } catch (error) { app.failed(error); } finally { busy.delete(what); }
    }
    // Archived is everything here, so it says how the session is otherwise.
    const sessionOf = (s: Session, at: number) => row({lead:toolIcon(s.refs.runtime),title:nameOf(s).name,tip:s.title,data:{key:"s:" + s.id,session:s.id},open:() => app.select({project:s.project,session:s.id}),
        detail:h("span",{},[placeOfCheckout(store.project(s.project),s.refs.cwdRef)?.text,toolName(s.refs.runtime),s.refs.environment === "docker" && "Docker",sessionState({...s,completed:undefined}).label].filter(Boolean).join(" · "),at ? " · " : "",at ? time(at) : ""),
        actions:[button("보관 해제",() => doing(s.id,() => complete(app,s,false,{})),{data:{key:"a:" + s.id}})]});
    const talkOf = (folder: TalkFolder, talk: FoundTalk) => row({lead:toolIcon(talk.runtime),title:talkName(talk),tip:talkName(talk) + "\n" + folder.path,data:{key:"t:" + talk.id,talk:talk.id},
        detail:h("span",{},[placeIn(folder)?.text,toolName(talk.runtime),talk.app && "앱",talk.unopenable && "이어갈 수 없음",talk.environment === "docker" && "Docker"].filter(Boolean).join(" · ") + " · ",time(talk.at)),
        actions:[button("보관 해제",() => doing(talk.id,() => archiveTalk(app,talk,{},() => void doing("open:" + talk.id,() => openTalk(app,folder,{...talk,archived:undefined})))),{data:{key:"a:" + talk.id}})]});
    function groupOf(group: Group, all: boolean) {
        const shown = all || open.has(group.id) ? group.items : group.items.slice(0,first), left = group.items.length - shown.length;
        const made = section(group.name,[...shown.map(i => "session" in i ? sessionOf(i.session,i.at) : talkOf(i.folder,i.talk)),left > 0 && button("모두 보기 " + group.items.length,() => { open.add(group.id); draw(true); },{kind:"quiet",data:{key:"o:" + group.id}})],group.path ? {hint:group.path} : {});
        made.dataset.group = group.id;
        return made;
    }
    /** What it draws of the page. A list that is drawn anew under the pointer loses the click. */
    const sessions = () => store.projects().flatMap(p => store.sessions(p.id)).filter(put);
    const known = () => JSON.stringify([sessions(),store.projects().map(p => [p.id,p.name,p.archived,p.checkouts.map(c => c.path)])]);
    function draw(immediate = false) {
        if (!immediate && pressed()) { pending = true; return; }
        pending = false;
        drawn = known();
        const active = document.activeElement;
        const inTools = tools.contains(active);
        const inList = active instanceof HTMLElement && list.contains(active);
        const at = inList ? active.dataset.key : undefined;
        const atGroup = inList ? active.dataset.group : undefined;
        tools.hidden = !answer;
        if (!answer) {
            pendingOptions = false;
            closeChosen();
            list.replaceChildren();
            if (inTools || inList) restFocus(own);
            return;
        }
        const query = search.value.trim(), {incomplete} = answer, groups = groupsOf(answer.folders,store.projects(),sessions());
        const nextOptions = [{value:"",label:"모든 프로젝트"},...groups.map(({id,name}) => ({value:id,label:name}))];
        const optionsChanged = nextOptions.length !== chosen.offered.length
            || nextOptions.some((o,i) => o.value !== chosen.offered[i]?.value || o.label !== chosen.offered[i]?.label);
        if (optionsChanged || pendingOptions) {
            if (selectBusy()) pendingOptions = true;
            else { pendingOptions = false; setOptions(chosen,nextOptions); }
        }
        const wanted = groups.filter(g => !chosen.value || g.id === chosen.value)
            .map(g => ({...g,items:!query || holds(g.name,query) ? g.items : g.items.filter(({name}) => holds(name,query))})).filter(g => g.items.length);
        const projects = chosen.value ? [] : store.projects().filter(p => p.archived && !p.loose && holds(p.name,query));
        tools.hidden = !groups.length && !store.projects().some(p => p.archived && !p.loose);
        if (tools.hidden) closeChosen();
        list.replaceChildren(...(incomplete ? [h("p",{class:"ui-quiet"},"일부 기록을 읽지 못해 빠진 대화가 있을 수 있습니다.")] : []),
            ...(answer?.folders.some(f => f.older) ? [h("p",{class:"ui-quiet"},olderWords)] : []),
            ...(projects.length ? [section("보관한 프로젝트",projects.map(p => row({lead:icon("folder"),title:p.name,tip:p.checkouts.map(c => c.path).join("\n"),data:{key:"p:" + p.id},
                open() { app.select({project:p.id}); void store.loadSessions(p.id); },actions:[button("복원",() => doing(p.id,() => archiveProject(app,p)),{data:{key:"r:" + p.id}})]})))] : []),
            ...wanted.map(g => groupOf(g,!!query)),
            ...(wanted.length || projects.length ? [] : [empty(tools.hidden ? "보관한 대화가 없습니다." : "찾는 대화가 없습니다.")]));
        if (inTools && tools.hidden) { restFocus(own); return; }
        if (!inList) return;
        if (active === list && document.activeElement === list) return;
        // The next conversation is not the one that was meant by a second Enter. All of a project are shown: the focus stays there.
        const same = at !== undefined ? list.querySelector<HTMLElement>(`[data-key="${CSS.escape(at)}"]`) : null;
        const groupId = at?.startsWith("o:") ? at.slice(2) : atGroup;
        const group = groupId !== undefined ? list.querySelector<HTMLElement>(`[data-group="${CSS.escape(groupId)}"]`) : null;
        restFocus(same ?? group ?? list);
    }
    const stops = [onArchive(() => void talks.refresh()),store.on(() => { if (answer && known() !== drawn) draw(); })];
    return reading.panel({dispose() {
        disposed = true;
        closeChosen();
        for (const stop of stops) stop();
        own.remove();
    }});
};
