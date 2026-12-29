import type { PanelModule, Scope } from "../app/contract";
import { page } from "../app/page";
import type { Session } from "../app/store";
import { createSurface } from "../terminal/surface";
import { button, empty as nothing, h, restFocus, setButton } from "../ui";
import { sessionState } from "./parts/state";
import { startSession } from "./start";
import { archived } from "../app/tree";
import { closes, closeSession, stopLabel, stopSession } from "./stop";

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
    const tabs = h("div",{class:"tabs",ariaLabel:"이 세션의 터미널"});
    const add = button("새 터미널",() => open(),{icon:"plus",data:{action:"start"}});
    // All shells share this button. It does not wait for one of them, so the others can still be ended.
    const end = button("닫기",() => void stop(),{kind:"quiet",data:{action:"stop"}});
    const empty = nothing("이 세션의 작업 폴더에서 터미널을 엽니다. 이 컴퓨터의 사용자 권한 전체로 실행되며 CCC가 접근 범위를 제한할 수 없습니다.");
    root.append(h("div",{class:"term"},h("div",{class:"bar"},add,tabs,end),empty,...surface.nodes));

    const shells = () => scope.project ? store.sessions(scope.project).filter(s => s.source === "ccc" && s.refs.runtime === "shell" && !archived(s) && s.parent === scope.session && scope.session) : [];
    function draw(focus = false) {
        if (!visible) return;
        const list = shells();
        const current = list.find(s => s.id === chosen) ?? list.at(-1);
        chosen = current?.id ?? "";
        const state = JSON.stringify([list.map(s => [s.id,s.title,s.state]),chosen]);
        if (state !== drawn) {
            drawn = state;
            tabs.replaceChildren(...list.map(s => button(s.title + ending(s),() => { chosen = s.id; draw(true); },
                {kind:"quiet",data:{session:s.id},pressed:s.id === chosen})));
        }
        setButton(add,{blocked:scope.session ? "" : "터미널은 스레드 안에서 열립니다. 스레드의 ⋯ 메뉴에서 ‘터미널로 보기’를 누르세요."});
        end.hidden = empty.hidden = false;
        if (current) empty.hidden = true; else {
            const held = document.activeElement === end;
            end.hidden = true;
            // It was the last one. Another press of the same key opens nothing.
            if (held) restFocus(empty);
        }
        if (current) setButton(end,{label:closes(current) ? "닫기" : stopLabel(current)});
        surface.show(current,focus);
    }
    async function open() {
        const {project,checkout,session} = scope;
        if (!project || !session) return;
        // Pressing again after a lost answer repeats the same request instead of opening another shell.
        wanted ??= startSession({project,checkout,environment:"local",runtime:"shell",parent:session});
        try {
            const {value:started} = await app.change({about:"새 터미널",of:{project,session},done:() => "열었습니다.",run:wanted});
            wanted = undefined;
            if (scope.session === session) { chosen = started.id; draw(true); }
        } catch (error) { app.failed(error); }
    }
    async function stop() {
        const s = shells().find(item => item.id === chosen);
        if (s) await (closes(s) ? closeSession(app,s) : stopSession(app,s));
    }
    const off = store.on(() => draw());
    return {
        setVisible(next) { visible = next; surface.setVisible(next); draw(); },
        setScope(next) { scope = next; chosen = ""; wanted = undefined; draw(); },
        dispose() { off(); surface.dispose(); },
    };
};
