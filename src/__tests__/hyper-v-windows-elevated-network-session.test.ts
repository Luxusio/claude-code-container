import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { createHash } from "crypto";
import { EventEmitter } from "events";
import { join } from "path";
import { tmpdir } from "os";
import { pathToFileURL } from "url";
import { describe, expect, it, vi } from "vitest";

const childProcessMocks = vi.hoisted(() => ({
    spawn: vi.fn(),
    captureStageDirectories: false,
    stageDirectories: [] as string[],
    stageWriteError: null as Error | null,
    afterStageWrite: null as (() => void) | null,
}));

vi.mock("child_process", () => ({ spawn: childProcessMocks.spawn }));
vi.mock("fs", async (importOriginal) => {
    const original = await importOriginal<typeof import("fs")>();
    return {
        ...original,
        mkdtempSync(...args: Parameters<typeof original.mkdtempSync>) {
            const directory = original.mkdtempSync(...args);
            if (childProcessMocks.captureStageDirectories) {
                childProcessMocks.stageDirectories.push(String(directory));
            }
            return directory;
        },
        writeFileSync(...args: Parameters<typeof original.writeFileSync>) {
            if (childProcessMocks.stageWriteError) throw childProcessMocks.stageWriteError;
            original.writeFileSync(...args);
            childProcessMocks.afterStageWrite?.();
        },
    };
});
vi.mock("@ccc/device-lab/windows-system-powershell.js", async (importOriginal) => ({
    ...await importOriginal<typeof import("@ccc/device-lab/windows-system-powershell.js")>(),
    canonicalWindowsPowerShellPath: () => "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
}));

import {
    HYPER_V_WINDOWS_OPERATIONS,
    HYPER_V_WINDOWS_SESSION_ERROR_CODES,
    HYPER_V_WINDOWS_SESSION_CLOSE_MARKER,
    HYPER_V_WINDOWS_SESSION_REQUEST_PREFIX,
    HYPER_V_WINDOWS_SESSION_RESPONSE_PREFIX,
    type HyperVWindowsExecutionRequest,
    type HyperVWindowsExecutionResult,
    type HyperVWindowsExecutor,
    type HyperVWindowsSessionErrorCode,
} from "@ccc/hyper-v/index.js";
import {
    HYPER_V_ELEVATED_NETWORK_SHUTDOWN_LADDER,
    HYPER_V_ELEVATED_NETWORK_ERROR_CODES,
    HYPER_V_ELEVATED_NETWORK_RELAY_PROGRESS_STAGES,
    HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP,
    HYPER_V_ELEVATED_NETWORK_TERMINATION_STAGES,
    HyperVElevatedNetworkSessionError,
    getHyperVElevatedNetworkTerminationDiagnostic,
    getHyperVElevatedNetworkTerminationStage,
    hyperVElevatedNetworkChildPrograms,
    transitionHyperVElevatedNetworkRelayFailure,
    withElevatedHyperVNetworkExecutor,
    type HyperVElevatedNetworkErrorCode,
    type HyperVElevatedNetworkRelayCompletion,
    type HyperVElevatedNetworkRelayProcess,
    type HyperVElevatedNetworkRelaySpawn,
    type HyperVElevatedNetworkTerminationStage,
} from "@ccc/device-lab/device-lab/broker/hyper-v/elevated-network-session.js";

const executable = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const elevationClosePrefix = "CCC_HYPER_V_ELEVATED_NETWORK_CLOSE:";
const vmId = "11111111-2222-3333-4444-555555555555";

function getVmRequest(): HyperVWindowsExecutionRequest {
    return {
        schemaVersion: 1,
        operation: "Get-VM",
        selector: { kind: "id", id: vmId },
    };
}

function getVmSwitchRequest(): HyperVWindowsExecutionRequest {
    return {
        schemaVersion: 1,
        operation: "Get-VMSwitch",
        selector: { kind: "all" },
    };
}

/** The program for the elevated child, from the file that the loader in the envelope reads. */
function stagedChildSource(envelope: object): string {
    const path = String(Reflect.get(envelope, "loaderArgument")).match(/\$CccStagePathData='([A-Za-z0-9+/=]+)'/)?.[1];
    return readFileSync(Buffer.from(path ?? "", "base64").toString("utf16le"), "utf16le").replace(/^\uFEFF/, "");
}

function successEnvelope(operation: HyperVWindowsExecutionRequest["operation"]): string {
    return JSON.stringify({ schemaVersion: 1, operation, ok: true, items: [] });
}

type FakeRelay = {
    readonly process: HyperVElevatedNetworkRelayProcess;
    readonly requests: HyperVWindowsExecutionRequest[];
    readonly gracefullyClosed: () => boolean;
    readonly forceKilled: () => boolean;
    fail(code: HyperVElevatedNetworkErrorCode, reason?: HyperVWindowsSessionErrorCode): void;
};

function fakeRelay(): FakeRelay {
    const lineListeners: Array<(line: string) => void> = [];
    const exitListeners: Array<(reason: HyperVWindowsSessionErrorCode) => void> = [];
    const requests: HyperVWindowsExecutionRequest[] = [];
    let completionResult: HyperVElevatedNetworkRelayCompletion = {
        errorCode: null,
        terminationStage: null,
    };
    let closed = false;
    let graceful = false;
    let forced = false;
    let closeReason: HyperVWindowsSessionErrorCode = "hyper-v-windows-session-exited";
    let resolveCompletion = (_value: HyperVElevatedNetworkRelayCompletion) => undefined as void;
    const completion = new Promise<HyperVElevatedNetworkRelayCompletion>((resolve) => {
        resolveCompletion = resolve;
    });
    const close = () => {
        if (closed) return;
        closed = true;
        resolveCompletion(completionResult);
    };
    return {
        requests,
        gracefullyClosed: () => graceful,
        forceKilled: () => forced,
        process: {
            completion,
            failureCode: () => completionResult.errorCode,
            diagnostic: () => ({
                shutdownMode: graceful ? "graceful" : forced ? "abrupt" : "not-started",
                progressStage: null,
                closeWriteStatus: graceful ? "succeeded" : "not-started",
                processExited: closed,
                stdoutDrained: closed,
                stderrObserved: false,
                forceExpired: forced,
            }),
            write(line, settled) {
                if (closed) {
                    settled?.(new Error("closed"));
                    return;
                }
                settled?.();
                if (!line.startsWith(HYPER_V_WINDOWS_SESSION_REQUEST_PREFIX)) return;
                const encoded = line.slice(HYPER_V_WINDOWS_SESSION_REQUEST_PREFIX.length);
                const frame: unknown = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
                if (!frame || typeof frame !== "object" || Array.isArray(frame)) throw new Error("invalid test frame");
                const id = Reflect.get(frame, "id");
                const input = Reflect.get(frame, "input");
                if (typeof id !== "string" || typeof input !== "string") throw new Error("invalid test frame");
                const request: unknown = JSON.parse(input);
                if (!request || typeof request !== "object" || Array.isArray(request)) throw new Error("invalid test request");
                const operation = Reflect.get(request, "operation");
                if (operation !== "Get-VM") throw new Error("unexpected test operation");
                const typedRequest = getVmRequest();
                requests.push(typedRequest);
                const reply = Buffer.from(JSON.stringify({
                    id,
                    code: 0,
                    stdout: successEnvelope(typedRequest.operation),
                }), "utf8").toString("base64");
                queueMicrotask(() => {
                    for (const listener of [...lineListeners]) {
                        listener(`${HYPER_V_WINDOWS_SESSION_RESPONSE_PREFIX}${reply}`);
                    }
                });
            },
            onLine(listener) {
                lineListeners.push(listener);
            },
            onExit(listener) {
                exitListeners.push(listener);
                if (closed) queueMicrotask(() => listener(closeReason));
            },
            close() {
                graceful = true;
                close();
            },
            kill() {
                forced = true;
                close();
            },
        },
        fail(code, reason = "hyper-v-windows-session-exited") {
            completionResult = code === "hyper-v-network-elevation-termination-unconfirmed"
                ? { errorCode: code, terminationStage: "elevated-child" }
                : { errorCode: code, terminationStage: null };
            closeReason = reason;
            for (const listener of [...exitListeners]) listener(reason);
            close();
        },
    };
}

function executorContext() {
    return { timeoutMilliseconds: 5_000, maximumOutputBytes: 64 * 1024 } as const;
}

