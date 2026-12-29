import { finish, maximumOpen, maximumAnswer, needsAnswer, normalized, prune, type Answer, type Incoming, type Notice, type NoticeState } from "../domain/index.js";

export interface InboxPorts {
    store: {read(): Notice[]; update<T>(change: (notices: Notice[]) => T): T};
    now(): number;
    id(): string;
    /** Facts only. Never the text of a notice or an answer. */
    changed(notice: Pick<Notice, "id" | "kind" | "state" | "project" | "session">): void;
    /** Several notices of one project were marked at once. */
    marked(project: string | undefined, count: number): void;
    later(ms: number, task: () => void): void;
    refuse(code: string, message: string, details?: unknown): Error;
    report(error: unknown): void;
}
/** Resolving means delivered. `confirm` records it at once, for a receiver that must not get it twice. */
export type Handle = (answer: Answer, confirm: () => void) => Promise<void> | void;
/** After a crash in the middle of `handle`: what really happened. Undefined means nobody can tell. */
export type Reconcile = (answer: Answer) => Promise<"done" | "not-done" | undefined> | "done" | "not-done" | undefined;

/** With these a receiver says that the same answer would never be taken. */
const refusals = new Set(["gone","invalid","conflict","no-channel","unknown-session"]);
const firstRetry = 5000, longestRetry = 300000;

