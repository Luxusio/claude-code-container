import { queueFile } from "../../agent/adapters/queue-file.js";
import { saidFile } from "../../agent/adapters/said-file.js";
import { coordinator, type Coordinator, type LimitWindow, type SavedCoordinator } from "../../agent/adapters/server.js";
import { reportFiles } from "../../agent/adapters/reports.js";
import { delegatedLine } from "../../agent/domain/name.js";
import { AgentError } from "../../agent/domain/session.js";
import type { AgentFact, TerminalRequest, WorkPlace } from "../../agent/ports/host.js";
import type { Projects } from "../../project/application/projects.js";
import type { OwnerClient, OwnerReplies } from "../../terminal/adapters/owner-client.js";
import type { Hold } from "../../terminal/application/hold.js";
import { ServerError } from "../adapters/errors.js";
import type { delegatedJobs } from "../adapters/jobs.js";
import type { SessionNames } from "../adapters/names.js";
import { saveCoordinator } from "../adapters/state.js";
import type { Events } from "../application/events.js";
import type { AccountService, AssistantService, AppletService, TalkService, ThreadService, AutomationService, DelegationService, EnvironmentService, BorrowService, PluginService, TaskService, WorkOutcome } from "../presentation/services.js";
import { agentProfile, checkAgentFolder, prepareAgent } from "./agent-start.js";
import { placeOf, refuseArchived, resolveFolders } from "./session-place.js";
import { labels, named } from "./session-title.js";
import type { HostedProject, SessionPorts, Sessions } from "./sessions.js";

interface DelegationPorts {
    projects: Projects;
    events: Events;
    entry: string;
    /** Holds the terminals. */
    owner?: Pick<OwnerClient,"call">;
    /** Read when work starts, because they are created later. */
    sessions(): Pick<Sessions, "list" | "start" | "reserve">;
    accounts(): AccountService | undefined;
    plugins?(): PluginService | undefined;
    tasks?(): TaskService | undefined;
    assistant?(): AssistantService | undefined;
    threads?(): ThreadService | undefined;
    talk?(): TalkService | undefined;
    environments?(): EnvironmentService | undefined;
    borrow?(): BorrowService | undefined;
    automations?(): AutomationService | undefined;
    applets?(): AppletService | undefined;
    /** The Docker profile that the user chose for new sessions of a project. */
    usualProfile?(project: string): string | undefined;
    /** The process of a job exists. Reports its end later. */
    started(session: OwnerReplies["start"]): void;
    report(error: unknown): void;
    names?: SessionNames;
    /** Whether agents commit each finished piece of their work. */
    commits?(): boolean;
    container?: SessionPorts["container"];
}
interface Beginning { task: Promise<void>; done(): void; fail(reason: unknown): void }
/** A promise that is settled from outside of it. */
function outside(): Beginning {
    let done!: () => void, fail!: (reason: unknown) => void;
    const task = new Promise<void>((resolve,reject) => {
        done = resolve;
        fail = reject;
    });
    return {task,done,fail};
}
type Jobs = ReturnType<typeof delegatedJobs>;
type Launch = Parameters<typeof coordinator>[0];

