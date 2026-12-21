import type { PanelModule, Scope } from "../app/contract";
import { choices } from "../app/dialogs";
import { h, iconButton } from "../app/dom";
import { page } from "../app/page";
import { openFile } from "./selection";
import "./files.css";

interface Entry { name: string; kind: "folder" | "file" | "link" }

/** Files of one checkout. The server decides what belongs to it. */
export const mount: PanelModule["mount"] = (root,app,first) => {
    let scope: Scope = first, visible = false, loaded = "", drawn = "";
    let abort = new AbortController();
    const {store} = page();
    const head = h("div",{class:"file-bar"}), info = h("p",{class:"quiet"}), tree = h("div",{class:"file-list"});
    info.setAttribute("role","status");
    root.append(h("div",{class:"files"},head,info,tree));

    async function list(folder: string, target: HTMLElement) {
        const {project,checkout} = scope, signal = abort.signal;
        if (!project || !checkout) return;
        const {entries,truncated} = await app.request<{entries: Entry[]; truncated: boolean}>("fileList",{project,checkout,folder},signal);
        if (signal.aborted) return; // the user moved to another folder
        target.replaceChildren(...entries.map(entry => {
            const path = folder ? folder + "/" + entry.name : entry.name;
            if (entry.kind === "link") return h("div",{class:"link",title:"링크는 열지 않습니다."},"↪ " + entry.name);
            if (entry.kind === "file") return h("button",{type:"button",title:path,data:{path},onclick:() => { page().open("editor"); openFile({project,checkout,path,from:store.scope()}); }},entry.name);
            const children = h("div",{hidden:true});
            const button = h("button",{type:"button",class:"folder",title:path,data:{path}},entry.name);
            button.setAttribute("aria-expanded","false");
            button.onclick = async () => {
                children.hidden = !children.hidden;
                button.setAttribute("aria-expanded",String(!children.hidden));
                if (children.hidden) return children.replaceChildren();
                try { await list(path,children); }
                catch (error) { if (!signal.aborted) info.textContent = (error as Error).message; }
            };
            return h("div",{class:"node"},button,children);
        }),truncated ? h("p",{class:"quiet"},"처음 1,000개만 표시합니다.") : "");
    }
    async function load() {
        if (!visible || !scope.checkout) return;
        abort.abort();
        abort = new AbortController();
        const {signal} = abort;
        loaded = scope.project + "/" + scope.checkout;
        tree.replaceChildren();
        info.textContent = "불러오는 중…";
        try { await list("",tree); if (!signal.aborted) info.textContent = tree.childElementCount ? "" : "빈 폴더입니다."; }
        catch (error) { if (!signal.aborted) { info.textContent = (error as Error).message; loaded = ""; } }
    }
    function draw() {
        if (!visible) return;
        const project = store.project(scope.project);
        const state = JSON.stringify([project,scope.checkout]);
        if (state !== drawn) {
            drawn = state;
            const select = choices((project?.checkouts ?? []).map(c => ({value:c.id,label:c.path})),scope.checkout);
            select.ariaLabel = "작업 사본";
            select.title = project?.checkouts.find(c => c.id === scope.checkout)?.path ?? "";
            select.onchange = () => { scope = {...scope,checkout:select.value}; draw(); };
            head.replaceChildren(select,iconButton("refresh","파일 목록 새로고침",() => void load()));
        }
        if (loaded !== scope.project + "/" + scope.checkout) void load();
    }
    const off = store.on(draw);
    const back = page().connection.onChange(({online}) => { if (online && !loaded) void load(); });
    return {
        setVisible(next) { visible = next; draw(); },
        setScope(next) {
            if (next.project === scope.project && next.checkout === scope.checkout) { scope = next; return; }
            abort.abort();
            tree.replaceChildren();
            loaded = "";
            scope = next;
            draw();
        },
        dispose() { off(); back(); abort.abort(); },
    };
};
