import type { Ask } from "../../agent/application/index.js";
import { mainAgent, operator, talkRuntimes } from "../../agent/domain/index.js";
import { forUserOnly, meaningOf, standingOf, startup, type Seen, type Standing } from "../../board/domain/index.js";
import { CccError } from "../../failure/domain/index.js";
import type { PlacedFolder } from "../../project/domain/index.js";
import { withFiles, type KeptPlace, type KeptTalk } from "../../talk/domain/index.js";
import { automaticTurns, briefing, contradicted, inWords, limits, mainTitle, pageOf, quietMs, wordsOf, type Note, type State, type Thread, type ThreadState, type Words } from "../domain/index.js";

export class ThreadError extends CccError {
    constructor(code: "not-permitted" | "invalid" | "not-found" | "limit" | "conflict" | "unsupported" | "conversation-open", message: string) { super(code,message); this.name = "ThreadError"; }
}
/** What this needs to know about a session of the list. */
export interface ListedSession {
    /** Missing: the one that was asked about. */
    project?: string;
    id: string; title: string; label?: string; source: string; state: string; mode?: string; exitCode?: number; origin?: string; completed?: boolean; closed?: number; createdAt?: number; restored?: string;
    activity?: {state: string; since: number}; subagents?: {state: string}[];
    refs: {runtime: string; environment?: string; profile?: string; cwdRef?: string; folder?: string; checkouts?: string[]};
}
/** `checkout` is missing while its folder is not connected. `folder`: it is not the main one of the project. */
export interface PastTalk { id: string; at: number; title?: string; runtime: string; environment: "local" | "docker"; profile: string; checkout?: string; project?: string; folder?: PlacedFolder; app?: true; open?: true; archived?: true }
interface Reached {
    prompted(id: string): number | undefined;
    askedByUser(id: string): boolean;
    mayLeaveTo(id: string, environment: string): boolean;
    instruct(id: string, text: string, message: string): unknown;
    tell(id: string, text: string, message: string): unknown;
    notifications(): {session: string; status: string; kind: string; text: string}[];
}
interface Ports {
    /** A project here is the one that the user sees. Its sessions can belong to one that was made for another working tree. */
    store(project: string): {read(): State; update<R>(change: (state: State) => R): R};
    list(project: string): Promise<ListedSession[]>;
    past(project: string): Promise<{talks: PastTalk[]; incomplete: boolean}>;
    /** The conversation that each session showed last. */
    conversations(sessions: string[]): Map<string,string>;
    kept: {read(place: KeptPlace, id: string): Promise<KeptTalk | undefined>};
    work(project: string, sessions: ListedSession[]): Promise<Seen[]>;
    registry(project: string): Reached | undefined;
    /** What the CLI of a session wants to know from the user now. */
    asks(project: string, session: string): Ask[];
    /** Opens a session with a new task, and one that goes on with an earlier conversation. */
    begin(request: {project: string; title: string; text: string; tool: "claude" | "codex"; requestId: string}): Promise<string>;
    resume(project: string, from: {session?: ListedSession; talk?: PastTalk}, requestId: string): Promise<string>;
    /** Puts the files that a text names where its thread can read them, and gives the text with the paths there. Without `from`: a new thread. */
    hand(project: string, from: {session?: ListedSession; talk?: PastTalk} | undefined, text: string): Promise<string>;
    /** Files that a session showed the user since then, as CCC keeps them. */
    shown(project: string, session: string, since: number): string[];
    /** The same for a tool that takes words from outside only as a run of its own, which ends with the answer. */
    ask(project: string, from: {session?: ListedSession; talk?: PastTalk}, text: string, requestId: string): Promise<string>;
    /** Ends the program of an idle session. False if a window holds it. Its conversation stays. */
    rest(project: string, session: string): Promise<boolean>;
    later(ms: number, run: () => void): void;
    changed(project: string): void;
    now(): number;
    /** For an agent, to the minute. */
    time(at: number): string;
    id(): string;
    report(error: unknown): void;
}

