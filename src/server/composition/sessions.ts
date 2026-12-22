import { randomUUID } from "node:crypto";
import { runtimeFacts } from "../../agent/domain/index.js";
import { agentIdentity, containerAgent, hostUrl } from "../../agent/adapters/launch.js";
import { nativeArguments, type Prompt } from "../../agent/adapters/native.js";
import { maximumPrompt } from "../../agent/domain/message.js";
import { accountEnvironment, sessionPool } from "../../credentials/domain/session-account.js";
import type { Coordinator } from "../../agent/adapters/server.js";
import { isProvider, type Provider } from "../../agent/domain/session.js";
import { preparedContainerVariable } from "../../environment/domain/environment.js";
import { dockerTerminal } from "../../execution/adapters/docker-terminal.js";
import type { PreparedDocker } from "../../execution/adapters/docker.js";
import type { Projects } from "../../project/application/projects.js";
import { ProjectError } from "../../project/domain/registry.js";
import type { OwnerClient, OwnerReplies } from "../../terminal/adapters/owner-client.js";
import { localShell, terminalEnvironment } from "../../terminal/adapters/shell.js";
import { TerminalError } from "../../terminal/domain/session.js";
import { requireHelper } from "../../system/adapters/helpers.js";
import type { Command } from "../../terminal/ports/host.js";
import { executable, preparedContainer, protectShell } from "../adapters/environments.js";
import { ServerError } from "../adapters/errors.js";
import { settleStart } from "../adapters/jobs.js";
import type { AccountAssignment, AccountService } from "../presentation/services.js";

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
    /** Opens the CLI with the login of the profile itself, so the user can sign in there. */
    signIn?: boolean;
    parent?: string;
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
    container?: (root: string, cwd: string, profile?: string) => PreparedDocker;
    claim?: typeof protectShell;
    /** Command of a runtime or environment that an extension adds, and the name of that runtime. `failed` is called if no session came out of it. */
    extended?(request: {session: string; project: string; checkout: string; path: string; environment: string; runtime: string}): Promise<{command: Command; title?: string; failed(): void}>;
    /** Read when a session starts, because features are created later. */
    accounts?(): AccountService | undefined;
    /** A terminal was started here. Reports its end later. */
    started?(session: OwnerReplies["start"]): void;
}
export const labels = {shell:"Shell",claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
/** One short line, as the terminal owner accepts it. The owner adds a number. `otherwise`: the name without a title. */
export function named(title: string | undefined, runtime: string, otherwise = runtime) {
    const about = [...(title ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]+/g," ").trim()];
    return about.length ? (about.length > 50 ? about.slice(0,49).join("").trimEnd() + "…" : about.join("")) + " · " + runtime : otherwise;
}

export function profileId(value = process.env.CCC_PROFILE || "default") {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(value)) throw new ServerError("invalid","Select an existing profile.");
    return value;
}

/** An agent on this computer uses its own login, so the profile that the server was started with does not count there. */
export const agentProfile = (profile: string | undefined, environment: string) => profile === undefined && environment === "local" ? "default" : profileId(profile);
const sessionProfile = ({profile,environment,runtime}: StartSession) => isProvider(runtime) ? agentProfile(profile,environment) : profileId(profile);

/** What `ccc` in this session uses must be what the session says. */
function withProfile(env: Record<string,string>, profile: string) {
    const {CCC_PROFILE:_server, ...rest} = env;
    return profile === "default" ? rest : {...rest,CCC_PROFILE:profile};
}

/** Every session of a folder shares its container, and `ccc` in a terminal accepts no container with further mounts. */
const oneFolder = "Docker 세션은 연결한 폴더 하나만 쓸 수 있습니다. 이 컴퓨터에서 직접 실행하거나, 필요한 저장소가 바로 들어 있는 상위 폴더를 프로젝트에 연결하세요. 원본 저장소와 작업 사본이 섞인 상위 폴더는 쓸 수 없습니다.";

/** `ccc` would look for a container of the subfolder, which nobody can prepare. */
export function checkAgentFolder(root: string, cwd: string) {
    if (cwd !== root) throw new ServerError("unsupported","Docker 에이전트는 연결한 폴더에서만 시작합니다. 하위 폴더에서 시작하려면 그 폴더를 프로젝트에 연결하고 컨테이너를 준비하세요.");
}

/** A CLI that reports no conversation opens the last one of the account. */
function resumeArguments(provider: Provider, id: string) {
    if (!reports(provider)) return ["--continue"];
    return [provider === "claude" ? "--resume" : "resume",id];
}
const reports = (runtime: string) => isProvider(runtime) && runtimeFacts[runtime].reportsConversation;

