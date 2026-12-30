import { createHash, randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { z } from "zod";
import type { SessionWork } from "../../board/domain/index.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { StartSession } from "../../server/composition/sessions.js";
import { commandWords, isCommand, onlyWords } from "../../slash/domain/index.js";
import { AgentError } from "../../agent/domain/session.js";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { startWork } from "../../server/presentation/start-work.js";
import { family, homeId, homeOfFolder } from "../../project/domain/index.js";
import { keptFile } from "../../talk/adapters/attachments.js";
import { keptTalks } from "../../talk/adapters/kept.js";
import { spoken } from "../../talk/domain/index.js";
import { createHandover } from "../../talk/presentation/attach.js";
import { localTime } from "../adapters/local-time.js";
import { threadStore, type ThreadStore } from "../adapters/store.js";
import { createThreads, type ListedSession, type PastTalk } from "../application/index.js";
import { firstTitleOf, fitsCommand, mainTitle, together } from "../domain/index.js";
import { registerThreadTools } from "./tools.js";

/** What can change how the work of a thread goes. */
const facts = new Set(["task.changed","agent.activity","session.ended","session.started","session.closed","inbox.changed","delegate.changed"]);
const project = z.uuid(), thread = z.string().min(1).max(200), size = {cols:120,rows:32};
const words = typed(z.string().transform(spoken).pipe(z.string().min(1).max(32_000)),"1자부터 32,000자까지 보낼 수 있습니다.");
/** A CLI that was opened just now first asks for its work after this time at the latest. In Docker its container may have to start. */
const opensWithin = 90_000;
const isOver = (s: {state: string} | undefined) => s?.state === "exited" || s?.state === "lost";
/** The number of a request that is made again because the session of the first one ended too early. The same one each time, so that this happens once too. */
const nextId = (id: string) => createHash("sha256").update("again " + id).digest("hex").replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/,"$1-$2-4$3-8$4-$5");

const runtimeLabel = (runtime: string) => runtime === "claude" ? "Claude" : runtime === "codex" ? "Codex" : runtime === "antigravity" ? "Antigravity" : runtime;
const sessionNameOf = ({title,label}: ListedSession) => label !== undefined && title.endsWith(" · " + label) ? title.slice(0,-label.length - 3) : title;