/** A thread that ended its turn without a word about its task is asked about after this time. */
const quiet = 60_000;
/** News of several threads that come close together wake the main session once. */
const together = 3000;
/** One message wakes a session this often. If its hook does not take the message, more turns would not help. */
const tries = 2;
const inbox = new Set(["input","conflict","limit"]);
const isTalk = (runtime: string) => (talkRuntimes as readonly string[]).includes(runtime);
/** One question to a tool that ends with its answer. */
const isRun = (s: ListedSession) => s.mode === "pipe" && s.refs.runtime === "antigravity";
const takesMessages = (tool: string) => tool === "claude" || tool === "codex";
const runs = (s: ListedSession) => s.state === "running" || s.state === "unknown";
/** Without the name and the number of the tool. */
const nameOf = ({title,label}: ListedSession) => label !== undefined && title.endsWith(" · " + label) ? title.slice(0,-label.length - 3) : title;

interface Found extends Thread { keys: string[]; from: {session?: ListedSession; talk?: PastTalk}; standing?: Standing; activity?: ListedSession["activity"] }
/** `talk`: no session shows the main conversation any more, but it goes on from its record. */
interface Look { main?: {tool: string} & ({session: ListedSession; talk?: undefined; runs: boolean} | {session?: undefined; talk: PastTalk; runs: false}); threads: Found[]; incomplete: boolean }

