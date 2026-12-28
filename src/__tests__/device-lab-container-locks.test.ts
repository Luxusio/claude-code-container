import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { containerRuns, releaseLocksOfEndedContainers } from "../device-lab-container-locks.js";

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });
function ownerWithLocks(hosts: string[]) {
    const owner = mkdtempSync(join(tmpdir(), "ccc-container-locks-"));
    folders.push(owner);
    const operations = join(owner, "android", "operations");
    mkdirSync(operations, { recursive: true });
    return { owner, operations, files: hosts.map((host, index) => {
        const file = index === 0 ? join(owner, "android", "devices.mutation.lock") : join(operations, `${index}.lock`);
        writeFileSync(file, JSON.stringify({ token: `token-${index}`, pid: process.pid, host }));
        return file;
    }) };
}

const spawned = vi.hoisted(() => ({ answer: null as null | ((program: string, args: string[]) => { status: number | null; stdout: string; error?: Error }) }));
vi.mock("child_process", async original => ({ ...await original<typeof import("child_process")>(), spawnSync: (program: string, args: string[]) => spawned.answer!(program, args) }));
vi.mock("@ccc/device-lab/program-search.js", async original => ({ ...await original<object>(), hostProgram: (name: string) => name }));
vi.mock("../container-runtime.js", async original => ({ ...await original<object>(), getRuntimeInfo: () => ({ runtime: "docker" }), runtimeSpawnSync: (args: string[]) => spawned.answer!("docker", args) }));

describe("whether a container still runs", () => {
    const boot = process.platform === "linux" ? readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() : "boot";
    const engines = (states: Record<string, string | null>) => (program: string, args: string[]) => {
        if (args[0] === "context") return { status: 0, stdout: "default\nremote\n" };
        const state = states[args[0] === "--context" ? args[1] : program] ?? (program === "podman" && !("podman" in states) ? "" : null);
        return state === null ? { status: 1, stdout: "" } : { status: 0, stdout: state };
    };
    it.each([
        ["runs in another Docker context", { docker: "", default: "", remote: "running\n" }, boot, true],
        ["is paused", { docker: "paused\n", default: "paused\n", remote: "" }, boot, true],
        ["is stopped here while a context is out of reach", { docker: "exited\n", default: "exited\n", remote: null }, boot, false],
        ["is nowhere, but a context is out of reach", { docker: "", default: "", remote: null }, boot, "unknown"],
        ["was removed", { docker: "", default: "", remote: "" }, boot, false],
        ["is stopped after a restart of the computer", { docker: "exited\n", default: "exited\n", remote: "" }, "earlier", false],
    ] as const)("knows one that %s", (_name, states, bootId, expected) => {
        spawned.answer = engines(states);
        expect(containerRuns("ccc-a", bootId)).toBe(expected);
    });
    it.runIf(process.platform === "linux")("does not speak for another computer with the same home folder", () => {
        spawned.answer = engines({ docker: "", default: "", remote: "" });
        expect(containerRuns("ccc-a", "another")).toBe("unknown");
    });
});

describe("locks that a container left behind", () => {
    it("go once no engine runs the container, and leave nothing behind", () => {
        const { owner, operations, files } = ownerWithLocks(["ccc-gone-a1b2", "ccc-gone-a1b2", "ccc-live-c3d4", "ccc-silent-e5f6", hostname(), "another-computer"]);
        const runs = vi.fn((name: string) => name === "ccc-live-c3d4" ? true : name === "ccc-silent-e5f6" ? "unknown" as const : false);
        expect(releaseLocksOfEndedContainers(owner, runs)).toEqual(files.slice(0, 2));
        expect(files.map(file => existsSync(file))).toEqual([false, false, true, true, true, true]);
        expect(readdirSync(operations)).toHaveLength(4);
        expect(runs.mock.calls.map(([name]) => name).sort()).toEqual(["ccc-gone-a1b2", "ccc-live-c3d4", "ccc-silent-e5f6"]);
    });

    it.runIf(process.platform !== "win32")("are read without waiting for a pipe, following a link or taking in a huge file", { timeout: 10_000 }, () => {
        const { owner, operations, files } = ownerWithLocks(["ccc-gone-a1b2"]);
        const lock = JSON.stringify({ token: "other", host: "ccc-gone-a1b2" });
        const elsewhere = mkdtempSync(join(tmpdir(), "ccc-container-locks-"));
        folders.push(elsewhere);
        writeFileSync(join(elsewhere, "devices.mutation.lock"), lock);
        execFileSync("mkfifo", [join(operations, "pipe.lock")]);
        symlinkSync(join(elsewhere, "devices.mutation.lock"), join(operations, "link.lock"));
        symlinkSync(elsewhere, join(owner, "linked"));
        writeFileSync(join(operations, "huge.lock"), lock + " ".repeat(1024 * 1024));
        mkdirSync(join(owner, "ios"));
        execFileSync("mkfifo", [join(owner, "ios", "operations")]);
        expect(releaseLocksOfEndedContainers(owner, () => false)).toEqual(files);
        expect(readdirSync(elsewhere)).toEqual(["devices.mutation.lock"]);
        expect(readdirSync(operations).sort()).toEqual(["huge.lock", "link.lock", "pipe.lock"]);
    });

    it("ask an engine about a few containers only, however many are named", () => {
        const { owner } = ownerWithLocks(Array.from({ length: 50 }, (_, index) => `ccc-made-up-${index}`));
        const runs = vi.fn(() => false);
        expect(releaseLocksOfEndedContainers(owner, runs)).toHaveLength(8);
        expect(runs).toHaveBeenCalledTimes(8);
        expect(releaseLocksOfEndedContainers(owner, runs)).toHaveLength(8);
    });

    it("ask no further once the engines took too long", () => {
        const { owner } = ownerWithLocks(["ccc-a", "ccc-b", "ccc-c"]);
        let time = 0;
        const clock = vi.spyOn(performance, "now").mockImplementation(() => time);
        const runs = vi.fn(() => { time += 20_000; return "unknown" as const; });
        try { expect(releaseLocksOfEndedContainers(owner, runs)).toEqual([]); } finally { clock.mockRestore(); }
        expect(runs).toHaveBeenCalledTimes(2);
    });

    it("are not looked for in an engine when there is none", () => {
        const { owner, operations } = ownerWithLocks([]);
        writeFileSync(join(operations, "broken.lock"), "{");
        const runs = vi.fn(() => false);
        expect(releaseLocksOfEndedContainers(owner, runs)).toEqual([]);
        expect(releaseLocksOfEndedContainers(join(owner, "missing"), runs)).toEqual([]);
        expect(runs).not.toHaveBeenCalled();
    });
});