/** The main session of each project, and all its other conversations as threads. */
export const createThreadFeature: FeatureFactory = context => {
    const {projects,sessions,services,events,report} = context, handover = createHandover(projects,project => family(project,known())), stores = new Map<string,ThreadStore>();
    const kept = keptTalks(), firstMainWords = new Map<string,string>();
    /** Every event asks where its project belongs, and Git tells that from files. Another project or folder counts at once: the user has just opened it. */
    let listed: {at: number; key: string; all: ReturnType<typeof projects.shown>} | undefined;
    const known = () => {
        const key = JSON.stringify(projects.list(true).map(p => [p.id,p.archived,p.loose,p.checkouts.map(c => c.path)]));
        if (listed?.key !== key || Date.now() - listed.at > 3000) listed = {at:Date.now(),key,all:projects.shown()};
        return listed.all;
    };
    const home = (project: string) => homeId(project,known());
    const store = (project: string) => { const found = stores.get(project) ?? threadStore(project); stores.set(project,found); return found; };
    const registry = (project: string) => services.delegation?.registry(project);
    const threads = createThreads({store,registry,report,now:Date.now,time:localTime,id:randomUUID,kept,later:(ms,run) => { setTimeout(run,ms).unref(); },
        changed:project => { events.publish({type:"thread.changed",project}); },
        formerMainTitle:(ofProject,s,promptTitle) => {
            const res = sessions.autoName?.(ofProject,s.id,promptTitle,s.label ?? runtimeLabel(s.refs.runtime));
            if (res?.changed) events.publish({type:"session.renamed",project:ofProject,session:s.id});
            return res?.title;
        },
        hasManualName:id => sessions.hasManualName?.(id) ?? false,
        wantsAutoTitle:id => sessions.wantsAutoName?.(id) ?? false,
        promptTitlesEnabled:() => sessions.usesPromptNames?.() ?? true,
        list:async project => (await Promise.all(family(project,known()).map(async id => ((await sessions.list(id)).sessions as ListedSession[]).map(s => id === project ? s : {...s,project:id})))).flat(),
        async past(project) {
            const {folders,incomplete} = await sessions.pastFolders(), all = known();
            const own = folders.filter(f => { const at = f.loose ? undefined : homeOfFolder(f,all); return f.loose ? f.project === project : at && "project" in at && at.project.id === project; });
            return {incomplete,older:own.some(f => f.older),talks:own.flatMap(({talks,loose:_loose,older:_older,checkout,...folder}) => talks.map((talk): PastTalk => ({...talk,...(checkout === undefined ? {} : {checkout}),
                ...(folder.project === undefined || folder.project === project ? {} : {project:folder.project}),...(folder.origin === undefined ? {} : {folder})})))};
        },
        conversations:ids => services.accounts?.conversationsOf?.(ids) ?? new Map<string,string>(),
        async work(project,all) {
            const of = (s: ListedSession) => s.project ?? project, found = new Map<string,SessionWork>();
            await Promise.all([...new Set(all.map(of))].map(async id => {
                const ids = all.filter(s => of(s) === id).map(s => s.id);
                for (const [i,work] of (await services.tasks?.work(id,ids).catch((error: unknown): SessionWork[] => { report(error); return []; }) ?? []).entries()) found.set(ids[i],work);
            }));
            const open = (s: ListedSession) => services.delegation?.asks(of(s))?.pending(s.id) === true;
            return all.map(s => ({...(found.get(s.id) ?? {session:s.id,project:of(s),asks:false,tasks:[]}),...(open(s) ? {asks:true} : {}),begun:s.mode === "pipe" || registry(of(s))?.prompted(s.id) !== undefined}));
        },
        begin:async request => (await opening(request.project,request.project,() => startWork(context,{...request,text:onlyWords(request.text)}))).session,
        resume:(project,from,requestId) => again(project,from,requestId),
        shown:(project,session,since) => services.talk?.since(project,session,since) ?? [],
        hand:(project,from,text) => handover(project,"environment" in from ? {project,...from} : placeOf(project,from),text),
        rest:async (project,session) => await services.delegation?.rest(project,session) ?? false,
        ask:(project,from,text,requestId) => asked(project,from,text,requestId),
        asks:(project,session) => services.delegation?.asks(project)?.read(session) ?? [],
        question(project,session,ask,decided) {
            const asks = services.delegation?.asks(project);
            asks?.ask(session,ask,decided);
            if (asks) events.publish({type:"thread.changed",project:home(project)});
            return asks !== undefined;
        },
    });
    services.threads = {
        tools(server,own,session) {
            const project = home(own);
            if (hasMain(project)) registerThreadTools(server,threads,project,session,{main:threads.isMain(project,session),asked:id => registry(own)?.askedByUser(id) ?? false,confined:registry(own)?.confined(session) ?? true,kept:path => family(project,known()).flatMap(id => keptFile(id,path)?.path ?? [])[0]});
        },
        briefing:(project,session,first,fits) => threads.briefing(home(project),session,first,fits,registry(project)?.confined(session) ?? false),
        wakes:(project,session,waiting) => threads.wakes(home(project),session,waiting,project),
    };
    const hasMain = (project: string) => store(project).read().main !== undefined;
    const usual = (project: string) => services.environments?.standard(project) ?? {environment:"docker",profile:"default"};
    /** Connects the folder of a conversation if it is no part of any project yet, as when the user opens it. */
    function connect(talk: PastTalk) {
        if (talk.checkout !== undefined || !talk.folder) return;
        const {path,origin,inner} = talk.folder;
        if (inner && origin !== undefined) {
            const {project} = projects.open(origin);
            Object.assign(talk,{project:project.id,checkout:projects.connect(project.id,path).checkouts.find(c => c.path === path)?.id});
        } else { const {project,checkout} = projects.open(path); Object.assign(talk,{project:project.id,checkout:checkout.id}); }
        listed = undefined;
        events.publish({type:"project.changed",project:talk.project!});
    }
    function placeOf(project: string, {session,talk}: {session?: ListedSession; talk?: PastTalk}) {
        if (!talk) return {project:session!.project ?? project,environment:session!.refs.environment,profile:session!.refs.profile,checkout:session!.refs.cwdRef};
        connect(talk);
        return {project:talk.project ?? project,environment:talk.environment,profile:talk.profile,checkout:talk.checkout};
    }
    /** Starts a session. If too many programs run in its project, those of finished threads make room. */
    async function opening<T>(project: string, place: string, start: () => Promise<T>): Promise<T> {
        for (;;) try { return await start(); }
        catch (error) { if ((error as {code?: unknown}).code !== "limit" || !await threads.makeRoom(project,place)) throw error; }
    }
    /** Goes on in an earlier conversation, in a new session. */
    async function again(project: string, {session,talk,conversation}: {session?: ListedSession; talk?: PastTalk; conversation?: string}, requestId: string, more: Partial<Pick<StartSession,"title" | "prompt">> = {}) {
        const {project:own} = placeOf(project,{session,talk});
        const hasSessionTalk = session !== undefined && services.accounts?.conversationsOf?.([session.id]).has(session.id) === true;
        const extra = session?.refs.checkouts?.filter(c => c !== session.refs.cwdRef);
        const at = talk ? {checkout:talk.checkout,environment:talk.environment,profile:talk.profile,conversation:talk.id}
            : {checkout:session!.refs.cwdRef,environment:session!.refs.environment as "local" | "docker",profile:session!.refs.profile,folder:session!.refs.folder,...(extra?.length ? {checkouts:extra} : {}),
                ...(!hasSessionTalk && conversation !== undefined ? {conversation} : {resumeOf:session!.id})};
        const {id} = await opening(project,own,() => sessions.start({project:own,...at,runtime:(talk?.runtime ?? session!.refs.runtime) as "claude" | "codex",origin:"user",...size,requestId,linked:true,...more}));
        return id;
    }
    /** One turn of Antigravity in its conversation. */
    async function asked(project: string, from: {session?: ListedSession; talk?: PastTalk}, text: string, requestId: string) {
        const at = placeOf(project,from), {session,talk} = from, id = talk?.id ?? services.accounts?.conversationsOf?.([session!.id]).get(session!.id);
        if (id === undefined) throw new ServerError("conversation-gone","The conversation of this session is not known.");
        const place = {project:at.project,checkout:at.checkout,environment:at.environment as "local" | "docker",...(at.environment === "docker" ? {profile:at.profile} : {})};
        return (await sessions.start({...place,runtime:"antigravity",conversation:id,origin:"user",...size,requestId,prompt:{text,mode:"job"}})).id;
    }
    const given = (text: string) => fitsCommand(text) ? {prompt:{text,mode:"terminal" as const}} : {};
    /** Gives a demoted former main session a title from its first words so only the active main is called "메인 대화". */
    async function demoteMain(project: string, session: ListedSession, conversation?: string) {
        try {
            if (sessionNameOf(session) !== mainTitle || sessions.hasManualName?.(session.id)) return;
            const convId = conversation ?? services.accounts?.conversationsOf?.([session.id]).get(session.id);
            let title: string | undefined;
            if (sessions.usesPromptNames?.() !== false) {
                if (convId !== undefined) {
                    const talk = await kept.read({runtime:session.refs.runtime,environment:session.refs.environment ?? "local",profile:session.refs.profile ?? "default"},convId).catch(() => undefined);
                    if (talk) title = firstTitleOf(talk.entries);
                }
                if (title === undefined) {
                    const raw = firstMainWords.get(session.id);
                    if (raw !== undefined) title = firstTitleOf([{id:"",at:0,kind:"user",text:raw}]);
                }
            }
            const sProject = session.project ?? project;
            const fallback = session.label ?? runtimeLabel(session.refs.runtime);
            if (sessions.autoName?.(sProject,session.id,title,fallback).changed) events.publish({type:"session.renamed",project:sProject,session:session.id});
        } catch (error) { report(error); }
    }
    /** Opens the main session with the words of the user: the earlier conversation where that is possible, else a new one. */
    async function begin(project: string, tool: "claude" | "codex", words: string, requestId: string, earlier: Awaited<ReturnType<typeof threads.earlier>>, here: boolean, opener?: {from: string; client: string}) {
        const conversation = earlier?.tool !== tool || earlier?.gone ? undefined : earlier.talk?.id ?? earlier.conversation ?? services.accounts?.conversationsOf?.([earlier.session!.id]).get(earlier.session!.id);
        const goesOn = earlier && conversation !== undefined ? earlier : undefined, {environment,profile} = here ? {environment:"local",profile:"default"} : usual(project);
        const at = goesOn ? placeOf(project,goesOn) : {project,environment,profile};
        const text = await handover(project,at,words), more = {title:mainTitle,...given(text)};
        let id: string;
        if (goesOn) id = await again(project,goesOn,requestId,more);
        else {
            if (environment !== "docker" && environment !== "local") throw new ServerError("unsupported","이 프로젝트의 실행 환경에서는 메인 대화를 할 수 없습니다. 실행 환경을 이 컴퓨터나 Docker로 바꾸세요.");
            ({id} = await opening(project,project,() => sessions.start({project,runtime:tool,origin:"user",...size,requestId,linked:true,...more,environment,...(environment === "docker" ? {profile} : {})})));
            firstMainWords.set(id,words);
            for (const old of [...firstMainWords.keys()].slice(0,-200)) firstMainWords.delete(old);
        }
        threads.setMain(project,id,tool,conversation,at.project);
        if (!goesOn && earlier?.session && earlier.session.id !== id && !earlier.empty && !earlier.gone)
            await demoteMain(project,earlier.session,earlier.conversation);
        if (opener) openedMain.set(project,{session:id,from:opener.from,tool,client:opener.client});
        else openedMain.delete(project);
        if (!fitsCommand(text)) await enter(at.project,id,text,requestId);
        return {session:id,project:at.project};
    }
    /** Before anything is opened for it. */
    function noCommand(tool: string, words: string) { if (tool === "claude" && isCommand(words)) throw new ServerError("is-command",commandWords); }
    /** The user writes in a thread. One that is not open goes on in its conversation. */
    async function inThread(project: string, id: string, words: string, requestId: string) {
        const found = await threads.thread(project,id);
        if (found.app || found.tool !== "claude" && found.tool !== "codex" && found.tool !== "antigravity")
            throw new ServerError("unsupported","이 스레드에는 여기서 말을 보낼 수 없습니다. 그 도구에서 이어가세요.");
        if (found.empty) throw new ServerError("conversation-unknown","이 세션에서 대화가 시작되기 전에 종료되어 이어갈 수 없습니다. 새 스레드를 열어 다시 말하세요.");
        if (found.gone) throw new ServerError("conversation-gone","이 대화의 기록 파일이 없어 이어갈 수 없습니다. 새 스레드를 열어 다시 말하세요.");
        if (found.tool === "antigravity") {
            if (found.runs && !found.asked) throw new ServerError("in-terminal","이 대화는 터미널에서 열려 있습니다. 그 터미널에서 이어가거나 먼저 종료하세요.");
            if (found.runs) throw new ServerError("still-asked","Antigravity가 아직 앞의 말에 답하고 있습니다. 답이 온 뒤 다시 보내세요.");
            const at = placeOf(project,found.from);
            return {session:await asked(project,found.from,await handover(project,at,words),requestId),project:at.project};
        }
        noCommand(found.tool,words);
        // Two programs would write to it, and the new one would take no words.
        if (found.open && !found.runs) throw new ServerError("conversation-open","이 대화는 다른 프로그램에서 열려 있습니다. 거기서 계속하거나 먼저 종료하세요.");
        const at = placeOf(project,found.from), text = await handover(project,at,words);
        if (found.runs) { await enter(at.project,found.session!,text,requestId); return {session:found.session!,project:at.project}; }
        const session = await again(project,found.from,requestId,given(text));
        if (!fitsCommand(text)) await enter(at.project,session,text,requestId);
        return {session,project:at.project};
    }
    /** Says it in the session that runs, also if its CLI is still opening. */
    async function enter(project: string, id: string, text: string, requestId: string) {
        // Whoever opened it: a copy, one that was restored, or one that the user started takes its time as well.
        const own = async () => ((await sessions.list(project)).sessions as ListedSession[]).find(s => s.id === id);
        const until = ((await own())?.createdAt ?? 0) + opensWithin;
        for (let tries = 1; ; tries++) {
            const said = services.delegation?.said(project);
            if (!said) throw new ServerError("older-server","이 프로젝트의 세션을 맡은 서버가 없습니다. 이전 버전의 CCC 서버를 종료하세요.");
            if (said.read(id).listens || Date.now() > until) try { said.say(id,requestId,text); return; }
            catch (error) {
                if (!(error instanceof AgentError)) throw error;
                throw new ServerError(error.code,error.code === "no-channel" ? "이 대화가 지금 말을 받지 못합니다. 터미널 화면에서 무엇을 기다리는지 확인하세요."
                    : error.code === "is-command" ? commandWords : error.code === "inbox-full" ? "기다리는 메시지가 너무 많습니다. 답이 온 뒤 다시 보내세요." : error.message);
            }
            await pause(300);
            // Now and then, because it can end before it takes anything.
            if (tries % 5 === 0 && isOver(await own())) throw new ServerError("ended","답하기 전에 프로그램이 끝났습니다. 이 대화를 터미널로 보면 까닭이 있습니다.");
        }
    }
    /** What each request led to. A repeated request says nothing twice. */
    const done = new Map<string,Promise<{session: string; project: string}>>(), turns = new Map<string,Promise<unknown>>();
    /** Most recent main session opened by `threadSay`, so quick back-to-back messages from the same window enter it without triggering `main-changed`. */
    const openedMain = new Map<string,{session: string; from: string; tool: "claude" | "codex"; client: string}>();
    /** The session that a request has opened already, perhaps for a server that ended before it could answer. Its first words went with it. */
    async function openedBy(project: string, requestId: string) {
        for (const id of family(project,known())) for (const s of (await sessions.list(id)).sessions)
            if ("requestId" in s && s.requestId === requestId) return {session:s as ListedSession,project:id};
        return undefined;
    }
    /** Whether the main conversation/session the page last saw matches the current continuing main. */
    function matchesMain(earlier: Awaited<ReturnType<typeof threads.earlier>>, seen: string, seenSession?: string) {
        const has = !!earlier && !earlier.empty;
        if (seen === "") return !has;
        if (!has) return false;
        if (seenSession !== undefined && earlier.runs && earlier.session !== undefined
            && (earlier.session.id === seenSession || earlier.session.restored === seenSession)) return true;
        const knownIds = new Set([earlier.talk?.id,earlier.conversation,earlier.session?.id,
            earlier.session && services.accounts?.conversationsOf?.([earlier.session.id]).get(earlier.session.id),
            earlier.session?.restored].filter((id): id is string => id !== undefined));
        return knownIds.has(seen);
    }
    /** Runs per-place mutations sequentially so concurrent sends or resets do not race. */
    function enqueue<T>(place: string, run: () => Promise<T>): Promise<T> {
        const own = (turns.get(place) ?? Promise.resolve()).catch(() => { /* Its sender heard of it. */ }).then(run);
        turns.set(place,own);
        for (const old of [...turns.keys()].slice(0,-200)) turns.delete(old);
        return own;
    }
    /** One after the other: the second message must not open a second main session. */
    function say(project: string, thread: string | undefined, tool: "claude" | "codex" | undefined, text: string, requestId: string, here = false, expectedMain?: string, expectedSession?: string, client?: string) {
        const known = done.get(requestId);
        if (known) return known;
        const own = enqueue(project + " " + (thread ?? ""),() => sayOnce(project,thread,tool,text,requestId,here,expectedMain,expectedSession,client));
        done.set(requestId,own);
        // It can be tried again with the same number.
        own.catch(() => done.delete(requestId));
        for (const old of [...done.keys()].slice(0,-200)) done.delete(old);
        return own;
    }
    /** Abandons the gone main conversation shown to the user, refusing if another window already replaced it or it is still alive. */
    function reset(project: string, expectedMain: string) {
        return enqueue(project + " ",async () => {
            const earlier = await threads.earlier(project);
            if (!earlier || !matchesMain(earlier,expectedMain))
                throw new ServerError("main-changed","다른 창에서 메인 대화가 바뀌었습니다. 바뀐 대화를 확인한 뒤 다시 시도하세요.");
            if (!earlier.gone)
                throw new ServerError("main-changed","이 메인 대화는 이어갈 수 있습니다. 화면을 확인한 뒤 다시 시도하세요.");
            threads.resetMain(project,earlier.session?.id);
            openedMain.delete(project);
        });
    }
    async function sayOnce(project: string, thread: string | undefined, tool: "claude" | "codex" | undefined, text: string, requestId: string, here: boolean, expectedMain?: string, expectedSession?: string, client?: string, openerFrom = expectedMain, checked = false): Promise<{session: string; project: string}> {
        const made = await openedBy(project,requestId);
        if (made) {
            const {session} = made;
            // Longer words did not fit into its command line. Under the same number the session takes them once.
            const words = await handover(project,placeOf(made.project,{session}),text);
            // It ended before it took them. Sent again, they open another session.
            if (isOver(session) && session.mode !== "pipe" && !await threads.took(session,words)) {
                const ownMain = thread === undefined && threads.isMain(project,session.id);
                return sayOnce(project,thread,tool,text,nextId(requestId),here,expectedMain,expectedSession,client,openerFrom,ownMain);
            }
            const chosen: "claude" | "codex" = session.refs.runtime === "codex" ? "codex" : session.refs.runtime === "claude" ? "claude" : (tool ?? threads.toolOf(project));
            if (thread === undefined && !threads.isMain(project,session.id)) {
                const rawMain = threads.mainRecord(project), earlier = await threads.earlier(project);
                const earlierAt = earlier?.session?.createdAt ?? earlier?.talk?.at;
                const maySet = rawMain?.reset
                    ? expectedMain === "" && rawMain.session !== session.id && session.createdAt !== undefined && session.createdAt > rawMain.since
                    : !earlier
                        ? !rawMain || (session.createdAt !== undefined && session.createdAt > rawMain.since)
                        : expectedMain !== undefined && matchesMain(earlier,expectedMain,expectedSession)
                            && session.createdAt !== undefined && earlierAt !== undefined && session.createdAt > earlierAt;
                if (maySet) {
                    threads.setMain(project,session.id,chosen,undefined,made.project);
                    if (earlier?.session && earlier.session.id !== session.id && !earlier.empty && !earlier.gone)
                        await demoteMain(project,earlier.session,earlier.conversation);
                }
            }
            if (session.state === "running" && session.mode !== "pipe" && !fitsCommand(words)) await enter(made.project,session.id,words,requestId);
            return {session:session.id,project:made.project};
        }
        if (thread !== undefined) return inThread(project,thread,text,requestId);
        const earlier = await threads.earlier(project), hasMain = !!earlier && !earlier.empty;
        const chosen: "claude" | "codex" = tool ?? (earlier?.tool === "codex" ? "codex" : earlier?.tool === "claude" ? "claude" : threads.toolOf(project));
        if (!checked) {
            if (expectedMain !== undefined) {
                const mine = client !== undefined ? openedMain.get(project) : undefined;
                const sameWindow = !!mine && hasMain && earlier.runs && earlier.session?.id === mine.session
                    && mine.client === client && mine.from === expectedMain && mine.tool === chosen;
                if (!matchesMain(earlier,expectedMain,expectedSession) && !sameWindow)
                    throw new ServerError("main-changed","다른 창에서 메인 대화가 바뀌었습니다. 바뀐 대화를 확인한 뒤 다시 보내세요.");
            } else if (hasMain && tool !== undefined && earlier.tool !== tool) {
                throw new ServerError("page-outdated","다른 창에서 메인 대화가 바뀌었거나 이전 화면입니다. 페이지를 새로고침한 뒤 다시 보내세요.");
            }
        }
        if (earlier?.gone && earlier.tool === chosen)
            throw new ServerError("conversation-gone","이 대화의 기록 파일이 없어 이어갈 수 없습니다. 새 메인 대화를 시작하세요.");
        if (earlier?.open && !earlier.runs && earlier.tool === chosen)
            throw new ServerError("conversation-open","이 대화는 다른 프로그램에서 열려 있습니다. 거기서 계속하거나 먼저 종료하세요.");
        noCommand(chosen,text);
        if (earlier?.session && earlier.runs && earlier.tool === chosen) {
            const at = placeOf(project,earlier);
            await enter(at.project,earlier.session.id,await handover(project,at,text),requestId);
            return {session:earlier.session.id,project:at.project};
        }
        return begin(project,chosen,text,requestId,earlier,here,openerFrom !== undefined && client !== undefined ? {from:openerFrom,client} : undefined);
    }
    let stop: (() => void) | undefined;
    return {
        actions:{
            /** The main session, all threads and the decisions of one project. */
            threadRead:reading(z.strictObject({project}),({project}) => threads.read(project)),
            /** What the user writes in the main conversation. The first words open its session, so looking at a project costs nothing. */
            threadSay:action(z.strictObject({project,thread:thread.optional(),tool:z.enum(["claude","codex"]).optional(),text:words,requestId:z.uuid(),
                /** Main conversation/session the page last saw, or "" if none, so a stale window does not silently replace a newer main. */ main:z.string().max(200).optional(),
                /** Running main session the page last saw, so `/clear` in that terminal does not trigger a false main-changed refusal. */ mainSession:z.string().max(200).optional(),
                /** Window/tab identifier so back-to-back messages from the same window enter the main session it just opened. */ client:z.string().max(200).optional(),
                /** A new main session runs on this computer, because the user chose that when its container was not ready. */ here:z.boolean().optional()}),({project,thread,tool,text,requestId,here,main,mainSession,client}) => say(project,thread,tool,text,requestId,here,main,mainSession,client)),
            /** What was said in a thread that is not open. */
            threadTalk:reading(z.strictObject({project,thread}),async ({project,thread}) => {
                const talk = await threads.talk(project,thread), shown = family(project,known()).flatMap(id => services.talk?.shown(id,{conversation:thread}) ?? []).sort((a,b) => a.at - b.at);
                return {...talk,...(shown.length ? {shown} : {})};
            }),
            threadFinish:action(z.strictObject({project,thread,done:z.boolean()}),({project,thread,done}) => threads.finish(project,thread,done)),
            /** Nothing begins by itself until the user allows it again. */
            threadStop:action(z.strictObject({project,stopped:z.boolean()}),({project,stopped}) => { threads.stop(project,stopped); }),
            threadLimit:action(z.strictObject({project,most:z.int().min(together.least).max(together.most)}),({project,most}) => { threads.allow(project,most); }),
            threadForget:action(z.strictObject({project,decision:z.string().max(200)}),({project,decision}) => { threads.drop(project,decision); }),
            /** Abandons a main conversation whose CLI file is gone so the user can start a new one. */
            threadReset:action(z.strictObject({project,main:z.string().min(1).max(200)}),({project,main}) => reset(project,main)),
        },
        start() {
            stop = events.subscribe(e => {
                if (!e.project || !facts.has(e.type) && e.type !== "message.changed") return;
                const at = home(e.project);
                if (has(at) && (facts.has(e.type) || threads.awaits(at))) threads.notice(at);
            });
            // What the last server wanted to look at later is only in the notes.
            for (const id of new Set(projects.list().map(p => home(p.id)))) if (has(id)) { threads.notice(id); void threads.askAgain(id).catch(report); }
        },
        stop() { stop?.(); },
    };
    function has(project: string) { try { return hasMain(project); } catch { return false; } } // whoever opens the threads hears why
};
