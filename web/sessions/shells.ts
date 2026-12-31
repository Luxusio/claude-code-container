import type { PanelModule, Scope } from "../app/contract";
import { page } from "../app/page";
import type { Session } from "../app/store";
import { createSurface } from "../terminal/surface";
import { button, empty as nothing, h, restFocus, setButton } from "../ui";
import { pressing } from "../ui/organisms/late";
import { sessionState } from "./parts/state";
import { startSession, undecided } from "./start";
import { archived } from "../app/tree";
import { closes, closeSession, stopLabel, stopSession } from "./stop";

/** Only a shell that no longer runs needs words. */
function ending(s: Session) {
    const {life,label} = sessionState(s);
    return life === "running" ? "" : " · " + label;
}
/** Extra shells next to a session. They are ordinary sessions that the list on the left leaves out. */
export const mount: PanelModule["mount"] = (root,app,first) => {
    let scope: Scope = first, visible = false, disposed = false, due = false, drawn = "";
    const chosen = new Map<string,string>(), wanted = new Map<string,{checkout: string | undefined; run: () => Promise<Session>}>();
    const opening = new Set<string>(), closing = new Set<string>();
    const closingOwners = new Map<string,string>(), inputSeq = new Map<string,number>();
    const closed = new AbortController();
    const closeCooldownMs = 350;
    const tabPicks = new Map<string,number>();
    let closedAt = 0;
    const {store} = page();
    const surface = createSurface(app);
    const stage = surface.nodes[0];
    const markInput = () => { if (scope.session) inputSeq.set(scope.session,(inputSeq.get(scope.session) ?? 0) + 1); };
    for (const type of ["keydown","beforeinput","compositionstart","paste"]) stage.addEventListener(type,markInput,{capture:true,signal:closed.signal});
    const tabs = h("div",{class:"tabs",role:"group",ariaLabel:"이 세션의 터미널"});
    const add = button("새 터미널",() => { void open(); },{icon:"plus",data:{action:"start"}});
    // Distinct buttons per action so a closing/exited transition never morphs "닫기" into "제거" under the user's key or pointer.
    const close = button("닫기",event => void stop("close",event),{kind:"quiet",data:{action:"close"}});
    const end = button("종료",event => void stop("stop",event),{kind:"quiet",data:{action:"stop"}});
    const remove = button("제거",event => void stop("remove",event),{kind:"quiet",data:{action:"remove"}});
    const actions = [close,end,remove] as const;
    const bar = h("div",{class:"bar"},add,tabs,close,end,remove);
    const isHeld = pressing(bar,() => { if (!disposed && due) { due = false; draw(); } });
    const empty = nothing("이 세션의 작업 폴더에서 터미널을 엽니다. 이 컴퓨터의 사용자 권한 전체로 실행되며 CCC가 접근 범위를 제한할 수 없습니다.");
    root.append(h("div",{class:"term"},bar,empty,...surface.nodes));

    const shells = () => scope.project ? store.sessions(scope.project).filter(s => s.source === "ccc" && s.refs.runtime === "shell" && !archived(s) && s.parent === scope.session && scope.session) : [];
    const modeOf = (s: Session): "close" | "stop" | "remove" => closes(s) ? "close" : stopLabel(s) === "종료" ? "stop" : "remove";
    function draw(focus = false, immediate = false) {
        if (!visible || disposed) return;
        if (!focus && !immediate && isHeld()) { due = true; return; }
        due = false;
        const list = shells(), owner = scope.session ?? "";
        const selected = owner ? chosen.get(owner) : undefined;
        const current = list.find(s => s.id === selected) ?? list.at(-1);
        if (owner) {
            if (current) chosen.set(owner,current.id); else chosen.delete(owner);
        }
        const activeId = current?.id ?? "";
        const state = JSON.stringify([list.map(s => [s.id,s.title,s.state,s.exitCode]),activeId]);
        if (state !== drawn) {
            drawn = state;
            const heldTab = tabs.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.session : undefined;
            tabs.replaceChildren(...list.map(s => button(s.title + ending(s),() => { if (owner) { tabPicks.set(owner,(tabPicks.get(owner) ?? 0) + 1); chosen.set(owner,s.id); } closedAt = 0; draw(true); },
                {kind:"quiet",data:{session:s.id},pressed:s.id === activeId})));
            if (heldTab !== undefined && !focus) {
                const again = tabs.querySelector<HTMLElement>(`[data-session="${CSS.escape(heldTab)}"]`);
                if (again) again.focus({preventScroll:true}); else restFocus(list.length ? tabs : empty);
            }
        }
        const key = scope.project && scope.session ? scope.project + "\0" + scope.session : "";
        setButton(add,{busy:!!key && opening.has(key),blocked:scope.session ? "" : "터미널은 스레드 안에서 열립니다. 스레드의 ⋯ 메뉴에서 ‘터미널로 보기’를 누르세요."});
        const activeEl = document.activeElement;
        const inSurface = !!activeEl && surface.nodes.some(node => node.contains(activeEl));
        empty.hidden = !!current;
        const mode = current ? modeOf(current) : undefined;
        const ownerClosing = !!key && closingOwners.has(key);
        const busyAction = !!current && (closing.has(current.id) || ownerClosing);
        const heldAction = actions.find(b => b === activeEl);
        close.hidden = mode !== "close";
        end.hidden = mode !== "stop";
        remove.hidden = mode !== "remove";
        for (const action of actions) setButton(action,{busy:busyAction});
        // If the focused action button went away, changed kind, or its closing shell was replaced by another shell, rest focus off actions.
        if (heldAction && (heldAction.hidden || selected !== undefined && selected !== activeId && closing.has(selected))) restFocus(current ? tabs : empty);
        else if (inSurface && !current) restFocus(empty);
        surface.show(current,focus);
    }
    async function open() {
        const {project,checkout,session} = scope;
        if (!project || !session || disposed) return;
        const key = project + "\0" + session;
        if (opening.has(key)) return;
        opening.add(key);
        draw();
        // Pressing again after a lost answer repeats the same request instead of opening another shell.
        let entry = wanted.get(key);
        if (!entry || entry.checkout !== checkout) {
            entry = {checkout,run:startSession({project,checkout,environment:"local",runtime:"shell",parent:session})};
            wanted.set(key,entry);
        }
        const {run} = entry;
        const before = store.visits(), beforeTab = chosen.get(session), beforePicks = tabPicks.get(session) ?? 0, beforeInput = inputSeq.get(session) ?? 0;
        const stillHere = () => !disposed && visible && scope.project === project && scope.session === session && store.visits() === before;
        try {
            const {value:started,told} = await app.change({about:"새 터미널",of:{project,session},shown:stillHere,done:() => "열었습니다.",run});
            if (wanted.get(key) === entry) wanted.delete(key);
            if (disposed) return;
            const sameView = scope.project === project && scope.session === session;
            const nowChosen = chosen.get(session);
            const switchedTab = (tabPicks.get(session) ?? 0) !== beforePicks || (nowChosen !== beforeTab && nowChosen !== started.id);
            const typedSince = (inputSeq.get(session) ?? 0) !== beforeInput || (sameView && !!beforeTab && surface.typing(beforeTab));
            const activeEl = document.activeElement;
            const inTerminal = sameView && !!activeEl && surface.nodes.some(node => node.contains(activeEl));
            const stayPut = switchedTab || typedSince || inTerminal;
            if (!stayPut || !nowChosen) chosen.set(session,started.id);
            const focus = !stayPut && !told && stillHere() && !document.querySelector("dialog[open]") && (!activeEl || activeEl === document.body || root.contains(activeEl));
            if (sameView) draw(focus);
        } catch (error) {
            if (!undecided(error) && wanted.get(key) === entry) wanted.delete(key);
            if (!disposed) app.failed(error);
        }
        finally { opening.delete(key); draw(); }
    }
    async function stop(expected: "close" | "stop" | "remove", event?: MouseEvent) {
        if (event && event.detail > 1) return;
        if (event && event.detail > 0 && Date.now() - closedAt < closeCooldownMs) return;
        const owner = scope.session ?? "", currentId = owner ? chosen.get(owner) : undefined;
        const s = shells().find(item => item.id === currentId);
        if (!s || disposed || modeOf(s) !== expected || closing.has(s.id)) return;
        const ownerKey = s.project + "\0" + (s.parent ?? "");
        closing.add(s.id);
        closingOwners.set(ownerKey,s.id);
        draw();
        let ok = false;
        try { ok = await (expected === "close" ? closeSession(app,s) : stopSession(app,s)); }
        finally {
            closing.delete(s.id);
            if (closingOwners.get(ownerKey) === s.id) closingOwners.delete(ownerKey);
            if (ok) closedAt = Date.now();
            draw();
            const stillAction = actions.some(b => b === document.activeElement);
            const stillHere = !disposed && visible && scope.project === s.project && scope.session === s.parent && !document.querySelector("dialog[open]");
            if (ok && stillHere && stillAction) restFocus(shells().length ? tabs : empty);
        }
    }
    const off = store.on(() => draw());
    return {
        setVisible(next) { visible = next; surface.setVisible(next); draw(); },
        setScope(next) { if (next.project !== scope.project || next.session !== scope.session) closedAt = 0; scope = next; draw(false,true); },
        dispose() { disposed = true; visible = false; closed.abort(); off(); opening.clear(); closing.clear(); closingOwners.clear(); inputSeq.clear(); tabPicks.clear(); wanted.clear(); surface.dispose(); },
    };
};
