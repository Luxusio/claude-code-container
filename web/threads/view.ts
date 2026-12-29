import { family, homeId } from "../../src/project/domain/home.js";
import { talkRuntimes } from "../../src/agent/domain/conversation.js";
import { RequestError, type App, type Send } from "../app/contract";
import { keepFocus, keepPut } from "../app/dom";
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
import { workComputer } from "../app/within";
import { openPrepared } from "../sessions/prepared";
import { startSession, undecided } from "../sessions/start";
import { reopens, reopenSession } from "../sessions/stop";
import { complete, sessionMenu } from "../sessions/menu";
import { borrowedPicture } from "../borrow/picture";
import { answerAsk, askCard } from "../talk/ask";
import { choose } from "../talk/choice";
import { createTalk, type Opening } from "../talk/view";
import { createLent } from "../borrow/lent";
import { bare, button, empty, h, iconButton, menu, select, time, type MenuItem } from "../ui";
import { contextMenu } from "../ui/context";
import { toggle } from "../ui/atoms/toggle";
import { toolIcon } from "../ui/atoms/icon";
import { listMenu } from "../ui/molecules/menu";
import { tabs } from "../ui/molecules/tabs";
import { pressing } from "../ui/organisms/late";
import { groups, isElsewhere, lineOf, isAsked, madeBy, stateWords, talksHere, terminalsOf, wordOf, type Read, type ShownThread, type State } from "./model";
import "./view.css";

register("threadSay",{
    "conversation-open":"이 대화는 다른 프로그램에서 열려 있습니다. 거기서 계속하거나 먼저 종료하세요.",
    "conversation-gone":"이 대화의 기록이 더 이상 없습니다. 다른 대화를 고르세요.",
    "not-found":"이 스레드를 찾을 수 없습니다. 목록을 새로 읽으세요.",
});
type Tab = "threads" | "decisions" | "about";
interface Kept { said?: Opening["said"]; shown?: Opening["shown"]; entries: Opening["entries"]; more: boolean; readable: boolean }
/** What the user looks at in one project. It stays while they look at another one. */
interface Place { tab: Tab; thread?: string; done: boolean; tool?: Tool; /** On a narrow screen only one of the two sides fits. */ side: boolean; /** `thread` as it was last listed. */ seen?: ShownThread }

