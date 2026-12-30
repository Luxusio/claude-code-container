import type { Ask, Decision as Answer } from "../../agent/application/index.js";
import { answerTo, isAnswer, mainAgent, operator, talkRuntimes } from "../../agent/domain/index.js";
import { forUserOnly, meaningOf, orderIn, quiet, standingOf, startup, type Seen, type Standing } from "../../board/domain/index.js";
import { CccError } from "../../failure/domain/index.js";
import type { PlacedFolder } from "../../project/domain/index.js";
import { finder, withFiles, type KeptPlace, type KeptTalk } from "../../talk/domain/index.js";
import { automaticTurns, briefing, catchUp, contradicted, drop, dropGone, firstTitleOf, give, inWords, isBehind, isOver, know, limits, mainTitle, mark, noteOf, owesNothing, pageOf, quietMs, rest, sent, settle, sinceThen, stampOf as wordsNow, takeBack, wordsOf,
    type Decision, type Note, type Reach, type State, type Thread, type ThreadState, type Wish, type Words, type Work } from "../domain/index.js";

export class ThreadError extends CccError {
    constructor(code: "not-permitted" | "invalid" | "not-found" | "limit" | "conflict" | "unsupported" | "conversation-open", message: string) { super(code,message); this.name = "ThreadError"; }
}
/** Where a new thread works. */
export interface Place { environment: string; profile: string }
/** What this needs to know about a session of the list. */
export interface ListedSession {
    /** Missing: the one that was asked about. */
    project?: string;
    id: string; title: string; label?: string; source: string; state: string; mode?: string; exitCode?: number; origin?: string; completed?: boolean; closed?: number; createdAt?: number; restored?: string;
    activity?: {state: string; since: number}; subagents?: {state: string}[];
    refs: {runtime: string; environment?: string; profile?: string; cwdRef?: string; folder?: string; checkouts?: string[]};
}
/** `checkout` is missing while its folder is not connected. `folder`: it is not the main one of the project. */
export interface PastTalk { id: string; at: number; title?: string; runtime: string; environment: "local" | "docker"; profile: string; checkout?: string; project?: string; folder?: PlacedFolder; app?: true; unopenable?: true; open?: true; archived?: true }
interface Reached {
    prompted(id: string): number | undefined;
    /** When the user wrote in it last. */
    wrote(id: string): number | undefined;
    askedByUser(id: string): boolean;
    mayLeaveTo(id: string, environment: string): boolean;
    /** The user lets it work in that environment from now on. */
    letLeaveTo(id: string, environment: string): unknown;
    instruct(id: string, text: string, message: string): unknown;
    tell(id: string, text: string, message: string): unknown;
    /** How far a message got. Undefined: nobody knows it any more. */
    reached(message: string): Reach;
    notifications(): {session: string; status: string; kind: string; text: string}[];
}
interface Ports {
    /** A project here is the one that the user sees. Its sessions can belong to one that was made for another working tree. */
    store(project: string): {read(): State; update<R>(change: (state: State) => R): R};
    list(project: string): Promise<ListedSession[]>;
    past(project: string): Promise<{talks: PastTalk[]; incomplete: boolean; /** There are earlier ones. */ older?: boolean}>;
    /** The conversation that each session showed last. */
    conversations(sessions: string[]): Map<string,string>;
    kept: {read(place: KeptPlace, id: string): Promise<KeptTalk | undefined>};
    work(project: string, sessions: ListedSession[]): Promise<Seen[]>;
    registry(project: string): Reached | undefined;
    /** What the CLI of a session wants to know from the user now. */
    asks(project: string, session: string): Ask[];
    /** Shows a question of CCC in a session. False: nobody can be asked there now. */
    question(project: string, session: string, ask: Ask, decided: (answer: Answer) => Promise<void>): boolean;
    /** Opens a session with a new task, and one that goes on with an earlier conversation. */
    begin(request: {project: string; place: Place; title: string; text: string; tool: "claude" | "codex"; requestId: string}): Promise<string>;
    resume(project: string, from: {session?: ListedSession; talk?: PastTalk}, requestId: string): Promise<string>;
    /** Puts the files that a text names where its thread can read them, and gives the text with the paths there. A `Place`: a new thread. */
    hand(project: string, from: {session?: ListedSession; talk?: PastTalk} | Place, text: string): Promise<string>;
    /** Files that a session showed the user since then, as CCC keeps them. */
    shown(project: string, session: string, since: number): string[];
    /** The same for a tool that takes words from outside only as a run of its own, which ends with the answer. */
    ask(project: string, from: {session?: ListedSession; talk?: PastTalk}, text: string, requestId: string): Promise<string>;
    /** Ends the program of an idle session. False if a window holds it. Its conversation stays. */
    rest(project: string, session: string): Promise<boolean>;
    later(ms: number, run: () => void): void;
    changed(project: string): void;
    formerMainTitle?(project: string, session: ListedSession, promptTitle?: string): string | undefined;
    hasManualName?(session: string): boolean;
    wantsAutoTitle?(session: string): boolean;
    promptTitlesEnabled?(): boolean;
    now(): number;
    /** For an agent, to the minute. */
    time(at: number): string;
    id(): string;
    report(error: unknown): void;
}

/** A thread that ended its turn without a word about its task is asked about after this time. */
/** News of several threads that come close together wake the main session once. */
const together = 3000;
const inbox = new Set(["input","conflict","limit"]);
const isTalk = (runtime: string) => (talkRuntimes as readonly string[]).includes(runtime);
/** One question to a tool that ends with its answer. */
const isRun = (s: ListedSession) => s.mode === "pipe" && s.refs.runtime === "antigravity";
const takesMessages = (tool: string) => tool === "claude" || tool === "codex";
const runs = (s: ListedSession) => s.state === "running" || s.state === "unknown";
/** The user closed it, and its program has ended. */
const isShut = (s: ListedSession) => s.closed !== undefined && !runs(s);
/** Without the name and the number of the tool. */
const nameOf = ({title,label}: ListedSession) => label !== undefined && title.endsWith(" · " + label) ? title.slice(0,-label.length - 3) : title;
const startedAs = (known: Note | undefined, title: string | undefined) => known?.title === undefined || known.title === title ? {} : {startedAs:known.title};

