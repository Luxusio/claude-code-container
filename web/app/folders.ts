import type { App } from "./contract";
import { folderName, h, icon, iconButton } from "./dom";
import { moveFocus } from "./keys";

/** Answer of `folderBrowse`. `project` is set for a folder that is connected already. */
interface Listing { path: string; parent?: string; entries: {name: string; repository: boolean; project?: string}[]; cut?: true }

const absolute = (path: string) => /^(?:[/\\]|[A-Za-z]:[/\\])/.test(path);
/** The folder below `path`, written the way the server writes that path. */
export const below = (path: string, name: string) => path.replace(/[/\\]$/,"") + (/^[A-Za-z]:|^\\\\/.test(path) ? "\\" : "/") + name;

/** Choosing a folder of this computer: walking through the list, or typing the path. The folder that is open is the choice. */
export function createFolders(app: App, changed: () => void) {
    const path = h("input",{type:"text",name:"path",autocomplete:"off",spellcheck:false,placeholder:"폴더를 고르거나 전체 경로를 입력하세요",ariaLabel:"폴더의 전체 경로"});
    const up = iconButton("up","상위 폴더",() => { if (shown?.parent !== undefined) void go(shown.parent,true); });
    const list = h("ul",{ariaLabel:"폴더"}), note = h("small",{});
    note.setAttribute("role","status");
    let shown: Listing | undefined, turn = 0, typing = 0;

    const buttons = () => [...list.querySelectorAll("button")];
    /** The list is one stop of the Tab key. The arrow keys move inside of it. */
    function rove(current: HTMLElement | undefined) { for (const b of buttons()) b.tabIndex = b === current ? 0 : -1; }
    function draw({path:at,entries,cut}: Listing) {
        const open = (name: string) => ({type:"button" as const,title:below(at,name),onclick:() => void go(below(at,name),true)});
        list.replaceChildren(...entries.map(entry => h("li",{},h("button",open(entry.name),
            icon("folder"),h("span",{class:"clip"},entry.name),(entry.project || entry.repository) && h("small",{},entry.project ? "연결됨" : "Git")))));
        if (!entries.length) list.append(h("li",{},h("p",{},"안에 다른 폴더가 없습니다.")));
        note.textContent = cut ? "폴더가 많아 일부만 보여줍니다. 찾는 폴더가 없으면 경로를 입력하세요." : "";
        list.scrollTop = 0;
        rove(buttons()[0]);
    }
    /** `chosen`: the user went there with the list, so the path follows and the focus stays in the list. */
    async function go(to: string | undefined, chosen = false) {
        clearTimeout(typing);
        const mine = ++turn, focused = list.contains(document.activeElement);
        try {
            const next = await app.request<Listing>("folderBrowse",to === undefined ? {} : {path:to});
            if (mine !== turn) return;
            const from = shown && next.path === shown.parent ? folderName(shown.path) : undefined;
            shown = next;
            up.disabled = next.parent === undefined;
            draw(next);
            if (chosen) { path.value = next.path; changed(); }
            // Going up lands on the folder that was left.
            const back = buttons().find(b => b.querySelector("span")?.textContent === from) ?? buttons()[0];
            if (back && from) { rove(back); back.scrollIntoView({block:"nearest"}); }
            if (focused) (back ?? path).focus();
        } catch (error) {
            if (mine === turn) note.textContent = (error as Error).message;
        }
    }
    path.addEventListener("input",() => {
        clearTimeout(typing);
        turn++;
        note.textContent = "";
        changed();
        const to = path.value.trim();
        if (absolute(to)) typing = window.setTimeout(() => void go(to),350);
    });
    list.addEventListener("keydown",event => {
        if (event.key === "Backspace" || event.key === "ArrowLeft") { event.preventDefault(); up.click(); }
        else if (event.key === "ArrowRight") { event.preventDefault(); (document.activeElement as HTMLElement).click(); }
        else moveFocus(event,buttons());
    });
    list.addEventListener("focusin",event => rove((event.target as Element).closest("button") ?? undefined));
    void go(undefined);
    return {
        root:h("div",{class:"folders"},h("div",{class:"where"},up,path),list,note),
        path:() => path.value.trim(),
        /** For a button: the name of the chosen folder, or nothing. */
        name:() => folderName(path.value.trim()),
    };
}
