import { mention } from "../../src/talk/domain/find.js";
import type { ShownNow } from "../../src/talk/application/shown.js";
import { markedName, pinsIn, withPins, type Pin, type ShownFile } from "../../src/talk/domain/shown.js";
import { orderIn } from "../../src/board/domain/handed.js";
import { saidWords } from "../../src/slash/domain/index.js";
import { isPicture, nameOf, spoken, withFiles, filesIn } from "../../src/talk/domain/files.js";
import { atEnd } from "../app/at-end";
import type { App, Send } from "../app/contract";
import { keepPut, setText } from "../app/dom";
import { createDrafts, joinTexts } from "../app/drafts";
import { settled } from "../app/written";
import { explain, failedBefore, type Next } from "../app/errors";
import { nextButton } from "../app/failure";
import { runtimes, sessionState } from "../app/labels";
import type { Session } from "../app/store";
import { RequestError } from "../app/contract";
import { load, page } from "../app/page";
import { meansFiles } from "../app/pasted";
import { scopeOf } from "../app/where";
import { markdown } from "../assistant/markdown";
import { button, iconButton, setButton } from "../ui/atoms/button";
import { icon } from "../ui/atoms/icon";
import { setTip } from "../ui/atoms/tip";
import { textarea, tooLong } from "../ui/atoms/input";
import { h } from "../ui/element";
import { loading } from "../ui/molecules/empty";
import { details } from "../ui/molecules/layout";
import { notice } from "../ui/molecules/notice";
import { toast } from "../ui/organisms/toast";
import { borrowedPicture } from "../borrow/picture";
import { openingQuestion } from "../terminal/opening";
import { answerAsk, askCard } from "./ask";
import { openFile, openPictures, pinMark, type Receiver } from "./viewer";
import { backWords, isOutdated, type Said, awaited, awaitedWords, parts, beganOtherwise, cutOff, doingNow, failureOf, pending, summary, verbOf, type Answer, type Own, type Part, isUnwritten, writesMs, missesAnswerIn } from "./model";
import { wrapped } from "./wrapped";
import "../assistant/panel.css";
import "./view.css";
import { bare } from "../ui/atoms/bare";
import { files as fileInput } from "../ui/atoms/file";
import { isComposed } from "../ui/composing";

/** A file that the user gives along. `path`: where the agent finds it, once it is there. */
interface Given { id: string; name: string; path?: string; failed?: string; next?: Next; url?: string; stop: AbortController }
/** Something waits in the message box. */
const isWritten = ({draft,files}: Room) => !!draft.trim() || files.length > 0;
/** What one session has here. It stays while the user looks at another one. */
interface Room { answer?: Answer; listened?: boolean; draft: string; files: Given[]; own: Map<string,Own>; /** Where the user was reading. Missing: at the end. */ at?: number; /** Of its session. */ project?: string;
    /** When its present session began to show this conversation, if the page has another key for it. What an earlier session knew of it is older. */ since?: number }
export interface Source { title: string; say(id: string, text: string): Promise<unknown> }
/** Where something goes that the user says: the conversation in which they said it, whatever they look at when it is sent. */
interface Target { mine: () => Room; of: {project: string; session?: string}; open?: Opening }
const stateOf = ({own,answer}: Room) => pending(own.values(),answer ?? {said:[],entered:[]});
/** Something of the user is only here: it was never sent, or never arrived. */
const isLeft = (r: Room) => isWritten(r) || stateOf(r).some(o => o.state === "failed");
const waitMs = 15_000;
/** The user decided so where they could have chosen another way as well. */
const notSent = "보내지 않았습니다.";
/** What tells a file from all others, in the path of any of its copies. */
const keyOf = (path: string) => path.split(/[/\\]/).slice(-2).join("/");
/** The server finds its copy by the end of a path. */
const pathOf = (f: ShownFile) => "/shown/" + f.id + "/" + f.name;
/** What of a room outlives the page. For what the server has taken, the server answers, unless a session was only just opened for it. */
function roomOut({draft,files,own,since}: Room) {
    const given = files.flatMap(({name,path}) => path ? [{name,path}] : []), said = [...own.values()].filter(o => !(o.sent || o.arrived) || o.opens || o.again).map(({next,arrived,left:_left,goesOn:_goesOn,...o}) => ({...o,failed:failedBefore({...o,next}),sent:o.sent || arrived === true}));
    return draft.trim() || given.length || said.length ? {draft,files:given,own:said,since} : undefined;
}
const leftHere = "보내는 중에 페이지가 닫혔습니다.", onTheWay = "ccc-on-the-way";
/** The page is about to end: what of the user is still on its way. Only this tab reads it, and only right after a reload. */
function leaveTold(all: readonly Own[]) {
    const ids = all.filter(o => !o.sent && !o.arrived && !o.again && o.failed === undefined).map(o => o.id);
    try { if (ids.length) sessionStorage.setItem(onTheWay,JSON.stringify({at:Date.now(),ids})); else sessionStorage.removeItem(onTheWay); } catch { /* no storage: the user sends it again */ }
}
/** What was on its way when the user loaded this page anew, and until when it goes on by itself. Words from longer ago, or of another window,
 *  are never sent without the user: they may not want that any more. */
function wereOnTheWay() {
    try {
        const text = sessionStorage.getItem(onTheWay);
        sessionStorage.removeItem(onTheWay);
        const {at,ids} = JSON.parse(text ?? "") as {at: number; ids: string[]}, [how] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[], began = performance.timeOrigin;
        if (how?.type === "reload" && Math.abs(began - at) < 10_000) return {ids:new Set(ids),until:began + 15_000};
    } catch { /* there was nothing */ }
    return {ids:new Set<string>(),until:0};
}
function roomIn(value: unknown, {ids,until}: ReturnType<typeof wereOnTheWay>): Room | undefined {
    const {draft = "",files = [],own = [],since} = (value ?? {}) as Partial<{since: number; draft: string; files: {name: string; path: string}[]; own: Own[]}>;
    return {since,draft,files:files.map(f => ({...f,id:f.path,stop:new AbortController()})),
        own:new Map(own.map(o => [o.id,{...o,left:true,...(o.sent || o.failed !== undefined ? {} : ids.has(o.id) ? {goesOn:until} : {failed:leftHere})}]))};
}
type Moved = (from: string, to: string) => void;
/** What the user wrote in each conversation, and what is known of it. One for all places of the page that show conversations: the same one can be the main one of its
 *  project, a thread beside that, and a session by itself. */
