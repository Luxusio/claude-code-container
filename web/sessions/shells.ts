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
    let scope: Scope = first, visible = false, drawn = "";
    const chosen = new Map<string,string>(), wanted = new Map<string,() => Promise<Session>>();
    const {store} = page();
    const surface = createSurface(app);
    const tabs = h("div",{class:"tabs",ariaLabel:"이 세션의 터미널"});
    const add = button("새 터미널",() => open(),{icon:"plus",data:{action:"start"}});
    // Distinct buttons per action so a closing/exited transition never morphs "닫기" into "제거" under the user's key or pointer.
    const close = button("닫기",() => void stop("close"),{kind:"quiet",data:{action:"close"}});
    const end = button("종료",() => void stop("stop"),{kind:"quiet",data:{action:"stop"}});
    const remove = button("제거",() => void stop("remove"),{kind:"quiet",data:{action:"remove"}});
    const actions = [close,end,remove] as const;
    const empty = nothing("이 세션의 작업 폴더에서 터미널을 엽니다. 이 컴퓨터의 사용자 권한 전체로 실행되며 CCC가 접근 범위를 제한할 수 없습니다.");
    root.append(h("div",{class:"term"},h("div",{class:"bar"},add,tabs,close,end,remove),empty,...surface.nodes));

    const shells = () => scope.project ? store.sessions(scope.project).filter(s => s.source === "ccc" && s.refs.runtime === "shell" && !archived(s) && s.parent === scope.session && scope.session) : [];
    const modeOf = (s: Session): "close" | "stop" | "remove" => closes(s) ? "close" : stopLabel(s) === "종료" ? "stop" : "remove";
    function draw(focus = false) {
        if (!visible) return;
        const list = shells(), owner = scope.session ?? "";
        const selected = owner ? chosen.get(owner) : undefined;
        const current = list.find(s => s.id === selected) ?? list.at(-1);
        if (owner) {
            if (current) chosen.set(owner,current.id); else chosen.delete(owner);
        }
        const activeId = current?.id ?? "";
        const state = JSON.stringify([list.map(s => [s.id,s.title,s.state]),activeId]);
        if (state !== drawn) {
            drawn = state;
            const heldTab = tabs.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.session : undefined;
            tabs.replaceChildren(...list.map(s => button(s.title + ending(s),() => { if (owner) chosen.set(owner,s.id); draw(true); },
                {kind:"quiet",data:{session:s.id},pressed:s.id === activeId})));
            if (heldTab !== undefined && !focus) {
                const again = tabs.querySelector<HTMLElement>(`[data-session="${CSS.escape(heldTab)}"]`);
                if (again) again.focus({preventScroll:true}); else restFocus(list.length ? tabs : empty);
            }
        }
        setButton(add,{blocked:scope.session ? "" : "터미널은 스레드 안에서 열립니다. 스레드의 ⋯ 메뉴에서 ‘터미널로 보기’를 누르세요."});
        empty.hidden = !!current;
        const mode = current ? modeOf(current) : undefined;
        const heldAction = actions.find(b => b === document.activeElement);
        close.hidden = mode !== "close";
        end.hidden = mode !== "stop";
        remove.hidden = mode !== "remove";
        // If the focused action button went away (or changed kind), rest focus off actions so a repeated key never runs a different destructive action.
        if (heldAction?.hidden) restFocus(current ? tabs : empty);
        surface.show(current,focus);
    }
    async function open() {
        const {project,checkout,session} = scope;
        if (!project || !session) return;
        const key = project + "\0" + session;
        // Pressing again after a lost answer repeats the same request instead of opening another shell.
        let run = wanted.get(key);
        if (!run) {
            run = startSession({project,checkout,environment:"local",runtime:"shell",parent:session});
            wanted.set(key,run);
        }
        const before = store.visits?.() ?? 0;
        const stillHere = () => visible && scope.project === project && scope.session === session && (store.visits?.() ?? 0) === before;
        try {
            const {value:started,told} = await app.change({about:"새 터미널",of:{project,session},shown:stillHere,done:() => "열었습니다.",run});
            if (wanted.get(key) === run) wanted.delete(key);
            chosen.set(session,started.id);
            const focus = !told && stillHere() && !document.querySelector("dialog[open]") && (!document.activeElement || document.activeElement === document.body || root.contains(document.activeElement));
            if (scope.project === project && scope.session === session) draw(focus);
        } catch (error) { app.failed(error); }
    }
    async function stop(expected: "close" | "stop" | "remove") {
        const owner = scope.session ?? "", currentId = owner ? chosen.get(owner) : undefined;
        const s = shells().find(item => item.id === currentId);
        if (!s || modeOf(s) !== expected) return;
        await (expected === "close" ? closeSession(app,s) : stopSession(app,s));
    }
    const off = store.on(() => draw());
    return {
        setVisible(next) { visible = next; surface.setVisible(next); draw(); },
        setScope(next) { scope = next; draw(); },
        dispose() { off(); wanted.clear(); surface.dispose(); },
    };
};
