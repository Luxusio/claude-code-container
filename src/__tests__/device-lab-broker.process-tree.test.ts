import * as windowsProcesses from "@ccc/device-lab/windows-system-powershell.js";
import * as runtimeIdentities from "@ccc/device-lab/device-lab-process-identity.js";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "fs";
import { spawnSync } from "child_process";
import { createHash } from "crypto";
import { EventEmitter } from "events";
import { runInNewContext } from "vm";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    boundedProviderCommandRunnerScript,
    defaultProviderCommandRunner,
    defaultProviderCommandRunnerAsync,
    providerCommandSpawn,
    runBrokerBackendChild,
    terminateBrokerSpawnedProcessTree,
    terminateBrokerSpawnedProcessTreeAsync,
    windowsHiddenVbsLauncherScript,
} from "@ccc/device-lab/device-lab-broker.js";

const roots: string[] = [];
const workerFixture = vi.hoisted(() => ({
    delayMs: 0,
    replacement: "",
    data: undefined as undefined | { shared: SharedArrayBuffer; admissionShared: SharedArrayBuffer },
    workers: [] as import("worker_threads").Worker[],
}));
const backendNative = vi.hoisted(() => ({
    spawn: undefined as undefined | ((...args: unknown[]) => unknown),
    identity: undefined as undefined | ((...args: unknown[]) => unknown),
    inspect: undefined as undefined | ((...args: unknown[]) => unknown),
}));

vi.mock("child_process", async original => {
    const actual = await original<typeof import("child_process")>();
    return { ...actual, spawn: (...args: Parameters<typeof actual.spawn>) => backendNative.spawn ? backendNative.spawn(...args) : actual.spawn(...args) };
});
vi.mock("@ccc/device-lab/device-lab-process-identity.js", async original => {
    const actual = await original<typeof import("@ccc/device-lab/device-lab-process-identity.js")>();
    return {
        ...actual,
        readDeviceRuntimeProcessIdentity: (...args: Parameters<typeof actual.readDeviceRuntimeProcessIdentity>) => backendNative.identity
            ? backendNative.identity(...args)
            : actual.readDeviceRuntimeProcessIdentity(...args),
        readDeviceRuntimeProcessIdentityAsync: (...args: Parameters<typeof actual.readDeviceRuntimeProcessIdentityAsync>) => backendNative.identity
            ? Promise.resolve(backendNative.identity(...args))
            : actual.readDeviceRuntimeProcessIdentityAsync(...args),
        inspectDeviceRuntimeProcessIdentity: (...args: Parameters<typeof actual.inspectDeviceRuntimeProcessIdentity>) => backendNative.inspect
            ? backendNative.inspect(...args)
            : actual.inspectDeviceRuntimeProcessIdentity(...args),
        inspectDeviceRuntimeProcessIdentityAsync: (...args: Parameters<typeof actual.inspectDeviceRuntimeProcessIdentityAsync>) => backendNative.inspect
            ? Promise.resolve(backendNative.inspect(...args))
            : actual.inspectDeviceRuntimeProcessIdentityAsync(...args),
    };
});

vi.mock("worker_threads", async original => {
    const actual = await original<typeof import("worker_threads")>();
    return {
        ...actual,
        Worker: class extends actual.Worker {
            constructor(script: string | URL, options: import("worker_threads").WorkerOptions) {
                const delayed = workerFixture.delayMs
                    ? `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${workerFixture.delayMs});\n${script}`
                    : script;
                super(workerFixture.replacement || delayed, options);
                workerFixture.data = options.workerData;
                workerFixture.workers.push(this);
            }
        },
    };
});

/** Execute the shipped Worker body at its native boundary, without real foreign PIDs. */
async function generatedRunnerFixture(options: {
    platform?: NodeJS.Platform;
    timeoutMs?: number;
    cleanupGraceMs?: number;
    admission?: [number, number];
    admissionState?: number;
    grantDelayMs?: number;
    cancel?: "before-request" | "after-grant" | "before-claim" | "during-spawn";
    spawnError?: boolean;
    identityCostMs?: number;
    qualificationCostMs?: number;
    terminationCostMs?: number;
    missingIdentity?: boolean;
    malformedIdentity?: boolean;
    changedIdentity?: boolean;
    holdInitialIdentity?: boolean;
    initialIdentityError?: boolean;
} = {}) {
    let now = 0;
    let identityReads = 0;
    const platform = options.platform || "win32";
    const nativeRequests: Array<{ args: string[]; timeout: number; env?: NodeJS.ProcessEnv }> = [];
    const signals: Array<{ pid: number; signal: string }> = [];
    const terminatedPids: number[] = [];
    const spawns: unknown[] = [];
    const dispatchStates: number[] = [];
    const timers = new Map<object, { callback: () => void; at: number; delay: number }>();
    const shared = new SharedArrayBuffer(16 + 65536);
    const identityShared = new SharedArrayBuffer(4096);
    const control = new Int32Array(shared, 0, 4);
    const admissionShared = options.admission || options.cancel ? new SharedArrayBuffer(20 + 65536) : undefined;
    const admission = admissionShared ? new Int32Array(admissionShared, 0, 5) : undefined;
    if (admission && options.admissionState !== undefined) admission[0] = options.admissionState;
    if (options.cancel === "before-request") admission![3] = 1;
    const child = Object.assign(new EventEmitter(), {
        pid: 7001,
        exitCode: null as number | null,
        signalCode: null as string | null,
        stdin: { end: vi.fn(), destroy: vi.fn() },
        stdout: Object.assign(new EventEmitter(), { destroy: vi.fn() }),
        stderr: Object.assign(new EventEmitter(), { destroy: vi.fn() }),
        unref: vi.fn(),
        kill: vi.fn(),
    });
    const parentPort = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
    const identity = () => {
        identityReads += 1;
        now += options.identityCostMs || 0;
        return options.missingIdentity ? "" : options.malformedIdentity ? "{invalid" : JSON.stringify({
            startToken: options.changedIdentity && identityReads > 1 ? "reused-token" : "2026-10-02T02:11:08.7160248Z",
            commandLine: "node provider.js",
        });
    };
    let releaseInitialIdentity: (() => void) | undefined;
    const flush = () => new Promise<void>(resolve => setImmediate(resolve));
    let waits = 0;
    const atomics = {
        load: Atomics.load, store: Atomics.store, notify: Atomics.notify,
        compareExchange: (array: Int32Array, slot: number, expected: number, value: number) => {
            if (array.buffer === admissionShared && slot === 0 && expected === 3 && value === 4 && options.cancel === "before-claim") {
                Atomics.store(array, 3, 1);
                Atomics.compareExchange(array, 0, 3, -1);
            }
            const before = Atomics.compareExchange(array, slot, expected, value);
            if (array.buffer === admissionShared && slot === 0 && expected === 2 && value === 3 && before === 2 && options.cancel === "after-grant") {
                Atomics.store(array, 3, 1);
            }
            return before;
        },
        wait: (array: Int32Array, slot: number) => {
            if (++waits > 20) throw new Error("fixture admission never settled");
            if (array.buffer === admissionShared && slot === 0 && array[0] === 1) {
                now += options.grantDelayMs || 0;
                array[1] = options.admission?.[0] ?? 40;
                array[2] = options.admission?.[1] ?? 100;
                array[0] = 2;
                return "ok";
            }
            return "timed-out";
        },
    };
    const monotonic = () => now;
    const hrtime = Object.assign(() => [Math.floor(now / 1000), (now % 1000) * 1e6], { bigint: () => BigInt(Math.floor(now * 1e6)) });
    const context = {
        Buffer, SharedArrayBuffer, Int32Array, Uint8Array, Atomics: atomics,
        performance: { now: monotonic },
        process: { platform, env: {}, hrtime, kill: (pid: number, signal: string) => signals.push({ pid, signal }) },
        require: (name: string) => {
            if (name === "node:child_process") return {
                spawn: (...args: unknown[]) => {
                    spawns.push(args);
                    if (admission) dispatchStates.push(Atomics.load(admission, 0));
                    if (options.cancel === "during-spawn") Atomics.store(admission!, 3, 1);
                    if (options.spawnError) throw new Error("native-spawn-threw");
                    return child;
                },
                execFile: (_file: string, args: string[], nativeOptions: { timeout: number }, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
                    nativeRequests.push({ args, ...nativeOptions });
                    const complete = () => callback(options.initialIdentityError ? new Error("initial-identity-rejected") : null, identity(), "");
                    if (options.holdInitialIdentity) releaseInitialIdentity = complete;
                    else complete();
                    return new EventEmitter();
                },
                spawnSync: (_file: string, args: string[], nativeOptions: { timeout: number; env?: NodeJS.ProcessEnv }) => {
                    nativeRequests.push({ args, ...nativeOptions });
                    if (nativeOptions.env?.CCC_WINDOWS_TERMINATE_PID) {
                        const started = now;
                        now += options.qualificationCostMs || 0;
                        // Qualification now happens inside this one native helper,
                        // before any descendant or root termination is permitted.
                        if (now - started >= nativeOptions.timeout) return { status: 5, stdout: "", stderr: "" };
                        if (nativeOptions.env.CCC_WINDOWS_TERMINATE_PID !== String(child.pid)
                            || nativeOptions.env.CCC_WINDOWS_TERMINATE_START_TOKEN !== (options.changedIdentity
                                ? "windows:reused-token" : "windows:2026-10-02T02:11:08.7160248Z")
                            || nativeOptions.env.CCC_WINDOWS_TERMINATE_COMMAND_HASH !== createHash("sha256").update("node provider.js").digest("hex")) {
                            return { status: 3, stdout: "", stderr: "" };
                        }
                        terminatedPids.push(child.pid);
                        now += options.terminationCostMs || 0;
                        return { status: 0, stdout: "", stderr: "" };
                    }
                    return { status: 0, stdout: identity(), stderr: "" };
                },
            };
            if (name === "node:crypto") return { createHash };
            if (name === "node:fs") return { readFileSync: () => { throw new Error("unavailable identity"); } };
            if (name === "node:perf_hooks") return { performance: { now: monotonic } };
            if (name === "node:worker_threads") return {
                parentPort,
                workerData: {
                    shared, identityShared,
                    ...(admissionShared ? { admissionShared } : {}),
                    payload: {
                        executable: "test-owned-provider", args: [], outputLimit: 16,
                        timeoutMs: options.timeoutMs ?? 100,
                        cleanupGraceMs: options.cleanupGraceMs ?? 50,
                        windowsPowerShellPath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
                    },
                },
            };
            throw new Error(`unexpected generated runner dependency: ${name}`);
        },
        setTimeout: (callback: () => void, delay: number) => {
            const timer = { unref: () => timer };
            timers.set(timer, { callback, delay, at: now + delay });
            return timer;
        },
        clearTimeout: (timer: object) => { timers.delete(timer); },
    };
    runInNewContext(boundedProviderCommandRunnerScript(), context);
    await flush(); // Let an immediately completed native callback settle its Promise chain.
    return {
        child, spawns, dispatchStates, nativeRequests, signals, terminatedPids, timers, admission, parentPort, control,
        advance: (milliseconds: number) => { now += milliseconds; },
        releaseIdentity: async () => {
            if (!releaseInitialIdentity) throw new Error("fixture expected a held initial identity query");
            const release = releaseInitialIdentity;
            releaseInitialIdentity = undefined;
            release();
            await flush();
        },
        flush,
        runNextTimer: () => {
            const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
            if (!next) throw new Error("fixture expected a pending timer");
            timers.delete(next[0]);
            now = Math.max(now, next[1].at);
            next[1].callback();
        },
        exit: (status: number) => { child.exitCode = status; child.emit("exit", status, null); },
        close: (status: number) => {
            child.exitCode = status;
            child.emit("exit", status, null);
            child.emit("close", status, null);
        },
        failureBytes: () => admission && admission[4] > 0
            ? Buffer.from(new Uint8Array(admissionShared!, 20, admission[4]))
            : undefined,
        publishedIdentity: () => control[3] > 0
            ? JSON.parse(Buffer.from(new Uint8Array(identityShared, 0, control[3])).toString("utf8"))
            : undefined,
        result: () => control[0] === 1
            ? JSON.parse(Buffer.from(new Uint8Array(shared, 16, control[1])).toString("utf8"))
            : undefined,
    };
}

