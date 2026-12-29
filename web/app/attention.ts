import { everySession, noticesOn, reporting, supported, wish } from "./attend";
import type { App, ServerEvent } from "./contract";
import { iconButton } from "./dom";
import { nameOf, sessionState } from "./labels";
import { page } from "./page";
import { archived, waits } from "./tree";
import type { Session, Store } from "./store";
import { setTip } from "../ui/atoms/tip";

const listeners = new Set<() => void>();
/** How long after a lost message that the user looked it is sent again. */
const retry = 3000;

interface Calling { id: string; state: string }

/** Turns the notices of this browser on and off. It appears with the first agent that says what it does. */
export function noticeSwitch(app: App, store: Store) {
    const button = iconButton("bell","",() => void turn().catch(app.failed));
    button.dataset.action = "notices";
    async function turn() {
        if (noticesOn()) localStorage.setItem(wish,"off");
        // Browsers ask only after a click of the user, and only once.
        else if (await Notification.requestPermission() === "granted") {
            localStorage.setItem(wish,"on");
            app.say("이 창이 보이지 않을 때 답변이 필요하거나 작업이 끝난 세션을 알립니다.");
        } else app.say("브라우저가 알림을 막고 있어 켜지 못했습니다. 주소 왼쪽의 아이콘을 눌러 알림을 허용한 뒤 다시 누르세요. 지난 알림은 홈에 있습니다.","error");
        for (const listener of listeners) listener();
    }
    function draw() {
        const on = noticesOn();
        button.ariaLabel = on ? "브라우저 알림 끄기" : "브라우저 알림 켜기";
        setTip(button,button.ariaLabel);
        button.setAttribute("aria-pressed",String(on));
        button.hidden = !supported || !on && !everySession(store).some(s => s.activity);
    }
    listeners.add(draw);
    store.on(draw);
    draw();
    return button;
}

/** Says which sessions want the user: in the title of the tab, and with notices while nobody sees the page.
 *  Returns how to set the title. */
