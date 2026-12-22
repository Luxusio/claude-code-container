import { queueFile } from "../../agent/adapters/queue-file.js";
import { coordinator, type Coordinator, type SavedCoordinator } from "../../agent/adapters/server.js";
import { delegatedLine } from "../../agent/domain/name.js";
import { AgentError } from "../../agent/domain/session.js";
import type { AgentFact, TerminalRequest, WorkPlace } from "../../agent/ports/host.js";
import type { Projects } from "../../project/application/projects.js";
import { ProjectError } from "../../project/domain/registry.js";
import { ServerError } from "../adapters/errors.js";
import type { delegatedJobs } from "../adapters/jobs.js";
import { saveCoordinator } from "../adapters/state.js";
import type { SessionNames } from "../adapters/names.js";
import type { Events } from "../application/events.js";
import type { AccountService, DelegationService, WorkOutcome } from "../presentation/services.js";
import { agentProfile, checkAgentFolder, prepareAgent, type StartingAgent } from "./agent-start.js";
import { labels, named, placeOf, type HostedProject, type SessionPorts, type Sessions } from "./sessions.js";

export interface DelegationPorts {
    projects: Projects;
    events: Events;
    entry: string;
    client: string;
    /** Read when work starts, because they are created later. */
    sessions(): Pick<Sessions, "list" | "start" | "reserve">;
    accounts(): AccountService | undefined;
    /** Watches a session that was started here and reports its end. */
    observe(project: string, session: string, runtime: string): void;
    report(error: unknown): void;
    names?: SessionNames;
    container?: SessionPorts["container"];
}
interface Beginning { task: Promise<void>; done(): void; fail(error: Error): void }

