import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dockerInfoAnswer } from "./helpers/docker-info.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as runtime from "../container-runtime.js";
import { normalizeNativeRuntimeCall, preloadNativeRuntimeFixture } from "./helpers/native-runtime-fixture.js";

const native = vi.hoisted(() => ({ spawnSync: vi.fn() }));
vi.mock("child_process", async () => ({ ...await vi.importActual("child_process"), spawnSync: native.spawnSync }));
import {
    assertBindSourcesCanBeProved, captureBindMountSourceIdentity, createNativeContainerMountObservations, type RequiredContainerMount,
} from "../container/adapters/container-mount-observations.js";

// Windows has no such permissions, and root may write everywhere.
describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a mounted folder that CCC may not write into", () => {
    let root: string, folder: string, answers: Record<string, string>, system: string;
    const asked = () => native.spawnSync.mock.calls.map(call => (normalizeNativeRuntimeCall(call)[1] as string[]).slice(0, 5));
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), "ccc-unwritable-"));
        folder = join(root, "ssh");
        mkdirSync(folder);
        writeFileSync(join(folder, "config"), "");
        writeFileSync(join(folder, "id key"), "");
        chmodSync(folder, 0o555);
        runtime._resetRuntimeCacheForTest();
        preloadNativeRuntimeFixture(runtime);
        const { dev, ino } = statSync(folder, { bigint: true });
        system = "Linux";
        answers = { stat: `${dev}:${ino}\n`, find: "" };
        native.spawnSync.mockReset().mockImplementation((...call: unknown[]) => {
            const args = normalizeNativeRuntimeCall(call)[1] as string[];
            return { status: 0, signal: null, stdout: args[0] === "info" ? dockerInfoAnswer(system) : answers[args[4]] ?? "", stderr: "" };
        });
    });
    afterEach(() => {
        runtime._resetRuntimeCacheForTest();
        chmodSync(folder, 0o755);
        rmSync(root, { recursive: true });
    });
    const mount = (readonly = true): RequiredContainerMount => ({ hostPath: folder, containerPath: "/home/ccc/.ssh", readonly, type: "bind",
        sourceProof: { kind: "filesystem", identity: captureBindMountSourceIdentity(folder) } });
    const prove = (readonly?: boolean) => createNativeContainerMountObservations({ containerId: "a".repeat(64), requiredMounts: [mount(readonly)],
        canExecContainer: () => true, currentImageId: () => null, withRetry: operation => operation(true) }).ports.proveFilesystem("/home/ccc/.ssh", true);
    const remote = () => { system = "Docker Desktop"; preloadNativeRuntimeFixture(runtime, { runtime: "docker", remote: true, dockerDesktop: true }); };

    it.each([true, false])("is proved by its numbers where the engine shares the kernel, read-only=%s", readonly => {
        expect(prove(readonly)).toMatchObject({ kind: "verified" });
        expect(asked()).toEqual([["exec", "--user", "root", "a".repeat(64), "stat"]]);
        answers.stat = "1:2";
        // On a Mac every engine runs in a virtual machine, whatever it says, so other numbers prove nothing.
        expect(prove(readonly)).toMatchObject({ kind: process.platform === "linux" ? "mismatch" : "retryable" });
        expect(readdirSync(folder)).toEqual(["config", "id key"]);
    });

    it("is proved by its names if the engine runs in a virtual machine and the container cannot write either", () => {
        remote();
        answers.stat = "1:2"; answers.find = "id key\0config\0";
        expect(prove()).toMatchObject({ kind: "verified" });
        answers.find = "config\0";
        expect(prove()).toMatchObject({ kind: "retryable", reason: "the container shows other files for /home/ccc/.ssh" });
        answers.find = "id key\0config\0";
        expect(prove(false)).toMatchObject({ kind: "retryable" });
    });

    it("keeps the old container if a new one could not be checked", () => {
        expect(() => assertBindSourcesCanBeProved([mount(), mount(false)])).not.toThrow();
        remote();
        expect(() => assertBindSourcesCanBeProved([mount()])).not.toThrow();
        expect(() => assertBindSourcesCanBeProved([mount(false)])).toThrow(/Nothing was removed\. Give yourself the right to write into this folder/);
        chmodSync(folder, 0o000);
        expect(() => assertBindSourcesCanBeProved([mount()])).toThrow(/Nothing was removed\. Give yourself the right to read this folder/);
        const file = join(root, "gitconfig");
        writeFileSync(file, "", { mode: 0o200 });
        expect(() => assertBindSourcesCanBeProved([{ hostPath: file, containerPath: "/home/ccc/.gitconfig", readonly: true,
            sourceProof: { kind: "filesystem", identity: captureBindMountSourceIdentity(file) } }])).toThrow(/Nothing was removed\. Make this file one that you can read/);
        expect(readdirSync(root).sort()).toEqual(["gitconfig", "ssh"]);
    });
});