/** `work`: what its session has from the main one. */
interface Found extends Thread { work?: Work; keys: string[]; from: {session?: ListedSession; talk?: PastTalk}; standing?: Standing; activity?: ListedSession["activity"] }
/** `talk`: no session shows the main conversation any more, but it goes on from its record. */
interface Look { main?: {tool: string; open?: true} & ({session: ListedSession; conversation?: string; talk?: undefined; runs: boolean; empty?: true; gone?: true} | {session?: undefined; conversation?: undefined; talk: PastTalk; runs: false; empty?: undefined; gone?: undefined}); threads: Found[]; /** Every session, also those that are no threads. */ sessions: ListedSession[]; incomplete: boolean; older: boolean }

export function createThreads(ports: Ports) {
    const {now,report} = ports, words = new Map<string,{at: number; words: Words; title?: string}>(), looking = new Map<string,{again: boolean}>(), filling = new Set<string>();
    const store = (project: string) => ports.store(project);
    /** Places that a thread was promised while its session opens. `session`: it is noted there now. */
    const promised = new Map<string,Set<{session?: string}>>(), starting = new Map<string,Promise<{thread: string}>>();
    /** The session that goes on as the main one: the same, or the newest that shows its conversation or was opened for it after a restart. */
    function mainOf(state: State, sessions: ListedSession[], talks: Map<string,string>) {
        const own = state.main;
        if (!own) return undefined;
        const conversation = talks.get(own.session) ?? own.conversation;
        const all = sessions.filter(s => s.id === own.session || s.restored === own.session || conversation !== undefined && talks.get(s.id) === conversation);
        return all.sort((a,b) => Number(runs(b)) - Number(runs(a)) || Number(talks.has(b.id)) - Number(talks.has(a.id)) || (b.createdAt ?? 0) - (a.createdAt ?? 0))[0] as ListedSession | undefined;
    }
    /** Those that can be the main one or a thread. */
    function countedOf(all: ListedSession[], talks: Map<string,string>) {
        // While a session starts, its claim is listed before its terminal is, like one of another program. But CCC knows its conversation.
        const listed = all.filter(s => (s.source === "ccc" || talks.has(s.id)) && isTalk(s.refs.runtime) && s.origin !== "agent");
        return listed.filter(s => s.mode !== "pipe" || isRun(s) && talks.has(s.id));
    }
    /** All threads as they are now, the newest first. Nothing of it is stored. */
    async function look(project: string): Promise<Look> {
        // In this order: a conversation that is opened meanwhile is in both, and never in neither.
        const past = await ports.past(project), all = await ports.list(project), talks = ports.conversations(all.map(s => s.id)), open = new Set(talks.values());
        const sessions = countedOf(all,talks);
        let state = store(project).read();
        const prevMainSession = state.main?.session;
        const main = mainOf(state,sessions,talks), conversation = main && talks.get(main.id), mainProject = main?.project === project ? undefined : main?.project;
        if (main && state.main && !state.main.reset && (main.id !== state.main.session || conversation !== undefined && conversation !== state.main.conversation || mainProject !== state.main.project)) {
            store(project).update(s => {
                if (!s.main) return;
                s.main.session = main.id;
                if (conversation !== undefined) s.main.conversation = conversation;
                if (mainProject !== undefined) s.main.project = mainProject; else delete s.main.project;
            });
            state = store(project).read();
        }
        const mainTalk = conversation ?? state.main?.conversation, groups = new Map<string,ListedSession[]>();
        for (const s of sessions) {
            const key = talks.get(s.id) ?? s.id;
            if (s.id !== main?.id && key !== mainTalk && !(s.id === prevMainSession && !runs(s) && !talks.has(s.id))) groups.set(key,[...groups.get(key) ?? [],s]);
        }
        const chosen = [...groups].flatMap(([key,all]) => {
            const best = all.sort((a,b) => Number(runs(b)) - Number(runs(a)) || (b.createdAt ?? 0) - (a.createdAt ?? 0))[0];
            // Closing ends the program. The conversation can go on, like the ones of before.
            return best.completed || isShut(best) && !talks.has(best.id) ? [] : [{key,best,session:best.id,keys:[...new Set([key,...all.flatMap(s => [s.id,s.restored ?? s.id])])]}];
        });
        // First, because a session that was opened again takes over only what still counts.
        if (state.notes.some(n => n.work?.old)) state = store(project).update(s => { dropGone(s,new Set(chosen.flatMap(c => c.keys))); return structuredClone(s); });
        const listedNow = new Set(all.map(s => s.id)), behind = chosen.filter(c => isBehind(state,c,listedNow));
        if (behind.length) state = store(project).update(s => { for (const place of behind) catchUp(s,place,listedNow,now()); return structuredClone(s); });
        /** Its CLI can hold a conversation for a while after its session has ended. */
        const held = new Map(past.talks.flatMap(t => t.open ? [[t.id,t] as const] : []));
        const seen = await ports.work(project,chosen.map(c => c.best));
        const asked = [...new Set([project,...chosen.map(c => c.best.project ?? project)])].flatMap(p => ports.registry(p)?.notifications().filter(n => n.status === "new" && inbox.has(n.kind)) ?? []);
        const listedTalks = new Set(past.talks.map(t => t.id)), goneSessions = new Set<string>();
        if (!past.incomplete) {
            const checkGone = chosen.filter(({key,best:s}) => !runs(s) && talks.has(s.id) && !listedTalks.has(key));
            await Promise.all(checkGone.map(async ({key,best:s}) => {
                if (await ports.kept.read(placeOf({session:s}),key).catch(() => ({entries:[],more:false})) === undefined) goneSessions.add(s.id);
            }));
        }
        const threads = chosen.flatMap(({key,best:s,keys},i): Found[] => {
            const known = noteOf(state,keys), work = known?.work?.session === s.id ? known.work : undefined, at = Math.max(s.createdAt ?? 0,s.activity?.since ?? 0,ports.registry(s.project ?? project)?.prompted(s.id) ?? 0);
            // One that was opened again got no prompt, so its silence says nothing about its screen.
            const placed = standingOf({project:s.project ?? project,session:s.id,...(work && work.moved === undefined ? {at:work.at} : {})},{...seen[i],runs:seen[i].runs ?? runs(s)},now()), standing = work ? sinceThen(placed,work,runs(s)) : placed;
            const activity = runs(s) ? s.activity?.state : undefined, isNew = work !== undefined && work.moved === undefined && !s.activity && now() - work.at < startup;
            const works = runs(s) && (isRun(s) || activity === "working" || isNew || s.subagents?.some(a => a.state === "running") === true);
            // Whoever closed it wants to answer nothing there any more. A question of its agent stays one after the session ended. The answer opens it again.
            const waits = runs(s) && s.closed === undefined && (activity === "waiting" || standing.state === "attention") || standing.state === "attention" && standing.why === "blocked";
            const isEmpty = !runs(s) && !talks.has(s.id), isGone = goneSessions.has(s.id);
            // An abandoned main session that ended before anything was said, or whose file is gone, is not kept as a thread.
            if ((isEmpty || isGone) && !waits && nameOf(s) === mainTitle && !ports.hasManualName?.(s.id) && !known?.byMain) return [];
            const done = !isEmpty && !isGone && (known?.done && at <= known.done.at ? known.done.is : known?.byMain === true && standing.state === "done" || now() - at > quietMs);
            const stateNow: ThreadState = waits ? "waiting" : works ? "working" : done ? "done" : "resting";
            const text = waits ? asked.find(n => n.session === s.id)?.text ?? standing.text : standing.state === "done" ? standing.text : works ? standing.next : undefined;
            const said = words.get(key)?.words, isCut = (s.restored !== undefined || s.state === "lost") && said?.unanswered === true && !works && !waits;
            const by = runs(s) ? undefined : held.get(key);
            const rawTitle = nameOf(s), isAutoMain = !isEmpty && !isGone && rawTitle === mainTitle && !ports.hasManualName?.(s.id);
            const promptWord = ports.promptTitlesEnabled?.() === false ? undefined : words.get(key)?.title;
            const title = isAutoMain ? (promptWord ?? s.label ?? "") : rawTitle;
            return [{id:key,title,tool:s.refs.runtime,at,state:stateNow,session:s.id,runs:runs(s),keys,from:{session:s},standing,activity:s.activity,...(work ? {work} : {}),...(s.project === undefined ? {} : {project:s.project}),
                ...(known?.byMain ? {byMain:true} : {}),...startedAs(known,title),...(text ? {text} : {}),...(standing.steps ? {steps:standing.steps} : {}),...(said ? {words:said} : {}),...(isCut ? {cut:true} : {}),...(s.closed !== undefined ? {closed:true} : {}),...(isEmpty ? {empty:true as const} : {}),...(isGone ? {gone:true as const} : {}),...(by ? {open:true,talk:{runtime:by.runtime,environment:by.environment,profile:by.profile,checkout:by.checkout},...(by.folder ? {folder:by.folder} : {})} : {}),...(isRun(s) && runs(s) ? {asked:true} : {}),...(isRun(s) && !runs(s) && s.exitCode ? {failed:true} : {})}];
        });
        for (const talk of past.talks) {
            if (talk.archived || talk.id === mainTalk || open.has(talk.id)) continue;
            // A session that begins writes its file before it says which conversation it has.
            if (talk.title === undefined && now() - talk.at < startup) continue;
            const known = noteOf(state,[talk.id]), said = words.get(talk.id)?.words, {runtime,environment,profile,checkout} = talk;
            const title = known?.title ?? talk.title ?? "";
            const done = known?.done && talk.at <= known.done.at ? known.done.is : now() - talk.at > quietMs;
            threads.push({id:talk.id,title,tool:runtime,at:talk.at,state:done ? "done" : "resting",runs:false,keys:[talk.id],from:{talk},talk:{runtime,environment,profile,checkout},...(talk.project === undefined ? {} : {project:talk.project}),...(talk.folder ? {folder:talk.folder} : {}),
                ...(known?.byMain ? {byMain:true} : {}),...startedAs(known,title),...(talk.app ? {app:true} : {}),...(talk.unopenable ? {unopenable:true} : {}),...(talk.open ? {open:true} : {}),...(said ? {words:said} : {})});
        }
        const mainEmpty = main ? !runs(main) && !talks.has(main.id) : false;
        const inheritedTalk = !main || main.refs.runtime === state.main?.tool ? state.main?.conversation : undefined;
        const mainConversation = conversation ?? inheritedTalk;
        const kept = (!main || mainEmpty) && mainConversation !== undefined ? past.talks.find(t => t.id === mainConversation && !t.archived) : undefined;
        const mainListed = mainConversation !== undefined && past.talks.some(t => t.id === mainConversation);
        const mainArchived = mainConversation !== undefined && past.talks.some(t => t.id === mainConversation && t.archived);
        const mainGone = !state.main?.reset && !!main && !runs(main) && mainConversation !== undefined && !mainListed && !past.incomplete
            && await ports.kept.read(placeOf({session:main}),mainConversation).catch(() => ({entries:[],more:false})) === undefined;
        const mainOpen = (!main || !runs(main)) && mainConversation !== undefined && held.has(mainConversation);
        const resolvedMain: Look["main"] = state.main?.reset ? undefined
            : main && !mainEmpty
                ? {session:main,...(mainConversation ? {conversation:mainConversation} : {}),tool:main.refs.runtime,runs:runs(main),...(mainGone ? {gone:true as const} : {}),...(mainOpen ? {open:true as const} : {})}
            : kept ? {talk:kept,tool:kept.runtime,runs:false as const,...(kept.open ? {open:true as const} : {})}
            : main && mainConversation !== undefined && !mainArchived
                ? {session:main,conversation:mainConversation,tool:main.refs.runtime,runs:false as const,...(mainGone ? {gone:true as const} : {}),...(mainOpen ? {open:true as const} : {})}
            : main ? {session:main,tool:main.refs.runtime,runs:false as const,empty:true as const}
            : undefined;
        return {...(resolvedMain ? {main:resolvedMain} : {}),threads:threads.sort((a,b) => b.at - a.at),sessions:all,incomplete:past.incomplete,older:past.older === true};
    }
    const placeOf = ({session,talk}: Found["from"]): KeptPlace => talk ?? {runtime:session!.refs.runtime,environment:session!.refs.environment ?? "local",profile:session!.refs.profile ?? "default"};
    /** Another one after something was said, and after a run has ended, which has no later time of its own. */
    const stampOf = (t: Found) => t.at * 2 + Number(t.state === "working");
    /** Reads the last words of these conversations where they are not known yet. True if there was something new. */
    async function fill(project: string, threads: Found[]) {
        const missing = threads.filter(t => !t.empty && !t.gone && words.get(t.id)?.at !== stampOf(t)), queue = missing.values();
        await Promise.all(Array.from({length:4},async () => {
            for (const t of queue) try {
                const talk = await ports.kept.read(placeOf(t.from),t.id);
                words.set(t.id,{at:stampOf(t),words:talk ? wordsOf(talk) : {},...(talk ? {title:firstTitleOf(talk.entries)} : {})});
            } catch (error) { report(error); words.set(t.id,{at:stampOf(t),words:{}}); }
        }));
        for (const old of [...words.keys()].slice(0,-2000)) words.delete(old);
        for (const t of missing) {
            const known = words.get(t.id);
            if (known) t.words = known.words;
            const s = t.from.session;
            if (s && !ports.hasManualName?.(s.id) && (nameOf(s) === mainTitle || ports.wantsAutoTitle?.(s.id))) {
                const resolved = ports.formerMainTitle?.(t.project ?? project,s,known?.title);
                if (resolved !== undefined) t.title = resolved;
            }
        }
        return missing.length > 0;
    }
    async function find(project: string, id: string) {
        const found = (await look(project)).threads.find(t => t.keys.includes(id));
        if (!found) throw new ThreadError("not-found","There is no such thread. Look with thread_list.");
        return found;
    }

    /** What the main session has to hear of a thread with work now. `wait`: only time tells. */
    async function newsOf(project: string, t: Found, work: Work): Promise<{meaning: string; what?: string; text?: string} | {wait: true} | undefined> {
        const {standing,activity,session} = t, own = ports.registry(t.project ?? project);
        if (!standing || session === undefined) return undefined;
        const run = t.from.session, isAnswered = run !== undefined && isRun(run) && !t.runs;
        if (isAnswered) { await fill(project,[t]); return {meaning:"quiet|" + run.id,what:t.failed ? "could not answer" : "answered",text:t.words?.answer}; }
        const order = work.order === undefined ? undefined : own?.reached(work.order);
        if (order === "undeliverable" || order === "unconfirmed")
            return {meaning:"quiet|" + work.order,what:(order === "undeliverable" ? "did not get your last message" : "may not have got your last message") + ", because its session ended first. Look what it did (thread_read) before you send it again"};
        const meaning = meaningOf(standing);
        if (standing.state === "attention" && forUserOnly.has(standing.why)) return {meaning};
        // The user looked at it, or another session goes on with it. Its turn is over all the same.
        const isIdle = t.runs && standing.state === "doing" && order !== "queued" && t.state !== "working" && !own?.askedByUser(session);
        const since = !isIdle ? undefined : (activity?.state === "ready" || activity?.state === "idle") && activity.since > (work.moved ?? work.at) ? activity.since : work.moved;
        if (since !== undefined && now() - since < quiet) return {wait:true};
        // The end of its program is no news if the main session knows how its work ended.
        if (work.rested && isOver(work)) return undefined;
        if (since !== undefined || work.rested && standing.state === "ended") {
            await fill(project,[t]);
            return {meaning:"quiet|" + (since ?? work.at),what:since === work.moved && since !== undefined ? "was interrupted, because its program ended. CCC opened it again, and it waits there. Its task may be unfinished. Its last words" : "ended its turn without a report on its task",text:t.words?.answer};
        }
        if (standing.state === "doing") return {meaning};
        return {meaning,what:{done:"reported its task as done",attention:"needs the user" + (standing.why ? " (" + standing.why + ")" : ""),ended:"ended without a report"}[standing.state],text:standing.text};
    }
    /** Tells the main session what became of the work that it gave away. */
    async function follow(project: string) {
        const read = store(project).read();
        if (!read.main || !read.notes.some(n => n.work)) return;
        const {main,threads,sessions,incomplete} = await look(project);
        if (!main?.session || !main.runs) return;
        const to = main.session, registry = ports.registry(to.project ?? project);
        if (!registry) return;
        const active = registry, notes = () => store(project).read().notes;
        if (notes().some(n => n.work?.news)) store(project).update(s => { settle(s,to.id,id => active.reached(id)); });
        /** Counts as told once its CLI took the message, see `settle`. */
        async function tell(session: string, {id,title}: {id: string; title: string}, {meaning,what,text}: {meaning: string; what: string; text?: string}, evidence: readonly string[] = [], files: string[] = []) {
            const message = ports.id();
            try {
                active.tell(to.id,await ports.hand(project,{session:to},withFiles("The thread " + JSON.stringify(title) + " (id " + id + ") " + what + (text ? ": " + JSON.stringify(text.slice(0,3000)) : ".")
                    + (evidence.length ? " Evidence: " + JSON.stringify(evidence).slice(0,2000) : "")
                    + "\nTell the user in one or two sentences what this means for them, and go on with what they asked for if something is left to do."
                    + (files.length ? " The thread showed the files below. Show those that help the user here too, with file_show." : ""),files)),message);
            } catch (error) { report(error); ports.later(quiet,() => { notice(project); }); return; } // its inbox is full
            store(project).update(s => { sent(s,session,{id:message,to:to.id,meaning}); });
        }
        for (const t of threads) {
            const work = noteOf({notes:notes()},t.keys)?.work;
            if (!work || work.session !== t.session || work.news && work.rested || t.from.session && isShut(t.from.session)) continue;
            const news = await newsOf(project,t,work);
            if (!news) continue;
            if ("wait" in news) { ports.later(quiet + 1000,() => { notice(project); }); continue; }
            const {meaning,what,text} = news, prev = work.news?.meaning ?? work.told;
            if (meaning === prev || meaning.startsWith("ended|") && prev?.startsWith("ended|")) continue;
            if (what === undefined) { if (!work.news) store(project).update(s => { know(s,work.session,meaning); }); continue; }
            await tell(work.session,t,{meaning,what,text},t.standing?.evidence,ports.shown(t.project ?? project,work.session,work.at).slice(-limits.files));
        }
        // Work that the user ended by closing or archiving its session, or whose session is gone.
        const talks = ports.conversations(sessions.map(s => s.id));
        for (const {key,work} of notes()) {
            if (!work || work.news || threads.some(t => t.session === work.session && !(t.from.session && isShut(t.from.session)))) continue;
            // Another one may have gone on with it before it was closed.
            const session = sessions.find(s => s.id === work.session) ?? sessions.find(s => s.restored === work.session) ?? sessions.find(s => talks.get(s.id) === key), isClosed = session !== undefined && (session.completed === true || session.closed !== undefined);
            const isUnlistedEnd = session !== undefined && !runs(session) && !talks.has(session.id);
            if (session ? !isClosed && !isUnlistedEnd || runs(session) && !session.completed : incomplete || now() - (work.moved ?? work.at) < startup + quiet) continue;
            if (isOver(work)) { store(project).update(s => { drop(s,work.session); }); continue; }
            const thread = threads.find(t => t.keys.includes(key)), title = thread?.title ?? (session ? nameOf(session) : "");
            await tell(work.session,{id:thread?.id ?? key,title},isClosed ? {meaning:"closed|",what:"was closed by the user before it reported its task. Do not start its task again by yourself"}
                : isUnlistedEnd ? {meaning:"ended|",what:"ended without a report"}
                : {meaning:"gone|",what:"is no longer open and did not report its task. Look what it did (thread_read) before you give its task to another one"});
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
    const isMain = (project: string, session: string) => { const m = store(project).read().main; return !!m && !m.reset && m.session === session; };
    /** The user wrote in the main session since its turns were filled up last. */
    function refill(project: string, state: State, place?: string) {
        const {main,filled = 0} = state, registry = ports.registry(place ?? main?.project ?? project);
        const at = main && registry ? registry.wrote(main.session) ?? 0 : 0;
        if (at <= filled) return state;
        return store(project).update(s => { s.turns = automaticTurns; s.filled = at; return {...s}; });
    }

    return {
        look,
        notice,
        /** Whether news is on its way to the main session. */
        awaits:(project: string) => store(project).read().notes.some(n => n.work?.news !== undefined),
        isMain,
        mainRecord:(project: string) => store(project).read().main,
        /** Whether CCC may begin a turn of this idle session for the messages that wait there, the oldest first. Counts the turn. */
        wakes(project: string, session: string, waiting: {id: string; from: string}[], place?: string) {
            if (!waiting.length) return false;
            let state = store(project).read();
            // The user answered a question or wrote to it. That is worth a turn wherever it is.
            const byUser = waiting.some(m => m.from === operator || isAnswer(m.id));
            if (state.main?.session === session && !state.main.reset) {
                state = refill(project,state,place);
                if (!byUser && (state.stopped || state.turns <= 0)) return false;
                store(project).update(s => { if (byUser) s.turns = automaticTurns; s.turns--; });
                ports.changed(project);
            } else if (!byUser && !waiting.some(m => m.from === mainAgent)) return false;
            return true;
        },
        /** For the next prompt of a session. */
        briefing(project: string, session: string, first: boolean, fits?: (text: string) => boolean, confined = false) {
            const state = store(project).read(), keys = keysOf(session), main = isMain(project,session);
            // A project without a main session and without decisions works as before.
            if (!state.main && !state.decisions.length) return "";
            const heard = keys.map(k => state.heard[k]).find(h => h !== undefined), last = state.decisions.at(-1)?.id, text = briefing(state,{main,keys,confined},first,heard,fits);
            // What did not go out was not heard.
            if (text === undefined) return undefined;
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
            const {main,threads,incomplete,older} = await look(project), state = refill(project,store(project).read(),main?.session?.project), newest = threads.slice(0,limits.index);
            if (!filling.has(project)) {
                filling.add(project);
                void fill(project,newest).then(isNew => { if (isNew) ports.changed(project); }).catch(report).finally(() => filling.delete(project));
            }
            const names = new Map(threads.flatMap(t => t.keys.map(k => [k,t.title] as const)));
            const asks = new Map(threads.flatMap(t => t.state === "waiting" && t.session !== undefined ? [[t.id,ports.asks(t.project ?? project,t.session)] as const] : []));
            return {main:main && {...(main.session ? {session:main.session.id,...(main.conversation ? {conversation:main.conversation} : {}),...(main.empty ? {empty:true as const} : {}),...(main.gone ? {gone:true as const} : {})} : {talk:{id:main.talk.id,at:main.talk.at,runtime:main.talk.runtime,environment:main.talk.environment,profile:main.talk.profile,checkout:main.talk.checkout}}),tool:main.tool,runs:main.runs,...(main.open ? {open:true as const} : {})},had:state.main !== undefined,turns:state.turns,stopped:state.stopped === true,most:state.most,...(incomplete ? {incomplete:true} : {}),...(older ? {older:true} : {}),
                threads:threads.map(({keys:_keys,from:_from,standing,activity:_activity,work:_work,...t}) => ({...t,...(standing?.why ? {why:standing.why} : {}),...(asks.get(t.id)?.length ? {asks:asks.get(t.id)} : {})})),
                decisions:state.decisions.filter(d => !d.over).reverse().map(({over:_over,inside:_inside,...d}) => ({...d,...(names.has(d.by) ? {thread:names.get(d.by)} : {})}))};
        },
        /** For the main session: a part of the list, with the last words. */
        async index(project: string, {search = "",skip = 0}: {search?: string; skip?: number}) {
            const {threads} = await look(project), wanted = search.toLocaleLowerCase().split(/\s+/).filter(Boolean);
            // Their last words are read first, because "not found" must be true. Each call reads some more of them.
            const unread = wanted.length ? threads.filter(t => !t.empty && !t.gone && words.get(t.id)?.at !== stampOf(t)) : [];
            await fill(project,unread.slice(0,limits.search));
            const left = unread.length - limits.search;
            const found = threads.filter(t => wanted.every(w => [t.title,t.text,t.words?.said,t.words?.answer].join(" ").toLocaleLowerCase().includes(w))), page = found.slice(skip,skip + limits.index);
            await fill(project,page);
            return {threads:page.map(t => inWords(t,ports.time)),...(found.length > skip + page.length ? {more:found.length - skip - page.length} : {}),
                ...(left > 0 ? {not_searched:left + " older threads were only searched by their title. The same call searches more of them."} : {})};
        },
        async open(project: string, id: string, before: number) {
            const thread = await find(project,id), talk = await ports.kept.read(placeOf(thread.from),thread.id);
            if (!talk) throw new ThreadError("unsupported","CCC cannot read this conversation. The user can open it, or tell you what it was about.");
            const page = pageOf(talk.entries,before);
            return {id:thread.id,title:thread.title,...page,said:page.said.map(s => ({...s,at:ports.time(s.at)})),...(page.before === undefined && talk.more ? {earlier:"There is more before this that CCC does not read."} : {})};
        },
        /** The main session gives a new thread its task. It works where the main one does. `by`: the session that asks. The same request never starts a second one. */
        start(project: string, by: string, {title,task,tool,requestId}: {title: string; task: string; tool: "claude" | "codex"; requestId: string}): Promise<{thread: string}> {
            const known = starting.get(requestId), noted = store(project).read().notes.find(n => n.request === requestId);
            if (known) return known;
            if (noted) return Promise.resolve({thread:noted.work?.session ?? noted.key});
            const own = asking(project,by).then(({refs:{environment = "local",profile = "default"}}) => room(project,undefined,async taken => {
                const place = {environment,profile}, session = await ports.begin({project,place,title,text:await ports.hand(project,place,task),tool,requestId});
                store(project).update(s => { give(s,keysOf(session),{session,at:now()},{byMain:true,request:requestId,title}); });
                taken(session);
                ports.later(startup + 1000,() => { notice(project); });
                ports.changed(project);
                return {thread:session};
            })).finally(() => { starting.delete(requestId); });
            starting.set(requestId,own);
            return own;
        },
        /** The main session gives a thread more work. One that is not open goes on in its conversation. */
        async message(project: string, by: string, id: string, text: string, message: string, reopen = false) { return send(project,by,id,text,message,{reopen}); },
        /** Whether these words are in the conversation of a session that has ended. If its record cannot be
         *  read, they count as taken, so that nothing is said twice. A session that never told of a conversation ended before it began one. */
        async took(session: ListedSession, text: string) {
            const conversation = ports.conversations([session.id]).get(session.id);
            if (conversation === undefined) return false;
            const talk = await ports.kept.read(placeOf({session}),conversation);
            return !talk || finder(talk.entries)(text,session.createdAt ?? 0);
        },
        /** After a start of the server: asks again what nobody has answered. Where nobody can be asked yet, the question stays for the next start. */
        async askAgain(project: string) {
            const wishes = store(project).read().wishes ?? [];
            if (!wishes.length) return;
            const {sessions} = await look(project);
            for (const wish of wishes) { const own = sessions.find(s => s.id === wish.by); if (own && runs(own)) question(project,own,wish); else forget(project,wish.card); }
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
            if (is && thread.empty) throw new ThreadError("invalid","This session ended before a conversation began and cannot be marked done.");
            if (is && thread.gone) throw new ThreadError("invalid","The conversation file of this thread is missing and cannot be marked done.");
            store(project).update(s => { mark(s,thread.keys,{is,at:now()}); });
            ports.changed(project);
        },
        decisions:(project: string) => store(project).read().decisions.filter(d => !d.over),
        /** Of the user, recorded by the session in which it was made. */
        decide(project: string, session: string, asked: (session: string) => boolean, {topic,text,replaces = [],id,confined = false}: {topic: string; text: string; replaces?: string[]; id: string; /** The session cannot leave its container. */ confined?: boolean}) {
            const by = keysOf(session)[0], main = store(project).read().main;
            // All other conversations follow it as a decision of the user.
            if (!store(project).read().decisions.some(d => d.id === id) && !asked(session))
                throw new ThreadError("not-permitted","The present turn did not begin with words of the user, so nothing was recorded. If this is a decision of the user, ask them to confirm it here, and record it then.");
            const made = store(project).update(s => {
                const known = s.decisions.find(d => d.id === id);
                if (known) return known;
                // A container proves nothing about the user outside of it, so there it takes the place of its own decisions only.
                const kept = confined ? s.decisions.filter(d => !d.over && !d.inside && (replaces.includes(d.id) || contradicted(s,topic,[]).includes(d))) : [];
                if (kept.length) throw new ThreadError("not-permitted","This topic has a decision that was recorded outside of a container, and a session in a container cannot replace it: " + JSON.stringify(kept.map(({id,text}) => ({id,text})))
                    + ". Nothing was recorded. If the user wants to change it, tell them to remove it on the page or to say so in a conversation on this computer.");
                const against = contradicted(s,topic,replaces);
                if (against.length) throw new ThreadError("conflict","There is already a decision about this topic: " + JSON.stringify(against.map(({id,text}) => ({id,text})))
                    + ". Nothing was recorded. If it says the same, leave it. Otherwise tell the user about it and ask which one counts. If the new one does, call decision_add again with the old ID in `replaces`.");
                for (const d of s.decisions) if (replaces.includes(d.id)) d.over = true;
                if (confined && s.decisions.length >= limits.decisions && !s.decisions.some(d => d.over || d.inside))
                    throw new ThreadError("limit","The list of decisions is full, and a session in a container cannot take out one that was recorded outside of it. Nothing was recorded. Tell the user to remove one on the page that no longer counts, and record it then.");
                const decision: Decision = {id,topic,text,by,at:now(),...(confined ? {inside:true} : {})};
                s.decisions.push(decision);
                // Those that no longer hold go first.
                while (s.decisions.length > limits.decisions) {
                    const over = s.decisions.findIndex(d => d.over);
                    s.decisions.splice(over >= 0 ? over : confined ? s.decisions.findIndex(d => d.inside) : 0,1);
                }
                return decision;
            });
            ports.changed(project);
            // Whether two decisions fit together is a question of meaning. The text comes with the prompt.
            if (main && !main.reset && main.session !== session && store(project).read().decisions.filter(d => !d.over).length > 1) try {
                ports.registry(main.project ?? project)?.tell(main.session,"A thread recorded a decision of the user. If it contradicts an earlier one, ask the user which one counts. Otherwise say nothing about it but one short line.",ports.id());
            } catch { /* It does not run, and hears of the decision when it does. */ }
            return made;
        },
        /** The user takes a decision out of the record. */
        drop(project: string, id: string) { store(project).update(s => { const found = s.decisions.find(d => d.id === id); if (found) found.over = true; }); ports.changed(project); },
        /** `conversation`: the one that it goes on with, if that is known already. */
        setMain(project: string, session: string, tool: string, conversation?: string, place?: string) {
            const own = place !== undefined && place !== project ? place : undefined;
            store(project).update(s => { s.main = {session,tool,since:now(),...(conversation === undefined ? {} : {conversation}),...(own === undefined ? {} : {project:own})}; s.turns = automaticTurns; s.filled = now(); });
            ports.changed(project);
        },
        /** Abandons a main conversation whose CLI file is gone so the user can start fresh without resurrecting it as a thread. */
        resetMain(project: string, session?: string) {
            const changed = store(project).update(s => {
                if (!s.main || session !== undefined && s.main.session !== session) return false;
                s.main = {...s.main,reset:true};
                return true;
            });
            if (changed) ports.changed(project);
        },
        toolOf:(project: string) => store(project).read().main?.tool === "codex" ? "codex" as const : "claude" as const,
        /** Ends the program of the thread of the main session that is idle for the longest time, so that another session of `place` can start.
         *  Its conversation goes on with the next message. False if there is none. */
        async makeRoom(project: string, place: string) {
            const {threads} = await look(project);
            const idle = threads.filter(t => {
                const {work} = t;
                return t.byMain && t.runs && !t.closed && (t.state === "resting" || t.state === "done") && takesMessages(t.tool) && (t.project ?? project) === place && now() - t.at > quiet
                    // What it did is told first, unless the user went on in it themself. Without a conversation nothing could go on.
                    && t.id !== t.session && (!work || owesNothing(work) || work.told !== undefined && ports.registry(t.project ?? project)?.askedByUser(t.session!) === true);
            });
            for (const t of idle.reverse()) if (await ports.rest(place,t.session!)) {
                store(project).update(s => { rest(s,t.session!); });
                ports.changed(project);
                return true;
            }
            return false;
        },
        /** The session that was the main one, or its conversation, to go on with. */
        async earlier(project: string): Promise<Look["main"]> {
            const state = store(project).read();
            if (state.main?.reset) return undefined;
            const all = await ports.list(project), talks = ports.conversations(all.map(s => s.id)), session = mainOf(state,countedOf(all,talks),talks);
            // While it runs, nothing of the past can take its place, and reading that takes seconds.
            if (session && session.id === state.main?.session && runs(session)) {
                const conversation = talks.get(session.id) ?? (session.refs.runtime === state.main.tool ? state.main.conversation : undefined);
                return {session,...(conversation ? {conversation} : {}),tool:session.refs.runtime,runs:true};
            }
            return (await look(project)).main;
        },
        stop(project: string, is: boolean) {
            store(project).update(s => { if (is) s.stopped = true; else { delete s.stopped; s.turns = automaticTurns; } });
            ports.changed(project);
        },
        allow(project: string, most: number) { store(project).update(s => { s.most = most; }); ports.changed(project); },
    };
    /** The session that gives work away. What it may do follows from itself, not from the main session of the moment, which can be another one by now. */
    async function asking(project: string, id: string) {
        const found = (await look(project)).sessions.find(s => s.id === id);
        if (!found) throw new ThreadError("not-found","CCC does not find this session in its list right now, so nothing was started or sent. Try again in a moment.");
        return found;
    }
    /** A session works in its container, and may not give work to the computer of the user, unless the user allows it. */
    async function isBeyond(project: string, by: string, environment: string) {
        if (environment !== "local") return false;
        const own = await asking(project,by);
        return own.refs.environment !== "local" && !ports.registry(own.project ?? project)?.mayLeaveTo(own.id,environment);
    }
    /** Gives a thread more work. `isAllowed`: the user said yes to this message. `reopen`: the main session says that the user wants a thread back that they closed. */
    async function send(project: string, by: string, id: string, text: string, message: string, {isAllowed = false,reopen = false} = {}) {
        const thread = await find(project,id), isAsked = thread.tool === "antigravity", {session:from} = thread.from;
        const registryOf = () => ports.registry(from?.project ?? thread.from.talk?.project ?? project);
        const repeated = thread.work?.order === message ? isAsked ? "received" : registryOf()?.reached(message) : undefined;
        if (repeated !== undefined && repeated !== "undeliverable") return {thread:thread.id,state:"sent before"};
        if (thread.app) throw new ThreadError("unsupported","Only the desktop app of this tool opens this conversation. Start a new thread, and give it what it needs to know from thread_read.");
        if (thread.unopenable) throw new ThreadError("unsupported","The tool in the container no longer has this conversation, so nothing can go on there. Start a new thread, and give it what it needs to know from thread_read.");
        if (thread.empty) throw new ThreadError("unsupported","This session ended before any conversation began, so nothing can go on there. Start a new thread instead.");
        if (thread.gone) throw new ThreadError("unsupported","This conversation's file is gone, so nothing can go on there. Start a new thread instead.");
        if (thread.runs && from?.closed !== undefined) throw new ThreadError("conflict","The user is closing this thread right now, so nothing was sent. Tell the user what you wanted from it, and ask whether it should go on.");
        if (thread.closed && !reopen && !isAllowed) throw new ThreadError("conflict","The user closed this thread, so nothing was sent. If they want it to go on, or said so already, send it again with `reopen`. Otherwise tell them what you wanted from it, and ask.");
        if (isAsked && thread.runs && !thread.asked) throw new ThreadError("conflict","The user has this conversation open in a terminal, so nothing was sent. Ask the user to go on there or to end that session first.");
        if (isAsked && thread.runs) throw new ThreadError("conflict","It still works on the last question, and takes the next one after that. Wait until CCC reports its answer.");
        if (!isAsked && !takesMessages(thread.tool)) throw new ThreadError("unsupported","This tool takes no messages of CCC. The user can go on there, or you start a new thread and give it what it needs to know from thread_read.");
        if (thread.open && !thread.runs) throw new ThreadError("conversation-open","This conversation is open in another program. Ask the user to go on there or to close it first.");
        if (!isAllowed && await isBeyond(project,by,placeOf(thread.from).environment)) {
            if (await mayAsk(project,by,{thread:thread.id,title:thread.title,text,message}))
                return {thread:thread.id,state:"asked",next:"This thread works on the computer of the user, outside of your container. Nothing was sent yet: the user decides on a card in this conversation. Go on with what does not need it, or end your turn. CCC sends it after a yes, and tells you the decision."};
            throw new ThreadError("not-permitted","This thread works on the computer of the user, outside of your container, and you may not give work there. Nothing was sent. Tell the user, who can go on in that thread, or allow it to you: \"⋯\" at the top right of CCC, then \"메시지\", \"만들기 권한\", \"이 컴퓨터\".");
        }
        // One that works already takes no place of others.
        return thread.state === "working" ? hand() : room(project,thread.session,hand);
        async function hand(taken: (session: string) => void = () => undefined) {
            const handed = await ports.hand(project,thread.from,text);
            if (isAsked) {
                const session = await ports.ask(project,thread.from,handed,message);
                store(project).update(s => { give(s,thread.keys,{session,at:now(),order:message}); });
                taken(session);
                ports.changed(project);
                return {thread:thread.id,state:"asked. CCC wakes you with its answer"};
            }
            // The folder of an earlier conversation may only be connected now.
            const registry = registryOf();
            if (!registry) throw new ThreadError("not-found","Sessions of this project cannot be reached now.");
            const session = thread.runs ? thread.session! : await ports.resume(project,thread.from,message);
            const earlier = structuredClone(noteOf(store(project).read(),thread.keys) ?? {});
            store(project).update(s => { give(s,thread.keys,{session,at:now(),order:message,...(thread.standing ? {before:wordsNow(thread.standing)} : {})}); });
            try { registry.instruct(session,handed,message); }
            catch (error) { store(project).update(s => { takeBack(s,thread.keys,message,earlier); }); throw error; }
            taken(session);
            ports.later(startup + 1000,() => { notice(project); });
            ports.changed(project);
            return {thread:thread.id,state:thread.runs ? "sent" : "opened again and sent"};
        }
    }
    /** Asks the user in the conversation of `by`. False: nobody can be asked there now. */
    async function mayAsk(project: string, by: string, wanted: Omit<Wish,"card" | "by">) {
        const own = await asking(project,by), cards = new Set(ports.asks(own.project ?? project,by).map(a => a.id));
        const open = store(project).read().wishes?.filter(w => w.by === by && cards.has(w.card)) ?? [];
        if (open.some(w => w.message === wanted.message)) return true;
        if (open.length >= limits.wishes) throw new ThreadError("limit","The user has not answered your earlier questions of this kind yet. Wait until CCC tells you their decision.");
        const wish: Wish = {...wanted,by,card:ports.id()};
        if (!question(project,own,wish)) return false;
        store(project).update(s => { s.wishes = [...s.wishes?.filter(w => w.by !== by || cards.has(w.card)) ?? [],wish]; });
        return true;
    }
    function forget(project: string, card: string) { store(project).update(s => { s.wishes = s.wishes?.filter(w => w.card !== card); }); }
    /** `answers.for`: "always" lets the session give work to this computer from now on, as its permissions on the page do. */
    function question(project: string, {id:by,project:place = project}: ListedSession, {card,thread,title,text,message}: Wish) {
        return ports.question(place,by,{id:card,tool:"thread_message",about:{thread:title,text:orderIn(text).text}},async ({allow,answers}) => {
            const registry = ports.registry(place), name = JSON.stringify(title), always = allow && answers?.for === "always";
            // If this cannot be stored, the user hears it and can answer again.
            if (always) registry?.letLeaveTo(by,"local");
            const what = !allow ? "The user does not want you to give this work to the thread " + name + ". Nothing was sent. Do not ask for it again. Go on without it, or say what you cannot do."
                : await send(project,by,thread,text,message,{isAllowed:true}).then(() => "The user allowed it, and your message was sent to the thread " + name + "." + (always ? " You may give work to threads on this computer from now on." : " This holds for this one message."),
                    (error: unknown) => { if (!(error instanceof CccError)) report(error); return "The user allowed your message to the thread " + name + ", but it could not be sent: " + (error instanceof Error ? error.message : String(error)); });
            forget(project,card);
            registry?.tell(by,what,answerTo(card));
        });
    }
    /** Does it if the user allows one more thread at work. Those that asked before and still open count, `itself` does not. */
    async function room<T>(project: string, itself: string | undefined, run: (taken: (session: string) => void) => Promise<T>): Promise<T> {
        const own: {session?: string} = {}, all = promised.get(project) ?? new Set<typeof own>(), before = [...all];
        promised.set(project,all.add(own));
        try {
            const {threads} = await look(project), {most} = store(project).read();
            const busy = new Set(threads.filter(t => t.runs && (t.state === "working" || t.state === "waiting") && t.work && t.session !== itself).map(t => t.session!));
            const open = before.filter(o => o.session === undefined ? all.has(o) : !busy.has(o.session)).length;
            if (busy.size + open >= most) throw new ThreadError("limit",busy.size + open + " of your threads are at work, and the user allows " + most + " at a time. Nothing was started. Wait until CCC reports that one is done, and tell the user that this waits.");
            return await run(session => { own.session = session; });
        } finally { all.delete(own); }
    }
}
export type FoundThread = Found;
export type Threads = ReturnType<typeof createThreads>;
