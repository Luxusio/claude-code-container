import { h, icon, input } from "../ui";
import { toolIcon } from "../ui/atoms/icon";
import { box, openBox } from "../ui/organisms/dialog";
import "./commands.css";
import type { PanelEntry } from "./contract";
import { isLetter } from "./keys";
import { runtimes, sessionState } from "./labels";
import { panels } from "./panels";
import { search } from "./search";
import type { Store } from "./store";

export interface Command {
    label: string;
    hint: string;
    /** A drawing, or the sign of a tool that sessions run. */
    icon?: string;
    logo?: string;
    /** `back`: what had the focus before. A dialog that the command opens returns it. */
    run(back?: Element | null): void;
}

/** Sessions first, because going to one is the most frequent use. The current project comes before the others. */
export function sessionCommands(store: Pick<Store,"projects" | "rows" | "view" | "show">,
    newSession: (project?: string, back?: Element | null) => void): Command[] {
    const view = store.view(), here = "project" in view ? view.project : undefined;
    const projects = store.projects().filter(p => !p.archived).sort((a,b) => Number(b.id === here) - Number(a.id === here));
    const named = projects.filter(p => !p.loose);
    const sessions = projects.flatMap(p => store.rows(p.id).active.flatMap(({session:s}) => {
        if (!s) return [];
        const name = s.source === "external" ? (runtimes[s.refs.runtime] ?? s.refs.runtime) + " · 다른 터미널" : s.title;
        const {life,label} = sessionState(s);
        const logo = Object.hasOwn(runtimes,s.refs.runtime) ? s.refs.runtime : "plugin";
        return [{label:name,hint:(p.loose ? "최근" : p.name) + (life === "running" ? "" : " · " + label),logo,run:() => store.show({project:p.id,session:s.id})}];
    }));
    return [...sessions,{label:"새 세션",hint:"프로젝트 없이",icon:"plus",run:back => newSession(undefined,back)},
        ...named.map(p => ({label:"새 세션",hint:p.name,icon:"plus",run:(back?: Element | null) => newSession(p.id,back)})),
        ...named.map(p => ({label:p.name,hint:"프로젝트",icon:"folder",run:() => store.show({project:p.id})}))];
}

/** Tools, pages and settings, after the sessions and projects. */
export function pageCommands(store: Pick<Store,"show">, {tools,external,openTool,newProject}: {tools: PanelEntry[]; external: PanelEntry[];
    openTool(id: string): void; newProject(back?: Element | null): void}): Command[] {
    const go = (id: string) => () => store.show({page:id});
    const tool = (t: PanelEntry, icon = t.id) => ({label:t.title,hint:t.id === "git" ? "도구 · Git" : "도구",icon,run:() => openTool(t.id)});
    return [...tools.map(t => tool(t)),...external.map(t => tool(t,"plugin")),
        ...panels.filter(p => p.entry === "page").map(p => ({label:p.title,hint:"화면",icon:p.id,run:go(p.id)})),
        {label:"프로젝트 만들기",hint:"새 폴더 또는 있는 폴더",icon:"plus",run:newProject},
        {label:"일반 설정",hint:"설정",icon:"account",run:go("settings")},
        ...panels.filter(p => p.entry === "settings").map(p => ({label:p.title,hint:"설정",icon:"account",run:go(p.id)}))];
}

/** Gives the focus to a part of the page that is no control. It can have it only until it goes on. */
function enter(place: HTMLElement | null) {
    if (!place) return;
    place.tabIndex = -1;
    place.addEventListener("blur",() => { place.removeAttribute("tabindex"); },{once:true});
    place.focus({preventScroll:true});
}
/** One field that finds everything the user can go to. The keyboard is enough. */
export function openCommands(all: Command[], back: Element | null) {
    document.querySelector("dialog.commands")?.remove();
    let found = all, at = 0;
    const list = h("ul",{id:"command-list",role:"listbox",ariaLabel:"이동과 명령"}), none = h("p",{class:"none",hidden:true},"찾는 항목이 없습니다.");
    none.setAttribute("role","status");
    const field = input({bare:true,label:"이동과 명령",placeholder:"세션, 프로젝트, 도구 찾기",oninput(words) {
        found = search(all,words);
        at = 0;
        draw();
    }});
    for (const [name,value] of [["role","combobox"],["aria-expanded","true"],["aria-controls",list.id]]) field.setAttribute(name,value);
    field.spellcheck = false;
    const dialog = box("commands","이동과 명령",field,list,none);

    function run(command: Command | undefined) {
        if (!command) return;
        dialog.close("run");
        command.run(back);
        // Keys go to what it shows, unless that has taken them or will. A dialog keeps them.
        if (document.activeElement === document.body && !document.querySelector("dialog[open]")) enter(document.querySelector<HTMLElement>(".content .page:not([hidden])") ?? document.querySelector<HTMLElement>(".content"));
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
        if (event.isComposing) return event.stopPropagation();
        const {length} = found;
        if (event.key === "Enter") run(found[at]);
        else if (event.key === "ArrowDown" && length) mark((at + 1) % length);
        else if (event.key === "ArrowUp" && length) mark((at + length - 1) % length);
        else if ((event.metaKey || event.ctrlKey) && isLetter(event,"k")) dialog.close();
        else return;
        event.preventDefault();
        event.stopPropagation();
    });
    draw();
    openBox(dialog,() => {
        // The next list was opened before the browser told of the end of this one. A command that has run already took the focus where it belongs.
        if (!document.querySelector("dialog.commands[open]") && !dialog.returnValue && back instanceof HTMLElement && back.isConnected) back.focus();
    });
    field.focus();
}
