import type { PanelModule, RequestError, Scope } from "../app/contract";
import { choices } from "../app/dialogs";
import { h, iconButton } from "../app/dom";
import { page } from "../app/page";
import { openFile } from "./selection";
import "./files.css";

interface Entry { name: string; kind: "folder" | "file" | "link" }
const watchMs = 4000;

/** Files of one checkout. The server decides what belongs to it. */
export const mount: PanelModule["mount"] = (root,app,first) => {
    let scope: Scope = first, visible = false, loaded = "", drawn = "", timer = 0;
    let abort = new AbortController();
    const shown = new WeakMap<HTMLElement,{state: string; rows: Map<string,HTMLElement>}>();
    const {store} = page();
    const head = h("div",{class:"file-bar"}), info = h("p",{class:"quiet"}), tree = h("div",{class:"file-list"});
    info.setAttribute("role","status");
    root.append(h("div",{class:"files"},head,info,tree));

    function row(path: string, {name,kind}: Entry) {
        const {project,checkout} = scope;
        if (kind === "link") return h("div",{class:"link",title:"링크는 열지 않습니다."},"↪ " + name);
        if (kind === "file") return h("button",{type:"button",title:path,data:{path},onclick:() => { page().open("editor"); openFile({project:project!,checkout:checkout!,path,from:store.scope()}); }},name);
        const children = h("div",{hidden:true}), {signal} = abort;
        const button = h("button",{type:"button",class:"folder",title:path,data:{path}},name);
        button.setAttribute("aria-expanded","false");
        button.onclick = async () => {
            children.hidden = !children.hidden;
            button.setAttribute("aria-expanded",String(!children.hidden));
            if (children.hidden) { shown.delete(children); return children.replaceChildren(); }
            try { await list(path,children); }
            catch (error) { if (!signal.aborted) info.textContent = (error as Error).message; }
        };
        return h("div",{class:"node"},button,children);
    }
    /** Entries that are still there keep their element, so open folders, the focus and the place in the list stay. */
    async function list(folder: string, target: HTMLElement) {
        const {project,checkout} = scope, {signal} = abort;
        if (!project || !checkout) return;
        const {entries,truncated} = await app.request<{entries: Entry[]; truncated: boolean}>("fileList",{project,checkout,folder},signal);
        // The user moved to another folder, or closed this one.
        if (signal.aborted || target.hidden) return;
        const state = JSON.stringify([entries,truncated]), before = shown.get(target);
        if (before?.state === state) return;
        const rows = new Map(entries.map(entry => { const key = entry.kind + "/" + entry.name; return [key,before?.rows.get(key) ?? row(folder ? folder + "/" + entry.name : entry.name,entry)]; }));
        const all = new Set([...rows.values(),...(truncated ? [h("p",{class:"quiet"},"처음 1,000개만 표시합니다.")] : [])]);
        // A row that leaves the document, even for a moment, loses the focus and the scroll position with it.
        for (const old of [...target.children]) if (!all.has(old as HTMLElement)) old.remove();
        let next = target.firstChild;
        for (const element of all) if (element === next) next = next.nextSibling; else target.insertBefore(element,next);
        shown.set(target,{state,rows});
    }
    const count = () => { info.textContent = tree.childElementCount ? "" : "빈 폴더입니다."; };
    async function load() {
        if (!visible || !scope.checkout) return;
        abort.abort();
        abort = new AbortController();
        const {signal} = abort;
        loaded = scope.project + "/" + scope.checkout;
        shown.delete(tree);
        tree.replaceChildren();
        info.textContent = "불러오는 중…";
        try { await list("",tree); if (!signal.aborted) count(); }
        catch (error) { if (!signal.aborted) { info.textContent = (error as Error).message; loaded = ""; } }
    }
    /** Shells and other programs change files too. Reads what is open again and draws only what is different. */
    async function refresh(asked = false) {
        if (!loaded) return load();
        const {signal} = abort;
        try {
            await list("",tree);
            for (const button of tree.querySelectorAll<HTMLElement>('[aria-expanded="true"]')) {
                if (signal.aborted) return;
                // It may be gone since the list above it was read. The next round shows that.
                if (button.isConnected) await list(button.dataset.path!,button.nextElementSibling as HTMLElement).catch((error: RequestError) => { if (error.code !== "file-missing") throw error; });
            }
            if (!signal.aborted) count();
        } catch (error) { if (!signal.aborted && (asked || (error as RequestError).code !== "offline")) info.textContent = (error as Error).message; }
    }
    function watch() {
        clearTimeout(timer);
        if (visible) timer = window.setTimeout(() => void (loaded ? refresh() : Promise.resolve()).finally(watch),watchMs);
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
            head.replaceChildren(select,iconButton("refresh","파일 목록 새로고침",() => void refresh(true)));
        }
        if (loaded !== scope.project + "/" + scope.checkout) void load();
    }
    const off = store.on(draw);
    const back = page().connection.onChange(({online}) => { if (online && !loaded) void load(); });
    return {
        setVisible(next) {
            visible = next;
            const known = loaded;
            draw();
            if (visible && known && known === loaded) void refresh();
            watch();
        },
        setScope(next) {
            if (next.project === scope.project && next.checkout === scope.checkout) { scope = next; return; }
            abort.abort();
            shown.delete(tree);
            tree.replaceChildren();
            loaded = "";
            scope = next;
            draw();
        },
        dispose() { off(); back(); clearTimeout(timer); abort.abort(); },
    };
};