describe("callback-scoped elevated Hyper-V network session", () => {
    it("requests elevation once and serves multiple individually correlated requests", async () => {
        const beforeElevation = vi.fn();
        const relay = fakeRelay();
        const spawnRelay: HyperVElevatedNetworkRelaySpawn = vi.fn(async (request) => {
            expect(request.sessionBootstrap).toContain(HYPER_V_WINDOWS_SESSION_REQUEST_PREFIX);
            expect(request.sessionBootstrap).toContain(HYPER_V_WINDOWS_SESSION_CLOSE_MARKER);
            request.onBeforeElevation();
            return relay.process;
        });

        const result = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            onBeforeElevation: beforeElevation,
            spawnRelay,
        }, async (executor) => [
            await executor.execute(getVmRequest(), executorContext()),
            await executor.execute(getVmRequest(), executorContext()),
        ]);

        expect(result).toEqual([
            { status: 0, stdout: successEnvelope("Get-VM") },
            { status: 0, stdout: successEnvelope("Get-VM") },
        ]);
        expect(spawnRelay).toHaveBeenCalledTimes(1);
        expect(beforeElevation).toHaveBeenCalledTimes(1);
        expect(relay.requests).toHaveLength(2);
        expect(relay.gracefullyClosed()).toBe(true);
        expect(relay.forceKilled()).toBe(false);
    });

    it.each([
        ["an unexpected relay start error", new Error("spawn EACCES"), "hyper-v-network-elevation-relay-spawn-failed"],
        ["a refused PowerShell path", new HyperVElevatedNetworkSessionError("hyper-v-network-elevation-executable-rejected"), "hyper-v-network-elevation-executable-rejected"],
    ] as const)("reports %s separately from a RunAs launch failure", async (_name, thrown, code) => {
        const result = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            spawnRelay: async () => { throw thrown; },
        }, async (executor) => executor.execute(getVmRequest(), executorContext()));

        expect(result).toEqual(expect.objectContaining({ status: null, error: code }));
    });

    it("does not request UAC when the callback performs no administrator operation", async () => {
        const spawnRelay = vi.fn<HyperVElevatedNetworkRelaySpawn>();
        const beforeElevation = vi.fn();

        await expect(withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            onBeforeElevation: beforeElevation,
            spawnRelay,
        }, async () => "no-op")).resolves.toBe("no-op");

        expect(spawnRelay).not.toHaveBeenCalled();
        expect(beforeElevation).not.toHaveBeenCalled();
    });

    it("invalidates an executor that a callback attempts to retain", async () => {
        const relay = fakeRelay();
        const leaked = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            spawnRelay: async (request) => {
                request.onBeforeElevation();
                return relay.process;
            },
        }, async (executor) => {
            await executor.execute(getVmRequest(), executorContext());
            return executor;
        });

        await expect(leaked.execute(getVmRequest(), executorContext())).resolves.toEqual({
            status: null,
            stdout: "",
            error: "hyper-v-network-elevation-scope-closed",
        });
        expect(relay.requests).toHaveLength(1);
    });

    it("maps launch and consent failures to bounded elevation codes", async () => {
        const spawnRelay: HyperVElevatedNetworkRelaySpawn = async () => {
            throw new HyperVElevatedNetworkSessionError("hyper-v-network-elevation-cancelled");
        };

        const result = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            spawnRelay,
        }, (executor) => executor.execute(getVmRequest(), executorContext()));

        expect(result).toMatchObject({
            status: null,
            error: "hyper-v-network-elevation-cancelled",
        });
    });

    it("returns relay failures without exposing relay output", async () => {
        const relay = fakeRelay();
        const result = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            spawnRelay: async (request) => {
                request.onBeforeElevation();
                queueMicrotask(() => relay.fail("hyper-v-network-elevation-authentication-failed"));
                return relay.process;
            },
        }, (executor) => executor.execute(getVmRequest(), executorContext()));

        expect(result).toMatchObject({
            status: null,
            error: "hyper-v-network-elevation-authentication-failed",
        });
        expect(JSON.stringify(result)).not.toContain("AUTH:");
    });

    it.each([
        "hyper-v-network-elevation-handshake-timeout",
        "hyper-v-network-elevation-administrator-required",
        "hyper-v-network-elevation-relay-failed",
    ] satisfies HyperVElevatedNetworkErrorCode[])("preserves the bounded relay failure %s", async (code) => {
        const relay = fakeRelay();
        const result = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            spawnRelay: async (request) => {
                request.onBeforeElevation();
                queueMicrotask(() => relay.fail(code));
                return relay.process;
            },
        }, (executor) => executor.execute(getVmRequest(), executorContext()));

        expect(result).toEqual({ status: null, stdout: "", error: code });
    });

    it("keeps a session refusal conservative when the relay declares its deadline before any request is delivered", async () => {
        const relay = fakeRelay();
        const result = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            spawnRelay: async (request) => {
                request.onBeforeElevation();
                queueMicrotask(() => relay.fail("hyper-v-network-elevation-deadline-exceeded"));
                return relay.process;
            },
        }, (executor) => executor.execute(getVmRequest(), executorContext()));
        expect(result).toEqual({ status: null, stdout: "", error: "hyper-v-windows-session-unavailable" });
        expect(relay.requests).toHaveLength(0);
    });

    it("retains a session timeout after a delivered frame when the relay also reports its deadline", async () => {
        const relay = fakeRelay();
        let delivered = 0;
        const result = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            spawnRelay: async (request) => {
                request.onBeforeElevation();
                return {
                    ...relay.process,
                    write(line: string, settled?: (error?: unknown) => void) {
                        if (!line.startsWith(HYPER_V_WINDOWS_SESSION_REQUEST_PREFIX)) {
                            relay.process.write(line, settled);
                            return;
                        }
                        delivered += 1;
                        settled?.();
                        queueMicrotask(() => relay.fail(
                            "hyper-v-network-elevation-deadline-exceeded",
                            "hyper-v-windows-session-timeout",
                        ));
                    },
                };
            },
        }, (executor) => executor.execute(getVmRequest(), executorContext()));
        expect(result).toEqual({ status: null, stdout: "", error: "hyper-v-windows-session-timeout" });
        expect(delivered).toBe(1);
    });

    it("honors pre-aborted cancellation without spawning or prompting", async () => {
        const controller = new AbortController();
        controller.abort();
        const spawnRelay = vi.fn<HyperVElevatedNetworkRelaySpawn>();
        const beforeElevation = vi.fn();

        const result = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            signal: controller.signal,
            onBeforeElevation: beforeElevation,
            spawnRelay,
        }, (executor) => executor.execute(getVmRequest(), executorContext()));

        expect(result.error).toBe("hyper-v-network-elevation-cancelled");
        expect(spawnRelay).not.toHaveBeenCalled();
        expect(beforeElevation).not.toHaveBeenCalled();
    });

    it.each([
        "elevated-child",
        "relay-terminal-ack-missing",
        "relay-process-exit-timeout",
        "relay-output-drain-timeout",
        "relay-input-write",
    ] satisfies Exclude<HyperVElevatedNetworkTerminationStage, "relay-completion-timeout">[])(
        "fails a successful callback when termination is unconfirmed at %s",
        async (terminationStage) => {
            const relay = fakeRelay();
            const originalKill = relay.process.kill;
            const process: HyperVElevatedNetworkRelayProcess = {
                ...relay.process,
                completion: Promise.resolve({
                    errorCode: "hyper-v-network-elevation-termination-unconfirmed",
                    terminationStage,
                }),
                kill: originalKill,
            };

            await expect(withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 30_000,
                spawnRelay: async (request) => {
                    request.onBeforeElevation();
                    return process;
                },
            }, (executor) => executor.execute(getVmRequest(), executorContext()))).rejects.toMatchObject({
                code: "hyper-v-network-elevation-termination-unconfirmed",
                message: "hyper-v-network-elevation-termination-unconfirmed",
                terminationStage,
            });
        },
    );

    it("rejects a successful callback when relay completion carries a primary failure", async () => {
        const relay = fakeRelay();
        const process: HyperVElevatedNetworkRelayProcess = {
            ...relay.process,
            completion: Promise.resolve({
                errorCode: "hyper-v-network-elevation-relay-failed",
                terminationStage: null,
            }),
        };

        await expect(withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            spawnRelay: async (request) => {
                request.onBeforeElevation();
                return process;
            },
        }, (executor) => executor.execute(getVmRequest(), executorContext()))).rejects.toMatchObject({
            code: "hyper-v-network-elevation-relay-failed",
        });
    });

    it("does not accept an arbitrary callback error property as a surfaced execution failure", async () => {
        const relay = fakeRelay();
        const process: HyperVElevatedNetworkRelayProcess = {
            ...relay.process,
            completion: Promise.resolve({
                errorCode: "hyper-v-network-elevation-relay-failed",
                terminationStage: null,
            }),
        };

        await expect(withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            spawnRelay: async (request) => {
                request.onBeforeElevation();
                return process;
            },
        }, async (executor) => {
            await executor.execute(getVmRequest(), executorContext());
            return { error: "hyper-v-network-elevation-relay-failed" };
        })).rejects.toMatchObject({ code: "hyper-v-network-elevation-relay-failed" });
    });

    it("preserves a thrown callback failure when relay completion also has a primary failure", async () => {
        const callbackFailure = new Error("callback-failed");
        const relay = fakeRelay();
        const process: HyperVElevatedNetworkRelayProcess = {
            ...relay.process,
            completion: Promise.resolve({
                errorCode: "hyper-v-network-elevation-relay-failed",
                terminationStage: null,
            }),
        };

        await expect(withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            spawnRelay: async (request) => {
                request.onBeforeElevation();
                return process;
            },
        }, async (executor) => {
            await executor.execute(getVmRequest(), executorContext());
            throw callbackFailure;
        })).rejects.toBe(callbackFailure);
    });

    it("lets relay completion settle after its force window and before the wrapper timeout", async () => {
        vi.useFakeTimers();
        try {
            const relay = fakeRelay();
            let resolveCompletion = (_value: HyperVElevatedNetworkRelayCompletion) => undefined as void;
            const completion = new Promise<HyperVElevatedNetworkRelayCompletion>((resolve) => {
                resolveCompletion = resolve;
            });
            const process: HyperVElevatedNetworkRelayProcess = {
                ...relay.process,
                completion,
                close() {
                    setTimeout(() => resolveCompletion({ errorCode: null, terminationStage: null }), 10_001);
                },
            };

            const result = withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 30_000,
                spawnRelay: async (request) => {
                    request.onBeforeElevation();
                    return process;
                },
            }, (executor) => executor.execute(getVmRequest(), executorContext()));

            await vi.advanceTimersByTimeAsync(10_001);
            await expect(result).resolves.toEqual({ status: 0, stdout: successEnvelope("Get-VM") });
        } finally {
            vi.useRealTimers();
        }
    });

    it("retains the first session failure when queued work forces abrupt shutdown", async () => {
        vi.useFakeTimers();
        try {
            let resolveCompletion = (_value: HyperVElevatedNetworkRelayCompletion) => undefined as void;
            const completion = new Promise<HyperVElevatedNetworkRelayCompletion>((resolve) => {
                resolveCompletion = resolve;
            });
            const lineListeners: Array<(line: string) => void> = [];
            const exitListeners: Array<(reason: HyperVWindowsSessionErrorCode) => void> = [];
            let killed = false;
            const process: HyperVElevatedNetworkRelayProcess = {
                completion,
                failureCode: () => null,
                diagnostic: () => ({
                    shutdownMode: killed ? "abrupt" : "not-started",
                    progressStage: "request-forwarded",
                    closeWriteStatus: "not-started",
                    processExited: killed,
                    stdoutDrained: killed,
                    stderrObserved: false,
                    forceExpired: killed,
                }),
                write(_line, settled) {
                    settled?.();
                },
                onLine(listener) {
                    lineListeners.push(listener);
                },
                onExit(listener) {
                    exitListeners.push(listener);
                },
                close() {
                    throw new Error("queued work must not close gracefully");
                },
                kill() {
                    killed = true;
                    resolveCompletion({
                        errorCode: "hyper-v-network-elevation-termination-unconfirmed",
                        terminationStage: "relay-terminal-ack-missing",
                    });
                },
            };

            const result = withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 30_000,
                spawnRelay: async (request) => {
                    request.onBeforeElevation();
                    return process;
                },
            }, async (executor) => {
                void executor.execute(getVmRequest(), executorContext());
                const queued = await executor.execute(getVmSwitchRequest(), executorContext());
                if (queued.error) throw new Error(queued.error);
                return queued;
            });
            const settled = result.then(() => null, (error: unknown) => error);

            await vi.advanceTimersByTimeAsync(1_251);
            expect(await settled).toMatchObject({
                code: "hyper-v-network-elevation-termination-unconfirmed",
                terminationStage: "relay-terminal-ack-missing",
                terminationDiagnostic: {
                    relay: {
                        shutdownMode: "abrupt",
                        progressStage: "request-forwarded",
                        closeWriteStatus: "not-started",
                    },
                    execution: {
                        lastOperation: "Get-VMSwitch",
                        lastSessionError: "hyper-v-windows-session-queue-timeout",
                        activeExecutions: 1,
                        pendingExecutions: 1,
                    },
                },
            });
            expect(killed).toBe(true);
            expect(lineListeners).toHaveLength(1);
            expect(exitListeners).toHaveLength(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it("holds concurrent primitives out of the session queue until the relay reports readiness", async () => {
        vi.useFakeTimers();
        try {
            const relay = fakeRelay();
            let isReady = false;
            let resolveReady = () => undefined as void;
            const ready = new Promise<void>((resolve) => {
                resolveReady = resolve;
            });
            const held: Array<() => void> = [];
            let writesBeforeReady = 0;
            const process: HyperVElevatedNetworkRelayProcess = {
                ...relay.process,
                ready,
                write(line, settled) {
                    if (isReady) {
                        relay.process.write(line, settled);
                        return;
                    }
                    writesBeforeReady += 1;
                    held.push(() => relay.process.write(line, settled));
                },
            };
            const context = { timeoutMilliseconds: 120_000, maximumOutputBytes: 64 * 1024 } as const;
            const outcomes: Array<HyperVWindowsExecutionResult | null> = [null, null, null, null, null];

            const result = withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 5 * 60_000,
                spawnRelay: async (request) => {
                    request.onBeforeElevation();
                    return process;
                },
            }, (executor) => Promise.all(outcomes.map(async (_value, index) => {
                const outcome = await executor.execute(getVmRequest(), context);
                outcomes[index] = outcome;
                return outcome;
            })));

            // Longer than the 25% queue fraction of a 120s primitive budget: a slow UAC consent.
            await vi.advanceTimersByTimeAsync(45_000);
            expect(outcomes).toEqual([null, null, null, null, null]);
            // Only the session's asset line reaches the relay before readiness; no primitive does.
            expect(writesBeforeReady).toBe(1);

            isReady = true;
            resolveReady();
            for (const flush of held.splice(0)) flush();
            await vi.advanceTimersByTimeAsync(0);

            await expect(result).resolves.toEqual(Array.from({ length: 5 }, () => ({
                status: 0,
                stdout: successEnvelope("Get-VM"),
            })));
            expect(relay.requests).toHaveLength(5);
            expect(relay.gracefullyClosed()).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it("reports no active executions for primitives still parked at the elevation gate", async () => {
        vi.useFakeTimers();
        try {
            let resolveCompletion = (_value: HyperVElevatedNetworkRelayCompletion) => undefined as void;
            const completion = new Promise<HyperVElevatedNetworkRelayCompletion>((resolve) => {
                resolveCompletion = resolve;
            });
            let killed = false;
            const process: HyperVElevatedNetworkRelayProcess = {
                completion,
                // Never resolves: the human has not answered the UAC prompt yet.
                ready: new Promise<void>(() => undefined),
                failureCode: () => null,
                diagnostic: () => ({
                    shutdownMode: killed ? "abrupt" : "not-started",
                    progressStage: "runas-returned",
                    closeWriteStatus: "not-started",
                    processExited: killed,
                    stdoutDrained: killed,
                    stderrObserved: false,
                    forceExpired: killed,
                }),
                write(_line, settled) {
                    settled?.();
                },
                onLine() {},
                onExit() {},
                close() {
                    throw new Error("a scope closed under a pending prompt must not close gracefully");
                },
                kill() {
                    killed = true;
                    resolveCompletion({
                        errorCode: "hyper-v-network-elevation-termination-unconfirmed",
                        terminationStage: "relay-terminal-ack-missing",
                    });
                },
            };

            const result = withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 30_000,
                spawnRelay: async (request) => {
                    request.onBeforeElevation();
                    return process;
                },
            }, async (executor) => {
                // Two primitives parked at the gate, neither of which has written a frame.
                void executor.execute(getVmRequest(), executorContext());
                void executor.execute(getVmSwitchRequest(), executorContext());
                return null;
            });
            const settled = result.then(() => null, (error: unknown) => error);

            await vi.advanceTimersByTimeAsync(10_001);

            // The whole point: a reader uses this field to judge whether a privileged mutation
            // may have been half applied. Counting the wait reported two in flight when zero
            // frames had been sent.
            expect(await settled).toMatchObject({
                code: "hyper-v-network-elevation-termination-unconfirmed",
                terminationDiagnostic: {
                    execution: { activeExecutions: 0, pendingExecutions: 0 },
                },
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it("does not charge the first primitive's own budget for the elevation start", async () => {
        vi.useFakeTimers();
        try {
            const relay = fakeRelay();
            let isReady = false;
            let resolveReady = () => undefined as void;
            const ready = new Promise<void>((resolve) => {
                resolveReady = resolve;
            });
            const held: Array<() => void> = [];
            const process: HyperVElevatedNetworkRelayProcess = {
                ...relay.process,
                ready,
                write(line, settled) {
                    if (isReady) {
                        relay.process.write(line, settled);
                        return;
                    }
                    held.push(() => relay.process.write(line, settled));
                },
            };
            let outcome: HyperVWindowsExecutionResult | null = null;

            const result = withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 5 * 60_000,
                spawnRelay: async (request) => {
                    request.onBeforeElevation();
                    return process;
                },
            }, async (executor) => {
                outcome = await executor.execute(getVmRequest(), {
                    timeoutMilliseconds: 120_000,
                    maximumOutputBytes: 64 * 1024,
                });
                return outcome;
            });

            // Longer than the primitive's whole 120s ceiling: the consent alone took this long.
            await vi.advanceTimersByTimeAsync(130_000);
            expect(outcome).toBeNull();
            expect(relay.requests).toHaveLength(0);

            isReady = true;
            resolveReady();
            for (const flush of held.splice(0)) flush();
            await vi.advanceTimersByTimeAsync(0);

            await expect(result).resolves.toEqual({ status: 0, stdout: successEnvelope("Get-VM") });
            expect(relay.requests).toHaveLength(1);
            expect(relay.gracefullyClosed()).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it("still expires a queued primitive in its queue fraction once the relay is ready", async () => {
        vi.useFakeTimers();
        try {
            const relay = fakeRelay();
            const process: HyperVElevatedNetworkRelayProcess = {
                ...relay.process,
                ready: Promise.resolve(),
                write(_line, settled) {
                    settled?.();
                },
            };

            const queued = withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 30_000,
                spawnRelay: async (request) => {
                    request.onBeforeElevation();
                    return process;
                },
            }, async (executor) => {
                void executor.execute(getVmRequest(), executorContext());
                return executor.execute(getVmSwitchRequest(), executorContext());
            });

            await vi.advanceTimersByTimeAsync(1_251);
            await expect(queued).resolves.toEqual({
                status: null,
                stdout: "",
                error: "hyper-v-windows-session-queue-timeout",
            });
            expect(relay.forceKilled()).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it("cancels a primitive waiting for relay readiness when its signal aborts", async () => {
        vi.useFakeTimers();
        try {
            const relay = fakeRelay();
            const process: HyperVElevatedNetworkRelayProcess = {
                ...relay.process,
                ready: new Promise<void>(() => undefined),
                write(_line, settled) {
                    settled?.();
                },
            };
            const controller = new AbortController();

            const cancelled = withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 5 * 60_000,
                spawnRelay: async (request) => {
                    request.onBeforeElevation();
                    return process;
                },
            }, async (executor) => {
                void executor.execute(getVmRequest(), executorContext());
                return executor.execute(getVmSwitchRequest(), { ...executorContext(), signal: controller.signal });
            });

            await vi.advanceTimersByTimeAsync(100);
            controller.abort();
            await vi.advanceTimersByTimeAsync(0);
            await expect(cancelled).resolves.toEqual({
                status: null,
                stdout: "",
                error: "hyper-v-network-elevation-cancelled",
            });
            // Nothing entered the session, so nothing is pending and the scope closes gracefully.
            expect(relay.requests).toHaveLength(0);
            expect(relay.gracefullyClosed()).toBe(true);
            expect(relay.forceKilled()).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it("separates caller-active work from a delivered request still pending at scope close", async () => {
        vi.useFakeTimers();
        try {
            let monotonic = 0;
            let resolveCompletion = (_value: HyperVElevatedNetworkRelayCompletion) => undefined as void;
            const completion = new Promise<HyperVElevatedNetworkRelayCompletion>((resolve) => {
                resolveCompletion = resolve;
            });
            let killed = false;
            const process: HyperVElevatedNetworkRelayProcess = {
                completion,
                failureCode: () => null,
                diagnostic: () => ({
                    shutdownMode: killed ? "abrupt" : "not-started",
                    progressStage: "request-forwarded",
                    closeWriteStatus: "not-started",
                    processExited: killed,
                    stdoutDrained: killed,
                    stderrObserved: false,
                    forceExpired: killed,
                }),
                write(_line, settled) {
                    settled?.();
                },
                onLine() {},
                onExit() {},
                close() {
                    throw new Error("pending delivered work must not close gracefully");
                },
                kill() {
                    killed = true;
                    resolveCompletion({
                        errorCode: "hyper-v-network-elevation-termination-unconfirmed",
                        terminationStage: "relay-terminal-ack-missing",
                    });
                },
            };

            const result = withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 30_000,
                maximumDurationMilliseconds: 1_000,
                monotonicNow: () => monotonic,
                spawnRelay: async (request) => {
                    request.onBeforeElevation();
                    return process;
                },
            }, async (executor) => {
                const timedOut = await executor.execute(getVmRequest(), {
                    timeoutMilliseconds: 100,
                    maximumOutputBytes: 64 * 1024,
                });
                if (timedOut.error) throw new Error(timedOut.error);
                return timedOut;
            });
            const settled = result.then(() => null, (error: unknown) => error);

            await vi.advanceTimersByTimeAsync(0);
            vi.setSystemTime(Date.now() - 86_400_000);
            monotonic = 100;
            await vi.advanceTimersByTimeAsync(100);
            expect(await settled).toMatchObject({
                code: "hyper-v-network-elevation-termination-unconfirmed",
                terminationDiagnostic: {
                    execution: {
                        lastOperation: "Get-VM",
                        lastSessionError: "hyper-v-windows-session-timeout",
                        activeExecutions: 0,
                        pendingExecutions: 1,
                    },
                },
            });
            expect(killed).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it("excludes an explicitly undelivered request from the scope-close pending count", async () => {
        vi.useFakeTimers();
        try {
            let resolveCompletion = (_value: HyperVElevatedNetworkRelayCompletion) => undefined as void;
            const completion = new Promise<HyperVElevatedNetworkRelayCompletion>((resolve) => {
                resolveCompletion = resolve;
            });
            let killed = false;
            const process: HyperVElevatedNetworkRelayProcess = {
                completion,
                failureCode: () => null,
                diagnostic: () => ({
                    shutdownMode: killed ? "abrupt" : "not-started",
                    progressStage: "request-forwarded",
                    closeWriteStatus: "not-started",
                    processExited: killed,
                    stdoutDrained: killed,
                    stderrObserved: false,
                    forceExpired: killed,
                }),
                write(_line, settled) {
                    settled?.(new Error("simulated request non-delivery"));
                },
                onLine() {},
                onExit() {},
                close() {
                    throw new Error("unsettled work must not close gracefully");
                },
                kill() {
                    killed = true;
                    resolveCompletion({
                        errorCode: "hyper-v-network-elevation-termination-unconfirmed",
                        terminationStage: "relay-terminal-ack-missing",
                    });
                },
            };

            const result = withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 30_000,
                spawnRelay: async (request) => {
                    request.onBeforeElevation();
                    return process;
                },
            }, async (executor) => {
                const timedOut = await executor.execute(getVmRequest(), {
                    timeoutMilliseconds: 100,
                    maximumOutputBytes: 64 * 1024,
                });
                if (timedOut.error) throw new Error(timedOut.error);
                return timedOut;
            });
            const settled = result.then(() => null, (error: unknown) => error);

            await vi.advanceTimersByTimeAsync(100);
            expect(await settled).toMatchObject({
                code: "hyper-v-network-elevation-termination-unconfirmed",
                terminationDiagnostic: {
                    execution: {
                        lastOperation: "Get-VM",
                        lastSessionError: "hyper-v-windows-session-timeout",
                        activeExecutions: 0,
                        pendingExecutions: 0,
                    },
                },
            });
            expect(killed).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(["cancelled", "deadline"] as const)(
        "records an admitted %s call as the last known operation",
        async (earlyOutcome) => {
            const relay = fakeRelay();
            const start = Date.now();
            const clock = vi.spyOn(Date, "now").mockReturnValue(start);
            const deadline = start + 1_000;
            let monotonic = start;
            const controller = new AbortController();
            const process: HyperVElevatedNetworkRelayProcess = {
                ...relay.process,
                completion: Promise.resolve({
                    errorCode: "hyper-v-network-elevation-termination-unconfirmed",
                    terminationStage: "relay-terminal-ack-missing",
                }),
            };
            try {
                const result = withElevatedHyperVNetworkExecutor({
                    executable,
                    deadlineUnixMilliseconds: deadline,
                    monotonicNow: () => monotonic,
                    spawnRelay: async (request) => {
                        request.onBeforeElevation();
                        return process;
                    },
                }, async (executor) => {
                    expect(await executor.execute(getVmRequest(), executorContext())).toMatchObject({ status: 0 });
                    if (earlyOutcome === "cancelled") controller.abort();
                    else {
                        clock.mockReturnValue(start - 86_400_000);
                        monotonic = deadline + 1;
                    }
                    return executor.execute(getVmSwitchRequest(), {
                        ...executorContext(),
                        signal: controller.signal,
                    });
                });

                await expect(result).rejects.toMatchObject({
                    code: "hyper-v-network-elevation-termination-unconfirmed",
                    terminationDiagnostic: {
                        execution: {
                            lastOperation: "Get-VMSwitch",
                            lastSessionError: null,
                            activeExecutions: 0,
                            pendingExecutions: 0,
                        },
                    },
                });
            } finally {
                clock.mockRestore();
            }
        },
    );

    it.each([
        "ack-before-exit",
        "ack-after-stdin-eof",
        "exit-before-ack",
        "invalid-ack",
        "duplicate-ack",
        "exit-before-duplicate-ack",
        "exit-before-truncated-duplicate-ack",
        "truncated-invalid-ack",
        "truncated-short-prefix",
        "exit-before-ack-with-extra-line",
        "premature-ack",
        "wrong-token-progress",
        "wrong-token-progress-followed-by-control",
        "unknown-progress-stage",
        "protocol-failure-followed-by-control",
        "elevated-child-failure-followed-by-control",
        "bootstrap-failure-after-ready",
        "premature-session-output",
        "request-write-error-before-exit",
        "abrupt-stdin-error-truncated-eof",
        "graceful-force-timeout",
        "exit-before-force-late-child-failure",
        "force-before-exit-late-child-failure",
        "exit-and-stdout-before-force-no-close",
        "exit-stdin-error-late-child-failure",
        "ack-exit-wrapper-output-drain-timeout",
        "close-write-timeout",
        "close-write-timeout-delayed-success",
        "close-write-timeout-delayed-error",
        "ack-close-without-exit",
        "ack-exit-close-without-stdout-end",
        "ack-stdin-error",
    ] as const)(
        "handles correlated relay terminal protocol (%s) without depending on close for success",
        async (order) => {
            const usesAbruptForceTimer = order === "abrupt-stdin-error-truncated-eof";
            const usesInvalidProgress = order === "wrong-token-progress"
                || order === "wrong-token-progress-followed-by-control"
                || order === "unknown-progress-stage";
            const usesAbsorbingFailure = order === "protocol-failure-followed-by-control"
                || order === "elevated-child-failure-followed-by-control"
                || order === "bootstrap-failure-after-ready";
            const usesPrematureSessionOutput = order === "premature-session-output";
            const usesRequestWriteError = order === "request-write-error-before-exit";
            const usesLateForceOrdering = order === "exit-before-force-late-child-failure"
                || order === "force-before-exit-late-child-failure";
            const usesPreForceEvidence = order === "exit-and-stdout-before-force-no-close"
                || order === "exit-stdin-error-late-child-failure";
            const usesWrapperOutputDrain = order === "ack-exit-wrapper-output-drain-timeout";
            const usesForceTimer = usesAbruptForceTimer
                || order === "graceful-force-timeout"
                || usesLateForceOrdering
                || usesPreForceEvidence
                || usesInvalidProgress
                || usesAbsorbingFailure
                || usesPrematureSessionOutput
                || usesRequestWriteError
                || usesWrapperOutputDrain;
            const forceKillsProcess = usesAbruptForceTimer
                || order === "graceful-force-timeout"
                || order === "force-before-exit-late-child-failure";
            const forceKillsRelay = forceKillsProcess
                || usesInvalidProgress
                || usesAbsorbingFailure
                || usesPrematureSessionOutput
                || usesRequestWriteError;
            const autoCompletesForceProcess = forceKillsRelay && !usesLateForceOrdering;
            const usesCloseWriteTimer = order === "close-write-timeout"
                || order === "close-write-timeout-delayed-success"
                || order === "close-write-timeout-delayed-error";
            const usesFakeTimers = usesForceTimer || usesCloseWriteTimer;
            if (usesFakeTimers) vi.useFakeTimers();
            const events = new EventEmitter();
            const stdoutEvents = new EventEmitter();
            const stderr = new EventEmitter();
            const stdout = Object.assign(stdoutEvents, { setEncoding: () => stdout });
            const kill = vi.fn(() => {
                if (autoCompletesForceProcess) {
                    if (usesAbruptForceTimer) stdout.emit("data", "CCC_HYPER_V_ELEVATED_");
                    events.emit("exit", 1, null);
                    stdout.emit("end");
                    events.emit("close", 1, null);
                }
                return true;
            });
            let input = "";
            let terminalToken = "";
            let launchMaximumDuration = 0;
            let launchObserved = false;
            let closeObserved = false;
            let stdinEndedAfterCloseWrite = false;
            let stdinEndCalls = 0;
            let completeAfterStdinEnd: (() => void) | null = null;
            let closeWriteSettled: ((error?: Error) => void) | null = null;
            let deferredInvalidProgressResponse = "";
            let simulationError: unknown = null;

            const acceptInput = (chunk: string) => {
                input += chunk;
                let index = input.indexOf("\n");
                while (index >= 0) {
                    const line = input.slice(0, index);
                    input = input.slice(index + 1);
                    if (!launchObserved) {
                        const envelope: unknown = JSON.parse(Buffer.from(line, "base64").toString("utf8"));
                        if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
                            throw new Error("invalid launch envelope");
                        }
                        const childSource = stagedChildSource(envelope);
                        const duration = Reflect.get(envelope, "maximumDurationMilliseconds");
                        const childInitialDuration = Number(childSource.match(/\$U=\[long\]([0-9]+);/)?.[1]);
                        expect(Number.isSafeInteger(childInitialDuration)).toBe(true);
                        expect(childInitialDuration).toBeGreaterThan(0);
                        expect(childInitialDuration).toBeLessThanOrEqual(30_000);
                        launchMaximumDuration = Number(duration);
                        expect(Number.isSafeInteger(launchMaximumDuration)).toBe(true);
                        expect(launchMaximumDuration).toBeGreaterThan(0);
                        expect(launchMaximumDuration).toBeLessThanOrEqual(childInitialDuration);
                        expect(childSource).toContain(`$P='${Reflect.get(envelope, "pipeName")}'`);
                        expect(childSource).toContain(`$N='${Reflect.get(envelope, "nonce")}'`);
                        expect(childSource).toContain(`$D=[long]${Reflect.get(envelope, "deadlineUnixMilliseconds")}`);
                        expect(childSource).toContain("nonce=$N;pid=$PID;startTicks=$S;administrator=[bool]$A");
                        const observedToken = Reflect.get(envelope, "terminalToken");
                        if (typeof observedToken !== "string") throw new Error("missing terminal token");
                        expect(childSource).not.toContain(observedToken);
                        terminalToken = observedToken;
                        launchObserved = true;
                        queueMicrotask(() => stdout.emit(
                            "data",
                            (usesPrematureSessionOutput
                                ? `${HYPER_V_WINDOWS_SESSION_RESPONSE_PREFIX}premature\n`
                                : "")
                                + "CCC_HYPER_V_ELEVATED_NETWORK_REQUEST\n",
                        ));
                    } else if (line === "CCC_HYPER_V_ELEVATED_NETWORK_APPROVE"
                        || line.startsWith("CCC_HYPER_V_ELEVATED_NETWORK_APPROVE:")) {
                        const approvalDuration = Number(line.slice("CCC_HYPER_V_ELEVATED_NETWORK_APPROVE:".length));
                        expect(Number.isSafeInteger(approvalDuration)).toBe(true);
                        expect(approvalDuration).toBeGreaterThan(0);
                        expect(approvalDuration).toBeLessThanOrEqual(launchMaximumDuration);
                        queueMicrotask(() => {
                            if (order === "premature-ack") {
                                stdout.emit(
                                    "data",
                                    `CCC_HYPER_V_ELEVATED_NETWORK_TERMINAL:${terminalToken}\n`,
                                );
                                stdout.emit("end");
                                events.emit("exit", 1, null);
                                events.emit("close", 1, null);
                                return;
                            }
                            if (usesInvalidProgress) {
                                stdout.emit("data", "CCC_HYPER_V_ELEVATED_NETWORK_RELAY_READY\n");
                            }
                            const differentToken = terminalToken.startsWith("0")
                                ? `1${terminalToken.slice(1)}`
                                : `0${terminalToken.slice(1)}`;
                            const progressLine = order === "wrong-token-progress"
                                || order === "wrong-token-progress-followed-by-control"
                                ? `CCC_HYPER_V_ELEVATED_NETWORK_PROGRESS:${differentToken}:relay-ready\n`
                                : order === "unknown-progress-stage"
                                    ? `CCC_HYPER_V_ELEVATED_NETWORK_PROGRESS:${terminalToken}:native-secret\n`
                                    : `CCC_HYPER_V_ELEVATED_NETWORK_PROGRESS:${terminalToken}:relay-ready\n`;
                            const postRejectionControlLines = order === "wrong-token-progress-followed-by-control"
                                ? `CCC_HYPER_V_ELEVATED_NETWORK_PROGRESS:${terminalToken}:finalizer-entered\n`
                                    + "CCC_HYPER_V_ELEVATED_NETWORK_FAILURE:"
                                    + "hyper-v-network-elevation-termination-unconfirmed\n"
                                : "";
                            // A code the relay can only reach before it announces readiness,
                            // arriving after it. Reachable today only by a relay that lies;
                            // pinned so a future second elevation attempt cannot quietly turn
                            // a may-have-run mutation into a proven-not-run one.
                            const bootstrapFailureAfterReady = order === "bootstrap-failure-after-ready"
                                ? "CCC_HYPER_V_ELEVATED_NETWORK_FAILURE:"
                                    + "hyper-v-network-elevation-cancelled\n"
                                : "";
                            const absorbingFailureLines = order === "protocol-failure-followed-by-control"
                                ? "CCC_HYPER_V_ELEVATED_NETWORK_FAILURE:"
                                    + "hyper-v-network-elevation-protocol-invalid\n"
                                    + `CCC_HYPER_V_ELEVATED_NETWORK_PROGRESS:${terminalToken}:finalizer-entered\n`
                                    + "CCC_HYPER_V_ELEVATED_NETWORK_FAILURE:"
                                    + "hyper-v-network-elevation-termination-unconfirmed\n"
                                : order === "elevated-child-failure-followed-by-control"
                                    ? "CCC_HYPER_V_ELEVATED_NETWORK_FAILURE:"
                                        + "hyper-v-network-elevation-termination-unconfirmed\n"
                                        + `CCC_HYPER_V_ELEVATED_NETWORK_PROGRESS:${terminalToken}:finalizer-entered\n`
                                        + "CCC_HYPER_V_ELEVATED_NETWORK_FAILURE:"
                                        + "hyper-v-network-elevation-protocol-invalid\n"
                                    : "";
                            stdout.emit(
                                "data",
                                (usesInvalidProgress ? "" : "CCC_HYPER_V_ELEVATED_NETWORK_RELAY_READY\n")
                                + progressLine
                                + postRejectionControlLines
                                + bootstrapFailureAfterReady
                                + absorbingFailureLines
                                + deferredInvalidProgressResponse,
                            );
                        });
                    } else if (line.startsWith(HYPER_V_WINDOWS_SESSION_REQUEST_PREFIX)) {
                        const encoded = line.slice(HYPER_V_WINDOWS_SESSION_REQUEST_PREFIX.length);
                        const frame: unknown = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
                        if (!frame || typeof frame !== "object" || Array.isArray(frame)) {
                            throw new Error("invalid request frame");
                        }
                        const id = Reflect.get(frame, "id");
                        if (typeof id !== "string") throw new Error("missing request id");
                        const reply = Buffer.from(JSON.stringify({
                            id,
                            code: 0,
                            stdout: successEnvelope("Get-VM"),
                        }), "utf8").toString("base64");
                        const responseLine = `${HYPER_V_WINDOWS_SESSION_RESPONSE_PREFIX}${reply}\n`;
                        if (usesInvalidProgress) deferredInvalidProgressResponse = responseLine;
                        else queueMicrotask(() => {
                            stdout.emit("data", responseLine);
                            if (usesAbruptForceTimer) {
                                stdinEvents.emit("error", new Error("simulated abrupt stdin failure"));
                            }
                        });
                    } else if (line.startsWith(`${elevationClosePrefix}${terminalToken}:`)) {
                        const [closeDeadline, closeDuration] = line.slice(`${elevationClosePrefix}${terminalToken}:`.length).split(":");
                        expect(closeDeadline).toMatch(/^[0-9]{13}$/);
                        expect(Number(closeDeadline)).toBeGreaterThanOrEqual(Date.now());
                        expect(Number(closeDeadline)).toBeLessThanOrEqual(Date.now() + 5_000);
                        expect(Number(closeDuration)).toBeGreaterThan(0);
                        expect(Number(closeDuration)).toBeLessThanOrEqual(5_000);
                        closeObserved = true;
                        expect(stdinEndedAfterCloseWrite).toBe(false);
                        const completeRelay = () => {
                            if (order === "ack-close-without-exit"
                                || order === "ack-exit-close-without-stdout-end") {
                                stdout.emit(
                                    "data",
                                    `CCC_HYPER_V_ELEVATED_NETWORK_PROGRESS:${terminalToken}:finalizer-entered\n`
                                    + `CCC_HYPER_V_ELEVATED_NETWORK_PROGRESS:${terminalToken}:terminal-write-entered\n`,
                                );
                            }
                            if (order === "invalid-ack") {
                                stdout.emit("data", "CCC_HYPER_V_ELEVATED_NETWORK_TERMINAL:invalid\n");
                                stdout.emit("end");
                                events.emit("exit", 1, null);
                                events.emit("close", 1, null);
                                return;
                            }
                            if (order === "truncated-invalid-ack") {
                                stdout.emit("data", "CCC_HYPER_V_ELEVATED_NETWORK_TERMINAL:invalid");
                                events.emit("exit", 1, null);
                                stdout.emit("end");
                                events.emit("close", 1, null);
                                return;
                            }
                            if (order === "truncated-short-prefix") {
                                stdout.emit("data", "CCC_HYPER_V_ELEVATED_");
                                events.emit("exit", 1, null);
                                stdout.emit("end");
                                events.emit("close", 1, null);
                                return;
                            }
                            if (order === "exit-before-force-late-child-failure") {
                                events.emit("exit", 1, null);
                                return;
                            }
                            if (order === "exit-and-stdout-before-force-no-close") {
                                events.emit("exit", 1, null);
                                stdout.emit("end");
                                return;
                            }
                            if (order === "exit-stdin-error-late-child-failure") {
                                events.emit("exit", 1, null);
                                stdinEvents.emit("error", new Error("simulated late stdin error"));
                                queueMicrotask(() => {
                                    stdout.emit(
                                        "data",
                                        "CCC_HYPER_V_ELEVATED_NETWORK_FAILURE:"
                                        + "hyper-v-network-elevation-termination-unconfirmed\n",
                                    );
                                    stdout.emit("end");
                                });
                                return;
                            }
                            const acknowledge = () => {
                                expect(stdinEndedAfterCloseWrite).toBe(true);
                                stdout.emit(
                                    "data",
                                    `CCC_HYPER_V_ELEVATED_NETWORK_TERMINAL:${terminalToken}\n`,
                                );
                            };
                            if (order === "ack-exit-wrapper-output-drain-timeout") {
                                acknowledge();
                                events.emit("exit", 0, null);
                                return;
                            }
                            if (order === "ack-close-without-exit") {
                                acknowledge();
                                stdout.emit("end");
                                events.emit("close", 0, null);
                            } else if (order === "ack-exit-close-without-stdout-end") {
                                acknowledge();
                                events.emit("exit", 0, null);
                                events.emit("close", 0, null);
                            } else if (order === "exit-before-duplicate-ack") {
                                events.emit("exit", 0, null);
                                stdout.emit(
                                    "data",
                                    `CCC_HYPER_V_ELEVATED_NETWORK_TERMINAL:${terminalToken}\n`
                                    + `CCC_HYPER_V_ELEVATED_NETWORK_TERMINAL:${terminalToken}\n`,
                                );
                                stdout.emit("end");
                            } else if (order === "exit-before-truncated-duplicate-ack") {
                                events.emit("exit", 0, null);
                                stdout.emit(
                                    "data",
                                    `CCC_HYPER_V_ELEVATED_NETWORK_TERMINAL:${terminalToken}\n`
                                    + `CCC_HYPER_V_ELEVATED_NETWORK_TERMINAL:${terminalToken}`,
                                );
                                stdout.emit("end");
                            } else if (order === "exit-before-ack-with-extra-line") {
                                events.emit("exit", 0, null);
                                stdout.emit(
                                    "data",
                                    `CCC_HYPER_V_ELEVATED_NETWORK_TERMINAL:${terminalToken}\n`
                                    + "unexpected-after-terminal\n",
                                );
                                stdout.emit("end");
                            } else if (order === "ack-before-exit"
                                || order === "ack-stdin-error"
                                || order === "duplicate-ack") {
                                acknowledge();
                                if (order === "duplicate-ack") acknowledge();
                                stdout.emit("end");
                                events.emit("exit", 0, null);
                            } else {
                                events.emit("exit", 0, null);
                                acknowledge();
                                stdout.emit("end");
                            }
                        };
                        if (order === "ack-after-stdin-eof") completeAfterStdinEnd = completeRelay;
                        else if (order !== "graceful-force-timeout"
                            && order !== "force-before-exit-late-child-failure") {
                            queueMicrotask(completeRelay);
                        }
                    }
                    index = input.indexOf("\n");
                }
            };
            const stdinEvents = new EventEmitter();
            const stdin = Object.assign(stdinEvents, {
                write(chunk: string, settled?: (error?: Error) => void) {
                    try {
                        if (usesRequestWriteError
                            && chunk.startsWith(HYPER_V_WINDOWS_SESSION_REQUEST_PREFIX)) {
                            settled?.(new Error("simulated request write failure"));
                            return true;
                        }
                        if (usesCloseWriteTimer && chunk.startsWith(elevationClosePrefix)) {
                            closeObserved = true;
                            closeWriteSettled = settled ?? null;
                            return true;
                        }
                        acceptInput(chunk);
                        settled?.();
                        return true;
                    } catch (error) {
                        simulationError = error;
                        settled?.(error instanceof Error ? error : new Error("simulation failed"));
                        return false;
                    }
                },
                end() {
                    stdinEndCalls += 1;
                    stdinEndedAfterCloseWrite = true;
                    stdinEvents.emit("finish");
                    const deferred = completeAfterStdinEnd;
                    completeAfterStdinEnd = null;
                    if (deferred) queueMicrotask(deferred);
                    if (usesCloseWriteTimer) {
                        const delayedSettlement = closeWriteSettled;
                        closeWriteSettled = null;
                        if (order === "close-write-timeout-delayed-success") delayedSettlement?.();
                        if (order === "close-write-timeout-delayed-error") {
                            delayedSettlement?.(new Error("simulated delayed close-write failure"));
                        }
                        queueMicrotask(() => {
                            stdout.emit("end");
                            events.emit("exit", 1, null);
                            events.emit("close", 1, null);
                        });
                    }
                    if (order === "ack-stdin-error" && stdinEndCalls === 1) {
                        stdinEvents.emit("error", new Error("simulated stdin close failure"));
                    }
                    return stdin;
                },
            });
            const child = Object.assign(events, { stdin, stdout, stderr, kill });
            childProcessMocks.spawn.mockReset();
            childProcessMocks.spawn.mockReturnValueOnce(child);

            const resultPromise = withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 30_000,
            }, (executor) => executor.execute(getVmRequest(), executorContext()));
            const expectsFailure = order === "invalid-ack"
                || order === "duplicate-ack"
                || order === "exit-before-duplicate-ack"
                || order === "exit-before-truncated-duplicate-ack"
                || order === "truncated-invalid-ack"
                || order === "truncated-short-prefix"
                || order === "exit-before-ack-with-extra-line"
                || order === "premature-ack"
                || order === "abrupt-stdin-error-truncated-eof"
                || order === "graceful-force-timeout"
                || usesLateForceOrdering
                || usesPreForceEvidence
                || order === "elevated-child-failure-followed-by-control"
                || usesRequestWriteError
                || usesWrapperOutputDrain
                || order === "close-write-timeout"
                || order === "close-write-timeout-delayed-success"
                || order === "close-write-timeout-delayed-error"
                || order === "ack-close-without-exit"
                || order === "ack-exit-close-without-stdout-end"
                || order === "ack-stdin-error";
            const expectedTerminationStage = order === "invalid-ack"
                || order === "duplicate-ack"
                || order === "exit-before-duplicate-ack"
                || order === "exit-before-truncated-duplicate-ack"
                || order === "truncated-invalid-ack"
                || order === "truncated-short-prefix"
                || order === "exit-before-ack-with-extra-line"
                || order === "premature-ack"
                ? "relay-terminal-ack-invalid"
                : order === "elevated-child-failure-followed-by-control"
                    ? "elevated-child"
                : order === "ack-close-without-exit"
                    ? "relay-process-exit-timeout"
                    : order === "ack-exit-close-without-stdout-end"
                        ? "relay-output-drain-timeout"
                        : usesWrapperOutputDrain
                            ? "relay-output-drain-timeout"
                        : order === "graceful-force-timeout"
                            ? "relay-terminal-ack-missing"
                            : usesLateForceOrdering
                                ? "elevated-child"
                                : order === "exit-stdin-error-late-child-failure"
                                    ? "elevated-child"
                                    : order === "exit-and-stdout-before-force-no-close"
                                        ? "relay-terminal-ack-missing"
                    : "relay-input-write";
            const settledResult = expectsFailure
                ? resultPromise.then(() => null, (error: unknown) => error)
                : resultPromise;
            let result: unknown;
            try {
                if (usesRequestWriteError) {
                    let settledEarly = false;
                    void resultPromise.then(
                        () => { settledEarly = true; },
                        () => { settledEarly = true; },
                    );
                    await vi.advanceTimersByTimeAsync(0);
                    expect(settledEarly).toBe(false);
                }
                if (usesWrapperOutputDrain) await vi.advanceTimersByTimeAsync(15_001);
                else if (usesForceTimer) await vi.advanceTimersByTimeAsync(10_001);
                else if (usesCloseWriteTimer) await vi.advanceTimersByTimeAsync(1_001);
                if (usesLateForceOrdering) {
                    if (order === "force-before-exit-late-child-failure") {
                        events.emit("exit", 1, null);
                    }
                    stdout.emit(
                        "data",
                        "CCC_HYPER_V_ELEVATED_NETWORK_FAILURE:"
                        + "hyper-v-network-elevation-termination-unconfirmed\n",
                    );
                    stdout.emit("end");
                    events.emit("close", 1, null);
                }
                result = await settledResult;
            } finally {
                if (usesFakeTimers) vi.useRealTimers();
            }

            expect(childProcessMocks.spawn).toHaveBeenCalledTimes(1);
            expect(childProcessMocks.spawn.mock.results[0]?.value).toBe(child);
            expect(simulationError).toBeNull();
            expect(launchObserved).toBe(true);
            expect(closeObserved).toBe(
                order !== "premature-ack"
                    && !usesAbruptForceTimer
                    && !usesInvalidProgress
                    && !usesAbsorbingFailure
                    && !usesPrematureSessionOutput
                    && !usesRequestWriteError,
            );
            expect(stdinEndedAfterCloseWrite).toBe(true);
            expect(stdinEndCalls).toBe(1);
            if (forceKillsRelay) expect(kill).toHaveBeenCalledTimes(1);
            else expect(kill).not.toHaveBeenCalled();
            if (order === "bootstrap-failure-after-ready" || usesInvalidProgress
                || order === "protocol-failure-followed-by-control") {
                // Not `protocol-invalid`, which is itself a proven-not-started code and would
                // preserve the claim being rejected. `relay-failed` is indeterminate.
                expect(result).toMatchObject({
                    status: null,
                    stdout: "",
                    error: "hyper-v-network-elevation-relay-failed",
                });
            } else if (usesPrematureSessionOutput) {
                expect(result).toMatchObject({
                    status: null,
                    stdout: "",
                    error: "hyper-v-network-elevation-protocol-invalid",
                });
            } else if (expectsFailure) {
                expect(result).toMatchObject({
                    code: "hyper-v-network-elevation-termination-unconfirmed",
                    terminationStage: expectedTerminationStage,
                });
                if (order === "abrupt-stdin-error-truncated-eof") {
                    expect(result).toMatchObject({
                        terminationDiagnostic: {
                            relay: {
                                shutdownMode: "abrupt",
                                progressStage: "relay-ready",
                                closeWriteStatus: "not-started",
                                forceExpired: true,
                            },
                            execution: {
                                lastOperation: "Get-VM",
                                lastSessionError: null,
                            },
                        },
                    });
                }
                if (usesPreForceEvidence) {
                    expect(result).toMatchObject({
                        terminationDiagnostic: {
                            relay: {
                                shutdownMode: order === "exit-stdin-error-late-child-failure"
                                    ? "abrupt"
                                    : "graceful",
                                processExited: true,
                                stdoutDrained: true,
                                forceExpired: true,
                            },
                        },
                    });
                }
                if (order === "elevated-child-failure-followed-by-control") {
                    expect(result).toMatchObject({
                        terminationDiagnostic: {
                            relay: { progressStage: "relay-ready" },
                        },
                    });
                }
                if (usesWrapperOutputDrain) {
                    expect(result).toMatchObject({
                        terminationDiagnostic: {
                            relay: {
                                shutdownMode: "abrupt",
                                processExited: true,
                                stdoutDrained: false,
                                forceExpired: true,
                            },
                        },
                    });
                }
                if (order === "close-write-timeout"
                    || order === "close-write-timeout-delayed-success"
                    || order === "close-write-timeout-delayed-error") {
                    expect(result).toMatchObject({
                        terminationDiagnostic: {
                            relay: {
                                shutdownMode: "abrupt",
                                closeWriteStatus: "timed-out",
                            },
                        },
                    });
                }
                if (order === "graceful-force-timeout") {
                    expect(result).toMatchObject({
                        terminationDiagnostic: {
                            relay: {
                                shutdownMode: "abrupt",
                                closeWriteStatus: "succeeded",
                                forceExpired: true,
                            },
                        },
                    });
                }
                if (usesLateForceOrdering) {
                    expect(result).toMatchObject({
                        terminationDiagnostic: {
                            relay: {
                                shutdownMode: "abrupt",
                                stdoutDrained: true,
                                forceExpired: true,
                            },
                        },
                    });
                }
                if (usesRequestWriteError) {
                    expect(result).toMatchObject({
                        terminationDiagnostic: {
                            execution: { pendingExecutions: 0 },
                        },
                    });
                }
                if (order === "ack-close-without-exit"
                    || order === "ack-exit-close-without-stdout-end") {
                    expect(result).toMatchObject({
                        terminationDiagnostic: {
                            relay: {
                                shutdownMode: "graceful",
                                progressStage: "terminal-write-entered",
                            },
                        },
                    });
                }
            } else {
                expect(result).toEqual({ status: 0, stdout: successEnvelope("Get-VM") });
            }
        },
    );

    it("still fails closed when the outer relay never confirms termination", async () => {
        vi.useFakeTimers();
        try {
            const relay = fakeRelay();
            const process: HyperVElevatedNetworkRelayProcess = {
                ...relay.process,
                completion: new Promise(() => undefined),
                diagnostic() {
                    throw new Error("native secret");
                },
                close() {},
                kill() {},
            };

            const result = withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 30_000,
                spawnRelay: async (request) => {
                    request.onBeforeElevation();
                    return process;
                },
            }, (executor) => executor.execute(getVmRequest(), executorContext()));

            const rejection = expect(result).rejects.toMatchObject({
                code: "hyper-v-network-elevation-termination-unconfirmed",
                message: "hyper-v-network-elevation-termination-unconfirmed",
                terminationStage: "relay-completion-timeout",
                terminationDiagnostic: {
                    relay: null,
                },
            });
            await vi.advanceTimersByTimeAsync(14_999);
            expect(vi.getTimerCount()).toBeGreaterThan(0);
            await vi.advanceTimersByTimeAsync(1);
            await rejection;
        } finally {
            vi.useRealTimers();
        }
    });

    it("adopts the relay even when its optional diagnostic accessor throws", async () => {
        const relay = fakeRelay();
        Object.defineProperty(relay.process, "diagnostic", {
            configurable: true,
            get() {
                throw new Error("native secret");
            },
        });

        const result = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            spawnRelay: async (request) => {
                request.onBeforeElevation();
                return relay.process;
            },
        }, (executor) => executor.execute(getVmRequest(), executorContext()));

        expect(result).toEqual({ status: 0, stdout: successEnvelope("Get-VM") });
        expect(relay.gracefullyClosed()).toBe(true);
        expect(relay.forceKilled()).toBe(false);
    });

    it.each([
        "rejected",
        "unknown-code",
        "null-stage",
        "invalid-stage",
        "nontermination-with-stage",
        "wrapper-only-stage",
        "missing-field",
        "array",
        "throwing-getter",
        "revoked-proxy",
        "invalid-stage-provider",
        "wrapper-stage-provider",
    ] as const)(
        "fails closed for a %s injected relay completion",
        async (completionKind) => {
            const relay = fakeRelay();
            const secret = "native completion secret";
            const result = withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 30_000,
                spawnRelay: async (request) => {
                    request.onBeforeElevation();
                    const process = { ...relay.process };
                    let completion: unknown;
                    if (completionKind === "rejected"
                        || completionKind === "invalid-stage-provider"
                        || completionKind === "wrapper-stage-provider") {
                        completion = Promise.reject(new Error(secret));
                    } else if (completionKind === "unknown-code") {
                        completion = Promise.resolve({ errorCode: secret, terminationStage: null });
                    } else if (completionKind === "null-stage") {
                        completion = Promise.resolve({
                            errorCode: "hyper-v-network-elevation-termination-unconfirmed",
                            terminationStage: null,
                        });
                    } else if (completionKind === "invalid-stage") {
                        completion = Promise.resolve({
                            errorCode: "hyper-v-network-elevation-termination-unconfirmed",
                            terminationStage: secret,
                        });
                    } else if (completionKind === "nontermination-with-stage") {
                        completion = Promise.resolve({
                            errorCode: "hyper-v-network-elevation-relay-failed",
                            terminationStage: "relay-terminal-ack-missing",
                        });
                    } else if (completionKind === "wrapper-only-stage") {
                        completion = Promise.resolve({
                            errorCode: "hyper-v-network-elevation-termination-unconfirmed",
                            terminationStage: "relay-completion-timeout",
                        });
                    } else if (completionKind === "missing-field") {
                        completion = Promise.resolve({ errorCode: null });
                    } else if (completionKind === "array") {
                        completion = Promise.resolve([]);
                    } else if (completionKind === "revoked-proxy") {
                        const revocable = Proxy.revocable({ errorCode: null, terminationStage: null }, {});
                        revocable.revoke();
                        completion = Promise.resolve(revocable.proxy);
                    } else {
                        const value = { terminationStage: null };
                        Object.defineProperty(value, "errorCode", {
                            get() {
                                throw new Error(secret);
                            },
                        });
                        completion = Promise.resolve(value);
                    }
                    Object.defineProperty(process, "completion", { value: completion });
                    if (completionKind === "invalid-stage-provider"
                        || completionKind === "wrapper-stage-provider") {
                        Object.defineProperty(process, "terminationStage", {
                            value: () => completionKind === "invalid-stage-provider"
                                ? secret
                                : "relay-completion-timeout",
                        });
                    }
                    return process;
                },
            }, (executor) => executor.execute(getVmRequest(), executorContext()));

            const observed = await result.then(() => null, (error: unknown) => error);
            expect(observed).toMatchObject({
                code: "hyper-v-network-elevation-termination-unconfirmed",
                terminationStage: "relay-completion-timeout",
            });
            expect(JSON.stringify(observed)).not.toContain(secret);
            expect(relay.forceKilled()).toBe(true);
        },
    );

    it("bounds a throwing injected relay failure provider", async () => {
        const relay = fakeRelay();
        const secret = "native failure provider secret";
        const process: HyperVElevatedNetworkRelayProcess = {
            ...relay.process,
            failureCode() {
                throw new Error(secret);
            },
        };

        const observed = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            spawnRelay: async (request) => {
                request.onBeforeElevation();
                return process;
            },
        }, (executor) => executor.execute(getVmRequest(), executorContext()))
            .then(() => null, (error: unknown) => error);

        expect(observed).toMatchObject({ code: "hyper-v-network-elevation-protocol-invalid" });
        expect(JSON.stringify(observed)).not.toContain(secret);
    });

    it("bounds an unknown injected relay failure code", async () => {
        const relay = fakeRelay();
        const secret = "native unknown failure code";
        const process = { ...relay.process };
        Object.defineProperty(process, "failureCode", { value: () => secret });

        const observed = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            spawnRelay: async (request) => {
                request.onBeforeElevation();
                return process;
            },
        }, (executor) => executor.execute(getVmRequest(), executorContext()))
            .then(() => null, (error: unknown) => error);

        expect(observed).toMatchObject({ code: "hyper-v-network-elevation-protocol-invalid" });
        expect(JSON.stringify(observed)).not.toContain(secret);
    });

    it.each(["throwing-getter", "throwing-proxy"] as const)(
        "keeps a bounded relay failure authoritative over a %s callback result",
        async (resultKind) => {
            const relay = fakeRelay();
            const process: HyperVElevatedNetworkRelayProcess = {
                ...relay.process,
                completion: Promise.resolve({
                    errorCode: "hyper-v-network-elevation-relay-failed",
                    terminationStage: null,
                }),
            };
            const secret = "native callback getter secret";

            const observed = await withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 30_000,
                spawnRelay: async (request) => {
                    request.onBeforeElevation();
                    return process;
                },
            }, async (executor) => {
                await executor.execute(getVmRequest(), executorContext());
                if (resultKind === "throwing-proxy") {
                    return new Proxy({}, {
                        get(_target, property) {
                            if (property === "then") return undefined;
                            throw new Error(secret);
                        },
                    });
                }
                return Object.defineProperty({}, "status", {
                    get() {
                        throw new Error(secret);
                    },
                });
            }).then(() => null, (error: unknown) => error);

            expect(observed).toMatchObject({ code: "hyper-v-network-elevation-relay-failed" });
            expect(JSON.stringify(observed)).not.toContain(secret);
        },
    );

    it("extracts diagnostics only from a correlated termination error", () => {
        const termination = new HyperVElevatedNetworkSessionError(
            "hyper-v-network-elevation-termination-unconfirmed",
            "relay-process-exit-timeout",
        );
        expect(getHyperVElevatedNetworkTerminationStage(termination)).toBe("relay-process-exit-timeout");
        expect(getHyperVElevatedNetworkTerminationDiagnostic(termination)).toBeNull();

        const relayDiagnostic = {
            shutdownMode: "abrupt" as const,
            progressStage: "request-forwarded" as const,
            closeWriteStatus: "not-started" as const,
            processExited: false,
            stdoutDrained: false,
            stderrObserved: false,
            forceExpired: true,
        };
        const executionDiagnostic = {
            lastOperation: "Get-VM" as const,
            lastSessionError: "hyper-v-windows-session-queue-timeout" as const,
            activeExecutions: 1,
            pendingExecutions: 1,
        };
        Reflect.set(relayDiagnostic, "terminalToken", "native-secret");
        Reflect.set(executionDiagnostic, "pid", 42);
        const diagnostic = new HyperVElevatedNetworkSessionError(
            "hyper-v-network-elevation-termination-unconfirmed",
            "relay-terminal-ack-missing",
            {
                relay: relayDiagnostic,
                execution: executionDiagnostic,
            },
        );
        expect(getHyperVElevatedNetworkTerminationDiagnostic(diagnostic)).toEqual({
            relay: {
                shutdownMode: "abrupt",
                progressStage: "request-forwarded",
                closeWriteStatus: "not-started",
                processExited: false,
                stdoutDrained: false,
                stderrObserved: false,
                forceExpired: true,
            },
            execution: {
                lastOperation: "Get-VM",
                lastSessionError: "hyper-v-windows-session-queue-timeout",
                activeExecutions: 1,
                pendingExecutions: 1,
            },
        });

        const highCount = new HyperVElevatedNetworkSessionError(
            "hyper-v-network-elevation-termination-unconfirmed",
            "relay-terminal-ack-missing",
            {
                relay: null,
                execution: {
                    lastOperation: "Get-VM",
                    lastSessionError: null,
                    activeExecutions: 1_000,
                    pendingExecutions: 1_000,
                },
            },
        );
        expect(getHyperVElevatedNetworkTerminationDiagnostic(highCount)).toMatchObject({
            execution: { activeExecutions: 1_000, pendingExecutions: 1_000 },
        });

        const invalidStage = new HyperVElevatedNetworkSessionError(
            "hyper-v-network-elevation-termination-unconfirmed",
            "relay-terminal-ack-missing",
            {
                relay: null,
                execution: {
                    lastOperation: "Get-VM",
                    lastSessionError: null,
                    activeExecutions: 0,
                    pendingExecutions: 0,
                },
            },
        );
        Reflect.set(invalidStage, "terminationStage", "native-secret");
        expect(getHyperVElevatedNetworkTerminationStage(invalidStage)).toBeNull();
        expect(getHyperVElevatedNetworkTerminationDiagnostic(invalidStage)).toBeNull();

        const invalidDiagnostic = new HyperVElevatedNetworkSessionError(
            "hyper-v-network-elevation-termination-unconfirmed",
            "relay-terminal-ack-missing",
            {
                relay: {
                    shutdownMode: "C:\\secret\nINJECT",
                    progressStage: "token=abc",
                    closeWriteStatus: "not-started",
                    processExited: false,
                    stdoutDrained: false,
                    stderrObserved: false,
                    forceExpired: true,
                },
                execution: {
                    lastOperation: "Get-VM",
                    lastSessionError: "native text",
                    activeExecutions: 1,
                    pendingExecutions: 0,
                },
            } as never,
        );
        expect(getHyperVElevatedNetworkTerminationDiagnostic(invalidDiagnostic)).toBeNull();
        Reflect.set(diagnostic, "terminationDiagnostic", {
            relay: { shutdownMode: "native secret" },
            execution: {},
        });
        expect(getHyperVElevatedNetworkTerminationDiagnostic(diagnostic)).toBeNull();

        const throwing = new HyperVElevatedNetworkSessionError(
            "hyper-v-network-elevation-termination-unconfirmed",
            "relay-terminal-ack-missing",
        );
        const throwingSnapshot = {};
        Object.defineProperty(throwingSnapshot, "relay", {
            get() {
                throw new Error("native secret");
            },
        });
        Reflect.set(throwing, "terminationDiagnostic", throwingSnapshot);
        expect(() => getHyperVElevatedNetworkTerminationDiagnostic(throwing)).not.toThrow();
        expect(getHyperVElevatedNetworkTerminationDiagnostic(throwing)).toBeNull();

        let processExitedReads = 0;
        const changing = new HyperVElevatedNetworkSessionError(
            "hyper-v-network-elevation-termination-unconfirmed",
            "relay-terminal-ack-missing",
        );
        const changingRelay = {
            shutdownMode: "abrupt",
            progressStage: "request-forwarded",
            closeWriteStatus: "not-started",
            stdoutDrained: false,
            stderrObserved: false,
            forceExpired: true,
        };
        Object.defineProperty(changingRelay, "processExited", {
            get() {
                processExitedReads += 1;
                return processExitedReads === 1 ? true : "native secret";
            },
        });
        Reflect.set(changing, "terminationDiagnostic", {
            relay: changingRelay,
            execution: {
                lastOperation: "Get-VM",
                lastSessionError: null,
                activeExecutions: 0,
                pendingExecutions: 0,
            },
        });
        expect(getHyperVElevatedNetworkTerminationDiagnostic(changing)).toMatchObject({
            relay: { processExited: true },
        });
        expect(processExitedReads).toBe(1);

        const revoked = new HyperVElevatedNetworkSessionError(
            "hyper-v-network-elevation-termination-unconfirmed",
            "relay-terminal-ack-missing",
        );
        const revocable = Proxy.revocable({}, {});
        revocable.revoke();
        Reflect.set(revoked, "terminationDiagnostic", revocable.proxy);
        expect(getHyperVElevatedNetworkTerminationDiagnostic(revoked)).toBeNull();

        expect(Object.isFrozen(HYPER_V_ELEVATED_NETWORK_RELAY_PROGRESS_STAGES)).toBe(true);
        expect(Object.isFrozen(HYPER_V_ELEVATED_NETWORK_ERROR_CODES)).toBe(true);
        expect(Object.isFrozen(HYPER_V_ELEVATED_NETWORK_TERMINATION_STAGES)).toBe(true);
        expect(Object.isFrozen(HYPER_V_WINDOWS_OPERATIONS)).toBe(true);
        expect(Object.isFrozen(HYPER_V_WINDOWS_SESSION_ERROR_CODES)).toBe(true);
        expect(Reflect.set(
            HYPER_V_ELEVATED_NETWORK_RELAY_PROGRESS_STAGES,
            HYPER_V_ELEVATED_NETWORK_RELAY_PROGRESS_STAGES.length,
            "native-secret",
        )).toBe(false);

        const unrelated = new HyperVElevatedNetworkSessionError("hyper-v-network-elevation-cancelled");
        Reflect.set(unrelated, "terminationStage", "relay-input-write");
        expect(getHyperVElevatedNetworkTerminationStage(unrelated)).toBeNull();
        expect(getHyperVElevatedNetworkTerminationDiagnostic(unrelated)).toBeNull();
        expect(getHyperVElevatedNetworkTerminationStage(new Error("native secret"))).toBeNull();
    });

    it("pins the line-framed relay and its authentication controls", () => {
        const requestIndex = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf(
            "CCC_HYPER_V_ELEVATED_NETWORK_REQUEST",
        );
        const approvalIndex = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf(
            "CCC_HYPER_V_ELEVATED_NETWORK_APPROVE",
        );
        const runAsIndex = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf("[Diagnostics.Process]::Start($SI)");

        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toContain("$SI.Verb='RunAs'");
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toContain("$SI.UseShellExecute=$true");
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toContain("S-1-5-32-544");
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toContain("GetNamedPipeClientProcessId");
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toContain("startTicks");
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toContain("administrator");
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).not.toContain("CopyToAsync");
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).not.toContain("OpenStandardInput");
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toContain("[void]$Y.WaitForExit($M)");
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toContain("terminalToken");
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toContain(
            "CCC_HYPER_V_ELEVATED_NETWORK_PROGRESS:",
        );
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toMatch(/\b[A-Za-z][A-Za-z0-9-]* 'close-received'/);
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toMatch(/\b[A-Za-z][A-Za-z0-9-]* 'finalizer-entered'/);
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toMatch(/\b[A-Za-z][A-Za-z0-9-]* 'terminal-write-entered'/);
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toContain(
            "CCC_HYPER_V_ELEVATED_NETWORK_TERMINAL:",
        );
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).not.toContain("\0");
        // Node launches this relay directly with CreateProcessW, whose command-line limit is
        // 32,767 UTF-16 code units including NUL. Doubling each argument bounds every possible
        // quote/backslash escape; three more units cover quotes and a separating space.
        const relayArguments = [
            executable, "-WindowStyle", "Hidden", "-NoLogo", "-NoProfile", "-NonInteractive",
            "-ExecutionPolicy", "Bypass", "-Command", HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP,
        ];
        const quotedCommandLineUpperBound = relayArguments.reduce((length, argument) => length + 2 * argument.length + 3, 1);
        expect(quotedCommandLineUpperBound).toBeLessThanOrEqual(32_767);
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.match(/\.Verb='RunAs'/g)).toHaveLength(1);
        expect(requestIndex).toBeGreaterThanOrEqual(0);
        expect(approvalIndex).toBeGreaterThan(requestIndex);
        expect(runAsIndex).toBeGreaterThan(approvalIndex);

        // Three invariants the elevation's safety rests on, none of which was pinned. Each
        // holds in the source today; a later edit could drop any of them silently, and the
        // failure would be a privilege escalation rather than a broken test.
        const pipeConstruction = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf(
            "[IO.Pipes.NamedPipeServerStream]::new($P,",
        );
        const clientProcessCheck = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf(
            "GetNamedPipeClientProcessId",
        );
        const authenticationRead = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf("StartsWith('AUTH:')");
        expect(pipeConstruction, "the pipe must exist before anything can connect to it")
            .toBeGreaterThanOrEqual(0);
        expect(pipeConstruction, "and must be created before UAC launches the child")
            .toBeLessThan(runAsIndex);
        expect(clientProcessCheck, "the kernel-supplied peer identity is the primary check")
            .toBeGreaterThanOrEqual(0);
        expect(authenticationRead).toBeGreaterThanOrEqual(0);
        expect(
            clientProcessCheck,
            "it must be evaluated before any bytes from the peer are trusted",
        ).toBeLessThan(authenticationRead);
        // maxNumberOfServerInstances. One instance is what makes the name unsquattable: a
        // second CreateNamedPipe of it fails rather than racing for the connection.
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toContain(
            "[IO.Pipes.NamedPipeServerStream]::new($P,[IO.Pipes.PipeDirection]::InOut,1,",
        );
        const assetForward = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf(
            "$W.WriteLine($L);$W.Flush()",
        );
        const assetProgress = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf("'operation-asset-forwarded'");
        const requestValidation = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf(
            `if(-not $L.StartsWith('${HYPER_V_WINDOWS_SESSION_REQUEST_PREFIX}'))`,
        );
        const responseForward = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf(
            `-not $V.StartsWith('${HYPER_V_WINDOWS_SESSION_RESPONSE_PREFIX}'))`,
        );
        const closeForward = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf(
            `$K='${elevationClosePrefix}'+$Z+':'`,
        );
        const childCloseForward = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf(
            `$W.WriteLine('${HYPER_V_WINDOWS_SESSION_CLOSE_MARKER}')`,
        );
        const childCloseFlushed = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf("$W.Flush()", childCloseForward);
        const childExitWait = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf("$C.WaitForExit($M)");
        const pipeDisposal = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf("$Q.Dispose()");
        const terminalOutput = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf("if($CL-and $Z-match");
        expect(assetForward).toBeGreaterThanOrEqual(0);
        expect(assetProgress).toBeGreaterThan(assetForward);
        expect(assetProgress).toBeLessThan(requestValidation);
        expect(requestValidation).toBeLessThan(responseForward);
        expect(closeForward).toBeGreaterThanOrEqual(0);
        expect(closeForward).toBeLessThan(childCloseForward);
        expect(childCloseForward).toBeLessThan(childCloseFlushed);
        expect(childCloseFlushed).toBeLessThan(childExitWait);
        expect(childExitWait).toBeLessThan(pipeDisposal);
        expect(pipeDisposal).toBeLessThan(terminalOutput);
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toContain("$null-eq $L){throw 'input'}");
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toContain("$null-eq $V-or $V.Length-gt");
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toContain("[long]::TryParse(");
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).toContain(
            "[Diagnostics.Stopwatch]::StartNew()",
        );
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).not.toContain(
            "$G=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+5000",
        );
        expect(HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP).not.toMatch(/(?:Get|New|Set|Remove)-(?:VM|Net)/);
    });

    it("routes the exact generated relay through the Windows parser gate before UAC", () => {
        const validator = readFileSync(join(process.cwd(), "scripts", "validate-hyper-v-powershell.mjs"), "utf8");
        const command = readFileSync(join(
            process.cwd(),
            "scripts",
            "real-tests",
            "hyper-v-windows-network-command.mjs",
        ), "utf8");

        expect(validator).toContain("HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP");
        expect(validator).toContain("hyperVElevatedNetworkChildPrograms()");
        expect(validator).toContain('"--import", "tsx"');
        expect(validator).toContain("if (requireParser && useFullAssetSet && !elevatedRelayBootstrap)");
        expect(validator).toContain("if (requireParser && useFullAssetSet && !elevatedChild)");
        expect(command.indexOf("const parsed = runNodeTool(")).toBeLessThan(
            command.indexOf("return runNodeTool(esbuildPath"),
        );
        expect(command).toContain('process.platform === "win32" ? ["--require-parser"] : []');
    });

    it.skipIf(process.platform !== "win32").each([
        { native: 1223, expected: "cancelled" },
        { native: 5, expected: "launch" },
        { native: null, expected: "launch" },
    ])("classifies native RunAs failure $native without a cmdlet losing its identity", async ({ native, expected }) => {
        const { spawnSync } = await vi.importActual<typeof import("child_process")>("child_process");
        const nativePowerShell = await vi.importActual<typeof import("@ccc/device-lab/windows-system-powershell.js")>(
            "@ccc/device-lab/windows-system-powershell.js",
        );
        const interpreter = nativePowerShell.canonicalWindowsPowerShellPath();
        if (!interpreter) throw new Error("Canonical Windows PowerShell unavailable");
        const nativeStart = "[Diagnostics.Process]::Start($SI)";
        const call = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf(nativeStart);
        const start = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.lastIndexOf("try{", call);
        const end = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.indexOf(";Note 'runas-returned'", call);
        expect(call).toBeGreaterThanOrEqual(0);
        expect(start).toBeGreaterThanOrEqual(0);
        expect(end).toBeGreaterThan(call);
        // Execute the real relay's classifier. Replace only its native launch boundary, so this
        // fixture cannot request UAC or start an elevated process.
        const replacement = native === null ? "$null"
            : `(& { throw [ComponentModel.Win32Exception]::new(${native}) })`;
        const boundary = HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP.slice(start, end)
            .replace(nativeStart, replacement);
        const directory = mkdtempSync(join(tmpdir(), "ccc-runas-classifier-"));
        const scriptPath = join(directory, "failure.ps1");
        try {
            writeFileSync(scriptPath, Buffer.concat([
                Buffer.from([0xff, 0xfe]),
                Buffer.from(`$ErrorActionPreference='Stop';try{${boundary}}catch{[Console]::Out.WriteLine($_.Exception.Message)}`, "utf16le"),
            ]));
            const result = spawnSync(interpreter, [
                "-NoLogo", "-NoProfile", "-NonInteractive", "-File", scriptPath,
            ], { encoding: "utf8", windowsHide: true, timeout: 120000 });
            expect(result.error, result.stderr).toBeUndefined();
            expect(result.status, result.stderr).toBe(0);
            expect(result.stdout.trim()).toBe(expected);
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });

    it.each([undefined, 2_147_483_647])("exposes the staged loader and unchanged child for parsing (duration %s)", (maximumDurationMilliseconds) => {
        const { loader, child } = hyperVElevatedNetworkChildPrograms(maximumDurationMilliseconds);

        expect(loader).not.toBe(child);
        expect(loader).not.toContain("GzipStream");
        expect(loader.length).toBeLessThan(8_000);
        expect(child).not.toContain("GzipStream");
        expect(child).not.toContain("ReadToEnd()");
        const encoded = Buffer.from(child, "utf16le").toString("base64");
        expect(Buffer.from(encoded, "base64").toString("utf16le")).toBe(child);
        // Full-length pipe/nonce values and the 13-digit deadline are represented in this source.
        expect(encoded.length).toBeLessThanOrEqual(8_000);
        expect(child).toContain("[IO.Pipes.NamedPipeClientStream]::new('.',$P,[IO.Pipes.PipeDirection]::InOut)");
        expect(child).toContain("$Q.Connect(");
        expect(child).not.toContain("::new(,");
        expect(child).not.toContain("terminalToken");
        // Console.SetOut wraps the writer, so AutoFlush must be set on the StreamWriter beforehand;
        // `[Console]::Out.AutoFlush` throws in the elevated child after a successful handshake.
        expect(child).toContain("$W.AutoFlush=$true;[Console]::SetIn($R);[Console]::SetOut($W)");
        expect(child).not.toContain("[Console]::Out.AutoFlush");
    });

    it.skipIf(process.platform !== "win32").each([
        "valid",
        "replaced",
        "truncated",
        "oversized",
        "wrong-bom",
        "invalid-utf16",
    ] as const)("runs only the exact verified staged bytes on Windows (%s)", async (variant) => {
        const { spawnSync } = await vi.importActual<typeof import("child_process")>("child_process");
        const nativePowerShell = await vi.importActual<typeof import("@ccc/device-lab/windows-system-powershell.js")>(
            "@ccc/device-lab/windows-system-powershell.js",
        );
        const interpreter = nativePowerShell.canonicalWindowsPowerShellPath();
        if (!interpreter) throw new Error("Canonical Windows PowerShell unavailable");
        const directory = mkdtempSync(join(tmpdir(), "ccc-stage ' ‘ ’ 한글 -"));
        const path = join(directory, "child's code.ps1");
        const loaderPath = join(directory, "loader.ps1");
        const marker = "ccc-stage-fixture-ok";
        const original = Buffer.concat([
            Buffer.from([0xff, 0xfe]),
            Buffer.from(`[Console]::Out.WriteLine('${marker}')`, "utf16le"),
        ]);
        let expected = original;
        let staged = original;
        if (variant === "replaced") {
            staged = Buffer.from(original);
            staged[staged.length - 4] = original[original.length - 4]! ^ 1;
        } else if (variant === "truncated") staged = original.subarray(0, original.length - 2);
        else if (variant === "oversized") staged = Buffer.concat([original, Buffer.from([0, 0])]);
        else if (variant === "wrong-bom") {
            staged = Buffer.from(original);
            staged[0] = 0xfe;
            staged[1] = 0xff;
            expected = staged;
        } else if (variant === "invalid-utf16") {
            staged = Buffer.from([0xff, 0xfe, 0x00, 0xd8]);
            expected = staged;
        }
        try {
            writeFileSync(path, staged);
            const { loader } = hyperVElevatedNetworkChildPrograms(10_000, {
                path,
                sha256: createHash("sha256").update(expected).digest("hex"),
                byteLength: expected.length,
            });
            // File delivery also keeps this regression independent of the inline-launch failure
            // that motivated staging. No UAC or Hyper-V operation is involved in this fixture.
            writeFileSync(loaderPath, Buffer.concat([
                Buffer.from([0xff, 0xfe]),
                Buffer.from(loader, "utf16le"),
            ]));
            const result = spawnSync(interpreter, [
                "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", loaderPath,
            ], { encoding: "utf8", windowsHide: true, timeout: 120000 });
            expect(result.error, result.stderr).toBeUndefined();
            if (variant === "valid") {
                expect(result.status, result.stderr).toBe(0);
                expect(result.stdout.trim()).toBe(marker);
            } else {
                expect(result.status, result.stderr).not.toBe(0);
                expect(result.stdout).not.toContain(marker);
            }
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });

    it.skipIf(process.platform !== "win32").each([
        "before-loader",
        "during-read",
        "watchdog-startup",
        "wall-back",
        "wall-forward",
    ] as const)("honors the bound native QPC deadline on Windows (%s)", async (variant) => {
        const { spawnSync } = await vi.importActual<typeof import("child_process")>("child_process");
        const nativePowerShell = await vi.importActual<typeof import("@ccc/device-lab/windows-system-powershell.js")>(
            "@ccc/device-lab/windows-system-powershell.js",
        );
        const interpreter = nativePowerShell.canonicalWindowsPowerShellPath();
        if (!interpreter) throw new Error("Canonical Windows PowerShell unavailable");
        const directory = mkdtempSync(join(tmpdir(), "ccc-stage-clock-"));
        const path = join(directory, "child.ps1");
        const loaderPath = join(directory, "loader.ps1");
        const tracePath = join(directory, "watchdog.json");
        const marker = "ccc-stage-clock-body";
        const bytes = Buffer.concat([
            Buffer.from([0xff, 0xfe]),
            Buffer.from(`[Console]::Out.WriteLine('${marker}')`, "utf16le"),
        ]);
        const budget = variant === "before-loader" ? 200 : variant === "during-read" ? 3_000 : 10_000;
        const expiryMarker = "$CccStageNativeExpiry=[long]0000000000000000000";
        const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;
        try {
            writeFileSync(path, bytes);
            let { loader } = hyperVElevatedNetworkChildPrograms(10_000, {
                path,
                sha256: createHash("sha256").update(bytes).digest("hex"),
                byteLength: bytes.length,
            });
            expect(loader.split(expiryMarker)).toHaveLength(2);
            // Bind the same placeholder the real relay refreshes immediately before RunAs.
            // The deadline comes from actual Windows QPC, never a fake or Unix clock.
            loader = loader.replace(expiryMarker, "$CccStageNativeExpiry=$CccTestExpiry");
            if (variant === "wall-back" || variant === "wall-forward") {
                // Skew only the legacy Unix metadata; neither operating-system clock is changed.
                const wallMetadata = "[long]2000000000000-";
                expect(loader.split(wallMetadata)).toHaveLength(2);
                loader = loader.replace(wallMetadata, `[long]${Date.now() + (variant === "wall-back" ? -86_400_000 : 86_400_000)}-`);
            }
            if (variant === "during-read") {
                const read = "$CccStageBytes=New-Object byte[]";
                expect(loader.split(read)).toHaveLength(2);
                loader = loader.replace(read, `[Console]::Out.WriteLine('fixture-read-entered');Start-Sleep -Milliseconds 3300;${read}`);
            }
            if (variant === "watchdog-startup") {
                const argument = "$CccStageInfo.Arguments=";
                const remaining = "$Remaining=[long]";
                const wait = "if(-not $Target.WaitForExit(";
                const trace = `[IO.File]::WriteAllText([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${Buffer.from(tracePath, "utf16le").toString("base64")}')),([ordered]@{beforeTicks=[string]$CccProbeBefore;remaining=$Remaining}|ConvertTo-Json -Compress));`;
                const observe = [
                    `$CccStageExpiry='Start-Sleep -Milliseconds 750;'+$CccStageExpiry.Replace(${literal(remaining)},${literal("$CccProbeBefore=[Diagnostics.Stopwatch]::GetTimestamp();" + remaining)}).Replace(${literal(wait)},${literal(trace + wait)})`,
                ].join(";");
                expect(loader.split(argument)).toHaveLength(2);
                loader = loader.replace(argument, `${observe};${argument}`);
                const open = "[void](CccStageLeft);$CccStageStream=[IO.File]::Open(";
                expect(loader.split(open)).toHaveLength(2);
                const traceData = `[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${Buffer.from(tracePath, "utf16le").toString("base64")}'))`;
                loader = loader.replace(open, `$CccProbePath=${traceData};$CccProbeClock=[Diagnostics.Stopwatch]::StartNew();while(-not [IO.File]::Exists($CccProbePath)-and $CccProbeClock.ElapsedMilliseconds-lt 5000){Start-Sleep -Milliseconds 10};if(-not [IO.File]::Exists($CccProbePath)){throw 'watchdog-observation-timeout'};${open}`);
            }
            const prefix = `$CccTestExpiry=[Diagnostics.Stopwatch]::GetTimestamp()+[long][Math]::Floor(([decimal][Diagnostics.Stopwatch]::Frequency*${budget})/1000);${variant === "before-loader" ? "Start-Sleep -Milliseconds 250;" : ""}`;
            const suffix = variant === "watchdog-startup"
                ? `[Console]::Out.WriteLine(([ordered]@{expiryTicks=[string]$CccStageWatchExpiry;frequency=[string][Diagnostics.Stopwatch]::Frequency;trace=([IO.File]::ReadAllText($CccProbePath)|ConvertFrom-Json)}|ConvertTo-Json -Compress))`
                : "";
            const script = `$ErrorActionPreference='Stop';${prefix}try{${loader};${suffix}}catch{[Console]::Out.WriteLine($_.Exception.Message)}`;
            writeFileSync(loaderPath, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(script, "utf16le")]));
            const result = spawnSync(interpreter, [
                "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", loaderPath,
            ], { encoding: "utf8", windowsHide: true, timeout: 120000 });
            expect(result.error, result.stderr).toBeUndefined();
            expect(result.status, result.stderr).toBe(0);
            if (variant === "before-loader" || variant === "during-read") {
                expect(result.stdout.trim().split(/\r?\n/).at(-1)).toBe("deadline");
                expect(result.stdout).not.toContain(marker);
                if (variant === "during-read") expect(result.stdout).toContain("fixture-read-entered");
            } else {
                expect(result.stdout).toContain(marker);
                if (variant === "watchdog-startup") {
                    const observed = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1)!) as {
                        expiryTicks: string; frequency: string; trace: { beforeTicks: string; remaining: number };
                    };
                    const upperBound = Number((BigInt(observed.expiryTicks) - BigInt(observed.trace.beforeTicks)) * 1000n / BigInt(observed.frequency));
                    // The trace is taken before the production remaining-time calculation, so
                    // this upper bound is independent of scheduler and filesystem delays.
                    expect(observed.trace.remaining).toBeGreaterThanOrEqual(0);
                    expect(observed.trace.remaining).toBeLessThanOrEqual(upperBound);
                    expect(observed.trace.remaining).toBeLessThan(14_500);
                }
            }
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });

    it.for([
        { assetSize: 32, maximumDurationMilliseconds: undefined, receivedDuration: undefined },
        { assetSize: 8192, maximumDurationMilliseconds: undefined, receivedDuration: undefined },
        { assetSize: 32, maximumDurationMilliseconds: 10_000, receivedDuration: 1_000 },
        { assetSize: 8192, maximumDurationMilliseconds: 10_000, receivedDuration: 20_000 },
    ])("preserves $assetSize buffered asset bytes and clamps duration $receivedDuration during the generated child handoff", async ({ assetSize, maximumDurationMilliseconds, receivedDuration }, context) => {
        const { spawnSync } = await vi.importActual<typeof import("child_process")>("child_process");
        const { child } = hyperVElevatedNetworkChildPrograms(maximumDurationMilliseconds);
        const intakeRead = child.indexOf("$H=$R.ReadLineAsync()");
        const handoffStart = child.lastIndexOf("$Z=$X-$T.ElapsedMilliseconds", intakeRead);
        const watchdogStart = child.indexOf("$Z=$X-$T.ElapsedMilliseconds", intakeRead);
        const readerHandoffStart = child.indexOf("$W.AutoFlush=$true;[Console]::SetIn($R);[Console]::SetOut($W)", watchdogStart);
        const handoffEnd = child.indexOf(";}finally", readerHandoffStart);
        expect(handoffStart).toBeGreaterThan(0);
        expect(intakeRead).toBeGreaterThan(handoffStart);
        expect(watchdogStart).toBeGreaterThan(handoffStart);
        expect(readerHandoffStart).toBeGreaterThan(watchdogStart);
        expect(handoffEnd).toBeGreaterThan(readerHandoffStart);
        // Execute the actual intake/clamp and reader handoff, omitting only native watchdog launch.
        const handoff = child.slice(handoffStart, watchdogStart) + child.slice(readerHandoffStart, handoffEnd);
        const bootstrap = [
            "$global:ObservedAsset=[Console]::In.ReadLine()",
            "$global:ObservedRequest=[Console]::In.ReadLine()",
            "[Console]::Out.WriteLine('handoff-ok')",
        ].join(";");
        const asset = "A".repeat(assetSize);
        const durationPrefix = receivedDuration === undefined ? "" : `${receivedDuration}:`;
        const input = `${durationPrefix}${Buffer.from(bootstrap).toString("base64")}\n${asset}\nrequest-after-asset\n`;
        const script = [
            "$ErrorActionPreference='Stop'",
            `$X=10000;$T=[Diagnostics.Stopwatch]::StartNew();$U=${maximumDurationMilliseconds ?? -1}`,
            `$Bytes=[Convert]::FromBase64String('${Buffer.from(input).toString("base64")}')`,
            "$Q=[IO.MemoryStream]::new()",
            "$Q.Write($Bytes,0,$Bytes.Length);$Q.Position=0",
            "$R=[IO.StreamReader]::new($Q,[Text.UTF8Encoding]::new($false),$false,4096,$true)",
            "$W=[IO.StreamWriter]::new($Q,[Text.UTF8Encoding]::new($false),4096,$true)",
            "$OriginalIn=[Console]::In;$OriginalOut=[Console]::Out",
            `try{${handoff}}finally{[Console]::SetIn($OriginalIn);[Console]::SetOut($OriginalOut)}`,
            "[ordered]@{asset=$global:ObservedAsset;request=$global:ObservedRequest;flushed=([Text.Encoding]::UTF8.GetString($Q.ToArray()).Contains('handoff-ok'));remaining=($X-$T.ElapsedMilliseconds)}|ConvertTo-Json -Compress",
        ].join(";");
        const interpreter = process.platform === "win32" ? "powershell.exe" : "pwsh";
        const availability = spawnSync(interpreter, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "exit 0"], {
            encoding: "utf8", windowsHide: true, timeout: 120000,
        });
        if ((availability.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
            context.skip("PowerShell interpreter unavailable for generated handoff fixture");
            return;
        }
        expect(availability.status, availability.stderr || String(availability.error || "")).toBe(0);
        const result = spawnSync(interpreter, [
            "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script,
        ], { encoding: "utf8", windowsHide: true, timeout: 120000 });
        if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
            context.skip();
            return;
        }
        expect(result.status, result.stderr || String(result.error || "")).toBe(0);
        const observed = JSON.parse(result.stdout) as { asset: string; request: string; flushed: boolean; remaining: number };
        expect(observed).toMatchObject({ asset, request: "request-after-asset", flushed: true });
        expect(observed.remaining).toBeGreaterThan(0);
        expect(observed.remaining).toBeLessThanOrEqual(Math.min(10_000, receivedDuration ?? 10_000));
    });

    it("materializes the generated relay without native TypeScript stripping", async () => {
        const { spawnSync } = await vi.importActual<typeof import("child_process")>("child_process");
        const module = pathToFileURL(join(
            process.cwd(),
            "packages",
            "device-lab",
            "src",
            "device-lab",
            "broker",
            "hyper-v",
            "elevated-network-session.ts",
        )).href;
        const supportsStripTypesFlag = process.allowedNodeEnvironmentFlags.has("--no-experimental-strip-types");
        const result = spawnSync(process.execPath, [
            ...(supportsStripTypesFlag ? ["--no-experimental-strip-types"] : []),
            "--import",
            "tsx",
            "-e",
            `import(${JSON.stringify(module)}).then((m) => process.stdout.write(typeof m.HYPER_V_ELEVATED_NETWORK_RELAY_BOOTSTRAP))`,
        ], {
            cwd: process.cwd(),
            encoding: "utf8",
            windowsHide: true,
        });

        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toBe("string");
    });

    it("keeps the completion watchdog live when it is the last event-loop handle", async () => {
        const { spawnSync } = await vi.importActual<typeof import("child_process")>("child_process");
        const module = pathToFileURL(join(
            process.cwd(),
            "packages",
            "device-lab",
            "src",
            "device-lab",
            "broker",
            "hyper-v",
            "elevated-network-session.ts",
        )).href;
        const supportsStripTypesFlag = process.allowedNodeEnvironmentFlags.has("--no-experimental-strip-types");
        const source = `
const nativeSetTimeout = globalThis.setTimeout;
let monotonic = 0;
globalThis.setTimeout = (callback, delay, ...args) => nativeSetTimeout(
    () => {
        if (delay === 15000) monotonic += 15000;
        callback(...args);
    },
    delay === 15000 ? 25 : delay,
);
const library = await import(${JSON.stringify(module)});
const listeners = [];
const requestPrefix = ${JSON.stringify(HYPER_V_WINDOWS_SESSION_REQUEST_PREFIX)};
const responsePrefix = ${JSON.stringify(HYPER_V_WINDOWS_SESSION_RESPONSE_PREFIX)};
const relay = {
    completion: new Promise(() => undefined),
    failureCode: () => null,
    write(line, settled) {
        settled?.();
        if (!line.startsWith(requestPrefix)) return;
        const frame = JSON.parse(Buffer.from(line.slice(requestPrefix.length), "base64").toString("utf8"));
        const input = JSON.parse(frame.input);
        const reply = Buffer.from(JSON.stringify({
            id: frame.id,
            code: 0,
            stdout: JSON.stringify({ schemaVersion: 1, operation: input.operation, ok: true, items: [] }),
        }), "utf8").toString("base64");
        queueMicrotask(() => listeners.forEach((listener) => listener(responsePrefix + reply)));
    },
    onLine(listener) { listeners.push(listener); },
    onExit() {},
    close() {},
    kill() {},
};
try {
    await library.withElevatedHyperVNetworkExecutor({
        executable: "powershell.exe",
        deadlineUnixMilliseconds: Date.now() + 1000,
        monotonicNow: () => monotonic,
        spawnRelay: async () => relay,
    }, (executor) => executor.execute({
        schemaVersion: 1,
        operation: "Get-VM",
        selector: { kind: "id", id: ${JSON.stringify(vmId)} },
    }, { timeoutMilliseconds: 500, maximumOutputBytes: 65536 }));
    process.stdout.write("unexpected-success");
} catch (error) {
    process.stdout.write(String(error.code) + ":" + String(error.terminationStage));
}
`;
        const result = spawnSync(process.execPath, [
            ...(supportsStripTypesFlag ? ["--no-experimental-strip-types"] : []),
            "--import",
            "tsx",
            "--input-type=module",
            "-e",
            source,
        ], {
            cwd: process.cwd(),
            encoding: "utf8",
            windowsHide: true,
            timeout: 120000,
        });

        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toBe(
            "hyper-v-network-elevation-termination-unconfirmed:relay-completion-timeout",
        );
    });

    it("keeps the terminal token out of the elevated child and accepts it only during close", () => {
        const source = readFileSync(join(
            process.cwd(),
            "packages",
            "device-lab",
            "src",
            "device-lab",
            "broker",
            "hyper-v",
            "elevated-network-session.ts",
        ), "utf8");
        const elevatedSourceStart = source.indexOf("function elevatedChildSource(");
        const elevatedSourceEnd = source.indexOf("// This process remains medium-integrity", elevatedSourceStart);
        const elevatedSource = source.slice(elevatedSourceStart, elevatedSourceEnd);
        const terminalHandlerStart = source.indexOf("if (line.startsWith(ELEVATION_TERMINAL_PREFIX))");
        const terminalHandlerEnd = source.indexOf("\n        return false;", terminalHandlerStart);
        const terminalHandler = source.slice(terminalHandlerStart, terminalHandlerEnd);

        expect(elevatedSourceStart).toBeGreaterThanOrEqual(0);
        expect(elevatedSourceEnd).toBeGreaterThan(elevatedSourceStart);
        expect(elevatedSource).not.toContain("terminalToken");
        expect(terminalHandlerStart).toBeGreaterThanOrEqual(0);
        expect(terminalHandlerEnd).toBeGreaterThan(terminalHandlerStart);
        expect(terminalHandler).toContain("!closing");
        expect(terminalHandler).toContain("line !== `${ELEVATION_TERMINAL_PREFIX}${terminalToken}`");
        expect(terminalHandler).not.toContain("endRelayInput()");
    });

    it("ends relay stdin only after the graceful close frame write completes", () => {
        const source = readFileSync(join(
            process.cwd(),
            "packages",
            "device-lab",
            "src",
            "device-lab",
            "broker",
            "hyper-v",
            "elevated-network-session.ts",
        ), "utf8");
        const closeStart = source.indexOf("const close = () => {");
        const closeEnd = source.indexOf("\n    };\n    const flushQueued", closeStart);
        const closeSource = source.slice(closeStart, closeEnd);

        expect(closeStart).toBeGreaterThanOrEqual(0);
        expect(closeEnd).toBeGreaterThan(closeStart);
        expect(closeSource).toContain("const finalizationDeadline = Date.now()");
        expect(closeSource).toContain("child.stdin?.write(`${ELEVATION_CLOSE_PREFIX}${terminalToken}:${finalizationDeadline}");
        expect(closeSource).toContain("endRelayInput()");
        const clearDeadline = closeSource.indexOf("clearTimeout(deadlineTimer)");
        const writeClose = closeSource.indexOf("child.stdin?.write");
        const endStdin = closeSource.indexOf("endRelayInput()");
        expect(clearDeadline).toBeGreaterThanOrEqual(0);
        expect(clearDeadline).toBeLessThan(writeClose);
        expect(writeClose).toBeLessThan(endStdin);
    });

    it("preserves relay failure precedence in both event orderings", () => {
        const empty: HyperVElevatedNetworkRelayCompletion = {
            errorCode: null,
            terminationStage: null,
        };
        const primary = transitionHyperVElevatedNetworkRelayFailure(empty, {
            kind: "replace-primary",
            code: "hyper-v-network-elevation-deadline-exceeded",
        });
        expect(transitionHyperVElevatedNetworkRelayFailure(primary, {
            kind: "termination",
            stage: "relay-terminal-ack-missing",
            replaceFailure: false,
        })).toEqual(primary);

        const fallback = transitionHyperVElevatedNetworkRelayFailure(empty, {
            kind: "termination",
            stage: "relay-terminal-ack-missing",
            replaceFailure: false,
        });
        expect(transitionHyperVElevatedNetworkRelayFailure(fallback, {
            kind: "replace-primary",
            code: "hyper-v-network-elevation-protocol-invalid",
        })).toEqual({
            errorCode: "hyper-v-network-elevation-protocol-invalid",
            terminationStage: null,
        });

        const authoritativeChild = transitionHyperVElevatedNetworkRelayFailure(primary, {
            kind: "termination",
            stage: "elevated-child",
            replaceFailure: true,
        });
        expect(authoritativeChild).toEqual({
            errorCode: "hyper-v-network-elevation-termination-unconfirmed",
            terminationStage: "elevated-child",
        });
        expect(transitionHyperVElevatedNetworkRelayFailure(authoritativeChild, {
            kind: "replace-primary",
            code: "hyper-v-network-elevation-protocol-invalid",
        })).toEqual(authoritativeChild);
    });

    it("does not widen the executor result when a callback throws", async () => {
        const expected = new Error("callback-failed");
        const spawnRelay = vi.fn<HyperVElevatedNetworkRelaySpawn>();

        await expect(withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            spawnRelay,
        }, async (_executor: HyperVWindowsExecutor): Promise<HyperVWindowsExecutionResult> => {
            throw expected;
        })).rejects.toBe(expected);
        expect(spawnRelay).not.toHaveBeenCalled();
    });
});

