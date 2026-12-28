import { noted } from "../../failure/adapters/incidents.js";
import type { Coordinator, SavedCoordinator } from "../../agent/adapters/server.js";
import type { Projects } from "../../project/application/projects.js";
import { survivor } from "../../terminal/adapters/node-pty.js";
import { fateOfStart, type OwnerClient } from "../../terminal/adapters/owner-client.js";
import { preparePrivateDirectory } from "../../terminal/adapters/state.js";
import { ServerError } from "../adapters/errors.js";
import { delegatedJobs, firstQuestion, sessionEnd } from "../adapters/jobs.js";
import { agentsDirectory, coordinatorIsPublished, coordinatorIsSaved, folderIsServed, publishCoordinator, readCoordinator,
    withdrawCoordinator } from "../adapters/state.js";
import type { InboxService } from "../presentation/services.js";
import { agentPorts, type AgentPort } from "./agent-ports.js";
import { agentLinks } from "./agent-links.js";
import type { delegation } from "./delegation.js";
import { placeOf } from "./session-place.js";
import type { HostedProject, Sessions } from "./sessions.js";

interface Host extends HostedProject {
    /** The folder under which `ccc agent` finds this coordinator. */
    root: string;
    project: string;
    address: AgentPort;
}
interface Ports {
    projects: Projects;
    owner: OwnerClient;
    client: string;
    /** Read when a project is hosted, because they are created later. */
    sessions(): Pick<Sessions,"list">;
    inbox(): InboxService | undefined;
    coordinate: ReturnType<typeof delegation>["coordinate"];
    report(error: unknown): void;
}

