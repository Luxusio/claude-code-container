import type { Answers } from "./answers";
import type { App } from "./contract";
import { button, h, icon, iconButton, input, loading, setButton, bare } from "../ui";
import { newId } from "../ui/element";
import { folderName, setText } from "./dom";
import { failure } from "./failure";
import { moveFocus } from "./keys";
import { page } from "./page";
import "./folders.css";

/** Answer of `folderBrowse`. `project` is set for a folder that is connected already. */
interface Listing { path: string; parent?: string; entries: {name: string; repository: boolean; project?: string}[]; cut?: true }

/** Folders in which the user worked with an AI tool, also without CCC. */
type Used = Omit<Answers["conversationFolders"]["folders"][number],"talks">;
/** The list does not wait longer for them. */
const patience = 3000, most = 6;

const absolute = (path: string) => /^(?:[/\\]|[A-Za-z]:[/\\])/.test(path);
/** The folder below `path`, written the way the server writes that path. */
export const below = (path: string, name: string) => path === "\\" ? name : path.replace(/[/\\]$/,"") + (/^[A-Za-z]:|^\\\\/.test(path) ? "\\" : "/") + name;

const fullPath = "/로 시작하는 전체 경로나 ~/로 시작하는 경로를 입력하세요.";
/** The folder that a typed text names, or why it names none. `home` is known once the first list is there. */
export function typedFolder(text: string, home?: string): {path: string} | {blocked: string} {
    // Explorer copies a path with quotes around it.
    const typed = text.trim().replace(/^"(.*)"$/,"$1");
    if (!typed) return {blocked:"폴더를 고르세요."};
    // A path of Windows names nothing on another system.
    if (home?.startsWith("/") && /^(?:[A-Za-z]:|\\)/.test(typed)) return {blocked:fullPath};
    if (typed === "\\") return {blocked:"드라이브를 고르세요."};
    if (/^[A-Za-z]:$/.test(typed)) return {path:typed.toUpperCase() + "\\"};
    if (absolute(typed)) return {path:typed};
    // The usual way to write a folder on a Mac. The server knows no "~".
    const inside = /^~(?:[/\\]+(.*))?$/.exec(typed);
    if (!inside) return {blocked:home && /^[A-Za-z]:|^\\\\/.test(home) ? "D:\\작업처럼 드라이브부터 전체 경로를 입력하세요." : fullPath};
    if (home === undefined) return {blocked:"홈 폴더를 확인하지 못했습니다. 전체 경로를 입력하세요."};
    return {path:inside[1] ? below(home,inside[1]) : home};
}

/** A working tree and a folder inside of a project stand for the main folder of it. */
function mainOnes(folders: Used[]) {
    const paths = [...new Set(folders.filter(f => !f.loose).map(f => f.origin ?? f.path))];
    return paths.map((path): Used => folders.find(f => f.path === path) ?? {path});
}

const unusable: Record<string,string> = {
    "folder-missing":"이 경로에 폴더가 없습니다. 경로를 확인하거나 목록에서 고르세요.",
    "folder-invalid":"이 경로는 폴더가 아닙니다. 폴더의 경로를 입력하거나 목록에서 고르세요.",
};
/** Why a folder that the user named could not be used. Nothing says that it was ever there, or that it belongs to a project,
 *  so the way on is another choice here and no other place of the page. */
export const folderFailure = (app: App, error: unknown) => {
    const why = unusable[(error as {code?: string} | undefined)?.code ?? ""];
    return failure(app,error,why ? {why,here:true} : {});
};

