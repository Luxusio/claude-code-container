import { family, homeId } from "../../src/project/domain/home.js";
import { talkRuntimes } from "../../src/agent/domain/conversation.js";
import { notifyShown, registerShown } from "../app/attend";
import { RequestError, type App, type Send } from "../app/contract";
import { arrange, keepFocus, keepPut, setText } from "../app/dom";
import { placeIn, placeOfCheckout } from "../app/family";
import { placeMark } from "../sessions/parts/session";
import { register } from "../app/errors";
import { page } from "../app/page";
import { createReading } from "../app/reading";
import { toolFor, type Tool } from "../app/tool";
import type { Project, Session } from "../app/store";
import { lastChoice } from "../sessions/last-choice";
import type { FoundTalk } from "../sessions/past";
import { nameOf, sessionState, shortAgo, toolName } from "../sessions/parts/state";
import { archiveTalk } from "../sessions/talk-archive";
import { olderWords, onArchive, openTalk } from "../sessions/talks";
import { lacksContainer } from "../sessions/place";
import { openPrepared } from "../sessions/prepared";
import { startSession, undecided } from "../sessions/start";
import { complete, sessionMenu } from "../sessions/menu";
import { reopenSession } from "../sessions/stop";
import { answerAsk, askCard } from "../talk/ask";
import { choose } from "../talk/choice";
import { createTalk, type Opening } from "../talk/view";
import { bare, button, empty, h, iconButton, loading as loadingView, menu, restFocus, select, setButton, time, type MenuItem } from "../ui";
import { contextMenu } from "../ui/context";
import { toggle } from "../ui/atoms/toggle";
import { toolIcon } from "../ui/atoms/icon";
import { setTip } from "../ui/atoms/tip";
import { tabs } from "../ui/molecules/tabs";
import { pressing } from "../ui/organisms/late";
import { continuesMain, groups, isElsewhere, lineOf, isAsked, madeBy, mainIdOf, matchesMain, placeOfThread, stateWords, talksHere, terminalsOf, wordOf, type Read, type ShownThread } from "./model";
import "./view.css";

register("threadSay",{
    "conversation-open":"이 대화는 다른 프로그램에서 열려 있습니다. 거기서 계속하거나 먼저 종료하세요.",
    "conversation-gone":"이 대화의 기록이 더 이상 없습니다. 새 대화를 시작하거나 다른 대화를 고르세요.",
    "conversation-unknown":"이 세션에서 대화가 시작되기 전에 종료되어 이어갈 수 없습니다. 새 스레드를 열어 다시 말하세요.",
    "main-changed":"다른 창에서 메인 대화가 바뀌었습니다. 바뀐 대화를 확인한 뒤 다시 보내세요.",
    "not-found":"이 스레드를 찾을 수 없습니다. 목록을 새로 읽으세요.",
});
register("threadFinish",{
    invalid:"이어갈 수 없는 대화는 완료로 표시할 수 없습니다. 더 쓰지 않으면 보관하세요.",
});
type ContainerPlace = Partial<{checkout: string; profile: string}>;
type Tab = "threads" | "decisions" | "about";
interface Kept { shown?: Opening["shown"]; entries: Opening["entries"]; more: boolean; readable: boolean }
/** What the user looks at in one project. It stays while they look at another one. */
interface Place { tab: Tab; thread?: string; done: boolean; tool?: Tool; /** Tool last drawn in the picker so `say` always sends the shown value. */ drawnTool?: Tool; /** On a narrow screen only one of the two sides fits. */ side: boolean; /** `thread` as it was last listed. */ seen?: ShownThread }