/** Goes with a question of one AI to others, the same for each of them. */
const answerRule = "\n\n(Another AI asks you this for the user, and may ask others the same. Your last message is your answer: complete, from your own judgment, in the language of the question. You may read the project, but change nothing and start no other work.)";
/** The AI that asked says it to the user in its own words. */
const howToInstall = " The user can install it on the page of CCC under 계정 및 설정 > AI 도구.";
/** For a CLI that takes words only from its keyboard. */
const terminalsOf = (project: string, owner: Pick<OwnerClient,"call">) => ({
    type:async (id: string, text: string | undefined, since: number) => (await owner.call("say",{project,id,...(text === undefined ? {} : {text}),since})).free,
    interrupt:async (id: string) => { await owner.call("interrupt",{project,id}); },
});
/** Starts and follows the work that sessions, the user and other parts of CCC delegate. */
export function delegation(ports: DelegationPorts) {
    const {projects,events,report,names,commits} = ports;
    /** Work of `start` below whose process does not exist yet. */
    const beginnings = new Map<string,Beginning>();
    /** By project. */
    const coordinators = new Map<string,{agents: Coordinator; jobs: Jobs}>();

    async function parentPlace(project: string, parent: string) {
        const kept = coordinators.get(project)?.agents.registry.place(parent);
        // An agent in the user's own terminal names only where it was opened. Its children use the defaults of the project.
        if (kept) return kept.checkouts ? kept : {environment:kept.environment};
        // A shell, or an agent of an earlier version.
        const refs = (await ports.sessions().list(project)).sessions.find(s => s.id === parent)?.refs;
        if (refs && "cwdRef" in refs) return {...placeOf(refs),environment:refs.environment};
        throw new AgentError("place-unknown","CCC does not know where that session worked, so nothing was started. Use another session.");
    }
    /** A child works where its parent works. Without a parent it uses the project defaults. */
    async function place(project: string, parent?: string, wanted?: string, work?: WorkPlace) {
        const from = parent ? await parentPlace(project,parent) : undefined, at: WorkPlace | undefined = work ?? from;
        const environment = wanted ?? from?.environment ?? "docker";
        if (environment !== "local" && environment !== "docker") throw new ServerError("unsupported","Agents run on this computer or in Docker.");
        function profileOf() {
            if (work) return agentProfile(work.profile,environment);
            // An agent on this computer uses its own login, so the profile of a parent applies to containers only.
            if (environment === "local") return "default";
            const usual = ports.usualProfile ? ports.usualProfile(project) : process.env.CCC_PROFILE;
            return (from?.environment === environment && from.profile) || usual || "default";
        }
        const profile = profileOf(), {project:known,...folders} = resolveFolders(projects,project,at ?? {});
        refuseArchived(known);
        if (environment === "docker") checkAgentFolder(folders.checkout.path,folders.cwd);
        return {...folders,environment,profile,inherited:from?.checkout !== undefined} as const;
    }

    /** Runs a task as a job without a terminal. */
    function launcher(project: string, jobs: Jobs, port: () => number, coordinated: () => Coordinator): Launch {
        return (key,provider,task,finish,session,parent,wanted,request) => {
            const work = request?.work, beginning = work && begin(session);
            function follow(hold: Hold) {
                hold.take({
                    opened(opened) {
                        ports.started(opened);
                        beginning?.done();
                    },
                    never(reason) {
                        if (!beginning) return;
                        // Nothing was started, so nothing is recorded and the same request may try again.
                        coordinated().close(session,"never");
                        beginning.fail(reason);
                    },
                    gone:() => coordinated().registry.over(session),
                });
            }
            return jobs.launch(session,provider,(ok,result) => {
                finish(ok,result);
                beginning?.done();
            },async hold => {
                follow(hold);
                const {inherited,...at} = await place(project,parent,wanted,work);
                ports.sessions().reserve(hold,project,at);
                // Work for an agent of the user's own terminal starts there as before, through the ordinary command.
                const joins = inherited || work !== undefined;
                const prompt = work || request?.reads ? {text:work ? task : delegatedLine + "\n" + task + answerRule,mode:"job" as const,...(request?.reads ? {reads:true as const} : {})} : undefined;
                const prepared = await prepareAgent(ports,{project,provider,...at,parent,origin:request?.origin ?? "agent",account:work?.account,prompt,runs:true,joins})
                    .catch((error: unknown) => { throw request?.reads && error instanceof ServerError && error.code === "runtime-missing" ? new ServerError(error.code,error.message + howToInstall,error.details) : error; });
                const {refs} = prepared;
                if (!work?.title) names?.given(project,session,task);
                coordinated().registry.placed(session,placeOf(refs));
                // This start can make the owner forget an ended job. The list notes its end before that.
                await ports.sessions().list(project).catch(report);
                const command = await prepared.begin({session,key,port:port(),...(prompt ? {} : {task})},hold);
                return {size:{cols:80,rows:24},label:named(work?.title,labels[provider],"Task"),...(request?.id ? {requestId:request.id} : {}),refs,command};
            },left => names?.began(project,session,left));
        };
    }
    /** Opens a session for a child that stays open for the user. */
    async function openTerminal(project: string, {parent,provider,environment:wanted,task,requestId,origin,work}: TerminalRequest) {
        const {environment,profile,checkout,folder,others} = await place(project,parent,wanted,work);
        const {id} = await ports.sessions().start({
            project,
            checkout:checkout.id,
            ...(others.length ? {checkouts:others.map(o => o.checkout.id)} : {}),
            ...(folder ? {folder} : {}),
            environment,
            runtime:provider,
            profile,
            ...(parent ? {parent} : {}),
            origin,
            // Without a client: CCC types nothing into it, so the first window that shows it may.
            cols:100,
            rows:30,
            requestId,
            ...(work?.continues ? {resumeOf:work.continues} : {}),
            ...(work?.account ? {account:work.account} : {}),
            ...(work?.title ? {title:work.title} : {}),
            prompt:work ? {text:task,mode:"terminal",reports:true} : {text:delegatedLine + "\n" + task,mode:"terminal"},
        });
        return id;
    }
    /** Whose login a session uses. Only sessions of CCC count. */
    async function loginPlace(project: string, session: string) {
        const refs = (await ports.sessions().list(project)).sessions.find(s => s.id === session && s.source === "ccc")?.refs;
        return refs && "environment" in refs ? {runtime:refs.runtime,...(refs.environment === "docker" ? {profile:refs.profile} : {})} : undefined;
    }
    /** A CLI reported which conversation it shows. */
    async function noteConversation(project: string, session: string, id: string) {
        const place = await loginPlace(project,session);
        if (place) ports.accounts()?.conversation?.(session,id,place);
    }
    async function noteLimits(project: string, session: string, windows: LimitWindow[], email?: string) {
        const place = await loginPlace(project,session);
        if (place) ports.accounts()?.reported?.(place,windows,email);
    }
    function publish(project: string, fact: AgentFact) {
        if (fact.kind === "session") events.publish({type:"delegate.changed",project,session:fact.id});
        else if (fact.kind === "activity") events.publish({type:"agent.activity",project,session:fact.id,data:{state:fact.state}});
        else {
            const data = {id:fact.id,from:fact.from,state:fact.state};
            events.publish({type:"message.changed",project,session:fact.to,data});
            // Whoever looks at the sender in its own project sees how far the message got. Without a session, because nothing arrived there.
            const sender = others(project).find(o => o.gate.session(fact.from));
            if (sender) events.publish({type:"message.changed",project:sender.project,data});
        }
    }
    /** The other projects whose coordinator runs. Before and after that it stores nothing. */
    const others = (project: string) => [...coordinators].filter(([id,{agents}]) => id !== project && agents.server.listening).map(([id,{agents}]) =>
        ({project:id,name:() => projects.list(true).find(p => p.id === id)?.name ?? "",gate:agents.registry.gate}));
    /** The coordinator of one project. `port` is asked when work starts. */
    function coordinate(project: string, jobs: Jobs, saved: SavedCoordinator | undefined, port: () => number) {
        const state = {
            saved,
            save:(value: SavedCoordinator) => saveCoordinator(project,value),
            report,
            resume:jobs.resume,
            texts:queueFile(project,report),
            said:saidFile(project,report),
        };
        const agents: Coordinator = coordinator(launcher(project,jobs,port,() => agents),undefined,state,{
            terminal:request => openTerminal(project,request),
            checkProject:() => refuseArchived(projects.list(true).find(p => p.id === project)),
            place:async (parent,wanted) => (await place(project,parent,wanted)).environment,
            naming:names?.of(project,session => events.publish({type:"session.renamed",project,session})),
            conversation:(session,id) => void noteConversation(project,session,id).catch(report),
            limits:(session,windows,email) => void noteLimits(project,session,windows,email).catch(report),
            fact:fact => publish(project,fact),
            others:() => others(project),
            ...(ports.owner ? {terminals:terminalsOf(project,ports.owner)} : {}),
            plugins:{
                names:() => ports.plugins?.()?.names(project) ?? [],
                answer:async (name,session,req,res,body) => await ports.plugins?.()?.answer(name,{session,project},req,res,body) ?? false,
            },
            tasks:{
                tools(server,session) { ports.tasks?.()?.tools(server,project,session); ports.talk?.()?.tools(server,project,session); ports.environments?.()?.tools(server,project,session); ports.borrow?.()?.tools(server,project,session); },
                briefing:(session,first) => ports.tasks?.()?.briefing(project,session,first) ?? "",
            },
            threads:{
                tools:(server,session) => ports.threads?.()?.tools(server,project,session),
                briefing:(session,first,fits) => { const threads = ports.threads?.(); return threads ? threads.briefing(project,session,first,fits) : ""; },
                wakes:(session,waiting) => ports.threads?.()?.wakes(project,session,waiting) ?? false,
                goesOn:session => ports.threads?.()?.goesOn(project,session) ?? false,
            },
            main:{
                is:async session => await ports.assistant?.()?.is(session) ?? false,
                tools:server => ports.assistant?.()?.tools(server),
                context:() => ports.assistant?.()?.context() ?? "",
                link:async (path,session,data,signal) => ports.assistant?.()?.link(path,session,data,signal),
            },
            automations:{tools(server,session,main) {
                ports.automations?.()?.tools?.(server,{session,main,...(main ? {} : {project}),asked:() => agents.registry.askedByUser(session),confined:() => agents.registry.confined(session)});
                if (!main) ports.applets?.()?.tools(server,{session,project});
            }},
            commits,
            stop:session => void jobs.stop(session).catch((error: unknown) => {
                // The end of this server is no failure of its work.
                if ((error as {code?: unknown}).code !== "closing") report(error);
            }),
            reports:reportFiles,
        });
        coordinators.set(project,{agents,jobs});
        return agents;
    }
    function begin(session: string): Beginning {
        const beginning = outside();
        // Nobody may be waiting any more.
        beginning.task.catch(() => undefined).finally(() => beginnings.delete(session));
        beginnings.set(session,beginning);
        return beginning;
    }

    /** `hosted` and `host` find the coordinator of a project like those of the sessions. */
    function service(hosted: (project: string) => HostedProject | undefined, host: (project: string) => Promise<HostedProject>): DelegationService {
        const plain = async <T>(run: () => T | Promise<T>): Promise<T> => {
            try { return await run(); }
            catch (error) { throw error instanceof AgentError ? new ServerError(error.code === "unknown-session" ? "not-found" : error.code,error.message) : error; }
        };
        const registry = async (project: string) => (await host(project)).coordinator.registry;
        async function outcome(project: string, session: string): Promise<WorkOutcome> {
            const agents = await registry(project);
            return plain(() => agents.outcome(session));
        }
        /** The state after the next change, or at once if it does not run. */
        async function settledOrChanged(project: string, session: string, signal?: AbortSignal) {
            const {task:next,done:changed,fail:stop} = outside();
            next.catch(() => undefined);
            // Listening first, so that no change is missed between the look and the wait.
            const unsubscribe = events.subscribe(e => { if (e.type === "delegate.changed" && e.session === session) changed(); });
            const abort = () => stop(signal!.reason);
            signal?.addEventListener("abort",abort,{once:true});
            try {
                const now = await outcome(project,session);
                if (now.state !== "running") return now;
                await next;
            } finally {
                unsubscribe();
                signal?.removeEventListener("abort",abort);
            }
        }
        return {
            registry:project => hosted(project)?.coordinator.registry,
            said:project => hosted(project)?.coordinator.said,
            asks:project => hosted(project)?.coordinator.asks,
            async start({requestId,project,environment,runtime,prompt,checkout,checkouts,folder,profile,account,title,fields,skill,continues,said}) {
                const agents = await registry(project), work = {checkout,checkouts,folder,profile,account,title,fields,...(skill ? {skill} : {}),...(continues ? {continues} : {}),...(said ? {said} : {})};
                const session = await plain(() => agents.begin({provider:runtime,task:prompt,environment,request:requestId,work}));
                await beginnings.get(session)?.task;
                return {session};
            },
            find:async (project,requestId) => (await registry(project)).requested(requestId),
            outcome,
            async decide(project,session,field,value) { const agents = await registry(project); await plain(() => agents.decide(session,field,value)); },
            async wait(project,session,signal) {
                for (;;) {
                    signal?.throwIfAborted();
                    const end = await settledOrChanged(project,session,signal);
                    if (end) return end;
                }
            },
            async cancel(project,session) {
                const {state} = await outcome(project,session);
                if (state === "running") {
                    const agents = await registry(project);
                    await plain(() => agents.cancel(undefined,session));
                }
                if (state !== "unknown") return;
                // Nobody saw its end, so its process may still run. An ended one keeps its output.
                const {sessions} = await ports.sessions().list(project);
                const mayRun = sessions.some(s => s.id === session && s.source === "ccc" && (s.state === "running" || s.state === "unknown"));
                if (mayRun) await coordinators.get(project)!.jobs.stop(session);
            },
            async rest(project,session) { await registry(project); return await coordinators.get(project)?.jobs.rest(session) ?? false; },
        };
    }
    return {coordinate,service};
}