function createRooms() {
    const before = wereOnTheWay(), leave = () => { const all: Own[] = []; rooms.each(r => { all.push(...r.own.values()); }); leaveTold(all); };
    window.addEventListener("pagehide",leave);
    const views = new Set<Moved>(), store = createDrafts<Room>({fresh:() => ({draft:"",files:[],own:new Map<string,Own>()}),
        written:isLeft,
        join(a,b) {
            for (const [id,own] of a.own) b.own.set(id,own);
            b.files.unshift(...a.files);
            return Object.assign(b,{...a,...b,answer:b.answer ?? a.answer,listened:a.listened || b.listened,since:Math.max(a.since ?? 0,b.since ?? 0) || undefined,draft:joinTexts(a.draft,b.draft)});
        },
        kept:{name:"talk",out:roomOut,in:value => roomIn(value,before),unkept:r => r.files.some(f => !f.path)},
        moved(from,to) {
            // Words that an earlier page kept under a session can come in when its conversation is known already.
            const key = from === to ? keyOfSession(to) : to;
            if (key !== to) { store.move(to,key); return; }
            for (const moved of views) moved(from,to);
        }});
    const pins = createDrafts<Pin[]>({fresh:() => [],written:all => all.some(p => p.text.trim()),
        // The viewer writes into the list that it was given.
        join(a,b) { b.unshift(...a); return b; },
        kept:{name:"pins",out(all) { const some = all.filter(p => p.text.trim()).map(p => ({...p})); return some.length ? some : undefined; },in:value => value as Pin[]}});
    const rooms: typeof store = {...store,save() { store.save(); names.save(); }};
    /** By session: the conversation that it shows, if the page has another key for that. A session that goes on with it takes this along.
     *  Kept as long as something of the user is kept there, or the page of the session would not find that after a reload. */
    const laterKeys = new Map<string,string>(), names = createDrafts<{key: string; since: number; /** Its words may be known a moment later than this. */ found?: true}>({fresh:() => ({key:"",since:0}),written:() => false,join:(a,b) => a.since > b.since ? a : b,
        kept:{name:"talk-of",out({key,since,found}) { const its = store.known(key); return (its ? roomOut(its) : found) ? {key,since} : undefined; },in:value => ({...value as {key: string; since: number},found:true})},
        moved(from,session) {
            const name = names.known(session);
            if (from !== session || !name) return;
            name.key = laterKeys.get(name.key) ?? name.key;
            if (keyOfSession(session) !== name.key) { names.forget(session); return; }
            store.move(session,name.key);
            for (const moved of views) moved(session,name.key);
        }});
    /** A name can come from an earlier page or a closed window, and another session may show the conversation since then. */
    function keyOfSession(session: string) {
        const name = names.known(session);
        return name && name.since >= (store.known(name.key)?.since ?? 0) ? name.key : session;
    }
    return {rooms,pins,views,keyOfSession,
        /** This session shows the conversation with that key now, and the one before it does no longer. */
        shows(session: string, key: string) {
            if (keyOfSession(session) === key) return;
            const its = store.of(key), since = its.since = Math.max(Date.now(),(its.since ?? 0) + 1);
            names.keep((_,name) => name.key !== key);
            names.set(session,{key,since});
            rooms.move(session,key);
            names.save();
            // Whether its session is still listed says nothing about the conversation.
            delete rooms.known(key)?.project;
        },
        /** The conversation with the key `to` has this session. What the user said there stands there too, also if another conversation has the key by now under which they said it. */
        belongs(session: string, from: string, to: string) {
            const given = [...rooms.known(from)?.own.values() ?? []].filter(o => o.session === session);
            if (!given.length || from === to) return;
            for (const own of given) { rooms.known(from)!.own.delete(own.id); rooms.of(to).own.set(own.id,own); }
            rooms.save();
        },
        move(from: string, to: string) { laterKeys.set(from,to); names.each(name => { if (name.key === from) name.key = to; }); rooms.move(from,to); },
        end() { window.removeEventListener("pagehide",leave); rooms.each(r => { r.files.forEach(release); }); rooms.end(); pins.end(); names.end(); }};
}
let shared: ReturnType<typeof createRooms> | undefined;
function release(f: Given) { f.stop.abort(); if (f.url && !f.path) URL.revokeObjectURL(f.url); }
const sizeOf = (bytes: number) => bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + "MB" : Math.max(1,Math.round(bytes / 1024)) + "KB";
/** A conversation that the user can go on with although no session shows it now: their next words open one. */
export interface Opening {
    /** Stays the same while the sessions that show the conversation come and go. */
    key: string;
    project: string;
    placeholder: string;
    /** Shown while nothing was said yet. */
    empty: string;
    /** What its tool calls it, if that is known. */
    conversation?: string;
    /** What is known of it while no session shows it. Missing: it is being read. */
    entries?: Answer["entries"];
    more?: boolean;
    shown?: Answer["shown"];
    /** Something happened in it since then, which is being read. Whether words arrived cannot be told before. */
    stale?: boolean;
    /** Read after its last session had ended, so it says more than what that one showed. */
    later?: boolean;
    /** What the user said in it and never arrived, with the session that has it. */
    said?: readonly (Said & {project: string; session: string})[];
    /** That one was taken back. */
    drop?(id: string): void;
    /** What was said cannot be sent before the user has decided something that is shown below. */
    held?: boolean;
    /** Why the user cannot go on in it now. Stands in place of the message box. */
    cannot?: string;
    /** What the user can do about that. */
    ways?: readonly {label: string; title?: string; run(): unknown}[];
    /** Beside the button that sends. */
    tools?: HTMLElement;
    /** Which one a new session would use now. */
    tool?: string;
    /** `send`: of the change that this is a part of, which also tells the end. Answers with the session that got the words. */
    say(id: string, text: string, send: Send, tool?: string, here?: boolean): Promise<string>;
    /** What to call the way without the container, where a new conversation would begin in one. What could not be sent can take it. */
    here?: string;
}

