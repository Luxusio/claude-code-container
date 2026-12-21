import { queueFile } from "../../agent/adapters/queue-file.js";
import { coordinator, type Coordinator, type SavedCoordinator } from "../../agent/adapters/server.js";
import { AgentError } from "../../agent/domain/session.js";
import type { AgentFact, TerminalRequest, WorkPlace } from "../../agent/ports/host.js";
import type { Projects } from "../../project/application/projects.js";
import { ProjectError } from "../../project/domain/registry.js";
import { claimContainer } from "../adapters/environments.js";
import { ServerError } from "../adapters/errors.js";
import type { delegatedJobs } from "../adapters/jobs.js";
import { saveCoordinator } from "../adapters/state.js";
import type { Events } from "../application/events.js";
import type { AccountAssignment, AccountService, DelegationService, WorkOutcome } from "../presentation/services.js";
import { agentCommand, agentContainer, agentProfile, placeOf, type HostedProject, type SessionPorts, type Sessions } from "./sessions.js";

export interface DelegationPorts {
    projects: Projects;
    events: Events;
    entry: string;
    client: string;
    /** Read when work starts, because they are created later. */
    sessions(): Pick<Sessions, "list" | "start">;
    accounts(): AccountService | undefined;
    /** Watches a session that was started here and reports its end. */
    observe(project: string, session: string, runtime: string): void;
    report(error: unknown): void;
    container?: SessionPorts["container"];
    claim?: typeof claimContainer;
}
interface Beginning { task: Promise<void>; done(): void; fail(error: Error): void }

/** Starts and follows the work that sessions, the user and other parts of CCC delegate. */
export function delegation(ports: DelegationPorts) {
    const {projects,events,entry,client,observe,report} = ports;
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
        const folder = at?.folder, {project:known,checkout,cwd} = projects.resolve(project,at?.checkout,folder);
        if (work && known.archived) throw new ProjectError("archived","Restore the project before starting a session.");
        const others = [...new Set(at?.checkouts ?? [])].filter(c => c !== checkout.id).map(c => projects.resolve(project,c));
        return {environment,profile,checkout,cwd,folder,others,inherited:from?.checkout !== undefined} as const;
    }

    /** The coordinator of one project. `port` is asked when work starts. */
    function coordinate(project: string, jobs: ReturnType<typeof delegatedJobs>, saved: SavedCoordinator | undefined, port: () => number) {
        const agents = coordinator((key,provider,task,finish,session,parent,wanted,request) => {
            const work = request?.work;
            let account: AccountAssignment | undefined, checkouts: string[] = [], protect: ((pid: number) => void) | undefined;
            const beginning = work && begin(session);
            return jobs.launch(session,provider,(ok,result) => { finish(ok,result); beginning?.done(); },async () => {
                const {environment,profile,checkout,cwd,folder,others,inherited} = await place(project,parent,wanted,work);
                if (work?.account && environment === "local") throw new ServerError("unsupported","Agents on this computer use its own login. Select Docker to choose an account.");
                // Work for an agent of the user's own terminal starts there as before, through the ordinary command.
                const joins = environment === "docker" && (inherited || work !== undefined);
                const prepared = joins ? agentContainer({provider,cwd,profile},ports.container) : undefined;
                if (environment === "docker") account = await ports.accounts()?.assign({session,profile,runtime:provider,account:work?.account});
                const container = prepared === "routed" && account ? agentContainer({provider,cwd,profile,account},ports.container) : prepared;
                checkouts = [checkout.id,...others.map(o => o.checkout.id)];
                const refs = {checkouts,cwdRef:checkout.id,...(folder ? {folder} : {}),environment,profile,runtime:provider,...(parent ? {parent} : {})};
                agents.registry.placed(session,placeOf(refs));
                // The command would stop a container that nobody else uses.
                if (joins) protect = pid => { (ports.claim ?? claimContainer)(cwd,profile === "default" ? undefined : profile,pid,session).catch(() => undefined); };
                return {size:{cols:80,rows:24},label:"Task",...(request?.id ? {requestId:request.id} : {}),refs,
                    command:agentCommand({environment,provider,cwd,profile,port:port(),key,...(work ? {prompt:{text:task,mode:"job"}} : {task}),folders:others.map(o => o.cwd),entry,account,container})};
            },(pid,error) => {
                try { if (pid === undefined) account?.failed(); else account?.started(pid); } catch (failure) { report(failure); }
                if (pid !== undefined) {
                    protect?.(pid);
                    // The same facts as for a session of the page. Rules recognise by them what they caused themselves.
                    events.publish({type:"session.started",project,session,data:{runtime:provider,checkouts,...(request?.id ? {requestId:request.id} : {}),...(parent ? {parent} : {})}});
                    observe(project,session,provider);
                    beginning?.done();
                } else if (beginning && error) {
                    // Nothing was started, so nothing is recorded and the same request may try again.
                    agents.close(session,"never");
                    beginning.fail(error);
                }
            });
        },undefined,{saved,save:value => { try { saveCoordinator(project,value); } catch (error) { console.error("Agent links not saved: " + (error as Error).message); } },
            resume:(session,provider,finish) => jobs.resume(session,provider,finish),texts:queueFile(project,report)},{
            async terminal({parent,provider,environment:wanted,task,requestId}: TerminalRequest) {
                const {environment,profile,checkout,folder,others} = await place(project,parent,wanted);
                return (await ports.sessions().start({project,checkout:checkout.id,...(others.length ? {checkouts:others.map(o => o.checkout.id)} : {}),...(folder ? {folder} : {}),
                    environment,runtime:provider,profile,...(parent ? {parent} : {}),client,cols:100,rows:30,requestId,prompt:{text:"Delegated task:\n" + task,mode:"terminal"}})).id;
            },
            place:async (parent,wanted) => (await place(project,parent,wanted)).environment,
            conversation:(session,id) => void ports.sessions().list(project).then(({sessions}) => {
                const refs = sessions.find(s => s.id === session && s.source === "ccc")?.refs;
                if (refs && "environment" in refs) ports.accounts()?.conversation?.(session,id,{runtime:refs.runtime,...(refs.environment === "docker" ? {profile:refs.profile} : {})});
            }).catch(report),
            fact(fact: AgentFact) {
                if (fact.kind === "session") events.publish({type:"delegate.changed",project,session:fact.id});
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
            async start({requestId,project,environment,runtime,prompt,checkout,checkouts,folder,profile,account}) {
                const agents = await registry(project);
                const session = plain(() => agents.begin({provider:runtime,task:prompt,environment,request:requestId,work:{checkout,checkouts,folder,profile,account}}));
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
