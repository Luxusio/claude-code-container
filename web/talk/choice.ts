import { button } from "../ui/atoms/button";
import { h } from "../ui/element";
import { setTip } from "../ui/atoms/tip";

/** What the user wants to see of a session. Nothing is chosen until they press a button, and then it stays for that session on this page. */
type Shown = "talk" | "terminal";
const chosen = new Map<string,Shown>(), listeners = new Set<() => void>();
export const choice = (session: string) => chosen.get(session);
export function choose(session: string, shown: Shown) {
    chosen.set(session,shown);
    for (const listener of listeners) listener();
}
export function watchChoice(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
/** The other way to see the session on screen. Without one there is nothing to choose. */
let offered: {session: string; other: Shown} | undefined;
const drawn = new Set<{alive(): boolean; draw(): void}>();
export function offer(next: typeof offered) {
    if (next?.session === offered?.session && next?.other === offered?.other) return;
    offered = next;
    for (const entry of [...drawn]) {
        if (!entry.alive()) drawn.delete(entry);
        else entry.draw();
    }
}
/** One button in the header, always at the same place. */
export function createTalkToggle() {
    const talk = button("대화로 보기",() => { if (offered) choose(offered.session,"talk"); },{icon:"messages",kind:"quiet",data:{action:"talk"}});
    const terminal = button("터미널로 보기",() => { if (offered) choose(offered.session,"terminal"); },{icon:"prompt",kind:"quiet",data:{action:"terminal"}});
    for (const one of [talk,terminal]) { one.classList.add("tool"); setTip(one,one.textContent); }
    const root = h("span",{class:"talk-toggle"},talk,terminal);
    const draw = () => { talk.hidden = offered?.other !== "talk"; terminal.hidden = offered?.other !== "terminal"; };
    let connected = false;
    for (const entry of [...drawn]) if (!entry.alive()) drawn.delete(entry);
    drawn.add({alive:() => { connected ||= root.isConnected; return !connected || root.isConnected; },draw});
    draw();
    return root;
}