describe("elevated network monotonic parent allowance", () => {
    it.each([-86_400_000, 86_400_000])(
        "keeps a transmitted duration authoritative over a %i ms wall jump before intake",
        async (wallJump) => {
            const wall = 2_000_000_000_000;
            const clock = vi.spyOn(Date, "now").mockReturnValue(wall + wallJump);
            let monotonic = 12.5;
            const relay = fakeRelay();
            const spawnRelay = vi.fn<HyperVElevatedNetworkRelaySpawn>(async (request) => {
                expect(request.deadlineUnixMilliseconds).toBe(wall + 1_000);
                expect(request.maximumDurationMilliseconds).toBe(875);
                expect(request).not.toHaveProperty("monotonicNow");
                request.onBeforeElevation();
                return relay.process;
            });
            try {
                await expect(withElevatedHyperVNetworkExecutor({
                    executable,
                    deadlineUnixMilliseconds: wall + 1_000,
                    maximumDurationMilliseconds: 1_000,
                    monotonicNow: () => monotonic,
                    spawnRelay,
                }, async (executor) => {
                    monotonic += 125;
                    return executor.execute(getVmRequest(), executorContext());
                })).resolves.toMatchObject({ status: 0 });
                expect(spawnRelay).toHaveBeenCalledTimes(1);
                expect(relay.requests).toHaveLength(1);
            } finally {
                clock.mockRestore();
            }
        },
    );

    it.each([-86_400_000, 86_400_000])(
        "captures an omitted legacy Unix remainder once before a %i ms wall jump",
        async (wallJump) => {
            const wall = 2_000_000_000_000;
            const clock = vi.spyOn(Date, "now").mockReturnValue(wall);
            let monotonic = 0;
            const relay = fakeRelay();
            const spawnRelay = vi.fn<HyperVElevatedNetworkRelaySpawn>(async (request) => {
                expect(request.maximumDurationMilliseconds).toBe(800);
                request.onBeforeElevation();
                return relay.process;
            });
            try {
                await expect(withElevatedHyperVNetworkExecutor({
                    executable,
                    deadlineUnixMilliseconds: wall + 1_000,
                    monotonicNow: () => monotonic,
                    spawnRelay,
                }, async (executor) => {
                    clock.mockReturnValue(wall + wallJump);
                    monotonic = 200;
                    expect(await executor.execute(getVmRequest(), executorContext())).toMatchObject({ status: 0 });
                    monotonic = 1_000;
                    expect(await executor.execute(getVmRequest(), executorContext()))
                        .toMatchObject({ error: "hyper-v-network-elevation-deadline-exceeded" });
                })).rejects.toMatchObject({ code: "hyper-v-network-elevation-deadline-exceeded" });
                expect(spawnRelay).toHaveBeenCalledTimes(1);
                expect(relay.requests).toHaveLength(1);
            } finally {
                clock.mockRestore();
            }
        },
    );

    it.each([0, -1, 0.5, NaN, Infinity, 2_147_483_648, "1000", null, undefined])(
        "refuses present malformed duration %s before the callback or native spawn",
        async (maximumDurationMilliseconds) => {
            const operation = vi.fn();
            const spawnRelay = vi.fn<HyperVElevatedNetworkRelaySpawn>();
            await expect(withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 30_000,
                maximumDurationMilliseconds: maximumDurationMilliseconds as number,
                spawnRelay,
            }, operation)).rejects.toBeInstanceOf(HyperVElevatedNetworkSessionError);
            expect(operation).not.toHaveBeenCalled();
            expect(spawnRelay).not.toHaveBeenCalled();
        },
    );

    it.each([NaN, Infinity, 1.5])("still structurally validates Unix metadata in duration mode: %s", async (deadlineUnixMilliseconds) => {
        const spawnRelay = vi.fn<HyperVElevatedNetworkRelaySpawn>();
        await expect(withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds,
            maximumDurationMilliseconds: 1_000,
            monotonicNow: () => 0,
            spawnRelay,
        }, () => "no-op")).rejects.toBeInstanceOf(HyperVElevatedNetworkSessionError);
        expect(spawnRelay).not.toHaveBeenCalled();
    });

    it.each([NaN, Infinity, -Infinity])("refuses a non-finite local clock %s before acquisition", async (now) => {
        const spawnRelay = vi.fn<HyperVElevatedNetworkRelaySpawn>();
        await expect(withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            maximumDurationMilliseconds: 1_000,
            monotonicNow: () => now,
            spawnRelay,
        }, (executor) => executor.execute(getVmRequest(), executorContext())))
            .rejects.toBeInstanceOf(HyperVElevatedNetworkSessionError);
        expect(spawnRelay).not.toHaveBeenCalled();
    });

    it("refuses an expired legacy Unix caller without starting a relay", async () => {
        const spawnRelay = vi.fn<HyperVElevatedNetworkRelaySpawn>();
        await expect(withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() - 1,
            spawnRelay,
        }, () => "no-op")).rejects.toMatchObject({ code: "hyper-v-network-elevation-deadline-exceeded" });
        expect(spawnRelay).not.toHaveBeenCalled();
    });

    it("does not start acquisition after the original local allowance expired in the callback", async () => {
        let monotonic = 0;
        const spawnRelay = vi.fn<HyperVElevatedNetworkRelaySpawn>();
        const result = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            maximumDurationMilliseconds: 100,
            monotonicNow: () => monotonic,
            spawnRelay,
        }, (executor) => {
            monotonic = 100;
            return executor.execute(getVmRequest(), executorContext());
        });
        expect(result).toMatchObject({ error: "hyper-v-network-elevation-deadline-exceeded" });
        expect(spawnRelay).not.toHaveBeenCalled();
    });

    it("refuses an approval that arrives after the original allowance expired", async () => {
        let monotonic = 0;
        const beforeElevation = vi.fn();
        const result = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            maximumDurationMilliseconds: 100,
            monotonicNow: () => monotonic,
            onBeforeElevation: beforeElevation,
            spawnRelay: async (request) => {
                monotonic = 100;
                request.onBeforeElevation();
                throw new Error("an expired request must never approve elevation");
            },
        }, (executor) => executor.execute(getVmRequest(), executorContext()));
        expect(result).toMatchObject({ error: "hyper-v-network-elevation-deadline-exceeded" });
        expect(beforeElevation).not.toHaveBeenCalled();
    });

    it("observes and kills a spawn that completes after parent expiry without approving its later request", async () => {
        vi.useFakeTimers();
        let releaseSpawn = () => undefined as void;
        const spawned = new Promise<void>((resolve) => { releaseSpawn = resolve; });
        const relay = fakeRelay();
        const beforeElevation = vi.fn();
        const settled = vi.fn();
        let monotonic = 0;
        let observed: unknown;
        let lateApproval: unknown;
        const attempt = withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            maximumDurationMilliseconds: 100,
            monotonicNow: () => monotonic,
            onBeforeElevation: beforeElevation,
            onAcquisitionSettled: settled,
            spawnRelay: async (request) => {
                await spawned;
                try { request.onBeforeElevation(); } catch (error) { lateApproval = error; }
                return relay.process;
            },
        }, (executor) => executor.execute(getVmRequest(), executorContext()))
            .then((value) => { observed = value; }, (error: unknown) => { observed = error; });
        try {
            await vi.advanceTimersByTimeAsync(0);
            monotonic = 100;
            await vi.advanceTimersByTimeAsync(100);
            expect(observed).toBeUndefined();
            expect(beforeElevation).not.toHaveBeenCalled();
            expect(relay.requests).toHaveLength(0);
            releaseSpawn();
            await vi.advanceTimersByTimeAsync(0);
            await attempt;
            expect(observed).toMatchObject({ error: "hyper-v-network-elevation-deadline-exceeded" });
            expect(lateApproval).toMatchObject({ code: "hyper-v-network-elevation-scope-closed" });
            expect(beforeElevation).not.toHaveBeenCalled();
            expect(relay.requests).toHaveLength(0);
            expect(relay.forceKilled()).toBe(true);
            expect(settled).toHaveBeenCalledTimes(1);
            expect(settled.mock.calls[0]?.[0]).toMatchObject({ prompted: false, ready: false });
        } finally {
            releaseSpawn();
            await attempt;
            vi.useRealTimers();
        }
    });

    it.each([-86_400_000, 86_400_000])("expires readiness against the original allowance despite a %i ms wall jump", async (wallJump) => {
        vi.useFakeTimers();
        let releaseReady = () => undefined as void;
        const ready = new Promise<void>((resolve) => { releaseReady = resolve; });
        const relay = fakeRelay();
        let monotonic = 0;
        let observed: unknown;
        const attempt = withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            maximumDurationMilliseconds: 100,
            monotonicNow: () => monotonic,
            spawnRelay: async (request) => {
                request.onBeforeElevation();
                return { ...relay.process, ready };
            },
        }, (executor) => executor.execute(getVmRequest(), executorContext()))
            .then((value) => { observed = value; }, (error: unknown) => { observed = error; });
        try {
            await vi.advanceTimersByTimeAsync(0);
            vi.setSystemTime(Date.now() + wallJump);
            monotonic = 100;
            await vi.advanceTimersByTimeAsync(100);
            expect(observed).toMatchObject({ error: "hyper-v-network-elevation-deadline-exceeded" });
            expect(relay.requests).toHaveLength(0);
            releaseReady();
            await vi.advanceTimersByTimeAsync(0);
            expect(relay.requests).toHaveLength(0);
        } finally {
            releaseReady();
            await attempt;
            vi.useRealTimers();
        }
    });
});

