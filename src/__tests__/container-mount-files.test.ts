import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { captureBindMountSourceIdentity, createNativeContainerMountObservations, mountMarkerName, proveStoppedContainerProjectBindSource } from "../container/adapters/container-mount-observations.js";
import { createMountMarker, removeMountMarkersOf } from "../container/adapters/mount-markers.js";
import { runDir } from "../home-layout.js";

/** Files of the computer are real here. Only the engine is replaced: what it reads in the container comes from `shown`. */
const engine = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("../container-runtime.js", async original => ({
    ...await original<typeof import("../container-runtime.js")>(),
    getRuntimeInvocation: () => ({}), bindNativeRuntimeInvocation: () => ({ spawnSync: engine.run }),
    runWithNativeRuntimeInvocation: <T>(_invocation: unknown, operation: () => T) => operation(),
    runtimeSpawnSync: engine.run,
}));

const id = "a".repeat(64);
let folder: string, project: string, shown: string;
beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "ccc-mount-files-")); project = shown = join(folder, "project");
    mkdirSync(project);
    engine.run.mockReset().mockImplementation((args: string[], options: object) => {
        if (args[0] === "exec") return spawnSync("cat", [join(shown, basename(args.at(-1)!))], options);
        if (args[0] === "cp") { copyFileSync(join(shown, basename(args[1])), args[2]); return { status: 0, stdout: "", stderr: "" }; }
        throw new Error(`unexpected ${args.join(" ")}`);
    });
});
afterEach(() => { rmSync(folder, { recursive: true, force: true }); });

function prove(hostPath: string, containerPath: string) {
    const { ports: observations } = createNativeContainerMountObservations({
        containerId: id, canExecContainer: () => true, currentImageId: () => null, withRetry: operation => operation(true),
        requiredMounts: [{ hostPath, containerPath, presence: "core", sourceProof: { kind: "filesystem", identity: captureBindMountSourceIdentity(hostPath) } }],
    });
    try { return observations.proveFilesystem(containerPath, true); }
    finally { observations.cleanup(); }
}

it("proves a mounted settings file of several MiB, as Claude's grows to with the number of projects", () => {
    const file = join(project, ".claude.json");
    writeFileSync(file, Buffer.alloc(5 * 1024 * 1024, "settings "));
    expect(prove(file, "/home/ccc/.claude.json")).toEqual({ kind: "verified", via: "identity" });
    shown = join(folder, "other"); mkdirSync(shown);
    writeFileSync(join(shown, ".claude.json"), "of another profile");
    expect(prove(file, "/home/ccc/.claude.json")).toMatchObject({ kind: "mismatch" });
});

it("says how large a file may be that it cannot check, and never reads it", () => {
    const file = join(project, ".claude.json");
    writeFileSync(file, ""); truncateSync(file, 64 * 1024 * 1024 + 1);
    const proof = prove(file, "/home/ccc/.claude.json");
    expect(proof).toMatchObject({ kind: "retryable", reason: expect.stringContaining("more than 64 MiB") });
    expect(engine.run).not.toHaveBeenCalled();
});

it("proves a mounted folder with a file of its own and leaves nothing behind", () => {
    writeFileSync(join(project, "work.txt"), "work");
    expect(prove(project, "/project/repo")).toEqual({ kind: "verified", via: "identity" });
    expect(readdirSync(project)).toEqual(["work.txt"]);
});

it("reads the marker of a stopped container only as a small file", () => {
    const identity = captureBindMountSourceIdentity(project);
    expect(proveStoppedContainerProjectBindSource(id, project, "/project/repo", identity)).toMatchObject({ kind: "verified" });
    const secret = join(folder, "secret"); writeFileSync(secret, "of the computer");
    for (const put of [(to: string) => symlinkSync(secret, to), (to: string) => { writeFileSync(to, ""); truncateSync(to, 1024 * 1024 * 1024); }]) {
        engine.run.mockImplementation((args: string[]) => { put(args[2]); expect(lstatSync(dirname(args[2])).isDirectory()).toBe(true); return { status: 0, stdout: "", stderr: "" }; });
        expect(proveStoppedContainerProjectBindSource(id, project, "/project/repo", identity)).toMatchObject({ kind: "mismatch" });
    }
    expect(readdirSync(project)).toEqual([]);
});

it("takes its file along if the command ends in the middle of a check, as a closed window ends it", () => {
    const before = process.listeners("exit");
    engine.run.mockImplementation(() => {
        expect(readdirSync(project)).toHaveLength(1);
        for (const listener of process.listeners("exit")) if (!before.includes(listener)) (listener as (code: number) => void)(129);
        expect(readdirSync(project)).toEqual([]);
        return { status: 1, stdout: "", stderr: "" };
    });
    prove(project, "/project/repo");
    expect(engine.run).toHaveBeenCalled();
    expect(process.listeners("exit")).toEqual(before);
});

it("leaves a note about its file, so that another process can remove it after a kill", () => {
    const name = mountMarkerName();
    createMountMarker(project, name, "nonce");
    writeFileSync(join(project, "work.txt"), "work");
    removeMountMarkersOf(process.pid + 1);
    expect(readdirSync(project)).toHaveLength(2);
    removeMountMarkersOf(process.pid);
    expect(readdirSync(project)).toEqual(["work.txt"]);
    expect(readdirSync(join(runDir(), "mount-markers"))).toEqual([]);
});
