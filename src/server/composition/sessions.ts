import { randomUUID } from "node:crypto";
import type { Prompt } from "../../agent/adapters/native.js";
import type { Coordinator } from "../../agent/adapters/server.js";
import { active, isProvider, type Provider } from "../../agent/domain/session.js";
import { dockerTerminal } from "../../execution/adapters/docker-terminal.js";
import type { Projects } from "../../project/application/projects.js";
import { callAboutListed, openTerminal, removeSession, type OwnerClient, type OwnerReplies } from "../../terminal/adapters/owner-client.js";
import type { OwnerRequests } from "../../terminal/adapters/protocol.js";
import { localShell, terminalEnvironment } from "../../terminal/adapters/shell.js";
import { Hold } from "../../terminal/application/hold.js";
import type { Origin } from "../../terminal/domain/index.js";
import { maxRunning, nobody, TerminalError } from "../../terminal/domain/session.js";
import type { Command } from "../../terminal/ports/host.js";
import { preparedContainer } from "../adapters/containers.js";
import { protectShell } from "../adapters/environments.js";
import { ServerError } from "../adapters/errors.js";
import type { ClosedSessions, LaterArchives, RestoredSessions } from "../adapters/closed.js";
import type { SessionNames } from "../adapters/names.js";
import type { TypedSession } from "../adapters/state.js";
import type { AccountService, PluginService } from "../presentation/services.js";
import { agentProfile, isTool, oneFolder, prepareAgent, profileId, toolCommand, withProfile, type FindContainer, type ToolRuntime } from "./agent-start.js";
import { typedCommand, typedReferences } from "./typed-session.js";
import { conversations, forks, type Resumed } from "./conversations.js";
import { folderHolds } from "./folder-holds.js";
import { talkRuntimes, type TalkRuntime } from "../../agent/domain/index.js";
import type { Kept, PastTalks, TalkPlace } from "./past-talks.js";
import { sessionList, type ElsewherePort } from "./session-list.js";
import { placeOf, referencesOf, refuseArchived, resolveFolders } from "./session-place.js";
import { labelOf, named } from "./session-title.js";

export interface StartSession {
    project: string;
    checkout?: string;
    folder?: string;
    /** Further folders of the project that this session works in. It starts in `checkout`. */
    checkouts?: string[];
    /** A name with a slash belongs to a plugin. */
    environment: "local" | "docker" | `${string}/${string}`;
    runtime: "shell" | TalkRuntime | `${string}/${string}`;
    profile?: string;
    /** A connected account. Without it the profile chooses. */
    account?: string;
    /** Continues exactly the conversation of this ended session in a new one, with the account it had. */
    resumeOf?: string;
    /** Takes the place of this ended session, which never had a conversation: whoever knows the earlier one is led to the new one. */
    insteadOf?: string;
    /** Continues a conversation that a CLI kept here, by its ID. No session of CCC has to know it. */
    conversation?: string;
    /** Opens a copy of `conversation`, so it may be open elsewhere. */
    copy?: boolean;
    /** Opens a copy of the conversation of this session, which goes on unchanged, with the account it had. */
    forkOf?: string;
    /** Opens the CLI with the login of the profile itself, so the user can sign in there. */
    signIn?: boolean;
    parent?: string;
    /** Who asked. Every caller says it for itself, never for the request it passes on. */
    origin: Origin;
    /** The window that types into it. Without one, the first window that shows it may. */
    client?: string;
    cols: number;
    rows: number;
    requestId: string;
    /** First input of an agent, as one argument of its process. Set by features of this server, never by the page. Neither stored nor logged. */
    prompt?: Prompt;
    /** What the main agent is told. `linked`: CCC can wake the CLI for a message. Both set by features of this server, never by the page. */
    main?: string;
    linked?: boolean;
    /** What the session is about, shown before the name of its runtime. Set by features of this server, never by the page. May be text of an outside service. */
    title?: string;
}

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
    /** Command of a runtime or environment that a plugin adds, and the name of that runtime. */
    extended?(request: {session: string; project: string; checkout: string; path: string; environment: string; runtime: string},
        hold: Hold): Promise<{command: Command; title?: string}>;
    /** Read when a session starts, because features are created later. */
    accounts?(): AccountService | undefined;
    /** Conversations from before. */
    past?: PastTalks;
    /** `ccc` commands that run in other terminals. */
    elsewhere?: ElsewherePort;
    plugins?(): PluginService | undefined;
    /** The name that CCC keeps for a conversation. Its tool knows only the first words. */
    nameOf?(project: string, conversation: string): string | undefined;
    names?: SessionNames;
    closed?: ClosedSessions;
    /** Ends a session that the user has closed and that still runs unseen. False: there is none. */
    makeRoom?(project: string, mode: "pty" | "pipe"): Promise<boolean>;
    later?: LaterArchives;
    restored?: RestoredSessions;
    /** Hears of sessions that nobody holds any more. */
    lost?(project: string, sessions: string[]): void;
    /** Folders that Git still deletes, also for a server that has ended. */
    foldersBeingRemoved?(): string[];
    /** Its own CLI archived the conversation of an ended session, or brought it back, and the list says so now. */
    archived?(project: string, session: string): void;
    /** A terminal was started here. Reports its end later. `resumeOf`: the session whose conversation goes on in it. */
    started?(session: OwnerReplies["start"], resumeOf?: string): void;
    report?(error: unknown): void;
}

