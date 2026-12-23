import { h, icon } from "../ui";
import "./commands.css";
import type { PanelEntry } from "./contract";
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
        const name = s.source === "external" ? (runtimes[s.refs.runtime] ?? s.refs.runtime) + " · 외부 터미널" : s.title;
        const {life,label} = sessionState(s);
        const logo = Object.hasOwn(runtimes,s.refs.runtime) ? s.refs.runtime : "extension";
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
    return [...tools.map(t => tool(t)),...external.map(t => tool(t,"extension")),
        ...panels.filter(p => p.entry === "page").map(p => ({label:p.title,hint:"화면",icon:p.id,run:go(p.id)})),
        {label:"프로젝트 추가",hint:"폴더 연결",icon:"plus",run:newProject},
        {label:"기본 설정",hint:"설정",icon:"account",run:go("settings")},
        ...panels.filter(p => p.entry === "settings").map(p => ({label:p.title,hint:"설정",icon:"account",run:go(p.id)}))];
}

/** One field that finds everything the user can go to. The keyboard is enough. */
export function openCommands(all: Command[], back: Element | null) {
    document.querySelector("dialog.commands")?.remove();
    let found = all, at = 0;
    const list = h("ul",{id:"command-list",role:"listbox",ariaLabel:"이동과 명령"}), none = h("p",{class:"none",hidden:true},"찾는 항목이 없습니다.");
    none.setAttribute("role","status");
    const input = h("input",{type:"text",role:"combobox",ariaLabel:"이동과 명령",ariaExpanded:"true",autocomplete:"off",spellcheck:false,
        placeholder:"세션, 프로젝트, 도구 찾기",oninput() {
        found = search(all,input.value);
        at = 0;
        draw();
    }});
    input.setAttribute("aria-controls",list.id);
    const dialog = h("dialog",{class:"ui-dialog commands",ariaLabel:"이동과 명령",onclose:() => {
        // The next list was opened before the browser told of the end of this one.
        if (!dialog.isConnected) return;
        dialog.remove();
        // A command that has run already took the focus where it belongs.
        if (!dialog.returnValue && back instanceof HTMLElement && back.isConnected) back.focus();
    }},input,list,none);

    function run(command: Command | undefined) {
        if (!command) return;
        dialog.close("run");
        command.run(back);
    }
    function draw() {
        list.replaceChildren(...found.map((command,i) => h("li",{id:"command-" + i,role:"option",ariaSelected:String(i === at),onclick:() => run(command)},
            command.logo ? h("i",{class:"logo " + command.logo}) : icon(command.icon ?? ""),h("span",{class:"clip"},command.label),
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
        input.setAttribute("aria-activedescendant",row?.id ?? "");
    }
    dialog.addEventListener("keydown",event => {
        // Enter, Escape and the arrows belong to the input method while a syllable is being composed.
        if (event.isComposing) return event.stopPropagation();
        const {length} = found;
        if (event.key === "Enter") run(found[at]);
        else if (event.key === "ArrowDown" && length) mark((at + 1) % length);
        else if (event.key === "ArrowUp" && length) mark((at + length - 1) % length);
        else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") dialog.close();
        else return;
        event.preventDefault();
        event.stopPropagation();
    });
    dialog.addEventListener("click",event => { if (event.target === dialog) dialog.close(); });
    document.body.append(dialog);
    draw();
    dialog.showModal();
    input.focus();
}
