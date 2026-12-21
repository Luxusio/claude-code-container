import type { AgentHost, Finish } from "../ports/host.js";
import { visible, isProvider, type Notice, type SavedSession, type Session, type Subagent } from "../domain/session.js";

export function createRegistry(host: AgentHost, saved: SavedSession[] = []) {
    const sessions: Session[] = saved.map(s => ({...s,inbox:[],peers:s.peers.slice()}));
    // Operator notifications are independent of the consumable peer inbox.
    const notices: Notice[] = [];
    let told: ((notice: Notice) => void) | undefined;
    /** Pairs of sessions that sent each other something. IDs only. */
    const exchanged = new Map<string, {from: string; to: string}>();
    function record(s: Session, kind: Notice["kind"], text: string) {
        const item: Notice = { id: host.id(), session: s.id, provider: s.provider,
            kind, text, at: host.now(), status: "new" };
        notices.unshift(item);
        try { told?.({...item}); }
        catch (error) {
            // Whoever asks must hear that the question was not kept. The end of a job is found again in `notifications`.
            if (kind !== "input" && kind !== "conflict" && kind !== "limit") return item.id;
            notices.splice(notices.indexOf(item), 1);
            throw error;
        }
        return item.id;
    }
    /** Called before an answer of the user leaves the queue, so its delivery can be recorded first. */
    const taken = new Map<string, () => void>();
    const jobs: {id: string; cancel: () => void}[] = [];
    function lookup(caller: string | undefined, id: string) {
        const target = sessions.find(s => s.id === id);
        if (!target || !visible(caller, target, sessions)) throw new Error("Unknown session");
        return target;
    }
    function forget(session: Session) {
        sessions.splice(sessions.indexOf(session), 1);
        for (let i = notices.length; i--;) if (notices[i].session === session.id) notices.splice(i, 1);
        for (const other of sessions) other.peers = other.peers.filter(peer => peer !== session.id);
    }
    function create(provider: string, phase: "open" | "running", parent?: string) {
        if (!isProvider(provider)) throw new Error("Invalid provider");
        const active = (s: Session) => s.phase === "open" || s.phase === "running" || s.phase === "cancelling";
        if (sessions.length >= 256) {
            // Forget the oldest finished session that nothing active still belongs to.
            const old = sessions.find(s => !active(s) && !sessions.some(child => child.parent === s.id && active(child)));
            if (!old) throw new Error("Session capacity reached");
            forget(old);
        }
        const session: Session = {id: host.id(), provider, parent, phase, inbox: [], retrieved: 0, peers: []};
        sessions.push(session);
        return session;
    }
    function send(caller: string | undefined, id: string, text: string, messageId = host.id()) {
        const target = lookup(caller, id);
        if (target.provider === "antigravity") throw new Error("Antigravity has no inbox adapter");
        if (target.phase !== "open" && target.phase !== "running") throw new Error("Session closed");
        if (!text.trim() || text.length > 8192 || target.inbox.length >= 32) throw new Error("Invalid text or inbox full");
        const message = {id: messageId, from: caller ?? "operator", text};
        target.inbox.push(message);
        host.notify(id);
        return message.id;
    }
    function finisher(child: Session, caller?: string): Finish {
        return (ok, result) => {
            const index = jobs.findIndex(job => job.id === child.id);
            if (index >= 0) jobs.splice(index, 1);
            child.phase = ok === undefined ? "unknown" : child.phase === "cancelling" ? "cancelled" : ok ? "completed" : "failed";
            child.result = result.slice(-32768);
            record(child, child.phase === "unknown" ? "failed" : child.phase, "");
            if (caller) {
                try { send(child.id, caller, "Child " + child.id + " " + child.phase + ". Use get_agent_result."); }
                catch { /* The result remains available after the parent closes. */ }
            }
        };
    }
    if (host.resume) for (const s of sessions.filter(item => item.job)) {
        if (s.phase === "running" || s.phase === "cancelling") {
            jobs.push({id:s.id,cancel:host.resume(s.id,s.provider,finisher(s,s.parent))});
            // The cancellation was requested, but its outcome was not seen.
            if (s.phase === "cancelling") jobs.at(-1)!.cancel();
        // Only the text was not stored. The outcome is already known.
        } else host.resume(s.id,s.provider,(ok,result) => { s.result = ok === undefined ? "The result text is no longer available." : result.slice(-32768); });
    }
    return {
        saved: (): SavedSession[] => sessions.map(({id,parent,provider,phase,retrieved,peers,job,lost,inbox}) =>
            ({id,parent,provider,phase,retrieved,peers:peers.slice(),job,lost:(lost ?? 0) + inbox.filter(m => !taken.has(m.id)).length || undefined})),
        attention(caller: string, kind: "input" | "conflict" | "limit", text: string) {
            const s = lookup(caller, caller);
            if (s.phase !== "open" || !text.trim() || text.length > 1000) throw new Error("Use an open terminal and a short question");
            const pending = notices.filter(n => n.session === caller && n.status === "new");
            const previous = pending.find(n => n.kind === kind && n.text === text);
            if (previous) return previous.id;
            if (pending.length >= 8 || notices.length >= 2048) throw new Error("Operator inbox full");
            return record(s, kind, text);
        },
        /** `listener` stores a notice before the agent gets its reply and before the end of a job is saved. Returns the removal. */
        watch(listener: (notice: Notice) => void) {
            told = listener;
            return () => { if (told === listener) told = undefined; };
        },
        exchanges: () => [...exchanged.values()],
        notifications() {
            return notices.map(n => ({ ...n }));
        },
        /** Open questions that an earlier server knew. Sessions that ended meanwhile are left out. */
        restore(earlier: Pick<Notice, "id" | "session" | "kind" | "text" | "at">[]) {
            for (const {id,session,kind,text,at} of earlier) {
                const s = sessions.find(item => item.id === session);
                if (s?.phase === "open" && !notices.some(n => n.id === id)) notices.push({id,session,provider:s.provider,kind,text,at,status:"new"});
            }
        },
        /** `picked` runs when the agent fetches the reply. If it throws, the reply stays queued. */
        respond(id: string, reply?: string, picked?: () => void) {
            const notice = notices.find(n => n.id === id);
            if (!notice || notice.status !== "new") throw new Error("Notification already handled or missing");
            if (reply !== undefined) {
                if (!["input", "conflict", "limit"].includes(notice.kind)) throw new Error("No open question");
                send(undefined, notice.session, reply, notice.id);
                if (picked) taken.set(notice.id, picked);
                notice.status = "queued";
            } else notice.status = "read";
            return { status: notice.status };
        },
        /** `parent` records who created the terminal. It grants nothing to sessions outside this project. */
        open: (provider: string, parent?: string) => create(provider, "open", parent).id,
        /** For a session whose terminal was never opened. A closed one stays in the lists and counts. */
        discard: (id: string) => forget(lookup(undefined, id)),
        close(id: string) {
            const session = lookup(undefined, id);
            if (session.phase === "open") {
                session.phase = "completed";
                for (const item of notices) if (item.session === id && item.status === "new") item.status = "closed";
                for (const helper of session.subagents ?? []) helper.state = "ended";
            }
            for (const other of sessions) other.peers = other.peers.filter(peer => peer !== id);
            session.peers = [];
        },
        link(id: string, other: string, enabled: boolean) {
            const a = lookup(undefined, id), b = lookup(undefined, other);
            if (a === b || a.phase !== "open" || b.phase !== "open") throw new Error("Select two open terminals");
            for (const [source, target] of [[a,b],[b,a]]) {
                source.peers = source.peers.filter(peer => peer !== target.id);
                if (enabled) source.peers.push(target.id);
            }
        },
        list(caller?: string) {
            return sessions.filter(s => visible(caller, s, sessions)).map(s => ({
                id: s.id, parent: s.parent, provider: s.provider, phase: s.phase,
                peers: !caller || caller === s.id ? s.peers.slice() : undefined, queued: s.inbox.length, retrieved: s.retrieved,
                ...(s.lost ? {lost: s.lost} : {}),
                ...(!caller && s.subagents ? {subagents: s.subagents.map(helper => ({...helper}))} : {}),
            }));
        },
        spawn(caller: string | undefined, provider: string, text: string) {
            if (!text.trim() || text.length > 8192 || jobs.length >= 3) throw new Error("Invalid task or three jobs already active");
            let ancestor = caller;
            for (let depth = 0; ancestor; depth++) {
                if (depth >= 3) throw new Error("Delegation depth exceeded");
                // A shell can be the parent of a session without being an agent itself.
                ancestor = sessions.find(s => s.id === ancestor)?.parent;
            }
            const child = create(provider, "running", caller);
            child.job = true;
            const finish = finisher(child, caller);
            try {
                const cancel = host.launch(child.id, child.provider, text, finish, caller);
                if (child.phase === "running") jobs.push({id: child.id, cancel});
            } catch { finish(false, "Launch failed"); }
            return child.id;
        },
        /** Reported by the CLI's own hooks. An end without a known start is still a fact. */
        subagent(caller: string, id: string, type: string, state: Subagent["state"]) {
            const s = lookup(caller, caller), list = s.subagents ??= [];
            const known = list.find(helper => helper.id === id);
            if (known) known.state = state; else list.push({id, type, state});
            const ended = list.filter(helper => helper.state === "ended"), oldest = [...ended, ...list.filter(helper => helper.state !== "ended")];
            const surplus = new Set(oldest.slice(0, Math.max(0, ended.length - 10, list.length - 64)));
            s.subagents = list.filter(helper => !surplus.has(helper));
        },
        send(caller: string | undefined, id: string, text: string) {
            const message = send(caller, id, text);
            if (caller) {
                const [from, to] = [caller, id].sort();
                exchanged.set(from + to, {from, to});
                if (exchanged.size > 2048) exchanged.delete(exchanged.keys().next().value!);
            }
            return message;
        },
        preview(id: string) {
            return lookup(undefined, id).inbox.slice();
        },
        inbox(id: string) {
            const target = lookup(undefined, id);
            const messages = target.inbox.filter(m => {
                try { taken.get(m.id)?.(); } catch { return false; }
                taken.delete(m.id);
                return true;
            });
            target.inbox = target.inbox.filter(m => !messages.includes(m));
            target.retrieved += messages.length;
            return messages;
        },
        result(caller: string | undefined, id: string) {
            const s = lookup(caller, id);
            if (caller && caller !== s.parent && caller !== id) throw new Error("Only the owner can retrieve results");
            return {id, phase: s.phase, result: s.result};
        },
        cancel(caller: string | undefined, id: string) {
            const child = lookup(caller, id);
            const job = jobs.find(j => j.id === id);
            if (!job || (caller && caller !== child.parent)) throw new Error("No owned running job");
            child.phase = "cancelling";
            job.cancel();
        },
    };
}
export type Registry = ReturnType<typeof createRegistry>;
