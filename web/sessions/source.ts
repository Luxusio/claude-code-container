import type { App } from "../app/contract";
import { folderName } from "../app/dom";
import { createFolders } from "../app/folders";
import { button, h, icon, iconButton, restFocus, setButton } from "../ui";

/** The place of a new project's files: empty, a list to choose from, or the chosen folder. Everything happens in this one place,
 *  so no second dialog lies above the first. `changed` is called whenever the user goes from one to another. */
export function createSource(app: App, changed: () => void) {
    const place = h("div",{class:"source"}), root = h("section",{class:"source-part"},h("h3",{},"소스 폴더"),place);
    let chosen: string | undefined, folders: ReturnType<typeof createFolders> | undefined;

    function draw() {
        chosen = folders = undefined;
        // Which computer it is stands first: that is where a choice belongs once there is more than one.
        const add = button("추가",choose,{icon:"folder",data:{action:"add-folder"}});
        place.replaceChildren(h("div",{class:"source-empty"},h("p",{},h("strong",{},"이 컴퓨터"),"에 폴더 추가"),add,
            h("small",{class:"ui-quiet"},"추가하지 않으면 새 폴더를 만듭니다.")));
        return add;
    }
    function clear() {
        const add = draw();
        changed();
        add.focus();
    }
    function choose() {
        const use = button("이 폴더 사용",take,{blocked:"폴더를 불러오는 중입니다.",data:{action:"use-folder"}});
        const own = folders = createFolders(app,() => {
            const choice = folders?.choice();
            setButton(use,{blocked:choice && "blocked" in choice ? choice.blocked : ""});
        });
        // Enter in the path means this folder and not yet the project.
        own.root.addEventListener("keydown",event => {
            if (event.key !== "Enter" || event.isComposing || event.keyCode === 229 || !(event.target instanceof HTMLInputElement)) return;
            event.preventDefault();
            take();
        });
        place.replaceChildren(own.root,h("div",{class:"ui-actions"},button("뒤로",clear),use));
        own.root.querySelector("input")!.focus();
        changed();
    }
    function take() {
        const choice = folders?.choice();
        if (!choice || !("path" in choice)) return;
        chosen = choice.path;
        folders = undefined;
        const row = h("div",{class:"source-folder"},icon("folder"),h("div",{},h("strong",{},folderName(chosen)),h("small",{class:"ui-quiet"},chosen)),iconButton("close","폴더 빼기",clear));
        place.replaceChildren(row);
        // Not the button that takes the folder out again: a second Enter would press it.
        restFocus(row);
        changed();
    }
    draw();
    return {root,folder:() => chosen,choosing:() => !!folders};
}