const sessionProfile = ({profile,environment,runtime}: StartSession) => isProvider(runtime) || isTool(runtime) ? agentProfile(profile,environment) : profileId(profile);
const placeOfTalk = (runtime: TalkRuntime, environment: string, profile: string): TalkPlace =>
    ({runtime,environment:environment === "docker" ? "docker" : "local",profile:environment === "docker" ? profile : "default"});
const isContributed = (name: string) => name.includes("/");

/** A start whose choices fit together. */
interface Start extends ReturnType<typeof resolveFolders> {
    request: StartSession;
    profile: string;
    refs: OwnerReplies["start"]["refs"];
    hold: Hold;
}

export function createSessions(ports: SessionPorts) {
    const {projects,owner,names} = ports;
    const agentsOf = (project: string) => ports.hosted(project)?.coordinator.registry;
    const pending = new Map<string,Promise<OwnerReplies["start"]>>(), deciding = new Map<string,number>();
    const folders = folderHolds(projects,ports.foldersBeingRemoved), talks = conversations(ports);
    const {list,terminals,terminalsForStart} = sessionList({projects,owner,agentsOf,asksOf:project => ports.hosted(project)?.coordinator.asks,conversations:talks,elsewhere:ports.elsewhere,names,closed:ports.closed,restored:ports.restored,lost:ports.lost,report:ports.report});

    async function checkListed(project: string, session: string) {
        if (!(await list(project)).sessions.some(s => s.id === session)) throw new ServerError("not-found","Refresh the session list.");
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
        ports.hosted(request.project)?.coordinator.said.forget(request.id);
    }
    /** Keeps other ccc commands from stopping the container under a web shell. An agent is a ccc command: it claims the
     *  container itself and replaces none. A second claim would look like another session to it when it ends. */
    async function protect(session: OwnerReplies["start"]) {
        if (session.refs.environment !== "docker" || session.refs.runtime !== "shell" || session.state !== "running") return;
        const {profile} = session.refs;
        try { await (ports.claim ?? protectShell)(session.cwd,profile === "default" ? undefined : profile,session.pid,session.id); }
        catch { throw new ServerError("not-protected","The session runs, but another ccc command could stop its container. Try again to protect it.",{session:session.id}); }
    }

    /** Refuses choices that do not fit together. */
    async function check(request: StartSession, project: string, others: number) {
        const {runtime,environment,parent,resumeOf,forkOf,signIn,conversation,copy} = request;
        const special = [resumeOf,forkOf,signIn,conversation].filter(Boolean).length;
        // Work of a feature may go on in the conversation of its earlier work, and any earlier one with the next words of the user.
        const says = request.prompt === undefined || resumeOf !== undefined && request.prompt.reports === true || !forkOf && !signIn && request.prompt.mode === "terminal";
        const possible = special === 1 && says && (isProvider(runtime) ? !forkOf || forks(runtime) : isTool(runtime) && !!conversation);
        if (special && !possible || copy && !(conversation && forks(runtime)))
            throw new ServerError("unsupported","This runtime cannot be opened this way.");
        if (isTool(runtime) && !conversation) throw new ServerError("unsupported","This runtime opens only with a conversation from before.");
        if (signIn && (environment !== "docker" || request.account))
            throw new ServerError("unsupported","Sign in on this computer with the CLI itself. Select Docker for the login of a profile.");
        if (parent && !await knows(project,parent))
            throw new ServerError("invalid","The parent session is not in this project.");
        if (others && environment === "docker") throw new ServerError("unsupported",oneFolder);
    }
    /** The only way from here to the terminal owner. `about`: what the title of an earlier session said. */
    function openIn({request,project,refs,hold}: Start, id: string, command: Command, runtime = labelOf(request.runtime), about?: string) {
        const {client,requestId,cols,rows,title} = request;
        return openTerminal(owner,{project:project.id,client:client ?? nobody,id,requestId,size:{cols,rows},label:named(title ?? about,runtime),refs,command},
            hold,left => names?.began(project.id,id,left));
    }
    /** A runtime or an environment of a plugin. */
    async function openContributed(start: Start) {
        const {request:{runtime,environment,prompt},project,checkout,cwd,others,hold} = start;
        // Agents exchange messages over a link that only the built-in environments provide.
        if (isProvider(runtime) || environment === "docker" || !ports.extended)
            throw new ServerError("unsupported","This runtime cannot run in this environment.");
        if (others.length || prompt !== undefined) throw new ServerError("unsupported","This runtime takes one folder and no first input.");
        const id = randomUUID();
        const {command,title} = await ports.extended({session:id,project:project.id,checkout:checkout.id,path:cwd,environment,runtime},hold);
        return openIn(start,id,command,title);
    }
    async function openShell(start: Start) {
        const {request:{environment,prompt},checkout,cwd,profile} = start, id = randomUUID();
        if (prompt !== undefined) throw new ServerError("unsupported","A shell takes no first input.");
        if (environment === "local") {
            const command = localShell(cwd);
            return openIn(start,id,{...command,env:withProfile(command.env,profile)});
        }
        const env = terminalEnvironment(checkout.path);
        const container = await (ports.container ?? preparedContainer)(checkout.path,cwd,profile === "default" ? undefined : profile);
        return openIn(start,id,{...dockerTerminal(container,id,env),cwd:checkout.path,mode:"pty"} as Command);
    }
    async function openAgent(start: Start, runtime: Provider) {
        const {request,project,checkout,cwd,startFolder,folder,others,profile,hold} = start;
        const {environment,parent,origin,account,prompt,resumeOf,forkOf,signIn,main,linked} = request;
        const prepared = await prepareAgent(ports,{project:project.id,provider:runtime,environment,profile,checkout,cwd,startFolder,folder,others,
            parent,origin,forkOf,account,prompt,main,linked});
        const host = await ports.host(project.id);
        // Refused before the coordinator knows it, so nothing is left in the lists.
        const earlier = forkOf ?? resumeOf;
        const resumed = request.conversation !== undefined ? await openPast(start,runtime,request.conversation)
            : earlier === undefined ? undefined : talks.take(request,checkout.id,profile,await terminals(project.id),hold);
        if (earlier && environment === "local") ports.accounts?.()?.checkComputer?.(earlier,runtime);
        if (resumed?.id && !request.copy) await ports.past?.wake(placeOfTalk(runtime,environment,profile),resumed.id);
        const {id,key} = register(start,host,runtime);
        nameAgent(start,id,resumed);
        // What did not arrive stands in the session that goes on. The one before it may have left the list.
        const earlierSaid = resumeOf ?? request.insteadOf;
        if (earlierSaid) hold.take({opened:() => host.coordinator.said.carry(earlierSaid,id)});
        else if (request.conversation !== undefined && !request.copy) hold.take({opened() {
            const {said} = host.coordinator, all = said.left().map(l => ({id:l.session})), known = talks.of(all);
            for (const from of all) if (known.get(from.id) === request.conversation) said.carry(from.id,id);
        }});
        const before = !resumed || forkOf || request.copy ? [] : [...new Set([...resumeOf ? [resumeOf] : [],...resumed.id === undefined ? [] : sessionsOf(resumed.id,await terminals(project.id))])];
        hold.take({opened:() => { for (const from of before) host.coordinator.registry.carry(from,id); }});
        const command = await prepared.begin({session:id,key,port:host.port,resume:resumed?.id,resumeOf,signIn,copy:request.copy},hold);
        return openIn(start,id,command,labelOf(runtime),resumed?.about);
    }
    /** The sessions that showed this conversation so far. */
    const sessionsOf = (conversation: string, all: OwnerReplies["start"][]) => { const known = talks.of(all); return all.filter(s => known.get(s.id) === conversation).map(s => s.id); };
    /** A conversation that its CLI kept. The page names it, and the files tell whether it belongs here. */
    async function openPast({request:{environment,requestId,copy},project,checkout,folder,profile,hold}: Start, runtime: TalkRuntime, id: string): Promise<Resumed> {
        const found = folder !== undefined || environment !== "local" && environment !== "docker" ? undefined
            : await ports.past?.find(project.id,{runtime,environment,profile,checkout:checkout.id},id);
        if (!found) throw new ServerError("conversation-gone","The CLI no longer keeps this conversation for this folder.");
        if (found.app) throw new ServerError("unsupported","Only the app of this conversation opens it.");
        if (found.unopenable) throw new ServerError("unsupported","The CLI in the container no longer has this conversation.");
        const about = ports.nameOf?.(project.id,id) ?? found.title;
        // Nobody writes to the original then.
        if (copy) return {id,about};
        // Its CLI says so itself. Two of them would write to one file.
        if (found.open) throw new ServerError("conversation-open","This conversation is open in another program.");
        talks.keep(id,await terminals(project.id),requestId,hold);
        return {id,about};
    }
    /** A CLI without a place in the coordinator. It is a terminal like any other, and CCC knows which conversation it shows. */
    async function openTool(start: Start, runtime: ToolRuntime) {
        const {request:{environment,conversation,account,parent},project,checkout,cwd,profile,others} = start;
        if (environment !== "local" && environment !== "docker" || account || parent || others.length)
            throw new ServerError("unsupported","This runtime takes one folder, and no account or parent.");
        const found = await openPast(start,runtime,conversation!), id = randomUUID();
        const command = await toolCommand(ports,runtime,found.id,{environment,profile,root:checkout.path,cwd});
        await ports.past?.wake(placeOfTalk(runtime,environment,profile),found.id);
        start.hold.take({opened:() => ports.accounts?.()?.conversation?.(id,found.id,{runtime,...(environment === "docker" ? {profile} : {})})});
        if (found.about) names?.expect(project.id,id,undefined,true);
        return openIn(start,id,command,labelOf(runtime),found.about);
    }
    /** From here on the coordinator lists it. Callers that wait for room try again and again, so a refusal must leave nothing there. */
    function register({request,refs,hold}: Start, {coordinator,watch}: HostedProject, runtime: Provider) {
        const {parent,environment,requestId,origin,forkOf,prompt} = request, {registry} = coordinator;
        const opened = coordinator.open(runtime,parent,environment,requestId,placeOf(refs),{origin,...(prompt && origin !== "user" ? {given:true} : {}),...(prompt && prompt.mode !== "job" ? {starting:true} : {}),...(forkOf ? {forkOf} : {})}), {id} = opened;
        hold.take({
            // The next server sees the end of a start that this one could not settle. Its key stays valid until then.
            unclear:() => registry.doubt(id),
            opened() {
                registry.confirm(id);
                watch(id);
            },
            never:() => coordinator.close(id,"never"),
            gone() {
                registry.over(id);
                coordinator.close(id,"unknown");
            },
        });
        return opened;
    }
    function nameAgent({request,project}: Start, id: string, resumed?: Resumed) {
        const {title,prompt,signIn,resumeOf,forkOf} = request;
        // A rule or an issue has named it already.
        if (title) return;
        // An earlier conversation has its name already.
        if (prompt && !resumed) names?.given(project.id,id,prompt.text);
        else if (!signIn) names?.expect(project.id,id,forkOf ?? resumeOf,resumed?.about !== undefined);
    }
    /** Like a session that was opened again after a restart. */
    function takePlace(hold: Hold, project: string, earlier: string) {
        hold.take({opened({id}) {
            ports.restored?.replaced(project,earlier,id,Date.now());
            if (names?.pinned(project).has(earlier)) names.pin(project,id,true);
        }});
    }
    async function open(request: StartSession) {
        const place = resolveFolders(projects,request.project,request), {project,others} = place;
        return Hold.during(async hold => {
            folders.reserve(hold,project.id,place);
            hold.take({opened:session => ports.started?.(session,request.resumeOf ?? request.insteadOf)});
            if (request.insteadOf) takePlace(hold,project.id,request.insteadOf);
            refuseArchived(project);
            const profile = sessionProfile(request);
            await check(request,project.id,others.length);
            const {runtime,environment} = request, start = {...place,request,profile,hold,refs:referencesOf(place,{...request,profile})};
            if (isContributed(runtime) || isContributed(environment)) return openContributed(start);
            if (isTool(runtime)) return openTool(start,runtime);
            return isProvider(runtime) ? openAgent(start,runtime) : openShell(start);
        },ports.report);
    }

    /** `ccc` in a terminal finds or creates its container and its account itself, as it does without a server. */
    async function openTyped(typed: TypedSession, project: string, checkout: string) {
        const place = resolveFolders(projects,project,{checkout}), {profile,client,cols,rows,requestId} = typed, runtime = typed.runtime as StartSession["runtime"];
        return Hold.during(async hold => {
            folders.reserve(hold,project,place);
            hold.take({opened:session => ports.started?.(session)});
            const start: Start = {...place,profile,hold,refs:typedReferences(place,typed),request:{project,environment:"docker",runtime,origin:"user",client,cols,rows,requestId}};
            // An earlier CCC may still serve this folder. Its agents then get no messages, but the session opens.
            const host = isProvider(runtime) ? await ports.host(project).catch(ports.report) : undefined;
            if (!isProvider(runtime) || !host) return openIn(start,randomUUID(),typedCommand(typed,place.cwd));
            const {id,key} = register(start,host,runtime);
            nameAgent(start,id);
            return openIn(start,id,typedCommand(typed,place.cwd,{key,port:host.port}));
        },ports.report);
    }

    /** Refuses a request whose ID opened a session with other choices. */
    function checkRepeated(request: StartSession, {id,refs}: OwnerReplies["start"]) {
        const isSame = refs.runtime === request.runtime && refs.environment === request.environment && refs.parent === request.parent
            && refs.profile === sessionProfile(request) && refs.folder === request.folder
            // An owner of an earlier version does not keep it.
            && (refs.forkOf === undefined || refs.forkOf === request.forkOf)
            && (request.checkouts ?? []).every(c => refs.checkouts.includes(c))
            && (request.checkout === undefined || refs.cwdRef === request.checkout)
            && (request.account === undefined || ports.accounts?.()?.accountOf(id)?.account === request.account);
        if (!isSame) throw new TerminalError("conflict","This request ID already started a different session.");
    }
    /** What fills the project, so that the user knows what to end: how many run, and the names of those that wait for words, the longest first.
     *  Nothing if it is all projects together that are full. */
    async function crowd(project: string, mode: "pty" | "pipe") {
        const running = (await list(project)).sessions.flatMap(s => s.source === "ccc" && s.mode === mode && s.state === "running" ? [s] : []);
        if (running.length < maxRunning) return undefined;
        const resting = running.flatMap(s => s.activity && ["idle","ready"].includes(s.activity.state) ? [{title:s.title,since:s.activity.since}] : []);
        return {running:running.length,resting:resting.sort((a,b) => a.since - b.since).slice(0,3).map(s => s.title)};
    }
    /** The place of a closed session is free for the user, although its program goes on for a moment. */
    async function withRoom<T>(project: string, mode: "pty" | "pipe", opens: () => Promise<T>): Promise<T> {
        for (;;) try { return await opens(); }
            catch (error) {
                if (!(error instanceof TerminalError) || error.code !== "limit") throw error;
                if (!await ports.makeRoom?.(project,mode)) throw new TerminalError("limit",error.message,error.incident,await crowd(project,mode).catch(() => undefined));
            }
    }
    async function openOnce(request: StartSession) {
        const earlier = (await terminalsForStart(request.project)).find(s => s.requestId === request.requestId);
        if (earlier) checkRepeated(request,earlier);
        const session = earlier ?? await open(request);
        await protect(session);
        return session;
    }
    /** Those of the listed sessions are continued there. */
    async function past(project: string) {
        if (!ports.past) return {talks:[],incomplete:false};
        const all = await ports.past.everywhere();
        await follow(project,all.kept);
        const {sessions} = await list(project);
        return ports.past.list(project,all,new Set(talks.of(sessions).values()));
    }
    type Shown = Awaited<ReturnType<typeof list>>["sessions"][number];
    const hasEnded = (s: Shown) => s.state === "exited" || s.state === "lost";
    /** Ended sessions of CCC and the conversations they had. One that goes on in another session is left out. */
    function endedTalks(sessions: Shown[]) {
        const known = talks.of(sessions), busy = new Set(sessions.filter(s => !hasEnded(s)).map(s => known.get(s.id)));
        return sessions.flatMap(s => {
            const id = known.get(s.id), runtime = s.refs.runtime;
            if (s.source !== "ccc" || !hasEnded(s) || id === undefined || busy.has(id) || !(talkRuntimes as readonly string[]).includes(runtime)) return [];
            return [{session:s,id,place:placeOfTalk(runtime as TalkRuntime,s.refs.environment,s.refs.profile)}];
        });
    }
    /** What the user did in a CLI itself shows here too. */
    async function follow(project: string, kept: Kept[]) {
        try {
            const byId = new Map(kept.map(k => [k.talk.runtime + " " + k.talk.id,k]));
            // Several sessions can have shown one conversation, one after the other. All of them follow.
            const news = new Map<string,ReturnType<PastTalks["news"]>>(), untold = new Set<string>();
            for (const {session:s,id,place} of endedTalks((await list(project)).sessions)) {
                const key = place.runtime + " " + id, found = byId.get(key);
                if (!found || found.talk.environment !== place.environment || found.talk.profile !== place.profile) continue;
                if (!news.has(key)) news.set(key,ports.past!.news(found));
                const completed = news.get(key)?.archived;
                if (completed === undefined || completed === s.completed) continue;
                // The user decides about it right now.
                if (deciding.has(s.id)) { untold.add(key); continue; }
                try { await callAboutListed(owner,"complete",{project,id:s.id,completed}); }
                catch (error) {
                    untold.add(key);
                    ports.report?.(error);
                    continue;
                }
                ports.archived?.(project,s.id);
            }
            for (const [key,told] of news) if (!untold.has(key)) told?.known();
        } catch (error) { ports.report?.(error); } // the conversations are listed all the same
    }
    /** Conversations of Antigravity that were there before a run of CCC began one whose name it tells only at its end. */
    let before: Set<string> | undefined;
    /** Adds the new ones to `shown` while such a run goes on: one of them is its own, and soon it says which. */
    function withhold(kept: readonly Kept[], sessions: readonly Shown[], shown: Set<string>) {
        const own = kept.filter(k => k.talk.runtime === "antigravity").map(k => k.talk.id), runs = sessions.filter(s => s.source === "ccc" && s.refs.runtime === "antigravity" && s.mode === "pipe" && !hasEnded(s));
        const named = talks.of(runs);
        if (!before || runs.every(s => named.has(s.id))) before = new Set(own);
        else for (const id of own) if (!before.has(id)) shown.add(id);
    }
    /** Those that no session shows, by folder. */
    async function pastFolders() {
        if (!ports.past) return {folders:[],unplaced:0,incomplete:false};
        const all = await ports.past.everywhere(), shown = new Set<string>(), every: Shown[] = [];
        for (const {id} of projects.list()) {
            await follow(id,all.kept);
            const {sessions} = await list(id);
            every.push(...sessions);
            for (const talk of talks.of(sessions).values()) shown.add(talk);
        }
        withhold(all.kept,every,shown);
        return ports.past.folders(all,shown);
    }
    /** The user archived a session, or took it back, or one that was archived has ended. Its CLI hears of the conversation.
     *  Undefined: there is none, or it is still in use. */
    async function archiveOf(project: string, session: string, completed: boolean): Promise<{inTool: boolean} | undefined> {
        const {later,past} = ports;
        if (!completed) later?.remove(session);
        const {sessions} = await list(project), found = endedTalks(sessions).find(t => t.session.id === session);
        if (completed && sessions.some(s => s.id === session && s.source === "ccc" && !hasEnded(s))) later?.add(project,session,Date.now());
        if (!found || !past) return undefined;
        try { return await past.setArchived(found.place,found.id,completed); }
        catch (error) {
            // Its session is back already. Without this the next look would archive it again.
            if (!completed && error instanceof ServerError && error.code === "archive-refused") past.showAnyway(found.place,found.id);
            throw error;
        } finally { if (completed) later?.remove(session); }
    }
    /** Sessions that were archived while they ran, and that ended while no server did. */
    async function archiveLeft() {
        for (const [session,{project}] of Object.entries(ports.later?.all() ?? {})) try {
            const found = projects.list(true).some(p => p.id === project) ? (await list(project)).sessions.find(s => s.id === session) : undefined;
            if (!found || found.source !== "ccc" || !found.completed) ports.later?.remove(session);
            else if (hasEnded(found)) await archiveOf(project,session,true);
        } catch (error) { ports.report?.(error); }
    }
    /** Between the choice of the user and the answer of the CLI nothing else changes whether a session is archived. */
    function decide(session: string) {
        deciding.set(session,(deciding.get(session) ?? 0) + 1);
        return () => {
            const left = deciding.get(session)! - 1;
            if (left) deciding.set(session,left);
            else deciding.delete(session);
        };
    }
    return {
        /** The user has closed it. What cannot be read hides nothing. */
        isClosed(project: string, session: string) {
            try { return ports.closed?.of(project).has(session) === true; }
            catch (error) { ports.report?.(error); return false; }
        },
        /** What the list shows instead of the owner's own title, by session. */
        names:(project: string) => names?.read(project) ?? new Map<string,string>(),
        archiveOf,
        archiveLeft,
        decide,
        archiveTalk:(place: TalkPlace, id: string, archived: boolean) => ports.past?.setArchived(place,id,archived),
        list,
        past,
        pastFolders,
        remove,
        ...folders,
        async rename(project: string, session: string, title: string) {
            await checkListed(project,session);
            names?.rename(project,session,title);
        },
        /** Lists a session that an agent started like one of the user, or no longer. */
        async pin(project: string, session: string, pinned: boolean) {
            await checkListed(project,session);
            names?.pin(project,session,pinned);
        },
        startTyped:(typed: TypedSession, project: string, checkout: string) => withRoom(project,"pty",() => openTyped(typed,project,checkout)),
        /** Safe to repeat with the same request ID, also after a server change. */
        async start(request: StartSession) {
            const {client:_client,cols:_cols,rows:_rows,title:_title,...choice} = request, same = JSON.stringify(choice);
            const task = pending.get(same) ?? withRoom(request.project,request.prompt?.mode === "job" ? "pipe" : "pty",() => openOnce(request)).finally(() => pending.delete(same));
            pending.set(same,task);
            return task;
        },
    };
}
export type Sessions = ReturnType<typeof createSessions>;
/** For a feature. It is no window: what it opens belongs to the first window that shows it. */
export const openedByServer = (sessions: Sessions): Sessions => ({...sessions,start:({client:_client,...request}) => sessions.start(request)});