function temporaryRoot() {
    const root = mkdtempSync(join(tmpdir(), "ccc-broker-process-tree-"));
    roots.push(root);
    return root;
}

function descendantProbeScript(readyFile: string) {
    const childScript = [
        "(async () => {",
        "const { writeFileSync } = await import('node:fs');",
        `writeFileSync(${JSON.stringify(readyFile)}, String(process.pid));`,
        "setInterval(() => undefined, 1000);",
        "})().catch((error) => { console.error(error); process.exit(1); });",
    ].join("\n");
    return [
        "(async () => {",
        "const { spawn } = await import('node:child_process');",
        `spawn(process.execPath, ['-e', ${JSON.stringify(childScript)}], { stdio: 'ignore' });`,
        "setInterval(() => undefined, 1000);",
        "})().catch((error) => { console.error(error); process.exit(1); });",
    ].join("\n");
}

function stdioHoldingDescendantScript(readyFile: string) {
    const childScript = [
        "(async () => {",
        "const { writeFileSync } = await import('node:fs');",
        `writeFileSync(${JSON.stringify(readyFile)}, String(process.pid));`,
        "setInterval(() => undefined, 1000);",
        "})().catch((error) => { console.error(error); process.exit(1); });",
    ].join("\n");
    return [
        "const { spawn } = await import('node:child_process');",
        `spawn(process.execPath, ['-e', ${JSON.stringify(childScript)}], { stdio: 'inherit' });`,
        "setInterval(() => undefined, 1000);",
    ].join("\n");
}

function outputOverflowDescendantScript(readyFile: string, outputBytes: number) {
    const childScript = [
        "const { writeFileSync } = require('node:fs');",
        `writeFileSync(${JSON.stringify(readyFile)}, String(process.pid));`,
        "setInterval(() => undefined, 1000);",
    ].join("\n");
    return [
        "(async () => {",
        "const { existsSync } = await import('node:fs');",
        "const { spawn } = await import('node:child_process');",
        `spawn(process.execPath, ['-e', ${JSON.stringify(childScript)}], { stdio: 'ignore' });`,
        `while (!existsSync(${JSON.stringify(readyFile)})) await new Promise((resolve) => setTimeout(resolve, 10));`,
        `process.stdout.write('x'.repeat(${outputBytes}));`,
        "setInterval(() => undefined, 1000);",
        "})().catch((error) => { console.error(error); process.exit(1); });",
    ].join("\n");
}

function processIsRunning(pid: number) {
    try {
        process.kill(pid, 0);
    } catch (error) {
        return (error as NodeJS.ErrnoException).code !== "ESRCH";
    }
    if (process.platform !== "win32") {
        const status = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
        if (status.status !== 0 || /^Z/.test(status.stdout.trim())) return false;
    }
    return true;
}

// These tests look at what happens to a program and its descendant at the end of their time, so both must have started by then.
// Nothing can shorten the wait, because the call blocks. Three seconds were too short on a busy computer.
const enoughToStart = 10000;

async function expectProcessTreeExit(readyFile: string) {
    expect(existsSync(readyFile), "descendant never reached its ready point before the timeout").toBe(true);
    const pid = Number(readFileSync(readyFile, "utf8"));
    expect(pid).toBeGreaterThan(0);
    const deadline = Date.now() + 60000;
    while (processIsRunning(pid) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(processIsRunning(pid), `descendant process ${pid} survived timeout cleanup`).toBe(false);
}

function terminateTestProcess(pid: number) {
    if (!processIsRunning(pid)) return;
    if (process.platform === "win32") {
        spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true });
        return;
    }
    try { process.kill(pid, "SIGKILL"); } catch { /* best-effort test cleanup */ }
}

async function cleanupOwnedProcesses(readyFile: string, parentPid?: number) {
    const pids = [parentPid, existsSync(readyFile) ? Number(readFileSync(readyFile, "utf8")) : undefined]
        .filter((pid): pid is number => Number.isInteger(pid) && Number(pid) > 0);
    for (const pid of pids) terminateTestProcess(pid);
    for (const pid of pids) {
        const until = Date.now() + 60000;
        while (processIsRunning(pid) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20));
        expect(processIsRunning(pid), `test-owned process ${pid} did not settle in teardown`).toBe(false);
    }
}

afterEach(async () => {
    workerFixture.delayMs = 0;
    workerFixture.replacement = "";
    workerFixture.data = undefined;
    await Promise.allSettled(workerFixture.workers.splice(0).map(worker => worker.terminate()));
    backendNative.spawn = undefined;
    backendNative.identity = undefined;
    backendNative.inspect = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const root of roots.splice(0)) {
        try {
            for (const file of readdirSync(root).filter(file => file.endsWith(".ready"))) {
                await cleanupOwnedProcesses(join(root, file));
            }
        } finally {
            rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
        }
    }
});

