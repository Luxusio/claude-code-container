import type { App } from "../app/contract";
import { folderName, icon } from "../app/dom";
import { load, page } from "../app/page";
import type { Project } from "../app/store";
import { iconButton } from "../ui/atoms/button";
import { h } from "../ui/element";
import type { FoundTalk } from "./past";
import { toolIcon } from "../ui/atoms/icon";
import { indented } from "./parts/session";
import { openElsewhere, shortAgo, talkName, toolName } from "./parts/state";

/** `project`: it is connected. `loose`: it stands for no project of the user, for example a folder that an app made for one conversation. */
export interface TalkFolder { path: string; project?: string; checkout?: string; loose?: true; talks: FoundTalk[] }
interface Answer { folders: TalkFolder[]; unplaced: number; incomplete: boolean }
/** A project with all rows below it. */
export interface Block { path: string; rows: HTMLElement[] }
interface Placed { folder: TalkFolder; talk: FoundTalk }

/** So many conversations of one project, and so many folders that are not connected, stand there before the user asks for all. */
const few = 3, first = 8;
/** The list is read again this often while somebody can see it. Reading looks only at what has changed. */
const every = 60_000;
/** The list on the left waits this long for the conversations, so that they do not push away what is already there. */
const patience = 3000;

/** A line that opens or closes a part of the list. It ends with an arrow and begins below the names, so it does not look like a folder. */
export function foldLine(key: string, label: string, shown: boolean, press: () => void) {
    const button = h("button",{type:"button",class:"fold",data:{key},onclick:press},h("span",{},label),icon("open"));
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
async function connected(app: App, {path,loose}: TalkFolder): Promise<Project> {
    const {value:project} = await app.change({about:path + (loose ? " 폴더 열기" : " 프로젝트 열기"),done:() => undefined,run:send => send<Project>("projectOpen",{path,...(loose ? {loose} : {})})});
    await page().store.load();
    return project;
}
/** Goes on in a conversation. Its folder becomes a project if it is none yet. */
export async function openTalk(app: App, folder: TalkFolder, talk: FoundTalk) {
    // The first view does without it.
    const {continueTalk} = await load(() => import("./past"));
    // Nothing is connected for something that cannot be opened.
    if (talk.app) return (await load(() => import("./talk-archive"))).showInApp(app,talk);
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
    let answer: Answer | undefined, failed = false, late = false, busy = false, reading = false, again = false, projects = "";
    setTimeout(() => { late = true; if (!answer && !failed) changed(); },patience);

    async function read() {
        if (document.hidden) return;
        // What is read now may not know the latest change yet.
        if (reading) { again = true; return; }
        reading = true;
        again = false;
        try {
            answer = await app.request<Answer>("conversationFolders");
            failed = false;
        } catch { failed = true; } // the heading says so, and it is read again
        finally { reading = false; }
        changed();
        if (again) void read();
    }
    onArchive(() => void read());
    /** One thing at a time, and then the list as it is now. */
    async function doing(work: () => Promise<unknown>) {
        if (busy) return;
        busy = true;
        try { await work(); } catch (error) { app.failed(error); }
        finally { busy = false; void read(); }
    }
    const archive = (talk: FoundTalk) => doing(async () => (await load(() => import("./talk-archive"))).archiveTalk(app,talk));
    const go = (folder: TalkFolder, talk: FoundTalk) => doing(() => openTalk(app,folder,talk));
    function talkRow({folder,talk}: Placed, alone = false) {
        const name = talkName(talk), words = [name,toolName(talk.runtime),talk.app && "앱",talk.environment === "docker" && "Docker",talk.open && "다른 곳에서 실행 중"].filter(Boolean).join(" · ");
        const line = h("button",{type:"button",class:"session talk",title:words + "\n" + folder.path,ariaLabel:words,data:{key:"t:" + talk.id},onclick:() => void go(folder,talk)},
            toolIcon(talk.runtime),h("span",{class:"clip name"},name),
            talk.open ? h("small",{},openElsewhere(talk.runtime)) : h("small",{data:{since:String(talk.at)}},shortAgo(talk.at)));
        return h("div",{class:"session-row"},indented(line,0,alone ? -14 : 0),iconButton(talk.archived ? "undo" : "archive",talk.archived ? "보관 해제" : "보관",() => archive(talk),{data:{key:"a:" + talk.id}}));
    }
    const flip = (key: string) => { if (!open.delete(key)) open.add(key); changed(); };
    const placed = (folders: TalkFolder[]): Placed[] => folders.flatMap(folder => folder.talks.map(talk => ({folder,talk}))).sort((a,b) => b.talk.at - a.talk.at);
    const matches = (query: string) => ({folder,talk}: Placed) => !query || talkName(talk).toLowerCase().includes(query) || !folder.loose && folder.path.toLowerCase().includes(query);
    /** The newest of them, and the others when the user asks. `named`: the search found the project itself. */
    function rows(key: string, folders: TalkFolder[], query: string, {named = false,alone = false} = {}) {
        const all = placed(folders).filter(p => !p.talk.archived && (named || matches(query)(p))), more = "o:" + key, isAll = !!query || open.has(more);
        const shown = isAll ? all : all.slice(0,few), left = all.length - few;
        return [...shown.map(p => talkRow(p,alone)),...(!query && left > 0 ? [indented(foldLine(more,isAll ? "접기" : "대화 " + left + "개 더 보기",isAll,() => flip(more)),0,alone ? 9 : 23)] : [])];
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
        /** Below the sessions of a project. */
        of:(project: string, query: string, named: boolean) => rows(project,folders().filter(f => f.project === project && !f.loose),query,{named}),
        /** Those that began without a project. */
        loose:(query: string) => rows("loose",folders().filter(f => f.loose),query,{alone:true}),
        /** Folders that are not connected. They look like the others. `taken`: names that a project has already. */
        projects(query: string, taken: string[], newSession: (project: string) => void): {blocks: Block[]; more?: HTMLElement} {
            const others = folders().filter(f => !f.project && !f.loose), names = [...taken,...others.map(f => folderName(f.path))];
            const found = others.flatMap(folder => {
                const name = folderName(folder.path), named = !!query && folder.path.toLowerCase().includes(query), below = rows(folder.path,[folder],query,{named});
                if (!below.length) return [];
                const twice = names.filter(n => n === name).length > 1 && folderName(folder.path.slice(0,-name.length));
                return [{path:folder.path,rows:[h("div",{class:"project"},h("button",{type:"button",title:folder.path,data:{key:"f:" + folder.path},onclick:() => void doing(async () => app.select({project:(await connected(app,folder)).id}))},
                    icon("folder"),h("span",{class:"clip"},name),twice && h("small",{class:"clip"},twice)),
                    iconButton("plus",name + "에 새 세션",() => doing(async () => newSession((await connected(app,folder)).id)),{data:{key:"n:" + folder.path}})),...below]}];
            });
            const isAll = !!query || open.has("folders"), left = found.length - first;
            return {blocks:isAll ? found : found.slice(0,first),...(!query && left > 0 ? {more:foldLine("o:folders",isAll ? "프로젝트 접기" : "프로젝트 " + left + "개 더 보기",isAll,() => flip("folders"))} : {})};
        },
        /** Some are missing. */
        warning:() => (failed || !!answer?.incomplete) && h("small",{class:"warn",title:"일부 기록을 읽지 못해 빠진 대화가 있을 수 있습니다."},"일부 대화 못 읽음"),
        /** Only a search shows them here. The settings list them all. */
        archived:(query: string): HTMLElement[] => query ? placed(folders()).filter(p => p.talk.archived && matches(query)(p)).map(p => talkRow(p,true)) : [],
    };
}
