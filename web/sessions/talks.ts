import type { Answers } from "../app/answers";
import type { Command } from "../app/commands";
import type { App } from "../app/contract";
import { folderName, icon } from "../app/dom";
import { homeOfFolder, keyOf, placeIn, type Placed as KnownFolder } from "../app/family";
import { load, page } from "../app/page";
import { holds } from "../app/search";
import type { Project } from "../app/store";
import { iconButton } from "../ui/atoms/button";
import { h } from "../ui/element";
import { contextMenu } from "../ui/context";
import type { FoundTalk } from "./past";
import { toolIcon } from "../ui/atoms/icon";
import { indented, placeMark } from "./parts/session";
import { openElsewhere, shortAgo, talkName, toolName } from "./parts/state";
import { bare } from "../ui/atoms/bare";

/** `project`: it is connected. `loose`: it stands for no project of the user, for example a folder that an app made for one conversation. */
export interface TalkFolder extends KnownFolder { checkout?: string; loose?: true; talks: FoundTalk[]; older?: true }
type Answer = Answers["conversationFolders"];
/** A project with all rows below it. */
export interface Block { path: string; rows: HTMLElement[] }
interface Placed { folder: TalkFolder; talk: FoundTalk }

/** The server gives no more than these. */
export const olderWords = "폴더마다 최근 대화 200개까지만 보입니다. 더 오래된 대화는 그 폴더의 터미널에서 claude --resume이나 codex resume으로 찾으세요.";
/** So many conversations of one project, and so many folders that are not connected, stand there before the user asks for all. */
const few = 3, first = 8;
/** The list is read again this often while somebody can see it. Reading looks only at what has changed. */
const every = 60_000;
/** The list on the left waits this long for the conversations, so that they do not push away what is already there. */
const patience = 3000;

/** A line that opens or closes a part of the list. It ends with an arrow and begins below the names, so it does not look like a folder. */
export function foldLine(key: string, label: string, shown: boolean, press: () => void) {
    const button = bare({class:"fold",data:{key},onclick:press},h("span",{},label),icon("open"));
    button.setAttribute("aria-expanded",String(shown));
    return button;
}

const archiveEvents = new EventTarget();
/** A conversation was archived or brought back, wherever on the page. */
export const archiveChanged = () => void archiveEvents.dispatchEvent(new Event("change"));
/** Returns the removal. */
export function onArchive(changed: () => void) {
    archiveEvents.addEventListener("change",changed);
    return () => archiveEvents.removeEventListener("change",changed);
}
/** The server knows where another working tree belongs. A folder inside of a project is connected to that, so that it does not become another one. */
async function connected(app: App, {path,loose,project:own,origin,inner}: Pick<TalkFolder,"path" | "loose" | "project" | "origin" | "inner">): Promise<Project> {
    const {value:project} = await app.change({about:path + (loose ? " 폴더 열기" : " 프로젝트 열기"),done:() => undefined,async run(send) {
        if (own || origin === undefined || !inner) return send<Project>("projectOpen",{path,...(loose ? {loose} : {})});
        const {id} = await send<Project>("projectOpen",{path:origin});
        return send<Project>("checkoutConnect",{project:id,path});
    }});
    page().store.put(project);
    await page().store.load();
    return project;
}
/** Goes on in a conversation. Its folder becomes a project if it is none yet. */
export async function openTalk(app: App, folder: TalkFolder, talk: FoundTalk) {
    // The first view does without it.
    const {continueTalk} = await load(() => import("./past"));
    // Nothing is connected for something that cannot be opened.
    if (talk.app || talk.unopenable) return (await load(() => import("./talk-archive"))).showWhyNot(app,talk);
    const project = await connected(app,folder), checkout = project.checkouts.find(c => c.path === folder.path) ?? project.checkouts[0];
    // If it cannot start, the project is there and lists the conversation.
    if (!folder.loose) app.select({project:project.id});
    return continueTalk(app,project,{...talk,checkout:checkout.id});
}

/** Projects stay where the user saw them first. Otherwise one would jump away under the pointer when a click connects its folder. */
export function keepOrder() {
    let known: string[] = [];
    return (blocks: Block[]) => {
        for (const [i,{path}] of blocks.entries()) if (!known.includes(path)) known.splice(i ? known.indexOf(blocks[i - 1].path) + 1 : 0,0,path);
        known = known.filter(path => blocks.some(b => b.path === path));
        return known.map(path => blocks.find(b => b.path === path)!);
    };
}

