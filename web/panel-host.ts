export type Rpc = (action: string, params?: object) => Promise<unknown>;
interface Panel { setVisible(visible: boolean): void }
type Module = { mount(root: HTMLElement, rpc: Rpc): Panel };

function stylesheet(href: URL) {
    return new Promise<void>((resolve,reject) => {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = href.href;
        link.onload = () => resolve();
        link.onerror = () => { link.remove(); reject(new Error("Panel style unavailable")); };
        document.head.append(link);
    });
}

// The panel owns rendering. The server owns the running process. A tab can be
// hidden, moved, closed and reopened without starting a second terminal.
export function panelHost(elements: Map<string,HTMLElement>, rpc: Rpc, visible: (id:string)=>boolean) {
    const entries = new Map<string,{ active:boolean; panel?:Panel; loading?:boolean }>();
    let css: Promise<void> | undefined;
    let context: Promise<string> | undefined;
    async function load(id:string) {
        const state = entries.get(id)!;
        const target = elements.get(id)!;
        state.loading = true;
        target.textContent = "불러오는 중…";
        try {
            context ??= rpc("panelContext").then(value=>(value as {root:string}).root);
            const url = new URL(id+".js",import.meta.url);
            const [mod,path] = await Promise.all([
                import(url.href) as Promise<Module>, context,
                id==="terminal" ? (css ??= stylesheet(new URL("terminal.css",import.meta.url))) : undefined,
            ]);
            const location = document.createElement("div");
            location.className = "panel-location clip";
            const folder = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
            const label = document.createElement("b");
            label.textContent = (id==="terminal" ? "셸 시작 폴더  " : "Git 작업 폴더  ") + folder;
            location.append(label,"　",path);
            location.title = path;
            const body = document.createElement("div");
            body.className = "panel-body";
            target.replaceChildren(location,body);
            state.panel = mod.mount(body,rpc);
            state.panel.setVisible(state.active);
        } catch {
            context = undefined;
            if (id==="terminal") css = undefined;
            const retry = document.createElement("button");
            retry.textContent = "패널을 불러오지 못했습니다. 다시 시도";
            retry.onclick = () => { if (!state.loading) void load(id); };
            target.replaceChildren(retry);
        } finally { state.loading = false; }
    }
    for (const id of ["git","terminal"]) entries.set(id,{active:false});
    function sync() {
        for (const [id,state] of entries) {
            const next = !document.hidden && visible(id);
            if (next === state.active) continue;
            state.active = next;
            if (state.panel) state.panel.setVisible(next);
            else if (next && !state.loading) void load(id);
        }
    }
    document.addEventListener("visibilitychange", sync);
    return sync;
}
