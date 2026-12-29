import type { Coordinator } from "../../agent/adapters/server.js";
import { active, isProvider, type Beginning } from "../../agent/domain/session.js";
import type { Projects } from "../../project/application/projects.js";
import { ProjectError } from "../../project/domain/registry.js";
import { listSessions, type OwnerClient, type OwnerReplies } from "../../terminal/adapters/owner-client.js";
import { TerminalError, type LaterReferences } from "../../terminal/domain/session.js";
import { activityOf } from "../../agent/domain/shown.js";
import type { ClosedSessions, RestoredSessions } from "../adapters/closed.js";
import type { SessionNames } from "../adapters/names.js";
import { forks, reports, type Conversations } from "./conversations.js";
import { labelOf, labels } from "./session-title.js";

type Terminal = OwnerReplies["start"];
type Agent = ReturnType<Coordinator["registry"]["list"]>[number];
/** `ccc` commands that run in a folder, in whichever terminal. */
export type ElsewherePort = (root: string) => Promise<{session: string; pid: number; profile: string; tool?: string}[]>;
interface Ports {
    projects: Pick<Projects,"list">;
    elsewhere?: ElsewherePort;
    owner: OwnerClient;
    agentsOf(project: string): Coordinator["registry"] | undefined;
    /** What CCC itself asks the user for its sessions. */
    asksOf?(project: string): Pick<Coordinator["asks"],"since"> | undefined;
    conversations: Pick<Conversations,"of">;
    names?: SessionNames;
    closed?: Pick<ClosedSessions,"of">;
    restored?: Pick<RestoredSessions,"followed">;
    /** Hears of sessions that nobody holds any more. */
    lost?(project: string, sessions: string[]): void;
    report?(error: unknown): void;
}
const hasEnded = ({state}: Terminal) => state === "exited" || state === "lost";
const showsAgent = ({refs,mode}: Terminal) => isProvider(refs.runtime) && mode === "pty";