/** Conversations that the CLIs keep, for the list on the left. Nobody has to import them, and a folder in which one was held is a project there.
 *  CCC connects the folder only when the user goes on in it, because a session needs that. `changed`: there is something else to draw. */
export function createTalks(app: App, changed: () => void) {
    const open = new Set<string>();
    let answer: Answer | undefined, failed = false, late = false, reading = false, again = false, projects = "";
    setTimeout(() => { late = true; if (!answer && !failed) changed(); },patience);

    async function read() {
        if (document.hidden) return;
        // What is read now may not know the latest change yet.
        if (reading) { again = true; return; }
        reading = true;
        again = false;
        try {
            answer = await app.request("conversationFolders");
            failed = false;
        } catch { failed = true; } // the heading says so, and it is read again
        finally { reading = false; }
        changed();
        if (again) void read();
    }
    onArchive(() => void read());
    // Another window archived one or brought it back, or the server was away: what was read before or failed then says nothing.
    app.onEvents(["talk.archived"],(events,gap) => { if (gap || events.length) void read(); });
    const busy = new Set<string>();
    /** Each thing once at a time, and then the list as it is now. Something is opened only after what was pressed before. */
    async function doing(work: () => Promise<unknown>, what = "open") {
        if (busy.has(what)) return;
        busy.add(what);
        try { await work(); } catch (error) { app.failed(error); }
        finally { busy.delete(what); void read(); }
    }
    const archive = (talk: FoundTalk) => doing(async () => (await load(() => import("./talk-archive"))).archiveTalk(app,talk),talk.id);
    const opened = new Set<string>();
    const go = (folder: TalkFolder, talk: FoundTalk) => doing(() => { opened.add("t:" + talk.id); return openTalk(app,folder,talk); });
    function talkRow({folder,talk}: Placed, alone = false) {
        const name = talkName(talk), words = [name,placeIn(folder)?.text,toolName(talk.runtime),talk.app && "앱",talk.unopenable && "이어갈 수 없음",talk.environment === "docker" && "Docker",talk.open && "다른 곳에서 실행 중"].filter(Boolean).join(" · ");
        const line = bare({class:"session talk",tip:words + "\n" + folder.path,ariaLabel:words,data:{key:"t:" + talk.id},onclick:() => void go(folder,talk)},
            toolIcon(talk.runtime),h("span",{class:"clip name"},name),placeMark(placeIn(folder)),
            talk.open ? h("small",{},openElsewhere(talk.runtime)) : h("small",{data:{since:String(talk.at)}},shortAgo(talk.at)));
        return contextMenu(h("div",{class:"session-row"},indented(line,0,alone ? -14 : 0),iconButton(talk.archived ? "undo" : "archive",talk.archived ? "보관 해제" : "보관",() => archive(talk),{data:{key:"a:" + talk.id}})),
            async () => (await load(() => import("./menu"))).talkMenu(app,folder,talk,{open:() => void go(folder,talk),archive:() => void archive(talk)}));
    }
    const flip = (key: string) => { if (!open.delete(key)) open.add(key); changed(); };
    const placed = (folders: TalkFolder[]): Placed[] => folders.flatMap(folder => folder.talks.map(talk => ({folder,talk}))).sort((a,b) => b.talk.at - a.talk.at);
    const matches = (query: string) => ({folder,talk}: Placed) => !query || holds(talkName(talk),query) || !folder.loose && holds(folder.path + "\n" + (folder.branch ?? ""),query);
    /** The newest of them, and the others when the user asks. `named`: the search found the project itself. */
    function rows(key: string, folders: TalkFolder[], query: string, {named = false,alone = false} = {}) {
        const all = placed(folders).filter(p => !p.talk.archived && (named || matches(query)(p))), more = "o:" + key, isAll = !!query || open.has(more);
        const shown = isAll ? all : all.slice(0,few), left = all.length - few;
        return [...shown.map(p => talkRow(p,alone)),...(!query && left > 0 ? [indented(foldLine(more,isAll ? "접기" : "대화 " + left + "개 더 보기",isAll,() => flip(more)),0,alone ? 9 : 23)] : []),
            ...(isAll && !query && folders.some(f => f.older) ? [indented(h("small",{class:"ui-quiet"},olderWords),0,alone ? 9 : 23)] : [])];
    }
    const folders = () => answer?.folders ?? [];
    return {
        /** What the list shows depends on it, besides the search. */
        state:() => [answer,failed,late,[...open]],
        /** The first answer is there, or takes too long to wait for it. */
        settled:() => answer !== undefined || failed || late,
        /** Read again when a folder has become a project, or is none any more. */
        follow(now: string) {
            if (now === projects) return;
            projects = now;
            void read();
        },
        read,
        every,
        /** Whether the user went on in the conversation of this row, so that a session stands in its place. */
        opened:(key: string) => opened.has(key),
        /** Below the sessions of a project, also those in other working trees of its repository. */
        of:(project: Project, all: Project[], query: string, named: boolean) => rows(project.id,folders().filter(f => !f.loose && keyOf(homeOfFolder(f,all)) === "p:" + project.id),query,{named}),
        /** Those that began without a project. */
        loose:(query: string) => rows("loose",folders().filter(f => f.loose),query,{alone:true}),
        /** Everything that can be gone on with, for the field that finds all of the page. */
        commands:(all: Project[]): Command[] => placed(folders()).filter(p => !p.talk.archived).map(({folder,talk}) => {
            const home = folder.loose ? undefined : homeOfFolder(folder,all);
            return {label:talkName(talk),hint:(!home ? "최근" : "path" in home ? folderName(home.path) : home.project.name) + " · " + shortAgo(talk.at),logo:talk.runtime,run:() => void go(folder,talk)};
        }),
        /** A search cannot tell whether what it does not find is among the earlier ones. */
        older:() => folders().some(f => f.older),
        /** Folders that are not connected. They look like the others, and their conversations come up here only in a search. `all`: every project, `held`: rows of sessions that stand with such a folder. */
        projects(query: string, all: Project[], newSession: (project: string) => void, held = new Map<string,HTMLElement[]>()): {blocks: Block[]; more?: HTMLElement} {
            const others = new Map<string,TalkFolder[]>([...held.keys()].map(path => [path,[]]));
            for (const folder of folders()) {
                const home = folder.loose ? undefined : homeOfFolder(folder,all);
                if (home && "path" in home) others.set(home.path,[...others.get(home.path) ?? [],folder]);
            }
            const names = [...all.filter(p => !p.loose).map(p => p.name),...[...others.keys()].map(folderName)];
            const found = [...others].flatMap(([path,parts]) => {
                const name = folderName(path), named = !!query && holds(path,query), below = [...held.get(path) ?? [],...rows(path,parts,query,{named})];
                if (!below.length) return [];
                const twice = names.filter(n => n === name).length > 1 && folderName(path.slice(0,-name.length)), open = () => connected(app,{path});
                const show = () => void doing(async () => app.select({project:(await open()).id})), create = () => doing(async () => newSession((await open()).id));
                return [{path,rows:[contextMenu(h("div",{class:"project"},bare({tip:path,data:{key:"f:" + path},onclick:show},
                    icon("folder"),h("span",{class:"clip"},name),twice && h("small",{class:"clip"},twice)),
                    iconButton("plus",name + "에 새 스레드",create,{data:{key:"n:" + path}})),
                    async () => (await load(() => import("./menu"))).folderMenu(app,path,{open:show,create:() => void create()})),...(query ? below : [])]}];
            });
            const isAll = !!query || open.has("folders"), left = found.length - first;
            return {blocks:isAll ? found : found.slice(0,first),...(!query && left > 0 ? {more:foldLine("o:folders",isAll ? "프로젝트 접기" : "프로젝트 " + left + "개 더 보기",isAll,() => flip("folders"))} : {})};
        },
        /** Some are missing. */
        warning:() => (failed || !!answer?.incomplete) && h("small",{class:"warn",tip:"일부 기록을 읽지 못해 빠진 대화가 있을 수 있습니다."},"일부 대화 못 읽음"),
        /** Only a search shows them here. The settings list them all. */
        archived:(query: string): HTMLElement[] => query ? placed(folders()).filter(p => p.talk.archived && matches(query)(p)).map(p => talkRow(p,true)) : [],
    };
}
