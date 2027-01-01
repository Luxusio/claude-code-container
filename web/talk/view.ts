import type { Reach } from "../../src/agent/domain/reach.js";
import { mention } from "../../src/talk/domain/find.js";
import type { ShownNow } from "../../src/talk/application/shown.js";
import { markedName, pinsIn, shownLimits, withPins, type Pin, type ShownFile } from "../../src/talk/domain/shown.js";
import { withoutWords } from "../../src/slash/domain/index.js";
import { orderIn } from "../../src/board/domain/handed.js";
import { isPicture, nameOf, spoken, withFiles, filesIn } from "../../src/talk/domain/files.js";
import { mayBeDone } from "../app/change";
import type { App, Send } from "../app/contract";
import { keepPut, setText } from "../app/dom";
import { createDrafts, joinTexts } from "../app/drafts";
import { settled } from "../app/written";
import { explain, explainLine, type Next } from "../app/errors";
import { nextButton } from "../app/failure";
import { runtimes, sessionState } from "../app/labels";
import type { Session } from "../app/store";
import { RequestError } from "../app/contract";
import { page } from "../app/page";
import { meansFiles } from "../app/pasted";
import { scopeOf } from "../app/where";
import { markdown } from "../assistant/markdown";
import { button, iconButton, setButton } from "../ui/atoms/button";
import { icon } from "../ui/atoms/icon";
import { hideTip, setTip } from "../ui/atoms/tip";
import { textarea, tooLong } from "../ui/atoms/input";
import { restFocus } from "../ui/atoms/rest";
import { h } from "../ui/element";
import { loading } from "../ui/molecules/empty";
import { details } from "../ui/molecules/layout";
import { pressing } from "../ui/organisms/late";
import { answerAsk, askCard } from "./ask";
import { choose } from "./choice";
import { openFile, openPictures, pinMark, type Receiver } from "./viewer";
import { arrivedIn, deliveredIn, isDefinitelyFailed, parts, beganOtherwise, cutOff, doingNow, pending, summary, verbOf, type Answer, type Own, type Part } from "./model";
import { finder } from "../../src/talk/domain/entry.js";
import { wrapped } from "./wrapped";
import "../assistant/panel.css";
import "./view.css";
import { bare } from "../ui/atoms/bare";
import { files as fileInput } from "../ui/atoms/file";

/** A file that the user gives along. `path`: where the agent finds it, once it is there. */
interface Given { id: string; name: string; /** Until it is there, so that it can be sent again. */ file?: File; path?: string; failed?: string; /** The same can work a moment later. */ again?: boolean; next?: Next; url?: string; stop: AbortController }
/** Something waits in the message box. */
const isWritten = ({draft,files}: Room) => !!draft.trim() || files.length > 0;
/** Shown-picture pins awaiting `talkMark`, persisted across reload until sent or resolved. */
interface PendingMark { of: Target["of"]; file: string; pins: Pin[]; /** Failed once in this session; waits for explicit retry or reload instead of looping. */ failed?: true }
/** What one session has here. It stays while the user looks at another one. */
interface Room { answer?: Answer; /** The session whose `talkRead` produced `answer`. */ answerSession?: string; listened?: boolean; draft: string; files: Given[]; own: Map<string,Own>; marks?: PendingMark[]; /** Where the user was reading: the entry at the upper edge, and how far below that edge it began. In pixels alone it would move with every picture that comes later. Missing: at the end. */ at?: {entry: string; below: number}; /** Of its session. */ project?: string;
    /** When its present session began to show this conversation, if the page has another key for it. What an earlier session knew of it is older. */ since?: number }
export interface Source { title: string; say(id: string, text: string): Promise<unknown> }
/** Where something goes that the user says: the conversation in which they said it, whatever they look at when it is sent. */
interface Target { mine: () => Room; of: {project: string; session?: string}; open?: Opening }
/** Whether an `Own` belongs to an earlier session than `current` (not the current session and not what `current` restored). */
const isOtherSession = (own: Own, current?: Session) => own.session !== undefined
    && (current !== undefined ? (own.session !== current.id && current.restored !== own.session) : !!own.detached);
/** Whether `answer` from the current session already tracks `own` (e.g. carried over via `said.carry(resumeOf, id)`). */
const carriedIn = (own: Own, answer?: Pick<Answer,"said" | "entered" | "taken">) => !!answer
    && (answer.said.some(s => s.id === own.id) || answer.entered.includes(own.id) || !!answer.taken?.includes(own.id));
const otherOwnState = (own: Own): Own & {state: Reach | "sending" | "failed"} => ({...own,state:own.failed !== undefined ? "failed" : "unsure"});
function stateOf({own,answer,answerSession}: Room) {
    const same: Own[] = [], others: ReturnType<typeof pending> = [];
    for (const o of own.values()) {
        if (o.session !== undefined && !carriedIn(o,answer) && (answerSession !== undefined ? o.session !== answerSession : !!o.detached)) others.push(otherOwnState(o));
        else same.push(o);
    }
    return [...pending(same,answer ?? {said:[],entered:[]}),...others];
}
/** Something of the user is only here: it was never sent, or never arrived. */
const isLeft = (r: Room) => isWritten(r) || stateOf(r).some(o => r.own.has(o.id) && o.state !== "waiting" && o.state !== "handed" && o.state !== "entered");
/** Whether the server has accepted or delivered this message (not failed, refused, kept, sending, or unsure). */
const isConfirmed = (state: Reach | "sending" | "failed") => state === "waiting" || state === "handed" || state === "entered";
const waitMs = 15_000;
/** What tells a file from all others, in the path of any of its copies. */
const keyOf = (path: string) => path.split(/[/\\]/).slice(-2).join("/");
/** The server finds its copy by the end of a path. */
const pathOf = (f: ShownFile) => "/shown/" + f.id + "/" + f.name;
/** What of a room outlives the page. For what the server has taken, the server answers, unless a session was only just opened for it. */
function roomOut({draft,files,own,marks,since}: Room) {
    const given = files.flatMap(({name,path}) => path ? [{name,path}] : []), said = [...own.values()].filter(o => !(o.sent || o.arrived) || o.opens || o.session !== undefined || !!o.mark).map(({next:_,arrived,left:_left,detached:_detached,...o}) => ({...o,sent:o.sent || arrived === true}));
    const keptMarks = marks?.filter(m => m.pins.length > 0).map(({failed:_failed,...m}) => m) ?? [];
    return draft.trim() || given.length || said.length || keptMarks.length ? {draft,files:given,own:said,...(keptMarks.length ? {marks:keptMarks} : {}),since} : undefined;
}
function roomIn(value: unknown): Room | undefined {
    const {draft = "",files = [],own = [],marks,since} = (value ?? {}) as Partial<{since: number; draft: string; files: {name: string; path: string}[]; own: (Own & {tool?: string})[]; marks: PendingMark[]}>;
    const validMarks = Array.isArray(marks) ? marks.filter(m => typeof m?.file === "string" && m.file && typeof m.of?.project === "string" && m.of.project && Array.isArray(m.pins) && m.pins.length > 0) : undefined;
    return {since,draft,files:files.map(f => ({...f,id:f.path,stop:new AbortController()})),
        own:new Map(own.map(({tool:_tool,...o}) => {
            const interrupted = !o.sent && o.failed === undefined;
            const definitelyFailed = !o.sent && o.failed !== undefined && !o.unsure;
            return [o.id,{...o,...(definitelyFailed ? {} : {left:true as const}),...(interrupted ? {unsure:true as const,failed:"CCC가 닫혀 보내지 못했습니다."} : {})}];
        })),
        ...(validMarks?.length ? {marks:validMarks} : {})};
}
type Moved = (from: string, to: string) => void;
/** What the user wrote in each conversation, and what is known of it. One for all places of the page that show conversations: the same one can be the main one of its
 *  project, a thread beside that, and a session by itself. */