export function createThreads(ports: Ports) {
    const {now,report} = ports, words = new Map<string,{at: number; words: Words}>(), looking = new Map<string,{again: boolean}>(), filling = new Set<string>();
    const woken = new Map<string,{message: string; times: number}>();
    const store = (project: string) => ports.store(project);
    const noteOf = (state: State, keys: string[]) => state.notes.find(n => keys.includes(n.key));
    function note(state: State, keys: string[]): Note {
        const known = noteOf(state,keys);
        // The conversation outlives its sessions.
        if (known) { known.key = keys[0]; return known; }
        const made: Note = {key:keys[0]};
        state.notes.push(made);
        return made;
    }
    /** The session that goes on as the main one: the same, or the newest that shows its conversation or was opened for it after a restart. */
    function mainOf(state: State, sessions: ListedSession[], talks: Map<string,string>) {
        const own = state.main;
        if (!own) return undefined;
        const conversation = talks.get(own.session) ?? own.conversation;
        const all = sessions.filter(s => s.id === own.session || s.restored === own.session || conversation !== undefined && talks.get(s.id) === conversation);
        return all.sort((a,b) => Number(runs(b)) - Number(runs(a)) || (b.createdAt ?? 0) - (a.createdAt ?? 0))[0] as ListedSession | undefined;
    }
    /** All threads as they are now, the newest first. Nothing of it is stored. */
    async function look(project: string): Promise<Look> {
        // In this order: a conversation that is opened meanwhile is in both, and never in neither.
        const past = await ports.past(project), all = await ports.list(project), talks = ports.conversations(all.map(s => s.id)), open = new Set(talks.values());
        // While a session starts, its claim is listed before its terminal is, like one of another program. But CCC knows its conversation.
        const listed = all.filter(s => (s.source === "ccc" || talks.has(s.id)) && isTalk(s.refs.runtime) && s.origin !== "agent");
        const sessions = listed.filter(s => s.mode !== "pipe" || isRun(s) && talks.has(s.id));
        let state = store(project).read();
        const main = mainOf(state,sessions,talks), conversation = main && talks.get(main.id);
        if (main && state.main && (main.id !== state.main.session || conversation !== undefined && conversation !== state.main.conversation)) {
            store(project).update(s => { if (s.main) Object.assign(s.main,{session:main.id,...(conversation === undefined ? {} : {conversation})}); });
            state = store(project).read();
        }
        const mainTalk = conversation ?? state.main?.conversation, groups = new Map<string,ListedSession[]>();
        for (const s of sessions) {
            const key = talks.get(s.id) ?? s.id;
            if (s.id !== main?.id && key !== mainTalk) groups.set(key,[...groups.get(key) ?? [],s]);
        }
        const chosen = [...groups].flatMap(([key,all]) => {
            const best = all.sort((a,b) => Number(runs(b)) - Number(runs(a)) || (b.createdAt ?? 0) - (a.createdAt ?? 0))[0];
            // A main conversation that ended before anything was said, for example at the sign-in. There is nothing to go on with.
            const isEmpty = !runs(best) && nameOf(best) === mainTitle && !talks.has(best.id);
            return best.completed || isEmpty || best.closed !== undefined && !runs(best) ? [] : [{key,best,keys:[key,...all.map(s => s.id).filter(id => id !== key)]}];
        });
        const seen = await ports.work(project,chosen.map(c => c.best));
        const asked = [...new Set([project,...chosen.map(c => c.best.project ?? project)])].flatMap(p => ports.registry(p)?.notifications().filter(n => n.status === "new" && inbox.has(n.kind)) ?? []);
        const threads = chosen.map(({key,best:s,keys},i): Found => {
            const known = noteOf(state,keys), at = Math.max(s.createdAt ?? 0,s.activity?.since ?? 0,ports.registry(s.project ?? project)?.prompted(s.id) ?? 0);
            const standing = standingOf({project:s.project ?? project,session:s.id,...(known?.work?.session === s.id ? {at:known.work.at} : {})},seen[i],now());
            const activity = runs(s) ? s.activity?.state : undefined, isNew = known?.work?.session === s.id && !s.activity && now() - known.work.at < startup;
            const works = runs(s) && (isRun(s) || activity === "working" || isNew || s.subagents?.some(a => a.state === "running") === true);
            // A question of its agent stays one after the session ended. The answer opens it again.
            const waits = runs(s) && (activity === "waiting" || standing.state === "attention") || standing.state === "attention" && standing.why === "blocked";
            const done = known?.done && at <= known.done.at ? known.done.is : known?.byMain === true && standing.state === "done" || now() - at > quietMs;
            const stateNow: ThreadState = waits ? "waiting" : works ? "working" : done ? "done" : "resting";
            const text = waits ? asked.find(n => n.session === s.id)?.text ?? standing.text : standing.state === "done" ? standing.text : works ? standing.next : undefined;
            const said = words.get(key)?.words;
            return {id:key,title:nameOf(s),tool:s.refs.runtime,at,state:stateNow,session:s.id,runs:runs(s),keys,from:{session:s},standing,activity:s.activity,...(s.project === undefined ? {} : {project:s.project}),
                ...(known?.byMain ? {byMain:true} : {}),...(text ? {text} : {}),...(standing.steps ? {steps:standing.steps} : {}),...(said ? {words:said} : {}),...(isRun(s) && !runs(s) && s.exitCode ? {failed:true} : {})};
        });
        for (const talk of past.talks) {
            if (talk.archived || talk.id === mainTalk || open.has(talk.id)) continue;
            // A session that begins writes its file before it says which conversation it has.
            if (talk.title === undefined && now() - talk.at < startup) continue;
            const known = noteOf(state,[talk.id]), said = words.get(talk.id)?.words, {runtime,environment,profile,checkout} = talk;
            const done = known?.done && talk.at <= known.done.at ? known.done.is : now() - talk.at > quietMs;
            threads.push({id:talk.id,title:talk.title ?? "",tool:runtime,at:talk.at,state:done ? "done" : "resting",runs:false,keys:[talk.id],from:{talk},talk:{runtime,environment,profile,checkout},...(talk.project === undefined ? {} : {project:talk.project}),...(talk.folder ? {folder:talk.folder} : {}),
                ...(known?.byMain ? {byMain:true} : {}),...(talk.app ? {app:true} : {}),...(talk.open ? {open:true} : {}),...(said ? {words:said} : {})});
        }
        const kept = main ? undefined : past.talks.find(t => t.id === mainTalk && !t.archived);
        return {...(main ? {main:{session:main,tool:main.refs.runtime,runs:runs(main)}} : kept ? {main:{talk:kept,tool:kept.runtime,runs:false as const}} : {}),threads:threads.sort((a,b) => b.at - a.at),incomplete:past.incomplete};
    }
    const placeOf = ({session,talk}: Found["from"]): KeptPlace => talk ?? {runtime:session!.refs.runtime,environment:session!.refs.environment ?? "local",profile:session!.refs.profile ?? "default"};
    /** Another one after something was said, and after a run has ended, which has no later time of its own. */
    const stampOf = (t: Found) => t.at * 2 + Number(t.state === "working");
    /** Reads the last words of these conversations where they are not known yet. True if there was something new. */
    async function fill(threads: Found[]) {
        const missing = threads.filter(t => words.get(t.id)?.at !== stampOf(t)), queue = missing.values();
        await Promise.all(Array.from({length:4},async () => {
            for (const t of queue) try {
                const talk = await ports.kept.read(placeOf(t.from),t.id);
                words.set(t.id,{at:stampOf(t),words:talk ? wordsOf(talk.entries) : {}});
            } catch (error) { report(error); words.set(t.id,{at:stampOf(t),words:{}}); }
        }));
        for (const old of [...words.keys()].slice(0,-2000)) words.delete(old);
        for (const t of missing) { const known = words.get(t.id)?.words; if (known) t.words = known; }
        return missing.length > 0;
    }
    async function find(project: string, id: string) {
        const found = (await look(project)).threads.find(t => t.keys.includes(id));
        if (!found) throw new ThreadError("not-found","There is no such thread. Look with thread_list.");
        return found;
    }

    /** Tells the main session what became of the work that it gave away. */
    async function follow(project: string) {
        const state = store(project).read();
        if (!state.main || !state.notes.some(n => n.work)) return;
        const {main,threads} = await look(project), registry = ports.registry(project);
        if (!main?.session || !main.runs || !registry) return;
        for (const t of threads) {
            const work = noteOf(state,t.keys)?.work, {standing,activity} = t;
            if (!work || !standing || t.session === undefined || work.session !== t.session) continue;
            const run = t.from.session, isOver = run !== undefined && isRun(run) && !t.runs;
            const hasStopped = isOver || standing.state === "doing" && activity?.state === "ready" && activity.since > work.at && !ports.registry(t.project ?? project)?.askedByUser(t.session);
            if (hasStopped && !isOver && now() - activity!.since < quiet) { ports.later(quiet + 1000,() => notice(project)); continue; }
            const meaning = hasStopped ? "quiet|" + (isOver ? run.id : activity!.since) : meaningOf(standing);
            if (meaning === work.told) continue;
            const isNews = hasStopped || standing.state !== "doing" && !(standing.state === "attention" && forUserOnly.has(standing.why));
            if (isNews) {
                if (hasStopped) await fill([t]);
                const what = isOver ? t.failed ? "could not answer" : "answered" : hasStopped ? "ended its turn without a report on its task" : {done:"reported its task as done",attention:"needs the user" + (standing.why ? " (" + standing.why + ")" : ""),ended:"ended without a report",doing:""}[standing.state];
                const text = hasStopped ? t.words?.answer : standing.text;
                const files = ports.shown(t.project ?? project,t.session,work.at).slice(-limits.files);
                try {
                    registry.tell(main.session.id,await ports.hand(project,{session:main.session},withFiles("The thread " + JSON.stringify(t.title) + " (id " + t.id + ") " + what + (text ? ": " + JSON.stringify(text.slice(0,3000)) : ".")
                        + (standing.evidence?.length ? " Evidence: " + JSON.stringify(standing.evidence).slice(0,2000) : "")
                        + "\nTell the user in one or two sentences what this means for them, and go on with what they asked for if something is left to do."
                        + (files.length ? " The thread showed the files below. Show those that help the user here too, with file_show." : ""),files)),ports.id());
                } catch (error) { report(error); continue; } // its inbox is full, so the next look tries again
            }
            store(project).update(s => { const own = noteOf(s,t.keys)?.work; if (own && own.session === t.session) own.told = meaning; });
        }
    }
    /** One look at a time for each project. What changes meanwhile leads to another one. */
    function notice(project: string) {
        const running = looking.get(project);
        if (running) { running.again = true; return; }
        const own = {again:false};
        looking.set(project,own);
        ports.later(together,() => void follow(project).catch(report).finally(() => { looking.delete(project); if (own.again) notice(project); }));
    }
    const keysOf = (session: string) => { const talk = ports.conversations([session]).get(session); return talk === undefined ? [session] : [talk,session]; };
    const isMain = (project: string, session: string) => store(project).read().main?.session === session;
    /** The user wrote in the main session since its turns were filled up last. */
    function refill(project: string, state: State) {
        const {main,filled = 0} = state, registry = ports.registry(project);
        const at = main && registry?.askedByUser(main.session) ? registry.prompted(main.session) ?? 0 : 0;
        if (at <= filled) return state;
        return store(project).update(s => { s.turns = automaticTurns; s.filled = at; delete s.stopped; return {...s}; });
    }

    return {
        look,
        notice,
        isMain,
        /** Whether CCC may begin a turn of this idle session for the messages that wait there, the oldest first. Counts the turn. */
        wakes(project: string, session: string, waiting: {id: string; from: string}[]) {
            const first = waiting[0];
            if (!first) return false;
            const before = woken.get(session), times = before?.message === first.id ? before.times : 0;
            if (times >= tries) return false;
            let state = store(project).read();
            // The user answered a question or wrote to it. That is worth a turn wherever it is.
            const byUser = waiting.some(m => m.from === operator);
            if (state.main?.session === session) {
                state = refill(project,state);
                if (!byUser && (state.stopped || state.turns <= 0)) return false;
                store(project).update(s => { if (byUser) { s.turns = automaticTurns; delete s.stopped; } s.turns--; });
                ports.changed(project);
            } else if (!byUser && !waiting.some(m => m.from === mainAgent)) return false;
            woken.set(session,{message:first.id,times:times + 1});
            for (const old of [...woken.keys()].slice(0,-500)) woken.delete(old);
            return true;
        },
        /** For the next prompt of a session. */
        briefing(project: string, session: string, first: boolean) {
            const state = store(project).read(), keys = keysOf(session), main = isMain(project,session);
            // A project without a main session and without decisions works as before.
            if (!state.main && !state.decisions.length) return "";
            const heard = keys.map(k => state.heard[k]).find(h => h !== undefined), last = state.decisions.at(-1)?.id, text = briefing(state,{main,keys},first,heard);
            if (last !== undefined && last !== heard) store(project).update(s => {
                for (const k of keys) delete s.heard[k];
                s.heard[keys[0]] = last;
                const known = Object.keys(s.heard);
                for (const old of known.slice(0,-500)) delete s.heard[old];
            });
            return text;
        },
        /** For the page. The last words follow with the next reading. */
        async read(project: string) {
            const {main,threads,incomplete} = await look(project), state = refill(project,store(project).read()), newest = threads.slice(0,limits.index);
            if (!filling.has(project)) {
                filling.add(project);
                void fill(newest).then(isNew => { if (isNew) ports.changed(project); }).catch(report).finally(() => filling.delete(project));
            }
            const names = new Map(threads.flatMap(t => t.keys.map(k => [k,t.title] as const)));
            const asks = new Map(threads.flatMap(t => t.state === "waiting" && t.session !== undefined ? [[t.id,ports.asks(t.project ?? project,t.session)] as const] : []));
            return {main:main && {...(main.session ? {session:main.session.id} : {talk:{id:main.talk.id,runtime:main.talk.runtime,environment:main.talk.environment,profile:main.talk.profile,checkout:main.talk.checkout}}),tool:main.tool,runs:main.runs},had:state.main !== undefined,turns:state.turns,stopped:state.stopped === true,most:state.most,...(incomplete ? {incomplete:true} : {}),
                threads:threads.map(({keys:_keys,from:_from,standing,activity:_activity,...t}) => ({...t,...(standing?.why ? {why:standing.why} : {}),...(asks.get(t.id)?.length ? {asks:asks.get(t.id)} : {})})),
                decisions:state.decisions.filter(d => !d.over).reverse().map(({over:_over,...d}) => ({...d,...(names.has(d.by) ? {thread:names.get(d.by)} : {})}))};
        },
        /** For the main session: a part of the list, with the last words. */
        async index(project: string, {search = "",skip = 0}: {search?: string; skip?: number}) {
            const {threads} = await look(project), wanted = search.toLocaleLowerCase().split(/\s+/).filter(Boolean);
            const found = threads.filter(t => wanted.every(w => [t.title,t.text,t.words?.said,t.words?.answer].join(" ").toLocaleLowerCase().includes(w))), page = found.slice(skip,skip + limits.index);
            await fill(page);
            return {threads:page.map(t => inWords(t,ports.time)),...(found.length > skip + page.length ? {more:found.length - skip - page.length} : {})};
        },
        async open(project: string, id: string, before: number) {
            const thread = await find(project,id), talk = await ports.kept.read(placeOf(thread.from),thread.id);
            if (!talk) throw new ThreadError("unsupported","CCC cannot read this conversation. The user can open it, or tell you what it was about.");
            const page = pageOf(talk.entries,before);
            return {id:thread.id,title:thread.title,...page,said:page.said.map(s => ({...s,at:ports.time(s.at)})),...(page.before === undefined && talk.more ? {earlier:"There is more before this that CCC does not read."} : {})};
        },
        /** The main session gives a new thread its task. */
        async start(project: string, {title,task,tool,requestId}: {title: string; task: string; tool: "claude" | "codex"; requestId: string}) {
            await room(project);
            const session = await ports.begin({project,title,text:await ports.hand(project,undefined,task),tool,requestId});
            store(project).update(s => { Object.assign(note(s,keysOf(session)),{byMain:true,work:{session,at:now()}}); });
            ports.later(startup + 1000,() => notice(project));
            ports.changed(project);
            return {thread:session};
        },
        /** The main session gives a thread more work. One that is not open goes on in its conversation. */
        async message(project: string, id: string, text: string, message: string) {
            const thread = await find(project,id);
            if (thread.app) throw new ThreadError("unsupported","Only the desktop app of this tool opens this conversation. Start a new thread, and give it what it needs to know from thread_read.");
            const isAsked = thread.tool === "antigravity";
            if (isAsked && thread.runs) throw new ThreadError("conflict","It still works on the last question, and takes the next one after that. Wait until CCC reports its answer.");
            if (!isAsked && !takesMessages(thread.tool)) throw new ThreadError("unsupported","This tool takes no messages of CCC. The user can go on there, or you start a new thread and give it what it needs to know from thread_read.");
            if (thread.open && !thread.runs) throw new ThreadError("conversation-open","This conversation is open in another program. Ask the user to go on there or to close it first.");
            const {main} = await look(project), {environment} = placeOf(thread.from);
            if (environment === "local" && !thread.byMain && main?.session?.refs.environment === "docker" && !ports.registry(project)?.mayLeaveTo(main.session.id,environment))
                throw new ThreadError("not-permitted","This thread works on the computer of the user, outside of your container, and you may not give work there. Nothing was sent. Tell the user, who can go on in that thread, or allow this session the environment \"local\" on its page in CCC.");
            if (thread.state !== "working") await room(project);
            const handed = await ports.hand(project,thread.from,text);
            if (isAsked) {
                const session = await ports.ask(project,thread.from,handed,message);
                store(project).update(s => { const own = note(s,thread.keys); own.work = {session,at:now()}; delete own.done; });
                ports.changed(project);
                return {thread:thread.id,state:"asked. CCC wakes you with its answer"};
            }
            // The folder of an earlier conversation may only be connected now.
            const registry = ports.registry(thread.from.session?.project ?? thread.from.talk?.project ?? project);
            if (!registry) throw new ThreadError("not-found","Sessions of this project cannot be reached now.");
            const session = thread.runs ? thread.session! : await ports.resume(project,thread.from,message);
            // What it said before is no answer to this.
            const told = thread.runs && thread.standing ? meaningOf(thread.standing) : undefined;
            store(project).update(s => { const own = note(s,thread.keys); own.work = {session,at:now(),...(told === undefined ? {} : {told})}; delete own.done; });
            registry.instruct(session,handed,message);
            ports.later(startup + 1000,() => notice(project));
            ports.changed(project);
            return {thread:thread.id,state:thread.runs ? "sent" : "opened again and sent"};
        },
        /** What the page needs to go on in a thread itself. */
        thread:find,
        /** What was said in a thread or a main conversation that no session shows, for the page. */
        async talk(project: string, id: string) {
            const main = (await look(project)).main?.talk, thread = main?.id === id ? {id,from:{talk:main}} : await find(project,id);
            const talk = await ports.kept.read(placeOf(thread.from),thread.id);
            return {entries:talk?.entries ?? [],more:talk?.more ?? false,readable:talk !== undefined};
        },
        async finish(project: string, id: string, is: boolean) {
            const thread = await find(project,id);
            store(project).update(s => { note(s,thread.keys).done = {is,at:now()}; });
            ports.changed(project);
        },
        decisions:(project: string) => store(project).read().decisions.filter(d => !d.over),
        /** Of the user, recorded by the session in which it was made. */
        decide(project: string, session: string, asked: (session: string) => boolean, {topic,text,replaces = [],id}: {topic: string; text: string; replaces?: string[]; id: string}) {
            const by = keysOf(session)[0], main = store(project).read().main;
            // All other conversations follow it as a decision of the user.
            if (!store(project).read().decisions.some(d => d.id === id) && !asked(session))
                throw new ThreadError("not-permitted","The present turn did not begin with words of the user, so nothing was recorded. If this is a decision of the user, ask them to confirm it here, and record it then.");
            const made = store(project).update(s => {
                const known = s.decisions.find(d => d.id === id);
                if (known) return known;
                const against = contradicted(s,topic,replaces);
                if (against.length) throw new ThreadError("conflict","There is already a decision about this topic: " + JSON.stringify(against.map(({id,text}) => ({id,text})))
                    + ". Nothing was recorded. If it says the same, leave it. Otherwise tell the user about it and ask which one counts. If the new one does, call decision_add again with the old ID in `replaces`.");
                for (const d of s.decisions) if (replaces.includes(d.id)) d.over = true;
                const decision = {id,topic,text,by,at:now()};
                s.decisions.push(decision);
                // Those that no longer hold go first.
                while (s.decisions.length > limits.decisions) s.decisions.splice(Math.max(0,s.decisions.findIndex(d => d.over)),1);
                return decision;
            });
            ports.changed(project);
            // Whether two decisions fit together is a question of meaning. The text comes with the prompt.
            if (main && main.session !== session && store(project).read().decisions.filter(d => !d.over).length > 1) try {
                ports.registry(project)?.tell(main.session,"A thread recorded a decision of the user. If it contradicts an earlier one, ask the user which one counts. Otherwise say nothing about it but one short line.",ports.id());
            } catch { /* It does not run, and hears of the decision when it does. */ }
            return made;
        },
        /** The user takes a decision out of the record. */
        drop(project: string, id: string) { store(project).update(s => { const found = s.decisions.find(d => d.id === id); if (found) found.over = true; }); ports.changed(project); },
        /** `conversation`: the one that it goes on with, if that is known already. */
        setMain(project: string, session: string, tool: string, conversation?: string) {
            store(project).update(s => { s.main = {session,tool,since:now(),...(conversation === undefined ? {} : {conversation})}; s.turns = automaticTurns; s.filled = now(); delete s.stopped; });
            ports.changed(project);
        },
        toolOf:(project: string) => store(project).read().main?.tool === "codex" ? "codex" as const : "claude" as const,
        /** Ends the program of the thread of the main session that is idle for the longest time, so that another session of `place` can start.
         *  Its conversation goes on with the next message. False if there is none. */
        async makeRoom(project: string, place: string) {
            const {threads} = await look(project), state = store(project).read();
            const idle = threads.filter(t => {
                const work = noteOf(state,t.keys)?.work;
                return t.byMain && t.runs && (t.state === "resting" || t.state === "done") && takesMessages(t.tool) && (t.project ?? project) === place && now() - t.at > quiet
                    // What it did is told first, and without a conversation nothing could go on.
                    && t.id !== t.session && !(work?.session === t.session && work?.told === undefined);
            });
            for (const t of idle.reverse()) if (await ports.rest(place,t.session!)) {
                store(project).update(s => { delete noteOf(s,t.keys)?.work; });
                ports.changed(project);
                return true;
            }
            return false;
        },
        /** The session that was the main one, or its conversation, to go on with. */
        async earlier(project: string) { return (await look(project)).main; },
        stop(project: string, is: boolean) {
            store(project).update(s => { if (is) s.stopped = true; else { delete s.stopped; s.turns = automaticTurns; } });
            ports.changed(project);
        },
        allow(project: string, most: number) { store(project).update(s => { s.most = most; }); ports.changed(project); },
    };
    async function room(project: string) {
        const {threads} = await look(project), state = store(project).read();
        const busy = threads.filter(t => t.runs && (t.state === "working" || t.state === "waiting") && noteOf(state,t.keys)?.work?.session === t.session).length;
        if (busy >= state.most) throw new ThreadError("limit",busy + " of your threads are at work, and the user allows " + state.most + " at a time. Nothing was started. Wait until CCC reports that one is done, and tell the user that this waits.");
    }
}
export type FoundThread = Found;
export type Threads = ReturnType<typeof createThreads>;
