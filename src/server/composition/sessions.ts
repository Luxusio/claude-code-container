import { randomUUID } from "node:crypto";
import type { Prompt } from "../../agent/adapters/native.js";
import { runtimeFacts } from "../../agent/domain/index.js";
import type { Coordinator } from "../../agent/adapters/server.js";
import { cleanName } from "../../agent/domain/name.js";
import { active, isProvider, type Beginning, type Provider } from "../../agent/domain/session.js";
import { dockerTerminal } from "../../execution/adapters/docker-terminal.js";
import type { Projects } from "../../project/application/projects.js";
import { ProjectError } from "../../project/domain/registry.js";
import { listSessions, openTerminal, removeSession, type OwnerClient, type OwnerReplies } from "../../terminal/adapters/owner-client.js";
import { localShell, terminalEnvironment } from "../../terminal/adapters/shell.js";
import type { OwnerRequests } from "../../terminal/adapters/protocol.js";
import type { Origin } from "../../terminal/domain/index.js";
import { Hold } from "../../terminal/application/hold.js";
import { TerminalError } from "../../terminal/domain/session.js";
import type { Command } from "../../terminal/ports/host.js";
import { preparedContainer, protectShell } from "../adapters/environments.js";
import { ServerError } from "../adapters/errors.js";
import { sessionContainers } from "../adapters/session-containers.js";
import { foldersOf, inside } from "../adapters/session-folders.js";
import type { SessionNames } from "../adapters/names.js";
import type { AccountService } from "../presentation/services.js";
import { agentProfile, joinedContainer, oneFolder, prepareAgent, profileId, withProfile, type FindContainer } from "./agent-start.js";

export { agentCommand, agentContainer, agentProfile, checkAgentFolder, profileId } from "./agent-start.js";

export interface StartSession {
    project: string;
    checkout?: string;
    folder?: string;
    /** Further folders of the project that this session works in. It starts in `checkout`. */
    checkouts?: string[];
    /** A name with a slash belongs to an extension. */
    environment: "local" | "docker" | `${string}/${string}`;
    runtime: "shell" | Provider | `${string}/${string}`;
    profile?: string;
    /** A connected account. Without it the profile chooses. */
    account?: string;
    /** Continues exactly the conversation of this ended session in a new one, with the account it had. */
    resumeOf?: string;
    /** The user agreed to an empty conversation if the one of `resumeOf` was deleted with its container, which nobody can tell. */
    evenIfGone?: boolean;
    /** Opens a copy of the conversation of this session, which goes on unchanged, with the account it had. */
    forkOf?: string;
    /** Opens the CLI with the login of the profile itself, so the user can sign in there. */
    signIn?: boolean;
    parent?: string;
    /** Who asked. Every caller says it for itself, never for the request it passes on. */
    origin: Origin;
    client: string;
    cols: number;
    rows: number;
    requestId: string;
    /** First input of an agent, as one argument of its process. Set by features of this server, never by the page. Neither stored nor logged. */
    prompt?: Prompt;
    /** What the session is about, shown before the name of its runtime. Set by features of this server, never by the page. May be text of an outside service. */
    title?: string;
}
/** What a coordinator keeps of the place of a session. The terminal owner forgets the session some time after its end. */
export const placeOf = ({cwdRef,checkouts,folder,profile}: OwnerReplies["start"]["refs"]) => ({checkout:cwdRef,checkouts,...(folder ? {folder} : {}),profile});