/** A project: its main conversation, and beside it the threads. `about`: folders and settings of the project. */
export function createProjectTalk(app: App, about: (project: Project) => HTMLElement) {
    const {store} = page(), places = new Map<string,Place>(), kept = new Map<string,Kept>(), readAt = new Map<string,string>(), failedPast = new Set<string>(), copies = new Map<string,ReturnType<typeof startSession>>(), /** Sessions that are a copy. Their tool writes nothing before the first words. */ copied = new Set<string>();
    type ReadOutcome = {value: Read} | {error: unknown} | {aborted: true};
    const ownRead = new Map<string,Read>(), readingFor = new Map<string,Promise<ReadOutcome>>(), ensureInflight = new Map<string,Promise<Read | undefined>>(), readSeq = new Map<string,number>(), readDone = new Map<string,number>();
    const nextSeq = (of: string) => { const n = (readSeq.get(of) ?? 0) + 1; readSeq.set(of,n); return n; };
    const closed = new AbortController(), activePrepares = new Set<() => void>(), pastMain = new Map<string,string>();
    const lastMain = new Map<string,{session?: string; conversation?: string}>();
    let project: Project | undefined, visible = false, disposed = false, read: Read | undefined, drawnAbout = "", focusMain = false;
    let shownMain: Session | undefined, shownThread: Session | undefined, lastShown = "";
    const place = () => { const id = project?.id ?? "", found = places.get(id) ?? {tab:"threads",done:false,side:false}; places.set(id,found); return found; };
    const current = () => { const {thread} = place(); return thread === undefined ? undefined : read?.threads.find(t => t.id === thread || t.session === thread); };
    /** The project itself, and those that were made for other working trees of its repository. */
    const familyOf = (of?: string) => of ? family(of,store.projects()) : [];
    const all = () => familyOf(project?.id);
    /** Not one whose terminal is still being opened: nothing can be read from it yet. */
    const sessionOf = (id?: string, of = project?.id): Session | undefined => familyOf(of).map(p => store.session(p,id)).find(s => s?.source === "ccc");
    const inTerminal = (id?: string) => { const own = sessionOf(id); if (!id || !own) return; choose(id,"terminal"); app.select({project:own.project,session:id}); };
    const placeOf = (thread: ShownThread) => { const own = sessionOf(thread.session); return own ? placeOfCheckout(store.project(own.project),own.refs.cwdRef) : thread.folder && placeIn(thread.folder); };
    /** Reflects local store `session.closed` immediately before the next `threadRead` arrives. */
    const withClosing = (thread: ShownThread): ShownThread =>
        thread.runs && !thread.closed && sessionOf(thread.session)?.closed !== undefined ? {...thread,closed:true as const} : thread;

    /** One box for each conversation whose container is being prepared. Main cards sit in main; thread cards sit inside the open thread. */
    const preparing = h("div",{class:"thread-preparing"}), threadPreparing = h("div",{class:"thread-preparing"}), asked = h("div",{class:"thread-asks",hidden:true}), warning = h("p",{class:"ui-quiet thread-other",hidden:true});
    const cardsOf = (steps: Parameters<typeof madeBy>[0]) => {
        const made = madeBy(steps,(read?.threads ?? []).map(withClosing));
        return made.length ? {key:JSON.stringify(made.map(m => [m.title,m.thread?.id,m.thread?.state,m.thread && wordOf(m.thread)])),elements:() => made.map(({thread,title,how}) => threadCard(title,how,thread))} : undefined;
    };
    const sourceOf = (session: string) => {
        const thread = read?.threads.find(t => t.session === session || t.id === session), of = project;
        return thread && of && talksHere(thread) ? {title:thread.title || toolName(thread.tool),say:(id: string, text: string) => app.change({about:"보낸 말",of:{project:of.id},shown:() => project?.id === of.id,done:() => undefined,run:send => say(send,of.id,{thread:thread.id},id,text)})} : undefined;
    };
    const talk = createTalk(app,{above:h("div",{class:"thread-above"},preparing,asked),below:warning,terminal:() => inTerminal(read?.main?.session),changed() { /* It is always on screen here. */ },session:id => sessionOf(id),cards:cardsOf,source:sourceOf});
    const askedNote = h("p",{class:"ui-quiet thread-other",hidden:true},"Antigravity는 여기서 한 번에 한 가지만 답하고, 허락이 필요한 일은 하지 않습니다. 그런 일은 터미널에서 이어가세요.");
    const beside = createTalk(app,{above:threadPreparing,below:askedNote,terminal:() => inTerminal(current()?.session),changed() { /* as above */ },session:id => sessionOf(id),cards:cardsOf,source:sourceOf});
    const names: Record<Tool,string> = {claude:"Claude",codex:"Codex"};
    const tool = select((["claude","codex"] as const).map(t => ({value:t,label:names[t],logo:t})),{quiet:true,label:"메인 대화의 AI",onchange(value) {
        const next = value as Tool;
        if (continuesMain(read?.main) && read!.main!.tool === next) delete place().tool;
        else place().tool = next;
        draw();
    }});
    const mainLog = () => talk.root.querySelector<HTMLElement>('[role="log"]')!;
    const besideLog = () => beside.root.querySelector<HTMLElement>('[role="log"]')!;
    /** On a narrow screen the other side takes the place of this one, and the button that was pressed goes. */
    const turn = (isSide: boolean) => { place().side = isSide; draw(); restFocus(isSide ? side : mainLog()); };
    const toSide = button("스레드",() => { turn(true); },{kind:"quiet",data:{action:"threads"}});
    const failedPlace = h("div",{hidden:true});
    const main = h("section",{class:"thread-main",ariaLabel:"메인 대화"},h("div",{class:"thread-narrow"},toSide),talk.root);


    const list = h("div",{class:"thread-list"}), decisions = h("div",{class:"thread-list",hidden:true}), folder = h("div",{class:"thread-about",hidden:true}), panel = h("div",{class:"thread-panel"},failedPlace,list,decisions,folder);
    const choice = tabs("프로젝트",[{id:"threads",label:"스레드"},{id:"decisions",label:"결정 사항"},{id:"about",label:"정보"}],{panel,onselect(id) { place().tab = id as Tab; draw(); }});
    const back = () => iconButton("messages","메인 대화 보기",() => { turn(false); },{data:{action:"main"}});
    const overview = h("div",{class:"thread-overview"},h("header",{},choice.root,button("새 스레드",() => page().newSession(project!.id),{icon:"plus",kind:"quiet",data:{action:"new-session"}}),h("span",{class:"thread-narrow"},back())),panel);
    // Its back button and menu stay in place while the words between them change.
    const headBack = iconButton("back","스레드 목록",() => { delete place().thread; draw(); },{data:{action:"thread-list"}});
    const headMore = iconButton("more","스레드 더보기",undefined,{data:{action:"thread-more"}}), head = h("header",{class:"thread-head"},headBack,headMore,h("span",{class:"thread-narrow"},back()));
    menu(headMore,() => { const latest = current(); return latest ? actions(latest) : []; });
    const threadLoading = h("div",{hidden:true});
    const open = h("div",{class:"thread-open",hidden:true},head,threadLoading,beside.root);
    const side = h("aside",{class:"thread-side",ariaLabel:"스레드"},overview,open);
    const root = h("div",{class:"threads"},main,side);
    const paneVisible = (el: HTMLElement) => typeof el.checkVisibility === "function" ? el.checkVisibility() : !el.hidden;
    const visibleSessions = () => {
        if (!visible || !project) return [];
        const found: {project: string; session: string}[] = [];
        if (shownMain && paneVisible(main)) found.push({project:shownMain.project,session:shownMain.id});
        if (shownThread && !open.hidden && paneVisible(open)) found.push({project:shownThread.project,session:shownThread.id});
        return found;
    };
    const offShown = registerShown(visibleSessions);
    const resizer = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
        if (project && visible) showPrepared();
        const next = JSON.stringify(visibleSessions());
        if (next === lastShown) return;
        lastShown = next;
        notifyShown();
    }) : undefined;
    resizer?.observe(root);

    function syncMainRoom(of: string, value: Read) {
        const next = value.main ? {session:value.main.session,conversation:value.main.talk?.id ?? value.main.conversation} : undefined;
        const prev = lastMain.get(of);
        const nextSession = next?.session, ownSession = sessionOf(nextSession,of);
        const sameConversation = !prev || (!!next && (
            (prev.session !== undefined && (prev.session === nextSession || ownSession?.restored === prev.session))
            || (prev.conversation !== undefined && prev.conversation === next.conversation)
        ));
        if (next) lastMain.set(of,next); else lastMain.delete(of);
        talk.prune("main " + of,own => own.session === undefined
            || (nextSession !== undefined ? (own.session === nextSession || ownSession?.restored === own.session)
                : !!next && sameConversation),!sameConversation,id => sessionOf(id,of)?.project ?? of,sameConversation);
    }
    function applyRead(of: string, value: Read) {
        ownRead.set(of,value);
        if (continuesMain(value.main) && places.get(of)?.tool === value.main!.tool) delete places.get(of)!.tool;
        syncMainRoom(of,value);
        // A new conversation gets its own id with the first answer of its tool. What was written for it goes along.
        const at = places.get(of);
        for (const thread of value.threads) {
            const {id,session} = thread;
            if (session !== undefined && session !== id) {
                beside.move("thread " + session,"thread " + id);
                if (at?.thread === session) at.thread = id;
                for (const w of waiting) if (w.talk === "thread " + session) w.talk = "thread " + id;
                for (const box of [...preparing.children,...threadPreparing.children]) if ((box as HTMLElement).dataset.talk === "thread " + session) (box as HTMLElement).dataset.talk = "thread " + id;
            }
            if (at?.thread !== undefined && (id === at.thread || session === at.thread)) at.seen = thread;
        }
    }
    const reading = createReading(app), threads = reading.reader<string,Read>({
        of:() => project?.id,place:failedPlace,waiting:"",
        read(id,signal) {
            const seq = nextSeq(id), req = app.request<Read>("threadRead",{project:id},signal);
            const guarded = req.then(async value => {
                if (signal.aborted) return value;
                if (readSeq.get(id) === seq) {
                    ownRead.set(id,value);
                    readDone.set(id,(readDone.get(id) ?? 0) + 1);
                    return value;
                }
                let seen: Promise<Read | undefined> | undefined;
                while (!signal.aborted && readSeq.get(id) !== seq) {
                    const newer = ensureInflight.get(id);
                    if (newer && newer !== seen) {
                        seen = newer;
                        const seqBefore = readSeq.get(id);
                        try { await newer; }
                        catch (error) {
                            if (signal.aborted) return value;
                            if (readSeq.get(id) === seqBefore) throw error;
                        }
                        const authoritative = ownRead.get(id);
                        if (authoritative && (!ensureInflight.has(id) || ensureInflight.get(id) === newer)) return authoritative;
                        continue;
                    }
                    const latest = ownRead.get(id);
                    if (latest) return latest;
                    const freshSeq = nextSeq(id), fresh = await app.request<Read>("threadRead",{project:id},signal);
                    if (signal.aborted) return fresh;
                    if (readSeq.get(id) === freshSeq) {
                        ownRead.set(id,fresh);
                        readDone.set(id,(readDone.get(id) ?? 0) + 1);
                        return fresh;
                    }
                    const after = ownRead.get(id);
                    if (after) return after;
                }
                return value;
            });
            const tracked: Promise<ReadOutcome> = guarded.then(
                value => {
                    if (!disposed && !signal.aborted && project?.id === id) queueMicrotask(() => {
                        if (!disposed && !signal.aborted && project?.id === id && settings?.of === id && !pressed()) settings.draw();
                    });
                    return signal.aborted ? {aborted:true} : {value};
                },
                error => {
                    if (!disposed && !signal.aborted && project?.id === id) queueMicrotask(() => { if (!disposed && project?.id === id) draw(); });
                    return signal.aborted ? {aborted:true} : {error};
                },
            );
            readingFor.set(id,tracked);
            void tracked.finally(() => { if (readingFor.get(id) === tracked) readingFor.delete(id); });
            return guarded;
        },
        draw(value) {
            read = value;
            if (value && project) applyRead(project.id,value);
            draw();
        },
        events:["thread.changed","conversation.archived","session.*","agent.*","task.*","inbox.changed","delegate.*","project.*"],about:e => !e.project || all().includes(e.project),
        // Conversations that began in another program report nothing.
        every:60_000,
    });
    const life = reading.panel({});
    /** Waits for the real state of a project so nothing is sent to a guessed AI tool before threadRead answers. */
    async function ensureRead(of: string, fresh = false): Promise<Read> {
        const startDone = readDone.get(of) ?? 0;
        const isFreshEnough = () => !fresh || (readDone.get(of) ?? 0) > startDone;
        let seenRead: Promise<ReadOutcome> | undefined, started = false;
        for (; ;) {
            if (disposed) throw new RequestError("aborted","The panel was closed.");
            if (!fresh || started) {
                const cached = ownRead.get(of);
                if (cached && isFreshEnough()) return cached;
                const shared = ensureInflight.get(of);
                if (shared) {
                    const awaited = await shared;
                    if (disposed) throw new RequestError("aborted","The panel was closed.");
                    if (awaited && isFreshEnough()) return awaited;
                    if (ensureInflight.get(of) !== shared) continue;
                }
                const inflight = readingFor.get(of);
                if (inflight && inflight !== seenRead) {
                    seenRead = inflight;
                    const outcome = await inflight;
                    if (disposed) throw new RequestError("aborted","The panel was closed.");
                    if ("value" in outcome && isFreshEnough()) return outcome.value;
                    if ("error" in outcome) throw outcome.error;
                    continue;
                }
            }
            if (disposed) throw new RequestError("aborted","The panel was closed.");
            started = true;
            const seq = nextSeq(of), req = app.request<Read>("threadRead",{project:of});
            const tracked: Promise<Read | undefined> = req.then(value => {
                if (disposed) return value;
                if (readSeq.get(of) === seq) {
                    readDone.set(of,(readDone.get(of) ?? 0) + 1);
                    applyRead(of,value);
                    if (project?.id === of) { read = value; threads.know(value); draw(); }
                    return value;
                }
                return undefined;
            });
            ensureInflight.set(of,tracked);
            let result: Read | undefined;
            try { result = await tracked; }
            finally { if (ensureInflight.get(of) === tracked) ensureInflight.delete(of); }
            if (disposed) throw new RequestError("aborted","The panel was closed.");
            if (result !== undefined) return result;
            const newerEnsure = ensureInflight.get(of);
            if (newerEnsure) {
                const awaited = await newerEnsure;
                if (disposed) throw new RequestError("aborted","The panel was closed.");
                if (awaited && isFreshEnough()) return awaited;
            }
            const newerRead = readingFor.get(of);
            if (newerRead && newerRead !== seenRead) {
                seenRead = newerRead;
                const outcome = await newerRead;
                if (disposed) throw new RequestError("aborted","The panel was closed.");
                if ("value" in outcome && isFreshEnough()) return outcome.value;
                if ("error" in outcome) throw outcome.error;
            }
        }
    }
    const clearFailedPast = () => {
        if (!failedPast.size) return;
        for (const id of failedPast) readAt.delete(id);
        failedPast.clear();
    };
    const refreshThreads = () => {
        clearFailedPast();
        draw();
        return threads.refresh();
    };
    /** What is known of a conversation that no session shows. It is read again when it has gone on, wherever that was. */
    function past(of: string, thread: string, version: string) {
        const wanted = thread + " " + version;
        if (readAt.get(thread) === wanted) return kept.get(thread);
        readAt.set(thread,wanted);
        failedPast.delete(thread);
        const latest = () => readAt.get(thread) === wanted;
        void app.request<Kept>("threadTalk",{project:of,thread}).then(answer => { if (disposed || !latest()) return; kept.set(thread,answer); if (project?.id === of) draw(); },
            error => {
                if (disposed || !latest()) return;
                if (project?.id === of && visible) {
                    failedPast.add(thread);
                    draw();
                    app.failed(error,{again:() => { if (disposed) return; if (readAt.get(thread) === wanted) readAt.delete(thread); failedPast.delete(thread); draw(); }});
                } else readAt.delete(thread);
            });
        return kept.get(thread);
    }
    /** Whether it was done. */
    const change = async (what: string, action: string, params: object, ofId = project!.id, onDone?: (refreshed: boolean) => void) => {
        const of = {project:ofId};
        let afterWrite = 0;
        try {
            await threads.during(() => app.change({about:what,of,done:() => undefined,run:async send => {
                const res = await (action === "talkAnswer" ? answerAsk(app,send,{...of,...params}) : send(action,{...of,...params}));
                afterWrite = readDone.get(ofId) ?? 0;
                return res;
            }}));
            onDone?.((readDone.get(ofId) ?? 0) > afterWrite);
            return true;
        }
        catch (error) { if (!disposed) app.failed(error,{about:"‘" + what + "’:"}); return false; }
    };
    /** Its container does not run. It is prepared here, or the user chooses this computer. Resolves with that choice. */
    const syncPrepareFrom = (el: HTMLElement) => {
        const fromBtn = el.querySelector<HTMLElement>(".thread-from");
        if (!fromBtn) return;
        const id = el.dataset.talk?.slice(7), thread = id === undefined ? undefined : read?.threads.find(t => t.id === id || t.session === id);
        const label = thread?.title || (thread ? toolName(thread.tool) + " 대화" : "스레드");
        const key = (thread?.tool ?? "") + "\0" + label;
        if (fromBtn.dataset.shown === key) return;
        fromBtn.dataset.shown = key;
        fromBtn.replaceChildren(...[thread && toolIcon(thread.tool),h("b",{class:"clip"},label),h("small",{},"컨테이너 준비")].filter(Boolean) as Node[]);
    };
    const showPrepared = () => {
        const at = place(), active = current() ?? (at.seen && [at.seen.id,at.seen.session].includes(at.thread) ? at.seen : undefined);
        const shownThreadKey = active ? "thread " + active.id : at.thread !== undefined ? "thread " + at.thread : undefined;
        const threadInView = !open.hidden && paneVisible(open);
        for (const box of [...preparing.children,...threadPreparing.children]) {
            const el = box as HTMLElement, isThread = !!el.dataset.talk?.startsWith("thread ");
            if (el.dataset.project !== project?.id) { el.hidden = true; continue; }
            const focused = document.activeElement as HTMLElement | null, held = focused && el.contains(focused) ? focused : undefined;
            if (!isThread) {
                if (el.parentElement !== preparing) keepPut(preparing,el);
                el.hidden = false;
                if (held && document.activeElement !== held) held.focus({preventScroll:true});
                continue;
            }
            const fromBtn = el.querySelector<HTMLElement>(".thread-from");
            if (threadInView && el.dataset.talk === shownThreadKey) {
                if (el.parentElement !== threadPreparing) keepPut(threadPreparing,el);
                if (fromBtn) fromBtn.hidden = true;
            } else {
                if (el.parentElement !== preparing) keepPut(preparing,el);
                syncPrepareFrom(el);
                if (fromBtn) fromBtn.hidden = false;
            }
            el.hidden = false;
            if (held) {
                const hidden = held.hidden || Boolean(fromBtn?.hidden && fromBtn.contains(held));
                if (hidden) restFocus(el);
                else if (document.activeElement !== held) held.focus({preventScroll:true});
            }
        }
    };
    /** What waits for a container. All that is said in a conversation meanwhile waits for the same answer. `held`: only the user can decide how it goes on. */
    type Waiting = {project: string; shownFor: string; talk: string; tool: string; checkout: string; canMove: boolean; profiles: Set<string>; held: boolean; choice: Promise<boolean>};
    const waiting = new Set<Waiting>();
    const isHeld = (talk: string) => [...waiting].some(w => w.held && w.talk === talk);
    const prepOf = (thread: ShownThread): "" | "held" | "preparing" => {
        const hits = [...waiting].filter(w => w.shownFor === project?.id && (w.talk === "thread " + thread.id || thread.session !== undefined && w.talk === "thread " + thread.session));
        return !hits.length ? "" : hits.some(w => w.held) ? "held" : "preparing";
    };
    const sameWaiting = (w: Waiting, projectId: string, talk: string, tool: string, checkout: string, canMove: boolean, profile: string) =>
        w.project === projectId && w.talk === talk && w.tool === tool && w.checkout === checkout && w.canMove === canMove && w.profiles.has(profile);
    function prepared(of: Project, shownFor: string, talk: string, at: ContainerPlace, canMove: boolean, tool = ""): Promise<boolean> {
        const checkout = at.checkout ?? (of.checkouts.find(c => c.state === "ready") ?? of.checkouts[0])?.id ?? "";
        const initialProfile = at.profile ?? "";
        const known = [...waiting].find(w => sameWaiting(w,of.id,talk,tool,checkout,canMove,initialProfile));
        if (known) return known.choice;
        const own: Waiting = {project:of.id,shownFor,talk,tool,checkout,canMove,profiles:new Set([initialProfile]),held:false,choice:Promise.resolve(false)};
        waiting.add(own);
        own.choice = (async () => {
            const profile = at.profile ?? (await app.request("environmentList",{project:of.id})).effective.profile ?? "default";
            if (disposed) throw new RequestError("aborted","The view was closed.");
            if (!own.profiles.has(profile)) {
                const existing = [...waiting].find(w => w !== own && sameWaiting(w,of.id,own.talk,tool,checkout,canMove,profile));
                if (existing) { waiting.delete(own); return existing.choice; }
                own.profiles.add(profile);
            }
            return prepare(of,shownFor,own.talk,{project:of.id,checkout,profile},canMove,own,tool);
        })().finally(() => { waiting.delete(own); if (!disposed) draw(); });
        return own.choice;
    }
    async function prepare(of: Project, shownFor: string, talkKey: string, place: {project: string; checkout: string; profile: string}, canMove: boolean, own: {held: boolean}, tool = ""): Promise<boolean> {
        const {createContainer,said} = await import("../sessions/container");
        if (disposed) throw new RequestError("aborted","The view was closed.");
        const isThread = talkKey.startsWith("thread "), host = isThread ? threadPreparing : preparing;
        return new Promise<boolean>((done,failed) => {
            let tried = false, finished = false;
            const looks = h("p",{class:"ui-quiet",attrs:{role:"status"}},"컨테이너를 확인하는 중입니다.");
            const box = h("div",{class:"thread-prepare"});
            const end = (run: () => void) => {
                if (finished) return;
                finished = true;
                activePrepares.delete(cancel);
                const had = box.contains(document.activeElement);
                const inThreadHost = box.parentElement === threadPreparing;
                own.held = false;
                container.end();
                box.remove();
                run();
                if (!disposed) {
                    draw();
                    if (had) restFocus(inThreadHost ? besideLog() : mainLog());
                }
            };
            const cancel = () => { end(() => { failed(new RequestError("aborted","The view was closed.")); }); };
            activePrepares.add(cancel);
            const container = createContainer(app,of.name,() => place,() => place,{after:"준비되면 보냅니다.",changed({state}) {
                looks.hidden = state !== "checking";
                const isHeld = state === "blocked" || state === "checking" && own.held;
                if (isHeld !== own.held) { own.held = isHeld; draw(); }
                if (tried && state === "ready") end(() => { done(false); });
                // They have asked for another look, and it would only have to be prepared.
                else if (tried && state === "prepare") go();
            },local:() => { end(() => { done(true); }); }});
            const about = h("p",{class:"ui-quiet"},(tool && Object.hasOwn(names,tool) ? names[tool as Tool] + " · " : "") + "AI가 일할 격리된 공간(Docker 컨테이너)이 준비되면 보냅니다." + (canMove ? " ‘이 컴퓨터에서 실행’은 그 공간 없이 바로 시작하고, AI가 내 권한으로 이 컴퓨터의 파일과 프로그램을 씁니다." : ""));
            const fromBtn = isThread ? bare({class:"thread-from",onclick:() => {
                const id = box.dataset.talk?.slice(7), target = id === undefined ? undefined : read?.threads.find(t => t.id === id || t.session === id);
                if (target) show(target);
            }}) : undefined;
            if (fromBtn) box.append(fromBtn);
            box.append(about,looks,container.root,button("보내지 않기",() => { end(() => { failed(new RequestError("aborted","The user did not want to send it.")); }); },{kind:"quiet"}));
            box.dataset.fixed = String(!canMove);
            box.dataset.project = shownFor;
            box.dataset.talk = talkKey;
            if (tool) box.dataset.tool = tool;
            host.append(box);
            draw();
            container.show(true);
            // A state that lasts says on the screen why, and what the user can do about it.
            function go() {
                tried = false;
                void container.ensure().then(
                    () => { if (box.parentNode) end(() => { done(false); }); },
                    error => {
                        if (!box.parentNode) return;
                        if (error === said) { tried = true; return; }
                        end(() => { failed(error); });
                    },
                );
            }
            go();
        });
    }
    /** The user goes on in a conversation. The answer names the session that shows it from now on. */
    async function say(send: Send, of: string, params: {thread?: string}, requestId: string, text: string) {
        let chosen: Tool | undefined, seenMain: string | undefined, seenSession: string | undefined;
        if (params.thread === undefined) {
            const known = await ensureRead(of), hasMain = continuesMain(known?.main);
            seenMain = hasMain ? mainIdOf(known!.main!) : "";
            seenSession = hasMain ? known!.main!.session : undefined;
            const at = places.get(of);
            chosen = at?.tool
                ?? (known?.main?.tool === "claude" || known?.main?.tool === "codex" ? known.main.tool : undefined)
                ?? at?.drawnTool
                ?? toolOf(of,known);
        }
        const client = page().terminal?.client;
        const sentParams = {...params,...(chosen ? {tool:chosen} : {}),...(seenMain !== undefined ? {main:seenMain} : {}),...(seenSession ? {mainSession:seenSession} : {}),...(params.thread === undefined && client ? {client} : {})};
        const run = (here = false) => send<{session: string; project: string}>("threadSay",{project:of,...sentParams,requestId,text,...(here ? {here} : {})});
        const {session,project:opened} = await run().catch(async (error: unknown) => {
            const code = (error as {code?: string}).code;
            if (code === "main-changed" || code === "conversation-open" || code === "conversation-gone" || code === "conversation-unknown") {
                ownRead.delete(of);
                await (project?.id === of && visible ? threads.refresh() : ensureRead(of,true).catch(() => undefined));
                throw error;
            }
            if (!lacksContainer(code)) throw error;
            // The folder or main conversation may only be connected/updated now.
            ownRead.delete(of);
            await Promise.all([store.load(),project?.id === of && visible ? threads.refresh() : ensureRead(of,true).catch(() => undefined)]);
            const known = ownRead.get(of) ?? await ensureRead(of).catch(() => undefined);
            if (params.thread === undefined && known?.main?.session && !sessionOf(known.main.session,of))
                await Promise.all(familyOf(of).map(p => store.loadSessions(p).catch(() => undefined)));
            const mainRestored = known?.main?.session ? sessionOf(known.main.session,of)?.restored : undefined;
            if (params.thread === undefined && seenMain !== undefined && known && !matchesMain(known.main,seenMain,seenSession,mainRestored))
                throw new RequestError("main-changed","다른 창에서 메인 대화가 바뀌었습니다. 바뀐 대화를 확인한 뒤 다시 보내세요.",undefined,{kind:"state",action:"threadSay"});
            if (params.thread === undefined && known?.main && (chosen === undefined || known.main.tool === chosen)) {
                if (known.main.gone)
                    throw new RequestError("conversation-gone","이 대화의 기록이 더 이상 없습니다. 새 대화를 시작하거나 다른 대화를 고르세요.",undefined,{kind:"state",action:"threadSay"});
                if (known.main.open && !known.main.runs)
                    throw new RequestError("conversation-open","이 대화는 다른 프로그램에서 열려 있습니다. 거기서 계속하거나 먼저 종료하세요.",undefined,{kind:"state",action:"threadSay"});
            }
            const thread = params.thread === undefined ? undefined : known?.threads.find(t => t.id === params.thread || t.session === params.thread);
            // With another tool a new main conversation begins, wherever the one so far works.
            // A main session that exited before starting a conversation has nothing to continue, so it can move to this computer.
            const goesOn = params.thread === undefined && continuesMain(known?.main) && !known!.main!.gone && (chosen === undefined || known!.main!.tool === chosen) ? known!.main : undefined;
            const targetSession = sessionOf(thread?.session ?? goesOn?.session,of), refs = targetSession?.refs;
            const own = store.project(thread?.project ?? targetSession?.project ?? of);
            if (!own) throw error;
            const talkKey = params.thread === undefined ? "main " + of : "thread " + (thread?.id ?? params.thread);
            return run(await prepared(own,of,talkKey,thread?.talk ?? goesOn?.talk ?? (refs ? {checkout:refs.cwdRef,profile:refs.profile} : {}),params.thread === undefined && !goesOn,params.thread === undefined ? chosen ?? "" : ""));
        });
        if (params.thread === undefined) talk.bind("main " + of,requestId,session);
        let refreshed = false;
        try {
            if (!store.project(opened)) await store.load().catch(() => undefined);
            await store.loadSessions(opened).catch(() => undefined);
            if (disposed) return session;
            const doneBefore = readDone.get(of) ?? 0;
            refreshed = project?.id === of && visible
                ? (await threads.refresh()) && (readDone.get(of) ?? 0) > doneBefore
                : await ensureRead(of,true).then(r => !!r && (readDone.get(of) ?? 0) > doneBefore,() => false);
        } finally {
            if (refreshed && params.thread === undefined && chosen !== undefined && places.get(of)?.tool === chosen) {
                delete places.get(of)!.tool;
                if (project?.id === of) draw();
            }
        }
        return session;
    }

    function threadCard(title: string, how: "started" | "sent", thread?: ShownThread) {
        const shown = thread && withClosing(thread);
        return bare({class:"thread-card",disabled:!shown,data:shown ? {thread:shown.id} : {},onclick:() => shown && show(shown)},
            shown ? toolIcon(shown.tool) : h("i",{attrs:{"aria-hidden":"true"}}),h("b",{class:"clip"},title || (shown ? toolName(shown.tool) + " 대화" : "")),h("small",{class:shown && placeOfThread(shown) === "waiting" ? "thread-waits" : ""},shown ? (how === "sent" ? "하던 스레드 · " : "") + wordOf(shown) : "시작함"));
    }
    /** Goes on in the program itself. */
    function openThere(thread: ShownThread) {
        const own = sessionOf(thread.session), ownProject = store.project(thread.project ?? project?.id) ?? project;
        if (thread.session && !thread.talk && !isAsked(thread)) return ownProject && app.select({project:thread.project ?? ownProject.id,session:thread.session});
        if (!thread.talk && !own) return;
        const at = thread.talk ?? {runtime:own!.refs.runtime,environment:own!.refs.environment as "local" | "docker",profile:own!.refs.profile ?? "default",checkout:own!.refs.cwdRef};
        const {folder} = thread, talk = {...at,id:thread.id,at:thread.at,title:thread.title || undefined,...(thread.app ? {app:true as const} : {}),...(thread.unopenable ? {unopenable:true as const} : {}),...(thread.open ? {open:true as const} : {})};
        if (folder) return void openTalk(app,{...folder,talks:[]},talk).catch(error => { if (!disposed) app.failed(error); });
        const checkout = talk.checkout ?? (ownProject?.checkouts.find(c => c.state === "ready") ?? ownProject?.checkouts[0])?.id;
        if (!ownProject || !checkout) return;
        return void import("../sessions/past").then(({continueTalk}) => disposed ? undefined : continueTalk(app,ownProject,{...talk,checkout})).catch(error => { if (!disposed) app.failed(error); });
    }
    /** For a conversation that another program has open. */
    function waysOn(thread: ShownThread) {
        const again = {label:"다시 확인",run:refreshThreads}, {talk:at} = thread;
        if (at?.checkout === undefined) return [again];
        const {runtime,environment,profile,checkout} = at, shownProject = project!.id, of = thread.project ?? shownProject;
        const copyKey = JSON.stringify([of,thread.id,checkout,environment,runtime,profile]);
        // One wish opens one copy, also if its answer was lost.
        const start = copies.get(copyKey) ?? startSession({project:of,checkout,environment,runtime,profile,conversation:thread.id,copy:true});
        copies.set(copyKey,start);
        return [{label:"사본으로 이어가기",title:"지금까지의 대화를 복사해 새 스레드로 엽니다. 원래 대화는 그대로 둡니다.",async run() {
            try {
                const {value:made,told} = await openPrepared(app,{project:of,checkout,environment,profile},{title:"사본으로 이어가기",action:"이어가기"},start,
                    {about:"사본으로 이어가기",of:{project:of},shown:() => !disposed && visible && project?.id === shownProject && place().thread === thread.id,done:() => "사본을 새 스레드로 열었습니다."});
                if (!made) return;
                copies.delete(copyKey);
                copied.add(made.id);
                const refreshed = !disposed && project?.id === shownProject && visible ? await threads.refresh() : false;
                if (disposed || told) return;
                const onSource = project?.id === shownProject && place().thread === thread.id;
                if (refreshed && onSource && read?.threads.some(t => t.id === made.id || t.session === made.id)) {
                    place().thread = made.id;
                    draw(true);
                } else {
                    app.say(onSource ? "사본을 새 스레드로 열었습니다. 목록을 새로 읽어 확인하세요." : "사본을 새 스레드로 열었습니다.");
                }
            } catch (error) { if (!undecided(error)) copies.delete(copyKey); if (!disposed) app.failed(error); }
        }},again];
    }
    function show(thread: ShownThread) {
        if (!talksHere(thread)) return openThere(thread);
        if (failedPast.delete(thread.id)) readAt.delete(thread.id);
        Object.assign(place(),{thread:thread.id,side:true});
        draw(true);
    }
    function actions(rawThread: ShownThread): MenuItem[] {
        const thread = withClosing(rawThread);
        const own = sessionOf(thread.session), isDone = thread.state === "done", more = own ? sessionMenu(app,own).filter(i => i.data?.action !== "archive") : [];
        const raw = !own && thread.session !== undefined ? familyOf(project?.id).map(p => store.session(p,thread.session)).find(Boolean) : undefined;
        const talkOf = thread.talk && {...thread.talk,id:thread.id,at:thread.at,title:thread.title || undefined,...(thread.app ? {app:true as const} : {}),...(thread.unopenable ? {unopenable:true as const} : {})} as FoundTalk | undefined;
        const archiveBlocked = !own && !talkOf
            ? raw && raw.source !== "ccc" ? "다른 터미널의 세션은 여기서 보관할 수 없습니다."
                : !thread.session ? "지금은 보관할 수 없습니다. 목록을 새로 읽으세요." : ""
            : "";
        const elsewhere = isElsewhere(thread);
        return [
            {label:isDone ? "완료 표시 지우기" : "완료로 표시",blocked:thread.closed && thread.runs ? "닫는 중입니다." : !elsewhere && thread.state === "working" ? "일하는 중입니다." : !elsewhere && thread.state === "waiting" ? "답변을 기다립니다." : !isDone && thread.empty ? "대화가 시작되기 전에 끝난 세션입니다. 더 쓰지 않으면 보관하세요." : !isDone && thread.gone ? "대화 기록 파일이 없는 스레드입니다. 더 쓰지 않으면 보관하세요." : "",data:{action:"done"},run:() => change("스레드 표시","threadFinish",{thread:thread.id,done:!isDone})},
            ...(isAsked(thread) ? [{label:"터미널에서 이어가기",blocked:thread.runs ? "답을 기다리는 중입니다." : "",data:{action:"terminal"},run:() => { openThere(thread); }}] : own ? [{label:"터미널로 보기",data:{action:"terminal"},run:() => { inTerminal(own.id); }}] : []),
            {label:"보관",blocked:archiveBlocked,data:{action:"archive"},title:"목록에서 빼고 설정의 보관한 대화로 옮깁니다.",run:async () => {
                const ofProject = thread.project ?? project?.id;
                let target = own, loadedExternal = false;
                if (!target && !talkOf && thread.session && ofProject) {
                    await store.loadSessions(ofProject).catch(() => undefined);
                    target = sessionOf(thread.session,ofProject);
                    if (!target) {
                        const loaded = familyOf(ofProject).map(p => store.session(p,thread.session)).find(Boolean);
                        loadedExternal = !!loaded && loaded.source !== "ccc";
                    }
                }
                if (target) await complete(app,target,true);
                else if (talkOf && ofProject) await archiveTalk(app,talkOf,{project:ofProject,...(thread.talk!.checkout === undefined ? {} : {checkout:thread.talk!.checkout})});
                else app.say(loadedExternal ? "다른 터미널의 세션은 여기서 보관할 수 없습니다." : "세션 정보를 찾을 수 없어 보관하지 못했습니다. 목록을 새로 읽습니다.","error");
                await threads.refresh();
            }},
            ...more,
        ];
    }
    /** A row stays the same element while its thread changes, and with it the focus, an open menu and a click that has begun. */
    interface Row<T> { element: HTMLElement; set(next: T): void }
    function threadRow(thread: ShownThread): Row<ShownThread> {
        let own = "";
        const title = h("b",{class:"clip"}), name = h("span",{class:"thread-name"},title), line = h("small",{class:"clip thread-line"}), more = iconButton("more","더보기",undefined,{data:{action:"thread-more"}});
        const mark = toolIcon(thread.tool), open = bare({class:"thread-main-button",onclick:() => show(thread)});
        const element = contextMenu(h("div",{class:"thread-row"},open,more),() => actions(thread));
        menu(more,() => actions(thread));
        return {element,set(next) {
            thread = next;
            const shown = withClosing(next), {state} = shown, isClosing = !!(shown.closed && shown.runs), elsewhere = isElsewhere(shown), prep = prepOf(shown), words = lineOf(shown), prepText = prep === "held" ? "컨테이너 준비 필요" : prep === "preparing" ? "컨테이너 준비 중" : "";
            const shownWords = prepText ? (words ? prepText + " · " + words : prepText) : words;
            const effectiveState = isClosing ? "closing" : elsewhere ? "elsewhere" : prep === "held" ? "waiting" : state;
            const called = next.title || toolName(next.tool) + " 대화", place = placeOf(next), ago = shortAgo(next.at), now = JSON.stringify([next.id,effectiveState,prep,wordOf(shown),shownWords,called,place?.text,place?.tip,ago,next.steps]);
            if (now === own) return;
            own = now;
            element.dataset.state = effectiveState;
            open.dataset.thread = next.id;
            setTip(open,[toolName(next.tool),called,shownWords,place?.tip].filter(Boolean).join("\n"));
            open.ariaLabel = [called,place?.text,toolName(next.tool),wordOf(shown),shownWords].filter(Boolean).join(", ");
            setButton(more,{label:called + " 더보기"});
            setText(title,called);
            // The title stays where it is, because a click ends where it began.
            arrange(name,[title,...[placeMark(place)].filter(m => m !== undefined)]);
            const dotState = isClosing || elsewhere ? undefined : effectiveState === "waiting" || state === "working" ? effectiveState : prep === "preparing" ? "working" : undefined;
            const at = dotState ? h("i",{class:"dot " + dotState,attrs:{"aria-hidden":"true"}}) : h("small",{},ago);
            arrange(open,[mark,name,at,line]);
            setText(line,shownWords + (!isClosing && !elsewhere && next.steps && state === "working" ? " · " + next.steps.done + "/" + next.steps.all : ""));
        }};
    }
    const terminals = () => all().flatMap(p => terminalsOf(store.sessions(p),read?.threads ?? []));
    function terminalRow(s: Session): Row<Session> {
        const name = h("b",{class:"clip"}), state = h("small");
        return {element:contextMenu(h("div",{class:"thread-row"},bare({class:"thread-main-button",data:{thread:s.id},onclick:() => { app.select({project:s.project,session:s.id}); }},toolIcon(s.refs.runtime),name,state)),() => sessionMenu(app,s)),
            set(next) { s = next; setText(name,nameOf(s).name); setText(state,s.source === "external" ? "다른 터미널" : sessionState(s).label); }};
    }
    const threadRows = new Map<string,Row<ShownThread>>(), terminalRows = new Map<string,Row<Session>>(), decisionCards = new Map<string,{key: string; element: HTMLElement}>();
    const headings = new Map<string,HTMLElement>(), heading = (of: keyof typeof stateWords | "terminal") => {
        const known = headings.get(of) ?? h("h2",{},of === "terminal" ? "터미널" : stateWords[of]);
        headings.set(of,known);
        return known;
    };
    const doneThreads = button("",() => { place().done = !place().done; draw(); },{kind:"quiet",data:{action:"done-threads"}});
    const loading = h("div",{class:"ui-loading",attrs:{role:"status"}},h("div",{class:"ui-skeleton",data:{shape:"rows"},attrs:{"aria-hidden":"true"}},...Array.from({length:4},() => h("i"))),h("p",{},"스레드를 불러오는 중"));
    const decisionsLoading = h("div",{class:"ui-loading",attrs:{role:"status"}},h("div",{class:"ui-skeleton",data:{shape:"rows"},attrs:{"aria-hidden":"true"}},...Array.from({length:4},() => h("i"))),h("p",{},"결정 사항을 불러오는 중"));
    const noThread = empty("아직 스레드가 없습니다. 메인 대화에서 할 일을 말하거나 새 스레드를 시작하세요."), noDecision = empty("대화에서 정한 것이 여기에 모입니다. 다른 스레드도 읽고 따릅니다.");
    const lacksSome = h("p",{class:"ui-quiet thread-missing"},"일부 기록을 읽지 못해 빠진 대화가 있을 수 있습니다."), hasOlder = h("p",{class:"ui-quiet thread-missing"},olderWords);
    /** Puts these in the list, which gets the focus if what had it is gone. */
    function put(into: HTMLElement, wanted: HTMLElement[]) {
        const focused = into.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
        arrange(into,wanted);
        if (!focused || document.activeElement === focused) return;
        if (focused.isConnected) focused.focus(); else restFocus(into);
    }
    /** Every one that is listed now, in the row that it had. */
    function rowsOf<T extends {id: string}>(all: T[], known: Map<string,Row<T>>, make: (one: T) => Row<T>, before: (one: T) => string | undefined = () => undefined) {
        const own = all.map(one => {
            const earlier = before(one), row = known.get(one.id) ?? (earlier === undefined ? undefined : known.get(earlier)) ?? make(one);
            row.set(one);
            return [one.id,row] as const;
        });
        known.clear();
        for (const [id,row] of own) known.set(id,row);
        return new Map(own);
    }
    function drawList() {
        if (!read) return void put(list,threads.failure() ? [] : [loading]);
        const {done} = place(), listed = read.threads.map(withClosing), rows = rowsOf(listed,threadRows,threadRow,t => t.session), others = rowsOf(project ? terminals() : [],terminalRows,terminalRow);
        put(list,[...(listed.length ? groups(listed).flatMap(({state,threads:own}) => {
            if (state !== "done") return [heading(state),...own.map(t => rows.get(t.id)!.element)];
            setButton(doneThreads,{label:stateWords.done + " " + own.length});
            doneThreads.ariaExpanded = String(done);
            return [doneThreads,...(done ? own.map(t => rows.get(t.id)!.element) : [])];
        }) : [noThread]),...(others.size ? [heading("terminal"),...[...others.values()].map(r => r.element)] : []),...(read.incomplete ? [lacksSome] : []),...(read.older ? [hasOlder] : [])]);
    }
    function decisionCard(d: Read["decisions"][number], ofId: string) {
        return h("article",{class:"thread-decision"},h("div",{},h("b",{},d.topic),h("p",{},d.text),h("small",{class:"ui-quiet"},d.thread ? d.thread + " · " : "",time(d.at))),iconButton("close","‘" + d.topic + "’ 결정 지우기",async () => {
            if (await app.confirm({title:"이 결정을 지울까요?",text:"다른 스레드가 더는 이 결정을 따르지 않습니다. 이미 읽은 스레드에는 직접 말해 주세요.",action:"지우기",signal:closed.signal}) && !disposed)
                await change("결정 지우기","threadForget",{decision:d.id},ofId);
        }));
    }
    function drawDecisions() {
        if (!read) return void put(decisions,threads.failure() ? [] : [decisionsLoading]);
        const all = read.decisions, ofId = project!.id;
        for (const d of all) { const key = JSON.stringify([ofId,d]); if (decisionCards.get(d.id)?.key !== key) decisionCards.set(d.id,{key,element:decisionCard(d,ofId)}); }
        for (const id of decisionCards.keys()) if (!all.some(d => d.id === id)) decisionCards.delete(id);
        put(decisions,all.length ? all.map(d => decisionCards.get(d.id)!.element) : [noDecision]);
    }
    /** The settings of one project. Those of another one have their own controls, so a late answer changes nothing there. */
    function mainSettings(of: string) {
        const number = () => String(read?.most ?? 3), isOn = () => !read?.stopped, isHere = () => settings === self && project?.id === of;
        let mostTurn = 0, mostBusy = false, onTurn = 0, onBusy = false, drawnMost = "", drawnOn = "";
        let heldMost: number | undefined, heldOn: number | undefined;
        // What is saved is shown, also after an answer that failed or got lost.
        const most = select(Array.from({length:8},(_,i) => ({value:String(i + 1),label:i + 1 + "개"})),{value:number(),label:"메인 대화가 동시에 맡기는 스레드",async onchange(value) {
            const turn = ++mostTurn;
            mostBusy = true;
            let ok = false, refreshed = false;
            try { ok = await change("스레드 수","threadLimit",{most:Number(value)},of,r => { refreshed = r; }); }
            finally {
                if (turn === mostTurn) {
                    mostBusy = false;
                    if (isHere() && read) {
                        if (ok && !refreshed) { heldMost = readDone.get(of) ?? 0; drawnMost = ""; }
                        else { heldMost = undefined; most.value = drawnMost = number(); }
                    } else {
                        heldMost = undefined;
                        drawnMost = "";
                    }
                }
            }
        }});
        const goesOn = toggle("스레드가 끝나면 스스로 이어서 일하기",{checked:isOn(),async onchange(on) {
            const turn = ++onTurn;
            onBusy = true;
            let ok = false, refreshed = false;
            try { ok = await change("스스로 이어서 일하기","threadStop",{stopped:!on},of,r => { refreshed = r; }); }
            finally {
                if (turn === onTurn) {
                    onBusy = false;
                    if (isHere() && read) {
                        if (ok && !refreshed) { heldOn = readDone.get(of) ?? 0; drawnOn = ""; }
                        else { heldOn = undefined; box.checked = isOn(); drawnOn = String(isOn()); }
                    } else {
                        heldOn = undefined;
                        drawnOn = "";
                    }
                }
            }
        }}), box = goesOn.querySelector("input")!;
        const self = {of,element:h("div",{class:"overview"},h("h2",{},"메인 대화"),h("label",{class:"thread-setting"},h("span",{},"동시에 맡기는 스레드"),most),goesOn,
            h("p",{class:"ui-quiet"},"내가 말하지 않아도 이어서 일하는 것은 20번까지입니다. 메인 대화에 말하면 다시 20번이 됩니다.")),draw() {
            if (!read) return;
            // Only what is new is set, so a choice that is on its way stays in sight.
            const nextMost = number(), nextOn = String(isOn()), done = readDone.get(of) ?? 0;
            if (heldMost === undefined || done !== heldMost) {
                heldMost = undefined;
                if (!mostBusy && nextMost !== drawnMost) { drawnMost = nextMost; most.value = nextMost; }
            }
            if (heldOn === undefined || done !== heldOn) {
                heldOn = undefined;
                if (!onBusy && nextOn !== drawnOn) { drawnOn = nextOn; box.checked = isOn(); }
            }
        }};
        return self;
    }
    let settings: ReturnType<typeof mainSettings> | undefined;
    const pressed = pressing(folder,() => { if (place().tab === "about") drawAbout(); });
    function drawAbout() {
        // What is drawn anew under a press never gets its click.
        if (!project || pressed()) return;
        if (settings?.of !== project.id) { settings = mainSettings(project.id); drawnAbout = ""; }
        settings.element.hidden = !read;
        settings.draw();
        const now = JSON.stringify(project), own = project, {element} = settings;
        if (now === drawnAbout) return;
        drawnAbout = now;
        keepFocus(folder,undefined,() => { put(folder,[about(own),element]); });
    }
    const pressedAsks = pressing(asked,() => { if (project && visible && !disposed) drawAsks(); });
    let deferredAsk: HTMLElement | undefined;
    const typingIn = (card: HTMLElement, el: Element | null) =>
        !!el && card.contains(el) && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");
    asked.addEventListener("focusout",event => {
        if (!deferredAsk || disposed) return;
        if (event.relatedTarget instanceof Node && deferredAsk.contains(event.relatedTarget)) return;
        deferredAsk = undefined;
        delete asked.dataset.shown;
        setTimeout(() => { if (project && visible && !disposed) drawAsks(); });
    });
    /** What threads ask, so that the user need not look for them. */
    const bodyKeyOf = (t: ShownThread) => {
        const [ask] = t.asks ?? [];
        return JSON.stringify(ask ? ["ask",t.tool,t.session,t.project,ask] : ["words",t.tool]);
    };
    function drawAsks() {
        if (pressedAsks()) return;
        const waiting = (read?.threads ?? []).map(withClosing).filter(t => placeOfThread(t) === "waiting");
        const keyOf = (t: ShownThread) => {
            const [ask] = t.asks ?? [];
            return JSON.stringify(ask ? [t.title,t.tool,t.session,t.project,wordOf(t),ask] : [t.title,t.tool,t.session,t.project,wordOf(t),lineOf(t)]);
        };
        const now = JSON.stringify(waiting.map(t => [t.id,keyOf(t)]));
        asked.hidden = !waiting.length;
        if (asked.dataset.shown === now) return;
        const focused = document.activeElement, had = !!focused && asked.contains(focused);
        let deferred = false;
        // Only what is new about a thread changes its card, so an answer that is being written stays as it is, with the focus.
        const wanted = waiting.map(thread => {
            const [ask] = thread.asks ?? [], key = keyOf(thread), bodyKey = bodyKeyOf(thread), drawn = askCards.get(thread.id);
            if (drawn?.key === key) return drawn.element;
            if (drawn && drawn.bodyKey === bodyKey) {
                drawn.update(thread);
                drawn.key = key;
                return drawn.element;
            }
            if (drawn && ask && drawn.askId === ask.id && typingIn(drawn.element,focused)) {
                deferredAsk = drawn.element;
                deferred = true;
                return drawn.element;
            }
            const built = askOf(thread);
            askCards.set(thread.id,{key,...built});
            return built.element;
        });
        if (!deferred) { asked.dataset.shown = now; deferredAsk = undefined; }
        else delete asked.dataset.shown;
        for (const id of askCards.keys()) if (!waiting.some(t => t.id === id)) askCards.delete(id);
        for (const element of [...asked.children]) if (!wanted.includes(element as HTMLElement)) element.remove();
        for (const [i,element] of wanted.entries()) if (asked.children[i] !== element) keepPut(asked,element,asked.children[i] ?? null);
        // Its question is answered. In the field for words the rest of an answer to a question that another window answered would be sent as words.
        if (had && document.activeElement !== focused) restFocus(mainLog());
    }
    const askCards = new Map<string,{key: string; bodyKey: string; askId?: string; element: HTMLElement; update(next: ShownThread): void}>();
    function askOf(thread: ShownThread) {
        let currentThread = thread;
        const of = project!.id, [ask] = thread.asks ?? [];
        const titleEl = h("span",{class:"clip"},thread.title || toolName(thread.tool)), stateEl = h("small",{class:placeOfThread(thread) === "waiting" ? "thread-waits" : ""},wordOf(thread));
        const from = bare({class:"thread-from",data:{thread:thread.id},onclick:() => show(currentThread)},toolIcon(thread.tool),titleEl,stateEl);
        const wordsEl = ask ? undefined : h("p",{},lineOf(thread));
        const element = h("article",{class:"thread-ask"},from,ask ? askCard(ask,{terminal:() => { inTerminal(currentThread.session); },decide:(allow,answers) => change("물음에 답하기","talkAnswer",{project:currentThread.project ?? of,session:currentThread.session,id:ask.id,allow,...(answers ? {answers} : {})})})
            : h("div",{class:"thread-words"},wordsEl!,button("답하기",() => { show(currentThread); })));
        return {
            bodyKey:bodyKeyOf(thread),
            askId:ask?.id,
            element,
            update(next: ShownThread) {
                currentThread = next;
                setText(titleEl,next.title || toolName(next.tool));
                setText(stateEl,wordOf(next));
                if (wordsEl) setText(wordsEl,lineOf(next));
            },
        };
    }
    /** The single tool shown in the picker and sent with the next message: explicit user pick, main conversation's tool (even if empty), or usual available tool. */
    function toolOf(of: string, known: Read | undefined): Tool {
        const picked = places.get(of)?.tool;
        if (picked) return picked;
        const mainTool = known?.main?.tool;
        if (mainTool === "claude" || mainTool === "codex") return mainTool;
        const options = store.options(), usual = lastChoice(of,{tool:options.defaultTool,environment:"",profile:""}).runtime;
        return toolFor(options,[usual]);
    }
    function drawMain(focus: boolean) {
        const of = project!, now = read ? toolOf(of.id,read) : place().tool, key = "main " + of.id;
        if (now) { place().drawnTool = now; if (tool.value !== now) tool.value = now; }
        else delete place().drawnTool;
        const talkOf = read?.main?.talk, known = talkOf ? (read?.main?.gone ? kept.get(talkOf.id) : past(of.id,talkOf.id,String(talkOf.at))) : undefined;
        // What is said from now on is not in there.
        const prevMain = pastMain.get(of.id);
        if (read?.main?.session !== undefined && prevMain !== undefined) { readAt.delete(prevMain); pastMain.delete(of.id); } else if (talkOf) pastMain.set(of.id,talkOf.id);
        const own = sessionOf(read?.main?.session);
        shownMain = own;
        const isClosingMain = own?.state === "running" && own.closed !== undefined && (now === undefined || now === read?.main?.tool);
        const other = !isClosingMain && continuesMain(read?.main) && !read!.main!.gone && now !== undefined && read!.main!.tool !== now;
        warning.hidden = !other;
        if (other) warning.textContent = "보내면 " + names[now!] + "로 새 메인 대화가 시작됩니다. 지금 대화는 스레드로 남습니다.";
        const isGoneMain = !!read?.main?.gone && (now === undefined || now === read.main.tool);
        const isOpenMain = !!read?.main?.open && !read.main.runs && (now === undefined || now === read.main.tool);
        const shownMainId = mainIdOf(read?.main), shownMainTool = read?.main?.tool;
        const resetMain = async () => {
            if (!shownMainId) return;
            let refreshed = false;
            const ok = await change("새 메인 대화 시작","threadReset",{main:shownMainId},of.id,r => { refreshed = r; });
            if (!ok) {
                ownRead.delete(of.id);
                if (!disposed && project?.id === of.id && visible) await threads.refresh();
                return;
            }
            if (!refreshed) {
                ownRead.delete(of.id);
                return;
            }
            const at = places.get(of.id);
            if (!disposed && at && at.tool === undefined && !continuesMain(ownRead.get(of.id)?.main) && (shownMainTool === "claude" || shownMainTool === "codex")) {
                at.tool = shownMainTool;
                if (project?.id === of.id) draw();
            }
        };
        const mainFailed = !own && !!talkOf && !read?.main?.gone && failedPast.has(talkOf.id) && !known;
        talk.show(own,true,focus,{key,held:isHeld(key),project:of.id,placeholder:of.name + "에 말하기",tools:read ? tool : undefined,
            empty:known?.readable === false
                ? "이 대화의 기록을 읽지 못했습니다." + (isOpenMain || isGoneMain ? "" : " 말을 보내면 그 도구에서 이어서 열립니다.")
                : mainFailed
                    ? "이전 대화를 불러오지 못했습니다." + (isOpenMain || isGoneMain ? "" : " 말을 보내면 그 도구에서 이어서 열립니다.")
                    : "할 일을 말하면 알맞은 스레드에 맡기고, 끝나면 여기서 알려 드립니다." + (read?.threads.length ? "\n전에 나눈 대화도 스레드 목록에서 그대로 이어갈 수 있습니다." : ""),
            ...(mainFailed ? {emptyAction:{label:"다시 불러오기",run:() => { readAt.delete(talkOf!.id); failedPast.delete(talkOf!.id); draw(); }}} : {}),
            ...(isClosingMain ? {cannot:"닫는 중인 메인 대화입니다. 잠시 뒤 프로그램이 종료됩니다.",
                ways:[{label:"되살리기",run:async () => { await reopenSession(app,own,{stay:true}); await threads.refresh(); }}]}
                : isGoneMain ? {cannot:"이 메인 대화의 기록 파일이 없어 이어갈 수 없습니다. 새 대화를 시작하세요.",
                    ways:[{label:"새 대화 시작",run:resetMain},...(own ? [{label:"터미널로 보기",run:() => { inTerminal(read!.main!.session); }}] : [])]}
                : isOpenMain ? {cannot:read!.main!.tool === "codex"
                    ? "Codex가 이 메인 대화를 아직 열어 두고 있습니다. 터미널에서 닫은 뒤에도 한동안 그럴 수 있습니다."
                    : "다른 프로그램에서 열려 있는 메인 대화입니다. 그 프로그램에서 닫으면 여기서 이어갈 수 있습니다.",
                ways:[{label:"다시 확인",run:refreshThreads}]} : {}),
            ...(known ? {entries:known.entries,more:known.more,shown:known.shown} : mainFailed || read && (!read.main || !own && (read.main.empty || read.main.gone || !talkOf && !read.main.session)) ? {entries:[]} : {}),
            say:(id,text,send) => say(send,of.id,{},id,text)});
    }
    function clearHead() {
        delete head.dataset.shown;
        while (headBack.nextSibling && headBack.nextSibling !== headMore) headBack.nextSibling.remove();
        const menuList = typeof HTMLElement !== "undefined" && headMore.popoverTargetElement instanceof HTMLElement ? headMore.popoverTargetElement : undefined;
        const active = document.activeElement;
        const hadMore = active === headMore || headMore.contains(active) || Boolean(menuList?.contains(active));
        headMore.hidden = true;
        if (menuList?.matches?.(":popover-open")) menuList.hidePopover();
        if (hadMore && !open.hidden) restFocus(head);
    }
    function drawThread(focus: boolean) {
        const listed = current(), of = project!, at = place(), known = at.seen && [at.seen.id,at.seen.session].includes(at.thread) ? at.seen : undefined;
        if (listed) at.seen = listed;
        // It was closed or archived, perhaps in another window. What the user was writing there stays in sight.
        const isGone = !listed && !!read && !!known && beside.written("thread " + known.id), thread = listed ?? (isGone ? known : undefined);
        // It is still being read, or it left the list.
        const isOpen = place().thread !== undefined && (!!thread || !read && !threads.failure());
        const activeBefore = document.activeElement;
        const wasInOverview = isOpen && open.hidden && !!activeBefore && overview.contains(activeBefore);
        const left = !isOpen && !open.hidden && !!activeBefore && open.contains(activeBefore);
        overview.hidden = isOpen;
        open.hidden = !isOpen;
        // Back to where the user came from.
        if (left) {
            const from = place().tab === "threads" ? [...list.querySelectorAll<HTMLElement>("[data-thread]")].find(e => e.dataset.thread === at.seen?.id) : undefined;
            if (from) from.focus(); else restFocus(panel);
        }
        if (!isOpen && read) delete place().thread;
        shownThread = undefined;
        const showLoading = isOpen && !thread;
        if (threadLoading.hidden === showLoading) {
            threadLoading.hidden = !showLoading;
            threadLoading.replaceChildren(...(showLoading ? [loadingView("스레드를 불러오는 중","talk")] : []));
        }
        if (!thread) { clearHead(); beside.show(undefined,false); if (wasInOverview) restFocus(open); return; }
        const shown = isGone ? thread : withClosing(thread);
        const own = isAsked(shown) || !talksHere(shown) || isGone ? undefined : sessionOf(shown.session);
        shownThread = own;
        const isClosing = !!(shown.closed && shown.runs) || (own?.state === "running" && own.closed !== undefined);
        const state = isGone ? "" : wordOf(shown), threadPlace = placeOf(shown);
        const words = JSON.stringify([thread.id,thread.title,thread.tool,state,thread.session,isGone,threadPlace?.text,threadPlace?.tip]);
        if (head.dataset.shown !== words) {
            head.dataset.shown = words;
            while (headBack.nextSibling && headBack.nextSibling !== headMore) headBack.nextSibling.remove();
            headMore.before(toolIcon(thread.tool),h("strong",{class:"clip",tip:thread.title},thread.title || toolName(thread.tool) + " 대화"),...[placeMark(threadPlace)].filter(m => m !== undefined),
                h("small",{class:!isGone && placeOfThread(shown) === "waiting" ? "thread-waits" : ""},state));
            const menuList = typeof HTMLElement !== "undefined" && headMore.popoverTargetElement instanceof HTMLElement ? headMore.popoverTargetElement : undefined;
            const active = document.activeElement;
            const hadMore = isGone && (active === headMore || headMore.contains(active) || Boolean(menuList?.contains(active)));
            headMore.hidden = isGone;
            if (isGone && menuList?.matches?.(":popover-open")) menuList.hidePopover();
            if (hadMore) restFocus(head);
        }
        askedNote.hidden = !isAsked(thread);
        // A session that shows it says by itself what is new.
        if (own) readAt.delete(thread.id);
        const said = own || isGone || thread.empty || thread.gone ? kept.get(thread.id) : past(of.id,thread.id,thread.state + thread.at);
        const threadFailed = !own && !isGone && !thread.empty && !thread.gone && failedPast.has(thread.id) && !said;
        beside.show(own,true,focus || wasInOverview,{key:"thread " + thread.id,held:isHeld("thread " + thread.id),project:thread.project ?? of.id,placeholder:"이 스레드에 말하기",
            empty:said?.readable === false
                ? "이 대화의 기록을 읽지 못했습니다." + (isElsewhere(thread) ? "" : " 말을 보내면 그 도구에서 이어서 열립니다.")
                : threadFailed
                    ? "이전 대화를 불러오지 못했습니다." + (isElsewhere(thread) || !talksHere(thread) ? "" : " 말을 보내면 그 도구에서 이어서 열립니다.")
                    : copied.has(thread.session ?? "") ? "앞의 대화를 이어받은 사본입니다. 말을 하면 여기서 이어집니다." : "아직 나눈 대화가 없습니다",
            ...(threadFailed ? {emptyAction:{label:"다시 불러오기",run:() => { readAt.delete(thread.id); failedPast.delete(thread.id); draw(); }}} : {}),
            ...(isGone ? {cannot:"이 스레드는 닫혔거나 보관되었습니다. 쓰던 글이 필요하면 복사해 두세요."}
                : isClosing ? {cannot:"닫는 중인 스레드입니다. 잠시 뒤 프로그램이 종료됩니다.",...(own ? {ways:[{label:"되살리기",run:async () => { await reopenSession(app,own,{stay:true}); await threads.refresh(); }}]} : {})}
                : thread.empty ? {cannot:"대화가 시작되기 전에 프로그램이 종료되어 여기서 이어갈 수 없습니다.",...(own ? {ways:[{label:"터미널로 보기",run:() => { inTerminal(thread.session); }}]} : {})}
                : thread.gone ? {cannot:"이 대화의 기록 파일이 없어 여기서 이어갈 수 없습니다.",...(own ? {ways:[{label:"터미널로 보기",run:() => { inTerminal(thread.session); }}]} : {})}
                : !talksHere(thread) ? {cannot:"터미널에서 열려 있는 대화입니다.",ways:[{label:"터미널로 보기",run:() => { openThere(thread); }}]}
                : isAsked(thread) && thread.runs ? {cannot:"답을 기다리는 중입니다."}
                : isElsewhere(thread) ? {cannot:thread.tool === "codex" ? "Codex가 이 대화를 아직 열어 두고 있습니다. 터미널에서 닫은 뒤에도 한동안 그럴 수 있습니다." + (thread.talk?.checkout !== undefined ? " 사본으로는 바로 이어갈 수 있습니다." : "") : "다른 프로그램에서 열려 있는 대화입니다. 그 프로그램에서 닫으면 여기서 이어갈 수 있습니다.",ways:waysOn(thread)} : {}),
            ...(said ? {entries:said.entries,more:said.more,shown:said.shown} : threadFailed || isGone || (thread.empty || thread.gone) && !own ? {entries:[]} : {}),say:(id,text,send) => say(send,of.id,{thread:thread.id},id,text)});
    }
    function draw(intoThread = false) {
        if (!project || !visible) return;
        const {tab,side:isSide} = place(), waiting = read?.threads.filter(t => placeOfThread(withClosing(t)) === "waiting").length ?? 0;
        root.dataset.side = isSide ? "threads" : "main";
        toSide.querySelector(".ui-label")!.textContent = "스레드" + (read ? " " + read.threads.length : "") + (waiting ? " · " + stateWords.waiting + " " + waiting : "");
        choice.select(tab);
        list.hidden = tab !== "threads";
        decisions.hidden = tab !== "decisions";
        folder.hidden = tab !== "about";
        drawList();
        if (tab === "decisions") drawDecisions();
        if (tab === "about") drawAbout();
        drawAsks();
        const focus = focusMain;
        focusMain = false;
        drawMain(focus && !intoThread);
        drawThread(intoThread);
        showPrepared();
        lastShown = JSON.stringify(visibleSessions());
        notifyShown();
    }
    const offArchive = onArchive(() => { if (visible) void threads.refresh(); });
    const offStore = store.on(() => { if (visible && project) draw(); });
    const offOnline = page().connection?.onChange?.(({online}) => {
        if (online && visible && !disposed && failedPast.size) { clearFailedPast(); draw(); }
    });
    return {
        root,
        /** `chosen`: the user went there just now. */
        show(next: Project | undefined, chosen: boolean) {
            // One that was made for another working tree has no page of its own.
            const home = next && store.project(homeId(next.id,store.projects())) || next, other = home?.id !== project?.id;
            project = home;
            if (other) { clearHead(); clearFailedPast(); read = undefined; shownMain = undefined; shownThread = undefined; if (home) { nextSeq(home.id); ownRead.delete(home.id); readingFor.delete(home.id); ensureInflight.delete(home.id); } drawnAbout = ""; reading.moved(); life.setScope({}); }
            focusMain ||= chosen;
            draw();
        },
        setVisible(next: boolean) {
            if (next === visible) return;
            visible = next;
            talk.setVisible(next);
            beside.setVisible(next);
            life.setVisible(next);
            if (next) { clearFailedPast(); draw(); }
            else { lastShown = "[]"; notifyShown(); }
        },
        dirty:() => talk.dirty() || beside.dirty(),
        dispose() {
            disposed = true;
            visible = false;
            closed.abort();
            for (const cancel of [...activePrepares]) cancel();
            offShown();
            resizer?.disconnect();
            offArchive();
            offStore();
            offOnline?.();
            talk.dispose();
            beside.dispose();
            life.dispose();
        },
    };
}
