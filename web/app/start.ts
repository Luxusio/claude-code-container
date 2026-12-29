import { button, h, setButton } from "../ui";
import type { App } from "./contract";
import { page } from "./page";
import { createFolders } from "./folders";

/** The first screen of a new installation: one folder, and then the main conversation of its project. */
export function mountStart(root: HTMLElement, app: App, actions: {open(path: string): Promise<{id: string}>; newSession(): void}) {
    const accept = button("폴더를 고르세요",undefined,{kind:"main",submit:true});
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
        const asked = page().store.visits();
        try {
            const {id} = await actions.open(choice.path);
            // The page may have heard of the project before this answer and opened it. Then the user can be somewhere else by now.
            if (page().store.visits() === asked) app.select({project:id});
        }
        catch (error) { folders.refused(error); }
        finally { setButton(accept,{busy:false}); }
    }
    update();
    root.replaceChildren(h("form",{class:"start",onsubmit:(event: SubmitEvent) => void submit(event)},h("h1",{},"어느 폴더에서 일할까요?"),
        h("p",{},"고른 폴더에서 Claude, Codex 같은 도구를 실행합니다. 폴더를 고르는 것만으로는 파일이 바뀌지 않습니다."),folders.root,h("div",{class:"ui-actions"},accept,button("폴더 없이 시작",() => actions.newSession()))));
}