/** Choosing a folder of this computer: walking through the list, or typing the path. The folder that is open is the choice. */
export function createFolders(app: App, changed: () => void) {
    const path = input({code:true,placeholder:"폴더를 고르거나 전체 경로를 입력하세요",label:"폴더의 전체 경로"});
    const up = iconButton("up","상위 폴더",() => { if (shown?.parent !== undefined) void go(shown.parent,true); });
    const list = h("ul",{ariaLabel:"폴더"},h("li",{},loading("폴더를 불러오는 중","folders"))), note = h("small",{class:"ui-quiet",attrs:{role:"status"}});
    /** What is wrong with the typed path, and why a folder could not be read. */
    const wrong = h("small",{class:"ui-problem",id:newId(),attrs:{role:"status"}}), trouble = h("div",{class:"ui-stack"});
    const again = button("다시 시도",() => void go(undefined));
    again.hidden = true;
    path.name = "path";
    path.setAttribute("aria-describedby",wrong.id);
    const above = (folder?: Listing) => setButton(up,{blocked:folder?.parent === undefined ? "위에 다른 폴더가 없습니다." : ""});
    above();
    /** The notice says why the choice was refused. Until there is another choice, that counts more than whether the folder can be read. */
    let refusal = false;
    let shown: Listing | undefined, home: string | undefined, turn = 0, typing = 0;
    /** The path as the user left it, until a folder that was clicked has been read. */
    let kept = "";

    function told() {
        const typed = typedFolder(path.value,home);
        setText(wrong,"blocked" in typed && path.value.trim() ? typed.blocked : "");
        changed();
    }
    const buttons = () => [...list.querySelectorAll("button")];
    /** The list is one stop of the Tab key. The arrow keys move inside of it. */
    function rove(current: HTMLElement | undefined) { for (const b of buttons()) b.tabIndex = b === current ? 0 : -1; }
    let used: Used[] = [];
    function draw({path:at,entries,cut}: Listing) {
        // The home folder is full of what programs put there. What the user works in stands above that.
        const known = at === home ? used : [];
        const open = (name: string) => ({tip:below(at,name),onclick:(event: MouseEvent) => void go(below(at,name),true,event.currentTarget as HTMLElement)});
        list.replaceChildren(...(known.length ? [h("li",{class:"part"},"전에 쓴 폴더"),...known.map(({path,project}) => h("li",{},bare({tip:path,onclick:(event: MouseEvent) => void go(path,true,event.currentTarget as HTMLElement)},
            icon("folder"),h("span",{class:"clip"},folderName(path)),h("small",{class:"ui-quiet clip"},project ? "연결됨" : path)))),h("li",{class:"part"},"홈 폴더")] : []),...entries.map(entry => h("li",{},bare(open(entry.name),
            icon("folder"),h("span",{class:"clip"},entry.name),
            (entry.project || entry.repository) && h("small",{class:"ui-quiet"},entry.project ? "연결됨" : "Git")))));
        if (!entries.length) list.append(h("li",{},h("p",{},"안에 다른 폴더가 없습니다. 파일은 여기에 보이지 않습니다.")));
        note.textContent = cut ? "폴더가 많아 일부만 보여줍니다. 찾는 폴더가 없으면 경로를 입력하세요." : "";
        list.scrollTop = 0;
        rove(buttons()[0]);
    }
    /** A folder that was clicked is the choice at once. Reading it may take long, and a start meanwhile must not take its parent. */
    function choose(to: string) {
        path.value = to;
        told();
    }
    function wait(row?: HTMLElement) {
        for (const b of buttons()) b.removeAttribute("aria-busy");
        row?.setAttribute("aria-busy","true");
    }
    function clear() {
        refusal = false;
        trouble.replaceChildren();
    }
    let stopBack: (() => void) | undefined;
    function failed(error: unknown) {
        if (!refusal) trouble.replaceChildren(folderFailure(app,error) ?? "");
        wait();
        if (shown) return;
        // Without a first list there is nothing to click, so offer it again, also by itself once the server is back.
        list.replaceChildren();
        again.hidden = false;
        stopBack?.();
        const stop = stopBack = page().connection.onChange(({online}) => {
            if (!list.isConnected) { stop(); if (stopBack === stop) stopBack = undefined; return; }
            if (!online) return;
            stop();
            if (stopBack === stop) stopBack = undefined;
            if (!shown) void go(undefined);
        });
    }
    /** `chosen`: the user went there with the list, so the path follows and the focus stays in the list. */
    async function go(to: string | undefined, chosen = false, row?: HTMLElement) {
        clearTimeout(typing);
        const mine = ++turn;
        wait(row);
        again.hidden = true;
        if (chosen || !refusal) clear();
        if (chosen && to !== undefined) choose(to);
        try {
            const [next,before] = await Promise.all([app.request<Listing>("folderBrowse",to === undefined ? {} : {path:to}),to === undefined
                ? Promise.race([app.request("conversationFolders").catch(() => undefined),new Promise<undefined>(done => setTimeout(done,patience))]) : undefined]);
            if (to === undefined) [home,used] = [next.path,mainOnes(before?.folders ?? []).slice(0,most)];
            if (mine !== turn) return;
            const from = shown && next.path === shown.parent ? folderName(shown.path) : undefined;
            const focused = list.contains(document.activeElement);
            shown = next;
            stopBack?.();
            stopBack = undefined;
            above(next);
            draw(next);
            if (chosen) choose(kept = next.path);
            // A path below the home folder can be followed only now.
            else if (to === undefined && path.value) follow();
            // Going up lands on the folder that was left.
            const back = buttons().find(b => b.querySelector("span")?.textContent === from) ?? buttons()[0];
            if (back && from) { rove(back); back.scrollIntoView({block:"nearest"}); }
            if (focused) (back ?? path).focus();
        } catch (error) {
            if (mine !== turn) return;
            if (chosen) choose(kept);
            failed(error);
        }
    }
    /** Shows the folder that was typed, once the user stops. */
    function follow() {
        clearTimeout(typing);
        const typed = typedFolder(path.value,home);
        if ("path" in typed) typing = window.setTimeout(() => void go(typed.path),350);
        told();
    }
    path.addEventListener("input",() => {
        kept = path.value;
        // The first list is useful whatever is typed, so it is still waited for.
        if (shown) {
            turn++;
            wait();
        }
        if (shown || refusal) clear();
        follow();
    });
    list.addEventListener("keydown",event => {
        if (event.key === "Backspace" || event.key === "ArrowLeft") { event.preventDefault(); up.click(); }
        else if (event.key === "ArrowRight") { event.preventDefault(); (document.activeElement as HTMLElement).click(); }
        else moveFocus(event,buttons());
    });
    list.addEventListener("focusin",event => rove((event.target as Element).closest("button") ?? undefined));
    void go(undefined);
    return {
        root:h("div",{class:"folders"},h("div",{class:"where"},up,path),wrong,list,note,trouble,again),
        /** Says why what the user started with the choice did not work. */
        refused(error: unknown) {
            const shown = folderFailure(app,error);
            refusal = !!shown;
            if (shown) trouble.replaceChildren(shown);
        },
        /** The chosen folder and its name for a button, or why there is none. */
        choice() {
            const typed = typedFolder(path.value,home);
            return "path" in typed ? {...typed,name:folderName(typed.path)} : typed;
        },
    };
}
