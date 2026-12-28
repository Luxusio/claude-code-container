import { existsSync, mkdirSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { runDir } from "../../home-layout.js";

/** Where a container finds the SSH agent of the person. Every login has its agent at another path, but the path that a container was made
 *  with must stay the same. So the container gets this link, which the engine follows at each start, and CCC points it at the present agent. */
export function pointSshAgentLink(containerName: string, agent: string | null): string {
    const folder = join(runDir(), "ssh-agent"), link = join(folder, containerName), none = join(folder, "none");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    // A container does not start when the link leads nowhere. ssh takes an empty file for an agent that does not answer and goes on without.
    if (!agent && !existsSync(none)) writeFileSync(none, "", { mode: 0o600 });
    const draft = `${link}.${randomBytes(6).toString("hex")}`;
    symlinkSync(agent ?? none, draft);
    renameSync(draft, link);
    return link;
}

/** A container of an earlier version was made with the agent of one login. It starts only while something is at that path, so where that
 *  login took its agent away, the path leads to the link from now on. `false`: the container cannot start with it. */
export function keepEarlierAgentPath(path: string, link: string): boolean {
    if (!isAbsolute(path) || normalize(path) !== path) return false;
    try {
        if (existsSync(path)) return statSync(path).isSocket() || realpathSync(path) === realpathSync(link);
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        symlinkSync(link, path);
        return true;
    } catch { return false; }
}
