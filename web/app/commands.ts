import { h, icon, input } from "../ui";
import { toolIcon } from "../ui/atoms/icon";
import { box, openBox } from "../ui/organisms/dialog";
import "./commands.css";
import type { App, PanelEntry } from "./contract";
import { hold } from "./keyboard";
import { isLetter, mac } from "./keys";
import { runtimes, sessionState } from "./labels";
import { panels } from "./panels";
import { search } from "./search";
import type { Store } from "./store";
import { put as isPut } from "./tree";

export interface Command {
    label: string;
    hint: string;
    /** A drawing, or the sign of a tool that sessions run. */
    icon?: string;
    logo?: string;
    /** `back`: what had the focus before. A dialog that the command opens returns it. */
    run(back?: Element | null): void;
    /** ID of the panel beside the session that it opens. */
    panel?: string;
    /** Hidden from the empty query; matched only when the user searches. */
    archived?: true;
}

/** Sessions first, because going to one is the most frequent use. The current project comes before the others. */
export function sessionCommands(store: Pick<Store,"projects" | "rows" | "view" | "show">,
    newSession: (project?: string, back?: Element | null) => void): Command[] {
    const view = store.view(), here = "project" in view ? view.project : undefined;
    const projects = store.projects().filter(p => !p.archived).sort((a,b) => Number(b.id === here) - Number(a.id === here));
    const named = projects.filter(p => !p.loose);
    const sessions = projects.flatMap(p => store.rows(p.id).active.flatMap(({session:s}) => {
        if (!s) return [];
        const name = s.source === "external" ? (Object.hasOwn(runtimes,s.refs.runtime) ? runtimes[s.refs.runtime] : "플러그인") + " · 다른 터미널" : s.title;
        const {life,label} = sessionState(s);
        const logo = Object.hasOwn(runtimes,s.refs.runtime) ? s.refs.runtime : "plugin";
        return [{label:name,hint:(p.loose ? "최근" : p.name) + (life === "running" ? "" : " · " + label),logo,run:() => store.show({project:p.id,session:s.id})}];
    }));
    return [...sessions,{label:"새 세션",hint:"프로젝트 없이",icon:"plus",run:back => newSession(undefined,back)},
        ...named.map(p => ({label:"새 스레드",hint:p.name,icon:"plus",run:(back?: Element | null) => newSession(p.id,back)})),
        ...named.map(p => ({label:p.name,hint:"프로젝트",icon:"folder",run:() => store.show({project:p.id})}))];
}

/** Archived projects and archived sessions; surfaced when searching in the command palette. */
export function archivedCommands(store: Pick<Store,"projects" | "rows" | "show" | "loadSessions">): Command[] {
    const projects = store.projects();
    const archivedProjects = projects.filter(p => p.archived && !p.loose).map((p): Command => ({
        label:p.name,hint:"보관한 프로젝트",icon:"folder",archived:true,
        run() { store.show({project:p.id}); void store.loadSessions(p.id); },
    }));
    const archivedSessions = projects.filter(p => !p.archived).flatMap(p =>
        store.rows(p.id).archived.flatMap(({session:s}): Command[] => {
            if (!s || !isPut(s)) return [];
            const name = s.source === "external" ? (Object.hasOwn(runtimes,s.refs.runtime) ? runtimes[s.refs.runtime] : "플러그인") + " · 다른 터미널" : s.title;
            const logo = Object.hasOwn(runtimes,s.refs.runtime) ? s.refs.runtime : "plugin";
            return [{label:name,hint:(p.loose ? "최근" : p.name) + " · 보관됨",logo,archived:true,run:() => store.show({project:p.id,session:s.id})}];
        }));
    return [...archivedProjects,...archivedSessions];
}

/** Tools, pages and settings, after the sessions and projects. */
export function pageCommands(app: Pick<App,"open">, {tools,external,openTool,newProject}: {tools: PanelEntry[]; external: PanelEntry[];
    openTool(id: string): void; newProject(back?: Element | null): void}): Command[] {
    const go = (id: string) => () => app.open(id,{});
    const tool = (t: PanelEntry, icon = t.id) => ({label:t.title,hint:t.id === "git" ? "도구 · Git" : "도구",icon,panel:t.id,run:() => openTool(t.id)});
    return [...tools.map(t => tool(t)),...external.map(t => tool(t,"plugin")),
        ...panels.filter(p => p.entry === "page").map(p => ({label:p.title,hint:"화면",icon:p.id,run:go(p.id)})),
        {label:"프로젝트 만들기",hint:"새 폴더 또는 있는 폴더",icon:"plus",run:newProject},
        {label:"일반 설정",hint:"설정",icon:"account",run:go("settings")},
        ...panels.filter(p => p.entry === "settings").map(p => ({label:p.title,hint:"설정",icon:"account",run:go(p.id)}))];
}

