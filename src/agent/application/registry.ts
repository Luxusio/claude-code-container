import type { AgentHost, Finish, Gate, TerminalRequest, WorkPlace } from "../ports/host.js";
import { afterAbsence, askedAfter, askedWithout, follow, stillAsked, type Activity, type ActivityEvent, type Asked, type ToolUse } from "../domain/activity.js";
import { assigned as assignment, called, maximumAnswer, mostWrong, notKnown, overdue, questions, reminder, restoredWithin, type Field, type FieldValue, type Report } from "../domain/assignment.js";
import { answerTo, endOf, fingerprint, isEnd, isReserved, maximumPrompt, maximumQuestion, maximumText, mainAgent, operator, reporter, type Delivered } from "../domain/message.js";
import {
    common, covered, initialPermission, maximumChildren, maximumDepth, maximumStarts, startWindow, within, type CreatePermission,
} from "../domain/permission.js";
import { active, AgentError, isProvider, linked, receives, visible, working, type Beginning, type Notice, type Place, type Provider, type SavedSession, type Session, type Subagent } from "../domain/session.js";
import { hasJobs, takesTasks } from "../domain/runtimes.js";
import { createMessages, type SavedMessages } from "./messages.js";
import { createOutside } from "./outside.js";

export interface ChildRequest {
    provider: string;
    task: string;
    /** `job` runs the task and ends. `terminal` stays open for the user. */
    mode?: "job" | "terminal";
    /** Default: where the parent runs. */
    environment?: string;
    /** The same ID never starts a second child. */
    request?: string;
    /** Set for work of CCC itself, which has no parent to work beside. Its text reaches the CLI unchanged. */
    work?: WorkPlace;
    /** Only an answer is wanted, so the job may not change files. */
    reads?: true;
    /** Jobs with the same one belong to one question. */
    question?: string;
}
const keptNotices = 300;
/** Characters kept of a result. Of a longer one the middle goes: it begins with what it is about and ends with what follows from it. */
const longestResult = 32768;
function kept(text: string) {
    if (text.length <= longestResult) return {text,isCut:false};
    const gap = "\n\n[...]\n\n", start = Math.floor(longestResult * 0.6);
    return {text:text.slice(0,start) + gap + text.slice(start + gap.length - longestResult),isCut:true};
}
/** So often the end of a question to another AI is handed over before CCC takes it for heard although nobody read the answer. */
const mostHanded = 3;
/** The end of a cancelled task is asked for again after this time, until it is seen. */
const stopsAgain = 30_000;
/** `caller` is the session that asks. Nothing in the request itself says who it is from. */
const originOf = (caller: string | undefined, {work}: ChildRequest) => caller ? "agent" as const : work && !work.said ? "automation" as const : "user" as const;
const asks = (kind: Notice["kind"]) => kind === "input" || kind === "conflict" || kind === "limit";