export interface HostedProject { coordinator: Coordinator; port: number; watch(id: string): void }
export interface SessionPorts {
    projects: Projects;
    owner: OwnerClient;
    entry: string;
    /** Coordinator of a project, or undefined if an earlier CCC version still serves it. */
    hosted(project: string): HostedProject | undefined;
    /** The same, after trying to set it up. Throws the reason if that is impossible. */
    host(project: string): Promise<HostedProject>;
    container?: FindContainer;
    claim?: typeof protectShell;
    /** Command of a runtime or environment that an extension adds, and the name of that runtime. */
    extended?(request: {session: string; project: string; checkout: string; path: string; environment: string; runtime: string},
        hold: Hold): Promise<{command: Command; title?: string}>;
    /** Read when a session starts, because features are created later. */
    accounts?(): AccountService | undefined;
    names?: SessionNames;
    /** A terminal was started here. Reports its end later. */
    started?(session: OwnerReplies["start"]): void;
    report?(error: unknown): void;
}
export const labels = {shell:"Shell",claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
/** One short line, as the terminal owner accepts it. The owner adds a number. `otherwise`: the name without a title. */
export function named(title: string | undefined, runtime: string, otherwise = runtime) {
    const about = cleanName(title ?? "",50);
    return about ? about + " · " + runtime : otherwise;
}

/** The same refusal for every kind of session. */
export function refuseArchived(project: {archived: boolean} | undefined) {
    if (project?.archived) throw new ProjectError("archived","Restore the project before starting a session.");
}
/** What a title of `named` says before the runtime and its number. */
const aboutOf = (title = "") => title.includes(" · ") ? title.slice(0,title.lastIndexOf(" · ")) : undefined;

const sessionProfile = ({profile,environment,runtime}: StartSession) => isProvider(runtime) ? agentProfile(profile,environment) : profileId(profile);

const reports = (runtime: string) => isProvider(runtime) && runtimeFacts[runtime].reportsConversation;
const forks = (runtime: string) => isProvider(runtime) && runtimeFacts[runtime].forks;

/** Its conversations are deleted with the container. */
const inContainer = ({runtime,environment}: {runtime: string; environment: string}) =>
    environment === "docker" && isProvider(runtime) && !runtimeFacts[runtime].survivesContainer;

export function createSessions(ports: SessionPorts) {
    const {projects,owner} = ports;
    const pending = new Map<string,Promise<OwnerReplies["start"]>>();

    const agentsOf = (project: string) => ports.hosted(project)?.coordinator.registry;
    /** The owner may give up an ended session at the next start, so its end is noted whenever it is seen. */
    async function terminals(project: string) {
        const all = await listSessions(owner,project), registry = agentsOf(project);
        for (const s of all) if (s.state === "exited" || s.state === "lost") registry?.over(s.id);
        return all;
    }
    /** The same for a start. What cannot be read cannot be repeated either: the new owner sets that file aside and begins an empty list. */
    async function terminalsForStart(project: string) {
        try { return await terminals(project); }
        catch (error) {
            if (!(error instanceof TerminalError) || error.code !== "state-unreadable") throw error;
            return (await owner.call("list",{project},true)).sessions;
        }
    }
    /** Folders of starts that no list shows yet. */
    interface Start { project: string; checkouts: string[]; folders: string[] }
    const starting = new Set<Start>();
    /** Folders that are being taken from their project or removed. Each tells whether a start would use it. */
    const leaving = new Set<(start: Start) => boolean>();
    /** The folders stay connected until it is known whether a session uses them. It starts in the first one, or in `folder` inside of it. */
    function reserve(taking: Hold, project: string, checkouts: string[], folder?: string) {
        const connected = projects.list(true).find(p => p.id === project)?.checkouts ?? [];
        const entry = {project,checkouts,folders:foldersOf(connected,{checkouts,cwdRef:checkouts[0],folder})};
        const release = () => { starting.delete(entry); };
        // Korean, because the page would explain this code with sessions that must end first.
        if ([...leaving].some(uses => uses(entry)))
            throw new ProjectError("in-use","이 폴더를 프로젝트에서 제거하는 중이라 세션을 시작하지 않았습니다. 폴더 목록을 확인한 뒤 다시 시도하세요.");
        starting.add(entry);
        taking.take({opened:release,never:release});
    }
    const isStarting = (project: string, checkout: string) => [...starting].some(s => s.project === project && s.checkouts.includes(checkout));
    function keepOut(uses: (start: Start) => boolean) {
        if ([...starting].some(uses)) throw new ProjectError("in-use","이 폴더에서 세션이 시작되고 있습니다. 먼저 끝내세요.");
        leaving.add(uses);
        return () => { leaving.delete(uses); };
    }
    /** Nothing starts in this connected folder until the returned function is called. Every earlier start is in the list by then. */
    const hold = (project: string, checkout: string) => keepOut(start => start.project === project && start.checkouts.includes(checkout));
    /** The same for a folder that will be deleted: for every project, and also for the folders below it. */
    const holdFolder = (path: string) => keepOut(start => start.folders.some(folder => inside(path,folder)));
    const conversationsOf = (all: {id: string}[]) => ports.accounts?.()?.conversationsOf?.(all.map(s => s.id)) ?? new Map<string,string>();
    /** Conversations that starts have taken and no list shows yet. */
    const opening = new Set<{request: string; conversation: string}>();
    /** Whether another request has it. The same one may repeat a start that nobody confirmed. */
    const isOpening = (conversation: string, request: string) => [...opening].some(o => o.conversation === conversation && o.request !== request);
    const stillOpen = () => new ServerError("conversation-open","This conversation is still open in a running session.");
    const lastOpen = () => new ServerError("conversation-open","Another running session could have the last conversation open.");
    function reserveConversation(hold: Hold, request: string, conversation: string) {
        const entry = {request,conversation}, release = () => { opening.delete(entry); };
        opening.add(entry);
        hold.take({opened:release,never:release});
    }
    /** Only decides about a button, so a list that cannot be read must not hide the sessions. */
    function replacedContainers() {
        try { return sessionContainers.replaced(); }
        catch (error) { return void ports.report?.(error); }
    }
    /** Undefined if nobody knows it, also because the records cannot be read. */
    function containerOf(session: string) {
        try { return sessionContainers.of(session); }
        catch (error) { return void ports.report?.(error); }
    }
    /** Refuses a conversation that ended with its container, and one of which nobody knows that, unless the user agreed.
     *  The CLI would silently begin an empty one. */
    function checkContainer({resumeOf,evenIfGone}: StartSession, container?: string) {
        if (resumeOf === undefined) return;
        const before = containerOf(resumeOf);
        const known = before !== undefined && container !== undefined;
        if (known && before !== container)
            throw new ServerError("conversation-gone","The container with this conversation was replaced. The conversation was deleted with it.");
        if (!known && !evenIfGone)
            throw new ServerError("conversation-unverified","CCC does not know whether the container with this conversation was replaced. The conversation may be deleted.");
    }
    function rememberContainer(session: string, {cwdRef,profile}: OwnerReplies["start"]["refs"], container?: string) {
        if (container === undefined) return;
        try { sessionContainers.remember(session,cwdRef + " " + profile,container); }
        catch (error) { ports.report?.(error); }
    }
    async function list(project: string) {
        if (!projects.list(true).some(p => p.id === project)) throw new ProjectError("unknown-project","Select a registered project.");
        const hosted = await terminals(project);
        const registry = agentsOf(project);
        const agents = registry?.list() ?? [];
        /** A terminal that CCC opened, whose end is known. Those of the user have no folder here. */
        const finished = (a: typeof agents[number]) => {
            const opened = a.mode === "terminal" && registry?.place(a.id)?.checkout !== undefined;
            return opened && (a.over || a.phase === "completed");
        };
        /** Opened in the user's own terminal, or a job whose output is no longer kept. */
        const elsewhere = agents.filter(a => !a.removed && !hosted.some(s => s.id === a.id) && !finished(a));
        const stateOf = (a: typeof agents[number]) => {
            // Nobody confirmed yet that its terminal opened.
            if (a.unconfirmed) return "unknown" as const;
            if (active(a)) return "running" as const;
            return a.phase === "unknown" && !a.over ? "unknown" as const : "exited" as const;
        };
        const links = new Map(agents.map(a => [a.id,{phase:a.phase,job:a.mode === "job",peers:a.peers,queued:a.queued,lost:a.lost ?? 0}]));
        const ended = hosted.filter(s => isProvider(s.refs.runtime) && s.mode === "pty" && (s.state === "exited" || s.state === "lost"));
        const agentTerminals = hosted.filter(s => isProvider(s.refs.runtime) && s.mode === "pty");
        const known = agentTerminals.length ? conversationsOf(agentTerminals) : new Map<string,string>();
        const gone = ended.some(s => inContainer(s.refs)) ? replacedContainers() : undefined;
        const resumable = new Set(ended.filter(s => (!reports(s.refs.runtime) || known.has(s.id)) && !gone?.has(s.id)).map(s => s.id));
        const about = new Map(agents.map(a => [a.id,a]));
        /** Who asked, what it is a copy of, and the helpers inside its CLI. */
        const relations = (id: string, refs?: OwnerReplies["start"]["refs"]) => {
            const agent = about.get(id), kept = beginnings.get(id);
            const origin = refs?.origin ?? agent?.origin ?? kept?.origin, forkOf = refs?.forkOf ?? agent?.forkOf ?? kept?.forkOf;
            return {...(origin ? {origin} : {}),...(forkOf ? {forkOf} : {}),...(pinned.has(id) ? {pinned:true as const} : {}),
                ...(agent?.subagents?.length ? {subagents:agent.subagents} : {})};
        };
        /** Whether the user can copy the conversation. An agent's own session is not theirs to copy. */
        const forkable = (s: OwnerReplies["start"]) => {
            if (!agentTerminals.includes(s) || relations(s.id,s.refs).origin === "agent") return {};
            return {fork:!forks(s.refs.runtime) ? "unsupported" as const : known.has(s.id) ? "ready" as const : "unknown" as const};
        };
        const activities = new Map(agents.map(a => [a.id,a.activity]));
        // An earlier server may know sessions that this one does not see, so nothing is forgotten then.
        const names = ports.names?.read(project,registry && new Set([...hosted,...elsewhere].map(s => s.id))) ?? new Map<string,string>();
        const pinned = ports.names?.pinned(project) ?? new Set<string>();
        const beginnings = ports.names?.beginnings(project) ?? new Map<string,Beginning>();
        /** The owner's title ends with tool and number, which is all it says unless the session was started with a name. */
        const more = (id: string, title: string, live: boolean) => {
            const activity = live ? activities.get(id) : undefined;
            return {title:names.get(id) ?? title,label:title.split(" · ").at(-1)!,...(activity ? {activity} : {})};
        };
        return {sessions:[
            ...hosted.map(s => ({
                ...s,...more(s.id,s.title,s.state === "running"),
                ...(resumable.has(s.id) ? {resumable:true as const} : {}),source:"ccc" as const,parent:s.refs.parent,
                ...relations(s.id,s.refs),...forkable(s),
                ...(links.has(s.id) ? {agent:links.get(s.id)} : {}),
            })),
            ...elsewhere.map(a => ({id:a.id,project,source:"external" as const,...more(a.id,labels[a.provider],true),
                refs:{runtime:a.provider,parent:a.parent},parent:a.parent,...relations(a.id),state:stateOf(a),
                agent:links.get(a.id)})),
        ]};
    }
    /** An agent whose session was removed can still be named as the parent of others. */
    const knows = async (project: string, id: string) => (await list(project)).sessions.some(s => s.id === id)
        || agentsOf(project)?.list().some(a => a.id === id) === true;
    /** Removes an ended session for good. Its agent stays known only to the agents that belong to it. */
    async function remove(request: OwnerRequests["forget"]) {
        const registry = agentsOf(request.project);
        try { await removeSession(owner,request); }
        catch (error) {
            const unlisted = error instanceof TerminalError && (error.code === "not-found" || error.code === "owner-absent");
            // The owner has no such terminal, but the list still shows its agent.
            const agent = registry?.list().find(a => a.id === request.id);
            if (!unlisted || !agent || (active(agent) && !agent.unconfirmed)) throw error;
            // Nobody can tell whether it ever opened. The user decided not to wait for that.
            if (agent.unconfirmed) ports.hosted(request.project)?.coordinator.close(agent.id,"unknown");
        }
        registry?.remove(request.id);
    }
    /** Keeps other ccc commands from stopping the container under a web shell. An agent is a ccc command: it claims the
     *  container itself and replaces none. A second claim would look like another session to it when it ends. */
    async function protect(session: OwnerReplies["start"]) {
        if (session.refs.environment !== "docker" || session.refs.runtime !== "shell" || session.state !== "running") return;
        const {profile} = session.refs;
        try { await (ports.claim ?? protectShell)(session.cwd,profile === "default" ? undefined : profile,session.pid,session.id); }
        catch { throw new ServerError("not-protected","The session runs, but another ccc command could stop its container. Try again to protect it.",{session:session.id}); }
    }
    /** The conversation of an ended session, or of any session to copy. Other choices than it had would open it elsewhere, or not at all. */
    async function conversation(request: StartSession, checkout: string, profile: string, hold: Hold) {
        const {project,forkOf} = request, all = await terminals(project), earlier = all.find(s => s.id === (forkOf ?? request.resumeOf));
        if (!earlier) throw new ServerError("conversation-unknown","This session is no longer listed, so CCC cannot tell which conversation it had.");
        const {runtime,environment,cwdRef,folder} = earlier.refs;
        if (runtime !== request.runtime || environment !== request.environment || earlier.refs.profile !== profile || cwdRef !== checkout || folder !== request.folder)
            throw new ServerError("unsupported","A conversation continues only with the CLI, profile, environment and folder it had.");
        const known = conversationsOf(all), id = known.get(earlier.id), about = aboutOf(earlier.title);
        if ((forkOf || reports(runtime)) && id === undefined) throw new ServerError("conversation-unknown","The CLI of this session never reported a conversation.");
        // Nobody writes to the original, so it may be open.
        if (forkOf) return {id:id!,about};
        if (id !== undefined && isOpening(id,request.requestId)) throw stillOpen();
        if (all.some(s => (s.state === "running" || s.state === "unknown") && (s.id === earlier.id || (id !== undefined && known.get(s.id) === id))))
            throw stillOpen();
        if (id === undefined) {
            // The last conversation can be the one of any session that shares its files. Those are kept per profile and account, not per folder.
            const accountOf = (session: string) => ports.accounts?.()?.accountOf(session)?.account, own = accountOf(earlier.id), last = ["last",project,runtime,environment,profile].join(" ");
            if (isOpening(last,request.requestId)) throw lastOpen();
            if (all.some(({state,id:other,refs}) => (state === "running" || state === "unknown") && refs.runtime === runtime && refs.environment === environment && refs.profile === profile
                && (own === undefined || [own,undefined].includes(accountOf(other))))) throw lastOpen();
            reserveConversation(hold,request.requestId,last);
        } else reserveConversation(hold,request.requestId,id);
        return {id:id ?? "",about};
    }
    async function open(request: StartSession) {
        const {project,checkout,cwd} = projects.resolve(request.project,request.checkout,request.folder);
        const others = [...new Set(request.checkouts ?? [])].filter(c => c !== checkout.id).map(c => projects.resolve(project.id,c));
        return Hold.during(async taking => {
            reserve(taking,project.id,[checkout,...others.map(o => o.checkout)].map(c => c.id),request.folder);
            taking.take({opened:session => ports.started?.(session)});
            return openIn(request,{project,checkout,cwd,others},taking);
        },ports.report);
    }
    type Resolved = ReturnType<Projects["resolve"]>;
    async function openIn(request: StartSession, place: Resolved & {others: Resolved[]}, hold: Hold) {
        const {project,checkout,cwd,others} = place;
        refuseArchived(project);
        const profile = sessionProfile(request);
        const {environment,runtime,parent,origin,requestId,resumeOf,forkOf,signIn} = request;
        const special = [resumeOf,forkOf,signIn].filter(Boolean).length;
        const possible = isProvider(runtime) && request.prompt === undefined && special === 1 && (!forkOf || forks(runtime));
        if (special && !possible)
            throw new ServerError("unsupported","This runtime cannot be opened this way.");
        if (signIn && (environment !== "docker" || request.account))
            throw new ServerError("unsupported","Sign in on this computer with the CLI itself. Select Docker for the login of a profile.");
        if (parent && !await knows(project.id,parent))
            throw new ServerError("invalid","The parent session is not in this project.");
        if (others.length && environment === "docker") throw new ServerError("unsupported",oneFolder);
        const refs = {checkouts:[checkout.id,...others.map(o => o.checkout.id)],cwdRef:checkout.id,...(request.folder ? {folder:request.folder} : {}),
            environment,profile,runtime,...(parent ? {parent} : {}),origin,...(forkOf ? {forkOf} : {})};
        let resumed: {id: string; about?: string} | undefined;
        const label = (title?: string) => named(request.title ?? resumed?.about,title ?? labels[runtime as keyof typeof labels] ?? "Extension");
        const start = (id: string, command: Command, title?: string) => openTerminal(owner,{project:project.id,client:request.client,id,requestId,
            size:{cols:request.cols,rows:request.rows},label:label(title),refs,command},hold,() => ports.names?.began(project.id,id,{origin,forkOf}));

        if (runtime.includes("/") || environment.includes("/")) {
            // Agents exchange messages over a link that only the built-in environments provide.
            if (isProvider(runtime) || environment === "docker" || !ports.extended)
                throw new ServerError("unsupported","This runtime cannot run in this environment.");
            if (others.length || request.prompt !== undefined) throw new ServerError("unsupported","This runtime takes one folder and no first input.");
            const id = randomUUID();
            const {command,title} = await ports.extended({session:id,project:project.id,checkout:checkout.id,path:cwd,environment,runtime},hold);
            return start(id,command,title);
        }
        if (!isProvider(runtime)) {
            if (request.prompt !== undefined) throw new ServerError("unsupported","A shell takes no first input.");
            if (environment === "local") {
                const command = localShell(cwd);
                return start(randomUUID(),{...command,env:withProfile(command.env,profile)});
            }
            const id = randomUUID(), named = profile === "default" ? undefined : profile;
            const env = terminalEnvironment(checkout.path);
            const container = (ports.container ?? preparedContainer)(checkout.path,cwd,named);
            await ports.accounts?.()?.freshen?.(profile);
            return start(id,{...dockerTerminal(container,id,env),cwd:checkout.path,mode:"pty"} as Command);
        }
        const {account,prompt,folder} = request;
        const prepared = await prepareAgent(ports,{provider:runtime,environment,profile,checkout,cwd,folder,others,parent,origin,forkOf,account,prompt});
        const host = await ports.host(project.id);
        // Refused before the coordinator knows it, so nothing is left in the lists.
        const earlier = forkOf ?? resumeOf;
        resumed = earlier === undefined ? undefined : await conversation(request,checkout.id,profile,hold);
        if (earlier && environment === "local") ports.accounts?.()?.checkComputer?.(earlier,runtime);
        const {id,key} = host.coordinator.open(runtime,parent,environment,requestId,placeOf(refs),{origin,...(forkOf ? {forkOf} : {})});
        // A rule or an issue has named it already.
        if (prompt && !request.title) ports.names?.given(project.id,id,prompt.text);
        else if (!request.title && !signIn && runtime !== "antigravity") ports.names?.expect(project.id,id,earlier,resumed?.about !== undefined);
        // The next server sees the end of a start that this one could not settle. Its key stays valid until then.
        // Callers that wait for room try again and again, so a refusal must leave nothing in the lists.
        const {registry} = host.coordinator;
        hold.take({
            unclear:() => registry.doubt(id),
            opened() {
                registry.confirm(id);
                host.watch(id);
            },
            never:() => host.coordinator.close(id,"never"),
            gone() {
                registry.over(id);
                host.coordinator.close(id,"unknown");
            },
        });
        const command = await prepared.begin({session:id,key,port:host.port,resume:resumed?.id,resumeOf,signIn},hold);
        if (inContainer(refs)) {
            const container = joinedContainer(command);
            try { checkContainer(request,container); }
            // Also after a refusal, so that the page no longer offers what is gone.
            finally { rememberContainer(id,refs,container); }
        }
        return start(id,command);
    }
    return {
        list,
        remove,
        reserve,
        hold,
        holdFolder,
        /** Whether a start that no list shows yet uses this folder. */
        isStarting,
        async rename(project: string, session: string, title: string) {
            if (!(await list(project)).sessions.some(s => s.id === session)) throw new ServerError("not-found","Refresh the session list.");
            ports.names?.rename(project,session,title);
        },
        /** Lists a session that an agent started like one of the user, or no longer. */
        async pin(project: string, session: string, pinned: boolean) {
            if (!(await list(project)).sessions.some(s => s.id === session)) throw new ServerError("not-found","Refresh the session list.");
            ports.names?.pin(project,session,pinned);
        },
        /** Safe to repeat with the same request ID, also after a server change. */
        async start(request: StartSession) {
            const {client:_client,cols:_cols,rows:_rows,title:_title,...choice} = request;
            const same = pending.get(JSON.stringify(choice));
            if (same) return same;
            const task = (async () => {
                const earlier = (await terminalsForStart(request.project)).find(s => s.requestId === request.requestId);
                if (!earlier) {
                    const session = await open(request);
                    await protect(session);
                    return session;
                }
                const r = earlier.refs;
                if (r.runtime !== request.runtime || r.environment !== request.environment || r.parent !== request.parent || r.profile !== sessionProfile(request) || r.folder !== request.folder
                    || (r.forkOf !== undefined && r.forkOf !== request.forkOf)
                    || (request.checkouts ?? []).some(c => !r.checkouts.includes(c))
                    || (request.checkout !== undefined && r.cwdRef !== request.checkout)
                    || (request.account !== undefined && ports.accounts?.()?.accountOf(earlier.id)?.account !== request.account)) throw new TerminalError("conflict","This request ID already started a different session.");
                await protect(earlier);
                return earlier;
            })().finally(() => pending.delete(JSON.stringify(choice)));
            pending.set(JSON.stringify(choice),task);
            return task;
        },
    };
}
export type Sessions = ReturnType<typeof createSessions>;
