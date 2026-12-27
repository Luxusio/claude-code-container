import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { z } from "zod";
import type { SessionWork } from "../../board/domain/index.js";
import { ServerError } from "../../server/adapters/errors.js";
import { AgentError } from "../../agent/domain/session.js";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { startWork } from "../../server/presentation/start-work.js";
import { keptTalks } from "../../talk/adapters/kept.js";
import { threadStore, type ThreadStore } from "../adapters/store.js";
import { createThreads, type ListedSession } from "../application/index.js";
import { fitsCommand, mainTitle, together } from "../domain/index.js";
import { registerThreadTools } from "./tools.js";

/** What can change how the work of a thread goes. */
const facts = new Set(["task.changed","agent.activity","session.ended","session.started","inbox.changed","delegate.changed"]);
const project = z.uuid(), thread = z.string().min(1).max(200), size = {cols:120,rows:32};
const words = typed(z.string().trim().min(1).max(32_000),"1자부터 32,000자까지 보낼 수 있습니다.");
/** A CLI that was opened just now first asks for its work after this time at the latest. In Docker its container may have to start. */
const opensWithin = 90_000;

/** The main session of each project, and all its other conversations as threads. */
export const createThreadFeature: FeatureFactory = context => {
    const {sessions,services,events,report} = context, client = randomUUID(), stores = new Map<string,ThreadStore>();
    const store = (project: string) => { const found = stores.get(project) ?? threadStore(project); stores.set(project,found); return found; };
    const registry = (project: string) => services.delegation?.registry(project);
    const threads = createThreads({store,registry,report,now:Date.now,id:randomUUID,kept:keptTalks(),later:(ms,run) => { setTimeout(run,ms).unref(); },
        changed:project => { events.publish({type:"thread.changed",project}); },
        list:async project => (await sessions.list(project)).sessions as ListedSession[],
        past:async project => (await sessions.past(project)).talks,
        conversations:ids => services.accounts?.conversationsOf?.(ids) ?? new Map<string,string>(),
        async work(project,ids) {
            const known = ids.length ? await services.tasks?.work(project,ids).catch((error: unknown): SessionWork[] => { report(error); return []; }) ?? [] : [], agents = registry(project);
            return ids.map((session,i) => ({...(known[i] ?? {session,project,asks:false,tasks:[]}),begun:agents?.prompted(session) !== undefined}));
        },
        begin:async request => (await startWork(context,{...request,client})).session,
        async resume(project,{session,talk},requestId) {
            const at = talk ? {checkout:talk.checkout,environment:talk.environment,profile:talk.profile,conversation:talk.id}
                : {checkout:session!.refs.cwdRef,environment:session!.refs.environment as "local" | "docker",profile:session!.refs.profile,folder:session!.refs.folder,checkouts:session!.refs.checkouts?.filter(c => c !== session!.refs.cwdRef),resumeOf:session!.id};
            const {id} = await sessions.start({project,...at,...(at.checkouts?.length ? {} : {checkouts:undefined}),runtime:(talk?.runtime ?? session!.refs.runtime) as "claude" | "codex",origin:"user",client,...size,requestId,linked:true});
            return id;
        }});
    services.threads = {
        tools(server,project,session) { if (hasMain(project)) registerThreadTools(server,threads,project,session,threads.isMain(project,session)); },
        briefing:threads.briefing,
        wakes:threads.wakes,
    };
    const hasMain = (project: string) => store(project).read().main !== undefined;
    /** Opens the main session with the words of the user: the earlier conversation where that is possible, else a new one. */
    async function begin(project: string, tool: "claude" | "codex", text: string, requestId: string, earlier: Awaited<ReturnType<typeof threads.earlier>>) {
        const prompt = fitsCommand(text) ? {prompt:{text,mode:"terminal" as const}} : {}, common = {project,runtime:tool,origin:"user" as const,client,...size,requestId,title:mainTitle,linked:true,...prompt};
        let id: string;
        if (earlier?.tool === tool && services.accounts?.conversationsOf?.([earlier.session.id]).size) {
            const {refs} = earlier.session;
            ({id} = await sessions.start({...common,checkout:refs.cwdRef,folder:refs.folder,environment:refs.environment as "local" | "docker",profile:refs.profile,resumeOf:earlier.session.id}));
        } else {
            const {environment,profile} = services.environments?.standard(project) ?? {environment:"docker",profile:"default"};
            if (environment !== "docker" && environment !== "local") throw new ServerError("unsupported","이 프로젝트의 실행 환경에서는 메인 대화를 할 수 없습니다. 실행 환경을 이 컴퓨터나 Docker로 바꾸세요.");
            ({id} = await sessions.start({...common,environment,...(environment === "docker" ? {profile} : {})}));
        }
        opened.set(id,Date.now());
        threads.setMain(project,id,tool);
        if (!fitsCommand(text)) await enter(project,id,text,requestId);
        return id;
    }
    /** Says it in the main session that runs, also if its CLI is still opening. */
    async function enter(project: string, id: string, text: string, requestId: string) {
        for (const until = Date.now() + opensWithin;;) {
            const said = services.delegation?.said(project);
            if (!said) throw new ServerError("older-server","이 프로젝트의 세션을 맡은 서버가 없습니다. 이전 버전의 CCC 서버를 종료하세요.");
            const isNew = (opened.get(id) ?? 0) + opensWithin > Date.now();
            if (said.read(id).listens || !isNew || Date.now() > until) try { said.say(id,requestId,text); return; }
            catch (error) {
                if (!(error instanceof AgentError)) throw error;
                throw new ServerError(error.code,error.code === "no-channel" ? "메인 대화가 지금 말을 받지 못합니다. 터미널 화면에서 무엇을 기다리는지 확인하세요."
                    : error.code === "inbox-full" ? "기다리는 메시지가 너무 많습니다. 답이 온 뒤 다시 보내세요." : error.message);
            }
            await pause(300);
        }
    }
    /** When a main session was opened here, and what each request led to. A repeated request says nothing twice. */
    const opened = new Map<string,number>(), done = new Map<string,Promise<{session: string}>>(), turns = new Map<string,Promise<unknown>>();
    /** One after the other: the second message must not open a second main session. */
    function say(project: string, tool: "claude" | "codex", text: string, requestId: string) {
        const known = done.get(requestId);
        if (known) return known;
        const own = (turns.get(project) ?? Promise.resolve()).catch(() => { /* Its sender heard of it. */ }).then(async () => {
            const earlier = await threads.earlier(project);
            if (earlier?.runs && earlier.tool === tool) { await enter(project,earlier.session.id,text,requestId); return {session:earlier.session.id}; }
            const session = await begin(project,tool,text,requestId,earlier);
            return {session};
        });
        turns.set(project,own);
        done.set(requestId,own);
        // It can be tried again with the same number.
        own.catch(() => done.delete(requestId));
        for (const old of [...done.keys()].slice(0,-200)) done.delete(old);
        for (const old of [...opened.keys()].slice(0,-200)) opened.delete(old);
        return own;
    }
    let stop: (() => void) | undefined;
    return {
        actions:{
            /** The main session, all threads and the decisions of one project. */
            threadRead:reading(z.strictObject({project}),({project}) => threads.read(project)),
            /** What the user writes in the main conversation. The first words open its session, so looking at a project costs nothing. */
            threadSay:action(z.strictObject({project,tool:z.enum(["claude","codex"]),text:words,requestId:z.uuid()}),({project,tool,text,requestId}) => say(project,tool,text,requestId)),
            threadFinish:action(z.strictObject({project,thread,done:z.boolean()}),({project,thread,done}) => threads.finish(project,thread,done)),
            /** Nothing begins by itself until the user writes to the main session, or takes it back. */
            threadStop:action(z.strictObject({project,stopped:z.boolean()}),({project,stopped}) => { threads.stop(project,stopped); }),
            threadLimit:action(z.strictObject({project,most:z.int().min(together.least).max(together.most)}),({project,most}) => { threads.allow(project,most); }),
            threadForget:action(z.strictObject({project,decision:z.string().max(200)}),({project,decision}) => { threads.drop(project,decision); }),
        },
        start() {
            stop = events.subscribe(e => { if (e.project && facts.has(e.type) && has(e.project)) threads.notice(e.project); });
        },
        stop() { stop?.(); },
    };
    function has(project: string) { try { return hasMain(project); } catch { return false; } } // whoever opens the threads hears why
};
