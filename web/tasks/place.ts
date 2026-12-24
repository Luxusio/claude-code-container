import type { App } from "../app/contract";
import { load } from "../app/page";
import type { Session } from "../app/store";
import { h } from "../ui";

/** Room for the task of a session in the heading. A shell has no task, so its screen loads nothing. */
export function createTaskPlace(app: App) {
    const root = h("div",{hidden:true});
    let line: ReturnType<typeof import("./line").createTaskLine> | undefined, asked = false, at: {project: string; session: string} | undefined, visible = false;
    function draw() { line?.show(at); line?.setVisible(visible && !!at); }
    return {root,show(s: Session | undefined, seen: boolean) {
        at = s && s.source === "ccc" && s.refs.runtime !== "shell" ? {project:s.project,session:s.id} : undefined;
        visible = seen;
        draw();
        if (!at || asked) return;
        asked = true;
        load(() => import("./line")).then(m => { line = m.createTaskLine(app); root.replaceWith(line.root); draw(); }).catch(error => { asked = false; app.failed(error); });
    }};
}