/** Starts and follows the work that sessions, the user and other parts of CCC delegate. */
export function delegation(ports: DelegationPorts) {
    const {projects,events,client,observe,report} = ports;
    /** Work of `start` below whose process does not exist yet. */
    const beginnings = new Map<string,Beginning>();

    /** By project. */
    const coordinators = new Map<string,{agents: Coordinator; jobs: ReturnType<typeof delegatedJobs>}>();

    async function parentPlace(project: string, parent: string) {
        const kept = coordinators.get(project)?.agents.registry.place(parent);
        if (kept) return kept;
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
        // An agent on this computer uses its own login, so the profile of a parent applies to containers only.
        const profile = work ? agentProfile(work.profile,environment) : environment === "local" ? "default" : (from?.environment === environment && from.profile) || process.env.CCC_PROFILE || "default";
        const folder = at?.folder, {project:known,checkout,cwd,startFolder} = projects.resolve(project,at?.checkout,folder);
        if (known.archived) throw new ProjectError("archived","Restore the project before starting a session.");
        if (environment === "docker") checkAgentFolder(checkout.path,cwd);
        const others = [...new Set(at?.checkouts ?? [])].filter(c => c !== checkout.id).map(c => projects.resolve(project,c));
        return {environment,profile,checkout,cwd,startFolder,folder,others,inherited:from?.checkout !== undefined} as const;
    }

    /** The coordinator of one project. `port` is asked when work starts. */
    function coordinate(project: string, jobs: ReturnType<typeof delegatedJobs>, saved: SavedCoordinator | undefined, port: () => number) {
        const agents = coordinator((key,provider,task,finish,session,parent,wanted,request) => {
            const work = request?.work;
            let agent: StartingAgent | undefined;
            let checkouts: string[] = [];
            let release = () => {};
            const beginning = work && begin(session);
            return jobs.launch(session,provider,(ok,result) => { finish(ok,result); beginning?.done(); },async () => {
                const {inherited,...at} = await place(project,parent,wanted,work);
                checkouts = [at.checkout.id,...at.others.map(o => o.checkout.id)];
                release = ports.sessions().reserve(project,checkouts,at.folder);
                // Work for an agent of the user's own terminal starts there as before, through the ordinary command.
                const joins = inherited || work !== undefined;
                const prompt = work ? {text:task,mode:"job" as const} : undefined;
                const prepared = await prepareAgent(ports,{provider,...at,parent,origin:request?.origin ?? "agent",account:work?.account,prompt,joins});
                const {refs} = prepared;
                if (!work?.title) ports.names?.given(project,session,task);
                agents.registry.placed(session,placeOf(refs));
                // This start can make the owner forget an ended job. The list notes its end before that.
                await ports.sessions().list(project).catch(report);
                agent = await prepared.begin({session,key,port:port(),...(work ? {} : {task})});
                return {size:{cols:80,rows:24},label:named(work?.title,labels[provider],"Task"),...(request?.id ? {requestId:request.id} : {}),
                    refs,command:agent.command};
            },(pid,error) => {
                release();
                // Without a reason: nobody confirmed the start, and the owner does not list it.
                if (pid === undefined && !error) agents.registry.over(session);
                if (pid === undefined) agent?.failed();
                else agent?.started(pid);
                if (pid !== undefined) {
                    // The same facts as for a session of the page. Rules recognise by them what they caused themselves.
                    events.publish({type:"session.started",project,session,data:{runtime:provider,checkouts,...(request?.id ? {requestId:request.id} : {}),...(parent ? {parent} : {})}});
                    observe(project,session,provider);
                    beginning?.done();
                } else if (beginning && error) {
                    // Nothing was started, so nothing is recorded and the same request may try again.
                    agents.close(session,"never");
                    beginning.fail(error);
                }
            },left => ports.names?.began(project,session,left));
        },undefined,{saved,save:value => saveCoordinator(project,value),report,
            resume:(session,provider,finish) => jobs.resume(session,provider,finish),texts:queueFile(project,report)},{
            async terminal({parent,provider,environment:wanted,task,requestId,origin}: TerminalRequest) {
                const {environment,profile,checkout,folder,others} = await place(project,parent,wanted);
                return (await ports.sessions().start({project,checkout:checkout.id,...(others.length ? {checkouts:others.map(o => o.checkout.id)} : {}),...(folder ? {folder} : {}),
                    environment,runtime:provider,profile,...(parent ? {parent} : {}),origin,client,cols:100,rows:30,requestId,prompt:{text:delegatedLine + "\n" + task,mode:"terminal"}})).id;
            },
            place:async (parent,wanted) => (await place(project,parent,wanted)).environment,
            naming:ports.names?.of(project,session => events.publish({type:"session.renamed",project,session})),
            conversation:(session,id) => void ports.sessions().list(project).then(({sessions}) => {
                const refs = sessions.find(s => s.id === session && s.source === "ccc")?.refs;
                if (refs && "environment" in refs) ports.accounts()?.conversation?.(session,id,{runtime:refs.runtime,...(refs.environment === "docker" ? {profile:refs.profile} : {})});
            }).catch(report),
            fact(fact: AgentFact) {
                if (fact.kind === "session") events.publish({type:"delegate.changed",project,session:fact.id});
                else if (fact.kind === "activity") events.publish({type:"agent.activity",project,session:fact.id,data:{state:fact.state}});
                else events.publish({type:"message.changed",project,session:fact.to,data:{id:fact.id,from:fact.from,state:fact.state}});
            }});
        coordinators.set(project,{agents,jobs});
        return agents;
    }
    function begin(session: string): Beginning {
        let done!: () => void, fail!: (error: Error) => void;
        const task = new Promise<void>((resolve,reject) => { done = resolve; fail = reject; });
        // Nobody may be waiting any more.
        task.catch(() => undefined).finally(() => beginnings.delete(session));
        const beginning = {task,done,fail};
        beginnings.set(session,beginning);
        return beginning;
    }

    /** `hosted` and `host` find the coordinator of a project like those of the sessions. */
    function service(hosted: (project: string) => HostedProject | undefined, host: (project: string) => Promise<HostedProject>): DelegationService {
        const plain = <T>(run: () => T): T => {
            try { return run(); }
            catch (error) { throw error instanceof AgentError ? new ServerError(error.code === "unknown-session" ? "not-found" : error.code,error.message) : error; }
        };
        const registry = async (project: string) => (await host(project)).coordinator.registry;
        const outcome = async (project: string, session: string): Promise<WorkOutcome> => { const agents = await registry(project); return plain(() => agents.outcome(session)); };
        return {
            registry:project => hosted(project)?.coordinator.registry,
            async start({requestId,project,environment,runtime,prompt,checkout,checkouts,folder,profile,account,title}) {
                const agents = await registry(project);
                const session = plain(() => agents.begin({provider:runtime,task:prompt,environment,request:requestId,work:{checkout,checkouts,folder,profile,account,title}}));
                await beginnings.get(session)?.task;
                return {session};
            },
            find:async (project,requestId) => (await registry(project)).requested(requestId),
            outcome,
            async wait(project,session,signal) {
                for (;;) {
                    signal?.throwIfAborted();
                    let changed!: () => void, stop!: (reason: unknown) => void;
                    const next = new Promise<void>((resolve,reject) => { changed = resolve; stop = reject; });
                    next.catch(() => undefined);
                    // Listening first, so that no change is missed between the look and the wait.
                    const unsubscribe = events.subscribe(e => { if (e.type === "delegate.changed" && e.session === session) changed(); });
                    const abort = () => stop(signal!.reason);
                    signal?.addEventListener("abort",abort,{once:true});
                    try {
                        const now = await outcome(project,session);
                        if (now.state !== "running") return now;
                        await next;
                    } finally { unsubscribe(); signal?.removeEventListener("abort",abort); }
                }
            },
            async cancel(project,session) {
                const {state} = await outcome(project,session);
                if (state === "running") { const agents = await registry(project); plain(() => agents.cancel(undefined,session)); }
                // Nobody saw its end, so its process may still run. An ended one keeps its output.
                else if (state === "unknown" && (await ports.sessions().list(project)).sessions.some(s => s.id === session && s.source === "ccc" && (s.state === "running" || s.state === "unknown")))
                    await coordinators.get(project)!.jobs.stop(session);
            },
        };
    }
    return {coordinate,service};
}