// The broker's elevation gate decides from this callback whether a scope used up the one prompt
// it allows. `prompted` and `ready` have to mean what the real relay did, not what a fake says,
// so the declined and approved cases run the relay's own control-line handling.
describe("elevated network acquisition settlement", () => {
    function scriptedRelayChild(outcome: "approve" | string, observe: {
        readonly launch?: (envelope: Record<string, unknown>) => void;
        readonly approval?: (maximumDurationMilliseconds: number | undefined) => void;
        readonly response?: () => void;
        readonly close?: (line: string) => void;
    } = {}) {
        const events = new EventEmitter();
        const stdoutEvents = new EventEmitter();
        const stdout = Object.assign(stdoutEvents, { setEncoding: () => stdout });
        const stderr = new EventEmitter();
        let launched = false;
        let terminalToken = "";
        let pending = "";
        const exit = () => {
            stdout.emit("end");
            events.emit("exit", outcome === "approve" ? 0 : 1, null);
            events.emit("close", outcome === "approve" ? 0 : 1, null);
        };
        const accept = (line: string) => {
            if (!launched) {
                launched = true;
                const envelope: unknown = JSON.parse(Buffer.from(line, "base64").toString("utf8"));
                terminalToken = String(Reflect.get(Object(envelope), "terminalToken"));
                observe.launch?.(Object(envelope) as Record<string, unknown>);
                queueMicrotask(() => stdout.emit("data", "CCC_HYPER_V_ELEVATED_NETWORK_REQUEST\n"));
            } else if (line === "CCC_HYPER_V_ELEVATED_NETWORK_APPROVE"
                || line.startsWith("CCC_HYPER_V_ELEVATED_NETWORK_APPROVE:")) {
                const duration = line.slice("CCC_HYPER_V_ELEVATED_NETWORK_APPROVE".length);
                observe.approval?.(duration ? Number(duration.slice(1)) : undefined);
                queueMicrotask(() => {
                    if (outcome === "approve") {
                        stdout.emit("data", "CCC_HYPER_V_ELEVATED_NETWORK_RELAY_READY\n");
                        return;
                    }
                    stdout.emit("data", `CCC_HYPER_V_ELEVATED_NETWORK_FAILURE:${outcome}\n`);
                    exit();
                });
            } else if (line.startsWith(HYPER_V_WINDOWS_SESSION_REQUEST_PREFIX)) {
                const frame: unknown = JSON.parse(Buffer.from(
                    line.slice(HYPER_V_WINDOWS_SESSION_REQUEST_PREFIX.length),
                    "base64",
                ).toString("utf8"));
                const reply = Buffer.from(JSON.stringify({
                    id: Reflect.get(Object(frame), "id"),
                    code: 0,
                    stdout: successEnvelope("Get-VM"),
                }), "utf8").toString("base64");
                observe.response?.();
                queueMicrotask(() => stdout.emit("data", `${HYPER_V_WINDOWS_SESSION_RESPONSE_PREFIX}${reply}\n`));
            } else if (line.startsWith(elevationClosePrefix)) {
                observe.close?.(line);
                queueMicrotask(() => {
                    stdout.emit("data", `CCC_HYPER_V_ELEVATED_NETWORK_TERMINAL:${terminalToken}\n`);
                    exit();
                });
            }
        };
        const stdin = Object.assign(new EventEmitter(), {
            write(chunk: string, settled?: (error?: Error) => void) {
                pending += chunk;
                let index = pending.indexOf("\n");
                while (index >= 0) {
                    const line = pending.slice(0, index);
                    pending = pending.slice(index + 1);
                    accept(line);
                    index = pending.indexOf("\n");
                }
                settled?.();
                return true;
            },
            end() {
                return stdin;
            },
        });
        return Object.assign(events, { stdin, stdout, stderr, kill: vi.fn(() => true) });
    }

    it.each([
        "success",
        "cancelled",
        "write-failure",
        "spawn-failure",
        "expired-during-staging",
        "expired-with-foreign-entry",
    ] as const)("preserves primary errors and unrelated files when cleaning its stage after %s", async (outcome) => {
        const unrelatedDirectory = mkdtempSync(join(tmpdir(), "ccc-unrelated-stage-"));
        const unrelated = join(unrelatedDirectory, "keep.txt");
        writeFileSync(unrelated, "unrelated content");
        const beforeElevation = vi.fn();
        const settled = vi.fn();
        const expiresDuringStaging = outcome === "expired-during-staging" || outcome === "expired-with-foreign-entry";
        let foreignEntry: string | undefined;
        let monotonic = 0;
        childProcessMocks.spawn.mockReset();
        childProcessMocks.stageDirectories.length = 0;
        childProcessMocks.captureStageDirectories = true;
        if (outcome === "write-failure") childProcessMocks.stageWriteError = new Error("injected stage write failure");
        if (expiresDuringStaging) childProcessMocks.afterStageWrite = () => {
            // An unexpected entry makes the product's non-recursive rmdir fail. Its cleanup
            // must preserve both that entry and the original expiry diagnostic.
            childProcessMocks.afterStageWrite = null;
            if (outcome === "expired-with-foreign-entry") {
                foreignEntry = join(childProcessMocks.stageDirectories[0]!, "unexpected.txt");
                writeFileSync(foreignEntry, "leave this entry alone");
            }
            monotonic = 30_001;
        };
        if (outcome === "spawn-failure") {
            childProcessMocks.spawn.mockImplementationOnce(() => { throw new Error("injected spawn failure"); });
        } else {
            childProcessMocks.spawn.mockImplementationOnce(() => {
                expect(childProcessMocks.stageDirectories).toHaveLength(1);
                expect(existsSync(childProcessMocks.stageDirectories[0]!)).toBe(true);
                return scriptedRelayChild(outcome === "cancelled" ? "hyper-v-network-elevation-cancelled" : "approve");
            });
        }
        try {
            const result = await withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 30_000,
                maximumDurationMilliseconds: 30_000,
                monotonicNow: () => monotonic,
                onBeforeElevation: beforeElevation,
                onAcquisitionSettled: settled,
            }, (executor) => executor.execute(getVmRequest(), executorContext()));
            if (outcome === "success") expect(result).toMatchObject({ status: 0 });
            else expect(result).toMatchObject({
                status: null,
                error: outcome === "cancelled" ? "hyper-v-network-elevation-cancelled"
                    : expiresDuringStaging ? "hyper-v-network-elevation-deadline-exceeded"
                        : "hyper-v-network-elevation-relay-spawn-failed",
            });
            expect(childProcessMocks.stageDirectories).toHaveLength(1);
            for (const directory of childProcessMocks.stageDirectories) {
                expect(existsSync(directory)).toBe(outcome === "expired-with-foreign-entry");
            }
            if (foreignEntry) {
                expect(readFileSync(foreignEntry, "utf8")).toBe("leave this entry alone");
                expect(settled.mock.calls).toEqual([[{
                    prompted: false,
                    ready: false,
                    code: "hyper-v-network-elevation-deadline-exceeded",
                }]]);
            }
            expect(readFileSync(unrelated, "utf8")).toBe("unrelated content");
            const enteredRelay = outcome === "success" || outcome === "cancelled";
            expect(beforeElevation).toHaveBeenCalledTimes(enteredRelay ? 1 : 0);
            expect(childProcessMocks.spawn).toHaveBeenCalledTimes(
                outcome === "write-failure" || expiresDuringStaging ? 0 : 1,
            );
        } finally {
            childProcessMocks.stageWriteError = null;
            childProcessMocks.afterStageWrite = null;
            childProcessMocks.captureStageDirectories = false;
            for (const directory of childProcessMocks.stageDirectories) rmSync(directory, { recursive: true, force: true });
            childProcessMocks.stageDirectories.length = 0;
            rmSync(unrelatedDirectory, { recursive: true, force: true });
        }
    });

    it.each([-86_400_000, 86_400_000])("refreshes approval from the original duration after a %i ms launch transport wall jump", async (wallJump) => {
        const wall = 2_000_000_000_000;
        const clock = vi.spyOn(Date, "now").mockReturnValue(wall);
        let monotonic = 0;
        const approvalDurations: Array<number | undefined> = [];
        const closeFrames: string[] = [];
        const envelopes: Record<string, unknown>[] = [];
        const stagedChildSources: string[] = [];
        childProcessMocks.spawn.mockReset();
        childProcessMocks.spawn.mockReturnValueOnce(scriptedRelayChild("approve", {
            launch(envelope) {
                envelopes.push(envelope);
                stagedChildSources.push(stagedChildSource(envelope));
                monotonic = 125;
                clock.mockReturnValue(wall + wallJump);
            },
            approval: (duration) => { approvalDurations.push(duration); },
            response() {
                monotonic = 200;
                clock.mockReturnValue(wall + 2 * wallJump);
            },
            close: (line) => { closeFrames.push(line); },
        }));
        try {
            await expect(withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: wall + 1_000,
                maximumDurationMilliseconds: 1_000,
                monotonicNow: () => monotonic,
            }, (executor) => executor.execute(getVmRequest(), executorContext())))
                .resolves.toMatchObject({ status: 0 });
            expect(envelopes).toHaveLength(1);
            expect(envelopes[0]).toMatchObject({
                deadlineUnixMilliseconds: wall + 1_000,
                maximumDurationMilliseconds: 1_000,
            });
            expect(envelopes[0]).not.toHaveProperty("monotonicNow");
            expect(approvalDurations).toEqual([875]);
            const envelope = envelopes[0]!;
            const child = stagedChildSources[0]!;
            expect(child).toContain(String(envelope.pipeName));
            expect(child).toContain(String(envelope.nonce));
            expect(child).not.toContain(String(envelope.terminalToken));
            expect(closeFrames).toEqual([
                `${elevationClosePrefix}${String(envelope.terminalToken)}:${wall + 2 * wallJump + 5_000}:5000`,
            ]);
        } finally {
            clock.mockRestore();
        }
    });

    it("reports an approved relay once as prompted and ready, however many primitives run", async () => {
        childProcessMocks.spawn.mockReset();
        childProcessMocks.spawn.mockReturnValueOnce(scriptedRelayChild("approve"));
        const settled = vi.fn();
        const beforeElevation = vi.fn();

        const result = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            onBeforeElevation: beforeElevation,
            onAcquisitionSettled: settled,
        }, async (executor) => [
            await executor.execute(getVmRequest(), executorContext()),
            await executor.execute(getVmRequest(), executorContext()),
        ]);

        expect(result).toEqual([
            { status: 0, stdout: successEnvelope("Get-VM") },
            { status: 0, stdout: successEnvelope("Get-VM") },
        ]);
        expect(beforeElevation).toHaveBeenCalledTimes(1);
        expect(settled).toHaveBeenCalledTimes(1);
        expect(settled.mock.calls[0]?.[0]).toEqual({ prompted: true, ready: true, code: null });
    });

    it.each([
        "hyper-v-network-elevation-cancelled",
        "hyper-v-network-elevation-handshake-timeout",
        "hyper-v-network-elevation-launch-failed",
    ] satisfies HyperVElevatedNetworkErrorCode[])(
        "reports a relay that asked and then failed with %s as prompted and not ready",
        async (code) => {
            childProcessMocks.spawn.mockReset();
            childProcessMocks.spawn.mockReturnValueOnce(scriptedRelayChild(code));
            const settled = vi.fn();

            const result = await withElevatedHyperVNetworkExecutor({
                executable,
                deadlineUnixMilliseconds: Date.now() + 30_000,
                onAcquisitionSettled: settled,
            }, (executor) => executor.execute(getVmRequest(), executorContext()));

            expect(result).toMatchObject({ status: null, error: code });
            expect(settled.mock.calls).toEqual([[{ prompted: true, ready: false, code }]]);
        },
    );

    it("rejects a relay that claims the gate's suppression code", async () => {
        childProcessMocks.spawn.mockReset();
        childProcessMocks.spawn.mockReturnValueOnce(scriptedRelayChild("hyper-v-network-elevation-suppressed"));
        const settled = vi.fn();

        const result = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            onAcquisitionSettled: settled,
        }, (executor) => executor.execute(getVmRequest(), executorContext()));

        expect(result).toMatchObject({ status: null, error: "hyper-v-network-elevation-protocol-invalid" });
        expect(settled.mock.calls).toEqual([[{
            prompted: true,
            ready: false,
            code: "hyper-v-network-elevation-protocol-invalid",
        }]]);
    });

    it("reports a relay that never started as not prompted", async () => {
        const settled = vi.fn();

        const result = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            onAcquisitionSettled: settled,
            spawnRelay: async () => { throw new Error("spawn EACCES"); },
        }, (executor) => executor.execute(getVmRequest(), executorContext()));

        expect(result).toMatchObject({ error: "hyper-v-network-elevation-relay-spawn-failed" });
        expect(settled.mock.calls).toEqual([[{
            prompted: false,
            ready: false,
            code: "hyper-v-network-elevation-relay-spawn-failed",
        }]]);
    });

    it("marks the attempt prompted before the caller's hook runs, even when that hook throws", async () => {
        const settled = vi.fn();
        const spawnRelay: HyperVElevatedNetworkRelaySpawn = async (request) => {
            const relay = fakeRelay();
            try {
                request.onBeforeElevation();
            } catch {
                queueMicrotask(() => relay.fail("hyper-v-network-elevation-request-failed"));
            }
            return { ...relay.process, ready: relay.process.completion.then(() => undefined) };
        };

        const result = await withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            onBeforeElevation: () => { throw new Error("stderr closed"); },
            onAcquisitionSettled: settled,
            spawnRelay,
        }, (executor) => executor.execute(getVmRequest(), executorContext()));

        expect(result).toMatchObject({ error: "hyper-v-network-elevation-request-failed" });
        expect(settled.mock.calls).toEqual([[{
            prompted: true,
            ready: false,
            code: "hyper-v-network-elevation-request-failed",
        }]]);
    });

    it("does not report a scope that performed no administrator operation", async () => {
        const settled = vi.fn();
        const spawnRelay = vi.fn<HyperVElevatedNetworkRelaySpawn>();

        await expect(withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            onAcquisitionSettled: settled,
            spawnRelay,
        }, async () => "no-op")).resolves.toBe("no-op");

        expect(settled).not.toHaveBeenCalled();
        expect(spawnRelay).not.toHaveBeenCalled();
    });

    it("keeps a relay that turns up after the scope closed from rewriting the verdict", async () => {
        const controller = new AbortController();
        let releaseSpawn = () => undefined as void;
        const spawnReleased = new Promise<void>((resolve) => {
            releaseSpawn = resolve;
        });
        const relay = fakeRelay();
        const settled = vi.fn();

        const result = withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            signal: controller.signal,
            onAcquisitionSettled: settled,
            spawnRelay: async (request) => {
                request.onBeforeElevation();
                await spawnReleased;
                // No `ready`: a relay that does not report one counts as ready once it exists.
                return relay.process;
            },
        }, (executor) => executor.execute(getVmRequest(), executorContext()));
        await new Promise<void>((resolve) => setImmediate(resolve));
        controller.abort();
        await new Promise<void>((resolve) => setImmediate(resolve));
        releaseSpawn();
        await expect(result).resolves.toMatchObject({ error: "hyper-v-network-elevation-cancelled" });

        for (let turn = 0; turn < 3; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
        expect(settled.mock.calls).toEqual([[{ prompted: true, ready: false, code: null }]]);
        expect(relay.forceKilled()).toBe(true);
    });

    it("reports a still-starting relay before the scope returns and refuses its later prompt", async () => {
        const controller = new AbortController();
        let releaseSpawn = () => undefined as void;
        const spawnReleased = new Promise<void>((resolve) => {
            releaseSpawn = resolve;
        });
        const relay = fakeRelay();
        const settled = vi.fn();
        const beforeElevation = vi.fn();
        let lateRequest: unknown = null;

        const result = withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            signal: controller.signal,
            onBeforeElevation: beforeElevation,
            onAcquisitionSettled: settled,
            spawnRelay: async (request) => {
                await spawnReleased;
                try {
                    request.onBeforeElevation();
                } catch (error) {
                    lateRequest = error;
                }
                return relay.process;
            },
        }, (executor) => executor.execute(getVmRequest(), executorContext()));
        await new Promise<void>((resolve) => setImmediate(resolve));
        controller.abort();
        await new Promise<void>((resolve) => setImmediate(resolve));
        releaseSpawn();
        await expect(result).resolves.toMatchObject({ error: "hyper-v-network-elevation-cancelled" });
        expect(settled.mock.calls).toEqual([[{ prompted: false, ready: false, code: null }]]);

        for (let turn = 0; turn < 3; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
        expect(lateRequest).toMatchObject({ code: "hyper-v-network-elevation-scope-closed" });
        expect(beforeElevation).not.toHaveBeenCalled();
        expect(settled).toHaveBeenCalledTimes(1);
    });

    it("finishes the scope normally when the listener throws", async () => {
        const relay = fakeRelay();

        await expect(withElevatedHyperVNetworkExecutor({
            executable,
            deadlineUnixMilliseconds: Date.now() + 30_000,
            onAcquisitionSettled: () => { throw new Error("observer failed"); },
            spawnRelay: async (request) => {
                request.onBeforeElevation();
                return relay.process;
            },
        }, (executor) => executor.execute(getVmRequest(), executorContext()))).resolves.toEqual({
            status: 0,
            stdout: successEnvelope("Get-VM"),
        });
    });
});