/** Agents in Docker join a container that already runs, like shells. Starting one may replace it and lose its files, so the user does that explicitly. */
export function agentContainer(request: {provider: Provider; cwd: string; profile: string; account?: AccountAssignment}, find: SessionPorts["container"] = preparedContainer) {
    const {provider,cwd,profile,account} = request, named = profile === "default" ? undefined : profile;
    if (!account && !named && sessionPool(runtimeFacts[provider].tool,[],{...process.env,CCC_PROFILE:undefined})) return "routed";
    return find(cwd,cwd,named).containerId;
}
function checkPrompt(provider: Provider, {text,mode}: Prompt) {
    // Antigravity takes a first input only for work that ends with its answer.
    if (provider === "antigravity" && mode === "terminal" || !text.trim() || text.startsWith("-") || text.length > maximumPrompt || text.includes("\0"))
        throw new ServerError("unsupported","This CLI cannot start with this input.");
}

/** Turns the choice of environment and runtime into one command. The account was decided before. */
export function agentCommand(request: {environment: string; provider: Provider; cwd: string; profile: string; port: number; key: string; task?: string; prompt?: Prompt; resume?: string; folders?: string[]; entry: string; account?: AccountAssignment; container?: string}): Command {
    const {environment,provider,cwd,profile,port,key,task,prompt,resume,folders = [],entry,account,container} = request;
    if (prompt) checkPrompt(provider,prompt);
    const conversation = resume === undefined ? [] : resumeArguments(provider,resume);
    // A container sees only the folder it was created with.
    if (environment !== "local" && folders.length) throw new ServerError("unsupported",oneFolder);
    const env = terminalEnvironment(cwd);
    const mode = task === undefined && prompt?.mode !== "job" ? "pty" as const : "pipe" as const;
    if (environment === "local") {
        // A host CLI uses the host login. Silently ignoring a profile would use the wrong account.
        if (profile !== "default") throw new ServerError("unsupported","Agents on this computer use its own login. Select Docker for a CCC profile.");
        const url = hostUrl(port);
        const [name,...args] = nativeArguments(provider,url,task,prompt,folders);
        return {file:executable(name,env),args:[...args,...conversation],cwd,mode,env:{...env,...agentIdentity(key,url)}};
    }
    const command = containerAgent(entry,provider,port,key,task,prompt);
    const own = withProfile(env,profile);
    // A key of the host environment would silently replace the chosen account.
    return {...command,args:[...command.args,...conversation],cwd,mode,env:{...(account ? {...Object.fromEntries(accountEnvironment(Object.entries(own))),...account.env} : own),...command.env,...(container === undefined ? {} : {[preparedContainerVariable]:container})}};
}

