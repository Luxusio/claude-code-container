import { everySession, extraShown, noticesOn, onShown, reporting, setNoticeWish, supported } from "./attend";
import { RequestError, type App, type ServerEvent } from "./contract";
import { iconButton } from "./dom";
import { nameOf, sessionState } from "./labels";
import { page } from "./page";
import { archived, waits } from "./tree";
import type { Session, Store } from "./store";
import { setTip } from "../ui/atoms/tip";

const listeners = new Set<() => void>();
/** How long after a lost message that the user looked it is sent again. */
const retry = 3000;
const maxRetries = 4;

interface Calling { id: string; state: string }

/** Turns the notices of this browser on and off. It appears with the first agent that says what it does. */
export function noticeSwitch(app: App, store: Store) {
    const button = iconButton("bell","",() => void turn().catch(app.failed));
    button.dataset.action = "notices";
    async function turn() {
        if (noticesOn()) setNoticeWish(false);
        // Browsers ask only after a click of the user, and only once.
        else if (await Notification.requestPermission() === "granted") {
            const kept = setNoticeWish(true);
            app.say(kept
                ? "이 창이 보이지 않을 때 답변이 필요하거나 작업이 끝난 세션을 알립니다."
                : "이 창이 보이지 않을 때 답변이 필요하거나 작업이 끝난 세션을 알립니다. 브라우저가 저장을 막아 이 창을 닫을 때까지만 유지됩니다.");
        } else app.say("브라우저가 알림을 막고 있어 켜지 못했습니다. 주소 왼쪽의 아이콘을 눌러 알림을 허용한 뒤 다시 누르세요. 지난 알림은 홈에 있습니다.","error");
        for (const listener of listeners) listener();
    }
    function draw() {
        const on = noticesOn();
        button.ariaLabel = on ? "브라우저 알림 끄기" : "브라우저 알림 켜기";
        setTip(button,button.ariaLabel);
        button.setAttribute("aria-pressed",String(on));
        button.hidden = !supported() || !on && !everySession(store).some(s => s.activity);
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
    const retries = new Map<string,{since: number; count: number; timer?: ReturnType<typeof setTimeout>}>();
    let watchedOnline = false;
    const getConnection = () => { try { return page().connection; } catch { return undefined; } };
    const watchOnline = () => {
        if (watchedOnline) return;
        const stop = getConnection()?.onChange?.(({online}) => {
            if (!online) {
                for (const [id,entry] of retries) {
                    clearTimeout(entry.timer);
                    if (told.get(id) === entry.since) told.delete(id);
                }
                retries.clear();
                return;
            }
            look();
        });
        if (stop) watchedOnline = true;
    };
    watchOnline();
    /** The notices of this window that are still shown, by session, and the state that each tells. */
    const notices = new Map<string,{notice: Notification; state: string}>();
    let title = document.title, shown = "", leading: AbortController | undefined, isLeader = false, visible: AbortController | undefined;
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

    const isViewing = () => !document.hidden
        && (document.visibilityState === undefined || document.visibilityState === "visible")
        && (typeof document.hasFocus !== "function" || document.hasFocus());
    const isOffline = (error: unknown) =>
        (error instanceof RequestError && error.code === "offline") || getConnection()?.online?.() === false;
    const isTransient = (error: unknown) =>
        !(error instanceof RequestError)
        || error.kind === "outside"
        || error.kind === "unsure"
        || error.code === "busy"
        || error.code === "changing";
    /** The user sees this session, so its result is no longer news. Told once per result. */
    function look() {
        if (!isViewing() || getConnection()?.online?.() === false) return;
        const view = store.view();
        const targets = [...("project" in view && view.session !== undefined ? [{project:view.project,session:view.session}] : []),...extraShown()];
        const seen = new Set<string>();
        for (const {project,session} of targets) {
            if (seen.has(session)) continue;
            seen.add(session);
            const s = store.session(project,session);
            if (!s || s.state !== "running" || !s.activity || s.activity.state !== "ready" && s.activity.state !== "failed" || told.get(s.id) === s.activity.since) continue;
            const {since} = s.activity;
            const prevRetry = retries.get(s.id);
            if (prevRetry && prevRetry.since !== since) { clearTimeout(prevRetry.timer); retries.delete(s.id); }
            told.set(s.id,since);
            app.request("sessionSeen",{project,session:s.id}).then(() => {
                const current = retries.get(s.id);
                if (current?.since === since) { clearTimeout(current.timer); retries.delete(s.id); }
            },error => {
                if (told.get(s.id) !== since) return;
                if (isOffline(error)) {
                    watchOnline();
                    told.delete(s.id);
                    const current = retries.get(s.id);
                    if (current) { clearTimeout(current.timer); retries.delete(s.id); }
                    return;
                }
                if (!isTransient(error)) {
                    const current = retries.get(s.id);
                    if (current) { clearTimeout(current.timer); retries.delete(s.id); }
                    return;
                }
                const prev = retries.get(s.id), count = prev?.since === since ? prev.count + 1 : 1;
                clearTimeout(prev?.timer);
                if (count > maxRetries) { retries.delete(s.id); return; }
                const entry: {since: number; count: number; timer?: ReturnType<typeof setTimeout>} = {since,count};
                entry.timer = setTimeout(() => {
                    entry.timer = undefined;
                    if (told.get(s.id) === since) told.delete(s.id);
                    look();
                },retry * (1 << (count - 1)));
                retries.set(s.id,entry);
            });
        }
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
            const alert = state === "waiting" || state === "ready" || state === "failed";
            // A hidden non-leader tab must not advance `known` over an alert it cannot raise yet (in case it wins failover).
            if (document.hidden && !isLeader && before !== undefined && alert) continue;
            known.set(s.id,state ?? "");
            // The first look at a session is no news.
            if (before === undefined || state === before || archived(s) || !alert) continue;
            const {since} = s.activity!;
            if (!isLeader || handled.get(s.id) === since) continue;
            others.postMessage({session:s.id,since});
            if (noticesOn()) void raise(s).catch(() => undefined);
        }
    }
    /** The page asks for nothing while it is hidden. Only if an agent could want the user, one hidden tab of the browser goes on listening. */
    async function listen(signal: AbortSignal) {
        let after: number | undefined;
        const pause = (ms: number, stop: AbortSignal) => new Promise<void>(done => {
            if (stop.aborted) return done();
            const cancel = () => { clearTimeout(timer); done(); };
            const timer = setTimeout(() => { stop.removeEventListener("abort",cancel); done(); },ms);
            stop.addEventListener("abort",cancel,{once:true});
        });
        while (!signal.aborted) try {
            const {connection} = page();
            const first = after === undefined;
            const from = {after:after ?? 0,...(first ? {} : {wait:25000})};
            const answer = await connection.request("eventList",from,signal);
            after = answer.sequence;
            if (first || answer.gap || answer.events.some(e => e.type.startsWith("project."))) await store.load();
            else {
                const changed = new Set(answer.events.flatMap(e => e.project && /^(agent|session)\./.test(e.type) ? [e.project] : []));
                await Promise.all([...changed].map(id => store.loadSessions(id)));
            }
            if (signal.aborted) return;
            compare();
            const count = everySession(store).filter(waits).length;
            others.postMessage(count);
            others.postMessage(calling());
            hear(count);
        } catch { if (!signal.aborted) await pause(3000,signal); }
    }
    function follow() {
        // Also one that is idle: its next prompt may not have reached this page yet, or come from another window.
        const reports = (s: Session) => s.state === "running" && !archived(s) && reporting.has(s.refs.runtime);
        const wanted = document.hidden && (noticesOn() || everySession(store).some(reports));
        if (!wanted) {
            const wasLeader = isLeader;
            leading?.abort();
            leading = undefined;
            isLeader = false;
            if (wasLeader && document.hidden) {
                const count = everySession(store).filter(waits).length;
                others.postMessage(count);
                others.postMessage(calling());
                hear(count);
            }
        }
        else if (!leading) {
            const own = leading = new AbortController();
            void navigator.locks.request("ccc-attention",{signal:own.signal},() => {
                if (own.signal.aborted) return;
                isLeader = true;
                return listen(own.signal).finally(() => { if (leading === own) isLeader = false; });
            }).catch(() => { /* seen again before its turn */ });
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
    window.addEventListener?.("focus",look);
    onShown(look);
    update();
    return (text: string) => { title = text; draw(); };
}