/** One coordinator per project, reachable for the `ccc` commands of agents. */
export function agentHosts({projects,owner,client,sessions,inbox,coordinate,report}: Ports) {
    const hosts = new Map<string,Host>();
    const links = agentLinks({name:id => projects.list(true).find(p => p.id === id)?.name ?? "",inbox,report});
    const ports = agentPorts(owner);
    let closing = false, renewing = false;
    const cutOff = (root: string) => { console.error("Agents that already run in " + root + " cannot exchange messages: their port is in use. They keep running."); };

    /** An earlier version did not store where its agents run. What they may start depends on it. */
    async function completePlaces(project: string, saved: SavedCoordinator) {
        if (saved.sessions.every(s => s.environment && s.place)) return;
        const {sessions:listed} = await sessions().list(project).catch(error => {
            if (saved.sessions.every(s => s.environment)) return {sessions:[]};
            throw error;
        });
        for (const s of saved.sessions) {
            const refs = listed.find(l => l.id === s.id)?.refs;
            if (refs && "cwdRef" in refs) {
                s.environment ??= refs.environment;
                s.place ??= placeOf(refs);
            } else if (s.id in saved.external) {
                s.environment ??= "docker";
                s.place ??= {};
            }
        }
    }
    /** Terminals that ended while no server ran are closed now, and the others are watched. */
    async function catchUp(project: string, agents: Coordinator, watch: (session: string) => void) {
        const external = new Map(agents.external());
        const present = await sessions().list(project).then(list => new Set(list.sessions.filter(s => s.source === "ccc").map(s => s.id)),() => undefined);
        for (const s of agents.registry.saved()) if (s.phase === "open") {
            const terminal = external.get(s.id);
            // The server ended before this one opened. Whoever asked repeats the request.
            // Delegated ones stay, because an agent would otherwise start them twice.
            const missing = !external.has(s.id) && !s.request && present && !present.has(s.id);
            const fate = missing ? await fateOfStart(owner,{project,id:s.id}).catch(() => undefined) : undefined;
            if (fate && fate.kind !== "opened") agents.close(s.id,"never");
            else if (!external.has(s.id)) watch(s.id);
            else if (terminal && survivor(terminal) === "gone") agents.close(s.id);
        }
        if (present) agents.said.prune(id => present.has(id));
    }
    async function host(project: string, root: string) {
        if (await folderIsServed(root)) return;
        const jobs = delegatedJobs(owner,project,client,report), {saved,known} = links(project);
        if (saved) await completePlaces(project,saved);
        let address: AgentPort = {port:0};
        const agents = coordinate(project,jobs,saved,() => address.port);
        // The earlier server may have ended before it knew whether they opened. The owner tells it below.
        for (const s of agents.registry.saved()) if (s.phase === "open" && s.request) agents.registry.doubt(s.id);
        // Running agents know the port of the earlier server. Keep it, or say that they lost messaging.
        address = await ports.listen(agents,known,() => { cutOff(root); });
        const watch = (session: string) => {
            void sessionEnd(owner,project,session,() => agents.registry.confirm(session)).then(end => {
                if (end && !closing) agents.close(session,end.known ? "closed" : "unknown");
            }).catch(report);
            void firstQuestion(owner,{project,id:session,client},() => !closing && agents.registry.isStarting(session))
                .then(asks => { if (asks) agents.registry.held(session); }).catch(report);
        };
        hosts.set(project,{coordinator:agents,get port() { return address.port; },address,root,watch,project});
        agents.save();
        await catchUp(project,agents,watch);
        publishCoordinator(root,{port:address.port,admin:agents.admin});
    }
    function hasAgents(project: string) {
        try { return readCoordinator(project)?.sessions.some(s => s.phase === "open" || s.phase === "running") ?? false; }
        catch { return false; } // the file stays as it is until the project is used again
    }
    async function hostAll() {
        await projects.look();
        for (const project of projects.list(true)) {
            const known = hosts.get(project.id);
            // Its agents stay where they are while the drive of their folder does not answer.
            const checkout = project.checkouts.find(c => c.path === known?.root && (c.state === "ready" || c.state === "away")) ?? project.checkouts.find(c => c.state === "ready");
            if (closing || !checkout) continue;
            if (!known) {
                // Archiving hides a project. Agents that still work in it keep their connection.
                if (project.archived && !hasAgents(project.id)) continue;
                await host(project.id,checkout.path).catch(error => noted("Agents are unavailable in " + checkout.path,error));
            } else if (known.root !== checkout.path && !await folderIsServed(checkout.path)) {
                withdrawCoordinator(known.root,known.coordinator.admin);
                publishCoordinator(checkout.path,{port:known.port,admin:known.coordinator.admin});
                known.root = checkout.path;
            }
        }
        // Links between two projects can be compared only once both are here.
        for (const {coordinator} of hosts.values()) coordinator.registry.reconcile();
    }
    let refreshing = Promise.resolve();
    /** Hosts projects that are new, and follows folders that moved. One run at a time. */
    const refresh = () => refreshing = refreshing.catch(() => undefined).then(hostAll);
    /** `ccc agent open` says goodbye, but a crash or SIGKILL gives it no chance to. Its session would accept messages for nobody. */
    function closeEnded(agents: Coordinator) {
        for (const [id,terminal] of agents.silent()) if (terminal && survivor(terminal) === "gone") agents.close(id);
    }
    async function publishAgain({root,port,coordinator:{admin}}: Host) {
        if (await folderIsServed(root) || closing) return;
        preparePrivateDirectory(agentsDirectory());
        publishCoordinator(root,{port,admin});
    }
    return {
        refresh,
        hosted:(project: string): HostedProject | undefined => hosts.get(project),
        /** The same, after trying to set it up. */
        async hosting(project: string): Promise<HostedProject> {
            if (!hosts.has(project)) await refresh();
            const found = hosts.get(project);
            if (found) return found;
            const root = projects.resolve(project).checkout.path;
            if (await folderIsServed(root)) throw new ServerError("older-server","An earlier CCC server still serves this project. Stop it, then try again.");
            readCoordinator(project); // says it if a newer version wrote the links
            throw new ServerError("agents-unavailable","Agents cannot be started in this project now. Details are in the output of the CCC server.");
        },
        agents:() => Array.from(hosts.values(),({project,coordinator}) => ({project,registry:coordinator.registry})),
        /** Saved links, wherever they were deleted. */
        saveMissing() {
            for (const {coordinator,project} of hosts.values()) if (!coordinatorIsSaved(project)) coordinator.save(true);
        },
        /** Asked every few seconds. Clients of every version find coordinators in run/, which may be deleted at any time. */
        look() {
            for (const {coordinator} of hosts.values()) {
                closeEnded(coordinator);
                coordinator.registry.look();
            }
            if (!renewing) {
                renewing = true;
                void ports.renew(Array.from(hosts.values(),h => ({...h,moved() {
                    cutOff(h.root);
                    h.coordinator.save();
                    withdrawCoordinator(h.root,h.coordinator.admin);
                    void publishAgain(h).catch(report);
                }}))).catch(report).finally(() => { renewing = false; });
            }
            for (const h of hosts.values()) if (!coordinatorIsPublished(h.root,h.coordinator.admin)) void publishAgain(h).catch(report);
        },
        /** A successor can take over every port and file. */
        close() {
            closing = true;
            ports.close();
            for (const {root,coordinator} of hosts.values()) {
                withdrawCoordinator(root,coordinator.admin);
                coordinator.detach();
            }
        },
    };
}
