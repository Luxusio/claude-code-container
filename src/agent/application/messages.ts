import type { AgentHost } from "../ports/host.js";
import { AgentError } from "../domain/session.js";
import { fingerprint, isEnd, lifetime, maximumFromOne, maximumRecords, maximumSent, maximumStored, maximumText, maximumWaiting, operator, validId,
    type Delivered, type Message, type MessageState, type SavedMessage, type Undeliverable } from "../domain/message.js";

export interface SavedMessages { records: SavedMessage[]; texts: {id: string; text: string}[] }

/** Every message to the sessions of one project: what was sent, and how far it verifiably got. `outside` knows the senders of other projects. */
export function createMessages(host: AgentHost, saved: SavedMessages, received: (to: string, count: number) => void, lost: (to: string, count: number) => void,
    outside: {projectOf(from: string): string | undefined; sentBy(from: string): Message[]}) {
    const records: Message[] = saved.records.map(m => ({...m}));
    /** Called just before a message counts as received, so its sender can record that. If it throws, the message goes on waiting. */
    const picked = new Map<string, () => void>();
    const waiting = (to?: string) => records.filter(m => m.state === "queued" && (!to || m.to === to));
    /** Whether it arrived is not known yet. */
    const open = (m: Message) => m.state === "queued" || m.state === "unconfirmed";
    /** Texts of messages that no longer wait, but that the stored records may still count as waiting. They go once the new records are stored. */
    let leaving: {id: string; text: string}[] = [];
    const keep = () => host.keep?.([...waiting().map(m => ({id:m.id,text:m.text!})),...leaving]);

    /** The new state is stored first. A text without a waiting message is dropped by the next server. */
    function clear() {
        if (host.changed?.() === false) return;
        const old = leaving;
        leaving = [];
        try { keep(); } catch { leaving = old; }
    }
    function stored() {
        try { keep(); } catch { return false; }
        if (host.changed?.() === false) return false;
        if (leaving.length) clear();
        return true;
    }
    function settle(list: Message[], state: MessageState, reason?: Undeliverable) {
        if (!list.length) return;
        for (const m of list) {
            if (m.state === "queued") leaving.push({id:m.id,text:m.text!});
            m.state = state;
            m.changed = host.now();
            if (reason) m.reason = reason; else delete m.reason;
            picked.delete(m.id);
        }
        if (leaving.length) clear(); else host.changed?.();
        for (const {id,from,to} of list) host.fact?.({kind:"message",id,from,to,state});
    }
    /** Stops waiting. What the runtime fetched may have been read, so nobody can say that it did not arrive. */
    function give(list: Message[], reason: Undeliverable) {
        settle(list.filter(m => m.handed),"unconfirmed",reason);
        settle(list.filter(m => !m.handed),"undeliverable",reason);
    }
    function expire() {
        give(waiting().filter(m => host.now() - m.at > lifetime),"expired");
        if (leaving.length) clear();
    }
    /** One sender must not take the room of the others, and none of them that of the user. */
    function full(id: string, from: string, to: string, text: string) {
        if (isEnd(id)) return false;
        const others = waiting().filter(m => !isEnd(m.id) && (m.from === operator) === (from === operator));
        const inbox = others.filter(m => m.to === to), own = [...others,...outside.sentBy(from).filter(m => m.state === "queued")].filter(m => m.from === from);
        const size = (list: Message[]) => list.reduce((sum,m) => sum + m.text!.length,text.length);
        return inbox.length >= maximumWaiting || size(others) > maximumStored
            || from !== operator && (inbox.filter(m => m.from === from).length >= maximumFromOne || size(own) > maximumSent);
    }
    /** The message known under this ID. Refuses a different one. */
    function known(id: string, from: string, to: string, text: string) {
        const found = records.find(m => m.id === id);
        if (outside.sentBy(from).some(m => m.id === id) || found && (found.from !== from || found.to !== to || found.meaning !== fingerprint(id,text)))
            throw new AgentError("conflict","This message ID was already used for a different message. Use a new ID.");
        return found;
    }

    for (const {id,text} of saved.texts) {
        const m = records.find(r => r.id === id && r.state === "queued");
        if (m) m.text = text;
    }
    for (const m of waiting()) if (m.text === undefined) {
        // It waited, but its text is gone. Say so instead of calling it delivered.
        m.state = m.handed ? "unconfirmed" : "undeliverable";
        m.reason = "lost";
        lost(m.to,1);
    }
    // Those that the earlier server could not remove any more.
    leaving = saved.texts.filter(t => !waiting().some(m => m.id === t.id));
    if (leaving.length) clear();

    return {
        known,
        /** `insist`: the user wants it sent again although it may have been read. */
        post(id: string, from: string, to: string, text: string, insist = false): Message {
            if (!validId(id)) throw new AgentError("invalid","Use a message ID of up to 128 letters, digits or . _ : -");
            if (!text.trim() || text.length > maximumText) throw new AgentError("invalid","Write 1 to " + maximumText + " characters.");
            const earlier = known(id,from,to,text);
            // Never handed over, and here is its text again: the same message gets another chance.
            const again = earlier?.state === "undeliverable" && (earlier.reason === "lost" || earlier.reason === "expired") || insist && earlier?.state === "unconfirmed";
            if (earlier && !again) return earlier;
            if (full(id,from,to,text)) throw new AgentError("inbox-full","Too many messages are waiting. Send again after the receiver has read some.");
            const at = host.now();
            const message: Message = {id,from,to,state:"queued",at,changed:at,meaning:fingerprint(id,text),...(earlier?.handed ? {handed:true} : {}),text};
            const before = records.slice(), found = earlier?.reason === "lost";
            if (earlier) records.splice(records.indexOf(earlier),1);
            records.push(message);
            for (let i = 0; records.length > maximumRecords && i < records.length;) if (records[i].state === "queued") i++; else records.splice(i,1);
            if (found) lost(to,-1);
            // The text first, then its record: a text without a record is dropped by the next server.
            // CCC's own notice is made only once and nobody could send it again, so it waits in memory for the next save.
            if (!stored() && !isEnd(id)) {
                records.splice(0,records.length,...before);
                if (found) lost(to,1);
                try { keep(); } catch { /* Without a record the text is dropped later. */ }
                throw new AgentError("unavailable","CCC could not store this message, so it was not sent.");
            }
            host.fact?.({kind:"message",id,from,to,state:"queued"});
            return message;
        },
        onPicked(m: Message, notify: () => void) { if (m.state === "queued") picked.set(m.id,notify); else notify(); },
        /** With `confirm` the messages stay queued until `received` names them. Without an answer they are handed over again, marked as repeated.
         *  What does not fit stays queued as well. The user's words come first, then the oldest. */
        take(to: string, confirm: boolean, fits: (messages: Delivered[]) => boolean, isLater: (id: string) => boolean = () => false) {
            expire();
            const given: Message[] = [], messages: Delivered[] = [];
            for (const m of waiting(to).filter(w => !isLater(w.id)).sort((a,b) => Number(b.from === operator) - Number(a.from === operator))) {
                const project = outside.projectOf(m.from);
                const next: Delivered = {id:m.id,from:m.from,...(project === undefined ? {} : {project}),text:m.text!,...(m.handed ? {repeated:true} : {})};
                if (!fits([...messages,next])) break;
                if (!confirm) try { picked.get(m.id)?.(); } catch { continue; }
                given.push(m);
                messages.push(next);
            }
            if (!confirm) {
                if (given.length) received(to,given.length);
                settle(given,"received");
            }
            else if (given.length) { for (const m of given) m.handed = true; host.changed?.(); }
            return messages;
        },
        received(to: string, ids: string[]) {
            // A late confirmation still tells what happened.
            const list = records.filter(m => {
                if (m.to !== to || !m.handed || !open(m) || !ids.includes(m.id)) return false;
                try { picked.get(m.id)?.(); return true; } catch { return false; }
            });
            if (list.length) received(to,list.length);
            settle(list,"received");
        },
        /** Its receiver learned in another way what it says. */
        needless(to: string, id: string) {
            const m = records.find(r => r.id === id && r.to === to && r.state === "queued");
            if (m) { received(to,1); settle([m],"received"); }
        },
        /** What the receiver says about its own work. */
        report(to: string, id: string, outcome: "processed" | "failed") {
            const m = records.find(r => r.id === id && r.to === to);
            if (!m) throw new AgentError("invalid","This session received no message with this ID.");
            if (m.state === outcome) return m;
            if (m.state !== "received" && !(open(m) && m.handed)) throw new AgentError("conflict","This message is already " + m.state + ".");
            if (m.state !== "received") {
                try { picked.get(id)?.(); } catch { throw new AgentError("unavailable","CCC could not store this. Report it again."); }
                received(to,1);
            }
            settle([m],outcome);
            return m;
        },
        give: (reason: Undeliverable, match: (m: Message) => boolean) => give(waiting().filter(match),reason),
        expire,
        waiting,
        /** As if it had never been sent. */
        drop(id: string) {
            const i = records.findIndex(m => m.id === id);
            if (i < 0) return;
            const [{state,text}] = records.splice(i,1);
            if (state === "queued") leaving.push({id,text:text!});
            clear();
        },
        forget(session: string) { for (let i = records.length; i--;) if (records[i].to === session) records.splice(i,1); },
        find: (id: string) => records.find(m => m.id === id),
        all: () => records.map(m => ({...m})),
        saved: (): SavedMessage[] => records.map(({text: _text,...m}) => m),
    };
}
