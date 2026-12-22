import type { App, ServerEvent } from "./contract";
import { iconButton } from "./dom";
import { activities, nameOf } from "./labels";
import { page } from "./page";
import type { Session, Store } from "./store";
import "./activity.css";

const wish = "ccc-notices";
const supported = "Notification" in window;
const noticesOn = () => supported && Notification.permission === "granted" && localStorage.getItem(wish) === "on";
const listeners = new Set<() => void>();
const waits = (s: Session) => s.activity?.state === "waiting" && !s.completed;
const everySession = (store: Store) => store.projects().filter(p => !p.archived).flatMap(p => store.sessions(p.id));

/** Turns the notices of this browser on and off. It appears with the first agent that says what it does. */
export function noticeSwitch(app: App, store: Store) {
    const button = iconButton("bell","",() => void toggle().catch(error => app.say((error as Error).message,"error")));
    button.dataset.action = "notices";
    async function toggle() {
        if (noticesOn()) localStorage.setItem(wish,"off");
        // Browsers ask only after a click of the user, and only once.
        else if (await Notification.requestPermission() === "granted") {
            localStorage.setItem(wish,"on");
            app.say("이 창이 보이지 않을 때 답변이 필요하거나 작업이 끝난 세션을 알립니다.");
        } else app.say("브라우저가 알림을 막고 있습니다. 주소창의 사이트 설정에서 알림을 허용하세요.","error");
        for (const listener of listeners) listener();
    }
    function draw() {
        const on = noticesOn();
        button.title = button.ariaLabel = on ? "브라우저 알림 끄기" : "브라우저 알림 켜기";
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
    let title = document.title, shown = "", leading: AbortController | undefined, visible: AbortController | undefined;
    /** What the one hidden tab that listens found out, for the others. */
    const others = new BroadcastChannel("ccc-attention");
    let heard: number | undefined;

    function draw() {
        const own = everySession(store).filter(waits).length, count = document.hidden && !leading && heard !== undefined ? heard : own;
        const next = (count ? "(" + count + ") " : "") + title;
        if (next !== shown) document.title = shown = next;
        document.body.classList.toggle("waiting",count > 0);
    }
    others.onmessage = ({data}) => { if (typeof data === "number") { heard = data; draw(); } };

    /** The user sees this session, so its result is no longer news. Told once per result. */
    function look() {
        const view = store.view();
        if (document.hidden || !("project" in view)) return;
        const {project} = view, s = store.session(project,view.session);
        if (s?.activity?.state !== "ready" || told.get(s.id) === s.activity.since) return;
        told.set(s.id,s.activity.since);
        app.request("sessionSeen",{project,session:s.id}).catch(() => told.delete(s.id));
    }
    async function raise(s: Session, state: "waiting" | "ready") {
        // Another tab of CCC is in front of the user.
        const {held = []} = await navigator.locks.query();
        if (!document.hidden || held.some(l => l.name === "ccc-visible")) return;
        const {project,id} = s;
        // One notice per session. A newer one takes its place.
        const notice = new Notification(nameOf(s).name,{tag:"ccc-" + id,body:(store.project(project)?.name ?? "") + " · " + activities[state]});
        notice.onclick = () => { window.focus(); store.show({project,session:id}); notice.close(); };
    }
    function compare() {
        for (const s of everySession(store)) {
            const state = s.activity?.state, before = known.get(s.id);
            known.set(s.id,state ?? "");
            // The first look at a session is no news.
            if (before === undefined || state === before || s.completed || state !== "waiting" && state !== "ready") continue;
            if (leading && noticesOn()) void raise(s,state).catch(() => undefined);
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
            const answer = await connection.request<{events: ServerEvent[]; sequence: number; gap: boolean}>("eventList",from,signal);
            after = answer.sequence;
            const changed = new Set(answer.events.flatMap(e => e.project && /^(agent|session)\./.test(e.type) ? [e.project] : []));
            if (first || answer.gap) await store.load();
            else await Promise.all([...changed].map(id => store.loadSessions(id)));
            others.postMessage(everySession(store).filter(waits).length);
        } catch { if (!signal.aborted) await pause(3000); }
    }
    function follow() {
        const busy = (s: Session) => s.activity?.state === "working" || s.activity?.state === "waiting";
        const wanted = document.hidden && (noticesOn() || everySession(store).some(busy));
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
        look();
        follow();
        draw();
    }
    store.on(update);
    document.addEventListener("visibilitychange",update);
    update();
    return (text: string) => { title = text; draw(); };
}