export function createInbox(ports: InboxPorts) {
    const {store,refuse} = ports;
    const handlers = new Map<string,{handle: Handle; reconcile?: Reconcile}>();
    const active = new Set<string>();
    const attempts = new Map<string,number>();
    /** Answers that their receiver took, but whose delivery could not be stored yet. */
    const taken = new Set<string>();
    let started = false;

    const facts = ({id,kind,state,project,session}: Notice) => ({id,kind,state,...(project ? {project} : {}),...(session ? {session} : {})});
    function change(id: string, apply: (notice: Notice) => boolean | void): Notice | undefined {
        const changed = store.update(notices => {
            const notice = notices.find(n => n.id === id);
            return notice && apply(notice) !== false ? {...notice} : undefined;
        });
        if (changed) ports.changed(facts(changed));
        return changed;
    }
    const settle = (id: string, state: "delivered" | "undelivered") => change(id,n => {
        if (n.state !== "delivering") return false;
        finish(n,state);
        if (state === "undelivered") n.read = false;
    });
    const move = (id: string, from: NoticeState, to: NoticeState) => change(id,n => { if (n.state !== from) return false; n.state = to; });
    function expected(id: string) {
        const notice = store.read().find(n => n.id === id);
        if (!notice) throw refuse("not-found","알림을 찾을 수 없습니다. 목록을 새로 고치세요.");
        return notice;
    }

    async function deliver(id: string) {
        if (!started || active.has(id)) return;
        active.add(id);
        try {
            const notice = store.read().find(n => n.id === id);
            const receiver = notice && handlers.get(notice.source.feature);
            if (!notice || !receiver || notice.state !== "answered" && notice.state !== "delivering") return;
            if (taken.has(id)) { settle(id,"delivered"); taken.delete(id); attempts.delete(id); return; }
            const answer: Answer = {notice:id,id:notice.source.id,choice:notice.answer?.choice,text:notice.answer?.text};
            if (notice.state === "delivering") {
                // An earlier server ended while the feature was working on this answer.
                const known = await receiver.reconcile?.(answer);
                if (known === "done") { settle(id,"delivered"); return; }
                if (known !== "not-done") { move(id,"delivering","unconfirmed"); return; }
            } else if (!move(id,"answered","delivering")) return;
            let confirmed = false, handled = false;
            const confirm = () => { if (!confirmed) { settle(id,"delivered"); confirmed = true; attempts.delete(id); } };
            try { await receiver.handle(answer,confirm); handled = true; confirm(); }
            catch (error) {
                const code = (error as {code?: string}).code;
                // Only storing it failed. Handing it over again would be a second answer.
                if (handled && !confirmed) taken.add(id);
                if (confirmed || handled) throw error;
                if (code !== undefined && refusals.has(code)) settle(id,"undelivered");
                else if (code === "unconfirmed") move(id,"delivering","unconfirmed");
                else { move(id,"delivering","answered"); throw error; }
            }
        } catch (error) {
            ports.report(error);
            const count = attempts.get(id) ?? 0;
            attempts.set(id,count + 1);
            ports.later(Math.min(longestRetry,firstRetry * 2 ** Math.min(count,10)),() => void deliver(id));
        } finally { active.delete(id); }
    }
    function resume(feature?: string) {
        if (!started) return;
        for (const n of store.read()) if ((n.state === "answered" || n.state === "delivering") && (!feature || n.source.feature === feature)) void deliver(n.id);
    }

    return {
        list: () => store.read(),
        raise(incoming: Incoming): string {
            const next = normalized(incoming);
            const {notice,news} = store.update(notices => {
                const same = notices.find(n => n.key === next.key && n.state === "open");
                if (same) {
                    const {id,at,revision,read,state,...before} = same;
                    // Another run of the same automation that waits for the same thing is no news, but the notice leads to this one.
                    if (JSON.stringify(normalized({...before,about:next.about})) === JSON.stringify(next)) return {notice:Object.assign(same,next.about && {about:next.about}),news:false};
                    for (const name of ["text","choices","reply","project","session","about","origin"] as const) delete same[name];
                    Object.assign(same,next,{at:ports.now(),revision:revision + 1,read:false});
                    return {notice:same,news:true};
                }
                if ((next.choices?.length || next.reply) && notices.filter(needsAnswer).length >= maximumOpen) throw refuse("limit","답변을 기다리는 알림이 너무 많습니다.");
                const notice: Notice = {...next,id:ports.id(),at:ports.now(),revision:1,read:false,state:"open"};
                notices.push(notice);
                prune(notices);
                return {notice,news:true};
            });
            if (news) ports.changed(facts(notice));
            return notice.id;
        },
        /** The feature no longer needs the notice. An answer that is not on its way yet is dropped. */
        close(key: string) {
            const open = store.read().filter(n => n.key === key && ["open","answered","unconfirmed"].includes(n.state));
            for (const {id} of open) change(id,n => { finish(n,"closed"); });
        },
        /** The user hides a notice without answering it. */
        dismiss(id: string) {
            const {state} = expected(id);
            if (state === "answered" || state === "delivering") throw refuse("changed","답변을 전달하는 중입니다.");
            return change(id,n => { if (n.state === "closed") return false; n.read = true; if (n.state === "open" || n.state === "unconfirmed") finish(n,"closed"); });
        },
        /** One write for all of them, so that a long list does not hold the server up. */
        markRead(ids: string[], read = true) {
            const wanted = new Set(ids), counts = new Map<string | undefined,number>();
            store.update(notices => {
                for (const n of notices) if (wanted.has(n.id) && n.read !== read) { n.read = read; counts.set(n.project,(counts.get(n.project) ?? 0) + 1); }
                prune(notices);
            });
            for (const [project,count] of counts) ports.marked(project,count);
        },
        /** The answer is stored before anything is told to the feature. Repeating the same request is safe. */
        answer(request: {id: string; request: string; revision: number; choice?: string; text?: string}) {
            const {id,choice} = request, text = request.text?.trim() || undefined;
            const before = expected(id);
            if (before.answer?.request === request.request) return before.state;
            if (before.state !== "open") throw refuse("changed",before.state === "closed" ? "이미 닫힌 알림입니다." : "이미 답변한 알림입니다.",{state:before.state});
            if (!needsAnswer(before)) throw refuse("invalid","답변할 수 없는 알림입니다.");
            if (choice !== undefined && !before.choices?.some(c => c.id === choice) || text && !before.reply || choice === undefined && !text)
                throw refuse("invalid","제시된 항목을 고르거나 답변을 입력하세요.");
            // Both go out as one text.
            const surplus = choice !== undefined && text ? choice.length + 1 + text.length - maximumAnswer : 0;
            if (surplus > 0) throw refuse("invalid","고른 항목과 함께 보내기에는 글이 " + surplus.toLocaleString("ko") + "자 깁니다. 줄여서 다시 보내세요.");
            const saved = change(id,n => {
                if (n.state !== "open" || n.revision !== request.revision) return false;
                n.state = "answered";
                n.read = true;
                n.answer = {request:request.request,...(choice === undefined ? {} : {choice}),...(text ? {text} : {})};
                delete n.text;
                delete n.choices;
            });
            if (!saved) throw refuse("changed","질문 내용이 바뀌었습니다. 다시 읽고 답변하세요.",{state:expected(id).state});
            void deliver(id);
            return saved.state;
        },
        /** Only the user may send an answer again whose outcome is unknown. */
        redeliver(id: string) {
            if (!move(id,"unconfirmed","answered")) throw refuse("changed","다시 보낼 답변이 없습니다.");
            void deliver(id);
        },
        onAnswer(feature: string, handle: Handle, reconcile?: Reconcile) { handlers.set(feature,{handle,reconcile}); resume(feature); },
        receives: (feature: string) => handlers.has(feature),
        start() { started = true; resume(); },
        stop() { started = false; },
    };
}
export type Inbox = ReturnType<typeof createInbox>;
