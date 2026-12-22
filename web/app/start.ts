import type { App } from "./contract";
import { h, setText } from "./dom";
import { createFolders } from "./folders";

/** The first screen of a new installation: one folder, and then its first session. */
export function mountStart(root: HTMLElement, app: App, actions: {open(path: string): Promise<{id: string}>; newSession(project: string): void}) {
    const accept = h("button",{type:"submit",class:"primary",disabled:true}), problem = h("p",{class:"problem",hidden:true});
    const reason = h("span",{class:"blocked",id:"start-blocked"});
    accept.setAttribute("aria-describedby",reason.id);
    problem.setAttribute("role","alert");
    let busy = false;
    const folders = createFolders(app,update);
    function update() {
        const choice = folders.choice(), found = "path" in choice;
        accept.disabled = busy || !found;
        accept.textContent = found ? choice.name + "에서 시작" : "폴더를 고르세요";
        // The button itself says what to do while nothing is typed.
        setText(reason,found || folders.empty() ? "" : choice.blocked);
    }
    async function submit(event: SubmitEvent) {
        event.preventDefault();
        const choice = folders.choice();
        if (accept.disabled || !("path" in choice)) return;
        busy = true;
        problem.hidden = true;
        update();
        try {
            const project = await actions.open(choice.path);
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
        h("p",{},"고른 폴더에서 Claude, Codex 같은 도구를 실행합니다. 파일은 옮기거나 바꾸지 않습니다."),folders.root,problem,h("div",{class:"actions"},accept,reason)));
}
