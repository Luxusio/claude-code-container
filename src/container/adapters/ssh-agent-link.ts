import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { runDir } from "../../home-layout.js";

const agentFolder = () => join(runDir(), "ssh-agent");
/** Content of a file that stands where an agent was. ssh takes it for an agent that does not answer and goes on without. */
const NO_AGENT = "ccc: no SSH agent\n";

/** Whether CCC put this here, so that a container could start with it. */
function isStandIn(path: string): boolean {
    const found = lstatSync(path, { throwIfNoEntry: false });
    if (found?.isSymbolicLink()) return dirname(readlinkSync(path)) === agentFolder();
    return Boolean(found?.isFile()) && found!.size === NO_AGENT.length && readFileSync(path, "utf8") === NO_AGENT;
}

/** The path of the agent of this login, if one listens there. What CCC left there after a crash is taken away: an agent could not start. */
export function presentSshAgent(path = process.env.SSH_AUTH_SOCK): string | null {
    if (!path) return null;
    try {
        if (isStandIn(path)) unlinkSync(path);
        return statSync(path).isSocket() ? path : null;
    } catch { return null; }
}

/** Where a container finds the SSH agent of the person. Every login has its agent at another path, but the path that a container was made
 *  with must stay the same. So the container gets this link, which the engine follows at each start. */
export const sshAgentLink = (containerName: string): string => join(agentFolder(), containerName);

/** Before each start. Afterwards the link tells which agent the container was started with. */
export function pointSshAgentLink(containerName: string, agent: string | null): void {
    const link = sshAgentLink(containerName), none = join(agentFolder(), "none");
    mkdirSync(agentFolder(), { recursive: true, mode: 0o700 });
    // A container does not start when the link leads nowhere.
    if (!agent && !existsSync(none)) writeFileSync(none, NO_AGENT, { mode: 0o600 });
    const draft = `${link}.${randomBytes(6).toString("hex")}`;
    symlinkSync(agent ? realpathSync(agent) : none, draft);
    renameSync(draft, link);
}

/** Whether a container that runs was started with this agent. An earlier version gave it the path of the agent itself. */
export function startedWithAgent(containerName: string, source: string, agent: string): boolean {
    try {
        const link = sshAgentLink(containerName);
        return (lstatSync(link, { throwIfNoEntry: false }) ? readlinkSync(link) : realpathSync(source)) === realpathSync(agent);
    } catch { return false; }
}

/** A container of an earlier version was made with the agent of one login. It starts only while something is at that path. Where the agent is
 *  gone, the link stands in for it, or without one a file. Only until the start is over: an agent that comes back needs its path.
 *  Returns how to take it away, or undefined if the container cannot start with this path. */
export function standInForAgent(path: string, link: string | null): (() => void) | undefined {
    if (!isAbsolute(path) || normalize(path) !== path) return undefined;
    try {
        let place = path;
        for (let hops = 0; ; hops++) {
            if (isStandIn(place)) unlinkSync(place);
            const found = lstatSync(place, { throwIfNoEntry: false });
            if (!found) break;
            if (!found.isSymbolicLink()) return found.isSocket() || found.isFile() ? () => {} : undefined;
            const next = resolve(dirname(place), readlinkSync(place));
            if (hops > 20) return undefined; // Leads in a circle.
            place = next;
        }
        const made = mkdirSync(dirname(place), { recursive: true, mode: 0o700 });
        if (link) symlinkSync(link, place); else writeFileSync(place, NO_AGENT, { mode: 0o600, flag: "wx" });
        return () => {
            try {
                if (isStandIn(place)) unlinkSync(place);
                for (let folder = dirname(place); made && folder.length >= made.length; folder = dirname(folder)) rmdirSync(folder);
            } catch { /* Somebody uses the folder by now. */ }
        };
    } catch { return undefined; }
}
