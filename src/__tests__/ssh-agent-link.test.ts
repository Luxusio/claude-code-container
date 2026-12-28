import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pointSshAgentLink, presentSshAgent, sshAgentLink, standInForAgent, startedWithAgent } from "../container/adapters/ssh-agent-link.js";

const run = vi.hoisted(() => ({ dir: "" }));
vi.mock("../home-layout.js", async original => ({ ...await original<typeof import("../home-layout.js")>(), runDir: () => run.dir }));

let folder: string;
const servers: Server[] = [];
async function listen(path: string): Promise<string> {
    mkdirSync(dirname(path), { recursive: true });
    const server = createServer().listen(path);
    await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
    servers.push(server);
    return path;
}
/** Closing takes the socket away, as an agent does that ends. */
const end = async () => { for (const server of servers.splice(0)) await new Promise(resolve => server.close(resolve)); };
/** What `ccc` does around the start of a container that was made with this path. */
function start(name: string, source: string, variable: string | undefined) {
    const agent = presentSshAgent(variable ?? "");
    pointSshAgentLink(name, agent);
    const takeAway = source === sshAgentLink(name) ? () => {} : standInForAgent(source, sshAgentLink(name));
    // An engine follows every link of the path.
    const found = takeAway && statSync(source);
    takeAway?.();
    return !found ? "cannot start" : found.isSocket() ? "agent" : "no agent";
}
beforeEach(() => { folder = realpathSync(mkdtempSync(join(tmpdir(), "ccc-agent-"))); run.dir = join(folder, "run"); });
afterEach(async () => { await end(); rmSync(folder, { recursive: true, force: true }); });

describe.skipIf(process.platform === "win32")("the SSH agent of a container", () => {
    it("stays at one path while every login brings another agent", async () => {
        const link = sshAgentLink("ccc-app"), first = await listen(join(folder, "first"));
        expect(start("ccc-app", link, first)).toBe("agent");
        expect(startedWithAgent("ccc-app", link, first)).toBe(true);
        await end();
        const second = await listen(join(folder, "second"));
        expect(startedWithAgent("ccc-app", link, second)).toBe(false);
        expect(start("ccc-app", link, second)).toBe("agent");
        expect(realpathSync(link)).toBe(second);
        expect(start("ccc-app", link, undefined)).toBe("no agent");
        expect(statSync(join(run.dir, "ssh-agent")).mode & 0o777).toBe(0o700);
        expect(readdirSync(join(run.dir, "ssh-agent")).sort()).toEqual(["ccc-app", "none"]);
    });

    it("starts every time while no agent listens at a path that is always the same, and leaves the path to the agent", async () => {
        const path = join(folder, "fixed", "agent.sock");
        for (let time = 0; time < 3; time++) {
            for (const source of [sshAgentLink("ccc-app"), path]) expect(start("ccc-app", source, path)).toBe("no agent");
            expect(existsSync(dirname(path))).toBe(false);
        }
        await listen(path);
        for (const source of [sshAgentLink("ccc-app"), path]) expect(start("ccc-app", source, path)).toBe("agent");
        expect(lstatSync(path).isSocket()).toBe(true);
    });

    it("starts several older containers that were made in one login, with the agent of the present one", async () => {
        const earlier = join(folder, "ssh-XXXX", "agent.1"), agent = await listen(join(folder, "agent"));
        for (const name of ["ccc-a", "ccc-b", "ccc-a"]) expect(start(name, earlier, agent)).toBe("agent");
        // One start was interrupted, and the link it left leads nowhere by now.
        rmSync(join(run.dir, "ssh-agent", "ccc-a"));
        mkdirSync(dirname(earlier)); symlinkSync(sshAgentLink("ccc-a"), earlier);
        expect(start("ccc-b", earlier, agent)).toBe("agent");
        expect(lstatSync(earlier, { throwIfNoEntry: false })).toBeUndefined();
    });

    it("takes away what an interrupted start left where the agent of this login belongs", () => {
        const path = join(folder, "agent.sock"), other = join(folder, "other.sock");
        pointSshAgentLink("ccc-app", null);
        standInForAgent(path, sshAgentLink("ccc-app"));
        standInForAgent(other, null);
        for (const left of [path, other]) {
            expect(existsSync(left)).toBe(true);
            expect(presentSshAgent(left)).toBeNull();
            expect(lstatSync(left, { throwIfNoEntry: false })).toBeUndefined();
        }
    });

    it("follows links of the user and never removes one", async () => {
        const own = join(folder, "own.sock"), target = join(folder, "gone", "agent");
        symlinkSync(target, own);
        expect(presentSshAgent(own)).toBeNull();
        expect(start("ccc-app", own, own)).toBe("no agent");
        await listen(target);
        expect(start("ccc-app", own, own)).toBe("agent");
        expect(lstatSync(own).isSymbolicLink()).toBe(true);
    });

    it("lets a container start without an agent where the engine cannot follow a link", () => {
        const earlier = join(folder, "ssh-XXXX", "agent.1"), takeAway = standInForAgent(earlier, null)!;
        expect(readFileSync(earlier, "utf8")).toBe("ccc: no SSH agent\n");
        expect(statSync(dirname(earlier)).mode & 0o777).toBe(0o700);
        takeAway();
        expect(existsSync(dirname(earlier))).toBe(false);
    });

    it("does not use a path where something else is", () => {
        const other = join(folder, "folder"), circle = join(folder, "circle"), file = join(folder, "file");
        mkdirSync(other); symlinkSync(circle, circle); writeFileSync(file, "mine");
        for (const path of [other, circle, "relative", `${folder}/x/../y`, join(file, "agent")]) expect(standInForAgent(path, null)).toBeUndefined();
        expect(presentSshAgent(file)).toBeNull();
        standInForAgent(file, null)!();
        expect(readFileSync(file, "utf8")).toBe("mine");
    });
});