// The bounds of the shutdown sequence nest: the child's own termination happens inside the
// relay's lifetime, which happens inside the caller's wait for a completion record. When one
// rung was raised alone, an outer timer fired while an inner stage was still legitimately
// running and the failure was reported under the outer stage -- naming the wrong layer, which
// is the most expensive kind of wrong a message here can be. The derivation makes that
// unexpressible; these assertions state the property the derivation exists to hold, and pin
// the values the path was proven with so a retune has to be deliberate.
describe("elevated network shutdown ladder", () => {
    const ladder = HYPER_V_ELEVATED_NETWORK_SHUTDOWN_LADDER;

    it("keeps every rung strictly inside the one that contains it", () => {
        expect(ladder.childGracefulExitMilliseconds)
            .toBeLessThan(ladder.childTerminationConfirmationMilliseconds);
        expect(ladder.childTerminationConfirmationMilliseconds + ladder.relayCloseWriteGraceMilliseconds)
            .toBeLessThan(ladder.relayForceGraceMilliseconds);
        expect(ladder.relayForceGraceMilliseconds)
            .toBeLessThan(ladder.relayCompletionGraceMilliseconds);
    });

    // The relay caps the graceful wait at `deadline - now - reserve`. If the budget were
    // anything other than the two added together, the reserve would either be spent on the
    // wait or would silently grant the child time it was never promised.
    it("spends the child's whole budget on the graceful wait plus the confirmation reserve", () => {
        expect(ladder.childTerminationConfirmationMilliseconds).toBe(
            ladder.childGracefulExitMilliseconds + ladder.childForceConfirmationReserveMilliseconds,
        );
    });

    it.each([
        ["child force confirmation reserve", "childForceConfirmationReserveMilliseconds"],
        ["relay force margin", "relayForceMarginMilliseconds"],
        ["relay completion margin", "relayCompletionMarginMilliseconds"],
    ] as const)("keeps the %s positive", (_label, key) => {
        expect(ladder[key]).toBeGreaterThan(0);
    });

    // Changing any of these changes how a destructive elevated path behaves on a real host.
    // That is a decision, not a refactor, so it has to break this test on its way through.
    it("matches the timings this path was proven with", () => {
        expect(ladder).toEqual({
            childForceConfirmationReserveMilliseconds: 500,
            childGracefulExitMilliseconds: 4_500,
            childTerminationConfirmationMilliseconds: 5_000,
            relayCloseWriteGraceMilliseconds: 1_000,
            relayForceMarginMilliseconds: 4_000,
            relayForceGraceMilliseconds: 10_000,
            relayCompletionMarginMilliseconds: 5_000,
            relayCompletionGraceMilliseconds: 15_000,
        });
    });
});