/** A project: its main conversation, and beside it the threads. `about`: folders and settings of the project. */
export function createProjectTalk(app: App, about: (project: Project) => HTMLElement) {
    const {store} = page(), places = new Map<string,Place>(), kept = new Map<string,Kept>(), readAt = new Map<string,string>(), copies = new Map<string,ReturnType<typeof startSession>>(), /** Sessions that are a copy. Their tool writes nothing before the first words. */ copied = new Set<string>();
    let project: Project | undefined, visible = false, read: Read | undefined, drawnAbout = "", listed = "", focusMain = false, pastMain: string | undefined;
    const place = () => { const id = project?.id ?? "", found = places.get(id) ?? {tab:"threads",done:false,side:false}; places.set(id,found); return found; };
    const current = () => { const {thread} = place(); return thread === undefined ? undefined : read?.threads.find(t => t.id === thread || t.session === thread); };
    /** The project itself, and those that were made for other working trees of its repository. */
    const all = () => project ? family(project.id,store.projects()) : [];
    /** Not one whose terminal is still being opened: nothing can be read from it yet. */
    const sessionOf = (id?: string): Session | undefined => all().map(p => store.session(p,id)).find(s => s?.source === "ccc");
    const inTerminal = (id?: string) => { const own = sessionOf(id); if (!id || !own) return; choose(id,"terminal"); app.select({project:own.project,session:id}); };
    const placeOf = (thread: ShownThread) => { const own = sessionOf(thread.session); return own ? placeOfCheckout(store.project(own.project),own.refs.cwdRef) : thread.folder && placeIn(thread.folder); };

    /** One box for each project whose container is being prepared. Only that of the shown project is in sight. */
    const preparing = h("div"), asked = h("div",{class:"thread-asks",hidden:true}), warning = h("p",{class:"ui-quiet thread-other",hidden:true});
    const talk = createTalk(app,{above:h("div",{class:"thread-above"},preparing,asked),below:warning,terminal:() => inTerminal(read?.main?.session),changed() { /* It is always on screen here. */ },cards(steps) {
        const made = madeBy(steps,read?.threads ?? []);
        return made.length ? {key:JSON.stringify(made.map(m => [m.title,m.thread?.id,m.thread && wordOf(m.thread)])),elements:() => made.map(({thread,title,how}) => threadCard(title,how,thread))} : undefined;
    },source(session) {
        const thread = read?.threads.find(t => t.session === session || t.id === session || t.began === session), of = project;
        return thread && of && talksHere(thread) ? {title:thread.title || toolName(thread.tool),say:(id,text) => app.change({about:"보낸 말",of:{project:of.id},shown:() => project?.id === of.id,done:() => undefined,run:send => say(send,of.id,{thread:thread.id},id,text)})} : undefined;
    }});
    const askedNote = h("p",{class:"ui-quiet thread-other",hidden:true},"Antigravity는 여기서 한 번에 한 가지만 답하고, 허락이 필요한 일은 하지 않습니다. 그런 일은 터미널에서 이어가세요.");
    const beside = createTalk(app,{below:askedNote,terminal:() => inTerminal(current()?.session),changed() { /* as above */ }});
    const names: Record<Tool,string> = {claude:"Claude",codex:"Codex"};
    const tool = select((["claude","codex"] as const).map(t => ({value:t,label:names[t],logo:t})),{quiet:true,label:"메인 대화의 AI",onchange(value) { place().tool = value as Tool; draw(); }});
    const toSide = button("스레드",() => { place().side = true; draw(); toOther(); },{kind:"quiet",data:{action:"threads"}});
    const failedPlace = h("div",{hidden:true});
    const lentMain = createLent(app), main = h("section",{class:"thread-main",ariaLabel:"메인 대화"},h("div",{class:"thread-narrow"},toSide),lentMain.root,talk.root);


    const list = h("div",{class:"thread-list"}), decisions = h("div",{class:"thread-list",hidden:true}), folder = h("div",{class:"thread-about",hidden:true}), panel = h("div",{class:"thread-panel"},failedPlace,list,decisions,folder);
    const choice = tabs("프로젝트",[{id:"threads",label:"스레드"},{id:"decisions",label:"결정 사항"},{id:"about",label:"정보"}],{panel,onselect(id) { place().tab = id as Tab; draw(); }});
    const back = () => iconButton("messages","메인 대화 보기",() => { place().side = false; draw(); toSide.focus(); },{data:{action:"main"}});
    const overview = h("div",{class:"thread-overview"},h("header",{},choice.root,button("새 스레드",() => page().newSession(project!.id),{icon:"plus",kind:"quiet",data:{action:"new-session"}}),h("span",{class:"thread-narrow"},back())),panel);
    // Its menu stays open while the words before it change.
    const headMore = iconButton("more","스레드 더보기",undefined,{data:{action:"thread-more"}}), head = h("header",{class:"thread-head"},headMore,h("span",{class:"thread-narrow"},back()));
    menu(headMore,() => { const latest = current(); return latest ? actions(latest) : []; });
    const lent = createLent(app), open = h("div",{class:"thread-open",hidden:true},head,lent.root,beside.root);
    const side = h("aside",{class:"thread-side",ariaLabel:"스레드"},overview,open);
    const root = h("div",{class:"threads"},main,side);

    const reading = createReading(app), threads = reading.reader<string,Read>({
        of:() => project?.id,place:failedPlace,waiting:"",
        read:(id,signal) => app.request<Read>("threadRead",{project:id},signal),
        draw(value) {
            read = value;
            // A new conversation gets its own id with the first answer of its tool. What was written for it goes along.
            for (const {id,session} of value?.threads ?? []) if (session !== undefined && session !== id) {
                beside.move("thread " + session,"thread " + id);
                if (place().thread === session) place().thread = id;
            }
            // What was the main conversation can be a thread now. The first words that opened it went with it.
            for (const {id,session} of value?.threads ?? []) if (session !== undefined && project) talk.belongs(session,"main " + project.id,"thread " + id);
            draw();
        },
        events:["thread.changed","talk.archived","session.*","agent.*","task.*","inbox.changed","delegate.*","project.*"],about:e => !e.project || all().includes(e.project),
        // Conversations that began in another program report nothing.
        every:60_000,
    });
    const life = reading.panel({});
    /** Whose words are those of its last change, and whose were read since no session shows it. */
    const isFresh = new Set<string>(), isRead = new Set<string>();
    /** A session shows it, and what happens there is not in what was read before. */
    const shows = (thread: string) => { readAt.delete(thread); isRead.delete(thread); };
    /** For the view of a conversation that no session shows. */
    const lastOf = (thread: string, known: Kept | undefined) => ({stale:!isFresh.has(thread),later:isRead.has(thread),
        ...(known ? {entries:known.entries,more:known.more,shown:known.shown,said:known.said,drop:(id: string) => { known.said = known.said?.filter(s => s.id !== id); draw(); }} : {})});
    /** What is known of a conversation that no session shows. It is read again when it has gone on, wherever that was. */
    function past(of: string, thread: string, version: string) {
        const wanted = thread + " " + version;
        if (readAt.get(thread) === wanted) return kept.get(thread);
        readAt.set(thread,wanted);
        isFresh.delete(thread);
        const latest = () => readAt.get(thread) === wanted;
        void app.request<Kept>("threadTalk",{project:of,thread}).then(answer => { if (!latest()) return; kept.set(thread,answer); isFresh.add(thread); isRead.add(thread); if (project?.id === of) draw(); },
            error => { if (!latest()) return; readAt.delete(thread); app.failed(error); });
        return kept.get(thread);
    }
    /** Whether it was done. */
    const change = async (what: string, action: string, params: object) => {
        const of = {project:project!.id};
        try { await threads.during(() => app.change({about:what,of,done:() => undefined,run:send => action === "talkAnswer" ? answerAsk(app,send,{...of,...params}) : send(action,{...of,...params})})); return true; }
        catch (error) { app.failed(error); return false; }
    };
    /** Its container does not run. It is prepared here, or the user chooses this computer. Resolves with that choice. */
    const showPrepared = () => { for (const box of preparing.children) (box as HTMLElement).hidden = (box as HTMLElement).dataset.project !== project?.id; };
    /** The conversations whose first words wait for a decision about the container. */
    const held = new Set<string>();
    async function prepared(of: Project, shownFor: string, shownKey: string, at: Partial<{checkout: string; profile: string}>, canMove: boolean): Promise<boolean> {
        const profile = at.profile ?? (await app.request("environmentList",{project:of.id})).effective.profile ?? "default", place = {project:of.id,checkout:at.checkout ?? of.checkouts[0].id,profile};
        const {createContainer} = await import("../sessions/container");
        return new Promise<boolean>((done,failed) => {
            let tried = false;
            const looks = h("p",{class:"ui-quiet",attrs:{role:"status"}},"컨테이너를 확인하는 중입니다.");
            const box = h("div",{class:"thread-prepare"}), end = (run: () => void) => { held.delete(shownKey); container.end(); box.remove(); run(); draw(); };
            const container = createContainer(app,of.name,() => place,() => place,{after:"준비되면 보냅니다.",changed({state}) {
                looks.hidden = state !== "checking";
                const isHeld = state === "blocked" || state === "checking" && held.has(shownKey);
                if (isHeld !== held.has(shownKey)) { if (isHeld) held.add(shownKey); else held.delete(shownKey); draw(); }
                if (tried && state === "ready") end(() => { done(false); });
                // They have asked for another look, and it would only have to be prepared.
                else if (tried && state === "prepare") go();
            },local:() => { end(() => { done(true); }); }});
            const about = h("p",{class:"ui-quiet"},"AI가 일할 격리된 공간(Docker 컨테이너)이 준비되면 보냅니다." + (canMove ? " ‘" + workComputer() + "에서 실행’은 그 공간 없이 바로 시작하고, AI가 내 권한으로 " + workComputer() + "의 파일과 프로그램을 씁니다." : ""));
            box.append(about,looks,container.root,button("보내지 않기",() => { end(() => { failed(new RequestError("aborted","The user did not want to send it.")); }); },{kind:"quiet"}));
            box.dataset.fixed = String(!canMove);
            box.dataset.project = shownFor;
            preparing.append(box);
            showPrepared();
            container.show(true);
            // A state that lasts says on the screen why, and what the user can do about it.
            function go() {
                tried = false;
                void container.ensure().then(() => { if (box.parentNode) end(() => { done(false); }); },() => { tried = true; });
            }
            go();
        });
    }
    /** The user goes on in a conversation. The answer names the session that shows it from now on. */
    function say(send: Send, of: string, params: {thread?: string; tool?: Tool}, requestId: string, text: string, here = false) {
        const place = of + " " + (params.thread ?? ""), before = turns.get(place) ?? Promise.resolve();
        // What was said later does not overtake what could not be sent. A command concerns only itself.
        const own = before.catch((error: unknown) => { if ((error as {code?: string}).code !== "is-command") throw error; }).then(() => sayNow(send,of,params,requestId,text,here));
        turns.set(place,own);
        const end = () => { if (turns.get(place) === own) turns.delete(place); };
        own.then(end,end);
        return own;
    }
    /** By conversation: the last message that is on its way. */
    const turns = new Map<string,Promise<unknown>>();
    async function sayNow(send: Send, of: string, params: {thread?: string; tool?: Tool}, requestId: string, text: string, isHere: boolean) {
        const run = (here = isHere) => send<{session: string; project: string}>("threadSay",{project:of,...params,requestId,text,...(here ? {here} : {})});
        const {session,project:opened} = await run().catch(async (error: unknown) => {
            if (!lacksContainer((error as {code?: string}).code)) throw error;
            // The folder of the thread may only be connected now.
            if (params.thread !== undefined || !read) await Promise.all([store.load(),threads.refresh()]);
            const thread = params.thread === undefined ? undefined : read?.threads.find(t => t.id === params.thread), own = store.project(thread?.project ?? of);
            if (!own) throw error;
            // With another tool a new main conversation begins, wherever the one so far works.
            const goesOn = params.thread === undefined && read?.main?.tool === params.tool ? read?.main : undefined, refs = sessionOf(thread?.session ?? goesOn?.session)?.refs;
            return run(await prepared(own,of,params.thread === undefined ? "main " + of : "thread " + params.thread,thread?.talk ?? goesOn?.talk ?? (refs ? {checkout:refs.cwdRef,profile:refs.profile} : {}),params.thread === undefined && (!goesOn || goesOn.fresh === true)));
        });
        if (!store.project(opened)) await store.load();
        await store.loadSessions(opened);
        if (project?.id === of) await threads.refresh();
        return session;
    }

    function threadCard(title: string, how: "started" | "sent", thread?: ShownThread) {
        return bare({class:"thread-card",disabled:!thread,data:thread ? {thread:thread.id} : {},onclick:() => thread && show(thread)},
            thread && toolIcon(thread.tool),h("b",{class:"clip"},title),h("small",{class:thread?.state === "waiting" ? "thread-waits" : ""},thread ? (how === "sent" ? "하던 스레드 · " : "") + wordOf(thread) : "시작함"));
    }
    /** Goes on in the program itself. */
    function openThere(thread: ShownThread) {
        const own = sessionOf(thread.session);
        if (thread.session && !thread.talk && !isAsked(thread)) return app.select({project:thread.project ?? project!.id,session:thread.session});
        if (!thread.talk && !own) return;
        const at = thread.talk ?? {runtime:own!.refs.runtime,environment:own!.refs.environment as "local" | "docker",profile:own!.refs.profile ?? "default",checkout:own!.refs.cwdRef};
        const {folder} = thread, talk = {...at,id:thread.id,at:thread.at,title:thread.title || undefined,...(thread.app ? {app:true as const} : {}),...(thread.unopenable ? {unopenable:true as const} : {}),...(thread.open ? {open:true as const} : {})};
        return void (folder ? openTalk(app,{...folder,talks:[]},talk) : import("../sessions/past").then(({continueTalk}) => continueTalk(app,project!,{...talk,checkout:talk.checkout ?? project!.checkouts[0].id}))).catch(error => { app.failed(error); });
    }
    /** For a conversation that another program has open. */
    function waysOn(thread: ShownThread) {
        const again = {label:"다시 확인",run:() => threads.refresh()}, {talk:at} = thread;
        if (at?.checkout === undefined) return [again];
        const {runtime,environment,profile,checkout} = at, of = thread.project ?? project!.id;
        // One wish opens one copy, also if its answer was lost.
        const start = copies.get(thread.id) ?? startSession({project:of,checkout,environment,runtime,profile,conversation:thread.id,copy:true});
        copies.set(thread.id,start);
        return [{label:"사본으로 이어가기",title:"지금까지의 대화를 복사해 새 스레드로 엽니다. 원래 대화는 그대로 둡니다.",async run() {
            try {
                const {value:made,told} = await openPrepared(app,{project:of,checkout,environment,profile},{title:"사본으로 이어가기",action:"이어가기"},start,
                    {about:"사본으로 이어가기",of:{project:of},done:() => "사본을 새 스레드로 열었습니다."});
                copies.delete(thread.id);
                if (!made) return;
                copied.add(made.id);
                await threads.refresh();
                if (!told && place().thread === thread.id) { place().thread = made.id; draw(true); }
            } catch (error) { if (!undecided(error)) copies.delete(thread.id); app.failed(error); }
        }},again];
    }
    function show(thread: ShownThread) {
        if (!talksHere(thread)) return openThere(thread);
        Object.assign(place(),{thread:thread.id,side:true});
        draw(true);
    }
    /** The keyboard goes back to the line of the thread that the user leaves. */
    function toList(thread: string) {
        const line = list.querySelector<HTMLElement>(`[data-thread="${CSS.escape(thread)}"]`);
        if (line?.checkVisibility()) line.focus(); else toOther();
    }
    /** To the side of the threads. The button that led there went away. */
    function toOther() { (open.hidden ? choice.root.querySelector<HTMLElement>("[aria-selected=true]") : head.querySelector("button"))?.focus(); }
    function actions(thread: ShownThread): MenuItem[] {
        const own = sessionOf(thread.session), isDone = thread.state === "done", more = own ? sessionMenu(app,own).filter(i => i.data?.action !== "archive") : [];
        const talkOf = thread.talk && {...thread.talk,id:thread.id,at:thread.at,title:thread.title || undefined,...(thread.app ? {app:true as const} : {}),...(thread.unopenable ? {unopenable:true as const} : {})} as FoundTalk | undefined;
        return [
            {label:isDone ? "완료 표시 지우기" : "완료로 표시",blocked:thread.state === "working" ? "일하는 중입니다." : thread.state === "waiting" ? "답변을 기다립니다." : "",data:{action:"done"},run:() => change("스레드 표시","threadFinish",{thread:thread.id,done:!isDone})},
            ...(isAsked(thread) ? [{label:"터미널에서 이어가기",blocked:thread.runs ? "답을 기다리는 중입니다." : "",data:{action:"terminal"},run:() => { openThere(thread); }}] : thread.session ? [{label:"터미널로 보기",data:{action:"terminal"},run:() => { inTerminal(thread.session); }}] : []),
            {label:"보관",data:{action:"archive"},title:"목록에서 빼고 설정의 보관한 대화로 옮깁니다.",run:async () => {
                if (own) await complete(app,own,true); else if (talkOf) await archiveTalk(app,talkOf,{project:thread.project ?? project!.id,...(thread.talk!.checkout === undefined ? {} : {checkout:thread.talk!.checkout})});
                await threads.refresh();
            }},
            ...more,
        ];
    }
    function threadRow(thread: ShownThread) {
        const {state} = thread, line = lineOf(thread), title = thread.title || toolName(thread.tool) + " 대화", more = iconButton("more",title + " 더보기",undefined,{data:{action:"thread-more",key:"more:" + thread.id}});
        const at = placeOf(thread), row = contextMenu(h("div",{class:"thread-row",data:{state}},
            bare({class:"thread-main-button",tip:[toolName(thread.tool),title,line,at?.tip].filter(Boolean).join("\n"),data:{thread:thread.id,key:"thread:" + thread.id},ariaLabel:[title,at?.text,toolName(thread.tool),wordOf(thread),line].filter(Boolean).join(", "),onclick:() => show(thread)},
                toolIcon(thread.tool),h("span",{class:"thread-name"},h("b",{class:"clip"},title),placeMark(at)),
                state === "waiting" || state === "working" ? h("i",{class:"dot " + state,attrs:{"aria-hidden":"true"}}) : h("small",{},shortAgo(thread.at)),
                h("small",{class:"clip thread-line"},line + (thread.steps && state === "working" ? " · " + thread.steps.done + "/" + thread.steps.all : ""))),more),() => actions(thread));
        listMenu(more,() => actions(thread));
        return row;
    }
    const terminals = () => all().flatMap(p => terminalsOf(store.sessions(p),read?.threads ?? []));
    const terminalRow = (s: Session) => contextMenu(h("div",{class:"thread-row"},bare({class:"thread-main-button",data:{thread:s.id,key:"thread:" + s.id},onclick:() => { app.select({project:s.project,session:s.id}); }},
        toolIcon(s.refs.runtime),h("b",{class:"clip"},nameOf(s).name),h("small",{},s.source === "external" ? "다른 터미널" : sessionState(s).label))),() => sessionMenu(app,s));
    /** A line that is drawn anew while the user holds it would never get the click. */
    const pressed = pressing(list,() => { drawList(); });
    function drawList() {
        if (pressed()) return;
        const {done} = place(), others = project ? terminals() : [], now = JSON.stringify([project?.id,done,others,read?.threads.map(t => placeOf(t)?.text),read?.incomplete,read?.older,read?.threads.map(({asks:_asks,...t}) => ({...t,at:shortAgo(t.at)}))]);
        if (now === listed) return;
        listed = now;
        if (!read) return void list.replaceChildren(threads.failure() ? "" : h("div",{class:"ui-loading",attrs:{role:"status"}},h("div",{class:"ui-skeleton",data:{shape:"rows"},attrs:{"aria-hidden":"true"}},...Array.from({length:4},() => h("i"))),h("p",{},"스레드를 불러오는 중")));
        const {threads:rows,incomplete,older} = read;
        // The first answer of its tool gives a new thread its own id.
        const became = (key: string) => { const [kind,id] = key.split(":"), thread = rows.find(t => t.session === id); return thread && kind + ":" + thread.id; };
        keepFocus(list,choice.root.querySelector<HTMLElement>("[aria-selected=true]") ?? undefined,() => { list.replaceChildren(...(rows.length ? groups(rows).flatMap(({state,threads:own}) => {
            const isFolded = state === "done" && !done;
            const heading = state === "done" ? Object.assign(button(stateWords.done + " " + own.length,() => { place().done = !done; draw(); },{kind:"quiet",data:{action:"done-threads",key:"done"}}),{ariaExpanded:String(!isFolded)}) : h("h2",{},stateWords[state]);
            return [heading,...(isFolded ? [] : own.map(threadRow))];
        }) : [empty("아직 스레드가 없습니다. 메인 대화에서 할 일을 말하거나 새 스레드를 시작하세요.")]),...(others.length ? [h("h2",{},"터미널"),...others.map(terminalRow)] : []),...(incomplete ? [h("p",{class:"ui-quiet thread-missing"},"일부 기록을 읽지 못해 빠진 대화가 있을 수 있습니다.")] : []),...(older ? [h("p",{class:"ui-quiet thread-missing"},olderWords)] : [])); },{became});
    }
    function drawDecisions() {
        decisions.replaceChildren(...(read?.decisions.length ? read.decisions.map(d => h("article",{class:"thread-decision"},h("div",{},h("b",{},d.topic),h("p",{},d.text),
            h("small",{class:"ui-quiet"},d.thread ? d.thread + " · " : "",time(d.at))),iconButton("close","‘" + d.topic + "’ 결정 지우기",async () => {
            if (await app.confirm({title:"이 결정을 지울까요?",text:"다른 스레드가 더는 이 결정을 따르지 않습니다. 이미 읽은 스레드에는 직접 말해 주세요.",action:"지우기"})) await change("결정 지우기","threadForget",{decision:d.id});
        }))) : [empty("대화에서 정한 것이 여기에 모입니다. 다른 스레드도 읽고 따릅니다.")]));
    }
    function drawAbout() {
        if (!project) return;
        const now = JSON.stringify([project,read?.most,read?.stopped]);
        if (now === drawnAbout) return;
        drawnAbout = now;
        const most = select(Array.from({length:8},(_,i) => ({value:String(i + 1),label:i + 1 + "개"})),{value:String(read?.most ?? 3),label:"메인 대화가 동시에 맡기는 스레드",async onchange(value) {
            // The old number stays until another one is saved.
            if (!await change("스레드 수","threadLimit",{most:Number(value)})) most.value = String(read?.most ?? 3);
        }});
        folder.replaceChildren(about(project),h("div",{class:"overview"},h("h2",{},"메인 대화"),h("label",{class:"thread-setting"},h("span",{},"동시에 맡기는 스레드"),most),
            toggle("스레드가 끝나면 스스로 이어서 일하기",{checked:!read?.stopped,onchange:on => change("스스로 이어서 일하기","threadStop",{stopped:!on})}),
            h("p",{class:"ui-quiet"},"내가 말하지 않아도 이어서 일하는 것은 20번까지입니다. 메인 대화에 말하면 다시 20번이 됩니다.")));
    }
    /** What threads ask, so that the user need not look for them. */
    function drawAsks() {
        const waiting = read?.threads.filter(t => t.state === "waiting") ?? [], now = JSON.stringify(waiting.map(t => [t.id,t.title,t.text,t.why,t.asks]));
        asked.hidden = !waiting.length;
        if (asked.dataset.shown === now) return;
        asked.dataset.shown = now;
        // Only what is new about a thread changes its card, so an answer that is being written stays as it is, with the focus.
        const wanted = waiting.map(thread => {
            const key = JSON.stringify([thread.title,thread.tool,thread.session,lineOf(thread),thread.asks]), drawn = askCards.get(thread.id);
            if (drawn?.key === key) return drawn.element;
            const element = askOf(thread);
            askCards.set(thread.id,{key,element});
            return element;
        });
        for (const id of askCards.keys()) if (!waiting.some(t => t.id === id)) askCards.delete(id);
        for (const element of [...asked.children]) if (!wanted.includes(element as HTMLElement)) element.remove();
        for (const [i,element] of wanted.entries()) if (asked.children[i] !== element) keepPut(asked,element,asked.children[i] ?? null);
    }
    const askCards = new Map<string,{key: string; element: HTMLElement}>();
    function askOf(thread: ShownThread) {
        const of = project!.id, [ask] = thread.asks ?? [], from = bare({class:"thread-from",data:{thread:thread.id},onclick:() => show(thread)},toolIcon(thread.tool),h("span",{class:"clip"},thread.title || toolName(thread.tool)),h("small",{class:"thread-waits"},wordOf(thread)));
        return h("article",{class:"thread-ask"},from,ask ? askCard(ask,{terminal:() => { inTerminal(thread.session); },picture:(card,index) => borrowedPicture(app,thread.session ?? "",card,index),decide:(allow,answers) => change("물음에 답하기","talkAnswer",{project:thread.project ?? of,session:thread.session,id:ask.id,allow,...(answers ? {answers} : {})})})
            : h("div",{class:"thread-words"},h("p",{},lineOf(thread)),button("답하기",() => { show(thread); })));
    }
    /** The tool that the next words go to: what the user chose here, that of the main conversation, or what they used last. */
    function toolNow(): Tool {
        const options = store.options(), usual = lastChoice(project!.id,{tool:options.defaultTool,environment:"",profile:""}).runtime;
        // A conversation that is there goes on, also if its tool is missing now. The answer of its start says what to do.
        return toolFor(read?.main ? {...options,missing:[]} : options,[place().tool,read?.main?.tool,usual]);
    }
    function drawMain(focus: boolean) {
        const of = project!, now = toolNow(), key = "main " + of.id;
        tool.value = now;
        const other = read?.main && read.main.tool !== now;
        warning.hidden = !other;
        if (other) warning.textContent = "보내면 " + names[now] + "로 새 메인 대화가 시작됩니다. 지금 대화는 스레드로 남습니다.";
        const talkOf = read?.main?.talk, known = talkOf && past(of.id,talkOf.id,String(talkOf.at));
        // What is said from now on is not in there.
        if (read?.main?.session !== undefined && pastMain !== undefined) { shows(pastMain); pastMain = undefined; } else if (talkOf) pastMain = talkOf.id;
        lentMain.show(read?.main?.session);
        talk.show(sessionOf(read?.main?.session),true,focus,{key,held:held.has(key),project:of.id,placeholder:of.name + "에 말하기",tools:tool,
            empty:"할 일을 말하면 알맞은 스레드에 맡기고, 끝나면 여기서 알려 드립니다." + (read?.threads.length ? "\n전에 나눈 대화도 스레드 목록에서 그대로 이어갈 수 있습니다." : ""),
            ...(read && !read.main ? {entries:[]} : talkOf ? lastOf(talkOf.id,known) : {}),tool:now,say:(id,text,send,by = now,here = false) => say(send,of.id,{tool:by as Tool},id,text,here),
            ...(read?.inContainer && (!read.main || read.main.fresh || other) ? {here:workComputer() + "에서 실행"} : {})});
    }
    function drawThread(focus: boolean) {
        const listed = current(), of = project!, at = place(), known = at.seen && [at.seen.id,at.seen.session].includes(at.thread) ? at.seen : undefined;
        if (listed) at.seen = listed;
        // It was closed or archived, perhaps in another window. What the user was writing there stays in sight.
        const isGone = !listed && !!read && !!known && beside.written("thread " + known.id), thread = listed ?? (isGone ? known : undefined);
        // It is still being read, or it left the list.
        const isOpen = place().thread !== undefined && (!!thread || !read);
        const isLeft = !isOpen && open.contains(document.activeElement);
        overview.hidden = isOpen;
        open.hidden = !isOpen;
        // It was archived. Its page goes away, and would take the keyboard with it.
        if (isLeft) toOther();
        if (!isOpen) delete place().thread;
        lent.show(thread?.session);
        if (!thread) return void beside.show(undefined,false);
        const own = isAsked(thread) || !talksHere(thread) || isGone ? undefined : sessionOf(thread.session), leave = () => { delete place().thread; draw(); toList(thread.id); };
        // Closed here or in another window. Until its program ends it takes no words, and only the user can take that back.
        const closing = own && reopens(own) ? own : undefined;
        const state = isGone ? "" : closing ? "닫는 중" : wordOf(thread), words = JSON.stringify([thread.id,thread.title,state,thread.session]);
        if (head.dataset.shown !== words) {
            head.dataset.shown = words;
            while (head.children[0] !== headMore) head.children[0]!.remove();
            headMore.before(iconButton("back","스레드 목록",leave,{data:{action:"thread-list"}}),toolIcon(thread.tool),h("strong",{class:"clip",tip:thread.title},thread.title || toolName(thread.tool) + " 대화"),...[placeMark(placeOf(thread))].filter(m => m !== undefined),
                h("small",{class:state && thread.state === "waiting" ? "thread-waits" : ""},state));
            headMore.hidden = isGone;
        }
        askedNote.hidden = !isAsked(thread);
        // A session that shows it says by itself what is new.
        if (own) shows(thread.id);
        const said = own || isGone ? kept.get(thread.id) : past(of.id,thread.id,thread.state + thread.at);
        beside.show(own,true,focus,{key:"thread " + thread.id,held:held.has("thread " + thread.id),project:thread.project ?? of.id,tool:thread.tool,placeholder:(thread.title || "이 스레드") + "에 말하기",empty:said?.readable === false ? "이 대화의 기록을 읽지 못했습니다. 말을 보내면 그 도구에서 이어서 열립니다." : copied.has(thread.session ?? "") ? "앞의 대화를 이어받은 사본입니다. 말을 하면 여기서 이어집니다." : "아직 나눈 대화가 없습니다",
            ...(isGone ? {cannot:"이 스레드는 닫혔거나 보관되었습니다. 쓰던 글이 필요하면 복사해 두세요."} : closing ? {cannot:"닫은 스레드입니다. 곧 프로그램이 끝나면 여기서 이어갈 수 있고, 지금 이어가려면 되살리세요.",ways:[{label:"되살리기",run:() => reopenSession(app,closing,true)}]} : !talksHere(thread) ? {cannot:"터미널에서 열려 있는 대화입니다.",ways:[{label:"터미널로 보기",run:() => { openThere(thread); }}]} : isAsked(thread) && thread.runs ? {cannot:"답을 기다리는 중입니다."} : isElsewhere(thread) ? {cannot:thread.tool === "codex" ? "Codex가 이 대화를 아직 열어 두고 있습니다. 터미널에서 닫은 뒤에도 한동안 그럴 수 있습니다. 사본으로는 바로 이어갈 수 있습니다." : "다른 프로그램에서 열려 있는 대화입니다. 그 프로그램에서 닫으면 여기서 이어갈 수 있습니다.",ways:waysOn(thread)} : {}),
            ...(!own && !isGone ? lastOf(thread.id,said) : said ? {entries:said.entries,more:said.more,shown:said.shown} : isGone ? {entries:[]} : {}),say:(id,text,send) => say(send,of.id,{thread:thread.id},id,text)});
    }
    function draw(intoThread = false) {
        if (!project || !visible) return;
        showPrepared();
        const {tab,side:isSide} = place(), waiting = read?.threads.filter(t => t.state === "waiting").length ?? 0;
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
    }
    const offArchive = onArchive(() => { if (visible) void threads.refresh(); });
    return {
        root,
        /** `chosen`: the user went there just now. */
        show(next: Project | undefined, chosen: boolean) {
            // One that was made for another working tree has no page of its own.
            const home = next && store.project(homeId(next.id,store.projects())) || next, other = home?.id !== project?.id;
            project = home;
            if (other) { read = undefined; listed = drawnAbout = ""; reading.moved(); life.setScope({}); }
            focusMain ||= chosen;
            draw();
        },
        setVisible(next: boolean) {
            if (next === visible) return;
            visible = next;
            talk.setVisible(next);
            beside.setVisible(next);
            life.setVisible(next);
            if (next) draw();
        },
        dirty:() => talk.dirty() || beside.dirty(),
        dispose() { offArchive(); talk.dispose(); beside.dispose(); lent.dispose(); lentMain.dispose(); life.dispose(); },
    };
}
