import type { PanelModule, Scope } from "../app/contract";
import { explain } from "../app/errors";
import { h } from "../app/dom";
import { page } from "../app/page";
import type { Session } from "../app/store";
import { createSurface } from "../terminal/surface";
import { sessionState } from "./parts/state";
import { startSession, undecided } from "./start";
import { stopLabel, stopSession } from "./stop";

/** Only a shell that no longer runs needs words. */
function ending(s: Session) {
    const {life,label} = sessionState(s);
    return life === "running" ? "" : " · " + label;
}
/** Extra shells next to a session. They are ordinary sessions that the list on the left leaves out. */
export const mount: PanelModule["mount"] = (root,app,first) => {
    let scope: Scope = first, visible = false, chosen = "", drawn = "", wanted: (() => Promise<Session>) | undefined;
    const {store} = page();
    const surface = createSurface(app);
    const tabs = h("div",{class:"tabs",ariaLabel:"이 세션의 셸"});
    const add = h("button",{type:"button",class:"plain",data:{action:"start"}},"＋ 새 셸");
    const end = h("button",{type:"button",data:{action:"stop"}},"종료");
    const empty = h("div",{class:"empty"},h("p",{},"이 세션의 작업 폴더에서 셸을 엽니다. 이 컴퓨터의 사용자 권한 전체로 실행되며 CCC가 접근 범위를 제한할 수 없습니다."));
    root.append(h("div",{class:"term"},h("div",{class:"bar"},add,tabs,end),empty,...surface.nodes));

    const shells = () => scope.project ? store.sessions(scope.project).filter(s => s.source === "ccc" && s.refs.runtime === "shell" && !s.completed && s.parent === scope.session && scope.session) : [];
    function draw(focus = false) {
        if (!visible) return;
        const list = shells();
        const current = list.find(s => s.id === chosen) ?? list.at(-1);
        chosen = current?.id ?? "";
        const state = JSON.stringify([list.map(s => [s.id,s.title,s.state]),chosen]);
        if (state !== drawn) {
            drawn = state;
            tabs.replaceChildren(...list.map(s => {
                const button = h("button",{type:"button",data:{session:s.id},onclick:() => { chosen = s.id; draw(true); }},s.title + ending(s));
                button.setAttribute("aria-pressed",String(s.id === chosen));
                return button;
            }));
        }
        add.disabled = !scope.session;
        end.hidden = empty.hidden = false;
        if (current) empty.hidden = true; else end.hidden = true;
        if (current) end.textContent = stopLabel(current);
        surface.show(current,focus);
    }
    add.onclick = async () => {
        const {project,checkout,session} = scope;
        if (!project || !session || add.disabled) return;
        add.disabled = true;
        // Pressing again after a lost answer repeats the same request instead of opening another shell.
        wanted ??= startSession({project,checkout,environment:"local",runtime:"shell",parent:session});
        try {
            const {value:started} = await app.change({about:"새 셸",of:{project,session},done:() => "열었습니다.",run:wanted});
            wanted = undefined;
            if (scope.session === session) { chosen = started.id; draw(true); }
        } catch (error) {
            if (!undecided(error)) wanted = undefined;
            if (explain(error)) app.say((error as Error).message,"error");
        } finally { add.disabled = false; }
    };
    end.onclick = () => { const s = shells().find(item => item.id === chosen); if (s) void stopSession(app,s); };
    const off = store.on(() => draw());
    return {
        setVisible(next) { visible = next; surface.setVisible(next); draw(); },
        setScope(next) { scope = next; chosen = ""; wanted = undefined; draw(); },
        dispose() { off(); surface.dispose(); },
    };
};