export function createSessions(ports: SessionPorts) {
    const {projects,owner} = ports;
    const pending = new Map<string,Promise<OwnerReplies["start"]>>();

    async function terminals(project: string) {
        try { return (await owner.call("list",{project})).sessions; }
        catch (error) {
            if (!(error instanceof TerminalError) || error.code !== "owner-absent") throw error;
            return owner.leftovers(project).map(({cleanup:_cleanup,started:_started,...s}) => ({...s,exited:s.state !== "running"}));
        }
    }
    const conversationsOf = (all: {id: string}[]) => ports.accounts?.()?.conversationsOf?.(all.map(s => s.id)) ?? new Map<string,string>();
    /** Conversations that requests are opening now, and so in no list yet. */
    const opening = new Map<string,string>();
    async function list(project: string) {
        if (!projects.list(true).some(p => p.id === project)) throw new ProjectError("unknown-project","Select a registered project.");
        const hosted = await terminals(project);
        const agents = ports.hosted(project)?.coordinator.registry.list() ?? [];
        const links = new Map(agents.map(a => [a.id,{phase:a.phase,peers:a.peers,queued:a.queued,lost:a.lost ?? 0}]));
        const ended = hosted.filter(s => isProvider(s.refs.runtime) && s.mode === "pty" && (s.state === "exited" || s.state === "lost"));
        const known = ended.length ? conversationsOf(ended) : undefined;
        const resumable = new Set(ended.filter(s => !reports(s.refs.runtime) || known!.has(s.id)).map(s => s.id));
        return {sessions:[
            ...hosted.map(s => ({...s,...(resumable.has(s.id) ? {resumable:true as const} : {}),source:"ccc" as const,parent:s.refs.parent,...(links.has(s.id) ? {agent:links.get(s.id)} : {})})),
            // Opened in the user's own terminal, or a finished job whose output is no longer kept.
            ...agents.filter(a => !hosted.some(s => s.id === a.id)).map(a => ({id:a.id,project,source:"external" as const,title:labels[a.provider],
                refs:{runtime:a.provider,parent:a.parent},parent:a.parent,state:a.phase === "open" || a.phase === "running" ? "running" as const : a.phase === "unknown" ? "unknown" as const : "exited" as const,
                agent:links.get(a.id)})),
        ]};
    }
    /** Keeps other ccc commands from stopping the container under a web shell. An agent is a ccc command: it claims the
     *  container itself and replaces none. A second claim would look like another session to it when it ends. */
    async function protect(session: OwnerReplies["start"]) {
        if (session.refs.environment !== "docker" || session.refs.runtime !== "shell" || session.state !== "running") return;
        const {profile} = session.refs;
        try { await (ports.claim ?? protectShell)(session.cwd,profile === "default" ? undefined : profile,session.pid,session.id); }
        catch { throw new ServerError("not-protected","The session runs, but another ccc command could stop its container. Try again to protect it.",{session:session.id}); }
    }
    /** The conversation of an ended session. Other choices than it had would open it elsewhere, or not at all. */
    async function conversation(request: StartSession, checkout: string, profile: string) {
        const {project} = request, all = await terminals(project), earlier = all.find(s => s.id === request.resumeOf);
        if (!earlier) throw new ServerError("conversation-unknown","This session is no longer listed, so CCC cannot tell which conversation it had.");
        const {runtime,environment,cwdRef,folder} = earlier.refs;
        if (runtime !== request.runtime || environment !== request.environment || earlier.refs.profile !== profile || cwdRef !== checkout || folder !== request.folder)
            throw new ServerError("unsupported","A conversation continues only with the CLI, profile, environment and folder it had.");
        const known = conversationsOf(all), id = known.get(earlier.id);
        if (reports(runtime) && id === undefined) throw new ServerError("conversation-unknown","The CLI of this session never reported a conversation.");
        if ((id !== undefined && [...opening.values()].includes(id)) || all.some(s => (s.state === "running" || s.state === "unknown") && (s.id === earlier.id || (id !== undefined && known.get(s.id) === id))))
            throw new ServerError("conversation-open","This conversation is still open in a running session.");
        if (id === undefined) {
            // The last conversation can be the one of any session that shares its files. Those are kept per profile and account, not per folder.
            const accountOf = (session: string) => ports.accounts?.()?.accountOf(session)?.account, own = accountOf(earlier.id), last = ["last",project,runtime,environment,profile].join(" ");
            if ([...opening.values()].includes(last) || all.some(({state,id:other,refs}) => (state === "running" || state === "unknown") && refs.runtime === runtime && refs.environment === environment && refs.profile === profile
                && (own === undefined || [own,undefined].includes(accountOf(other))))) throw new ServerError("conversation-open","Another running session could have the last conversation open.");
            opening.set(request.requestId,last);
        } else opening.set(request.requestId,id);
        return id ?? "";
    }
    async function open(request: StartSession) {
        const {project,checkout,cwd} = projects.resolve(request.project,request.checkout,request.folder);
        if (project.archived) throw new ProjectError("archived","Restore the project before starting a session.");
        const profile = sessionProfile(request);
        const {environment,runtime,parent,client,requestId,resumeOf,signIn} = request;
        if ((resumeOf || signIn) && (!isProvider(runtime) || request.prompt !== undefined || (resumeOf && signIn))) throw new ServerError("unsupported","This runtime cannot be opened this way.");
        if (signIn && (environment !== "docker" || request.account)) throw new ServerError("unsupported","Sign in on this computer with the CLI itself. Select Docker for the login of a profile.");
        if (parent && !(await list(project.id)).sessions.some(s => s.id === parent)) throw new ServerError("invalid","The parent session is not in this project.");
        const others = [...new Set(request.checkouts ?? [])].filter(c => c !== checkout.id).map(c => projects.resolve(project.id,c));
        if (others.length && environment === "docker") throw new ServerError("unsupported",oneFolder);
        const refs = {checkouts:[checkout.id,...others.map(o => o.checkout.id)],cwdRef:checkout.id,...(request.folder ? {folder:request.folder} : {}),environment,profile,runtime,...(parent ? {parent} : {})};
        const start = (id: string, command: Command, title?: string) => owner.call("start",{project:project.id,client,id,requestId,
            size:{cols:request.cols,rows:request.rows},label:named(request.title,title ?? labels[runtime as keyof typeof labels] ?? "Extension"),refs,command},true);

        if (runtime.includes("/") || environment.includes("/")) {
            // Agents exchange messages over a link that only the built-in environments provide.
            if (isProvider(runtime) || environment === "docker" || !ports.extended) throw new ServerError("unsupported","This runtime cannot run in this environment.");
            if (others.length || request.prompt !== undefined) throw new ServerError("unsupported","This runtime takes one folder and no first input.");
            const id = randomUUID();
            const {command,title,failed} = await ports.extended({session:id,project:project.id,checkout:checkout.id,path:cwd,environment,runtime});
            try { return await start(id,command,title); }
            catch (error) { if (!(error instanceof TerminalError && error.code === "unconfirmed")) failed(); throw error; }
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
        if (request.account && environment === "local") throw new ServerError("unsupported","Agents on this computer use its own login. Select Docker to choose an account.");
        if (request.prompt) checkPrompt(runtime,request.prompt);
        if (environment === "docker") checkAgentFolder(checkout.path,cwd);
        // Agents in Docker are started by the installed `ccc` command.
        if (environment === "docker") await requireHelper("session");
        // Asked before anything is registered. `ccc` would pull an image, create a container or replace a stopped one, which is the user's decision.
        const prepared = environment === "docker" ? agentContainer({provider:runtime,cwd,profile},ports.container) : undefined;
        const host = await ports.host(project.id);
        // Refused before the coordinator knows it, so nothing is left in the lists.
        const resume = resumeOf === undefined ? undefined : await conversation(request,checkout.id,profile);
        if (resumeOf && environment === "local") ports.accounts?.()?.checkComputer?.(resumeOf,runtime);
        const {id,key} = host.coordinator.open(runtime,parent,environment,requestId,placeOf(refs));
        let account: AccountAssignment | undefined;
        try {
            if (environment === "docker") account = await ports.accounts?.()?.assign({session:id,profile,runtime,account:request.account,resumeOf,signIn});
            const container = prepared === "routed" && account ? agentContainer({provider:runtime,cwd,profile,account},ports.container) : prepared;
            // Until its CLI reports, the new session shows the conversation it was opened with.
            if (resume) ports.accounts?.()?.conversation?.(id,resume,{runtime,...(environment === "docker" ? {profile} : {})});
            const session = await start(id,agentCommand({environment,provider:runtime,cwd,profile,port:host.port,key,entry:ports.entry,account,container,folders:others.map(o => o.cwd),resume,prompt:request.prompt}));
            account?.started(session.pid);
            host.watch(id);
            return session;
        } catch (error) {
            // Without an answer the terminal may exist. Its key stays valid until its end is seen.
            if (error instanceof TerminalError && error.code === "unconfirmed") {
                host.watch(id);
                if (account) { const {started,failed} = account; void settleStart(owner,project.id,id,pid => pid === undefined ? failed() : started(pid)); }
            // Callers that wait for room try again and again, so a refusal must leave nothing in the lists.
            } else { host.coordinator.close(id,"never"); account?.failed(); }
            throw error;
        }
    }
    return {
        list,
        /** Safe to repeat with the same request ID, also after a server change. */
        async start(request: StartSession) {
            const {client:_client,cols:_cols,rows:_rows,title:_title,...choice} = request;
            const same = pending.get(JSON.stringify(choice));
            if (same) return same;
            const task = (async () => {
                const earlier = (await terminals(request.project)).find(s => s.requestId === request.requestId);
                if (!earlier) { const session = await open(request); ports.started?.(session); await protect(session); return session; }
                const r = earlier.refs;
                if (r.runtime !== request.runtime || r.environment !== request.environment || r.parent !== request.parent || r.profile !== sessionProfile(request) || r.folder !== request.folder
                    || (request.checkouts ?? []).some(c => !r.checkouts.includes(c))
                    || (request.checkout !== undefined && r.cwdRef !== request.checkout)
                    || (request.account !== undefined && ports.accounts?.()?.accountOf(earlier.id)?.account !== request.account)) throw new TerminalError("conflict","This request ID already started a different session.");
                await protect(earlier);
                return earlier;
            })().finally(() => { pending.delete(JSON.stringify(choice)); opening.delete(request.requestId); });
            pending.set(JSON.stringify(choice),task);
            return task;
        },
    };
}
export type Sessions = ReturnType<typeof createSessions>;