describe("device broker timed-out process tree cleanup", () => {
    function claimedWorkerScript(publishAfterCancellation: boolean) {
        return `
            const { workerData, parentPort } = require('node:worker_threads');
            const control = new Int32Array(workerData.shared,0,4);
            const admission = new Int32Array(workerData.admissionShared,0,5);
            Atomics.store(admission,0,1); Atomics.compareExchange(control,0,0,2); Atomics.notify(control,0);
            parentPort.postMessage({admission:true});
            while (Atomics.load(admission,0) === 1) Atomics.wait(admission,0,1,1000);
            if (Atomics.compareExchange(admission,0,2,3) !== 2 || Atomics.compareExchange(admission,0,3,4) !== 3)
                throw new Error('test dispatch was not claimed');
            const cancellation = setInterval(() => {
                if (!Atomics.load(admission,3)) return;
                clearInterval(cancellation);
                if (${publishAfterCancellation}) setTimeout(() => {
                    const identity = Buffer.from(JSON.stringify({pid:7101,startToken:'linux:100',commandHash:'${"a".repeat(64)}'}));
                    new Uint8Array(workerData.identityShared).set(identity);
                    Atomics.store(control,2,7101); Atomics.store(control,3,identity.length);
                    Atomics.compareExchange(admission,0,4,5); Atomics.notify(admission,0);
                    parentPort.postMessage({spawned:true,pid:7101});
                },100);
            },5);
            setInterval(() => {},1000);
        `;
    }

    function backendFixture(identityCostMs = 0) {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        let now = 0;
        vi.spyOn(performance, "now").mockImplementation(() => now);
        const child = Object.assign(new EventEmitter(), {
            pid: 7002, exitCode: null as number | null, signalCode: null,
            stdin: { end: vi.fn(), destroy: vi.fn() },
            stdout: Object.assign(new EventEmitter(), { destroy: vi.fn() }),
            stderr: Object.assign(new EventEmitter(), { destroy: vi.fn() }),
            unref: vi.fn(),
        });
        backendNative.spawn = () => child;
        backendNative.identity = (_pid, nativeOptions) => {
            expect((nativeOptions as { remainingMs?: () => number }).remainingMs?.()).toBeGreaterThan(0);
            now += identityCostMs;
            return { pid: child.pid, startToken: "linux:100", commandHash: "a".repeat(64) };
        };
        return { child, setNow: (value: number) => { now = value; } };
    }

    it("charges backend identity to command time and caps post-cleanup grace at the captured completion ceiling", async () => {
        const fixture = backendFixture(40);
        let settled = false;
        const execution = runBrokerBackendChild("test-owned-script", "", {
            cwd: temporaryRoot(), timeoutMs: 100, outputLimit: 16, cleanupGraceMs: 50,
            terminateTree: pid => {
                fixture.setNow(15140);
                return { pid: pid!, attempted: true, ok: true, signal: "SIGKILL", platform: process.platform };
            },
        }).then(result => { settled = true; return result; });
        // The timer is armed before the native identity probe. Charge its
        // elapsed time to the same fake clock before moving toward expiry.
        await vi.advanceTimersByTimeAsync(40);
        await new Promise<void>(resolve => setImmediate(resolve));
        fixture.setNow(99);
        await vi.advanceTimersByTimeAsync(59);
        expect(settled).toBe(false);
        fixture.setNow(100);
        await vi.advanceTimersByTimeAsync(1);
        expect(settled).toBe(false);
        fixture.setNow(15149);
        await vi.advanceTimersByTimeAsync(9);
        expect(settled).toBe(false);
        fixture.setNow(15150);
        await vi.advanceTimersByTimeAsync(1);
        expect(await execution).toMatchObject({ status: null, timedOut: true, cleanup: { attempted: true, ok: true } });
        expect(fixture.child.stdout.destroy).toHaveBeenCalledOnce();
        expect(fixture.child.unref).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each([0, 7])("classifies a late backend native status %s without replacing a genuine rejection", async status => {
        const fixture = backendFixture();
        const execution = runBrokerBackendChild("test-owned-script", "", {
            cwd: temporaryRoot(), timeoutMs: 100, outputLimit: 16,
        });
        await new Promise<void>(resolve => setImmediate(resolve));
        fixture.child.stdout.emit("data", Buffer.from("effect-observed"));
        fixture.setNow(101);
        fixture.child.exitCode = status;
        fixture.child.emit("exit", status, null);
        fixture.child.emit("close", status, null);
        expect(await execution).toMatchObject({ status, stdout: "effect-observed", timedOut: status === 0 });
        expect(vi.getTimerCount()).toBe(0);
    });

    it("preserves backend output overflow when command expiry occurs during bounded cleanup", async () => {
        const fixture = backendFixture();
        const execution = runBrokerBackendChild("test-owned-script", "", {
            cwd: temporaryRoot(), timeoutMs: 100, outputLimit: 16, cleanupGraceMs: 200,
            terminateTree: pid => ({ pid: pid!, attempted: true, ok: true, signal: "SIGKILL", platform: process.platform }),
        });
        fixture.child.stdout.emit("data", Buffer.from("x".repeat(32)));
        fixture.setNow(100);
        await vi.advanceTimersByTimeAsync(100);
        fixture.setNow(200);
        await vi.advanceTimersByTimeAsync(100);
        const result = await execution;
        expect(result).toMatchObject({ timedOut: false, error: { message: expect.stringContaining("output exceeded limit") } });
        expect(result.error?.message).not.toContain("timed out");
        expect(Buffer.byteLength(result.stdout)).toBe(16);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("joins the output of a backend once, however many pieces it comes in", async () => {
        const fixture = backendFixture();
        const execution = runBrokerBackendChild("test-owned-script", "", { cwd: temporaryRoot(), timeoutMs: 100, outputLimit: 4096 });
        await new Promise<void>(resolve => setImmediate(resolve));
        const text = "한글 output ".repeat(20), joins = vi.spyOn(Buffer, "concat");
        for (const byte of Buffer.from(text)) fixture.child.stdout.emit("data", Buffer.from([byte]));
        fixture.child.stderr.emit("data", Buffer.from("warning"));
        expect(joins).not.toHaveBeenCalled();
        joins.mockRestore();
        fixture.child.exitCode = 0;
        fixture.child.emit("exit", 0, null);
        fixture.child.emit("close", 0, null);
        expect(await execution).toMatchObject({ status: 0, stdout: text, stderr: "warning" });
    });

    it("preserves an early backend native exit while stdio delays close beyond command expiry", async () => {
        const fixture = backendFixture();
        const execution = runBrokerBackendChild("test-owned-script", "", {
            cwd: temporaryRoot(), timeoutMs: 100, outputLimit: 16, cleanupGraceMs: 50,
            terminateTree: pid => ({ pid: pid!, attempted: true, ok: true, signal: "SIGKILL", platform: process.platform }),
        });
        await new Promise<void>(resolve => setImmediate(resolve));
        fixture.child.stdout.emit("data", Buffer.from("effect-observed"));
        fixture.setNow(30);
        fixture.child.exitCode = 7;
        fixture.child.emit("exit", 7, null);
        fixture.setNow(100);
        await vi.advanceTimersByTimeAsync(100);
        fixture.setNow(101);
        fixture.child.emit("close", 7, null);
        const result = await execution;
        expect(result).toMatchObject({ status: 7, stdout: "effect-observed", timedOut: false });
        expect(result.error).toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each([false, true])("awaits backend initial identity after deadline and saved close without accepting late output (primary rejection=%s)", async rejected => {
        const fixture = backendFixture();
        const identity = brokerNativeGate<null>();
        backendNative.identity = () => identity.result;
        const inspect = vi.fn();
        backendNative.inspect = inspect;
        const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
        let settled = false;
        const execution = runBrokerBackendChild("test-owned-script", "", {
            cwd: temporaryRoot(), timeoutMs: 100, outputLimit: 16, cleanupGraceMs: 50,
        }).then(result => {settled = true; return result;});
        fixture.child.stdout.emit("data", Buffer.from("before"));
        if (rejected) fixture.child.emit("error", new Error("native-primary-before-identity"));
        fixture.setNow(101);
        fixture.child.stderr.emit("data", Buffer.from("PRIVATE-LATE-OUTPUT".repeat(4)));
        await vi.advanceTimersByTimeAsync(100);
        fixture.child.exitCode = 0;
        fixture.child.emit("close", 0, null);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(settled, "backend close must await its initial native observation").toBe(false);
        expect(inspect).not.toHaveBeenCalled();
        expect(kill).not.toHaveBeenCalled();
        // The native adapter returns no authority for an observation completing
        // after its captured command allowance, even if the OS query succeeded.
        identity.release(null);
        const result = await execution;
        expect(result).toMatchObject({stdout: "before", stderr: "", timedOut: !rejected,
            cleanup: {attempted: false, ok: false, error: "spawned-process-identity-missing"}});
        expect(result.error?.message).toContain(rejected ? "native-primary-before-identity" : "timed out");
        expect(inspect).not.toHaveBeenCalled();
        expect(kill).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("never bypasses worker process identity fencing with a direct child kill", async () => {
        const fixture = await generatedRunnerFixture({ platform: "linux", missingIdentity: true });
        for (let index = 0; index < 5 && !fixture.result(); index += 1) fixture.runNextTimer();
        expect(fixture.result()).toMatchObject({ cleanup: { attempted: false, ok: false } });
        expect(fixture.signals).toEqual([]);
        expect(fixture.child.kill).not.toHaveBeenCalled();
    });

    it("captures the exact Windows handle token with legacy and reduced identity probe budgets", () => {
        const script = boundedProviderCommandRunnerScript();
        const identityFunction = script.slice(script.indexOf("function processIdentity("), script.indexOf("function publishIdentity"));
        const handleToken = "2026-10-02T02:11:08.7160248Z";
        const cimToken = "2026-10-02T02:11:08.7160240Z";
        const commandLine = "node provider.js";
        const requests: number[] = [];
        const context = {
            process: { platform: "win32" },
            payload: { windowsPowerShellPath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" },
            createHash,
            spawnSync: (_file: string, args: string[], options: { timeout: number }) => {
                requests.push(options.timeout);
                return {
                status: 0,
                stdout: JSON.stringify({
                    startToken: args.at(-1)?.includes("$H.StartTime.ToUniversalTime().ToString('o')") ? handleToken : cimToken,
                    commandLine,
                }),
                };
            },
        };
        const observed = runInNewContext(`${identityFunction}; processIdentity(42)`, context);
        expect(observed).toEqual({ pid: 42, startToken: `windows:${handleToken}`, commandHash: createHash("sha256").update(commandLine).digest("hex") });
        expect(requests).toEqual([5000]);
        expect(runInNewContext(`${identityFunction}; processIdentity(42, () => 37.8)`, context)).toEqual(observed);
        expect(requests).toEqual([5000, 37]);
    });

    it.each([false, true])("holds Windows initial identity publication through expiry and a saved close (primary rejection=%s)", async rejected => {
        const fixture = await generatedRunnerFixture({admission: [100, 400], holdInitialIdentity: true});
        expect(fixture.admission?.[0]).toBe(4);
        expect(fixture.child.stdout.listenerCount("data")).toBe(1);
        expect([...fixture.timers.values()].some(timer => timer.at === 100)).toBe(true);
        fixture.child.stdout.emit("data", Buffer.from("before"));
        if (rejected) fixture.child.emit("error", new Error("native-primary-before-identity"));
        const firstFailure = fixture.failureBytes();
        fixture.advance(101);
        fixture.child.stdout.emit("data", Buffer.from("PRIVATE-LATE-OUTPUT".repeat(4)));
        fixture.runNextTimer();
        fixture.close(0);
        expect(fixture.result(), "close must await the initial native observation").toBeUndefined();
        expect(fixture.admission?.[0]).toBe(4);
        expect(fixture.nativeRequests).toHaveLength(1);
        expect(fixture.child.kill).not.toHaveBeenCalled();
        await fixture.releaseIdentity();
        expect(fixture.admission?.[0]).toBe(5);
        expect(fixture.publishedIdentity()).toBeUndefined();
        expect(fixture.result()).toMatchObject({stdout: "before", outputLimitExceeded: false, timedOut: !rejected,
            cleanup: {attempted: false, ok: false, error: "spawned-process-identity-missing"}});
        if (rejected) {
            const primaryError = JSON.parse(firstFailure!.toString("utf8")).error;
            expect(primaryError).toContain("native-primary-before-identity");
            expect(fixture.result().error).toBe(primaryError + "; process-tree cleanup failed: spawned-process-identity-missing");
            expect(fixture.failureBytes()).toEqual(firstFailure);
        }
        expect(fixture.nativeRequests.filter(request => request.env?.CCC_WINDOWS_TERMINATE_PID)).toEqual([]);
        expect(fixture.signals).toEqual([]);
        expect(fixture.child.kill).not.toHaveBeenCalled();
        expect(fixture.timers.size).toBe(0);
    });

    it.each([false, true])("uses a late initial Windows identity only to clean up its still-live child (primary rejection=%s)", async rejected => {
        const fixture = await generatedRunnerFixture({admission: [100, 400], holdInitialIdentity: true});
        expect(fixture.nativeRequests[0].timeout).toBe(400);
        fixture.child.stdout.emit("data", Buffer.from("before"));
        if (rejected) fixture.child.emit("error", new Error("native-primary-before-identity"));
        const firstFailure = fixture.failureBytes();
        fixture.advance(150);
        fixture.runNextTimer();
        fixture.child.stdout.emit("data", Buffer.from("PRIVATE-LATE-OUTPUT"));
        expect(fixture.nativeRequests).toHaveLength(1);
        await fixture.releaseIdentity();
        expect(fixture.publishedIdentity()).toMatchObject({pid: 7001, startToken: "windows:2026-10-02T02:11:08.7160248Z"});
        expect(fixture.admission?.[0]).toBe(5);
        const termination = fixture.nativeRequests[1];
        expect(termination.args).toEqual(["-WindowStyle", "Hidden", "-NoProfile", "-NonInteractive", "-Command", windowsProcesses.windowsHandleBoundTerminationScript(true)]);
        // A quarter of what is left stays for the end of the own child, should the helper take too long.
        expect(termination.timeout).toBe(188);
        expect(termination.env).toMatchObject({CCC_WINDOWS_TERMINATE_PID: "7001", CCC_WINDOWS_TERMINATE_TIMEOUT_MS: "188",
            CCC_WINDOWS_TERMINATE_START_TOKEN: "windows:2026-10-02T02:11:08.7160248Z",
            CCC_WINDOWS_TERMINATE_COMMAND_HASH: createHash("sha256").update("node provider.js").digest("hex")});
        expect(fixture.terminatedPids).toEqual([7001]);
        expect(fixture.child.stdin.end).not.toHaveBeenCalled();
        fixture.runNextTimer();
        const result = fixture.result();
        expect(result).toMatchObject({status: null, stdout: "before", timedOut: !rejected, outputLimitExceeded: false,
            error: expect.stringContaining(rejected ? "native-primary-before-identity" : "timed out"),
            cleanup: {pid: 7001, attempted: true, ok: true}});
        if (rejected) expect(fixture.failureBytes()).toEqual(firstFailure);
        fixture.close(0);
        expect(fixture.result()).toEqual(result);
        expect(fixture.nativeRequests).toHaveLength(2);
        expect(fixture.signals).toEqual([]);
        expect(fixture.child.kill).not.toHaveBeenCalled();
        expect(fixture.timers.size).toBe(0);
    });

    it.each(["exit-before-close", "completion-expired", "identity-error", "identity-missing", "identity-malformed"] as const)("refuses a late initial identity after %s", async refusal => {
        const fixture = await generatedRunnerFixture({admission: [100, 400], holdInitialIdentity: true,
            initialIdentityError: refusal === "identity-error", missingIdentity: refusal === "identity-missing",
            malformedIdentity: refusal === "identity-malformed"});
        if (refusal === "exit-before-close") fixture.exit(7);
        fixture.advance(refusal === "completion-expired" ? 401 : 150);
        fixture.runNextTimer();
        await fixture.releaseIdentity();
        expect(fixture.publishedIdentity()).toBeUndefined();
        expect(fixture.nativeRequests).toHaveLength(1);
        expect(fixture.terminatedPids).toEqual([]);
        expect(fixture.child.stdin.end).not.toHaveBeenCalled();
        for (let index = 0; index < 3 && !fixture.result(); index += 1) fixture.runNextTimer();
        expect(fixture.result()).toMatchObject({status: refusal === "exit-before-close" ? 7 : null,
            timedOut: refusal !== "exit-before-close", cleanup: {attempted: false, ok: false, error: "spawned-process-identity-missing"}});
        expect(fixture.signals).toEqual([]);
        // No number is trusted then. Only the handle of the own child, which can mean no other process.
        expect(fixture.child.kill.mock.calls).toEqual(refusal === "exit-before-close" ? [] : [["SIGKILL"]]);
        expect(fixture.timers.size).toBe(0);
    });

    it.each(["deadline", "native rejection", "overflow"] as const)("retains timely Windows identity for one qualified cleanup after %s", async failure => {
        const fixture = await generatedRunnerFixture({admission: [100, 400], holdInitialIdentity: true});
        fixture.advance(20);
        await fixture.releaseIdentity();
        expect(fixture.publishedIdentity()).toMatchObject({pid: 7001, startToken: "windows:2026-10-02T02:11:08.7160248Z"});
        expect(fixture.admission?.[0]).toBe(5);
        fixture.child.stdout.emit("data", Buffer.from("before"));
        if (failure === "native rejection") fixture.child.emit("error", new Error("native-primary-before-expiry"));
        if (failure === "overflow") fixture.child.stdout.emit("data", Buffer.from("x".repeat(32)));
        const firstFailure = fixture.failureBytes();
        fixture.advance(81);
        fixture.child.stdout.emit("data", Buffer.from("PRIVATE-LATE-OUTPUT".repeat(4)));
        fixture.close(0);
        const result = fixture.result();
        expect(result).toMatchObject({timedOut: failure === "deadline", cleanup: {pid: 7001, attempted: true, ok: true}});
        expect(result.stdout).not.toContain("PRIVATE-LATE-OUTPUT");
        expect(result.stdout).toBe(failure === "overflow" ? "before" + "x".repeat(10) : "before");
        expect(result.outputLimitExceeded).toBe(failure === "overflow");
        if (failure !== "deadline") {
            expect(result.error).toContain(failure === "overflow" ? "ENOBUFS" : "native-primary-before-expiry");
            expect(fixture.failureBytes()).toEqual(firstFailure);
        }
        expect(fixture.nativeRequests.filter(request => request.env?.CCC_WINDOWS_TERMINATE_PID)).toHaveLength(1);
        expect(fixture.nativeRequests[1].timeout).toBeLessThanOrEqual(400 - (failure === "overflow" ? 20 : 101));
        expect(fixture.signals).toEqual([]);
        expect(fixture.child.kill).not.toHaveBeenCalled();
        expect(fixture.timers.size).toBe(0);
    });

    it.each([0, 10])("shares admitted command and completion durations across transport, identity, termination and grace (transport %sms)", async grantDelayMs => {
        const fixture = await generatedRunnerFixture({ admission: [40, 100], grantDelayMs, identityCostMs: 10, qualificationCostMs: 10, terminationCostMs: 25, cleanupGraceMs: 80 });
        expect(fixture.spawns).toHaveLength(1);
        expect(fixture.nativeRequests[0].timeout).toBe(100 - grantDelayMs);
        expect([...fixture.timers.values()].some(timer => timer.at === 40)).toBe(true);
        fixture.runNextTimer();
        expect(fixture.nativeRequests[1].timeout).toBe(45);
        const termination = fixture.nativeRequests.find(request => request.env?.CCC_WINDOWS_TERMINATE_PID);
        expect(termination?.timeout).toBe(45);
        expect(Number(termination?.env?.CCC_WINDOWS_TERMINATE_TIMEOUT_MS)).toBe(45);
        expect(fixture.nativeRequests).toHaveLength(2); // Initial capture plus one atomic qualified helper.
        expect(fixture.terminatedPids).toEqual([7001]);
        expect([...fixture.timers.values()].some(timer => timer.delay === 25)).toBe(true);
        fixture.runNextTimer();
        expect(fixture.result()).toMatchObject({ status: null, timedOut: true, cleanup: { attempted: true, ok: true } });
        expect(fixture.timers.size).toBe(0);
    });

    it("refuses a positive grant consumed by request-to-receive transport delay before any native work", async () => {
        const fixture = await generatedRunnerFixture({ admission: [40, 100], grantDelayMs: 41 });
        expect(fixture.spawns).toEqual([]);
        expect(fixture.nativeRequests).toEqual([]);
        expect(fixture.result()).toMatchObject({ status: null, timedOut: true });
    });

    it.each(["before-request", "after-grant"] as const)("prevents native spawn when admission is cancelled %s", async cancel => {
        const fixture = await generatedRunnerFixture({ admission: [40, 100], cancel });
        expect(fixture.spawns).toEqual([]);
        expect(fixture.nativeRequests).toEqual([]);
        expect(fixture.signals).toEqual([]);
        expect(fixture.result()).toMatchObject({ status: null, timedOut: true });
    });

    it("prevents dispatch when parent revocation wins the atomic claim race", async () => {
        const fixture = await generatedRunnerFixture({ admission: [100, 400], cancel: "before-claim" });
        expect(fixture.admission?.[0]).toBe(-1);
        expect(fixture.spawns).toEqual([]);
        expect(fixture.nativeRequests).toEqual([]);
        expect(fixture.result()).toMatchObject({ status: null, timedOut: true });
    });

    it("retains an in-flight dispatch claim until cancelled native spawn publishes its saved identity", async () => {
        const fixture = await generatedRunnerFixture({ admission: [100, 400], cancel: "during-spawn" });
        expect(fixture.dispatchStates).toEqual([4]);
        expect(fixture.control[2]).toBe(7001);
        expect(fixture.publishedIdentity()).toMatchObject({ pid: 7001, startToken: "windows:2026-10-02T02:11:08.7160248Z" });
        expect(fixture.admission?.[0]).toBe(5);
        expect(fixture.child.stdin.end).not.toHaveBeenCalled();
        for (let index = 0; index < 5 && !fixture.result(); index += 1) fixture.runNextTimer();
        expect(fixture.result()).toMatchObject({ timedOut: true });
    });

    it("acknowledges the dispatch claim when native spawn throws synchronously", async () => {
        const fixture = await generatedRunnerFixture({ admission: [100, 400], spawnError: true });
        expect(fixture.dispatchStates).toEqual([4]);
        expect(fixture.admission?.[0]).toBe(5);
        expect(fixture.nativeRequests).toEqual([]);
        expect(fixture.result()).toMatchObject({ status: null, error: expect.stringContaining("native-spawn-threw"), timedOut: false });
    });

    it.each([[0, 100], [40, 0], [-1, 100], [40, -1]])("refuses malformed admission durations %j", async (command, completion) => {
        const fixture = await generatedRunnerFixture({ admission: [command, completion] });
        expect(fixture.spawns).toEqual([]);
        expect(fixture.nativeRequests).toEqual([]);
        expect(fixture.result()?.status).toBeNull();
    });

    it.each([2, 3])("refuses a pre-existing or already consumed admission grant (%s)", async admissionState => {
        const fixture = await generatedRunnerFixture({ admission: [40, 100], admissionState });
        expect(fixture.spawns).toEqual([]);
        expect(fixture.nativeRequests).toEqual([]);
        expect(fixture.result()?.status).toBeNull();
    });

    it("refuses effects when native helper qualification consumes the completion allowance", async () => {
        const fixture = await generatedRunnerFixture({ admission: [40, 45], identityCostMs: 10, qualificationCostMs: 10 });
        for (let index = 0; index < 5 && !fixture.result(); index += 1) fixture.runNextTimer();
        expect(fixture.nativeRequests[1].timeout).toBe(4);
        expect(fixture.nativeRequests.filter(request => request.env?.CCC_WINDOWS_TERMINATE_PID)).toHaveLength(1);
        expect(fixture.terminatedPids).toEqual([]);
        expect(fixture.signals).toEqual([]);
        expect(fixture.result()).toMatchObject({ status: null, timedOut: true,
            cleanup: { attempted: false, ok: false, error: "spawned-process-identity-unavailable" } });
    });

    it("does not accept a successful native helper result received after completion expiry", async () => {
        const fixture = await generatedRunnerFixture({admission: [40, 100], terminationCostMs: 61});
        fixture.runNextTimer();
        expect(fixture.nativeRequests).toHaveLength(2);
        expect(fixture.nativeRequests[1].timeout).toBe(45);
        expect(fixture.terminatedPids).toEqual([7001]); // Native effects alone do not establish timely completion.
        fixture.runNextTimer();
        expect(fixture.result()).toMatchObject({status: null, timedOut: true,
            cleanup: {attempted: true, ok: false, error: "process-termination-timeout"}});
        expect(fixture.signals).toEqual([]);
        expect(fixture.child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
    });

    it("refuses a late successful native close without losing observed output", async () => {
        const fixture = await generatedRunnerFixture();
        fixture.child.stdout.emit("data", Buffer.from("effect-observed"));
        fixture.advance(101);
        fixture.close(0);
        expect(fixture.result()).toMatchObject({ stdout: "effect-observed", timedOut: true });
    });

    it("keeps genuine native rejection primary when its close arrives after command expiry", async () => {
        const fixture = await generatedRunnerFixture({ admission: [100, 400], cleanupGraceMs: 200 });
        fixture.child.emit("error", new Error("native-spawn-rejected"));
        const firstFailure = fixture.failureBytes();
        expect(JSON.parse(firstFailure!.toString("utf8"))).toMatchObject({ error: expect.stringContaining("native-spawn-rejected") });
        fixture.child.stderr.emit("data", Buffer.from("x".repeat(32)));
        fixture.advance(101);
        fixture.runNextTimer();
        fixture.close(1);
        expect(fixture.result()).toMatchObject({ status: 1, error: expect.stringContaining("native-spawn-rejected"), timedOut: false });
        expect(fixture.failureBytes()).toEqual(firstFailure);
    });

    it("retains overflow while cleanup crosses command expiry and bounds final observation", async () => {
        const fixture = await generatedRunnerFixture({ admission: [100, 400], identityCostMs: 10, cleanupGraceMs: 200 });
        fixture.child.stdout.emit("data", Buffer.from("x".repeat(32)));
        const firstFailure = fixture.failureBytes();
        expect(JSON.parse(firstFailure!.toString("utf8"))).toMatchObject({ error: expect.stringContaining("ENOBUFS"), outputLimitExceeded: true });
        fixture.advance(150);
        fixture.runNextTimer();
        fixture.close(0);
        expect(fixture.result()).toMatchObject({ error: expect.stringContaining("ENOBUFS"), outputLimitExceeded: true, timedOut: false });
        expect(Buffer.byteLength(fixture.result().stdout)).toBe(16);
        expect(fixture.timers.size).toBe(0);
        expect(fixture.failureBytes()).toEqual(firstFailure);
    });

    it("publishes an early native exit once and preserves it while stdio delays close past command expiry", async () => {
        const fixture = await generatedRunnerFixture({ admission: [100, 400] });
        fixture.child.stdout.emit("data", Buffer.from("effect-observed"));
        fixture.advance(30);
        fixture.exit(7);
        const firstFailure = fixture.failureBytes();
        expect(JSON.parse(firstFailure!.toString("utf8"))).toEqual({ status: 7, signal: null });
        fixture.advance(70);
        fixture.runNextTimer();
        fixture.advance(1);
        fixture.close(7);
        expect(fixture.result()).toMatchObject({ status: 7, stdout: "effect-observed", timedOut: false });
        expect(fixture.result().error).toBeUndefined();
        expect(fixture.failureBytes()).toEqual(firstFailure);
        expect(fixture.timers.size).toBe(0);
    });

    it.each(["missing", "changed"])("refuses native termination for %s saved identity", async kind => {
        const fixture = await generatedRunnerFixture({ missingIdentity: kind === "missing", changedIdentity: kind === "changed" });
        fixture.runNextTimer();
        expect(fixture.nativeRequests.filter(request => request.env?.CCC_WINDOWS_TERMINATE_PID)).toHaveLength(kind === "changed" ? 1 : 0);
        expect(fixture.terminatedPids).toEqual([]);
        expect(fixture.signals).toEqual([]);
        for (let index = 0; index < 5 && !fixture.result(); index += 1) fixture.runNextTimer();
        expect(fixture.result()).toMatchObject({ cleanup: { attempted: false, ok: false,
            error: kind === "changed" ? "spawned-process-identity-mismatch" : "spawned-process-identity-missing" } });
    });

    it.each([false, true])("accounts real Worker startup before %s asynchronous invocation", async asynchronous => {
        const root = temporaryRoot();
        const readyFile = join(root, "startup-effect.ready");
        workerFixture.delayMs = 1800;
        const command = {
            mode: "exec" as const, provider: "startup-allowance-provider", executable: process.execPath,
            args: ["-e", `require('node:fs').writeFileSync(${JSON.stringify(readyFile)}, String(process.pid)); setTimeout(() => process.stdout.write('too-late'), 2700);`],
            cwd: root,
        };
        const result = asynchronous
            ? await defaultProviderCommandRunnerAsync(command, { timeoutMs: 3900, outputLimit: 1024 })
            : defaultProviderCommandRunner(command, { timeoutMs: 3900, outputLimit: 1024 });
        try {
            expect(result, JSON.stringify(result)).toMatchObject({ timedOut: true });
            expect(result.stdout, JSON.stringify({result, workerStartupMs: workerFixture.delayMs, deadlineMs: 3900})).not.toContain("too-late");
            await expectProcessTreeExit(readyFile);
        } finally {
            await cleanupOwnedProcesses(readyFile, result.cleanup?.pid);
        }
    });

    it.each([false, true])("prevents a Worker admitted after command expiry from spawning (%s async)", async asynchronous => {
        const root = temporaryRoot();
        const effectFile = join(root, "forbidden-startup-effect");
        workerFixture.delayMs = 300;
        const command = {
            mode: "exec" as const, provider: "expired-admission-provider", executable: process.execPath,
            args: ["-e", `require('node:fs').writeFileSync(${JSON.stringify(effectFile)}, 'forbidden')`],
            cwd: root,
        };
        const result = asynchronous
            ? await defaultProviderCommandRunnerAsync(command, { timeoutMs: 100, outputLimit: 1024 })
            : defaultProviderCommandRunner(command, { timeoutMs: 100, outputLimit: 1024 });
        await new Promise(resolve => setTimeout(resolve, 400));
        expect(result, JSON.stringify(result)).toMatchObject({ timedOut: true });
        expect(existsSync(effectFile)).toBe(false);
    });

    it("acknowledges readiness published after synchronous admission without repeatedly busy-waiting", () => {
        workerFixture.replacement = `
            const { workerData } = require('node:worker_threads');
            const control = new Int32Array(workerData.shared,0,4);
            const admission = new Int32Array(workerData.admissionShared,0,5);
            Atomics.store(admission,0,1);
            Atomics.notify(control,0);
            while (Atomics.load(admission,0) === 1) Atomics.wait(admission,0,1,1000);
            if (Atomics.compareExchange(admission,0,2,3) !== 2) throw new Error('test admission was not granted');
            Atomics.store(control,0,2);
            Atomics.notify(control,0);
            setTimeout(() => {
                const encoded=Buffer.from(JSON.stringify({status:0,stdout:'readiness-acknowledged',stderr:'',timedOut:false}));
                new Uint8Array(workerData.shared,16).set(encoded);
                Atomics.store(control,1,encoded.length); Atomics.store(control,0,1); Atomics.notify(control,0);
            },50);
        `;
        const actualWait = Atomics.wait;
        let staleReadinessWaits = 0;
        vi.spyOn(Atomics, "wait").mockImplementation(((array: Int32Array, index: number, expected: number, timeout?: number) => {
            if (expected === 0 && Atomics.load(array, index) === 2) staleReadinessWaits += 1;
            return actualWait(array, index, expected, timeout);
        }) as typeof Atomics.wait);
        const result = defaultProviderCommandRunner({
            mode: "exec", provider: "readiness-race-provider", executable: process.execPath, args: [],
        }, { timeoutMs: 2000, wrapperTimeoutMs: 2500, outputLimit: 32 });
        expect(result).toMatchObject({ status: 0, stdout: "readiness-acknowledged", timedOut: false });
        expect(staleReadinessWaits).toBeLessThanOrEqual(1);
    });

    it.runIf(process.platform !== "win32").each([false, true])("waits for in-flight identity publication under captured fallback time (%s async)", async asynchronous => {
        workerFixture.replacement = claimedWorkerScript(true);
        const remainingAtCleanup: number[] = [];
        backendNative.inspect = (expected, pid, nativeOptions) => {
            expect(expected).toMatchObject({ pid: 7101, startToken: "linux:100", commandHash: "a".repeat(64) });
            expect(pid).toBe(7101);
            remainingAtCleanup.push((nativeOptions as { remainingMs: () => number }).remainingMs());
            return { status: "match" };
        };
        const signal = vi.spyOn(process, "kill").mockImplementation(() => true);
        const actualWait = Atomics.wait;
        const claimWaits: number[] = [];
        vi.spyOn(Atomics, "wait").mockImplementation(((array: Int32Array, index: number, expected: number, timeout?: number) => {
            if (array.buffer === workerFixture.data?.admissionShared && expected === 4) claimWaits.push(timeout!);
            return actualWait(array, index, expected, timeout);
        }) as typeof Atomics.wait);
        const command = { mode: "exec" as const, provider: "in-flight-publication-provider", executable: process.execPath, args: [] };
        let result;
        if (asynchronous) {
            let settled = false;
            const execution = defaultProviderCommandRunnerAsync(command, {
                timeoutMs: 30000, wrapperTimeoutMs: 1000, cleanupGraceMs: 50, outputLimit: 32,
            }).then(value => { settled = true; return value; });
            const until = Date.now() + 60000;
            while (Date.now() < until) {
                const admission = workerFixture.data && new Int32Array(workerFixture.data.admissionShared, 0, 5);
                if (admission?.[0] === 4 && admission[3] === 1) break;
                if (settled) break;
                await new Promise(resolve => setTimeout(resolve, 5));
            }
            const admission = new Int32Array(workerFixture.data!.admissionShared, 0, 5);
            expect(admission[0]).toBe(4);
            expect(admission[3]).toBe(1);
            await new Promise(resolve => setTimeout(resolve, 10));
            expect(settled).toBe(false);
            expect(signal).not.toHaveBeenCalled();
            result = await execution;
            expect(claimWaits).toEqual([]);
        } else {
            result = defaultProviderCommandRunner(command, {
                timeoutMs: 30000, wrapperTimeoutMs: 1000, cleanupGraceMs: 50, outputLimit: 32,
            });
            expect(claimWaits.length).toBeGreaterThan(0);
            expect(claimWaits.every(duration => duration > 0 && duration <= 15050)).toBe(true);
        }
        expect(result).toMatchObject({
            timedOut: true, error: "device-lab provider wrapper timed out after 1000ms",
            cleanup: { pid: 7101, attempted: true, ok: true },
        });
        expect(remainingAtCleanup).toHaveLength(1);
        expect(remainingAtCleanup[0]).toBeGreaterThan(14000);
        expect(remainingAtCleanup[0]).toBeLessThan(15000);
        expect(signal).toHaveBeenCalledWith(-7101, "SIGKILL");
    });

    it.each([false, true])("keeps unresolved in-flight publication unconfirmed when captured fallback expires (%s async)", async asynchronous => {
        workerFixture.replacement = claimedWorkerScript(false);
        const actualNow = performance.now.bind(performance);
        let offset = 0;
        let exhausted = false;
        vi.spyOn(performance, "now").mockImplementation(() => {
            const admission = workerFixture.data && new Int32Array(workerFixture.data.admissionShared, 0, 5);
            if (!exhausted && admission?.[0] === 4 && admission[3] === 1) {
                exhausted = true;
                offset += 15051;
            }
            return actualNow() + offset;
        });
        const inspection = vi.fn(() => ({ status: "match" }));
        backendNative.inspect = inspection;
        const signal = vi.spyOn(process, "kill").mockImplementation(() => true);
        const command = { mode: "exec" as const, provider: "unconfirmed-publication-provider", executable: process.execPath, args: [] };
        const startedAt = actualNow();
        const result = asynchronous
            ? await defaultProviderCommandRunnerAsync(command, { timeoutMs: 30000, wrapperTimeoutMs: 1000, cleanupGraceMs: 50, outputLimit: 32 })
            : defaultProviderCommandRunner(command, { timeoutMs: 30000, wrapperTimeoutMs: 1000, cleanupGraceMs: 50, outputLimit: 32 });
        expect(exhausted).toBe(true);
        expect(actualNow() - startedAt).toBeLessThan(2500);
        expect(result).toMatchObject({ timedOut: true, status: null, cleanup: { attempted: false, ok: false } });
        expect(inspection).not.toHaveBeenCalled();
        expect(signal).not.toHaveBeenCalled();
    });

    it.each([false, true])("keeps invalid Worker transport primary and fences malformed identity (%s async)", async asynchronous => {
        workerFixture.replacement = `
            const { workerData, parentPort } = require('node:worker_threads');
            const control = new Int32Array(workerData.shared, 0, 4);
            const identity = Buffer.from(JSON.stringify({pid:7003,startToken:'linux:100',commandHash:'invalid'}));
            new Uint8Array(workerData.identityShared).set(identity);
            Atomics.store(control,3,identity.length); Atomics.store(control,2,7003);
            new Uint8Array(workerData.shared,16).set(Buffer.from('{invalid'));
            Atomics.store(control,1,8); Atomics.store(control,0,1); Atomics.notify(control,0);
            parentPort.postMessage({done:true});
        `;
        const signal = vi.spyOn(process, "kill").mockImplementation(() => true);
        const command = { mode: "exec" as const, provider: "invalid-transport-provider", executable: process.execPath, args: [] };
        const result = asynchronous
            ? await defaultProviderCommandRunnerAsync(command, { timeoutMs: 1000, outputLimit: 16 })
            : defaultProviderCommandRunner(command, { timeoutMs: 1000, outputLimit: 16 });
        expect(result).toMatchObject({ status: null, error: "device-lab provider runner returned invalid output" });
        expect(result.timedOut).not.toBe(true);
        expect(signal).not.toHaveBeenCalled();
    });

    it.each([false, true])("rechecks late successful Worker transport at the parent boundary (%s async)", async asynchronous => {
        workerFixture.replacement = `
            const { workerData, parentPort } = require('node:worker_threads');
            setTimeout(() => {
                const control=new Int32Array(workerData.shared,0,4);
                const encoded=Buffer.from(JSON.stringify({status:0,stdout:'effect-observed',stderr:'',timedOut:false}));
                new Uint8Array(workerData.shared,16).set(encoded);
                Atomics.store(control,1,encoded.length); Atomics.store(control,0,1); Atomics.notify(control,0);
                parentPort.postMessage({done:true});
            },200);
        `;
        const signal = vi.spyOn(process, "kill").mockImplementation(() => true);
        const command = { mode: "exec" as const, provider: "late-transport-provider", executable: process.execPath, args: [] };
        const result = asynchronous
            ? await defaultProviderCommandRunnerAsync(command, { timeoutMs: 150, wrapperTimeoutMs: 1000, outputLimit: 32 })
            : defaultProviderCommandRunner(command, { timeoutMs: 150, wrapperTimeoutMs: 1000, outputLimit: 32 });
        expect(result).toMatchObject({ timedOut: true });
        expect(signal).not.toHaveBeenCalled();
    });

    it.each([false, true])("retains an established Worker failure through explicit wrapper expiry (%s async)", async asynchronous => {
        workerFixture.replacement = `
            const { workerData } = require('node:worker_threads');
            const failure = Buffer.from(JSON.stringify({error:'native-spawn-rejected',outputLimitExceeded:false}));
            new Uint8Array(workerData.admissionShared,20).set(failure);
            Atomics.store(new Int32Array(workerData.admissionShared,0,5),4,failure.length);
            setInterval(() => {},1000);
        `;
        const signal = vi.spyOn(process, "kill").mockImplementation(() => true);
        const command = { mode: "exec" as const, provider: "primary-failure-provider", executable: process.execPath, args: [] };
        const result = asynchronous
            ? await defaultProviderCommandRunnerAsync(command, { timeoutMs: 30000, wrapperTimeoutMs: 150, outputLimit: 16 })
            : defaultProviderCommandRunner(command, { timeoutMs: 30000, wrapperTimeoutMs: 150, outputLimit: 16 });
        expect(result.error).toMatch(/^native-spawn-rejected; device-lab provider wrapper timed out after 150ms/);
        expect(result.outputLimitExceeded).toBe(false);
        expect(signal).not.toHaveBeenCalled();
    });

    it.each([false, true])("uses only captured parent fallback time after a shorter wrapper expires (%s async)", async asynchronous => {
        const startToken = process.platform === "win32" ? "windows:638000000000000000" : "linux:100";
        workerFixture.replacement = `
            const { workerData } = require('node:worker_threads');
            const control = new Int32Array(workerData.shared,0,4);
            const identity=Buffer.from(JSON.stringify({pid:7004,startToken:${JSON.stringify(startToken)},commandHash:'${"a".repeat(64)}'}));
            new Uint8Array(workerData.identityShared).set(identity);
            Atomics.store(control,3,identity.length); Atomics.store(control,2,7004);
            setInterval(() => {},1000);
        `;
        const actualNow = performance.now.bind(performance);
        let offset = 0;
        // The runner reads the clock first when it is called. Its timer may fire a little early, so compare with that start.
        let startedAt: number | undefined;
        vi.spyOn(performance, "now").mockImplementation(() => {
            const now = actualNow() + offset;
            startedAt ??= now;
            return now;
        });
        const captured = () => startedAt! + 150 + 15000 + 50 - actualNow() - offset;
        const remainders: number[] = [];
        const allowed: number[] = [];
        let inspections = 0;
        backendNative.inspect = (_expected, _pid, nativeOptions) => {
            const remainingMs = (nativeOptions as { remainingMs?: () => number }).remainingMs;
            allowed.push(captured());
            remainders.push(remainingMs?.() ?? Number.NaN);
            allowed.push(captured());
            if (inspections++ === 0) offset += 14900;
            remainders.push(remainingMs?.() ?? Number.NaN);
            return { status: "match", current: _expected };
        };
        // Windows requalifies the same identity before its handle-bound native
        // termination. Keep every native boundary mocked for this synthetic PID.
        vi.spyOn(runtimeIdentities, "readDeviceRuntimeProcessStartToken").mockReturnValue(startToken);
        const terminate = vi.spyOn(windowsProcesses, "terminateWindowsProcessByStartToken")
            .mockImplementation(pid => ({ok: true, pid, status: 0}));
        const terminateAsync = vi.spyOn(windowsProcesses, "terminateWindowsProcessByStartTokenAsync")
            .mockImplementation(async pid => ({ok: true, pid, status: 0}));
        const signal = vi.spyOn(process, "kill").mockImplementation(() => true);
        startedAt = undefined;
        const command = { mode: "exec" as const, provider: "captured-fallback-provider", executable: process.execPath, args: [] };
        const result = asynchronous
            ? await defaultProviderCommandRunnerAsync(command, { timeoutMs: 30000, wrapperTimeoutMs: 150, cleanupGraceMs: 50, outputLimit: 16 })
            : defaultProviderCommandRunner(command, { timeoutMs: 30000, wrapperTimeoutMs: 150, cleanupGraceMs: 50, outputLimit: 16 });
        expect(result).toMatchObject({ timedOut: true, error: "device-lab provider wrapper timed out after 150ms" });
        expect(remainders).toHaveLength(process.platform === "win32" ? 4 : 2);
        expect(remainders[0]).toBeLessThanOrEqual(allowed[0]);
        expect(remainders[0]).toBeGreaterThan(allowed[1] - 1);
        expect(remainders[1]).toBeGreaterThan(0);
        expect(remainders[1]).toBeLessThanOrEqual(allowed[1] - 14900);
        for (let index = 2; index < remainders.length; index++) {
            expect(remainders[index]).toBeGreaterThan(0);
            expect(remainders[index]).toBeLessThanOrEqual(remainders[index - 1]);
        }
        if (process.platform === "win32") {
            expect(asynchronous ? terminateAsync : terminate).toHaveBeenCalledWith(7004, startToken, 10000, undefined, expect.any(Function));
            expect(signal.mock.calls.some(([, signal]) => signal !== 0)).toBe(false);
        } else expect(signal).toHaveBeenCalledWith(-7004, "SIGKILL");
    });

    it("rejects percent expansion and line breaks in Windows command-shell arguments", () => {
        for (const unsafe of ["%PATH%", "safe\r\nwhoami", "safe\nwhoami"]) {
            expect(() => providerCommandSpawn({
                mode: "exec",
                provider: "test-provider",
                executable: "C:\\tools\\provider.cmd",
                args: [unsafe],
            }, "win32"), unsafe).toThrow(/windows-command-argument-(percent-expansion|newline)-rejected/);
            expect(() => windowsHiddenVbsLauncherScript("C:\\tools\\provider.exe", [unsafe]), unsafe)
                .toThrow(/windows-command-argument-(percent-expansion|newline)-rejected/);
        }
    });

    it("targets the POSIX process group instead of only the wrapper pid", () => {
        const signals: Array<{ pid: number; signal: NodeJS.Signals }> = [];
        const cleanup = terminateBrokerSpawnedProcessTree(321, {
            platform: "linux",
            kill: (pid, signal) => signals.push({ pid, signal }),
        });

        expect(cleanup).toMatchObject({ attempted: true, ok: true, pid: 321, platform: "linux" });
        expect(signals).toEqual([{ pid: -321, signal: "SIGKILL" }]);
    });

    it("requests recursive Windows tree termination", () => {
        const pids: number[] = [];
        const cleanup = terminateBrokerSpawnedProcessTree(654, {
            platform: "win32",
            terminateWindowsTree: (pid) => {
                pids.push(pid);
                return { attempted: true, ok: true };
            },
        });

        expect(cleanup).toMatchObject({ attempted: true, ok: true, pid: 654, platform: "win32" });
        expect(pids).toEqual([654]);
    });

    it("passes the verified Windows start token into the default tree terminator", () => {
        const source = terminateBrokerSpawnedProcessTree.toString();
        expect(source).toContain("options.expectedIdentity?.startToken");
        expect(source).not.toContain("terminateWindowsProcessTree(value, undefined, true)");
    });

    it("refuses process-tree termination when the spawned process identity changed", () => {
        const signals: Array<{ pid: number; signal: NodeJS.Signals }> = [];
        const expectedIdentity = { pid: 777, startToken: "linux:100", commandHash: "a".repeat(64) };
        const cleanup = terminateBrokerSpawnedProcessTree(777, {
            platform: "linux",
            expectedIdentity,
            requireIdentity: true,
            readIdentity: () => ({ ...expectedIdentity, startToken: "linux:200" }),
            kill: (pid, signal) => signals.push({ pid, signal }),
        });

        expect(cleanup).toMatchObject({ attempted: false, ok: false, pid: 777, error: "spawned-process-identity-mismatch" });
        expect(signals).toEqual([]);
    });

    it("terminates a process tree only after matching the spawned process identity", () => {
        const signals: Array<{ pid: number; signal: NodeJS.Signals }> = [];
        const expectedIdentity = { pid: 778, startToken: "linux:100", commandHash: "b".repeat(64) };
        const cleanup = terminateBrokerSpawnedProcessTree(778, {
            platform: "linux",
            expectedIdentity,
            requireIdentity: true,
            readIdentity: () => expectedIdentity,
            kill: (pid, signal) => signals.push({ pid, signal }),
        });

        expect(cleanup).toMatchObject({ attempted: true, ok: true, pid: 778 });
        expect(signals).toEqual([{ pid: -778, signal: "SIGKILL" }]);
    });

    it("prevents a backend descendant from performing late work after timeout", async () => {
        const root = temporaryRoot();
        const readyFile = join(root, "backend-descendant.ready");
        const result = await runBrokerBackendChild(descendantProbeScript(readyFile), "", {
            cwd: root,
            timeoutMs: enoughToStart,
            outputLimit: 1024,
        });

        try {
            expect(result, JSON.stringify(result)).toMatchObject({ timedOut: true, cleanup: { attempted: true, ok: true } });
            await expectProcessTreeExit(readyFile);
        } finally {
            await cleanupOwnedProcesses(readyFile, result.cleanup?.pid);
        }
    });

    it("settles backend execution and reports cleanup failure when descendants retain stdio", async () => {
        const root = temporaryRoot();
        const readyFile = join(root, "backend-cleanup-failure.ready");
        const startedAt = Date.now();
        const result = await runBrokerBackendChild(stdioHoldingDescendantScript(readyFile), "", {
            cwd: root,
            timeoutMs: enoughToStart,
            outputLimit: 1024,
            cleanupGraceMs: 50,
            terminateTree: (pid) => ({
                attempted: true,
                ok: false,
                pid: pid || 0,
                signal: "SIGKILL",
                platform: process.platform,
                error: "injected-tree-kill-failure",
            }),
        });
        const parentPid = Number(result.cleanup?.pid);
        try {
            expect(Date.now() - startedAt).toBeLessThan(enoughToStart + 20000);
            expect(result, JSON.stringify(result)).toMatchObject({
                timedOut: true,
                status: null,
                cleanup: { attempted: true, ok: false, error: "injected-tree-kill-failure" },
            });
            expect(result.error?.message).toContain("process-tree cleanup failed: injected-tree-kill-failure");
            expect(existsSync(readyFile)).toBe(true);
        } finally {
            await cleanupOwnedProcesses(readyFile, parentPid);
        }
    });

    it("prevents a provider descendant from surviving timeout cleanup on every platform", async () => {
        const root = temporaryRoot();
        const readyFile = join(root, "provider-descendant.ready");
        const result = defaultProviderCommandRunner({
            mode: "exec",
            provider: "test-provider",
            executable: process.execPath,
            args: ["-e", descendantProbeScript(readyFile)],
            cwd: root,
        }, { timeoutMs: enoughToStart, outputLimit: 1024 });

        try {
            expect(result, JSON.stringify(result)).toMatchObject({ timedOut: true, cleanup: { attempted: true, ok: true } });
            await expectProcessTreeExit(readyFile);
        } finally {
            await cleanupOwnedProcesses(readyFile, result.cleanup?.pid);
        }
    });

    it("cleans the live provider tree when the Worker wrapper itself times out", async () => {
        const root = temporaryRoot();
        const readyFile = join(root, "provider-wrapper-timeout.ready");
        const result = defaultProviderCommandRunner({
            mode: "exec",
            provider: "test-provider",
            executable: process.execPath,
            args: ["-e", descendantProbeScript(readyFile)],
            cwd: root,
        }, {
            timeoutMs: 30000,
            wrapperTimeoutMs: enoughToStart,
            outputLimit: 1024,
        });

        try {
            expect(result, JSON.stringify(result)).toMatchObject({
                timedOut: true,
                error: `device-lab provider wrapper timed out after ${enoughToStart}ms`,
                cleanup: { attempted: true, ok: true },
            });
            await expectProcessTreeExit(readyFile);
        } finally {
            await cleanupOwnedProcesses(readyFile, result.cleanup?.pid);
        }
    });

    it("identity-fences asynchronous provider cleanup when the Worker wrapper times out", async () => {
        const root = temporaryRoot();
        const readyFile = join(root, "async-provider-wrapper-timeout.ready");
        const result = await defaultProviderCommandRunnerAsync({
            mode: "exec",
            provider: "test-provider",
            executable: process.execPath,
            args: ["-e", descendantProbeScript(readyFile)],
            cwd: root,
        }, {
            timeoutMs: 30000,
            wrapperTimeoutMs: enoughToStart,
            outputLimit: 1024,
        });

        try {
            expect(result, JSON.stringify(result)).toMatchObject({
                timedOut: true,
                error: `device-lab provider wrapper timed out after ${enoughToStart}ms`,
                cleanup: { attempted: true, ok: true },
            });
            await expectProcessTreeExit(readyFile);
        } finally {
            await cleanupOwnedProcesses(readyFile, result.cleanup?.pid);
        }
    });

    it("terminates provider descendants when bounded output overflows", async () => {
        const root = temporaryRoot();
        const readyFile = join(root, "provider-output-overflow.ready");
        const result = defaultProviderCommandRunner({
            mode: "exec",
            provider: "test-provider",
            executable: process.execPath,
            args: ["-e", outputOverflowDescendantScript(readyFile, 64 * 1024)],
            cwd: root,
        }, { timeoutMs: 10000, outputLimit: 1024 });

        try {
            expect(result, JSON.stringify(result)).toMatchObject({
                timedOut: false,
                cleanup: { attempted: true, ok: true },
            });
            expect(result.error).toContain("ENOBUFS");
            expect(Buffer.byteLength(result.stdout || "")).toBeLessThanOrEqual(1024);
            await expectProcessTreeExit(readyFile);
        } finally {
            await cleanupOwnedProcesses(readyFile, result.cleanup?.pid);
        }
    });

    it("carries worst-case JSON-escaped output through the bounded shared transport", () => {
        const outputBytes = 30000;
        const result = defaultProviderCommandRunner({
            mode: "exec",
            provider: "test-provider",
            executable: process.execPath,
            args: ["-e", `process.stdout.write('\\u0000'.repeat(${outputBytes}))`],
        }, { timeoutMs: 10000, outputLimit: outputBytes });

        expect(result, JSON.stringify(result)).toMatchObject({ status: 0, timedOut: false });
        expect(result.error).toBeUndefined();
        expect(Buffer.byteLength(result.stdout || "")).toBe(outputBytes);
        expect(result.stdout).toBe("\u0000".repeat(outputBytes));
    });
});

function brokerNativeGate<T>() {
    let release!: (value: T) => void;
    const result = new Promise<T>(resolve => {release = resolve;});
    return {result, release};
}

describe('asynchronous broker fallback process-tree cleanup', () => {
    it.each(['match', 'reused', 'expired'] as const)('awaits exact native identity and rechecks authority after %s observation', async outcome => {
        const expected = {pid: 778, startToken: 'linux:100', commandHash: 'b'.repeat(64)};
        const gate = brokerNativeGate<typeof expected>();
        const kill = vi.fn();
        let remaining = 200, settled = false;
        const readIdentity = vi.fn(() => gate.result);
        const cleanup = terminateBrokerSpawnedProcessTreeAsync(expected.pid, {platform: 'linux', expectedIdentity: expected, requireIdentity: true,
            readIdentity, remainingMs: () => remaining, kill}).finally(() => {settled = true;});
        try {
            await vi.waitFor(() => expect(readIdentity).toHaveBeenCalledOnce());
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(settled).toBe(false);
            expect(kill).not.toHaveBeenCalled();
            if (outcome === 'expired') remaining = 0;
            gate.release(outcome === 'reused' ? {...expected, startToken: 'linux:101'} : expected);
            if (outcome === 'match') {
                expect(await cleanup).toMatchObject({attempted: true, ok: true, pid: expected.pid});
                expect(kill).toHaveBeenCalledExactlyOnceWith(-expected.pid, 'SIGKILL');
            } else {
                expect(await cleanup).toMatchObject({attempted: false, ok: false,
                    error: outcome === 'reused' ? 'spawned-process-identity-mismatch' : 'spawned-process-identity-unavailable'});
                expect(kill).not.toHaveBeenCalled();
            }
        } finally {gate.release(expected); await cleanup;}
    });

    it('awaits native Windows tree completion after exact identity and preserves a termination refusal', async () => {
        const expected = {pid: 654, startToken: 'windows:2026-10-19T00:00:00.0000000Z', commandHash: 'c'.repeat(64)};
        const gate = brokerNativeGate<{attempted: boolean; ok: boolean; error: string}>();
        const terminateWindowsTree = vi.fn(() => gate.result);
        let settled = false;
        const cleanup = terminateBrokerSpawnedProcessTreeAsync(expected.pid, {platform: 'win32', expectedIdentity: expected, requireIdentity: true,
            readIdentity: async () => expected, terminateWindowsTree}).finally(() => {settled = true;});
        try {
            await vi.waitFor(() => expect(terminateWindowsTree).toHaveBeenCalledExactlyOnceWith(expected.pid));
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(settled).toBe(false);
            gate.release({attempted: false, ok: false, error: 'native-handle-authority-expired'});
            expect(await cleanup).toMatchObject({attempted: false, ok: false, platform: 'win32', error: 'native-handle-authority-expired'});
        } finally {gate.release({attempted: false, ok: false, error: 'fixture-released'}); await cleanup;}
    });

    it('refuses missing captured identity before any asynchronous native observation', async () => {
        const readIdentity = vi.fn(), terminateWindowsTree = vi.fn(), kill = vi.fn();
        expect(await terminateBrokerSpawnedProcessTreeAsync(654, {platform: 'win32', requireIdentity: true, readIdentity, terminateWindowsTree, kill}))
            .toMatchObject({attempted: false, ok: false, error: 'spawned-process-identity-missing'});
        expect(readIdentity).not.toHaveBeenCalled();
        expect(terminateWindowsTree).not.toHaveBeenCalled();
        expect(kill).not.toHaveBeenCalled();
    });

    // The real Worker publishes an exact identity into the real shared transport,
    // then emits both error and exit while the parent's native observation is held.
    // These are runner-boundary tests, not a claim of native Windows execution.
    it.runIf(process.platform !== 'win32').each([false, true])('holds runner settlement through Worker error/exit while native cleanup is pending (parent expires=%s)', async expires => {
        const expected = {pid: 7019, startToken: 'linux:100', commandHash: 'd'.repeat(64)};
        workerFixture.replacement = `
            const {workerData} = require('node:worker_threads');
            const control = new Int32Array(workerData.shared, 0, 4);
            const identity = Buffer.from(JSON.stringify(${JSON.stringify(expected)}));
            new Uint8Array(workerData.identityShared).set(identity);
            Atomics.store(control, 2, ${expected.pid}); Atomics.store(control, 3, identity.length);
            const failure = Buffer.from(JSON.stringify({error: 'native-primary-failure', outputLimitExceeded: true}));
            new Uint8Array(workerData.admissionShared, 20).set(failure);
            Atomics.store(new Int32Array(workerData.admissionShared, 0, 5), 4, failure.length);
            throw new Error('worker transport failed after native spawn');
        `;
        const observation = brokerNativeGate<{status: string}>();
        let observedOptions: {remainingMs: () => number} | undefined;
        let remaining = 3000, settled = false, observations = 0;
        backendNative.inspect = (identity, pid, options) => {
            observations++;
            expect(identity).toEqual(expected);
            expect(pid).toBe(expected.pid);
            observedOptions = options as {remainingMs: () => number};
            return observation.result;
        };
        const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
        const execution = defaultProviderCommandRunnerAsync({mode: 'exec', provider: 'held-native-cleanup', executable: process.execPath, args: []},
            {timeoutMs: 2000, wrapperTimeoutMs: 2500, cleanupGraceMs: 50, outputLimit: 32, remainingMs: () => remaining}).finally(() => {settled = true;});
        try {
            await vi.waitFor(() => expect(observations).toBe(1));
            await vi.waitFor(() => expect(workerFixture.workers.at(-1)?.threadId).toBe(-1));
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(settled, 'Worker exit cannot finish an in-flight native cleanup').toBe(false);
            expect(kill).not.toHaveBeenCalled();
            expect(observedOptions!.remainingMs()).toBeGreaterThan(0);
            expect(observedOptions!.remainingMs()).toBeLessThanOrEqual(3000);
            if (expires) remaining = 0;
            observation.release({status: 'match'});
            const result = await execution;
            expect(result).toMatchObject({status: null, error: 'native-primary-failure', outputLimitExceeded: true,
                cleanup: {attempted: !expires, ok: !expires, pid: expected.pid}});
            expect(result.timedOut).not.toBe(true);
            expect(observations).toBe(1);
            if (expires) {
                expect(observedOptions!.remainingMs()).toBe(0);
                expect(result.cleanup?.error).toBe('spawned-process-identity-unavailable');
                expect(kill).not.toHaveBeenCalled();
            } else expect(kill).toHaveBeenCalledExactlyOnceWith(-expected.pid, 'SIGKILL');
        } finally {observation.release({status: 'match'}); await execution;}
    });

    function lateCleanupWorkerScript(expected: {pid: number; startToken: string; commandHash: string}) {
        return [
            "const {workerData, parentPort} = require('node:worker_threads');",
            "const control = new Int32Array(workerData.shared, 0, 4);",
            "const identity = Buffer.from(JSON.stringify(" + JSON.stringify(expected) + "));",
            "new Uint8Array(workerData.identityShared).set(identity);",
            "Atomics.store(control, 2, " + expected.pid + "); Atomics.store(control, 3, identity.length);",
            "const failure = Buffer.from(JSON.stringify({error: 'native-primary-before-wrapper-expiry', outputLimitExceeded: true}));",
            "new Uint8Array(workerData.admissionShared, 20).set(failure);",
            "Atomics.store(new Int32Array(workerData.admissionShared, 0, 5), 4, failure.length);",
            "parentPort.on('message', message => {",
            "    if (message?.fixture !== 'publish-cleanup') return;",
            "    const result = Buffer.from(message.malformed ? '{invalid' : JSON.stringify({status: null, stdout: '', stderr: '',",
            "        error: 'late-secondary-worker-error', timedOut: true,",
            "        cleanup: message.cleanup || {attempted: true, ok: true, pid: message.pid, platform: process.platform, signal: 'SIGKILL'}}));",
            "    new Uint8Array(workerData.shared, 16).set(result);",
            "    Atomics.store(control, 1, result.length); Atomics.store(control, 0, 1); Atomics.notify(control, 0);",
            "    parentPort.postMessage({done: true});",
            "});",
        ].join('\n');
    }

    it.runIf(process.platform !== 'win32').each([false, true])('waits for late Worker cleanup evidence after unavailable parent identity and qualifies its captured pid (mismatch=%s)', async mismatch => {
        const expected = {pid: 7029, startToken: 'linux:100', commandHash: 'e'.repeat(64)};
        workerFixture.replacement = lateCleanupWorkerScript(expected);
        const observation = brokerNativeGate<{status: string}>();
        let observations = 0, settled = false;
        backendNative.inspect = (identity, pid) => {
            observations++;
            expect(identity).toEqual(expected);
            expect(pid).toBe(expected.pid);
            return observation.result;
        };
        const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
        const parentDeadlineAt = performance.now() + 3000;
        const execution = defaultProviderCommandRunnerAsync({mode: 'exec', provider: 'late-worker-cleanup', executable: process.execPath, args: []},
            {timeoutMs: 2000, wrapperTimeoutMs: 500, cleanupGraceMs: 50, outputLimit: 64,
                remainingMs: () => Math.max(0, parentDeadlineAt - performance.now())}).finally(() => {settled = true;});
        const publish = (pid: number) => workerFixture.workers.at(-1)!.postMessage({fixture: 'publish-cleanup', pid});
        try {
            await vi.waitFor(() => expect(observations).toBe(1), {timeout: 2000});
            observation.release({status: 'unavailable'});
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(settled, 'unavailable parent identity leaves time for the cancelling Worker to publish its cleanup').toBe(false);
            expect(workerFixture.workers.at(-1)!.threadId).not.toBe(-1);
            expect(Atomics.load(new Int32Array(workerFixture.data!.shared, 0, 4), 0)).not.toBe(1);
            expect(kill).not.toHaveBeenCalled();
            publish(mismatch ? expected.pid + 1 : expected.pid);
            const result = await execution;
            expect(result.error).toBe('native-primary-before-wrapper-expiry; device-lab provider wrapper timed out after 500ms');
            expect(result).toMatchObject({status: null, outputLimitExceeded: true, timedOut: false,
                cleanup: {pid: expected.pid, platform: process.platform, signal: 'SIGKILL', ok: !mismatch}});
            if (mismatch) expect(result.cleanup).toMatchObject({attempted: false, error: 'spawned-process-identity-unavailable'});
            else expect(result.cleanup).toMatchObject({attempted: true, ok: true});
            expect(observations).toBe(1);
            expect(kill).not.toHaveBeenCalled();
        } finally {
            observation.release({status: 'unavailable'});
            publish(expected.pid);
            await execution;
        }
    });

    it.runIf(process.platform !== 'win32').each([false, true].flatMap(asynchronous => [
        'success', 'stale', 'wrong-pid', 'wrong-platform', 'wrong-signal', 'invalid-attempted', 'malformed', 'expired',
    ].map(evidence => ({asynchronous, evidence}))))('qualifies same Worker evidence after parent EPERM ($evidence, async=$asynchronous)', async ({asynchronous, evidence}) => {
        const expected = {pid: 7030, startToken: 'linux:101', commandHash: 'f'.repeat(64)};
        workerFixture.replacement = lateCleanupWorkerScript(expected);
        backendNative.inspect = (identity, pid) => {
            expect(identity).toEqual(expected);
            expect(pid).toBe(expected.pid);
            return {status: 'match'};
        };
        let expired = false;
        const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
            const control = new Int32Array(workerFixture.data!.shared, 0, 4);
            expect(Atomics.load(control, 0)).not.toBe(1);
            workerFixture.workers.at(-1)!.postMessage({fixture: 'publish-cleanup', malformed: evidence === 'malformed', cleanup: {
                attempted: evidence !== 'stale' && evidence !== 'invalid-attempted',
                ok: true,
                ...(evidence === 'stale' ? {stale: true} : {}),
                pid: evidence === 'wrong-pid' ? expected.pid + 1 : expected.pid,
                platform: evidence === 'wrong-platform' ? 'win32' : process.platform,
                signal: evidence === 'wrong-signal' ? 'SIGTERM' : 'SIGKILL',
            }});
            if (evidence === 'expired') {
                Atomics.wait(control, 0, 0, 2000);
                expect(Atomics.load(control, 0)).toBe(1);
                expired = true;
            }
            throw Object.assign(new Error('kill EPERM'), {code: 'EPERM'});
        });
        const command = {mode: 'exec' as const, provider: 'late-worker-cleanup-eperm', executable: process.execPath, args: []};
        const parentDeadlineAt = performance.now() + 3000;
        const options = {timeoutMs: 2000, wrapperTimeoutMs: 500, cleanupGraceMs: 50, outputLimit: 64,
            remainingMs: () => expired ? 0 : Math.max(0, parentDeadlineAt - performance.now())};
        const result = asynchronous
            ? await defaultProviderCommandRunnerAsync(command, options)
            : defaultProviderCommandRunner(command, options);
        const accepted = evidence === 'success' || evidence === 'stale';
        expect(result.error).toBe('native-primary-before-wrapper-expiry; device-lab provider wrapper timed out after 500ms');
        expect(result).toMatchObject({status: null, outputLimitExceeded: true, timedOut: false,
            cleanup: {pid: expected.pid, platform: process.platform, signal: 'SIGKILL', ok: accepted}});
        if (accepted) expect(result.cleanup).toMatchObject({attempted: evidence === 'success', ...(evidence === 'stale' ? {stale: true} : {})});
        else expect(result.cleanup).toMatchObject({attempted: true, error: 'kill EPERM'});
        expect(kill).toHaveBeenCalledExactlyOnceWith(-expected.pid, 'SIGKILL');
    });

    // The runner closes the input only after it has read the identity, so the launcher is always the one it knows.
    const launch = (program: string) => ["-c", `cat >/dev/null; exec ${program}`];

    it.skipIf(process.platform === "win32").each([false, true])("ends a command whose launcher ran the final program in its place (%s async)", async asynchronous => {
        const program = `"$0" -e 'process.stdout.write("x".repeat(64)); setInterval(() => {}, 1000)'`;
        const command = { mode: "exec" as const, provider: "launched-provider", executable: "/bin/sh", args: [...launch(program), process.execPath] };
        const options = { timeoutMs: 120000, outputLimit: 32 };
        const result = asynchronous
            ? await defaultProviderCommandRunnerAsync(command, options)
            : defaultProviderCommandRunner(command, options);
        const pid = result.cleanup!.pid;
        try {
            expect(result).toMatchObject({ outputLimitExceeded: true, cleanup: { attempted: true, ok: true } });
            await vi.waitFor(() => expect(processIsRunning(pid)).toBe(false));
        } finally {
            terminateTestProcess(pid);
        }
    });

    it.skipIf(process.platform === "win32").each([false, true])("ends it from the parent when the worker does not (%s async)", async asynchronous => {
        const cleanup = "function terminateForFailure() {";
        const script = boundedProviderCommandRunnerScript();
        expect(script).toContain(cleanup);
        workerFixture.replacement = script.replace(cleanup, `${cleanup} return;`);
        const command = { mode: "exec" as const, provider: "launched-provider", executable: "/bin/sh", args: launch("/bin/sleep 120") };
        const options = { timeoutMs: 2000, wrapperTimeoutMs: 3000, cleanupGraceMs: 50, outputLimit: 32 };
        const result = asynchronous
            ? await defaultProviderCommandRunnerAsync(command, options)
            : defaultProviderCommandRunner(command, options);
        const pid = result.cleanup!.pid;
        try {
            expect(result).toMatchObject({ timedOut: true, cleanup: { attempted: true, ok: true } });
            await vi.waitFor(() => expect(processIsRunning(pid)).toBe(false));
        } finally {
            terminateTestProcess(pid);
        }
    });

    it.each([false, true])("takes the same start with another command line only for a child that is held (%s async)", async asynchronous => {
        const expectedIdentity = { pid: 7301, startToken: "linux:100", commandHash: "a".repeat(64) };
        const kill = vi.fn();
        const end = (startToken: string, held: boolean) => {
            const options = {
                platform: "linux" as const, requireIdentity: true, expectedIdentity, kill, childHeld: () => held,
                readIdentity: () => ({ pid: 7301, startToken, commandHash: "b".repeat(64) }),
            };
            return asynchronous ? terminateBrokerSpawnedProcessTreeAsync(7301, options) : terminateBrokerSpawnedProcessTree(7301, options);
        };
        expect(await end("linux:100", false)).toMatchObject({ attempted: false, error: "spawned-process-identity-mismatch" });
        expect(await end("linux:200", true)).toMatchObject({ attempted: false, error: "spawned-process-identity-mismatch" });
        expect(kill).not.toHaveBeenCalled();
        expect(await end("linux:100", true)).toMatchObject({ attempted: true, ok: true });
        expect(kill).toHaveBeenCalledExactlyOnceWith(-7301, "SIGKILL");
    });
});
