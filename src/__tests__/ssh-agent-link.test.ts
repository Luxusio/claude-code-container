import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepEarlierAgentPath, pointSshAgentLink } from "../container/adapters/ssh-agent-link.js";

const run = vi.hoisted(() => ({ dir: "" }));
vi.mock("../home-layout.js", async original => ({ ...await original<typeof import("../home-layout.js")>(), runDir: () => run.dir }));

let folder: string;
beforeEach(() => { folder = realpathSync(mkdtempSync(join(tmpdir(), "ccc-agent-"))); run.dir = join(folder, "run"); });
afterEach(() => { rmSync(folder, { recursive: true, force: true }); });

describe.skipIf(process.platform === "win32")("the SSH agent of a container", () => {
    it("stays at one path while every login brings another agent", () => {
        const agents = ["first", "second"].map(name => { const path = join(folder, name); writeFileSync(path, name); return path; });
        const link = pointSshAgentLink("ccc-app", agents[0]);
        expect(readFileSync(link, "utf8")).toBe("first");
        rmSync(agents[0]);
        expect(pointSshAgentLink("ccc-app", agents[1])).toBe(link);
        expect(readFileSync(link, "utf8")).toBe("second");
        expect(pointSshAgentLink("ccc-other", agents[1])).not.toBe(link);
        expect(statSync(join(run.dir, "ssh-agent")).mode & 0o777).toBe(0o700);
        expect(readdirSync(join(run.dir, "ssh-agent")).sort()).toEqual(["ccc-app", "ccc-other"]);
    });

    it("leads to something that is there also without an agent, because an engine starts no container otherwise", () => {
        const link = pointSshAgentLink("ccc-app", null);
        expect(existsSync(link)).toBe(true);
        expect(readFileSync(link, "utf8")).toBe("");
        chmodSync(realpathSync(link), 0o666);
        expect(pointSshAgentLink("ccc-app", null)).toBe(link);
    });

    it("keeps the path of an earlier login usable after that login has ended", async () => {
        const link = pointSshAgentLink("ccc-app", null), earlier = join(folder, "ssh-XXXX", "agent.1");
        expect(keepEarlierAgentPath(earlier, link)).toBe(true);
        expect(statSync(join(folder, "ssh-XXXX")).mode & 0o777).toBe(0o700);
        const agent = join(folder, "agent");
        const server = createServer().listen(agent);
        await new Promise(resolve => server.once("listening", resolve));
        try {
            pointSshAgentLink("ccc-app", agent);
            expect(statSync(earlier).isSocket()).toBe(true);
            expect(keepEarlierAgentPath(earlier, link)).toBe(true);
            expect(keepEarlierAgentPath(agent, link)).toBe(true); // Another login that still lives.
        } finally { server.close(); }
    });

    it("does not use a path where something else is", () => {
        const link = pointSshAgentLink("ccc-app", null), other = join(folder, "folder");
        mkdirSync(other);
        for (const path of [other, "relative", `${folder}/x/../y`]) expect(keepEarlierAgentPath(path, link)).toBe(false);
        writeFileSync(join(folder, "file"), "");
        expect(keepEarlierAgentPath(join(folder, "file", "agent"), link)).toBe(false);
    });
});