function createRooms() {
    let ended = false, checkSeq = 0;
    const checking = new Map<string,number>();
    const marking = new WeakSet<PendingMark>();
    const views = new Set<Moved>(), store = createDrafts<Room>({fresh:() => ({draft:"",files:[],own:new Map<string,Own>()}),
        written:isLeft,
        join(a,b) {
            for (const [id,own] of a.own) if (!b.own.has(id)) b.own.set(id,own);
            const seenPaths = new Set(b.files.flatMap(f => f.path ? [f.path] : []));
            const extraFiles: Given[] = [];
            for (const f of a.files) {
                if (f.path && seenPaths.has(f.path)) { release(f); continue; }
                if (f.path) seenPaths.add(f.path);
                extraFiles.push(f);
            }
            b.files.unshift(...extraFiles);
            // Prefer live in-flight (or failed) mark objects over deserialized copies so dropMark(mine, entry) still finds them by identity.
            const markKey = (m: PendingMark) => JSON.stringify([m.of.project,m.of.session ?? "",m.file,m.pins]);
            const byKey = new Map<string,PendingMark>();
            for (const m of [...b.marks ?? [],...a.marks ?? []]) {
                const k = markKey(m), prev = byKey.get(k);
                if (!prev || marking.has(m) && !marking.has(prev) || !marking.has(prev) && m.failed && !prev.failed) byKey.set(k,m);
            }
            const joinedMarks = [...byKey.values()];
            return Object.assign(b,{...a,...b,...(joinedMarks.length ? {marks:joinedMarks} : {}),answer:b.answer ?? a.answer,answerSession:b.answer ? b.answerSession : a.answerSession,listened:a.listened || b.listened,since:Math.max(a.since ?? 0,b.since ?? 0) || undefined,draft:joinTexts(a.draft,b.draft)});
        },
        kept:{name:"talk",out:roomOut,in:roomIn,unkept:r => r.files.some(f => !f.path)},
        moved(from,to) {
            // Words that an earlier page kept under a session can come in when its conversation is known already.
            const key = from === to ? keyOfSession(to) : to;
            if (key !== to) { store.move(to,key); return; }
            const since = store.known(to)?.since ?? 0;
            if (since) names.keep((_,name) => name.key !== to || name.since >= since);
            for (const moved of views) moved(from,to);
        }});
    const pins = createDrafts<Pin[]>({fresh:() => [],written:all => all.some(p => p.text.trim()),
        // The viewer writes into the list that it was given.
        join(a,b) { b.unshift(...a); return b; },
        kept:{name:"pins",out(all) { const some = all.filter(p => p.text.trim()).map(p => ({...p})); return some.length ? some : undefined; },in:value => value as Pin[]}});
    const pinWishes = createDrafts<{meaning: string; id: string; copy?: string; open?: boolean}>({
        fresh:() => ({meaning:"",id:""}),
        written:() => false,
        join:(_,b) => b,
        kept:{name:"pin-wish",
            out:w => w.id ? {meaning:w.meaning,id:w.id,...(w.copy !== undefined ? {copy:w.copy} : {})} : undefined,
            in:v => { const w = v as Partial<{meaning: string; id: string; copy?: string}>; return w?.meaning && w.id ? {meaning:w.meaning,id:w.id,copy:w.copy,open:true} : undefined; }},
    });
    const rooms: typeof store = {...store,save() { store.save(); names.save(); }};
    /** By session: the conversation that it shows, if the page has another key for that. A session that goes on with it takes this along.
     *  Kept as long as something of the user is kept there, or the page of the session would not find that after a reload. */
    const laterKeys = new Map<string,string>(), names = createDrafts<{key: string; since: number; /** Its words may be known a moment later than this. */ found?: true}>({fresh:() => ({key:"",since:0}),written:() => false,join:(a,b) => a.since > b.since ? a : b,
        kept:{name:"talk-of",out({key,since,found}) { const its = store.known(key); return (its ? roomOut(its) : found) ? {key,since} : undefined; },in:value => ({...value as {key: string; since: number},found:true})},
        moved(from,session) {
            const name = names.known(session);
            if (from !== session || !name) return;
            name.key = laterKeys.get(name.key) ?? name.key;
            const seq = ++checkSeq;
            checking.set(session,seq);
            void (async () => {
                try {
                    const seen = new Set<string>();
                    for (let target = name.key;;) {
                        if (seen.has(target)) { names.forget(session); return; }
                        seen.add(target);
                        await store.fetched(target);
                        if (ended || checking.get(session) !== seq) return;
                        const latest = names.known(session);
                        if (!latest) return;
                        latest.key = laterKeys.get(latest.key) ?? latest.key;
                        if (latest.key !== target) { target = latest.key; continue; }
                        checking.delete(session);
                        if (keyOfSession(session) !== latest.key) { names.forget(session); return; }
                        store.move(session,latest.key);
                        for (const moved of views) moved(session,latest.key);
                        return;
                    }
                } finally {
                    if (checking.get(session) === seq) checking.delete(session);
                }
            })();
        }});
    /** A name can come from an earlier page or a closed window, and another session may show the conversation since then. */
    function keyOfSession(session: string) {
        if (checking.has(session)) return session;
        const name = names.known(session);
        if (!name) return session;
        if (name.since >= (store.known(name.key)?.since ?? 0)) return name.key;
        names.forget(session);
        return session;
    }
    const failedToasts = new Map<string,() => void>(), markToasts = new Map<string,() => void>(), markMines = new WeakMap<PendingMark,() => Room>(), pictures = new Map<string,Promise<string | undefined>>(), extraUrls = new Set<string>();
    const clearFailed = (id: string) => { failedToasts.get(id)?.(); failedToasts.delete(id); };
    const clearMarkToast = (file: string) => { markToasts.get(file)?.(); markToasts.delete(file); };
    function hasFailedMark(file: string) {
        let found = false;
        rooms.each(r => { if ((r.marks ?? []).some(m => m.file === file && m.failed)) found = true; });
        return found;
    }
    function dropMark(mine: () => Room, entry: PendingMark) {
        const list = mine().marks;
        if (list) {
            const idx = list.indexOf(entry);
            if (idx >= 0) list.splice(idx,1);
            if (!list.length) delete mine().marks;
            rooms.save();
        }
        if (!hasFailedMark(entry.file)) clearMarkToast(entry.file);
    }
    async function sendMark(app: App, mine: () => Room, entry: PendingMark) {
        if (ended || marking.has(entry)) return;
        markMines.set(entry,mine);
        marking.add(entry);
        delete entry.failed;
        if (!hasFailedMark(entry.file)) clearMarkToast(entry.file);
        let next = 0;
        try {
            for (; next < entry.pins.length; next += shownLimits.pins)
                await app.change({about:"그림에 단 의견",of:entry.of,quiet:true,done:() => undefined,
                    run:send => send("talkMark",{project:entry.of.project,file:entry.file,pins:entry.pins.slice(next,next + shownLimits.pins)})});
            dropMark(mine,entry);
        } catch (error) {
            if (next) entry.pins = entry.pins.slice(next);
            if (error instanceof RequestError && error.code === "not-found") { dropMark(mine,entry); return; }
            // `talkMark` appends on the server: if the request may have taken effect, do not auto-retry on reload.
            if (mayBeDone(error)) dropMark(mine,entry);
            else { entry.failed = true; rooms.save(); }
            if (ended) return;
            const retryable = !mayBeDone(error) || hasFailedMark(entry.file);
            app.failed(error,{about:"그림에 의견 표시:",scope:entry.of,key:"talk-mark:" + entry.file,
                onTold:close => { markToasts.set(entry.file,close); },
                again:retryable ? () => {
                    if (ended) return;
                    const toRetry: [() => Room,PendingMark][] = [];
                    rooms.each(r => {
                        for (const one of r.marks ?? [])
                            if (one.file === entry.file && one.failed)
                                toRetry.push([markMines.get(one) ?? (() => r),one]);
                    });
                    for (const [owner,one] of toRetry) void sendMark(app,owner,one);
                } : undefined});
        } finally {
            marking.delete(entry);
        }
    }
    return {rooms,pins,pinWishes,views,keyOfSession,failedToasts,clearFailed,marking,sendMark,pictures,
        isEnded:() => ended,
        keepPicture(key: string, url: string) {
            if (!pictures.has(key)) pictures.set(key,Promise.resolve(url));
            else extraUrls.add(url);
        },
        /** This session shows the conversation with that key now, and the one before it does no longer. */
        shows(session: string, key: string) {
            const current = keyOfSession(session);
            checking.delete(session);
            if (current === key) return;
            const its = store.of(key), since = its.since = Math.max(Date.now(),(its.since ?? 0) + 1);
            let detached = false;
            names.keep((_,name) => { if (name.key === key) { detached = true; return false; } return true; });
            names.set(session,{key,since});
            rooms.move(session,key);
            names.save();
            if (detached) for (const moved of views) moved(key,key);
            // Whether its session is still listed says nothing about the conversation.
            delete rooms.known(key)?.project;
        },
        move(from: string, to: string) {
            laterKeys.set(from,to);
            let renamed = false;
            names.each(name => { if (name.key === from) { name.key = to; renamed = true; } });
            rooms.move(from,to);
            if (renamed) names.save();
        },
        end() {
            ended = true; checking.clear();
            for (const close of failedToasts.values()) close(); failedToasts.clear();
            for (const close of markToasts.values()) close(); markToasts.clear();
            rooms.each(r => { r.files.forEach(release); });
            for (const p of pictures.values()) void p.then(url => { if (url) URL.revokeObjectURL(url); });
            pictures.clear();
            for (const url of extraUrls) URL.revokeObjectURL(url);
            extraUrls.clear();
            rooms.end(); pins.end(); pinWishes.end(); names.end();
        }};
}
let shared: ReturnType<typeof createRooms> | undefined, talks = 0;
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
    /** Inline action beside `empty` (e.g. retry after failed resting transcript fetch). */
    emptyAction?: {label: string; run(): unknown};
    /** What is known of it while no session shows it. Missing: it is being read. */
    entries?: Answer["entries"];
    more?: boolean;
    shown?: Answer["shown"];
    /** What was said cannot be sent before the user has decided something that is shown below. */
    held?: boolean;
    /** Why the user cannot go on in it now. Stands in place of the message box. */
    cannot?: string;
    /** What the user can do about that. */
    ways?: readonly {label: string; title?: string; run(): unknown}[];
    /** Beside the button that sends. */
    tools?: HTMLElement;
    /** `send`: of the change that this is a part of, which also tells the end. Answers with the session that got the words. */
    say(id: string, text: string, send: Send): Promise<string>;
}

