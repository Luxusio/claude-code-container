import type { App } from "./contract";
import { h } from "./dom";
import { createFolders } from "./folders";

/** The first screen of a new installation: one folder, and then its first session. */
export function mountStart(root: HTMLElement, app: App, actions: {open(path: string): Promise<{id: string}>; newSession(project: string): void}) {
    const accept = h("button",{type:"submit",class:"primary",disabled:true}), problem = h("p",{class:"problem",hidden:true});
    problem.setAttribute("role","alert");
    let busy = false;
    const folders = createFolders(app,update);
    function update() {
        accept.disabled = busy || !folders.path();
        accept.textContent = folders.path() ? folders.name() + "에서 시작" : "폴더를 고르세요";
    }
    async function submit(event: SubmitEvent) {
        event.preventDefault();
        if (accept.disabled) return;
        busy = true;
        problem.hidden = true;
        update();
        try {
            const project = await actions.open(folders.path());
            app.select({project:project.id});
            actions.newSession(project.id);
        } catch (error) {
            problem.textContent = (error as Error).message;
            problem.hidden = false;
        } finally {
            busy = false;
            update();
        }
    }
    update();
    root.replaceChildren(h("form",{class:"start",onsubmit:(event: SubmitEvent) => void submit(event)},h("h1",{},"어느 폴더에서 일할까요?"),
        h("p",{},"고른 폴더에서 Claude, Codex 같은 도구를 실행합니다. 파일은 옮기거나 바꾸지 않습니다."),folders.root,problem,h("div",{class:"actions"},accept)));
}
