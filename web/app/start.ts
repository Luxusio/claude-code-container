import { button, h, setButton } from "../ui";
import type { App } from "./contract";
import { failure } from "./failure";
import { createFolders } from "./folders";

/** The first screen of a new installation: one folder, and then its first session. */
export function mountStart(root: HTMLElement, app: App, actions: {open(path: string): Promise<{id: string; opened?: string}>; newSession(project?: string, checkout?: string): void}) {
    const accept = button("폴더를 고르세요",undefined,{kind:"main",submit:true}), trouble = h("div",{class:"ui-stack"});
    const folders = createFolders(app,update);
    function update() {
        const choice = folders.choice();
        setButton(accept,"path" in choice ? {label:choice.name + "에서 시작",blocked:""} : {label:"폴더를 고르세요",blocked:choice.blocked});
    }
    async function submit(event: SubmitEvent) {
        event.preventDefault();
        const choice = folders.choice();
        if (accept.ariaBusy === "true" || !("path" in choice)) return;
        setButton(accept,{busy:true});
        trouble.replaceChildren();
        try {
            const project = await actions.open(choice.path);
            app.select({project:project.id});
            actions.newSession(project.id,project.opened);
        } catch (error) { trouble.replaceChildren(failure(app,error) ?? ""); }
        finally { setButton(accept,{busy:false}); }
    }
    update();
    root.replaceChildren(h("form",{class:"start",onsubmit:(event: SubmitEvent) => void submit(event)},h("h1",{},"어느 폴더에서 일할까요?"),
        h("p",{},"고른 폴더에서 Claude, Codex 같은 도구를 실행합니다. 파일은 옮기거나 바꾸지 않습니다."),folders.root,trouble,h("div",{class:"ui-actions"},accept,button("폴더 없이 시작",() => actions.newSession()))));
}