export function createRegistry(host: AgentHost, saved: SavedSession[] = [], earlier: SavedMessages = {records:[],texts:[]}) {
    const sessions: Session[] = saved.map(s => ({...s,peers:s.peers.slice(),activity:afterAbsence(s.activity)}));
    const find = (id: string | undefined) => sessions.find(s => s.id === id);
    const outside = createOutside(host);
    const messages = createMessages(host,earlier,(to,count) => { const s = find(to); if (s) s.retrieved += count; },
        (to,count) => { const s = find(to); if (s) s.lost = Math.max(0,(s.lost ?? 0) + count) || undefined; },outside);
    // Operator notifications are independent of the consumable peer inbox.
    const notices: Notice[] = [];
    let told: ((notice: Notice) => void) | undefined;
    /** Terminals that are being opened count as children already. `session` is set once they are registered. */
    const opening = new Map<string, {parent?: string; meaning: string; fields?: Field[]; kept?: string; session?: string; task: Promise<string>}>();
    const jobs: {id: string; cancel: () => void}[] = [];
    /** Finished jobs of an earlier server whose text is being read again. */
    const reading = new Set<string>();
    /** How often the end of each question to another AI was handed over without anybody reading its answer. */
    const handedEnds = new Map<string,number>();
    const began = host.now();
    /** Tasks that wait at their end for an answer of the user, and those whose user wrote in the terminal instead. No answer can be handed to
     *  these until the CLI takes what was written. */
    const held = new Set<string>(), released = new Set<string>();
    function release(id: string) { if (held.delete(id)) released.add(id); }
    /** What the CLI of a session asks in its terminal now. */
    const asked = new Map<string,Asked>();
    /** The message of which a stopping agent heard that it is too long to be handed over. Saying it at every stop would never let it stop. */
    const unfit = new Map<string,string>();
    /** When the end of a cancelled task was last asked for. */
    const dismissed = new Map<string,number>();
    /** When each session started others lately. */
    const starts = new Map<string, number[]>();

    /** When the user wrote in this session last. An earlier version did not tell their prompts from those of CCC. */
    const wroteAt = (s: Session | undefined) => s?.wrote ?? s?.prompted ?? 0;
    /** The one rule for a question that waits for the user: nobody answered it, and the user did not go on in the session after it was asked. */
    const isAwaited = ({session,kind,status,at}: Notice) => status === "new" && asks(kind) && at > wroteAt(find(session));
    /** A question to the user waits until the user answers it, or types in the session after all. */
    function activityOf(s: Session): Activity | undefined {
        if (!working(s)) return undefined;
        const open = notices.filter(n => n.session === s.id && isAwaited(n));
        if (open.length) return {state:"waiting",since:Math.min(...open.map(n => n.at))};
        // A job starts and ends by itself, so its hooks say nothing that its phase does not.
        if (s.job) return undefined;
        // Its turn is over, but it goes on once those that it asked have answered. There is nothing to look at yet.
        return s.activity?.state === "ready" && asksOthers(s.id) ? {...s.activity,state:"working"} : s.activity;
    }
    /** Whether other AIs still work on a question of this session. */
    const asksOthers = (id: string) => sessions.some(child => child.parent === id && child.reads && active(child));
    const shown = new Map(sessions.map(s => [s.id,activityOf(s)?.state]));
    /** Told only if the page would show something else. */
    function tell(s: Session) {
        const state = activityOf(s)?.state;
        if (shown.get(s.id) === state) return;
        const waited = shown.get(s.id) === "waiting" || state === "waiting";
        shown.set(s.id,state);
        // Whoever gave it the work tells the user that it waits.
        if (s.assigned && state && waited) host.fact?.({kind:"session",id:s.id});
        if (state) host.fact?.({kind:"activity",id:s.id,state});
        else if (working(s)) host.fact?.({kind:"session",id:s.id});
    }

    /** Answered questions and ends of jobs are only history. The oldest ones go. */
    function forgetHandled() {
        let surplus = notices.filter(n => !isAwaited(n)).length - keptNotices;
        for (let i = notices.length - 1; surplus > 0; i--) if (!isAwaited(notices[i])) {
            notices.splice(i,1);
            surplus--;
        }
    }
    function record(s: Session, kind: Notice["kind"], text: string, more: Pick<Notice,"choices" | "own"> = {}) {
        const item: Notice = { id: host.id(), session: s.id, provider: s.provider,
            kind, text, at: host.now(), status: "new", ...more };
        notices.unshift(item);
        forgetHandled();
        try { told?.({...item}); }
        catch (error) {
            // Whoever asks must hear that the question was not kept. The end of a job is found again in `notifications`.
            if (!asks(kind)) return item.id;
            notices.splice(notices.indexOf(item), 1);
            throw error;
        }
        return item.id;
    }
    function lookup(caller: string | undefined, id: string) {
        const target = find(id);
        if (!target || !visible(caller, target, sessions)) throw new AgentError("unknown-session","Unknown session. Use list_child_agents.");
        return target;
    }
    /** False: it is not stored yet. */
    function changed(id: string) {
        const stored = host.changed?.() !== false;
        host.fact?.({kind:"session",id});
        return stored;
    }
    const permission = (s: Session) => s.create ?? initialPermission(s.environment);

    function create(provider: string, phase: "open" | "running", parent?: string, environment?: string, {given,...beginning}: Beginning = {}) {
        if (!isProvider(provider)) throw new AgentError("invalid","Unknown runtime.");
        if (sessions.length >= 256) {
            // Forget the oldest finished session that nothing active still belongs to.
            // The parent of the new one belongs to it as well: its permission is the limit.
            const old = sessions.findIndex(s => !active(s) && s.id !== parent && !sessions.some(child => child.parent === s.id && active(child)));
            if (old < 0) throw new AgentError("limit","Too many sessions. End one first.");
            const [gone] = sessions.splice(old, 1);
            for (let i = notices.length; i--;) if (notices[i].session === gone.id) notices.splice(i, 1);
            for (const s of sessions) s.peers = s.peers.filter(peer => peer !== gone.id);
            messages.forget(gone.id);
            shown.delete(gone.id);
            starts.delete(gone.id);
            released.delete(gone.id);
            held.delete(gone.id);
            for (const known of [asked,unfit,dismissed]) known.delete(gone.id);
            handedEnds.delete(gone.id);
            if (gone.assigned || gone.reads) host.reports?.drop(gone.id);
        }
        const own = initialPermission(environment), above = find(parent);
        // A shell is not registered here, but it is a generation of its own.
        const session: Session = {id: host.id(), provider, parent, phase, retrieved: 0, peers: [],
            create: parent ? within(own, above ? permission(above) : own) : own, ...(environment ? {environment} : {}),...(given ? {turn:"given"} : {}),...beginning};
        sessions.push(session);
        return session;
    }
    /** `way` returns the receiver, or throws if this sender may not reach it. */
    function deliver(from: string, id: string, text: string, messageId: string, insist: boolean, way: () => Session) {
        // A repetition is answered with what became of the first one, even if the way is closed by now.
        const repeated = messages.known(messageId,from,id,text);
        if (repeated && repeated.state !== "undeliverable" && !(insist && repeated.state === "unconfirmed")) return repeated;
        const target = way();
        if (!receives(target)) throw new AgentError("no-channel","This CLI has no way to receive messages. Give it a new task instead.");
        if (!working(target)) throw new AgentError("ended","That session has ended. Use notify_operator to reach the user. Your final answer is kept for the user in any case.");
        const message = messages.post(messageId,from,id,text,insist);
        if (message.state === "queued" && message !== repeated) host.notify(id);
        return message;
    }
    function send(caller: string | undefined, id: string, text: string, messageId = host.id(), insist = false, from = caller ?? operator) {
        const sender = find(caller), gate = sender && !find(id) ? outside.way(sender,id) : undefined;
        if (gate) return gate.deliver(from,id,text,messageId);
        return deliver(from,id,text,messageId,insist,() => {
            const target = lookup(caller,id);
            if (caller && (!sender || !linked(sender,target))) throw new AgentError("not-linked","The user has not allowed messages between these sessions.");
            return target;
        });
    }
    /** Removes one side of a link to another project. */
    function part(s: Session, peer: string, withdraw: boolean) {
        s.peers = s.peers.filter(p => p !== peer);
        if (withdraw) messages.give("unlinked",m => m.from === peer && m.to === s.id);
        return changed(s.id);
    }
    function join(s: Session, peer: string) {
        if (!s.peers.includes(peer)) s.peers = [...s.peers,peer];
        return changed(s.id);
    }
    const gate: Gate = {
        session:find,
        deliver:(from,to,text,messageId) => deliver(from,to,text,messageId,false,() => {
            const target = find(to);
            if (!target || !outside.joined(target,from)) throw new AgentError("unknown-session","Unknown session. Use list_child_agents.");
            return target;
        }),
        sentBy(from) { messages.expire(); return messages.all().filter(m => m.from === from); },
        join:(id,peer) => join(lookup(undefined,id),peer),
        part:(id,peer,withdraw) => part(lookup(undefined,id),peer,withdraw),
    };
    /** A link to a session of another project. Both projects store their side, and one side alone allows nothing. */
    function linkOutside(a: Session, other: string, enabled: boolean) {
        const far = outside.find(other);
        // Its side cannot be removed while its project is away. `reconcile` does that later.
        if (!far && (enabled || !a.peers.includes(other))) throw new AgentError("unknown-session","Unknown session. Use list_child_agents.");
        if (enabled && ![a,far!.session].every(s => receives(s))) throw new AgentError("no-channel","One of these CLIs has no way to receive messages.");
        if (enabled && ![a,far!.session].every(working)) throw new AgentError("ended","Select two open sessions.");
        const before = outside.joined(a,other);
        const sides = enabled ? [join(a,other),far!.gate.join(other,a.id)] : [part(a,other,true),far?.gate.part(other,a.id,true) ?? true];
        if (sides.every(Boolean)) return;
        if (!enabled) throw notRemoved();
        if (!before) {
            part(a,other,false);
            far!.gate.part(other,a.id,false);
        }
        throw notMade();
    }
    const notRemoved = () => new AgentError("not-saved","The link is removed, but CCC could not store that yet. A crash before it can would bring the link back.");
    const notMade = () => new AgentError("unavailable","CCC could not store this link, so it was not made.");
    /** The message that answers a question. Earlier versions gave it the ID of the question itself. */
    const answerOf = (question: string) => messages.find(question)?.from === operator ? question : answerTo(question);
    /** Its receiver is gone. Nobody will read what still waits, and nobody answers its questions. */
    function leave(s: Session) {
        for (const item of notices) if (item.session === s.id && item.status === "new" && asks(item.kind)) item.status = "closed";
        for (const helper of s.subagents ?? []) helper.state = "ended";
        messages.give("ended",m => m.to === s.id);
        for (const other of sessions) other.peers = other.peers.filter(peer => peer !== s.id);
        for (const peer of s.peers) if (!find(peer)) outside.find(peer)?.gate.part(peer,s.id,false);
        s.peers = [];
    }
    function announce(child: Session, text: string) {
        if (!child.parent) return;
        try { send(child.id, child.parent, text, endOf(child.id)); }
        catch { /* The result stays available after the parent ended, or without a link. */ }
    }
    /** Jobs of a session that have not ended. */
    const jobEnds = (id: string) => messages.waiting(id).filter(m => isEnd(m.id) && find(m.from)?.job);
    /** The question to another AI whose end this message tells. */
    const questionOf = (message: string) => { const child = isEnd(message) ? sessions.find(s => endOf(s.id) === message) : undefined; return child?.reads ? child : undefined; };
    /** Jobs that the session which started them has cancelled itself. */
    const dropped = new Set<string>();
    const atWork = (parent: string | undefined) => jobs.filter(j => find(j.id)?.parent === parent).length;
    function finisher(child: Session): Finish {
        return (ok, result) => {
            // It never started and was taken back.
            if (!sessions.includes(child)) return;
            const index = jobs.findIndex(job => job.id === child.id);
            if (index >= 0) jobs.splice(index, 1);
            // An answer is there only if it could not be stopped. Then the work is done, whatever was asked meanwhile.
            child.phase = ok === undefined ? "unknown" : ok ? "completed" : child.phase === "cancelling" ? "cancelled" : "failed";
            settleResult(child,ok,ok === undefined && child.reads ? lostAnswer : result);
            // Its text is otherwise only with the process that holds the terminals, and a power failure ends that.
            if (ok && child.reads) try { host.reports?.keep(child.id,{answer:child.result!,fields:{}}); } catch { /* Then only a power failure loses it. */ }
            // Told before anything is saved, so no server knows an end that the user's inbox does not.
            // Whoever asked gets the answer and shows it.
            if (!child.reads) record(child, child.phase === "unknown" ? "failed" : child.phase as "completed" | "failed" | "cancelled", "");
            leave(child);
            const others = atWork(child.parent), isKnown = dropped.delete(child.id) && child.phase === "cancelled";
            if (isKnown) child.heard = true; else announce(child, endWords(child,others));
            changed(child.id);
            const above = find(child.parent);
            if (above) tell(above);
        };
    }
    const endWords = (child: Session, others: number) => "Child " + child.id + " (" + child.provider + ") " + child.phase + ". Use get_agent_result."
        + (child.reads ? " The user waits for this, so tell them in this turn what it says or why there is no answer." : "")
        + (others ? " Your other jobs still at work: " + others + ". CCC tells you when they end." : "");
    /** Why there is no answer after the computer or CCC went off. */
    const lostAnswer = "It was interrupted before it had answered, because its program or the computer went off. Nothing was changed. Ask it again if the user still wants its answer.";
    function settleResult(s: Session, ok: boolean | undefined, result: string) {
        const {text,isCut} = kept(result);
        s.result = text;
        s.cut = isCut || undefined;
        s.answered = ok === true;
    }
    /** `caller` is the session that asks. The user needs no permission, only room. */
    function room(caller: string | undefined, parent: string | undefined, {provider,work}: ChildRequest, place: string | undefined) {
        const busy = (id?: string) => sessions.filter(s => s.parent === id && active(s) && (id || s.job || s.assigned)).length
            + [...opening.values()].filter(o => !o.session && o.parent === id).length;
        if (caller) {
            const owner = lookup(caller,caller), create = permission(owner);
            const refuse = (text: string) => new AgentError("not-permitted",text + " The user can change this in the CCC page.");
            if (!create.enabled) throw refuse("This session may not create other sessions.");
            if (create.depth < 1) throw refuse("Delegation depth exceeded.");
            if (!create.runtimes.some(r => r === provider)) throw refuse("This session may not start " + provider + ".");
            // An unknown place is not allowed either: nobody could have agreed to it.
            if (!place || !create.environments.includes(place)) throw refuse("This session may not start work in the environment \"" + (place ?? "unknown") + "\".");
            if (busy(caller) >= create.children) throw refuse("This session already has " + create.children + " active children. Wait for one to end, or end one that is no longer needed with cancel_agent.");
        } else if (!parent && busy() >= (work ? maximumChildren : 3)) throw new AgentError("limit",(work ? "Eight" : "Three") + " jobs are already active.");
        if (sessions.filter(s => s.parent && active(s)).length + [...opening.values()].filter(o => !o.session).length >= maximumChildren) throw new AgentError("limit","This project already has " + maximumChildren + " active child sessions. Wait for one to end.");
        if (!caller) return;
        // Short jobs in a loop never reach the limits above.
        const now = host.now(), recent = (starts.get(caller) ?? []).filter(at => now - at < startWindow);
        if (recent.length >= maximumStarts) throw new AgentError("limit","This session has started " + maximumStarts + " sessions within one minute. Nothing was started. Try again in "
            + Math.ceil((recent[0] + startWindow - now) / 1000) + " seconds, and check first why it needs so many.");
        starts.set(caller,[...recent,now]);
    }
    function check(request: ChildRequest) {
        const {provider,task,mode,work,reads} = request, longest = work ? maximumPrompt : reads ? maximumQuestion : maximumText;
        if (!isProvider(provider)) throw new AgentError("invalid","Unknown runtime.");
        // The skill itself says what to do.
        if (!task.trim() && !work?.skill || task.length > longest) throw new AgentError("invalid","Describe the task in 1 to " + longest + " characters.");
        if (work && (task.startsWith("-") || task.includes("\0"))) throw new AgentError("invalid","The text must not look like an option.");
        if (mode !== "terminal" && !work && !hasJobs(provider)) throw new AgentError("unsupported","OpenCode takes a task only in a terminal. Use mode terminal.");
        return provider;
    }
    const meant = ({provider,task,mode = "job",environment,work,reads}: ChildRequest) => fingerprint(provider,mode,environment ?? "",task,...(reads ? ["reads"] : []),
        ...(work ? [JSON.stringify([work.checkout,work.checkouts,work.folder,work.profile,work.account,...(work.fields?.length || work.skill || work.continues ? [work.fields ?? []] : []),...(work.skill || work.continues ? [work.skill ?? null] : []),...(work.continues ? [work.continues] : [])])] : []));
    /** The child an earlier request with this ID started. */
    function started(parent: string | undefined, asked: ChildRequest) {
        const {request} = asked;
        if (!request) return undefined;
        const meaning = meant(asked);
        const child = sessions.find(s => s.request?.id === request);
        const known = child ? {parent:child.parent,meaning:child.request!.meaning} : opening.get(request);
        if (known && (known.meaning !== meaning || known.parent !== parent)) throw new AgentError("conflict","This request ID already started a different child.");
        if (child && !child.job && (child.phase === "unknown" || child.unconfirmed)) throw new AgentError("uncertain","CCC cannot tell whether this request opened a session or what it did. Check for changes. To start another one, use a new request ID.");
        return child?.id;
    }
    /** Known before anything is registered, so the permission that is shown is the one that applies, and a parent whose place nobody knows starts nothing. */
    async function where(parent: string | undefined, request: ChildRequest) {
        const above = find(parent), settled = above?.place || (!parent && request.environment) || started(parent,request);
        const place = settled ? undefined : await host.place?.(parent,request.environment);
        return request.environment ?? above?.environment ?? place;
    }
    function job(caller: string | undefined, parent: string | undefined, request: ChildRequest, place: string | undefined) {
        const provider = check(request), {task,work} = request;
        const earlier = started(parent,request);
        if (earlier) return earlier;
        host.checkProject?.();
        room(caller,parent,request,place);
        const origin = originOf(caller,request), child = create(provider,"running",parent,place,{origin});
        child.job = true;
        if (request.reads) { child.reads = true; child.create = {...permission(child),enabled:false}; }
        if (request.question) child.question = request.question;
        if (request.request) child.request = {id:request.request,meaning:meant(request)};
        // Known before it starts: a crash from here on leaves an uncertain child, not an unknown process.
        if (host.changed?.() === false) {
            sessions.splice(sessions.indexOf(child),1);
            throw new AgentError("unavailable","CCC could not store this task, so nothing was started.");
        }
        const finish = finisher(child);
        try {
            const cancel = host.launch(child.id, provider, task, finish, parent, place, {id:request.request,work,origin,reads:request.reads});
            if (child.phase === "running") jobs.push({id: child.id, cancel});
        } catch { finish(false, "Launch failed"); }
        host.fact?.({kind:"session",id:child.id});
        const above = find(parent);
        if (above) tell(above);
        return child.id;
    }
    /** Closes CCC's own question about a task, because its answer became clear in another way. */
    function settled(s: Session) {
        const notice = notices.find(n => n.id === s.assigned?.question);
        if (notice?.status === "new") notice.status = "closed";
        delete s.assigned?.question;
    }
    function question(s: Session, kind: keyof typeof questions) {
        const task = s.assigned!;
        if (notices.some(n => n.session === s.id && isAwaited(n))) return;
        // If the question cannot be stored, this lets `look` ask it again.
        task.quiet ??= host.now();
        task.question = record(s,"input",questions[kind],{own:true});
        delete task.quiet;
        host.changed?.();
        tell(s);
    }
    const unreported = (s: Session) => s.assigned !== undefined && s.assigned.reported === undefined && !s.assigned.cancelled && working(s);
    /** Its work is over. The end of its terminal follows, unless the user went on in it. */
    function dismiss(s: Session) {
        if (!working(s)) return;
        dismissed.set(s.id,host.now());
        host.stop?.(s.id);
    }
    async function terminal(caller: string | undefined, parent: string | undefined, request: ChildRequest, place: string | undefined) {
        const provider = check(request), {task,work} = request;
        const earlier = started(parent,request);
        const requestId = request.request ?? host.id();
        // A child is registered before its terminal is open. Until then nobody knows whether it will exist.
        const current = opening.get(requestId);
        if (current) return current.task;
        if (earlier) return earlier;
        if (!host.terminal) throw new AgentError("unsupported","This CCC server cannot open terminals for other sessions.");
        host.checkProject?.();
        room(caller,parent,request,place);
        const {message,kept} = !work ? {message:task} : work.skill ? called(provider,work.skill,task) : {message:assignment(task,work.said)};
        if (kept !== undefined && !host.reports) throw new AgentError("unsupported","This CCC server cannot hand over the input of a task.");
        const details: TerminalRequest = {provider,task,requestId,origin:originOf(caller,request),...(work ? {work,task:message} : {}),...(parent ? {parent} : {}),...(place ? {environment:place} : {})};
        const meaning = meant(request);
        const opened = Promise.resolve().then(() => host.terminal!(details)).finally(() => opening.delete(requestId));
        opening.set(requestId,{...(parent ? {parent} : {}),...(work ? {fields:work.fields ?? []} : {}),...(kept === undefined ? {} : {kept}),meaning,task:opened});
        return opened;
    }
    // Its end was asked for, but not seen.
    for (const s of sessions) if (s.assigned?.cancelled) dismiss(s);
    if (host.resume) for (const s of sessions.filter(item => item.job)) {
        if (s.phase === "running" || s.phase === "cancelling") {
            jobs.push({id:s.id,cancel:host.resume(s.id,s.provider,finisher(s))});
            // The cancellation was requested, but its outcome was not seen.
            if (s.phase === "cancelling") jobs.at(-1)!.cancel();
        // Only the text was not stored. The outcome is already known.
        } else {
            reading.add(s.id);
            host.resume(s.id,s.provider,(ok,result) => {
                reading.delete(s.id);
                let own: string | undefined;
                if (!ok && s.reads && s.phase === "completed") try { own = host.reports?.read(s.id)?.answer; } catch { /* It cannot be read any more. */ }
                if (own !== undefined) settleResult(s,true,own); else settleResult(s,ok,ok === undefined ? "The result text is no longer available." : result);
                // Its end was not seen, but the confirmed answer tells it.
                if (ok && s.phase === "unknown") { s.phase = "completed"; host.changed?.(); }
                host.fact?.({kind:"session",id:s.id});
            });
        }
    }
    /** Also narrows everything below, so taking a permission back leaves no way around it. Never widens a child.
     *  Nor does it give a session more than its own parent has. True if it was reduced for that reason.
     *  If it cannot be stored, only what it takes back applies. */
    function permit(id: string, create: CreatePermission) {
        const session = lookup(undefined, id), above = find(session.parent), before = permission(session);
        const wanted = {...create,depth:Math.min(create.depth,maximumDepth),children:Math.min(create.children,maximumChildren)};
        const allowed = above ? within(wanted,permission(above)) : wanted;
        const narrow = (parent: Session) => { for (const child of sessions.filter(s => s.parent === parent.id)) { child.create = within(permission(child),permission(parent)); narrow(child); } };
        session.create = allowed;
        narrow(session);
        if (changed(id)) return !covered(wanted,allowed);
        session.create = common(before,allowed);
        narrow(session);
        const widened = !covered(allowed,before), narrowed = !covered(before,allowed);
        if (widened && !narrowed) throw new AgentError("unavailable","CCC could not store this permission, so nothing was changed.");
        throw new AgentError("not-saved","What this takes back applies now, but CCC could not store that yet. "
            + "A crash before it can would bring the earlier permission back. Nothing more was allowed.");
    }
    return {
        /** Reported by the hooks of the CLI: the name of an event and of a notification, never a text. `byUser`: whether the user wrote this prompt.
         *  An agent of an earlier version does not tell that. Its questions then count as answered, but nothing counts as wanted by the user. */
        heard(caller: string, event: ActivityEvent, notification?: string, byUser?: boolean, tool?: ToolUse) {
            const s = lookup(caller,caller), before = s.activity?.state;
            if (s.job || !working(s)) return;
            delete s.starting;
            if (event === "UserPromptSubmit") {
                const own = byUser !== false && s.turn !== "given", at = host.now();
                s.wrote = own ? at : wroteAt(s);
                s.prompted = at;
                s.turn = own && byUser ? "user" : "other";
                // The user answered in the terminal, so nobody shows these questions any more.
                if (own) for (const n of notices) if (n.session === s.id && n.status === "new" && asks(n.kind)) n.status = "closed";
            }
            if (s.assigned) {
                // Without a report only `stopping` knows what a stop means.
                if (event === "Stop" && unreported(s)) return;
                if (event === "UserPromptSubmit") { settled(s); delete s.assigned.asking; released.delete(s.id); held.delete(s.id); }
                if (event === "Interrupt") { s.assigned.quiet = host.now(); release(s.id); } else delete s.assigned.quiet;
            }
            let state = follow(before,event,notification);
            if (state === "waiting") {
                const known = asked.get(s.id) ?? {since:before === "waiting" ? s.activity!.since : host.now(),tools:[]};
                asked.set(s.id,event === "PermissionRequest" && tool ? {...known,tools:[...known.tools.filter(t => t.key !== tool.key),tool].slice(-32)} : known);
            } else if (before === "waiting" && (event === "PostToolUse" || event === "PostToolUseFailure")) {
                const left = stillAsked(asked.get(s.id) ?? {since:s.activity!.since,tools:[]},tool,host.now());
                if (left) { asked.set(s.id,left); state = "waiting"; } else asked.delete(s.id);
            } else asked.delete(s.id);
            if (state && state !== before) s.activity = {state,since:host.now()};
            if (event === "StopFailure" && unreported(s)) question(s,"failed");
            tell(s);
        },
        /** The user has decided what its CLI asked about the use of a tool. `key`: which one, if the CLI says it.
         *  Without this it would seem to wait until that tool has ended. */
        answered(caller: string, key?: string) {
            const s = find(caller), open = asked.get(caller);
            if (!s || s.activity?.state !== "waiting") return;
            const left = open && askedAfter(open,key);
            if (left) return void asked.set(caller,left);
            asked.delete(caller);
            s.activity = {state:"working",since:host.now()};
            tell(s);
        },
        /** Whether it has its first prompt and still said nothing about it. */
        isStarting(id: string) { const s = find(id); return !!s?.starting && !s.activity && working(s); },
        /** Where its last turn stands. `prompted`: it had one. */
        turnOf(id: string) { const s = find(id); return {activity:s?.activity?.state,prompted:s?.prompted !== undefined,isStarting:s?.starting === true}; },
        /** A CLI that asks something before it begins, such as whether the folder is trusted, runs no hook until it has the answer. */
        held(id: string) {
            const s = find(id);
            if (!s?.starting || s.activity || !working(s)) return;
            s.activity = {state:"waiting",since:host.now()};
            tell(s);
        },
        /** Its CLI asks for messages for the first time. That is after the questions with which it began, although its first prompt is still to come. */
        listens(id: string) {
            const s = find(id);
            if (!s?.starting || s.activity?.state !== "waiting" || asked.has(id)) return;
            delete s.activity;
            tell(s);
        },
        /** The user sent something in its terminal. The CLI takes it only once nothing waits there any more. */
        typed: release,
        /** The agent of a task stops. Returns what it has to do before that. `busy`: something of it still runs in the background and may wake it.
         *  `wait`: the user has to answer a question first. It asks again with that as `waiting`, until there is an answer or nothing to wait for. */
        stopping(caller: string, busy: boolean, waiting: string | undefined, fits: (messages: Delivered[], provider: Provider) => boolean): {reason?: string; wait?: string; messages?: Delivered[]; left?: number} {
            const s = lookup(caller,caller), task = s.assigned, nothing = {};
            if (!task || !working(s)) return nothing;
            const questionOpen = (n: Notice) => n.session === s.id && isAwaited(n) && !n.own && n.id !== task.question;
            const stillOpen = (id: string) => {
                const known = notices.find(n => n.id === id);
                return known ? questionOpen(known) : task.asking === id && host.now() - began < restoredWithin;
            };
            const answers = () => {
                const given = messages.take(caller,true,list => fits(list,s.provider)), first = messages.waiting(caller)[0]?.id;
                // The next one is too long for this way. The agent can read it with its tool.
                if (!given.length && (first === undefined || unfit.get(s.id) === first)) return undefined;
                if (!given.length) unfit.set(s.id,first!);
                held.delete(s.id);
                s.activity = {state:"working",since:host.now()};
                tell(s);
                return {messages:given,left:messages.waiting(caller).length - given.length};
            };
            if (waiting !== undefined) {
                if (!unreported(s) || released.has(s.id)) return nothing;
                const given = answers();
                if (given) return given;
                if (stillOpen(waiting)) { held.add(s.id); return {wait:waiting}; }
                held.delete(s.id);
                // It was put aside without an answer. The user hears of the task again if nothing else happens.
                task.quiet = host.now();
                host.changed?.();
                return nothing;
            }
            released.delete(s.id);
            held.delete(s.id);
            if (task.reported !== undefined) {
                // The user who went on in it keeps it.
                if (wroteAt(s) <= task.reported) dismiss(s);
                return nothing;
            }
            if (task.cancelled) return nothing;
            const given = answers();
            if (given) return given;
            const open = notices.find(questionOpen)?.id ?? (task.asking && stillOpen(task.asking) ? task.asking : undefined);
            if (open) {
                s.activity = {state:"ready",since:host.now()};
                tell(s);
                held.add(s.id);
                return {wait:open};
            }
            if (!task.asked) {
                task.asked = true;
                host.changed?.();
                return {reason:reminder};
            }
            s.activity = {state:"ready",since:host.now()};
            if (busy) { task.quiet = host.now(); host.changed?.(); } else question(s,"silent");
            tell(s);
            return nothing;
        },
        /** Asks the user about tasks that say nothing. Called again and again. */
        look() {
            const failures: unknown[] = [];
            for (const s of sessions) {
                if (s.assigned?.cancelled && host.now() - (dismissed.get(s.id) ?? 0) >= stopsAgain) dismiss(s);
                const due = s.assigned && working(s) && !s.unconfirmed ? overdue(s.assigned,s.prompted !== undefined || s.activity !== undefined,host.now()) : undefined;
                if (due) try { question(s,due); } catch (error) { failures.push(error); } // the others are asked about all the same
            }
            if (failures.length) throw failures[0];
        },
        /** What an agent has to report. Undefined: nothing. */
        expected(caller: string): Field[] | undefined {
            const s = find(caller);
            return s && unreported(s) ? s.assigned!.fields.map(field => ({...field})) : undefined;
        },
        /** The input of its task, if that is more than its first message says. */
        input(caller: string) { return host.reports?.given(lookup(caller,caller).id); },
        /** Its report did not fit. The CLI told the agent why. */
        misreported(caller: string) {
            const s = find(caller);
            if (!s || !unreported(s)) return;
            const wrong = s.assigned!.wrong = (s.assigned!.wrong ?? 0) + 1;
            if (wrong % mostWrong === 0) question(s,"wrong"); else host.changed?.();
        },
        /** The user says what the agent could not find out. Only that is replaced, so a repetition changes nothing. */
        decide(id: string, field: string, value: boolean) {
            const report = lookup(undefined,id).assigned && host.reports?.read(id);
            if (!report) throw new AgentError("unavailable","The result of this task is no longer kept.");
            if (report.fields[field] === notKnown) host.reports!.keep(id,{...report,fields:{...report.fields,[field]:value}});
        },
        /** The agent says that its task is done. The caller checked the fields. */
        finish(caller: string, answer: string, fields: Record<string,FieldValue>) {
            const s = lookup(caller,caller);
            if (!unreported(s) || !host.reports) throw new AgentError("invalid","This session has no task that waits for a result.");
            host.reports.keep(s.id,{answer:answer.slice(-maximumAnswer),fields});
            s.assigned!.reported = host.now();
            settled(s);
            // After a crash before this is stored the agent hears no answer and reports again.
            if (!changed(s.id)) { delete s.assigned!.reported; throw new AgentError("unavailable","CCC could not store your result. Call this tool again."); }
            tell(s);
        },
        /** The user looked at the session, so its result is no longer news. */
        seen(id: string) {
            const s = lookup(undefined,id);
            if (s.activity?.state !== "ready") return;
            s.activity = {state:"idle",since:host.now()};
            host.changed?.();
            tell(s);
        },
        saved: (): SavedSession[] => sessions.map(({result: _result,answered: _answered,cut: _cut,subagents: _subagents,unconfirmed: _unconfirmed,...s}) => ({...s,peers:s.peers.slice()})),
        savedMessages: messages.saved,
        attention(caller: string, kind: "input" | "conflict" | "limit", text: string, choices?: Notice["choices"]) {
            const s = lookup(caller, caller);
            if (!working(s) || !text.trim() || text.length > (choices ? 2200 : 1000)) throw new AgentError("invalid","Ask one short question while the session is open.");
            const pending = notices.filter(n => n.session === caller && n.status === "new");
            const previous = pending.find(n => n.kind === kind && n.text === text);
            // Typing in the session answered it. After that the same words are a new question, also one that an earlier server knew.
            const again = previous !== undefined && !isAwaited(previous);
            if (previous && !again) return previous.id;
            const open = pending.filter(isAwaited).length;
            if (open >= 8) throw new AgentError("limit","The user has not answered your earlier questions yet.");
            const id = record(s, kind, text, choices?.length ? {choices} : {});
            if (previous) previous.status = "read";
            if (s.assigned) s.assigned.asking = id;
            tell(s);
            return id;
        },
        /** `listener` stores a notice before the agent gets its reply and before the end of a job is saved. Returns the removal. */
        watch(listener: (notice: Notice) => void) {
            told = listener;
            return () => { if (told === listener) told = undefined; };
        },
        /** Pairs of sessions that wrote to each other. IDs only, without the user and without CCC's own notices. */
        exchanges() {
            const pairs = new Map<string, {from: string; to: string}>();
            for (const m of messages.all()) if (m.from !== operator && !isEnd(m.id)) {
                const [from, to] = [m.from, m.to].sort();
                pairs.set(from + to, {from, to});
            }
            return [...pairs.values()];
        },
        notifications() {
            return notices.map(n => ({ ...n }));
        },
        /** Open questions that an earlier server knew. Sessions that ended meanwhile are left out. */
        restore(earlier: Pick<Notice, "id" | "session" | "kind" | "text" | "at">[]) {
            for (const {id,session,kind,text,at} of earlier) {
                const s = find(session);
                if (!s || !working(s) || notices.some(n => n.id === id)) continue;
                notices.push({id,session,provider:s.provider,kind,text,at,status:"new"});
                tell(s);
            }
        },
        /** `picked` runs just before the reply counts as received. If it throws, the reply stays queued. */
        respond(id: string, reply?: string, picked?: () => void) {
            const notice = notices.find(n => n.id === id), answer = answerOf(id), before = messages.find(answer)?.state;
            // A reply that did not arrive, or perhaps did not, can be given again.
            const again = reply !== undefined && notice?.status === "queued" && (before === "undeliverable" || before === "unconfirmed");
            if (!notice || notice.status !== "new" && !again) throw new AgentError("conflict","Notification already handled or missing");
            if (reply !== undefined) {
                if (!asks(notice.kind)) throw new AgentError("invalid","No open question");
                if (notice.own || released.has(notice.session)) throw new AgentError("ended","This question can only be answered in the terminal of the session now.");
                const message = send(undefined, notice.session, reply, answer, true);
                notice.status = "queued";
                if (picked) messages.onPicked(message, picked);
            } else notice.status = "read";
            const asking = find(notice.session);
            if (asking) tell(asking);
            return { status: notice.status };
        },
        /** `parent` records who created the terminal. It grants nothing to sessions outside this project. */
        open(provider: string, parent?: string, environment?: string, request?: string, place?: Place, beginning?: Beginning) {
            const session = create(provider, "open", parent, environment, beginning), pending = request ? opening.get(request) : undefined;
            if (place) session.place = place;
            if (pending?.kept !== undefined) try { host.reports!.give(session.id,pending.kept); }
            catch (error) {
                // The agent would start without knowing what to do.
                sessions.splice(sessions.indexOf(session),1);
                throw error;
            }
            if (pending) {
                pending.session = session.id;
                session.request = {id:request!,meaning:pending.meaning};
                if (pending.fields) session.assigned = {fields:pending.fields,at:host.now()};
            }
            changed(session.id);
            return session.id;
        },
        /** Where a session works or worked. Undefined if that is not known here. */
        place(id: string): Place & {environment?: string} | undefined {
            const s = find(id);
            return s?.place && {...s.place,...(s.environment ? {environment:s.environment} : {})};
        },
        /** A job learns its place while it starts. */
        placed(id: string, place: Place) { lookup(undefined, id).place = place; host.changed?.(); },
        /** Nobody can tell yet whether its terminal opened. `confirm` or `close` follows. It may run already, so its key and its messages work. */
        doubt(id: string) {
            lookup(undefined, id).unconfirmed = true;
            host.fact?.({kind:"session",id});
        },
        confirm(id: string) {
            const session = find(id);
            if (!session?.unconfirmed) return;
            delete session.unconfirmed;
            host.fact?.({kind:"session",id});
        },
        /** `never`: it did not open. `unknown`: CCC lost sight of it, perhaps before it opened. */
        close(id: string, end: "closed" | "never" | "unknown" = "closed") {
            const session = lookup(undefined, id);
            // A job ends by its own report. Here it can only turn out that it never started.
            if (end === "never" ? !active(session) : session.phase !== "open") return;
            const job = jobs.findIndex(item => item.id === id);
            if (job >= 0) jobs.splice(job, 1);
            const task = session.assigned;
            if (task && task.reported === undefined) session.phase = task.cancelled ? "cancelled" : end === "unknown" ? "unknown" : "failed";
            else session.phase = end === "unknown" && !task ? "unknown" : "completed";
            delete session.unconfirmed;
            leave(session);
            // Whoever asked for it hears that from the failed request, and repeating the request tries again.
            if (end === "never") {
                sessions.splice(sessions.indexOf(session), 1);
                if (task) host.reports?.drop(id);
            }
            else announce(session, end === "closed" ? "Child " + id + " closed its terminal."
                : "CCC lost track of child " + id + ". It may have ended or never started. Check for changes before you repeat its task.");
            changed(id);
        },
        /** Another session goes on with the conversation of this one. What that started belongs to it from now on, and it hears of the answers that this one never read. */
        carry(from: string, to: string) {
            const next = find(to);
            if (!next || from === to) return;
            const moved = sessions.filter(s => s.parent === from && s.job);
            for (const child of moved) child.parent = to;
            const open = moved.filter(child => child.reads && !child.heard && !active(child));
            for (const child of open) { messages.drop(endOf(child.id)); announce(child,endWords(child,atWork(to))); }
            if (moved.length) changed(to);
            tell(next);
        },
        /** The terminal owner showed that its process is gone. Kept, because the owner forgets the session some time later. */
        over(id: string) {
            const session = find(id);
            if (!session || session.over) return;
            session.over = true;
            changed(id);
        },
        /** The user removed its session. A session that no agent runs in is not known here. */
        remove(id: string) {
            const session = find(id);
            if (!session) return;
            session.removed = true;
            if (session.assigned || session.reads) host.reports?.drop(id);
            changed(id);
        },
        /** A new link that cannot be stored is refused. A removed one is gone at once, and `not-saved` says that a crash could bring it back. */
        link(id: string, other: string, enabled: boolean) {
            const a = lookup(undefined, id);
            if (!find(other)) return linkOutside(a,other,enabled);
            const b = lookup(undefined, other);
            if (a === b) throw new AgentError("invalid","Select two different sessions.");
            if (enabled && ![a,b].every(s => receives(s))) throw new AgentError("no-channel","One of these CLIs has no way to receive messages.");
            if (enabled && ![a,b].every(working)) throw new AgentError("ended","Select two open sessions.");
            const child = a.parent === b.id ? a : b.parent === a.id ? b : undefined;
            const before = [a,b].map(s => ({session:s,peers:s.peers,unlinked:s.unlinked}));
            if (child) { if (enabled) delete child.unlinked; else child.unlinked = true; }
            else for (const [source, target] of [[a,b],[b,a]]) {
                source.peers = source.peers.filter(peer => peer !== target.id);
                if (enabled) source.peers.push(target.id);
            }
            // What has not been read yet falls under the withdrawn permission as well.
            if (!enabled) messages.give("unlinked",m => (m.from === id && m.to === other) || (m.from === other && m.to === id));
            if (changed(id)) return;
            if (!enabled) throw notRemoved();
            for (const {session,peers,unlinked} of before) {
                session.peers = peers;
                if (unlinked) session.unlinked = true;
            }
            throw notMade();
        },
        /** For the coordinators of the other projects only. */
        gate,
        /** After a crash one project can know that a link is gone while the other one does not. Safe to repeat. */
        reconcile() {
            for (const s of sessions) for (const peer of s.peers) {
                const far = find(peer) ? undefined : outside.find(peer);
                // What an ended session had sent still arrives.
                if (far && !far.session.peers.includes(s.id)) part(s,peer,working(far.session));
            }
        },
        /** Sessions of other projects that this one can exchange messages with. */
        outside(id: string) {
            const s = lookup(undefined,id);
            return s.peers.flatMap(peer => {
                const far = !find(peer) && outside.joined(s,peer) ? outside.find(peer) : undefined;
                return far ? [{id:peer,project:far.name(),provider:far.session.provider,phase:far.session.phase,mode:far.session.job ? "job" as const : "terminal" as const,
                    receives:receives(far.session),messages:true}] : [];
            });
        },
        permit,
        /** The user lets it work in one more environment. What else it may do stays. */
        letLeaveTo(id: string, environment: string) { const own = permission(lookup(undefined,id)); if (!own.environments.includes(environment)) permit(id,{...own,environments:[...own.environments,environment]}); },
        list(caller?: string) {
            messages.expire();
            return sessions.filter(s => visible(caller, s, sessions)).map(s => ({
                id: s.id, parent: s.parent, provider: s.provider, phase: s.phase,
                peers: !caller || caller === s.id ? s.peers.slice() : undefined, queued: messages.waiting(s.id).length, retrieved: s.retrieved,
                mode: s.job ? "job" as const : "terminal" as const, receives: receives(s),
                create: !caller || caller === s.id ? permission(s) : undefined,
                messages: caller && caller !== s.id ? linked(find(caller)!,s) : undefined,
                ...(s.environment ? {environment: s.environment} : {}),
                ...(s.unlinked ? {unlinked: true} : {}),
                ...(!caller && s.assigned ? {assigned: true} : {}),
                ...(s.reads ? {reads: true as const} : {}),
                ...(s.unconfirmed ? {unconfirmed: true} : {}),
                ...(!caller && s.origin ? {origin: s.origin} : {}),
                ...(!caller && s.forkOf ? {forkOf: s.forkOf} : {}),
                ...(s.lost ? {lost: s.lost} : {}),
                ...(!caller && s.removed ? {removed: true} : {}),
                ...(!caller && s.over ? {over: true} : {}),
                ...(!caller && activityOf(s) ? {activity: activityOf(s)} : {}),
                ...(!caller && s.subagents ? {subagents: s.subagents.map(helper => ({...helper}))} : {}),
            }));
        },
        /** When the user last gave this session a prompt. */
        prompted:(id: string) => find(id)?.prompted,
        /** When the user wrote in it last. Undefined: never, as far as anybody knows. */
        wrote:(id: string) => wroteAt(find(id)) || undefined,
        /** Whether messages can go between two sessions right now. */
        connected(id: string, other: string) {
            const a = find(id), b = find(other) ?? outside.find(other)?.session;
            return !!a && !!b && [a,b].every(s => working(s) && receives(s)) && (find(other) ? linked(a,find(other)!) : outside.joined(a,other));
        },
        async delegate(caller: string, request: ChildRequest) { return (request.mode === "terminal" ? terminal : job)(caller,caller,request,await where(caller,request)); },
        /** The user creates a child for any session, also for one that cannot do it itself, or work without a parent. */
        async adopt(parent: string | undefined, request: ChildRequest) { return (request.mode === "terminal" ? terminal : job)(undefined,parent,request,await where(parent,request)); },
        /** Work of CCC itself. It runs in an ordinary terminal and reports its result. A CLI without tools of CCC runs it as a job, which reports nothing but its answer. */
        async begin(request: ChildRequest & {work: WorkPlace}) {
            if (takesTasks(request.provider)) return terminal(undefined,undefined,request,request.environment);
            if (request.work.skill || request.work.continues) throw new AgentError("unsupported","This CLI gets no skills from CCC and names no conversation. Use Claude or Codex.");
            if (request.work.fields?.length) throw new AgentError("unsupported","This CLI cannot report values. Use Claude or Codex.");
            return job(undefined,undefined,request,request.environment);
        },
        /** Not for the work of an automation. */
        mayAutomate(id: string) { const s = lookup(id,id); return !s.assigned || s.origin === "user"; },
        /** Whether the user lets this session work in another environment than its own. */
        mayLeaveTo: (id: string, environment: string) => { const s = find(id); return s !== undefined && permission(s).environments.includes(environment); },
        /** Whether a session works in a container and the user has not let it leave that. What it reports, also about the user, then proves nothing outside. */
        confined: (id: string) => { const s = find(id); return !s || s.environment !== "local" && !permission(s).environments.includes("local"); },
        /** The present turn began with words of the user, as its CLI reports it. */
        askedByUser: (id: string) => find(id)?.turn === "user",
        /** The session that a request with this ID started. */
        requested: (request: string) => sessions.find(s => s.request?.id === request)?.id,
        /** Only a confirmed final answer is an `answer`. It is missing if its text is no longer kept. */
        outcome(id: string): {state: "running" | "completed" | "failed" | "cancelled" | "unknown"; answer?: string; fields?: Record<string,FieldValue>; reason?: string; waiting?: boolean} {
            const s = lookup(undefined, id), {job,phase,result,answered,assigned} = s;
            if (assigned) {
                if (assigned.reported !== undefined) {
                    let report: Report | undefined;
                    try { report = host.reports?.read(id); } catch { /* The work is done, only its text is gone. */ }
                    return {state:"completed",...report};
                }
                if (active(s)) return {state:"running",...(activityOf(s)?.state === "waiting" ? {waiting:true} : {})};
                return {state:phase as "failed" | "cancelled" | "unknown",...(phase === "failed" ? {reason:"결과를 알리지 않고 세션이 끝났습니다."} : {})};
            }
            if (!job) throw new AgentError("invalid","This session is not a job and has no final answer.");
            if (phase === "open" || active({phase}) || phase === "completed" && reading.has(id)) return {state:"running"};
            if (phase === "completed") return {state:phase,...(answered ? {answer:result} : {})};
            return {state:phase as "failed" | "cancelled" | "unknown",...(result && !answered ? {reason:result} : {})};
        },
        /** Reported by the CLI's own hooks. An end without a known start is still a fact. Without a type as well, it was no helper:
         *  Claude reports such ends of requests that it makes for itself, for example to shorten the conversation. */
        subagent(caller: string, id: string, type: string, state: Subagent["state"]) {
            const s = lookup(caller, caller), list = s.subagents ??= [];
            const known = list.find(helper => helper.id === id);
            if (known) known.state = state; else if (type || state !== "ended") list.push({id, type, state});
            const ended = list.filter(helper => helper.state === "ended"), oldest = [...ended, ...list.filter(helper => helper.state !== "ended")];
            const surplus = new Set(oldest.slice(0, Math.max(0, ended.length - 10, list.length - 64)));
            s.subagents = list.filter(helper => !surplus.has(helper));
            const open = asked.get(caller), left = open && state === "ended" ? askedWithout(open,id) : open;
            if (left) asked.set(caller,left);
            else if (open) { asked.delete(caller); if (s.activity?.state === "waiting") s.activity = {state:"working",since:host.now()}; }
            host.fact?.({kind:"session",id:s.id});
        },
        /** The user's main agent gives a session more work. */
        instruct: (id: string, text: string, messageId: string) => send(undefined,id,text,messageId,false,mainAgent).state,
        /** CCC reports to the main session of a project. */
        tell: (id: string, text: string, messageId: string) => send(undefined,id,text,messageId,false,reporter).state,
        /** How far a message to a session of this project got. Undefined: it is not known here any more. */
        reached: (message: string) => messages.find(message)?.state,
        /** Who wrote the messages that wait there, the oldest first. */
        waiting: (id: string) => messages.waiting(id).map(({id,from}) => ({id,from})),
        send: (caller: string | undefined, id: string, text: string, messageId?: string) => {
            if (messageId && isReserved(messageId))
                throw new AgentError("invalid","Message IDs that start with ended: or answer: belong to CCC. Use another one.");
            const {id:message,state,reason} = send(caller,id,text,messageId);
            return {id:message,state,...(reason ? {reason} : {})};
        },
        preview(id: string) {
            lookup(undefined, id);
            return messages.waiting(id).map(({id:message,from,text}) => ({id:message,from,text:text!}));
        },
        /** `confirm`: the runtime will name what it really took, see `received`. `fits` bounds one delivery, `left` counts what stays behind. */
        /** `later`: the ends of questions to other AIs stay, because they get a turn of their own. */
        inbox(id: string, confirm = false, fits: (messages: Delivered[], provider: Provider) => boolean = () => true, later = false) {
            const {provider} = lookup(undefined, id), isLater = (message: string) => later && questionOf(message) !== undefined;
            const given = messages.take(id,confirm,list => fits(list,provider),isLater);
            return {messages:given,provider,left:messages.waiting(id).filter(m => !isLater(m.id)).length - (confirm ? given.length : 0)};
        },
        /** The end of a question to another AI is heard only once somebody has read its answer, see `knows`. A turn can break off before that. */
        received(id: string, ids: string[]) {
            lookup(undefined, id);
            messages.received(id,ids.filter(message => {
                const child = questionOf(message);
                if (!child || child.heard) return true;
                const times = (handedEnds.get(child.id) ?? 0) + 1;
                handedEnds.set(child.id,times);
                return times >= mostHanded;
            }));
        },
        report(caller: string, id: string, outcome: "processed" | "failed") { const m = messages.report(caller,id,outcome); return {id:m.id,state:m.state}; },
        /** Without a caller: every message to the sessions of the project. With one also what it sent to other projects. Texts only as long as this server knows them. */
        messages(caller?: string) {
            messages.expire();
            if (!caller) return messages.all();
            const sent = outside.sentBy(caller), own = messages.all().filter(m => m.from === caller || m.to === caller);
            return sent.length ? [...own,...sent].sort((a,b) => a.at - b.at) : own;
        },
        /** How far the answer to a question got. Undefined if it is not known here. */
        delivery: (question: string) => messages.find(answerOf(question))?.state,
        expire: messages.expire,
        /** `reading`: it ended before this server began, and its text is still on its way. */
        result(caller: string | undefined, id: string) {
            const s = lookup(caller, id);
            if (caller && caller !== s.parent && caller !== id) throw new AgentError("not-owner","Only the parent can retrieve results.");
            return {id, provider: s.provider, phase: s.phase, result: s.result, ...(s.cut ? {note: "It was longer. CCC left out its middle, where [...] stands."} : {}), ...(reading.has(id) ? {reading: true as const} : {})};
        },
        /** Whether an idle session has reason to go on for the ends of its jobs: all have ended, or the first end has waited long enough for the others. */
        rests(id: string, patience: number) {
            const works = new Set(jobs.map(j => find(j.id)).filter(s => s?.parent === id).map(s => s!.question));
            // One question does not wait for the answers to another one.
            return jobEnds(id).some(m => !works.has(find(m.from)!.question) || host.now() - m.at >= patience);
        },
        /** Whether a session waits for its jobs, or has just heard of an end. It goes on after that. */
        awaits: (id: string) => atWork(id) > 0 || jobEnds(id).some(m => host.now() - m.at < 5 * 60_000),
        /** The session that started a job has its result. Its end is no news there any more. */
        knows(caller: string, id: string) {
            const s = find(id);
            if (s?.parent !== caller || active(s) || reading.has(id)) return;
            if (s.reads && !s.heard) { s.heard = true; host.changed?.(); }
            messages.needless(caller,endOf(id));
        },
        cancel(caller: string | undefined, id: string) {
            const child = lookup(caller, id);
            if (child.assigned && !caller) {
                // The end that was asked for before may have failed.
                if (child.assigned.cancelled) return dismiss(child);
                if (!unreported(child)) return;
                child.assigned.cancelled = true;
                settled(child);
                changed(id);
                return dismiss(child);
            }
            const running = jobs.find(j => j.id === id);
            if (!running || (caller && caller !== child.parent)) throw new AgentError("not-owner","No running job of this session has this ID.");
            child.phase = "cancelling";
            if (caller) dropped.add(id);
            running.cancel();
            changed(id);
        },
    };
}
export type Registry = ReturnType<typeof createRegistry>;