/** The largest part that scrolls. */
function scrolling(place: HTMLElement) {
    const area = (e: HTMLElement) => e.clientWidth * e.clientHeight;
    return [place,...place.querySelectorAll<HTMLElement>("*")].filter(e => e.scrollHeight > e.clientHeight && e.clientHeight > 0 && /auto|scroll/.test(getComputedStyle(e).overflowY))
        .reduce<HTMLElement | undefined>((best,e) => best && area(best) >= area(e) ? best : e,undefined);
}
/** Keys go to what a command shows. That may still be on its way, so only the first key that scrolls looks for what it can move. */
function enter(panel = "session") {
    const content = document.querySelector<HTMLElement>(".content");
    const shown = () => [...document.querySelectorAll<HTMLElement>(`.content .page,.dock-panel[data-panel="${CSS.escape(panel)}"]`)].find(e => e.checkVisibility()) ?? content;
    const place = shown();
    if (!place) return;
    hold(place);
    const end = new AbortController(), {signal} = end;
    place.addEventListener("blur",() => end.abort(),{signal});
    place.addEventListener("keydown",event => {
        if (event.target !== place || !/^(Arrow(Up|Down)|Page(Up|Down)|Home|End| )$/.test(event.key)) return;
        const found = shown(), moves = found && scrolling(found);
        if (moves && moves !== place) hold(moves);
    },{signal});
}
/** One field that finds everything the user can go to. The keyboard is enough. */
export function openCommands(all: Command[], back: Element | null) {
    document.querySelector("dialog.commands")?.remove();
    const initial = all.filter(c => !c.archived);
    let found = initial, at = 0;
    const list = h("ul",{id:"command-list",role:"listbox",ariaLabel:"이동과 명령"}), none = h("p",{class:"none",hidden:true},"찾는 항목이 없습니다.");
    none.setAttribute("role","status");
    const field = input({bare:true,label:"이동과 명령",placeholder:"프로젝트, 스레드, 도구 찾기",oninput(words) {
        found = words.trim() ? search(all,words) : initial;
        at = 0;
        draw();
    }});
    for (const [name,value] of [["role","combobox"],["aria-expanded","true"],["aria-controls",list.id]]) field.setAttribute(name,value);
    field.spellcheck = false;
    const dialog = box("commands","이동과 명령",field,list,none);

    function run(command: Command | undefined) {
        if (!command) return;
        dialog.close("run");
        const active = document.activeElement;
        if (active && dialog.contains(active as Node) && typeof (active as HTMLElement).blur === "function") (active as HTMLElement).blur();
        const before = document.activeElement;
        command.run(back);
        // Keys go to what it shows, unless that has taken them or will. A dialog keeps them.
        // A panel opens beside what had them before, for example a terminal, which stays in sight.
        const now = document.activeElement, left = now === document.body || command.panel !== undefined && now === before && !now?.closest(`.dock-panel[data-panel="${CSS.escape(command.panel)}"]`);
        if (left && !document.querySelector("dialog[open]")) enter(command.panel);
    }
    function draw() {
        list.replaceChildren(...found.map((command,i) => h("li",{id:"command-" + i,role:"option",ariaSelected:String(i === at),onclick:() => run(command)},
            command.logo ? toolIcon(command.logo) : icon(command.icon ?? ""),h("span",{class:"clip"},command.label),
            h("small",{},command.hint))));
        none.hidden = found.length > 0;
        mark(at);
    }
    function mark(next: number) {
        list.children[at]?.setAttribute("aria-selected","false");
        at = next;
        const row = list.children[at];
        row?.setAttribute("aria-selected","true");
        row?.scrollIntoView({block:"nearest"});
        field.setAttribute("aria-activedescendant",row?.id ?? "");
    }
    dialog.addEventListener("keydown",event => {
        // Enter, Escape and the arrows belong to the input method while a syllable is being composed.
        if (event.isComposing || event.keyCode === 229) return event.stopPropagation();
        const {length} = found;
        if (event.key === "Enter") run(found[at]);
        else if (event.key === "ArrowDown" && length) mark((at + 1) % length);
        else if (event.key === "ArrowUp" && length) mark((at + length - 1) % length);
        else if (!event.altKey && (event.shiftKey ? !mac && event.ctrlKey && isLetter(event,"p") : (event.metaKey || event.ctrlKey) && isLetter(event,"k"))) {
            if (!event.repeat) dialog.close();
        }
        else return;
        event.preventDefault();
        event.stopPropagation();
    });
    draw();
    openBox(dialog,() => {
        // The next list was opened before the browser told of the end of this one. A command that has run already took the focus where it belongs.
        if (!document.querySelector("dialog.commands[open]") && !dialog.returnValue && back instanceof HTMLElement && back.isConnected) back.focus();
    },field);
}
