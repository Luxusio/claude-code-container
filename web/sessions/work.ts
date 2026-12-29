import type { App } from "../app/contract";
import { page } from "../app/page";
import type { Session } from "../app/store";
import { relations, workShown } from "../app/tree";
import { h, restFocus } from "../ui";
import { helperCard, subtaskCard, workToggle } from "./parts/work";
import { isJob, nameOf } from "./parts/state";
import { goesOn, stopSession } from "./stop";

const live = (s: Session) => s.state === "running" || s.state === "unknown";

/** What a session has given to others: one line, or one card for each. */
export function createWork(app: App) {
    const {store} = page(), root = h("div",{class:"work-strip",hidden:true});
    const results = new Map<string,string>(), asked = new Map<string,object>(), waiting = new Map<string,number>();
    let session: Session | undefined, drawn = "", pressed = false, letGo = 0;

    /** The user may look at another session by the end. The card of `s` is then not there. */
    async function change(s: Session, done: string, action: string, params: object) {
        const above = session?.id, about = "‘" + nameOf(s).name + "’ 작업";
        try {
            await app.change({about,shown:() => session?.id === above,done:() => done,
                run:send => send(action,{project:s.project,session:s.id,...params})});
        } catch (error) { app.failed(error); }
    }
    async function stop(s: Session) {
        if (s.mode !== "pipe" || s.agent?.phase !== "running") return void await stopSession(app,s);
        const text = nameOf(s).name + "의 프로세스를 끝냅니다. 이미 바꾼 파일은 되돌리지 않습니다." + goesOn(s);
        if (!await app.confirm({title:"작업을 중지할까요?",text,action:"중지",danger:true})) return;
        await change(s,"중지했습니다.","delegateCancel",{});
        await store.loadSessions(s.project);
    }
    async function pin(s: Session, pinned: boolean) {
        await change(s,pinned ? "고정했습니다." : "고정을 풀었습니다.","sessionPin",{pinned});
        await store.loadSessions(s.project);
    }
    /** The answer of a task that ended. Asked for once, again after the server reports a change of the task,
     *  and after a failure when the card is drawn the next time. */
    function result(s: Session) {
        if (!isJob(s) || live(s)) return undefined;
        if (!asked.has(s.id)) {
            const question = {};
            asked.set(s.id,question);
            app.request<{result?: string; reading?: boolean}>("delegateResult",{project:s.project,session:s.id}).then(answer => {
                // A change was reported meanwhile, so a later question has the answer that counts.
                if (asked.get(s.id) !== question) return;
                results.set(s.id,answer.result || (answer.reading ? "결과를 읽는 중입니다." : "남긴 내용이 없습니다."));
                draw();
            },() => { if (asked.get(s.id) === question) asked.delete(s.id); });
        }
        return results.get(s.id);
    }
    function draw() {
        if (pressed) return;
        const s = session;
        if (!s) { root.hidden = true; return; }
        const {cards,work} = relations(store.sessions(s.project)), list = cards(s), helpers = s.state === "running" ? s.subagents ?? [] : [];
        const wasInside = root.contains(document.activeElement);
        root.hidden = !list.length && !helpers.length;
        if (root.hidden) {
            drawn = "";
            root.replaceChildren();
            if (wasInside && document.activeElement === document.body && root.parentElement) restFocus(root.parentElement);
            return;
        }
        const sum = work(s);
        // A new question opens the list once more, also if the user had closed it.
        if (sum.waiting > (waiting.get(s.id) ?? 0)) workShown.delete(s.id);
        waiting.set(s.id,sum.waiting);
        const open = workShown.get(s.id) ?? sum.waiting > 0;
        const items = open ? list.map(child => ({child,work:work(child),result:result(child)})) : [];
        const now = JSON.stringify([s.id,sum,open,items,open && helpers]);
        if (now === drawn) return;
        drawn = now;
        const focused = root.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
        const scrolled = root.querySelector(".work-list")?.scrollTop ?? 0;
        const toggle = workToggle(sum,open,() => { workShown.set(s.id,!open); draw(); });
        const node = h("ul",{class:"work-list",ariaLabel:"하위 작업"},...items.map(({child,work:below,result:text}) => subtaskCard(child,{work:below,result:text,
            open:() => app.select({project:child.project,session:child.id}),
            ...(live(child) && child.source === "ccc" ? {stop:() => stop(child)} : {}),
            ...(child.origin === "agent" ? {pin:(pinned: boolean) => pin(child,pinned)} : {})})),...helpers.map(helperCard));
        root.replaceChildren(toggle,...(open ? [node] : []));
        node.scrollTop = scrolled;
        if (focused) restFocus(root.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`) ?? (open ? node : toggle));
    }
    // The list of sessions can stay the same when only the text of a result arrives, so nothing else would draw it.
    const unwatch = app.onEvents(["delegate.changed"],(events,gap) => {
        if (gap) asked.clear();
        for (const event of events) if (event.session) asked.delete(event.session);
        draw();
    });
    /** A click needs the same element from its beginning to its end. */
    const press = () => { clearTimeout(letGo); pressed = true; };
    const release = () => { clearTimeout(letGo); letGo = window.setTimeout(() => { if (pressed) { pressed = false; draw(); } }); };
    root.addEventListener("pointerdown",event => { if (event.button === 0) press(); });
    root.addEventListener("keydown",event => { if (event.key === " " && !event.repeat && !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey) press(); });
    const ends = ["pointerup","pointercancel","contextmenu","blur"];
    const onKeyUp = (event: KeyboardEvent) => { if (event.key === " ") release(); };
    for (const end of ends) window.addEventListener(end,release);
    window.addEventListener("keyup",onKeyUp);
    return {root,
        show(next?: Session) { session = next; draw(); },
        dispose() { unwatch(); clearTimeout(letGo); for (const end of ends) window.removeEventListener(end,release); window.removeEventListener("keyup",onKeyUp); }};
}