/** The conversation of one session, as its CLI keeps it, and the place to go on with it. */
export function createTalk(app: App, acts: {terminal(): void; /** What decides whether there is a conversation to show has changed. */ changed(): void;
    /** Stand above and below the place where the user writes. */ above?: HTMLElement; below?: HTMLElement;
    /** Shown below steps that did something elsewhere. `key` changes with what they say. */ cards?(steps: Extract<Part,{kind: "steps"}>["steps"]): {key: string; elements(): HTMLElement[]} | undefined;
    /** The conversation that a file shown here came from. What the user says about it goes there. */ source?(session: string): Source | undefined}) {
    const conversations = shared ??= createRooms(), {rooms,pins:drafts,keyOfSession} = conversations;
    /** The conversation that is drawn here. */
    let here = "";
    // What is on screen has only another name, so nobody is disturbed who is typing.
    const moved: Moved = (from,to) => {
        if (opening?.key === from) opening = {...opening,key:to};
        if (here === from) here = to;
        if (here !== to) return;
        if (field.value !== room().draft) field.value = room().draft;
        if (from === to) { drawFiles(); draw(); }
    };
    conversations.views.add(moved);
    const cards = new Map<string,{key: string; element: HTMLElement}>(), pictures = new Map<string,Promise<string | undefined>>();
    let session: Session | undefined, opening: Opening | undefined, visible = false, takesWords = false, shut = false, asking: AbortController | undefined;
    const log = h("div",{class:"talk-log",tabIndex:0,attrs:{role:"log","aria-label":"대화"}}), status = h("span",{class:"talk-status",attrs:{role:"status"}});
    const stop = button("멈추기",() => act("멈추기","talkStop",{}),{kind:"quiet"}), look = button("터미널에서 답하기",acts.terminal);
    /** Other work may be changing files, so it is not ended in passing. */
    const isQuestion = (s: Session) => s.agent?.reads === true;
    const others = () => session ? awaited(page().store.sessions(session.project),session.id) : [];
    /** The others answer all the same, and the conversation goes on with what they said. */
    const enough = button("그만 기다리기",async () => {
        for (const {id,project} of others().filter(isQuestion)) try { await app.change({about:"그만 기다리기",of:{project,session:id},done:() => undefined,run:send => send("delegateCancel",{project,session:id})}); }
            // It has ended by itself meanwhile.
            catch (error) { if (!(error instanceof RequestError && error.code === "not-owner")) app.failed(error); }
    },{kind:"quiet"});
    const files = h("div",{class:"talk-files",hidden:true});
    const field = textarea({rows:1,label:"세션에 할 말",placeholder:"무엇을 할까요?",oninput() { room().draft = field.value; rooms.save(); ready(); void suggest(); }});
    const names = h("div",{class:"talk-names",id:"talk-names",hidden:true,attrs:{role:"listbox","aria-label":"프로젝트 파일"}});
    field.setAttribute("aria-controls","talk-names");
    const chosen = fileInput({multiple:true,onchange:list => { give(list); chosen.value = ""; }}), add = iconButton("attach","파일 첨부",() => chosen.click());
    const submit = iconButton("up","보내기",() => void write());
    submit.classList.add("talk-send");
    const tools = h("span",{class:"talk-tools",hidden:true});
    const why = h("span",{class:"ui-quiet"},""), typeThere = button("터미널에서 입력하기",acts.terminal), ways = h("span",{class:"talk-ways"}), closed = h("div",{class:"talk-closed",hidden:true,data:{clear:""}},why,typeThere,ways);
    const over = h("p",{class:"ui-problem",hidden:true,attrs:{role:"status"}});
    const compose = h("div",{class:"talk-compose",data:{clear:""}},names,files,over,h("div",{class:"talk-write"},add,field,tools,submit),chosen);
    const root = h("div",{class:"session-talk",hidden:true},h("div",{class:"talk-page"},log,h("div",{class:"talk-now talk-doing",data:{clear:""}},status,look,stop,enough),acts.above,compose,acts.below,closed));

    const hereId = () => opening?.key ?? (session ? keyOfSession(session.id) : ""), room = () => rooms.of(hereId());
    const at = () => ({project:session!.project,session:session!.id}), target = (): Target => ({mine:rooms.hold(hereId()),of:about(),open:opening}), about = () => session ? at() : {project:opening!.project};
    /** Where the shown session works, for what helps after a failure. */
    const place = () => session ? scopeOf(session) : opening && {project:opening.project};

    /** What CCC itself asks. No terminal shows that, so it stands above the terminal while the user looks at that. */
    const own = h("div",{class:"talk-above",hidden:true}), ownCards = new Map<string,HTMLElement>();
    const cardOf = (ask: NonNullable<Answer["asks"]>[number]) => askCard(ask,{terminal:acts.terminal,picture:(card,index) => borrowedPicture(app,session!.id,card,index),decide:(allow,answers) => act("물음에 답하기","talkAnswer",{id:ask.id,allow,...(answers ? {answers} : {})})});
    function drawOwn() {
        const open = session && root.hidden ? room().answer?.asks?.filter(a => a.own) ?? [] : [];
        for (const id of ownCards.keys()) if (!open.some(a => a.id === id)) ownCards.delete(id);
        for (const ask of open) if (!ownCards.has(ask.id)) ownCards.set(ask.id,cardOf(ask));
        own.hidden = !open.length;
        if (own.children.length !== open.length || open.some((a,i) => own.children[i] !== ownCards.get(a.id))) own.replaceChildren(...open.map(a => ownCards.get(a.id)!));
    }

    /** The waits grow while the server is away. Once it is back, nothing is waited for. */
    function untilNext(ms: number, signal: AbortSignal) {
        return new Promise<void>(done => {
            const end = () => { clearTimeout(timer); stop(); signal.removeEventListener("abort",end); done(); };
            const timer = setTimeout(end,ms), stop = page().connection.onChange(({online}) => { if (online) end(); });
            signal.addEventListener("abort",end);
        });
    }
    /** One question after the other, each answered when something is new. */
    async function follow(of: Session) {
        const own = asking = new AbortController(), {signal} = own, held = rooms.hold(hereId());
        for (let first = true, pause = 1000; !signal.aborted; first = false) {
            try {
                // The answer leaves out what has not changed since then.
                const before = held().answer, answer = await app.request<Answer>("talkRead",{project:of.project,session:of.id,...(before ? {known:before.state} : {}),wait:first ? 0 : waitMs},signal);
                if (signal.aborted) return;
                const mine = held();
                mine.answer = {...answer,entries:answer.entries ?? before?.entries ?? [],more:answer.more ?? before?.more,missed:answer.missed ?? before?.missed,asks:answer.asks ?? before?.asks,shown:answer.shown ?? before?.shown};
                mine.listened ||= answer.listens;
                // The answer to it was lost, but the server has it.
                for (const s of answer.said) { const own = mine.own.get(s.id); if (own) { own.sent = true; delete own.failed; } }
                for (const id of answer.entered) if (!answer.said.some(s => s.id === id)) {
                    const own = mine.own.get(id);
                    if (!own || answer.readable && !isUnwritten(own,mine.answer)) mine.own.delete(id);
                    else if (!own.sent || own.failed !== undefined) { own.sent = true; delete own.failed; }
                    if (own && !answer.busy && Date.now() - own.at < writesMs) setTimeout(draw,writesMs);
                }
                forgetTaken(mine);
                // The conversation shows only its last part, so what arrived must not be looked for again later.
                for (const own of mine.own.values()) if (own.opens && beganOtherwise(own,mine.answer)) delete own.opens;
                const left = new Set(pending(mine.own.values(),mine.answer).map(o => o.id));
                for (const own of mine.own.values()) if (own.sent && !left.has(own.id) && answer.readable && !isUnwritten(own,mine.answer)) mine.own.delete(own.id);
                rooms.save();
                pause = 1000;
                draw();
                drawOwn();
                acts.changed();
            } catch (error) {
                if (signal.aborted) return;
                // The page says by itself that the server is away. Everything else comes back with the next question.
                const {store} = page();
                // The list is older than the server. A new one leads to the session that goes on with this one, or says that it is gone.
                if (error instanceof RequestError && error.code === "not-found") await store.loadSessions(of.project).catch(() => undefined);
                if (first && !held().answer && store.session(of.project,of.id)) app.failed(error,{about:"대화를 읽지 못했습니다."});
                await untilNext(pause = Math.min(pause * 2,30_000),signal);
            }
        }
    }
    /** Whether it was done. */
    async function act(about: string, action: string, params: object, {of}: Target = target()) {
        // Nothing of it reached a session.
        if (of.session === undefined) return true;
        try { await app.change({about,of,done:() => undefined,run:send => action === "talkAnswer" ? answerAsk(app,send,{...of,...params}) : send(action,{...of,...params})}); return true; }
        catch (error) { app.failed(error); return false; }
    }
    /** Whether nothing can be said now. Not while the conversation is still being read. */
    function shutTo(is: boolean) { if (is !== shut) { shut = is; ready(); } }
    function ready() {
        // The paths of the files go with the words.
        const {files:given} = room(), long = tooLong(withFiles(spoken(field.value),given.flatMap(f => f.path ? [f.path] : [])),32_000);
        setText(over,long);
        over.hidden = !long;
        setButton(submit,{blocked:shut ? "지금은 이 대화에 보낼 수 없습니다. 쓰던 글은 그대로 둡니다." : given.some(f => f.failed !== undefined) ? "전달하지 못한 파일이 있습니다. 그 파일을 뺀 뒤 보내세요." : given.some(f => !f.path) ? "파일을 전달하는 중입니다." : long || (field.value.trim() || given.length ? "" : "할 말을 입력하세요.")});
    }
    /** Files of the project for what is typed after an `@`. */
    let asked = 0;
    async function suggest() {
        const turn = ++asked, word = session && mention(field.value,field.selectionStart);
        if (!word) return drop();
        const {files:found} = await app.request<{files: string[]}>("talkFind",{...at(),query:word.query}).catch(() => ({files:[] as string[]}));
        if (turn !== asked) return;
        names.replaceChildren(...found.map((path,i) => bare({id:"talk-name-" + i,tabIndex:-1,attrs:{role:"option","aria-selected":String(!i)},data:{path},
            // The field keeps the focus.
            onmousedown(event: MouseEvent) { event.preventDefault(); },onclick() { take(path); }},h("span",{},nameOf(path)),h("small",{class:"clip"},path))));
        names.hidden = !found.length;
        mark();
    }
    const picked = () => names.hidden ? undefined : names.querySelector<HTMLElement>("[aria-selected=true]") ?? undefined;
    function mark() { const one = picked(); if (one) field.setAttribute("aria-activedescendant",one.id); else field.removeAttribute("aria-activedescendant"); }
    function drop() { asked++; names.hidden = true; mark(); }
    function take(path: string) {
        const word = mention(field.value,field.selectionStart);
        if (word) field.setRangeText("@" + path + " ",word.from,field.selectionStart,"end");
        room().draft = field.value;
        rooms.save();
        drop();
        ready();
        field.focus();
    }
    /** Without its picture, unless the conversation shows that by now. */
    function takeOut(f: Given) { const mine = room(); release(f); mine.files = mine.files.filter(o => o !== f); rooms.save(); }
    function drawFiles() {
        const given = room().files;
        files.hidden = !given.length;
        files.replaceChildren(...given.map(f => h("div",{class:"talk-file",data:{file:f.name},tip:f.failed ?? f.name},f.url ? h("img",{src:f.url,alt:""}) : false,h("span",{class:"clip"},f.name),
            f.failed !== undefined ? h("small",{class:"warn"},f.failed) : !f.path && h("small",{},"전달하는 중"),nextButton(app,f.next,place()),iconButton("close",f.name + " 빼기",() => { takeOut(f); drawFiles(); field.focus(); }))));
        ready();
    }
    function give(all: readonly File[]) {
        if (!session && !opening || !all.length) return;
        const held = rooms.hold(hereId()), {project} = about();
        for (const file of all) {
            const one: Given = {id:crypto.randomUUID(),name:file.name || "사진.png",stop:new AbortController(),...(file.type.startsWith("image/") ? {url:URL.createObjectURL(file)} : {})};
            held().files.push(one);
            page().connection.file(project,one.name,file,one.stop.signal).then(({path}) => {
                if (one.stop.signal.aborted) return;
                one.path = path;
                rooms.save();
                if (one.url) pictures.set(keyOf(path),Promise.resolve(one.url));
            },error => { ({text:one.failed = "전달하지 못했습니다.",next:one.next} = explain(error) ?? {}); }).finally(() => { if (room() === held()) drawFiles(); });
        }
        drawFiles();
        field.focus();
    }
    async function write() {
        const to = target(), mine = to.mine(), text = spoken(field.value), paths = mine.files.flatMap(f => f.path ? [f.path] : []);
        if (!session && !opening || submit.getAttribute("aria-disabled") === "true" || !text && !paths.length) return;
        field.value = mine.draft = "";
        drop();
        mine.files = [];
        drawFiles();
        await sayNew(withFiles(text,paths),to);
    }
    /** The same ID is the same message, so sending it again never makes two of it. */
    async function say(id: string, text: string, {mine,of,open}: Target, tool = mine().own.get(id)?.tool ?? open?.tool, here = mine().own.get(id)?.here) {
        // What was said after it still waits, so it keeps its place before that.
        const before = mine().own.get(id), keeps = before && [...mine().own.values()].some(o => o.id !== id && o.at >= before.at && !o.sent && !o.arrived);
        // A session that listens takes it. Otherwise, and for another tool, one is opened.
        const goesOn = !open || of.session !== undefined && mine().answer?.listens === true && page().store.session(of.project,of.session)?.refs.runtime === tool;
        const own: Own = {id,text,at:keeps ? before.at : Date.now(),after:(mine().answer?.entries ?? open?.entries)?.at(-1)?.id,sent:false,...(open ? {tool,...(here ? {here} : {})} : {}),...(goesOn ? {} : {opens:true})};
        mine().own.set(id,own);
        rooms.save();
        draw(room() === mine());
        // If the page ends now, the next one must not offer the words as if they had never been sent.
        await settled();
        let failure: ReturnType<typeof explain>;
        try {
            const {value} = await app.change<unknown>({about:"세션에 보낸 말",of,shown:() => visible && !root.hidden && room() === mine(),done:() => undefined,async run(send) {
                try { return await (open ? open.say(id,text,send,tool,here) : send("talkSay",{...of,requestId:id,text})); }
                // Read here, because a failure that the page has told elsewhere has no words any more.
                catch (error) { failure = explain(error); throw error; }
            }});
            own.arrived = true;
            if (open) {
                own.session = value as string;
                // The one that listened has ended meanwhile.
                if (own.session !== of.session) own.opens = true;
            }
            rooms.save();
            // The next answer of the server tells where it is, so until then it counts as being sent.
            // A CLI that was opened for it needs some time until its conversation has it.
            setTimeout(() => { own.sent = true; draw(); },own.opens ? 60_000 : 1500);
        } catch (error) {
            const {text:why = "",next} = failure ?? {};
            if (error instanceof RequestError && error.code === "is-command") own.isCommand = true;
            Object.assign(own,{failed:error instanceof RequestError && error.code === "aborted" ? notSent : "보내지 못했습니다. " + why,next});
            rooms.save();
        }
        draw();
    }
    const sayNew = (text: string, to: Target, tool?: string, here?: true) => say(crypto.randomUUID(),text,to,tool,here);
    /** Being taken back right now, to be sent again. */
    const resending = new Set<string>();
    /** What was taken back in any window goes. If this page did that to send it again and never heard of it, the text is still the user's. */
    function forgetTaken(mine: Room) {
        for (const id of mine.answer?.taken ?? []) {
            const own = mine.own.get(id);
            if (!own || resending.has(id)) continue;
            mine.own.delete(id);
            if (!own.again) continue;
            // The server takes nothing twice under one number.
            const next = crypto.randomUUID();
            mine.own.set(next,{id:next,text:own.text,at:own.at,sent:false,...(own.tool === undefined ? {} : {tool:own.tool}),...(own.here ? {here:own.here} : {}),failed:"다시 보내지 못했습니다."});
        }
    }
    /** Whether nobody gets it any more. What the server never got needs nothing of it.
     *  `ended`: the program that it was given to ended without it, so nobody can have it. */
    async function takeBack(own: ReturnType<typeof pending>[number], {mine,of:shown,open}: Target, ended: boolean, /** An earlier try may have taken it back, and only its answer was lost. */ tried = mine().own.get(own.id)?.again) {
        // Its session may have left the list. The server has the words there all the same.
        const there = shown.session === undefined ? open?.said?.find(s => s.id === own.id) : undefined, of = there ? {project:there.project,session:there.session} : shown;
        if (of.session !== undefined) try {
            const {value:{taken}} = await app.change({about:"보낸 말 지우기",of,done:() => undefined,run:send => send<{taken: boolean}>("talkUnsay",{...of,requestId:own.id})}), known = mine().own.get(own.id);
            if (known) delete known.again;
            if (there) {
                open!.drop?.(own.id);
                if (!taken && !tried) { mine().own.delete(own.id); rooms.save(); app.say("다른 창에서 이미 보냈거나 지운 말입니다."); return false; }
            }
            // One that nobody knows any more is only here.
            else if (!taken && !ended && own.state !== "failed" && (own.state !== "unsure" || mine().answer?.said.some(s => s.id === own.id))) { app.say("그 사이에 전달되어 지울 수 없습니다."); return false; }
            // The page may not have read yet what the program entered before it ended.
            if (ended) {
                const {entries = [],...now} = await app.request<Answer>("talkRead",{project:of.project,session:of.session,wait:0});
                if (!pending([own],{...now,entries}).some(o => o.id === own.id)) { app.say("이미 전달된 말입니다."); return false; }
            }
        } catch (error) { app.failed(error); return false; }
        mine().own.delete(own.id);
        rooms.save();
        return true;
    }
    /** What did not arrive. With an id that the server may have, the same is asked for once more, and nothing has to be taken back.
     *  Otherwise it is a new message, and the old one goes first: if it cannot be taken back, nothing is said. */
    async function repeat(own: ReturnType<typeof pending>[number], to: Target, ended: boolean, here = own.here) {
        if (own.state === "failed") return say(own.id,own.text,to,own.tool,here);
        const {state:_,...kept} = own, tried = to.mine().own.get(own.id)?.again;
        // It may have been written in another window.
        to.mine().own.set(own.id,{...kept,again:true});
        rooms.save();
        resending.add(own.id);
        let isBack = false;
        try { isBack = await takeBack(own,to,ended,tried); }
        finally { resending.delete(own.id); }
        if (isBack) return sayNew(own.text,to,own.tool,here);
        forgetTaken(to.mine());
        rooms.save();
        draw();
    }
    /** Whoever sent it too early wants most of it again, and nothing else has it any more. */
    function deleted(text: string, {mine}: Target) {
        const close = toast(notice({kind:"info",text:"보내지 않고 지웠습니다."},{next:{label:"입력란에 되살리기",run() {
            close();
            const now = mine();
            now.draft = joinTexts(text,now.draft);
            rooms.save();
            if (room() !== now) return;
            field.value = now.draft;
            ready();
            field.focus();
        }}}),{key:"unsaid"});
    }
    const bytesOf = (data: string) => Uint8Array.from(atob(data),c => c.charCodeAt(0));
    const urlOf = (path: string) => {
        const known = pictures.get(keyOf(path)) ?? app.request<{data?: string}>("talkPicture",{project:about().project,path}).then(({data}) => data === undefined ? undefined : URL.createObjectURL(new Blob([bytesOf(data)])),() => undefined);
        pictures.set(keyOf(path),known);
        // It is asked for again when the picture is drawn the next time.
        void known.then(url => { if (url === undefined && pictures.get(keyOf(path)) === known) pictures.delete(keyOf(path)); });
        return known;
    };
    /** Comments go to whoever made the picture, and otherwise to the agent of this conversation. */
    function receiver(from?: string): Receiver | undefined {
        const source = from === undefined ? undefined : acts.source?.(from), to = target(), {of} = to;
        if (!source && !takesWords) return undefined;
        return {label:source ? "‘" + source.title + "’ 스레드에 보냅니다" : "이 대화에 보냅니다",async send(picture,pins,marked) {
            const {key} = picture, copy = marked && (await page().connection.file(of.project,markedName(picture.name),marked)).path;
            const text = withPins(pins,"/shown/" + key,copy), id = crypto.randomUUID();
            if (source) { await source.say(id,text); app.say("‘" + source.title + "’ 스레드에 보냈습니다."); } else void say(id,text,to);
            // The comments have arrived. Without this record only the picture comes without them the next time.
            await app.change({about:"그림에 단 의견",of,done:() => undefined,run:send => send("talkMark",{project:of.project,file:key.split("/")[0],pins})}).catch(() => undefined);
        }};
    }
    interface Seen { path: string; pins: readonly Pin[] }
    /** Pictures that stand together, each a button that opens it. */
    function inRow(all: Seen[], from?: string) {
        return all.map(({path,pins},at) => {
            // What an earlier page wrote about it is there then before the picture is opened.
            drafts.known(keyOf(path));
            const place = bare({class:"talk-picture",tip:nameOf(path) + "\n크게 보고 코멘트 남기기",ariaLabel:nameOf(path) + " 크게 보기" + (pins.length ? ", 코멘트 " + pins.length + "개" : ""),disabled:true,onclick:() => void open()},nameOf(path));
            async function open() {
                const urls = await Promise.all(all.map(p => urlOf(p.path))), there = all.flatMap((p,i) => urls[i] ? [{...p,url:urls[i]!}] : []);
                openPictures(app,there.map(p => {
                    const key = keyOf(p.path), draft = drafts.of(key);
                    return {key,name:nameOf(p.path),url:p.url,pins:p.pins,draft};
                }),there.findIndex(p => p.path === path),receiver(from),drafts.save);
            }
            sizes?.observe(place);
            void urlOf(path).then(url => { if (url) { place.disabled = false; place.replaceChildren(h("img",{src:url,alt:""}),...pins.map((p,i) => pinMark(p,i + 1))); } });
            return place;
        });
    }
    const file = (path: string, size?: number) => bare({class:"talk-file",tip:nameOf(path),onclick:() => { openFile(app,nameOf(path),async () => { const {data} = await app.request<{data?: string}>("talkFile",{project:about().project,path}); return data === undefined ? undefined : bytesOf(data); }); }},
        icon("file"),h("span",{class:"clip"},nameOf(path)),size !== undefined && h("small",{},sizeOf(size)));
    function given({files,caption,by}: ShownNow) {
        const seen = files.filter(f => isPicture(f.name)).map(f => ({path:pathOf(f),pins:f.pins ?? []})), others = files.filter(f => !isPicture(f.name)), source = by === undefined ? undefined : acts.source?.(by);
        return h("figure",{class:"talk-shown"},seen.length > 0 && h("div",{class:"talk-row"},...inRow(seen,by)),others.length > 0 && h("div",{class:"talk-row"},...others.map(f => file(pathOf(f),f.size))),
            (caption || source) && h("figcaption",{},[caption,source && "‘" + source.title + "’ 스레드에서"].filter(Boolean).join(" · ")));
    }
    function words(said: string, more = 0) {
        const comments = pinsIn(said);
        if (comments) return [h("div",{class:"talk-given"},...inRow([{path:comments.picture,pins:comments.pins}])),h("ol",{class:"talk-bubble talk-said"},...comments.pins.map(p => h("li",{},p.text)))];
        const {text:all,paths} = filesIn(saidWords(said)), {text,from} = orderIn(all), seen = inRow(paths.filter(isPicture).map(path => ({path,pins:[]})));
        return [(paths.length > 0 || more > 0) && h("div",{class:"talk-given"},...seen,...paths.filter(p => !isPicture(p)).map(p => file(p)),
            !paths.length && h("span",{class:"talk-file"},"사진 " + more + "장")),!!text && h("div",{class:"talk-bubble"},text),from && h("div",{class:"talk-note"},h("span",{class:"ui-quiet"},from === "main" ? "메인 대화가 맡긴 일" : "메인 에이전트가 맡긴 일"))];
    }
    /** Of a long path the end says which file it is. */
    const aboutOf = (about: string) => { const [,folder,name] = /^((?:~|[A-Za-z]:)?[\\/](?:[^\\/\n]+[\\/])+)([^\\/\n]+)$/.exec(about) ?? []; return name ? [h("span",{class:"clip"},folder),name] : [about]; };
    function make(part: Part): HTMLElement {
        if (part.kind === "user") return h("div",{class:"talk-own"},...words(part.text,part.files));
        if (part.kind === "wrapped") return h("div",{class:"talk-wrapped"},...wrapped(part.raw,part.proof,words),!!part.files && h("span",{class:"talk-file"},"사진 " + part.files + "장"));
        if (part.kind === "answer") return h("div",{class:"talk-answer"},...markdown(part.text));
        if (part.kind === "note") return h("div",{class:"talk-mark"},part.what === "woken" ? "다른 대화의 소식을 읽었습니다" : part.what === "summary" ? "앞의 대화를 요약했습니다" : part.what === "left" ? "그 앞의 작업 일부는 터미널에 있습니다" : part.what === "back" ? backWords(part.to) : "멈췄습니다");
        if (part.kind === "failed") return h("div",{class:"talk-mark"},failureOf(part.why,runtimes[session?.refs.runtime ?? opening?.tool ?? ""] ?? "AI",session?.state === "running") + " ",button("까닭 보기",acts.terminal,{kind:"quiet"}));
        const failed = part.steps.filter(s => s.state === "failed").length;
        return details(summary(part.steps) + (failed ? ` · 실패 ${failed}` : ""),[h("ul",{class:"talk-steps"},...part.steps.map(s =>
            h("li",{data:{state:s.state}},h("span",{},verbOf(s.tool)),h("code",{class:"clip",tip:s.about},...aboutOf(s.about)),s.state === "failed" && h("small",{class:"warn"},"실패"))))]);
    }
    /** The CLI says that it waits a moment before the question itself is there. Until then nobody is sent to the terminal for it. */
    let unknown: {session: string; from: number} | undefined, again: ReturnType<typeof setTimeout> | undefined;
    /** Its program and CCC can both notice the same wait, one after the other. That is no new one, so what the user was told stays. */
    function isPatient(asks: boolean, isUnknown: boolean) {
        clearTimeout(again);
        if (!asks || !isUnknown) { unknown = undefined; return asks; }
        if (unknown?.session !== session!.id) unknown = {session:session!.id,from:Date.now()};
        const rest = unknown.from + 1500 - Date.now();
        if (rest <= 0) return true;
        again = setTimeout(draw,rest);
        return false;
    }
    /** A container can install the tools of the project for minutes before the program starts. Only the terminal shows how far that is. */
    let later: ReturnType<typeof setTimeout> | undefined;
    function isSlow() {
        const rest = (session?.createdAt ?? Date.now()) + 10_000 - Date.now();
        clearTimeout(later);
        if (rest <= 0) return true;
        later = setTimeout(draw,rest);
        return false;
    }
    /** Claude takes words only when nothing is open in its terminal, such as the list of `/model`, and nothing works there, such as `/compact` or a `!command`. Nobody says which. Usually that is at once. */
    let handed: {id: string; at: number} | undefined;
    function isHeld({id,state}: ReturnType<typeof pending>[number]) {
        if (state !== "handed" || session?.refs.runtime !== "claude") return false;
        if (handed?.id !== id) { handed = {id,at:Date.now()}; setTimeout(draw,5000); }
        return Date.now() - handed.at >= 5000;
    }
    /** What its CLI asks in its terminal, while something here waits for that. */
    interface Screen { session: string; end: AbortController; asks?: string }
    let screen: Screen | undefined;
    function leaveScreen() { screen?.end.abort(); screen = undefined; }
    function askedThere(wanted: boolean) {
        if (!wanted || !visible || !session) { leaveScreen(); return undefined; }
        if (screen) return screen.asks;
        const of = session, own: Screen = screen = {session:of.id,end:new AbortController()};
        void load(() => import("../terminal/screen")).then(({followScreen}) => followScreen(app.request,of,text => {
            const asks = openingQuestion(of.refs.runtime,text)?.title;
            if (asks === own.asks) return;
            own.asks = asks;
            draw();
        },own.end.signal),app.failed);
        return undefined;
    }
    // The user looks at the end, and stays there while pictures get their height or the box below grows. Only scrolling up ends that.
    const end = atEnd(log,60);
    let looksAgain = 0;
    // A picture that grows leaves the size of the page as it is, so both are watched.
    const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(end.keep);
    sizes?.observe(log);
    /** The place where the user was reading, until the conversation is drawn that they came back to. */
    let back: number | undefined;
    /** What did not change stays in place, with the focus and with what is folded out. */
    function draw(toEnd = false) {
        if (!session && !opening || root.hidden) return;
        const mine = room(), wanted: HTMLElement[] = [], used = new Set<string>();
        // What a session showed stays while no session does, as long as it is still so.
        if (!session && opening && mine.answer && (isOutdated(mine.answer,opening) || opening.later && ((opening.entries?.length ?? 0) > (mine.answer.entries?.length ?? 0) || !!opening.said?.length))) delete mine.answer;
        const now = mine.answer ?? (opening?.entries && {state:"",entries:opening.entries,more:opening.more,shown:opening.shown,listens:false,busy:false,said:[...opening.said ?? []],entered:[]});
        if (!now) { shutTo(false); if (!log.querySelector(".ui-loading")) { log.replaceChildren(loading("대화를 불러오는 중","talk")); setText(status,""); } look.hidden = stop.hidden = enough.hidden = true; return; }
        const put = (id: string, key: string, build: () => HTMLElement) => {
            if (cards.get(id)?.key !== key) {
                const isOpen = cards.get(id)?.element.querySelector("details")?.open, element = h("article",{class:"talk-entry talk-turn",data:{entry:id}},build());
                if (isOpen) element.querySelector("details")!.open = true;
                cards.set(id,{key,element});
            }
            used.add(id);
            wanted.push(cards.get(id)!.element);
        };
        if (now.missed) put("missed","",() => h("div",{class:"talk-mark"},"이 버전의 CCC가 알아보지 못한 내용이 있습니다. ",button("터미널에서 보기",acts.terminal,{kind:"quiet"})));
        if (now.more) put("more","",() => h("div",{class:"talk-mark"},"더 앞의 대화는 터미널에 있습니다"));
        const files = [...now.shown ?? []];
        const showUntil = (at: number) => { while (files.length && files[0].at < at) { const s = files.shift()!; put("shown:" + s.id,JSON.stringify(s) + (s.by === undefined ? "" : acts.source?.(s.by)?.title ?? ""),() => given(s)); } };
        const all = now.entries ?? [], isCut = session?.restored !== undefined && cutOff(all,session.createdAt ?? 0), behind = isCut ? all.findIndex(e => e.id === isCut.next) : -1;
        const early = behind < 0 ? all : all.slice(0,behind);
        /** Nothing else says that CCC opened the session again, and that nobody goes on with the work by itself. */
        const markCut = () => {
            if (!isCut) return;
            const goesOn = behind < 0 && !mine.own.size && now.listens && !now.busy && session?.state === "running" && session.closed === undefined;
            put("cut",String(goesOn),() => h("div",{class:"talk-mark"},"프로그램이 꺼져 하던 일이 여기서 끊겼습니다. ",goesOn && button("이어서 하기",() => sayNew("프로그램이 꺼져서 하던 일이 끊겼습니다. 어디까지 됐는지 확인하고 이어서 해 주세요.",target()),{kind:"quiet"})));
        };
        for (const part of [...parts(early),...behind < 0 ? [] : [undefined,...parts(all.slice(behind))]]) {
            if (!part) { markCut(); continue; }
            showUntil(part.at);
            const more = part.kind === "steps" ? acts.cards?.(part.steps) : undefined;
            put(part.id,JSON.stringify(part) + (part.kind === "failed" ? session?.state : "") + (more?.key ?? ""),() => more ? h("div",{class:"talk-made"},make(part),...more.elements()) : make(part));
        }
        showUntil(Infinity);
        if (behind < 0) markCut();
        const runs = session?.state === "running";
        // Until a closed session ends, only the user can take that back. What was typed stays for then.
        const takes = runs && session?.closed === undefined, canSay = opening ? !opening.cannot && !(runs && session?.closed !== undefined) : now.listens && takes;
        takesWords = canSay;
        shutTo(!canSay);
        // The first words go with the start of the program. Before it takes them it may ask something, like whether the user trusts the folder.
        const asks = runs && session?.activity?.state === "waiting", waits = isPatient(asks,!now.asks?.length), begins = runs && !now.asks?.length && (asks || session?.activity === undefined && Date.now() - (session?.createdAt ?? 0) < 300_000);
        const open = pending(mine.own.values(),now), isOpen = new Set(open.map(o => o.id)), arrived = [...mine.own.values()].filter(o => (o.left || o.sent || o.arrived) && !isOpen.has(o.id));
        // The conversation has it. Another one that takes this place later would not, and ask the user to send it again.
        for (const own of arrived) mine.own.delete(own.id);
        if (arrived.length) rooms.save();
        const there = askedThere(runs && !now.asks?.length && (waits || open.some(isHeld)));
        // Its program may end before it says a word, for example because it could not be installed. Then nothing more comes of what was said.
        const slow = begins && !waits && open.length > 0 && isSlow();
        const isDead = (own: (typeof open)[number]) => (own.state === "sending" || own.state === "unsure") && own.session !== undefined && own.session === session?.id && (session.state === "exited" || session.state === "lost");
        const isLate = (own: (typeof open)[number]) => own.state === "unsure" && !session && opening?.stale === true;
        // The page was loaded anew while these were on their way. With the same ID nothing is said twice.
        const halted = [...mine.own.values()].filter(o => o.goesOn !== undefined), goOn = halted.filter(o => canSay && isOpen.has(o.id) && Date.now() < o.goesOn!);
        for (const o of halted) { delete o.goesOn; if (!goOn.includes(o)) o.failed = leftHere; }
        for (const {id,text} of goOn.sort((a,b) => a.at - b.at)) void say(id,text,target());
        // The rest is drawn as something that the user can send again.
        if (halted.length) { rooms.save(); draw(toEnd); return; }
        for (const own of open) put("own:" + own.id,own.state + isDead(own) + isHeld(own) + now.drafts + canSay + begins + waits + slow + (there ?? "") + opening?.held + opening?.here + opening?.tool + isLate(own) + (own.failed ?? ""),() => {
            // Whoever sees it go and closes the page at once must not find it again.
            const drop = button("지우기",async () => { const to = target(); if (await takeBack(own,to,isDead(own))) { await settled(); draw(); deleted(own.text,to); } },{kind:"quiet"});
            // With a key the button stays busy when it is drawn anew. Pressed once more meanwhile, it would say the words twice.
            const again = canSay && button(own.state === "kept" ? "보내기" : "다시 보내기",() => repeat(own,target(),isDead(own)),{kind:"quiet",data:{key:"again:" + own.id}});
            const here = canSay && opening?.here !== undefined && !own.here && (own.tool ?? opening.tool) === opening.tool && own.failed !== notSent && button(opening.here,() => repeat(own,target(),isDead(own),true),{kind:"quiet"});
            const note = own.state === "failed" ? [own.failed!,!own.isCommand && nextButton(app,own.next,place()),own.isCommand ? !!session && button("터미널 열기",acts.terminal,{kind:"quiet"}) : again,!own.isCommand && here,drop] : isLate(own) ? [] : isDead(own) ? ["답하기 전에 프로그램이 끝났습니다" + (session!.exitCode ? " (종료 코드 " + session!.exitCode + ")" : "") + ". 터미널에 까닭이 남아 있습니다.",button("까닭 보기",acts.terminal,{kind:"quiet"}),again,here,drop] : (own.state === "unsure" || own.state === "sending") && begins ? slow ? ["아직 시작하는 중입니다. 도구를 처음 설치하면 몇 분 걸릴 수 있습니다. 시작하면 전달합니다.",button("터미널 열기",acts.terminal,{kind:"quiet"})] : [waits ? "터미널에서 먼저 답하면 전달됩니다." : "시작하면 전달합니다."] : own.state === "unsure" ? ["전달됐는지 확인하지 못했습니다.",again,drop]
                : own.state === "refused" ? ["세션이 이 말을 받지 않았습니다. 직접 만든 훅이 막았다면 터미널에 까닭이 있습니다.",button("까닭 보기",acts.terminal,{kind:"quiet"}),again,drop]
                : own.state === "unwritten" ? ["세션이 이 말을 받았지만 대화 기록에 적지 못했습니다. 답은 터미널에 있습니다. 디스크의 남은 공간을 확인하세요.",button("터미널에서 보기",acts.terminal,{kind:"quiet"})]
                : own.state === "kept" ? ["앞의 일이 끊겨 보내지 않았습니다.",again,drop]
                : own.state === "waiting" && now.drafts ? ["터미널에 쓰다 만 글이 있어 기다립니다. 그 글을 보내거나 지우면 전달합니다.",button("터미널 열기",acts.terminal,{kind:"quiet"}),drop]
                : isHeld(own) ? [there ? there + ". 터미널에서 답하면 전달됩니다." : "아직 전달되지 않았습니다. 터미널에서 하는 일이 끝나거나 거기 열려 있는 목록이나 창을 닫으면 전달됩니다.",button("터미널 열기",acts.terminal,{kind:"quiet"})]
                : own.state === "waiting" && now.busy ? ["지금 하는 일이 끝나면 전달합니다",drop] : own.state === "sending" ? [opening?.held ? "아직 보내지 않았습니다. 아래에서 고르면 보냅니다." : own.opens ? "대화를 시작하는 중입니다. 처음에는 조금 걸릴 수 있습니다." : "보내는 중"] : [];
            return h("div",{class:"talk-own"},...words(own.text),note.length > 0 && h("div",{class:"talk-note"},h("span",{class:"ui-quiet"},note[0]),...note.slice(1)));
        });
        const missingIn = missesAnswerIn(all,!isCut && !open.length && !now.asks?.length && !asks && runs && now.listens && !now.busy && session?.activity?.state !== "working");
        clearTimeout(looksAgain);
        // Nothing else may happen until then, so nothing else would show it.
        if (missingIn > 0 && missingIn < Infinity) looksAgain = window.setTimeout(draw,missingIn);
        if (missingIn === 0) put("missing","",() => h("div",{class:"talk-mark"},"답이 대화 기록에 없습니다. 디스크가 가득 차면 답을 적지 못합니다. ",button("터미널에서 보기",acts.terminal,{kind:"quiet"})));
        for (const ask of now.asks ?? []) put("ask:" + ask.id,"",() => cardOf(ask));
        if (!wanted.length) put("empty","",() => h("div",{class:"talk-mark" + (opening ? " talk-first" : "")},opening?.empty ?? "아직 나눈 대화가 없습니다"));
        end.look();
        end.stuck ||= toEnd || !log.childElementCount;
        for (const id of cards.keys()) if (!used.has(id)) cards.delete(id);
        for (const element of [...log.children]) if (!wanted.includes(element as HTMLElement)) element.remove();
        for (const [i,element] of wanted.entries()) if (log.children[i] !== element) keepPut(log,element,log.children[i] ?? null);
        if (back !== undefined) { end.stuck = false; log.scrollTop = back; back = undefined; } else end.keep();
        const jobs = runs && !waits && !now.busy ? others() : [];
        enough.hidden = !jobs.some(isQuestion);
        setText(status,jobs.length ? awaitedWords(jobs) : !runs ? !session || opening ? "" : sessionState(session).label : waits ? there ?? (now.entries?.length || now.asks?.length ? "승인이나 답변을 기다립니다" : "시작하기 전에 답할 것이 있습니다. 로그인, 폴더 확인, 도구 설정일 수 있습니다") : (now.listens ? now.busy : session!.activity?.state === "working")
            && !open.some(isHeld) ? doingNow(now.entries?.at(-1)) : "");
        look.hidden = !waits || !runs || !!now.asks?.length;
        stop.hidden = !now.busy || waits || !runs;
        // What was typed stays in sight, also if it cannot be sent now.
        compose.hidden = !canSay && !isWritten(mine);
        closed.hidden = opening ? !opening.cannot : now.listens || !takes;
        typeThere.hidden = !!opening;
        if (opening?.cannot) setText(why,opening.cannot);
        const offered = opening?.cannot ? opening.ways ?? [] : [], key = opening?.key + " " + offered.map(w => w.label).join();
        if (ways.dataset.shown !== key) {
            ways.dataset.shown = key;
            ways.replaceChildren(...offered.map(({label,title},i) => { const made = button(label,() => opening?.ways?.[i]?.run(),{kind:i ? "quiet" : "plain"}); setTip(made,title); return made; }));
        }
        if (!session || opening) return;
        setText(why,session.refs.runtime === "claude"
            ? (mine.listened ? "Claude Code의 플러그인이" : "Claude Code가 아직 시작하는 중이거나, 플러그인이") + " 꺼져 있거나 이전 버전이라 여기서는 보낼 수 없습니다. 회사 설정이 막았을 수도 있습니다."
            : `${runtimes[session.refs.runtime] ?? "이 도구"}가 아직 준비 중이거나 이전 버전이라 여기서는 보낼 수 없습니다.`);
    }
    field.addEventListener("paste",event => {
        const files = [...event.clipboardData?.files ?? []];
        if (!meansFiles(event.clipboardData?.getData("text/plain") ?? "",files)) return;
        event.preventDefault();
        give(files);
    });
    root.addEventListener("dragover",event => { if (!compose.hidden && event.dataTransfer?.types.includes("Files")) { event.preventDefault(); root.dataset.drop = ""; } });
    root.addEventListener("dragleave",event => { if (!root.contains(event.relatedTarget as Node | null)) delete root.dataset.drop; });
    root.addEventListener("drop",event => { delete root.dataset.drop; if (compose.hidden || !event.dataTransfer?.files.length) return; event.preventDefault(); give([...event.dataTransfer.files]); });
    // While Korean is composed, Enter ends the composition and sends nothing.
    field.addEventListener("keydown",event => {
        if (isComposed(event)) return;
        const one = picked();
        if (one && (event.key === "Enter" || event.key === "Tab")) { event.preventDefault(); return take(one.dataset.path!); }
        if (one && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); return drop(); }
        if (one && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            const all = [...names.children], next = all[(all.indexOf(one) + (event.key === "ArrowDown" ? 1 : all.length - 1)) % all.length];
            one.setAttribute("aria-selected","false");
            next.setAttribute("aria-selected","true");
            return mark();
        }
        if (event.key !== "Enter" || event.shiftKey) return;
        event.preventDefault();
        void write();
    });
    field.addEventListener("blur",drop);
    /** Puts what the user wrote for this conversation into the box. */
    function refresh() {
        here = hereId();
        if (field.value !== room().draft) field.value = room().draft;
        drawFiles();
        ready();
    }
    let followed: string | undefined;
    /** Reads while the session is on screen, also behind its terminal: only the answer tells whether there is a conversation. */
    function sync() {
        const wanted = visible && session ? session.id : undefined;
        if (root.hidden || screen?.session !== wanted) leaveScreen();
        if (wanted === followed) return;
        asking?.abort();
        followed = wanted;
        if (session && wanted) void follow(session);
    }
    return {
        root,own,
        /** Its CLI has listened to the page, so nothing keeps the user in the terminal. While a server starts again the view stays as it is. */
        listens:(id: string) => rooms.known(keyOfSession(id))?.listened === true,
        /** Whether something that the user wrote there would be lost with it. */
        written(id: string) { const mine = rooms.known(keyOfSession(id)); return !!mine && isLeft(mine); },
        known:(id: string) => !!rooms.known(keyOfSession(id))?.answer?.entries?.length,
        show(next: Session | undefined, shown: boolean, focus = false, as?: Opening) {
            if (next && as) conversations.shows(next.id,as.key);
            const key = as?.key ?? (next ? keyOfSession(next.id) : ""), other = key !== here, appears = root.hidden && shown;
            if (other && here && !root.hidden) rooms.of(here).at = end.stuck ? undefined : log.scrollTop;
            session = next;
            opening = as;
            here = key;
            // The user may have written or sent something at another place since.
            if (!other && appears) refresh();
            if (next && key === next.id) room().project = next.project;
            field.placeholder = as?.placeholder ?? "무엇을 할까요?";
            if (tools.firstElementChild !== (as?.tools ?? null)) tools.replaceChildren(...(as?.tools ? [as.tools] : []));
            tools.hidden = !as?.tools;
            root.hidden = !shown || !next && !as;
            if (other) {
                cards.clear();
                log.replaceChildren();
                refresh();
            }
            sync();
            drawOwn();
            if (other) back = room().at;
            if (next || as) draw(back === undefined && (appears || other));
            if (focus && shown && !compose.hidden) field.focus();
        },
        setVisible(next: boolean) { visible = next; if (next && (session || opening)) refresh(); sync(); if (next) draw(); },
        /** The conversation has another key from now on, for example because its tool only now named it. */
        move:(from: string, to: string) => { conversations.move(from,to); },
        /** This session shows the conversation with the key `to`, and no longer the one with the key `from`. */
        belongs:(session: string, from: string, to: string) => { conversations.belongs(session,from,to); },
        /** What was written for a session that the user removed cannot be reached any more, so it is no reason to ask. */
        dirty:() => rooms.written((id,{project}) => project === undefined || id === hereId() || page().store.listed(project) !== "read" || !!page().store.session(project,id)) || drafts.written(),
        dispose() { asking?.abort(); leaveScreen(); clearTimeout(again); conversations.views.delete(moved); if (!conversations.views.size) { conversations.end(); shared = undefined; } for (const p of pictures.values()) void p.then(url => { if (url) URL.revokeObjectURL(url); }); },
    };
}