/** One list of the terminals that CCC opened and of the agents that run elsewhere. */
export function sessionList({projects,owner,agentsOf,asksOf,conversations,names,closed,restored,lost,report,elsewhere:commandsIn}: Ports) {
    /** What cannot be read must not hide the sessions. */
    function known<T>(read: () => Map<string,T> | undefined): Map<string,T> {
        try { return read() ?? new Map<string,T>(); }
        catch (error) { report?.(error); return new Map<string,T>(); }
    }
    /** The owner may give up an ended session at the next start, so its end is noted whenever it is seen. */
    async function terminals(project: string) {
        const all = await listSessions(owner,project), registry = agentsOf(project);
        for (const s of all) if (hasEnded(s)) registry?.over(s.id);
        const gone = all.filter(s => s.state === "lost").map(s => s.id);
        try { lost?.(project,gone); } catch (error) { report?.(error); }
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
    /** Agents without a terminal of CCC: opened in the user's own terminal, or a job whose output is no longer kept. */
    function agentsElsewhere(project: string, agents: Agent[], hosted: Terminal[]) {
        /** A terminal that CCC opened, whose end is known. */
        const isFinished = (a: Agent) => a.mode === "terminal" && agentsOf(project)?.place(a.id)?.checkouts !== undefined && (a.over || a.phase === "completed");
        return agents.filter(a => !a.removed && !hosted.some(s => s.id === a.id) && !isFinished(a));
    }
    const checkoutsOf = (project: string) => projects.list(true).find(p => p.id === project)?.checkouts ?? [];
    /** Before the terminals are read: a session that starts meanwhile would look like one of another terminal. */
    async function commands(project: string) {
        const folders = checkoutsOf(project).filter(c => c.state === "ready");
        if (!commandsIn) return [];
        try { return (await Promise.all(folders.map(async ({id,path}) => (await commandsIn(path)).map(command => ({...command,checkout:id}))))).flat(); }
        catch (error) { report?.(error); return []; }
    }
    function stateOf(a: Agent) {
        // Nobody confirmed yet that its terminal opened.
        if (a.unconfirmed) return "unknown" as const;
        if (active(a)) return "running" as const;
        return a.phase === "unknown" && !a.over ? "unknown" as const : "exited" as const;
    }
    /** Whether the user can continue or copy the conversation of a terminal. */
    function offers(hosted: Terminal[]) {
        const ofAgents = hosted.filter(showsAgent), known = ofAgents.length ? conversations.of(ofAgents) : new Map<string,string>();
        const ended = ofAgents.filter(hasEnded);
        const resumable = new Set(ended.filter(s => !reports(s.refs.runtime) || known.has(s.id)).map(s => s.id));
        /** The newest session of each conversation. */
        const newest = new Map<string,Terminal>();
        for (const s of ofAgents) {
            const conversation = known.get(s.id), other = conversation === undefined ? undefined : newest.get(conversation);
            if (conversation !== undefined && (!other || other.createdAt < s.createdAt)) newest.set(conversation,s);
        }
        return (s: Terminal, origin?: Beginning["origin"]) => {
            const later = hasEnded(s) && known.has(s.id) ? newest.get(known.get(s.id)!)! : s;
            const resume = {...(resumable.has(s.id) ? {resumable:true as const} : {}),...(later.id !== s.id ? {goesOnIn:later.id} : {})};
            // An agent's own session is not theirs to copy.
            if (!showsAgent(s) || origin === "agent") return resume;
            return {...resume,fork:!forks(s.refs.runtime) ? "unsupported" as const : known.has(s.id) ? "ready" as const : "unknown" as const};
        };
    }

    async function list(project: string) {
        if (!projects.list(true).some(p => p.id === project)) throw new ProjectError("unknown-project","Select a registered project.");
        const claimed = await commands(project), hosted = await terminals(project), agents = agentsOf(project)?.list() ?? [];
        const elsewhere = agentsElsewhere(project,agents,hosted), about = new Map(agents.map(a => [a.id,a])), offered = offers(hosted);
        const isKnown = (c: typeof claimed[number]) => about.has(c.session) || hosted.some(s => s.id === c.session || s.pid === c.pid);
        const outside = claimed.filter(c => !isKnown(c));
        // An earlier server may know sessions that this one does not see, so nothing is forgotten then.
        // Nor does anybody see the commands in a folder whose drive does not answer.
        const listed = agentsOf(project) && !checkoutsOf(project).some(c => c.state === "away") && new Set([...[...hosted,...elsewhere].map(s => s.id),...outside.map(c => c.session)]);
        const given = names?.read(project,listed || undefined) ?? new Map<string,string>(), pinned = names?.pinned(project) ?? new Set<string>(), owned = names?.owned(project) ?? new Set<string>();
        const shut = known(() => closed?.of(project,listed || undefined)), next = known(() => restored?.followed(project));
        const before = new Map([...next].map(([earlier,id]) => [id,earlier]));
        /** The session that goes on with one that the user knew. */
        const now = (id?: string) => id === undefined ? undefined : next.get(id) ?? id;
        const beginnings = names?.beginnings(project) ?? new Map<string,LaterReferences>();

        /** The owner's title ends with tool and number, which is all it says unless the session was started with a name. */
        function wording(id: string, title: string, live: boolean) {
            const asked = live ? asksOf?.(project)?.since(id) : undefined, activity = asked !== undefined ? {state:"waiting" as const,since:asked} : live ? about.get(id)?.activity : undefined;
            const isUnnamed = !owned.has(id) && !title.includes(" · ");
            return {title:given.get(id) ?? title,label:title.split(" · ").at(-1)!,...(isUnnamed ? {unnamed:true as const} : {}),...(activity ? {activity} : {})};
        }
        /** Who asked, what it is a copy of, and the helpers inside its CLI. */
        function relations(id: string, refs?: Terminal["refs"]) {
            const agent = about.get(id), kept = beginnings.get(id);
            const origin = refs?.origin ?? agent?.origin ?? kept?.origin, forkOf = now(refs?.forkOf ?? agent?.forkOf ?? kept?.forkOf);
            return {
                ...(origin ? {origin} : {}),
                ...(forkOf ? {forkOf} : {}),
                ...(pinned.has(id) ? {pinned:true as const} : {}),
                ...(agent?.subagents?.length ? {subagents:agent.subagents} : {}),
            };
        }
        // A task in a terminal has a result as well, once that is closed.
        const link = ({phase,mode,assigned,reads,peers,queued,lost = 0}: Agent) => ({phase,...(reads ? {reads:true as const} : {}),job:mode === "job" || assigned === true && phase !== "open",peers,queued,lost});

        const shown = hosted.map(s => {
            const agent = about.get(s.id), related = relations(s.id,s.refs), {program,...terminal} = s;
            const worded = wording(s.id,s.title,s.state === "running");
            return {
                ...terminal,
                refs:{
                    ...s.refs,
                    startFolder:s.refs.startFolder ?? beginnings.get(s.id)?.startFolder,
                    otherFolders:s.refs.otherFolders ?? beginnings.get(s.id)?.otherFolders,
                },
                ...worded,
                // The hooks of a CLI know more than what its program shows.
                ...(program && !worded.activity ? {activity:{state:activityOf[program.state],since:program.since}} : {}),
                ...(shut.has(s.id) ? {closed:shut.get(s.id)!} : {}),
                ...(before.has(s.id) ? {restored:before.get(s.id)!} : {}),
                source:"ccc" as const,
                // What it asked for goes along with its conversation.
                parent:now(agent?.parent ?? s.refs.parent),
                ...related,
                ...offered(s,related.origin),
                ...(agent ? {agent:link(agent)} : {}),
            };
        });
        /** Without a folder it is not known where it works. */
        function placed({id,provider:runtime,parent}: Agent): {runtime: string; parent?: string} | Terminal["refs"] {
            const {checkout,checkouts = [],folder,profile = "default",environment = "docker"} = agentsOf(project)?.place(id) ?? {};
            if (checkout === undefined) return {runtime,parent};
            return {runtime,parent,environment,profile,cwdRef:checkout,checkouts:[...new Set([checkout,...checkouts])],folder,startFolder:undefined,otherFolders:undefined};
        }
        const others = elsewhere.map(a => ({
            id:a.id,
            project,
            source:"external" as const,
            ...wording(a.id,labels[a.provider],true),
            refs:placed(a),
            parent:now(a.parent),
            ...relations(a.id),
            state:stateOf(a),
            agent:link(a),
        }));
        /** Their screen is in that terminal, so the page only says that they are there. */
        const typed = outside.map(({session:id,tool,profile,checkout}) => {
            const runtime = tool === "agy" ? "antigravity" : tool !== undefined && Object.hasOwn(labels,tool) ? tool : "shell";
            return {
                id,
                project,
                source:"external" as const,
                ...wording(id,runtime === tool || tool === "agy" ? labelOf(runtime) : "ccc",false),
                refs:{runtime,environment:"docker",profile,cwdRef:checkout,checkouts:[checkout],startFolder:undefined,otherFolders:undefined},
                state:"running" as const,
                parent:undefined,
                forkOf:undefined,
                agent:undefined,
            };
        });
        return {sessions:[...shown,...others,...typed]};
    }
    return {list,terminals,terminalsForStart};
}
