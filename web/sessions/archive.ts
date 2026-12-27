import "./archive.css";
import { createReading } from "../app/reading";
import type { PanelModule } from "../app/contract";
import { folderName } from "../app/dom";
import { page } from "../app/page";
import type { Project } from "../app/store";
import { button, empty, h, input, row, section, select, setOptions, time } from "../ui";
import { icon, toolIcon } from "../ui/atoms/icon";
import { archiveProject } from "./menu";
import type { FoundTalk } from "./past";
import { talkName, toolName } from "./parts/state";
import { archiveTalk } from "./talk-archive";
import { onArchive, openTalk, type TalkFolder } from "./talks";

interface Answer { folders: TalkFolder[]; incomplete: boolean }
/** The conversations of one project. */
interface Group { id: string; name: string; path?: string; talks: {folder: TalkFolder; talk: FoundTalk}[] }
/** So many of one project stand there before the user asks for all. */
const first = 10;

/** By project, the one with the newest conversation first. */
export function groupsOf(folders: TalkFolder[], projects: Pick<Project,"id" | "name">[]): Group[] {
    const groups = new Map<string,Group>();
    for (const folder of folders) for (const talk of folder.talks) if (talk.archived) {
        const project = !folder.loose && projects.find(p => p.id === folder.project), id = folder.loose ? "loose" : project ? project.id : folder.path;
        const group = groups.get(id) ?? {id,name:folder.loose ? "프로젝트 없음" : project ? project.name : folderName(folder.path),...(folder.loose || project ? {} : {path:folder.path}),talks:[]};
        group.talks.push({folder,talk});
        groups.set(id,group);
    }
    const all = [...groups.values()];
    for (const {talks} of all) talks.sort((a,b) => b.talk.at - a.talk.at);
    return all.sort((a,b) => b.talks[0].talk.at - a.talks[0].talk.at);
}

/** Everything that was archived, to find it again and to bring it back. */
export const mount: PanelModule["mount"] = (root,app) => {
    const {store} = page(), open = new Set<string>();
    let answer: Answer | undefined, busy = false, drawn = "";
    const search = input({type:"search",label:"보관한 대화 검색",placeholder:"보관한 대화 검색",oninput:() => draw()}), chosen = select([],{label:"프로젝트",onchange:() => draw()});
    const tools = h("div",{class:"put-tools"},search,chosen), problem = h("div",{class:"ui-stack"}), list = h("div",{class:"put-list"});
    const own = h("div",{},h("p",{class:"ui-quiet"},"보관한 대화는 왼쪽 목록에 나오지 않습니다. 보관을 해제하면 원래 자리로 돌아갑니다."),tools,problem,list);
    root.append(own);
    const reading = createReading(app), talks = reading.reader({of:() => "all",place:problem,waiting:"보관한 대화를 찾는 중",every:60_000,
        read:(_all,signal) => app.request<Answer>("conversationFolders",{},signal),draw(value) { answer = value; draw(); }});

    /** One thing at a time. */
    async function doing(work: () => Promise<unknown>) {
        if (busy) return;
        busy = true;
        try { await work(); } catch (error) { app.failed(error); } finally { busy = false; }
    }
    const rowOf = ({folder,talk}: Group["talks"][number]) => row({lead:toolIcon(talk.runtime),title:talkName(talk),tip:talkName(talk) + "\n" + folder.path,data:{talk:talk.id},
        detail:h("span",{},[toolName(talk.runtime),talk.app && "앱",talk.environment === "docker" && "Docker"].filter(Boolean).join(" · ") + " · ",time(talk.at)),
        actions:[button("보관 해제",() => doing(() => archiveTalk(app,talk,{},() => void doing(() => openTalk(app,folder,{...talk,archived:undefined})))),{data:{key:"a:" + talk.id}})]});
    function groupOf(group: Group, all: boolean) {
        const shown = all || open.has(group.id) ? group.talks : group.talks.slice(0,first), left = group.talks.length - shown.length;
        const made = section(group.name,[...shown.map(rowOf),left > 0 && button("모두 보기 " + group.talks.length,() => { open.add(group.id); draw(); },{kind:"quiet"})],group.path ? {hint:group.path} : {});
        made.dataset.group = group.id;
        return made;
    }
    /** What it draws of the page. A list that is drawn anew under the pointer loses the click. */
    const known = () => JSON.stringify(store.projects().map(p => [p.id,p.name,p.archived,p.checkouts.map(c => c.path)]));
    function draw() {
        drawn = known();
        tools.hidden = !answer;
        if (!answer) return list.replaceChildren();
        const query = search.value.trim().toLowerCase(), groups = groupsOf(answer.folders,store.projects());
        setOptions(chosen,[{value:"",label:"모든 프로젝트"},...groups.map(({id,name}) => ({value:id,label:name}))]);
        const wanted = groups.filter(g => !chosen.value || g.id === chosen.value)
            .map(g => ({...g,talks:!query || g.name.toLowerCase().includes(query) ? g.talks : g.talks.filter(({talk}) => talkName(talk).toLowerCase().includes(query))})).filter(g => g.talks.length);
        const projects = chosen.value ? [] : store.projects().filter(p => p.archived && !p.loose && p.name.toLowerCase().includes(query));
        tools.hidden = !groups.length && !store.projects().some(p => p.archived && !p.loose);
        const held = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
        list.replaceChildren(...(answer.incomplete ? [h("p",{class:"ui-quiet"},"일부 기록을 읽지 못해 빠진 대화가 있을 수 있습니다.")] : []),
            ...(projects.length ? [section("보관한 프로젝트",projects.map(p => row({lead:icon("folder"),title:p.name,tip:p.checkouts.map(c => c.path).join("\n"),
                open() { app.select({project:p.id}); void store.loadSessions(p.id); },actions:[button("복원",() => doing(() => archiveProject(app,p)),{data:{key:"r:" + p.id}})]})))] : []),
            ...wanted.map(g => groupOf(g,!!query)),
            ...(wanted.length || projects.length ? [] : [empty(tools.hidden ? "보관한 대화가 없습니다." : "찾는 대화가 없습니다.")]));
        if (held) list.querySelector<HTMLElement>(`[data-key="${CSS.escape(held)}"]`)?.focus();
    }
    const stops = [onArchive(() => void talks.refresh()),store.on(() => { if (answer && known() !== drawn) draw(); })];
    return reading.panel({dispose() {
        for (const stop of stops) stop();
        own.remove();
    }});
};