export function createAttention(app: App, store: Store) {
    const known = new Map<string,string>(), told = new Map<string,number>();
    /** The notices of this window that are still shown, by session, and the state that each tells. */
    const notices = new Map<string,{notice: Notification; state: string}>();
    let title = document.title, shown = "", leading: AbortController | undefined, visible: AbortController | undefined;
    /** What the one hidden tab that listens found out, for the others: how many wait, and which news it handled. A list says who still calls the user. */
    const others = new BroadcastChannel("ccc-attention");
    const handled = new Map<string,number>();
    let heard: number | undefined;

    function draw() {
        const own = everySession(store).filter(waits).length, count = document.hidden && heard !== undefined ? heard : own;
        const next = (count ? "(" + count + ") " : "") + title;
        if (next !== shown) document.title = shown = next;
        document.body.classList.toggle("waiting",count > 0);
    }
    function hear(count: number) {
        heard = count;
        draw();
    }
    others.onmessage = ({data}) => {
        if (typeof data === "number") hear(data);
        else if (Array.isArray(data)) takeBack(data as Calling[]);
        else handled.set(data.session,data.since);
    };

    /** The user sees this session, so its result is no longer news. Told once per result. */
    function look() {
        const view = store.view();
        if (document.hidden || !("project" in view)) return;
        const {project} = view, s = store.session(project,view.session);
        if (!s?.activity || s.activity.state !== "ready" && s.activity.state !== "failed" || told.get(s.id) === s.activity.since) return;
        told.set(s.id,s.activity.since);
        app.request("sessionSeen",{project,session:s.id}).catch(() => setTimeout(() => {
            told.delete(s.id);
            look();
        },retry));
    }
    /** Whoever a notice may stand for now. */
    const calling = (): Calling[] => everySession(store).flatMap(s => !archived(s) && s.activity && s.activity.state !== "idle" && (s.activity.state !== "waiting" || waits(s)) ? [{id:s.id,state:s.activity.state}] : []);
    async function raise(s: Session) {
        // Another tab of CCC is in front of the user.
        const {held = []} = await navigator.locks.query();
        if (!document.hidden || held.some(l => l.name === "ccc-visible")) return;
        const {project,id} = s, {state} = s.activity!;
        // The user can have answered elsewhere while the browser was asked.
        if (!calling().some(c => c.id === id && c.state === state)) return;
        // One notice per session. A newer one takes its place.
        // The folder of a session without a project has a name that says nothing to the user.
        const own = store.project(project), notice = new Notification(nameOf(s).name,{tag:"ccc-" + id,body:(own && !own.loose ? own.name + " · " : "") + sessionState(s).label});
        notice.onclick = () => { window.focus(); store.show({project,session:id}); notice.close(); };
        notices.set(id,{notice,state});
    }
    /** The user has answered or looked in whatever window, or the session has ended: its notice would call them for nothing. */
    function takeBack(now: Calling[]) {
        for (const [id,{notice,state}] of notices) if (!now.some(c => c.id === id && c.state === state)) { notice.close(); notices.delete(id); }
    }
    function compare() {
        for (const s of everySession(store)) {
            const state = s.activity?.state, before = known.get(s.id);
            known.set(s.id,state ?? "");
            // The first look at a session is no news.
            if (before === undefined || state === before || archived(s) || state !== "waiting" && state !== "ready" && state !== "failed") continue;
            const {since} = s.activity!;
            if (!leading || handled.get(s.id) === since) continue;
            others.postMessage({session:s.id,since});
            if (noticesOn()) void raise(s).catch(() => undefined);
        }
    }
    /** The page asks for nothing while it is hidden. Only if an agent could want the user, one hidden tab of the browser goes on listening. */
    async function listen(signal: AbortSignal) {
        const {connection} = page();
        let after: number | undefined;
        const pause = (ms: number) => new Promise(done => setTimeout(done,ms));
        while (!signal.aborted) try {
            const first = after === undefined;
            const from = {after:after ?? 0,...(first ? {} : {wait:25000})};
            const answer = await connection.request("eventList",from,signal);
            after = answer.sequence;
            const changed = new Set(answer.events.flatMap(e => e.project && /^(agent|session)\./.test(e.type) ? [e.project] : []));
            if (first || answer.gap) await store.load();
            else await Promise.all([...changed].map(id => store.loadSessions(id)));
            const count = everySession(store).filter(waits).length;
            others.postMessage(count);
            others.postMessage(calling());
            hear(count);
        } catch { if (!signal.aborted) await pause(3000); }
    }
    function follow() {
        // Also one that is idle: its next prompt may not have reached this page yet, or come from another window.
        const reports = (s: Session) => s.state === "running" && !archived(s) && reporting.has(s.refs.runtime);
        const wanted = document.hidden && (noticesOn() || everySession(store).some(reports));
        if (!wanted) { leading?.abort(); leading = undefined; }
        else if (!leading) {
            const own = leading = new AbortController();
            void navigator.locks.request("ccc-attention",{signal:own.signal},() => listen(own.signal)).catch(() => { /* seen again before its turn */ });
        }
        if (document.hidden) { visible?.abort(); visible = undefined; }
        else if (!visible) {
            heard = undefined;
            // Kept before the browser grants the lock, so that a second update does not ask for another one.
            const {signal} = visible = new AbortController();
            void navigator.locks.request("ccc-visible",{mode:"shared",signal},() => new Promise<void>(done => {
                if (signal.aborted) done();
                else signal.addEventListener("abort",() => done());
            })).catch(() => { /* hidden before its turn */ });
        }
    }
    function update() {
        compare();
        if (notices.size) takeBack(calling());
        look();
        follow();
        draw();
    }
    store.on(update);
    document.addEventListener("visibilitychange",update);
    update();
    return (text: string) => { title = text; draw(); };
}
