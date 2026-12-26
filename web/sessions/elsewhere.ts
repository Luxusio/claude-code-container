import type { App } from "../app/contract";
import { folderName } from "../app/dom";
import { load, page } from "../app/page";
import type { Project } from "../app/store";
import { h } from "../ui/element";
import type { FoundTalk } from "./past";
import { toolMark } from "./parts/session";
import { openElsewhere, shortAgo, toolName } from "./parts/state";

interface Folder { path: string; talks: FoundTalk[] }
interface Answer { folders: Folder[]; unplaced: number; incomplete: boolean }

const first = 5;
/** The list is read again this often while somebody can see it. Reading looks only at what has changed. */
const every = 60_000;

/** Conversations of Claude and Codex in folders that are no project yet, for the list on the left. Nobody has to import them. The folder
 *  becomes a project when the user goes on with one, because a session needs that. `changed`: there is something else to draw. */
export function createElsewhere(app: App, changed: () => void) {
    const open = new Set<string>();
    let answer: Answer | undefined, failed = false, all = false, busy = false, reading = false, projects = "";

    async function read() {
        if (reading || document.hidden) return;
        reading = true;
        try {
            answer = await app.request<Answer>("conversationElsewhere");
            failed = false;
        } catch { failed = true; } // the heading says so, and it is read again
        finally { reading = false; }
        changed();
    }
    async function go(folder: Folder, talk: FoundTalk) {
        if (busy) return;
        busy = true;
        try {
            // The first view does without it.
            const {continueTalk} = await load(() => import("./past"));
            const {value:project} = await app.change({about:folder.path + " 프로젝트 만들기",done:() => undefined,run:send => send<Project>("projectOpen",{path:folder.path})});
            await page().store.load();
            const checkout = project.checkouts.find(c => c.path === folder.path) ?? project.checkouts[0];
            // If it cannot start, the project is there and lists the conversation.
            app.select({project:project.id});
            await continueTalk(app,project,{...talk,checkout:checkout.id});
        } catch (error) { app.failed(error); }
        finally { busy = false; void read(); }
    }
    function talkRow(folder: Folder, talk: FoundTalk) {
        const name = talk.title ?? "이름 없는 대화", words = [name,toolName(talk.runtime),talk.environment === "docker" && "Docker",talk.open && "다른 곳에서 실행 중"].filter(Boolean).join(" · ");
        return h("button",{type:"button",class:"session",title:words,ariaLabel:words,data:{key:"t:" + talk.id},onclick:() => void go(folder,talk)},
            toolMark(talk.runtime),h("span",{class:"clip name"},name),
            talk.open ? h("small",{},openElsewhere(talk.runtime)) : h("small",{data:{since:String(talk.at)}},shortAgo(talk.at)));
    }
    function fold(key: string, title: string, tip: string, shown: boolean, press: () => void) {
        const button = h("button",{type:"button",class:"archive",title:tip,data:{key},onclick() { press(); changed(); }},(shown ? "▾ " : "▸ ") + title);
        button.setAttribute("aria-expanded",String(shown));
        return button;
    }
    return {
        /** What the list shows depends on it, besides the search. */
        state:() => [answer,failed,all,[...open]],
        /** Read again when a folder has become a project, or is none any more. */
        follow(now: string) {
            if (now === projects) return;
            projects = now;
            void read();
        },
        read,
        every,
        rows(query: string): HTMLElement[] {
            const folders = answer?.folders ?? [];
            const matching = !query ? folders : folders.flatMap(f => {
                if (f.path.toLowerCase().includes(query)) return [f];
                const talks = f.talks.filter(t => t.title?.toLowerCase().includes(query));
                return talks.length ? [{...f,talks}] : [];
            });
            if (!matching.length && !(failed && !query)) return [];
            const shown = query || all ? matching : matching.slice(0,first);
            const incomplete = failed || answer?.incomplete;
            return [h("div",{class:"group"},h("span",{title:"프로젝트로 등록하지 않은 폴더에서 Claude와 Codex로 한 대화입니다. 고르면 그 폴더를 프로젝트로 추가하고 이어갑니다."},"다른 폴더의 대화"),
                    incomplete && h("small",{class:"warn",title:"일부 기록을 읽지 못해 빠진 대화가 있을 수 있습니다."},"일부 못 읽음")),
                ...shown.flatMap(f => {
                    const isOpen = !!query || open.has(f.path);
                    return [fold("o:" + f.path,folderName(f.path) + " " + f.talks.length,f.path,isOpen,() => { if (!open.delete(f.path)) open.add(f.path); }),
                        ...(isOpen ? f.talks.map(t => talkRow(f,t)) : [])];
                }),
                ...(!query && matching.length > first ? [fold("o:",all ? "접기" : "모두 보기 " + matching.length,"",all,() => { all = !all; })] : [])];
        },
    };
}