/** The conversation of one session, as its CLI keeps it, and the place to go on with it. */
export function createTalk(app: App, acts: {terminal(): void; /** What decides whether there is a conversation to show has changed. */ changed(): void;
    /** Stand above and below the place where the user writes. */ above?: HTMLElement; below?: HTMLElement;
    /** Shown below steps that did something elsewhere. `key` changes with what they say. */ cards?(steps: Extract<Part,{kind: "steps"}>["steps"]): {key: string; elements(): HTMLElement[]} | undefined;
    /** The conversation that a file shown here came from. What the user says about it goes there. */ source?(session: string): Source | undefined;
    /** Looks up a session by ID across the project family (including worktree projects). */ session?(id: string): Session | undefined}) {
    const conversations = shared ??= createRooms(), {rooms,pins:drafts,pinWishes,keyOfSession,failedToasts,clearFailed,marking,pictures} = conversations;
    const shownIds = new Set<string>(), inFlightChecks = new Set<string>(), checkedOnce = new Set<string>(), checkedExited = new Set<string>();
    const lookupSession = (id: string) => acts.session?.(id) ?? (session || opening ? page().store.session(about().project,id) : undefined);
    function enqueueMark(mine: () => Room, of: Target["of"], mark: {file: string; pins: Pin[]}) {
        const entry: PendingMark = {of,file:mark.file,pins:[...mark.pins]};
        (mine().marks ??= []).push(entry);
        rooms.save();
        return conversations.sendMark(app,mine,entry);
    }
    function flushMark(mine: () => Room, own: Own | undefined, of: Target["of"]) {
        const mark = own?.mark;
        if (!own || !mark) return;
        delete own.mark;
        void enqueueMark(mine,of,mark);
    }
    function flushMarks(mine: () => Room) {
        const list = mine().marks;
        if (!list?.length) return;
        for (const entry of [...list]) if (!entry.failed && !marking.has(entry)) void conversations.sendMark(app,mine,entry);
    }
    /** The conversation that is drawn here. */
    let here = "", showing = false, mergedWhileShowing = false, composing = false, pendingDraft: {prefix: string; suffix: string} | undefined;
    /** Defers a room draft merge while Korean IME composition is active so field.value is never clobbered mid-syllable. */
    function deferDraft(merged: string) {
        const cur = field.value, prev = pendingDraft ?? {prefix:"",suffix:""}, full = joinTexts(prev.prefix,cur,prev.suffix);
        if (cur && merged.endsWith(full)) {
            const added = merged.slice(0,merged.length - full.length).replace(/\n\n$/,"");
            pendingDraft = {prefix:joinTexts(added,prev.prefix),suffix:prev.suffix};
        } else if (cur && merged.startsWith(full)) {
            const added = merged.slice(full.length).replace(/^\n\n/,"");
            pendingDraft = {prefix:prev.prefix,suffix:joinTexts(prev.suffix,added)};
        } else {
            pendingDraft = {prefix:merged,suffix:""};
        }
    }
    // What is on screen has only another name, so nobody is disturbed who is typing.
    const moved: Moved = (from,to) => {
        if (opening?.key === from) opening = {...opening,key:to};
        if (here === from) here = to;
        const actual = hereId(), detached = here !== actual && (here === from || here === to);
        if (detached) {
            here = actual;
            if (showing) { mergedWhileShowing = true; return; }
            if (session && actual === session.id) room().project = session.project;
            if (followed && followed === session?.id) { followed = undefined; sync(); }
        } else if (here !== to) return;
        if (showing) { mergedWhileShowing = true; return; }
        if (field.value !== room().draft) {
            if (composing) deferDraft(room().draft);
            else {
                pendingDraft = undefined;
                field.value = room().draft;
                ready();
            }
        }
        late(drawFiles);
        late(redraw);
    };
    conversations.views.add(moved);
    const cards = new Map<string,{key: string; element: HTMLElement}>();
    let session: Session | undefined, opening: Opening | undefined, visible = false, takesWords = false, shut = false, openingPicture = false, asking: AbortController | undefined;
    const log = h("div",{class:"talk-log",tabIndex:0,attrs:{role:"log","aria-label":"대화"}}), status = h("span",{class:"talk-status",attrs:{role:"status"}});
    const stop = button("멈추기",() => act("멈추기","talkStop",{}),{kind:"quiet"}), look = button("터미널에서 답하기",acts.terminal);
    const files = h("div",{class:"talk-files",hidden:true,attrs:{role:"group","aria-label":"함께 보낼 파일"}});
    const draftValue = () => pendingDraft ? joinTexts(pendingDraft.prefix,field.value,pendingDraft.suffix) : field.value;
    const field = textarea({rows:1,label:"세션에 할 말",placeholder:"무엇을 할까요?",oninput() { room().draft = draftValue(); rooms.save(); ready(); void suggest(); }});
    field.addEventListener("compositionstart",() => { composing = true; });
    field.addEventListener("compositionend",() => {
        composing = false;
        if (!pendingDraft) return;
        const {prefix,suffix} = pendingDraft;
        pendingDraft = undefined;
        const next = joinTexts(prefix,field.value,suffix);
        room().draft = next;
        if (field.value !== next) field.value = next;
        rooms.save();
        ready();
    });
    const names = h("div",{class:"talk-names",id:"talk-names-" + ++talks,hidden:true,attrs:{role:"listbox","aria-label":"프로젝트 파일"},onmousedown(event: MouseEvent) { event.preventDefault(); }});
    field.setAttribute("role","combobox");
    field.setAttribute("aria-autocomplete","list");
    field.setAttribute("aria-haspopup","listbox");
    field.setAttribute("aria-expanded","false");
    field.setAttribute("aria-controls",names.id);
    const chosen = fileInput({multiple:true,onchange:list => { give(list); chosen.value = ""; }}), add = iconButton("attach","파일 첨부",() => chosen.click());
    const submit = iconButton("up","보내기",() => void write());
    submit.classList.add("talk-send");
    const tools = h("span",{class:"talk-tools",hidden:true});
    const why = h("span",{class:"ui-quiet"},""), typeThere = button("터미널에서 입력하기",acts.terminal), ways = h("span",{class:"talk-ways"}), closed = h("div",{class:"talk-closed",hidden:true,data:{clear:""}},why,typeThere,ways);
    const over = h("p",{class:"ui-problem",hidden:true,attrs:{role:"status"}});
    const writeRow = h("div",{class:"talk-write"},add,field,tools,submit);
    const compose = h("div",{class:"talk-compose",data:{clear:""}},names,files,over,writeRow,chosen);
    /** Keeps the main AI picker reachable even when `compose` is hidden behind a `cannot` notice (e.g. missing file). */
    function placeTools() {
        const inClosed = compose.hidden && !closed.hidden && !!opening?.tools;
        const host = inClosed ? closed : writeRow, before = inClosed ? null : submit;
        if (tools.parentElement === host) return;
        const active = document.activeElement, held = active && tools.contains(active) ? active as HTMLElement : undefined;
        keepPut(host,tools,before);
        if (held && document.activeElement !== held) held.focus({preventScroll:true});
    }
    const root = h("div",{class:"session-talk",hidden:true},h("div",{class:"talk-page"},log,h("div",{class:"talk-now talk-doing",data:{clear:""}},status,look,stop),acts.above,compose,acts.below,closed));

    /** What is drawn anew under a press never gets its click, so what nobody pressed for waits until that has come. */
    let disposed = false;
    const sentTimers = new Set<ReturnType<typeof setTimeout>>(), repeating = new Set<string>();
    const waiting = new Set<() => void>(), pressed = pressing(root,() => { if (disposed) return; const all = [...waiting]; waiting.clear(); for (const run of all) run(); });
    function late(run: () => void) { if (disposed) return; if (pressed()) waiting.add(run); else run(); }
    const redraw = () => { draw(); };
    /** The control in use was drawn anew or is gone: the same one gets the focus, or else the place around it. */
    function goOn(held: Element, around: Element, place: HTMLElement) {
        const key = held instanceof HTMLElement ? held.dataset.key : undefined;
        const same = key === undefined ? undefined : around.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
        same?.focus({preventScroll:true});
        if (!same || document.activeElement !== same) restFocus(place);
    }

    const hereId = () => opening?.key ?? (session ? keyOfSession(session.id) : ""), room = () => rooms.of(hereId());
    const at = () => ({project:session!.project,session:session!.id}), target = (): Target => ({mine:rooms.hold(hereId()),of:about(),open:opening}), about = () => session ? at() : {project:opening!.project};
    /** Where the shown session works, for what helps after a failure. */
    const place = () => session ? scopeOf(session) : opening && {project:opening.project};

    /** What CCC itself asks. No terminal shows that, so it stands above the terminal while the user looks at that. */
    const own = h("div",{class:"talk-above",hidden:true}), ownCards = new Map<string,HTMLElement>();
    const cardOf = (ask: NonNullable<Answer["asks"]>[number]) => askCard(ask,{terminal:acts.terminal,decide:(allow,answers) => act("물음에 답하기","talkAnswer",{id:ask.id,allow,...(answers ? {answers} : {})})});
    function drawOwn() {
        if (disposed) return;
        const held = document.activeElement, isHere = !!held && own.contains(held);
        const open = session && root.hidden ? room().answer?.asks?.filter(a => a.own) ?? [] : [];
        for (const id of ownCards.keys()) if (!open.some(a => a.id === id)) ownCards.delete(id);
        for (const ask of open) if (!ownCards.has(ask.id)) ownCards.set(ask.id,cardOf(ask));
        own.hidden = !open.length;
        const wanted = open.map(a => ownCards.get(a.id)!);
        // Whoever answers one of them goes on with that while others come and go.
        for (const element of [...own.children]) if (!wanted.includes(element as HTMLElement)) element.remove();
        for (const [i,element] of wanted.entries()) if (own.children[i] !== element) keepPut(own,element,own.children[i] ?? null);
        if (isHere && (!held.isConnected || own.hidden)) {
            const place = !own.hidden ? own : own.parentElement;
            if (place && !place.closest("[hidden]")) restFocus(place);
        }
    }

    /** The waits grow while the server is away. Once it is back, nothing is waited for. */
    function untilNext(ms: number, signal: AbortSignal) {
        if (signal.aborted) return Promise.resolve();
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
                const before = held().answerSession === of.id ? held().answer : undefined;
                const answer = await app.request<Answer>("talkRead",{project:of.project,session:of.id,...(before ? {known:before.state} : {}),wait:first ? 0 : waitMs},signal);
                if (signal.aborted) return;
                const mine = held();
                mine.answer = {...answer,entries:answer.entries ?? before?.entries ?? [],more:answer.more ?? before?.more,missed:answer.missed ?? before?.missed,asks:answer.asks ?? before?.asks,shown:answer.shown ?? before?.shown};
                mine.answerSession = of.id;
                mine.listened ||= answer.listens;
                // The answer to it was lost, but the server has it — or a resumed session carried it from its predecessor.
                const targetOf = {project:of.project,session:of.id};
                for (const s of answer.said) {
                    const own = mine.own.get(s.id);
                    if (own && isOtherSession(own,of)) { own.session = of.id; delete own.detached; }
                    clearFailed(s.id);
                    if (isConfirmed(s.reach)) flushMark(held,own,targetOf);
                    if (own) { own.sent = true; delete own.failed; delete own.unsure; }
                }
                for (const id of answer.entered) {
                    const own = mine.own.get(id);
                    if (own && isOtherSession(own,of)) { own.session = of.id; delete own.detached; }
                    if (own) { own.sent = true; delete own.failed; delete own.unsure; }
                    clearFailed(id);
                    flushMark(held,own,targetOf);
                    if (!answer.said.some(s => s.id === id)) mine.own.delete(id);
                }
                for (const id of answer.taken ?? []) {
                    const own = mine.own.get(id);
                    if (own && isOtherSession(own,of)) { own.session = of.id; delete own.detached; }
                    clearFailed(id);
                    if (!answer.said.some(s => s.id === id)) mine.own.delete(id);
                }
                // The conversation shows only its last part, so what arrived must not be looked for again later.
                const same = [...mine.own.values()].filter(o => !isOtherSession(o,of));
                for (const own of same) if (own.opens && beganOtherwise(own,mine.answer)) delete own.opens;
                const left = new Set(pending(same,mine.answer).map(o => o.id));
                for (const own of same) if ((own.sent || own.arrived || own.left || own.unsure && own.failed !== undefined && deliveredIn(own,mine.answer)) && !left.has(own.id)) {
                    if (deliveredIn(own,mine.answer)) { own.sent = true; flushMark(held,own,targetOf); }
                    mine.own.delete(own.id);
                    clearFailed(own.id);
                }
                rooms.save();
                flushMarks(held);
                pause = 1000;
                late(redraw);
                drawOwn();
                acts.changed();
            } catch (error) {
                if (signal.aborted) return;
                // The page says by itself that the server is away. Everything else comes back with the next question.
                const {store} = page();
                // The list is older than the server. A new one leads to the session that goes on with this one, or says that it is gone.
                if (error instanceof RequestError && error.code === "not-found") await store.loadSessions(of.project).catch(() => undefined);
                if (signal.aborted) return;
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
        catch (error) { app.failed(error,{about:"‘" + about + "’:"}); return false; }
    }
    /** Whether nothing can be said now. Not while the conversation is still being read. */
    function shutTo(is: boolean) { if (is !== shut) { shut = is; ready(); } }
    function ready() {
        // The paths of the files go with the words.
        const {files:given} = room(), draft = draftValue(), long = tooLong(withFiles(spoken(draft),given.flatMap(f => f.path ? [f.path] : [])),32_000);
        setText(over,long);
        over.hidden = !long;
        setButton(submit,{blocked:shut ? "지금은 이 대화에 보낼 수 없습니다. 쓰던 글은 그대로 둡니다." : given.some(f => f.failed !== undefined) ? "전달하지 못한 파일이 있습니다. 그 파일을 뺀 뒤 보내세요." : given.some(f => !f.path) ? "파일을 전달하는 중입니다." : long || (draft.trim() || given.length ? "" : "할 말을 입력하세요.")});
    }
    /** Files of the project for what is typed after an `@`. */
    let asked = 0, pendingSuggest: (() => void) | undefined, shownMention: string | undefined, shownFrom: number | undefined;
    const mentionKey = (word: ReturnType<typeof mention>) => word ? word.from + ":" + word.query : undefined;
    const flushSuggest = () => { const run = pendingSuggest; pendingSuggest = undefined; run?.(); };
    async function suggest() {
        if (disposed || !visible || root.hidden) return drop();
        const turn = ++asked, forHere = here, word = session && mention(field.value,field.selectionStart);
        if (!word) return drop();
        // Moving the caret to another @token must hide the previous token's options while the new query loads.
        if (shownFrom !== undefined && shownFrom !== word.from && !names.hidden) {
            names.hidden = true;
            names.replaceChildren();
            mark();
        }
        const key = mentionKey(word)!;
        shownMention = key;
        shownFrom = word.from;
        const {files:found} = await app.request<{files: string[]}>("talkFind",{...at(),query:word.query}).catch(() => ({files:[] as string[]}));
        const apply = () => {
            if (disposed || turn !== asked || here !== forHere || !visible || root.hidden) return;
            if (mentionKey(mention(field.value,field.selectionStart)) !== key) return drop();
            names.replaceChildren(...found.map((path,i) => bare({id:names.id + "-" + i,tabIndex:-1,attrs:{role:"option","aria-selected":String(!i)},data:{path},
                // The field keeps the focus.
                onmousedown(event: MouseEvent) { event.preventDefault(); },onclick() { take(path); }},h("span",{},nameOf(path)),h("small",{class:"clip"},path))));
            names.hidden = !found.length;
            if (!found.length) { shownMention = undefined; shownFrom = undefined; }
            // It opens over the conversation. With a keyboard on the screen that is not high enough for all of them.
            names.style.maxHeight = Math.max(0,compose.getBoundingClientRect().top - root.getBoundingClientRect().top - 12) + "px";
            mark();
        };
        if (disposed || turn !== asked || here !== forHere || !visible || root.hidden) return;
        if (mentionKey(mention(field.value,field.selectionStart)) !== key) return drop();
        // One of them is just being taken.
        if (!names.hidden && pressed()) { pendingSuggest = apply; late(flushSuggest); return; }
        pendingSuggest = undefined;
        apply();
    }
    const picked = () => names.hidden ? undefined : names.querySelector<HTMLElement>("[aria-selected=true]") ?? undefined;
    function mark() {
        field.setAttribute("aria-expanded",String(!names.hidden));
        const one = picked();
        if (one) { field.setAttribute("aria-activedescendant",one.id); one.scrollIntoView({block:"nearest"}); }
        else field.removeAttribute("aria-activedescendant");
    }
    function drop() { asked++; pendingSuggest = undefined; shownMention = undefined; shownFrom = undefined; names.hidden = true; mark(); }
    function take(path: string) {
        const word = mention(field.value,field.selectionStart);
        if (word) field.setRangeText("@" + path + " ",word.from,field.selectionStart,"end");
        room().draft = draftValue();
        rooms.save();
        drop();
        ready();
        field.focus();
    }
    /** Without its picture, unless the conversation shows that by now. */
    function takeOut(f: Given) { const mine = room(); release(f); mine.files = mine.files.filter(o => o !== f); rooms.save(); }
    function drawFiles() {
        const given = room().files, held = document.activeElement, isHere = !!held && files.contains(held);
        files.hidden = !given.length;
        files.replaceChildren(...given.map(f => h("div",{class:"talk-file",data:{file:f.name},tip:f.failed ?? f.name},f.url ? h("img",{src:f.url,alt:""}) : false,h("span",{class:"clip"},f.name),
            f.failed !== undefined ? h("small",{class:"warn"},f.failed) : !f.path && h("small",{},"전달하는 중"),nextButton(app,f.next,place()),!!f.file && f.again && button("다시 시도",() => { hand(f); drawFiles(); },{kind:"quiet",data:{key:"again " + f.id}}),iconButton("close",f.name + " 빼기",() => { takeOut(f); drawFiles(); },{data:{key:"drop " + f.id}}))));
        if (isHere) goOn(held,files,files.hidden ? log : files);
        ready();
    }
    function hand(one: Given) {
        const held = rooms.hold(hereId()), {project} = about();
        delete one.failed;
        delete one.next;
        delete one.again;
        page().connection.file(project,one.name,one.file!,one.stop.signal).then(({path}) => {
            if (one.stop.signal.aborted || conversations.isEnded()) return;
            one.path = path;
            delete one.file;
            rooms.save();
            if (one.url) conversations.keepPicture(keyOf(path),one.url);
        },error => {
            if (one.stop.signal.aborted || conversations.isEnded()) return;
            const shown = explain(error);
            Object.assign(one,{failed:shown ? explainLine(shown) : "전달하지 못했습니다.",next:shown?.next,again:shown?.kind !== "input"});
        }).finally(() => { if (!disposed && room() === held()) late(drawFiles); });
    }
    function give(all: readonly File[]) {
        if (!session && !opening || !all.length) return;
        const held = rooms.hold(hereId());
        for (const file of all) {
            const one: Given = {id:crypto.randomUUID(),name:file.name || "사진.png",file,stop:new AbortController(),...(file.type.startsWith("image/") ? {url:URL.createObjectURL(file)} : {})};
            held().files.push(one);
            hand(one);
        }
        drawFiles();
        field.focus();
    }
    async function write() {
        const to = target(), mine = to.mine(), text = spoken(draftValue()), paths = mine.files.flatMap(f => f.path ? [f.path] : []);
        if (!session && !opening) return;
        // The button says why not. With nothing written that needs no words.
        if (submit.getAttribute("aria-disabled") === "true") { if (isWritten(mine)) submit.click(); return; }
        pendingDraft = undefined;
        field.value = mine.draft = "";
        drop();
        mine.files = [];
        drawFiles();
        await sayNew(withFiles(text,paths),to);
    }
    /** The same ID is the same message, so sending it again never makes two of it. */
    async function say(id: string, text: string, {mine,of,open}: Target, mark?: Own["mark"]): Promise<boolean> {
        clearFailed(id);
        const prev = mine().own.get(id);
        const wasUnsure = !!prev?.unsure || (!!prev?.left && !prev.sent && !isDefinitelyFailed(prev));
        const own: Own = {id,text,at:wasUnsure ? prev!.at : Date.now(),sent:false,...(wasUnsure ? {unsure:true as const} : {}),...(open ? {opens:true} : of.session !== undefined ? {session:of.session} : {}),...(mark ? {mark} : {})};
        mine().own.set(id,own);
        rooms.save();
        draw(room() === mine());
        // If the page ends now, the next one must not offer the words as if they had never been sent.
        await settled();
        const sessionName = of.session ? app.sessionName?.(of.project,of.session) : undefined;
        const aboutText = sessionName ? `세션 ‘${sessionName}’에 보낸 말` : "세션에 보낸 말";
        let failure: ReturnType<typeof explain>, ok = false;
        try {
            const {value} = await app.change<unknown>({about:aboutText,of,shown:() => !disposed && visible && !root.hidden && room() === mine(),quiet:() => mine().own.get(id) !== own || own.sent,done:() => undefined,
                go:{label:of.session ? "세션 열기" : "프로젝트 열기",run:() => {
                    failedToasts.delete(id);
                    if (of.session) choose(of.session,"talk");
                    return app.select({project:of.project,...(of.session ? {session:of.session} : {})});
                }},
                failedKey:"talk-fail:" + id,onTold:close => { failedToasts.set(id,close); },
                async run(send) {
                    try { return await (open ? open.say(id,text,send) : send("talkSay",{...of,requestId:id,text})); }
                    // Read here, because a failure that the page has told elsewhere has no words any more.
                    catch (error) { failure = explain(error); throw error; }
                }});
            ok = true;
            if (mine().own.get(id) === own) {
                own.arrived = true;
                delete own.unsure;
                flushMark(mine,own,of);
                if (open) own.session = value as string;
                const currentAnswer = mine().answer;
                if (currentAnswer && (!own.session || mine().answerSession === own.session) && !pending([own],currentAnswer).length) mine().own.delete(id);
                rooms.save();
                // The next answer of the server tells where it is, so until then it counts as being sent.
                // A CLI that was opened for it needs some time until its conversation has it.
                const timer = setTimeout(() => { sentTimers.delete(timer); own.sent = true; if (!disposed) late(redraw); },open ? 60_000 : 1500);
                sentTimers.add(timer);
            }
        } catch (error) {
            if (mine().own.get(id) !== own || own.sent) {
                if (own.sent) ok = true;
                clearFailed(id);
            } else {
                const why = failure ? explainLine(failure) : "", next = failure?.next;
                if (error instanceof RequestError && error.code === "is-command") own.isCommand = true;
                if (failure?.kind === "unsure") own.unsure = true;
                Object.assign(own,{failed:error instanceof RequestError && error.code === "aborted" ? "보내지 않았습니다."
                    // It may have arrived. Then the server knows it by its ID and does not take it a second time.
                    : failure?.kind === "unsure" ? "전달됐는지 확인하지 못했습니다. 다시 보내도 두 번 전달되지 않습니다." : "보내지 못했습니다. " + (why || "연결 상태를 확인한 뒤 다시 보내세요."),next});
                rooms.save();
            }
        }
        if (!disposed) late(redraw);
        return ok;
    }
    const sayNew = (text: string, to: Target, mark?: Own["mark"]) => say(crypto.randomUUID(),text,to,mark);
    /** Whether nobody gets it any more. What the server never got needs nothing of it. */
    /** `ended`: the program that it was given to ended without it, so nobody can have it. */
    async function takeBack(own: ReturnType<typeof pending>[number], {mine,of}: Target, ended: boolean) {
        if (own.state === "failed" && isDefinitelyFailed(own)) {
            mine().own.delete(own.id);
            clearFailed(own.id);
            rooms.save();
            return true;
        }
        const other = isOtherSession(own,session) && !carriedIn(own,mine().answer);
        if (other) {
            const prev = lookupSession(own.session!), prevOf = {project:prev?.project ?? of.project,session:own.session!};
            try {
                let olderError: RequestError | undefined;
                await app.change({about:"보낸 말 지우기",of:prevOf,done:() => undefined,async run(send) {
                    olderError = undefined;
                    try { return await send<{taken: boolean}>("talkUnsay",{...prevOf,requestId:own.id}); }
                    catch (error) {
                        if (error instanceof RequestError && error.code === "not-found") return {taken:false};
                        if (error instanceof RequestError && error.code === "older-server") { olderError = error; return {taken:false}; }
                        throw error;
                    }
                }});
                let answer: Answer | undefined;
                try { answer = await app.request<Answer>("talkRead",{project:prevOf.project,session:prevOf.session,wait:0}); }
                catch (error) { if (!(error instanceof RequestError && error.code === "not-found")) throw error; }
                // If `of.session` resumed `prevOf.session`, `said.carry` moved `own` onto `of.session` — check `of` too so we never double-send or orphan a carried item.
                let carried: Answer | undefined;
                if (of.session !== undefined && of.session !== prevOf.session && (!answer || !arrivedIn(own,answer))) {
                    try { carried = await app.request<Answer>("talkRead",{project:of.project,session:of.session,wait:0}); }
                    catch (error) { if (!(error instanceof RequestError && error.code === "not-found")) throw error; }
                }
                const prevDelivered = !!answer && deliveredIn(own,answer), carriedDelivered = !!carried && deliveredIn(own,carried);
                if (prevDelivered || carriedDelivered) {
                    flushMark(mine,mine().own.get(own.id),carriedDelivered ? of : prevOf);
                    mine().own.delete(own.id);
                    clearFailed(own.id);
                    rooms.save();
                    if (!disposed) late(redraw);
                    app.say("이미 전달된 말입니다.");
                    return false;
                }
                if (olderError && answer) throw olderError;
                if (answer && answer.said.some(s => s.id === own.id)) {
                    app.say("그 사이에 전달되어 지울 수 없습니다.");
                    return false;
                }
                if (carried && carried.said.some(s => s.id === own.id) && of.session !== undefined) {
                    const {value:{taken}} = await app.change({about:"보낸 말 지우기",of,done:() => undefined,run:send => send<{taken: boolean}>("talkUnsay",{...of,requestId:own.id})});
                    if (!taken) { app.say("그 사이에 전달되어 지울 수 없습니다."); return false; }
                }
            } catch (error) { app.failed(error,{about:"‘보낸 말 지우기’:"}); return false; }
        } else if (of.session !== undefined) try {
            const {value:{taken}} = await app.change({about:"보낸 말 지우기",of,done:() => undefined,run:send => send<{taken: boolean}>("talkUnsay",{...of,requestId:own.id})});
            const needsCheck = ended || own.state === "unsure" || (own.state === "failed" && !isDefinitelyFailed(own));
            // One that nobody knows any more is only here.
            if (!taken && !needsCheck && own.state !== "failed") { app.say("그 사이에 전달되어 지울 수 없습니다."); return false; }
            // The page may not have read yet what the program entered or accepted.
            if (!taken && needsCheck) {
                const {entries = [],...now} = await app.request<Answer>("talkRead",{project:of.project,session:of.session,wait:0});
                const latest = {...now,entries};
                if (deliveredIn(own,latest)) {
                    flushMark(mine,mine().own.get(own.id),of);
                    if (mine().answer === undefined || mine().answerSession === of.session) {
                        mine().answer = latest;
                        mine().answerSession = of.session;
                    }
                    if (!latest.said.some(s => s.id === own.id)) mine().own.delete(own.id);
                    else {
                        const stored = mine().own.get(own.id);
                        if (stored) { stored.sent = true; delete stored.failed; delete stored.unsure; }
                    }
                    clearFailed(own.id);
                    rooms.save();
                    if (!disposed) late(redraw);
                    app.say("이미 전달된 말입니다.");
                    return false;
                }
                if (latest.said.some(s => s.id === own.id)) {
                    app.say("그 사이에 전달되어 지울 수 없습니다.");
                    return false;
                }
            }
        } catch (error) { app.failed(error,{about:"‘보낸 말 지우기’:"}); return false; }
        mine().own.delete(own.id);
        clearFailed(own.id);
        rooms.save();
        return true;
    }
    /** What did not arrive. With an id that the server may have, the same is asked for once more, and nothing has to be taken back.
     *  Otherwise it is a new message, and the old one goes first: if it cannot be taken back, nothing is said. */
    function repeat(own: ReturnType<typeof pending>[number], to: Target, ended: boolean) {
        if (repeating.has(own.id)) return;
        repeating.add(own.id);
        return (async () => {
            const other = isOtherSession(own,session) && !carriedIn(own,to.mine().answer);
            if (own.state === "failed" && !(!isDefinitelyFailed(own) && other)) { await say(own.id,own.text,to,own.mark); return; }
            const mark = own.mark;
            if (await takeBack(own,to,ended)) await sayNew(own.text,to,mark);
        })().finally(() => { repeating.delete(own.id); });
    }
    const bytesOf = (data: string) => Uint8Array.from(atob(data),c => c.charCodeAt(0));
    const urlOf = (path: string, project = about().project) => {
        const key = keyOf(path), existing = pictures.get(key);
        if (existing) return existing;
        const known = app.request<{data?: string}>("talkPicture",{project,path}).then(({data}) => data === undefined || conversations.isEnded() ? undefined : URL.createObjectURL(new Blob([bytesOf(data)])),() => undefined);
        pictures.set(key,known);
        // It is asked for again when the picture is drawn the next time.
        void known.then(url => { if (url === undefined && pictures.get(key) === known) pictures.delete(key); });
        return known;
    };
    /** Comments go to whoever made the picture, and otherwise to the agent of this conversation. */
    function receiver(from?: string, to: Target = target()): Receiver | undefined {
        const source = from === undefined ? undefined : acts.source?.(from), {of} = to;
        if (!source && !takesWords) return undefined;
        return {label:source ? "‘" + source.title + "’ 스레드에 보냅니다" : "이 대화에 보냅니다",async send(picture,pins,marked) {
            const {key} = picture, mark = picture.shown ? {file:key.split("/")[0],pins} : undefined;
            const wishKey = source ? of.project + " " + from + " " + key : undefined, meaning = source ? JSON.stringify(pins) : "";
            const earlier = wishKey ? await pinWishes.fetched(wishKey) : undefined;
            const same = earlier?.meaning === meaning ? earlier : undefined;
            const copy = same ? same.copy : marked ? (await page().connection.file(of.project,markedName(picture.name),marked)).path : undefined;
            const id = same?.id ?? crypto.randomUUID(), text = withPins(pins,"/shown/" + key,copy);
            if (!source) return {confirmed:say(id,text,to,mark)};
            const current = {meaning,id,copy,open:same?.open};
            pinWishes.set(wishKey!,current);
            await settled();
            try {
                await source.say(id,text);
                if (pinWishes.known(wishKey!) === current) pinWishes.forget(wishKey!);
                app.say("‘" + source.title + "’ 스레드에 보냈습니다.");
                if (mark) void enqueueMark(to.mine,of,mark);
            } catch (error) {
                const stays = mayBeDone(error) && (error as {code?: string}).code !== "uncertain";
                const offline = error instanceof RequestError && error.code === "offline";
                if (stays) { current.open = true; pinWishes.save(); }
                else if (!(offline && same?.open) && pinWishes.known(wishKey!) === current) pinWishes.forget(wishKey!);
                throw error;
            }
        }};
    }
    interface Seen { path: string; pins: readonly Pin[] }
    /** Pictures that stand together, each a button that opens it. */
    function inRow(all: Seen[], from?: string, isShown: boolean | (() => boolean) = false) {
        const ofProject = about().project;
        return all.map(({path,pins}) => {
            // What an earlier page wrote about it is there then before the picture is opened.
            drafts.known(keyOf(path));
            const openTip = nameOf(path) + "\n크게 보고 코멘트 남기기";
            const openLabel = nameOf(path) + " 크게 보기" + (pins.length ? ", 코멘트 " + pins.length + "개" : "");
            const retryLabel = nameOf(path) + " 다시 불러오기";
            const place = bare({class:"talk-picture",tip:openTip,ariaLabel:openLabel,disabled:true,data:{key:"picture " + keyOf(path)},onclick:() => void open()},nameOf(path));
            let failed = false, loading = false;
            async function loadThumb(retry = false) {
                if (loading) return;
                loading = true;
                failed = false;
                if (retry) place.setAttribute("aria-busy","true"); else place.disabled = true;
                place.replaceChildren(nameOf(path));
                try {
                    const url = await urlOf(path,ofProject);
                    if (disposed) return;
                    if (url) {
                        place.disabled = false;
                        place.ariaLabel = openLabel;
                        setTip(place,openTip);
                        place.replaceChildren(h("img",{src:url,alt:""}),...pins.map((p,i) => pinMark(p,i + 1)));
                    } else {
                        failed = true;
                        place.disabled = false;
                        place.ariaLabel = retryLabel;
                        setTip(place,retryLabel);
                        place.replaceChildren(nameOf(path) + " (다시 불러오기)");
                    }
                } finally {
                    loading = false;
                    place.removeAttribute("aria-busy");
                }
            }
            async function open() {
                if (loading || disposed || !visible || root.hidden) return;
                if (failed) { await loadThumb(true); return; }
                if (openingPicture) return;
                openingPicture = true;
                try {
                    const forHere = here, ofTarget = target(), targetProject = ofTarget.of.project, to = receiver(from,ofTarget);
                    const urls = await Promise.all(all.map(p => urlOf(p.path,targetProject))), there = all.flatMap((p,i) => urls[i] ? [{...p,url:urls[i]!}] : []);
                    const index = there.findIndex(p => p.path === path);
                    if (disposed || !visible || root.hidden || here !== forHere || index < 0 || document.querySelector?.("dialog.talk-viewer[open]")) return;
                    const shown = typeof isShown === "function" ? isShown() : isShown;
                    openPictures(app,there.map(p => {
                        const key = keyOf(p.path), draft = drafts.of(key);
                        return {key,name:nameOf(p.path),url:p.url,pins:p.pins,draft,shown};
                    }),index,to,drafts.save,() => { if (!disposed) goOn(place,log,log); });
                } finally { openingPicture = false; }
            }
            sizes?.observe(place);
            void loadThumb();
            return place;
        });
    }
    const file = (path: string, size?: number) => {
        const place = bare({class:"talk-file",tip:nameOf(path),data:{key:"file " + keyOf(path)},onclick:() => {
            const ofProject = about().project;
            openFile(app,nameOf(path),async () => { const {data} = await app.request<{data?: string}>("talkFile",{project:ofProject,path}); return data === undefined ? undefined : bytesOf(data); },() => { if (!disposed) goOn(place,log,log); });
        }},icon("file"),h("span",{class:"clip"},nameOf(path)),size !== undefined && h("small",{},sizeOf(size)));
        return place;
    };
    function given({files,caption,by}: ShownNow) {
        const seen = files.filter(f => isPicture(f.name)).map(f => ({path:pathOf(f),pins:f.pins ?? []})), others = files.filter(f => !isPicture(f.name)), source = by === undefined ? undefined : acts.source?.(by);
        return h("figure",{class:"talk-shown"},seen.length > 0 && h("div",{class:"talk-row"},...inRow(seen,by,true)),others.length > 0 && h("div",{class:"talk-row"},...others.map(f => file(pathOf(f),f.size))),
            (caption || source) && h("figcaption",{},[caption,source && "‘" + source.title + "’ 스레드에서"].filter(Boolean).join(" · ")));
    }
    function words(said: string, more = 0) {
        const comments = pinsIn(said);
        if (comments) return [h("div",{class:"talk-given"},...inRow([{path:comments.picture,pins:comments.pins}],undefined,() => shownIds.has(keyOf(comments.picture).split("/")[0]))),h("ol",{class:"talk-bubble talk-said"},...comments.pins.map(p => h("li",{},p.text)))];
        const {text:all,paths} = filesIn(withoutWords(said)), {text,from} = orderIn(all), seen = inRow(paths.filter(isPicture).map(path => ({path,pins:[]})),undefined,false);
        return [(paths.length > 0 || more > 0) && h("div",{class:"talk-given"},...seen,...paths.filter(p => !isPicture(p)).map(p => file(p)),
            !paths.length && h("span",{class:"talk-file"},"사진 " + more + "장")),!!text && h("div",{class:"talk-bubble"},text),from && h("div",{class:"talk-note"},h("span",{class:"ui-quiet"},from === "main" ? "메인 대화가 맡긴 일" : "메인 에이전트가 맡긴 일"))];
    }
    /** Of a long path the end says which file it is. */
    const aboutOf = (about: string) => { const [,folder,name] = /^((?:~|[A-Za-z]:)?[\\/](?:[^\\/\n]+[\\/])+)([^\\/\n]+)$/.exec(about) ?? []; return name ? [h("span",{class:"clip"},folder),h("span",{class:"clip"},name)] : [about]; };
    function make(part: Part): HTMLElement {
        if (part.kind === "user") return h("div",{class:"talk-own"},...words(part.text,part.files));
        if (part.kind === "wrapped") return h("div",{class:"talk-wrapped"},...wrapped(part.raw,part.proof,words),!!part.files && h("span",{class:"talk-file"},"사진 " + part.files + "장"));
        if (part.kind === "answer") return h("div",{class:"talk-answer"},...markdown(part.text));
        if (part.kind === "note") return h("div",{class:"talk-mark"},part.what === "woken" ? "다른 대화의 소식을 읽었습니다" : part.what === "summary" ? "앞의 대화를 요약했습니다" : part.what === "left" ? "그 앞의 작업 일부는 터미널에 있습니다" : "멈췄습니다");
        const [failed,refused] = (["failed","refused"] as const).map(state => part.steps.filter(s => s.state === state).length);
        return details(summary(part.steps) + (failed ? ` · 실패 ${failed}` : "") + (refused ? ` · 거절 ${refused}` : ""),[h("ul",{class:"talk-steps"},...part.steps.map(s =>
            h("li",{data:{state:s.state}},h("span",{},verbOf(s.tool)),h("code",{class:"clip",tip:s.about},...aboutOf(s.about)),s.state === "failed" ? h("small",{class:"warn"},"실패") : s.state === "refused" && h("small",{},"거절"))))]);
    }
    /** The CLI says that it waits a moment before the question itself is there. Until then nobody is sent to the terminal for it. */
    let waitsFor = "", from = 0, again: ReturnType<typeof setTimeout> | undefined;
    function isPatient(isUnknown: boolean) {
        const what = session!.id + " " + session!.activity!.since;
        if (what !== waitsFor) { waitsFor = what; from = Date.now(); }
        const rest = from + 1500 - Date.now();
        clearTimeout(again);
        if (!isUnknown || rest <= 0) return true;
        again = setTimeout(() => { late(redraw); },rest);
        return false;
    }
    /** The user looks at the end, and stays there while pictures get their height or the box below grows. Only scrolling up ends that. */
    let stuck = true, top = 0;
    function toLast() {
        if (stuck) log.scrollTop = log.scrollHeight;
        // With less in it the page moves up by itself. Its event comes later, perhaps when a picture is there again, and must not look like the user.
        top = log.scrollTop;
    }
    /** Restores the saved reading position once the log has height. Answers whether `back` was handled (restored or still waiting for height). */
    function applyBack() {
        const there = back && cards.get(back.entry)?.element;
        if (!back || !there) return false;
        if (!log.clientHeight) return true;
        stuck = false;
        log.scrollTop += belowEdge(there) - back.below;
        top = log.scrollTop;
        back = undefined;
        gestured = false;
        seen = reading();
        return true;
    }
    // A picture that grows leaves the size of the page as it is, so both are watched.
    const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => {
        if (!log.clientHeight) gestured = false;
        if (back) { if (!applyBack()) toLast(); } else toLast();
    });
    sizes?.observe(log);
    const isAtEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    /** The place where the user was reading, until the conversation is drawn that they came back to. */
    let back: Room["at"];
    /** True only after a real user scroll gesture while `back` is pending, so layout/clamping scroll events do not cancel `back`. */
    let gestured = false;
    const scrollKeys = new Set(["ArrowUp","ArrowDown","PageUp","PageDown","Home","End"," "]);
    log.addEventListener("wheel",() => { if (back && log.clientHeight) gestured = true; },{passive:true});
    log.addEventListener("touchmove",() => { if (back && log.clientHeight) gestured = true; },{passive:true});
    log.addEventListener("pointerdown",event => {
        if (back && log.clientHeight && event.target === log && (event.offsetX < 0 || event.offsetX >= log.clientWidth || event.offsetY < 0 || event.offsetY >= log.clientHeight)) gestured = true;
    },{passive:true});
    log.addEventListener("keydown",event => { if (back && log.clientHeight && scrollKeys.has(event.key)) gestured = true; });
    /** The same, noted while it can be measured: whoever hides this may do it without a word. */
    let seen: Room["at"];
    const belowEdge = (e: Element) => e.getBoundingClientRect().top - log.getBoundingClientRect().top;
    function reading(): Room["at"] {
        const edge = log.getBoundingClientRect().top, first = [...log.children].find(e => e.getBoundingClientRect().bottom > edge) as HTMLElement | undefined;
        if (!log.clientHeight) return seen;
        return stuck || !first?.dataset.entry ? undefined : {entry:first.dataset.entry,below:belowEdge(first)};
    }
    /** What did not change stays in place, with the focus and with what is folded out. */
    function draw(toEnd = false) {
        if (disposed || !session && !opening || root.hidden) return;
        const mine = room(), wanted: HTMLElement[] = [], used = new Set<string>(), held = document.activeElement, isHere = !!held && root.contains(held);
        // What a session showed stays while no session does.
        const now = mine.answer ?? (opening?.entries && {state:"",entries:opening.entries,more:opening.more,shown:opening.shown,listens:false,busy:false,said:[],entered:[]});
        let kept: HTMLElement | undefined;
        const put = (id: string, key: string, build: () => HTMLElement, who?: string) => {
            if (cards.get(id)?.key !== key) {
                const before = cards.get(id)?.element.querySelector("details"), isOpen = before?.open, element = h("article",{class:"talk-entry talk-turn",data:{entry:id},...(who ? {ariaLabel:who} : {})},build());
                const nextDetails = isOpen ? element.querySelector("details") : null;
                if (nextDetails) nextDetails.open = true;
                if (held && before?.firstElementChild === held) kept = element.querySelector("summary") ?? undefined;
                cards.set(id,{key,element});
            }
            used.add(id);
            wanted.push(cards.get(id)!.element);
        };
        const putOwn = (own: ReturnType<typeof pending>[number], {canSay,begins,waits,runs,listens,busy,loaded = true,starting = false,other = false}: {canSay: boolean; begins: boolean; waits: boolean; runs: boolean; listens: boolean; busy: boolean; loaded?: boolean; starting?: boolean; other?: boolean}) => {
            const ownSession = other ? lookupSession(own.session!) : session;
            const checkKey = own.id + " " + own.session;
            const checking = other && inFlightChecks.has(checkKey) && !checkedOnce.has(checkKey);
            // Its program may end before it says a word, for example because it could not be installed. Then nothing more comes of what was said.
            const dead = !checking && (own.state === "sending" || own.state === "unsure") && own.session !== undefined
                && (other ? (ownSession ? ownSession.state === "exited" || ownSession.state === "lost" : checkedExited.has(checkKey))
                    : own.session === session?.id && (session.state === "exited" || session.state === "lost"));
            const effectiveBegins = other ? false : begins, effectiveLoaded = other ? !checking : loaded;
            const runtime = session?.refs.runtime ?? "", hasSession = Boolean(session);
            const refusedText = runtime === "claude" ? "세션이 이 말을 받지 않았습니다. 터미널에서 일을 멈췄다면, 터미널에서 한 번 입력한 뒤에 다시 받습니다."
                : runtime === "codex" ? "세션이 이 말을 받지 않았습니다. 터미널에 확인 창이나 오류가 떠 있는지 확인한 뒤 다시 보내세요."
                : hasSession ? "세션이 이 말을 받지 않았습니다. 터미널 상태를 확인한 뒤 다시 보내세요." : "세션이 이 말을 받지 않았습니다.";
            const openDead = other
                ? (ownSession ? () => { choose(ownSession.id,"terminal"); app.select({project:ownSession.project,session:ownSession.id}); } : undefined)
                : acts.terminal;
            put("own:" + own.id,JSON.stringify([own.state,dead,other,checking,ownSession?.id ?? "",ownSession?.state ?? "",canSay,effectiveBegins,waits,runs && listens,effectiveLoaded,starting,!!opening?.held,own.failed ?? "",busy,runtime,hasSession,!!own.opens,!!own.isCommand,own.next ?? ""]),() => {
                const drop = button("지우기",() => {
                    if (repeating.has(own.id)) return;
                    repeating.add(own.id);
                    return takeBack(own,target(),dead).then(ok => { if (ok) draw(); }).finally(() => { repeating.delete(own.id); });
                },{kind:"quiet",data:{key:"drop " + own.id}});
                const again = canSay && button(own.state === "kept" ? "보내기" : "다시 보내기",() => repeat(own,target(),dead),{kind:"quiet",data:{key:"again " + own.id}});
                const note = own.state === "failed" ? [own.failed!,!own.isCommand && nextButton(app,own.next,place()),own.isCommand ? hasSession && button("터미널 열기",acts.terminal,{kind:"quiet",data:{key:"terminal " + own.id}}) : again,drop] : dead ? ["답하기 전에 프로그램이 끝났습니다. 터미널에 까닭이 남아 있습니다.",openDead && button("까닭 보기",openDead,{kind:"quiet",data:{key:"terminal " + own.id}}),again,drop] : (own.state === "unsure" || own.state === "sending") && effectiveBegins ? [waits ? "터미널에서 먼저 답하면 전달됩니다." : "시작하면 전달합니다."] : own.state === "unsure" ? (effectiveLoaded ? ["전달됐는지 확인하지 못했습니다.",again,drop] : ["보내는 중"])
                    : own.state === "refused" ? [refusedText,hasSession && button("터미널 열기",acts.terminal,{kind:"quiet",data:{key:"terminal " + own.id}}),again,drop]
                    : own.state === "kept" ? ["앞의 일이 끊겨 보내지 않았습니다.",again,drop]
                    : own.state === "waiting" && busy ? ["지금 하는 일이 끝나면 전달합니다.",drop] : own.state === "sending" ? [opening?.held ? "아직 보내지 않았습니다. 아래에서 고르면 보냅니다." : (effectiveLoaded || starting) && own.opens && !(runs && listens) ? "대화를 시작하는 중입니다. 처음에는 조금 걸릴 수 있습니다." : "보내는 중"] : [];
                return h("div",{class:"talk-own"},...words(own.text),note.length > 0 && h("div",{class:"talk-note"},h("span",{class:"ui-quiet"},note[0]),...note.slice(1)));
            },"내 말");
        };
        const drawWays = () => {
            const offered = opening?.cannot ? opening.ways ?? [] : [], key = opening?.key + " " + offered.map(w => w.label).join();
            if (ways.dataset.shown !== key) {
                ways.dataset.shown = key;
                ways.replaceChildren(...offered.map(({label,title},i) => { const made = button(label,() => opening?.ways?.[i]?.run(),{kind:i ? "quiet" : "plain"}); setTip(made,title); return made; }));
            }
        };
        if (!now) {
            const runs = session?.state === "running", isClosing = runs && session?.closed !== undefined;
            const canSay = opening ? !opening.cannot : runs && !isClosing;
            takesWords = canSay;
            shutTo(!canSay);
            const same = [...mine.own.values()].filter(o => !isOtherSession(o,session));
            const others = [...mine.own.values()].filter(o => isOtherSession(o,session)).map(otherOwnState);
            const otherIds = new Set(others.map(o => o.id));
            const open = [...pending(same,{said:[],entered:[]}),...others].sort((a,b) => a.at - b.at);
            const isStartingNew = !!session && open.some(o => o.opens && !o.left && o.session === session!.id);
            if (!isStartingNew) put("loading","",() => loading("대화를 불러오는 중","talk"));
            for (const own of open) putOwn(own,{canSay,begins:false,waits:false,runs,listens:false,busy:false,loaded:false,starting:isStartingNew,other:otherIds.has(own.id)});
            stuck ||= toEnd || !log.childElementCount;
            for (const id of cards.keys()) if (!used.has(id)) cards.delete(id);
            for (const element of [...log.children]) if (!wanted.includes(element as HTMLElement)) element.remove();
            for (const [i,element] of wanted.entries()) if (log.children[i] !== element) keepPut(log,element,log.children[i] ?? null);
            toLast();
            setText(status,"");
            look.hidden = stop.hidden = true;
            compose.hidden = !canSay && !isWritten(mine);
            closed.hidden = !opening?.cannot;
            placeTools();
            typeThere.hidden = !!opening;
            if (opening?.cannot) setText(why,opening.cannot);
            drawWays();
            if (isHere && (!held.isConnected || held.closest("[hidden]"))) { if (kept) kept.focus({preventScroll:true}); else goOn(held,log,log); }
            return;
        }
        if (now.missed) put("missed","",() => h("div",{class:"talk-mark"},"이 버전의 CCC가 알아보지 못한 내용이 있습니다. ",button("터미널에서 보기",acts.terminal,{kind:"quiet"})));
        if (now.more) put("more","",() => h("div",{class:"talk-mark"},"더 앞의 대화는 터미널에 있습니다"));
        const files = [...now.shown ?? []];
        for (const g of files) for (const f of g.files) shownIds.add(f.id);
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
            put(part.id,JSON.stringify(part) + (more?.key ?? ""),() => more ? h("div",{class:"talk-made"},make(part),...more.elements()) : make(part),part.kind === "user" ? "내 말" : part.kind === "answer" ? "답변" : undefined);
        }
        showUntil(Infinity);
        if (behind < 0) markCut();
        const runs = session?.state === "running";
        // Until a closed session ends, only the user can take that back. What was typed stays for then.
        const takes = runs && session?.closed === undefined, canSay = opening ? !opening.cannot : now.listens && takes;
        takesWords = canSay;
        shutTo(!canSay);
        // The first words go with the start of the program. Before it takes them it may ask something, like whether the user trusts the folder.
        const asks = runs && session?.activity?.state === "waiting", waits = asks && isPatient(!now.asks?.length), begins = runs && !now.asks?.length && (asks || session?.activity === undefined && Date.now() - (session?.createdAt ?? 0) < 300_000);
        const same = [...mine.own.values()].filter(o => !isOtherSession(o,session) || carriedIn(o,now));
        const others = [...mine.own.values()].filter(o => isOtherSession(o,session) && !carriedIn(o,now)).map(otherOwnState);
        const otherIds = new Set(others.map(o => o.id));
        const openSame = pending(same,now), isOpenSame = new Set(openSame.map(o => o.id)), arrived = same.filter(o => (o.left || o.unsure && o.failed !== undefined && deliveredIn(o,now)) && !isOpenSame.has(o.id)), targetOf = about(), heldRoom = rooms.hold(hereId());
        for (const own of openSame) if (isConfirmed(own.state)) flushMark(heldRoom,mine.own.get(own.id),targetOf);
        for (const own of same) if (!isOpenSame.has(own.id) && deliveredIn(own,now)) flushMark(heldRoom,own,targetOf);
        flushMarks(heldRoom);
        // It had arrived before the earlier page ended.
        for (const own of arrived) { mine.own.delete(own.id); clearFailed(own.id); }
        if (arrived.length) rooms.save();
        const open = [...openSame,...others].sort((a,b) => a.at - b.at);
        for (const own of open) putOwn(own,{canSay,begins,waits,runs,listens:now.listens,busy:now.busy,other:otherIds.has(own.id)});
        for (const ask of now.asks ?? []) put("ask:" + ask.id,"",() => cardOf(ask));
        const emptyText = opening?.empty ?? (session?.forkOf ? "앞의 대화를 이어받은 사본입니다. 말을 하면 여기서 이어집니다." : "아직 나눈 대화가 없습니다");
        if (!wanted.length) put("empty",Boolean(opening) + "\0" + emptyText + "\0" + (opening?.emptyAction?.label ?? ""),() => h("div",{class:"talk-mark" + (opening ? " talk-first" : "")},emptyText,opening?.emptyAction && " ",opening?.emptyAction && button(opening.emptyAction.label,() => opening?.emptyAction?.run(),{kind:"quiet"})));
        stuck ||= toEnd || !log.childElementCount;
        for (const id of cards.keys()) if (!used.has(id)) cards.delete(id);
        for (const element of [...log.children]) if (!wanted.includes(element as HTMLElement)) element.remove();
        for (const [i,element] of wanted.entries()) if (log.children[i] !== element) keepPut(log,element,log.children[i] ?? null);
        if (!applyBack()) {
            toLast();
            back = undefined;
            gestured = false;
        }
        seen = reading();
        setText(status,!runs ? !session || opening ? "" : sessionState(session).label : !takes ? "" : waits ? now.entries?.length || now.asks?.length ? "승인이나 답변을 기다립니다" : "시작하기 전에 답할 것이 있습니다. 로그인, 폴더 확인, 도구 설정일 수 있습니다" : (now.listens ? now.busy : session!.activity?.state === "working")
            ? doingNow(now.entries?.at(-1)) : "");
        look.hidden = !waits || !takes || !!now.asks?.length;
        // A helper asks beside the work, which goes on.
        stop.hidden = !now.busy || !takes || waits && !(now.asks?.length && now.asks.every(a => a.agent !== undefined));
        // What was typed stays in sight, also if it cannot be sent now.
        compose.hidden = !canSay && !isWritten(mine);
        closed.hidden = opening ? !opening.cannot : now.listens || !takes;
        placeTools();
        typeThere.hidden = !!opening;
        if (opening?.cannot) setText(why,opening.cannot);
        drawWays();
        // What was pressed can be gone with that, and the next key would do nothing.
        if (isHere && (!held.isConnected || held.closest("[hidden]"))) { if (kept) kept.focus({preventScroll:true}); else goOn(held,log,log); }
        if (!session || opening) return;
        const runtimeLabel = Object.hasOwn(runtimes,session.refs.runtime) ? runtimes[session.refs.runtime] : undefined;
        setText(why,session.activity === undefined && Date.now() - (session.createdAt ?? 0) < 300_000 ? "세션을 시작하는 중입니다. 준비되면 여기서 말할 수 있습니다." : session.refs.runtime === "claude"
            ? "Claude Code의 플러그인이 꺼져 있거나 이전 버전이라 여기서는 보낼 수 없습니다. 회사 설정이 막았을 수도 있습니다."
            : session.refs.runtime === "codex" ? "Codex가 아직 준비 중이거나 이전 버전이라 여기서는 보낼 수 없습니다."
            : runtimeLabel ? `이 ${runtimeLabel} 세션에는 여기서 말을 보낼 수 없습니다.` : "이 세션에는 여기서 말을 보낼 수 없습니다.");
    }
    log.addEventListener("scroll",() => {
        if (back) {
            if (!gestured) { top = log.scrollTop; return; }
            if (log.clientHeight && Math.abs(log.scrollTop - top) > 1) { back = undefined; gestured = false; stuck = isAtEnd(); }
        }
        // The first movement up counts, however small. A page that got shorter also moves up, and stands at its end then.
        const isUp = log.scrollTop < top && log.scrollHeight - log.scrollTop - log.clientHeight > 1;
        if (isUp) stuck = false; else if (log.clientHeight && isAtEnd()) stuck = true;
        top = log.scrollTop;
        seen = reading();
    });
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
        if (event.isComposing || event.keyCode === 229) return;
        const one = picked(), plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
        if (one && plain && (event.key === "Enter" || event.key === "Tab")) { event.preventDefault(); return take(one.dataset.path!); }
        if (one && plain && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); return drop(); }
        if (one && plain && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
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
    // Once the caret has left the word, there is nothing to choose for.
    for (const moved of ["click","keyup"]) field.addEventListener(moved,() => {
        if (names.hidden) return;
        const key = mentionKey(mention(field.value,field.selectionStart));
        if (!key) drop();
        else if (key !== shownMention) void suggest();
    });
    field.addEventListener("blur",() => { drop(); hideTip(submit); });
    /** Puts what the user wrote for this conversation into the box. */
    function refresh() {
        here = hereId();
        const merged = room().draft;
        if (composing) {
            if (field.value !== merged) deferDraft(merged);
        } else {
            pendingDraft = undefined;
            if (field.value !== merged) field.value = merged;
        }
        drawFiles();
        ready();
    }
    let followed: string | undefined;
    /** Reads while the session is on screen, also behind its terminal: only the answer tells whether there is a conversation. */
    function sync() {
        const wanted = visible && session ? session.id : undefined;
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
            const key = as?.key ?? (next ? keyOfSession(next.id) : ""), other = key !== here, appears = root.hidden && shown;
            if ((other || !shown) && here && !root.hidden) rooms.of(here).at = back ?? reading();
            if (other || !shown) drop();
            session = next;
            opening = as;
            here = key;
            field.placeholder = as?.placeholder ?? "무엇을 할까요?";
            if (tools.firstElementChild !== (as?.tools ?? null)) tools.replaceChildren(...(as?.tools ? [as.tools] : []));
            tools.hidden = !as?.tools;
            root.hidden = !shown || !next && !as;
            if (other || root.hidden) seen = undefined;
            if (root.hidden) { back = undefined; gestured = false; }
            if (other) {
                composing = false;
                pendingDraft = undefined;
                shownIds.clear();
                cards.clear();
                log.replaceChildren();
            }
            showing = true;
            mergedWhileShowing = false;
            try { if (next && as) conversations.shows(next.id,as.key); }
            finally { showing = false; }
            // The user may have written or sent something at another place since.
            if (other || appears || mergedWhileShowing) refresh();
            if (next && key === next.id) room().project = next.project;
            sync();
            drawOwn();
            if (other || appears) { back = room().at; gestured = false; }
            if (other || appears) draw(back === undefined); else if (next || as) late(redraw);
            if (focus && !root.hidden) { if (!compose.hidden) field.focus(); else restFocus(log); }
        },
        setVisible(next: boolean) { visible = next; if (!next) drop(); if (next && (session || opening)) refresh(); sync(); if (next) draw(); },
        /** The conversation has another key from now on, for example because its tool only now named it. */
        move:(from: string, to: string) => { conversations.move(from,to); },
        /** Records which session accepted a pending message before a refresh prunes earlier-session messages. */
        bind(key: string, id: string, sid: string) { const own = rooms.known(key)?.own.get(id); if (own) own.session = sid; },
        /** Removes session-bound pending messages ONLY when their own session confirms arrival, and optionally clears stale cached transcript. */
        prune(key: string, keep: (own: Own) => boolean, clearAnswer = false, lookupProject?: (sessionId: string) => string | undefined, sameConversation = false) {
            const mine = rooms.known(key);
            if (!mine) return;
            const held = rooms.hold(key);
            const projectOf = (sid: string) => lookupSession(sid)?.project ?? lookupProject?.(sid) ?? mine.project ?? (session || opening ? about().project : undefined);
            let changed = false;
            const verify: Own[] = [];
            for (const [id,own] of [...mine.own]) {
                if (keep(own) || own.session === undefined) continue;
                if (mine.answer && (mine.answerSession === own.session || sameConversation && carriedIn(own,mine.answer))) {
                    if (arrivedIn(own,mine.answer)) {
                        if (deliveredIn(own,mine.answer)) {
                            const markSession = mine.answerSession ?? own.session;
                            const p = projectOf(markSession);
                            if (p) flushMark(held,own,{project:p,session:markSession});
                        }
                        mine.own.delete(id);
                        clearFailed(id);
                        changed = true;
                        continue;
                    }
                    if (sameConversation && mine.answerSession !== undefined && mine.answer.said.some(s => s.id === own.id)) {
                        own.session = mine.answerSession;
                        delete own.detached;
                        changed = true;
                        continue;
                    }
                }
                if (!own.detached) { own.detached = true; changed = true; }
                verify.push(own);
            }
            if (clearAnswer && (mine.answer || mine.listened || mine.answerSession)) {
                delete mine.answer;
                delete mine.answerSession;
                delete mine.listened;
                changed = true;
            }
            if (changed) {
                rooms.save();
                if (key === here) late(redraw);
            }
            for (const own of verify) {
                const sid = own.session!, checkKey = own.id + " " + sid;
                if (inFlightChecks.has(checkKey) || checkedExited.has(checkKey)) continue;
                const sProject = projectOf(sid);
                if (!sProject) continue;
                inFlightChecks.add(checkKey);
                void app.request<Answer>("talkRead",{project:sProject,session:sid,wait:0}).then(answer => {
                    inFlightChecks.delete(checkKey);
                    checkedOnce.add(checkKey);
                    if (disposed) return;
                    const roomNow = rooms.known(key);
                    if (!roomNow || roomNow.own.get(own.id) !== own) return;
                    if (arrivedIn(own,answer)) {
                        if (deliveredIn(own,answer)) flushMark(held,own,{project:sProject,session:sid});
                        roomNow.own.delete(own.id);
                        clearFailed(own.id);
                        rooms.save();
                        if (key === here) late(redraw);
                        return;
                    }
                    const latest = lookupSession(sid);
                    if (latest && (latest.state === "exited" || latest.state === "lost")) checkedExited.add(checkKey);
                    if (key === here) late(redraw);
                },error => {
                    inFlightChecks.delete(checkKey);
                    checkedOnce.add(checkKey);
                    if (disposed) return;
                    if (error instanceof RequestError && error.code === "not-found") {
                        const roomNow = rooms.known(key);
                        if (roomNow?.own.get(own.id) === own && !isDefinitelyFailed(own) && sameConversation && roomNow.answer && finder(roomNow.answer.entries ?? [])(own.text,own.at)) {
                            const markSession = roomNow.answerSession ?? sid;
                            const p = projectOf(markSession) ?? sProject;
                            flushMark(held,own,{project:p,session:markSession});
                            roomNow.own.delete(own.id);
                            clearFailed(own.id);
                            rooms.save();
                            if (key === here) late(redraw);
                            return;
                        }
                        checkedExited.add(checkKey);
                    }
                    if (key === here) late(redraw);
                });
            }
        },
        /** What was written for a session that the user removed cannot be reached any more, so it is no reason to ask. */
        dirty:() => rooms.written((id,{project}) => project === undefined || id === hereId() || page().store.listed(project) !== "read" || !!page().store.session(project,id)) || drafts.written(),
        dispose() {
            disposed = true;
            asking?.abort();
            clearTimeout(again);
            for (const timer of sentTimers) clearTimeout(timer);
            sentTimers.clear();
            inFlightChecks.clear();
            checkedOnce.clear();
            checkedExited.clear();
            sizes?.disconnect();
            waiting.clear();
            pendingSuggest = undefined;
            conversations.views.delete(moved);
            if (!conversations.views.size) { conversations.end(); shared = undefined; }
        },
    };
}
