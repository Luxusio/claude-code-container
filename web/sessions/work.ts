import type { App } from "../app/contract";
import { page } from "../app/page";
import type { Session } from "../app/store";
import { relations, workShown } from "../app/tree";
import { h, restFocus } from "../ui";
import { pressing } from "../ui/organisms/late";
import { helperCard, subtaskCard, workToggle } from "./parts/work";
import { isJob, nameOf } from "./parts/state";
import { goesOn, stopSession } from "./stop";

const live = (s: Session) => s.state === "running" || s.state === "unknown";

/** What a session has given to others: one line, or one card for each. */
export function createWork(app: App) {
    const {store} = page(), root = h("div",{class:"work-strip",hidden:true});
    const results = new Map<string,string>(), asked = new Map<string,object>(), waiting = new Map<string,number>();
    const inFlight = new Map<string,{question: object; controller: AbortController}>();
    const closed = new AbortController();
    let session: Session | undefined, drawn = "", visible = true, disposed = false;
    function abortRequests() {
        for (const [id,{question,controller}] of inFlight) {
            if (asked.get(id) === question) asked.delete(id);
            controller.abort();
        }
        inFlight.clear();
    }
    const isHeld = pressing(root,() => { if (!disposed) draw(); });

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
        if (!await app.confirm({signal:closed.signal,title:"작업을 중지할까요?",text,action:"중지",danger:true}) || disposed) return;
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
            const question = {}, controller = new AbortController();
            asked.set(s.id,question);
            inFlight.get(s.id)?.controller.abort();
            inFlight.set(s.id,{question,controller});
            app.request<{result?: string; reading?: boolean}>("delegateResult",{project:s.project,session:s.id},controller.signal).then(answer => {
                if (inFlight.get(s.id)?.question === question) inFlight.delete(s.id);
                // A change was reported meanwhile, so a later question has the answer that counts.
                if (disposed || !visible || controller.signal.aborted || asked.get(s.id) !== question) return;
                results.set(s.id,answer.result || (answer.reading ? "결과를 읽는 중입니다." : "남긴 내용이 없습니다."));
                draw();
            },() => {
                if (inFlight.get(s.id)?.question === question) inFlight.delete(s.id);
                if (asked.get(s.id) === question) asked.delete(s.id);
            });
        }
        return results.get(s.id);
    }
    function draw() {
        if (disposed || !visible || isHeld()) return;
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
        if (focused || (wasInside && document.activeElement === document.body)) restFocus((focused && root.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)) || (open ? node : toggle));
    }
    // The list of sessions can stay the same when only the text of a result arrives, so nothing else would draw it.
    const unwatch = app.onEvents(["delegate.changed"],(events,gap) => {
        if (gap) asked.clear();
        for (const event of events) if (event.session) asked.delete(event.session);
        if (visible) draw();
    });
    return {root,
        show(next?: Session) {
            if (next?.id !== session?.id || next?.project !== session?.project) abortRequests();
            session = next;
            if (!session) root.hidden = true;
            draw();
        },
        setVisible(next: boolean) {
            if (next === visible) return;
            visible = next;
            if (!next) abortRequests();
            else draw();
        },
        dispose() { disposed = true; visible = false; session = undefined; abortRequests(); closed.abort(); unwatch(); }};
}
