import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { armSessionOwnership, createSessionOwnershipGuardian, SessionOwnerGoneError, isRecordedGuardian } from "../../session/application/session-ownership.js";
import {
    captureNativeSessionOwnership, nativeSessionOwnershipMatches, removeCapturedNativeSessionOwnership,
} from "../../session/adapters/session-ownership.js";
import {
    assertNativeSessionOwnership, cleanupCapturedNativeSessionOwnership, rollbackCapturedNativeSessionOwnership, validateNativeSessionOwnership,
} from "../../session/composition/session-ownership.js";
import { getProjectId } from "../../utils.js";
import { setRuntimeOverride } from "../../container-runtime.js";
import { fileSymlinkOrSkip } from "../helpers/file-symlink-fixture.js";
import { createNativeSessionClaimObservationStore } from "../../session/adapters/session-claim-observation.js";
import { encodeSessionClaim, sessionClaimPrefix } from "../../session/domain/session-claims.js";
import type {
    SessionOwnershipBinding, SessionOwnershipChannel, SessionOwnershipGuardianPorts,
    SessionOwnershipMessage, SessionOwnershipPorts, SessionOwnershipReceipt, SessionOwnershipPublication,
} from "../../session/ports/session-ownership.js";

import { validateNativeRuntimeInvocation } from "../../runtime/adapters/container-runtime-invocation.js";
import { NATIVE_RUNTIME_SELECTOR_KEYS, type NativeRuntimeInvocation, type NativeRuntimeSelectors } from "../../runtime/ports/container-runtime-invocation.js";

const nativeEnvironment = vi.hoisted(() => ({ home: "" }));
vi.mock("os", async original => ({ ...await original<typeof import("node:os")>(), homedir: () => nativeEnvironment.home }));

const binding: SessionOwnershipBinding = { lockFile: "/claims/project--p--work--owner.lock", projectPath: "/project", profile: "work", toolName: "claude" };
const receipt: SessionOwnershipReceipt = { path: binding.lockFile, bytes: "42", device: "1", inode: "2", birthtime: "3", ownerPid: 42 };
const runtimeInvocation: NativeRuntimeInvocation = validateNativeRuntimeInvocation({
    version: 1, runtime: "docker", executable: process.execPath,
    transport: { kind: "docker", host: "unix:///fixture/engine-a.sock", configDirectory: "/fixture/config-a",
        tls: { enabled: false, verify: false, caFile: null, certFile: null, keyFile: null } },
    selectors: Object.fromEntries(NATIVE_RUNTIME_SELECTOR_KEYS.map(key => [key, null])) as NativeRuntimeSelectors,
});

const containerId = "a".repeat(64);
const secondContainerId = "b".repeat(12);

function parentFixture() {
    const sent: SessionOwnershipMessage[] = [];
    const publicationEvents: string[] = [];
    let held = true;
    let currentPublication: SessionOwnershipPublication | null = null;
    const failures: Error[] = [];
    const cleanups: unknown[][] = [];
    const timers = new Map<object, () => void>();
    const deadlines: number[] = [];
    const messages = new Set<(message: unknown) => void>();
    const losses = new Set<(error: Error) => void>();
    let closed = 0;
    let unreferenced = 0;
    const channel: SessionOwnershipChannel = {
        pid: 70,
        async send(message) { publicationEvents.push(`send:${message.type}`); sent.push(message); },
        onMessage(listener) { messages.add(listener); return () => { messages.delete(listener); }; },
        onLoss(listener) { losses.add(listener); return () => { losses.delete(listener); }; },
        close() { closed++; },
        unref() { unreferenced++; },
    };
    const ports: SessionOwnershipPorts = {
        decodeRuntimeInvocation: validateNativeRuntimeInvocation,
        launch: () => channel,
        cleanup: (ownedBinding, ownedReceipt) => { cleanups.push([ownedBinding, ownedReceipt]); },
        setTimer(callback, milliseconds) { deadlines.push(milliseconds); const timer = {}; timers.set(timer, callback); return timer; },
        clearTimer(timer) { timers.delete(timer as object); },
        timeoutMs: 30,
        readyTimeoutMs: 40,
        assertOwnership: (ownedBinding, ownedReceipt) => { expect(ownedBinding).toEqual(binding); expect(ownedReceipt).toEqual(receipt); },
        publication: {
            async withLifecycleLock(operation) {
                expect(held).toBe(false);
                publicationEvents.push("lock");
                held = true;
                try { return await operation(); }
                finally { held = false; publicationEvents.push("unlock"); }
            },
            registerGuardian(pid) {
                expect(held).toBe(true);
                expect(pid).toBe(70);
                publicationEvents.push("registered");
            },
            ready() { expect(held).toBe(true); publicationEvents.push("ready-published"); },
            stageUpdate(sequence, id, cleanupEnabled) {
                expect(held).toBe(true);
                publicationEvents.push(`staged:${sequence}:${id}:${cleanupEnabled}`);
                currentPublication = Object.freeze({ generation: `generation-${sequence}`, sequence });
                return currentPublication;
            },
            acknowledgeUpdate(publication) {
                expect(held).toBe(true);
                publicationEvents.push(`ack-published:${publication.sequence}`);
                return publication === currentPublication;
            },
            beginStartup() {
                expect(held).toBe(true);
                publicationEvents.push("startup-published");
                currentPublication = null;
            },
            withdrawStartup() {
                expect(held).toBe(true);
                publicationEvents.push("startup-withdrawn");
                currentPublication = null;
            },
            recordOwnStart(id) {
                expect(held).toBe(true);
                publicationEvents.push(`own-start-published:${id}`);
                currentPublication = null;
            },
        },
    };
    return {
        channel, ports, sent, failures, cleanups, timers, deadlines, publicationEvents,
        setHeld: (value: boolean) => { held = value; },
        isHeld: () => held,
        arm: () => armSessionOwnership(binding, receipt, runtimeInvocation, ports, error => { failures.push(error); }),
        message: (message: unknown) => { for (const listener of messages) listener(message); },
        loss: (error: Error) => { for (const listener of losses) listener(error); },
        expire: () => { for (const callback of [...timers.values()]) callback(); },
        state: () => ({ closed, unreferenced, listeners: messages.size + losses.size }),
    };
}

describe("native Windows receipt capture when named device is unavailable", () => {
    it.each(["valid", "non-Windows", "cross-volume", "replacement", "birthtime", "second-link", "named-link", "rebound-link", "rebound-name", "named-device", "unknown-handle", "unknown-inode", "size-change", "oversize", "permission", "read-failure", "short-read", "read-growth", "post-read-size", "post-read-inode", "post-read-mtime", "post-read-name"])("qualifies exact ownership and closes every opened descriptor: %s", async outcome => {
        const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
        Object.defineProperty(process, "platform", { configurable: true, value: outcome === "non-Windows" ? "linux" : "win32" });
        const opened: number[] = [];
        const closed: number[] = [];
        let names = 0;
        const stats = (dev: bigint, ino = 7n, birthtimeNs = 9n, file = true, size = 2n, mtimeNs = 12n) => ({ dev, ino, birthtimeNs, size, mtimeNs, ctimeNs: 13n, isFile: () => file });
        let bytes = Buffer.from("42");
        let volume = 11n;
        let read = false;
        vi.resetModules();
        vi.doMock("fs", async original => ({ ...await original<typeof import("node:fs")>(),
            lstatSync: () => {
                names++;
                return stats(outcome === "named-device" && names > 1 ? 12n : 0n,
                    (outcome === "rebound-name" && names > 1) || (outcome === "post-read-name" && read) ? 8n : 7n,
                    9n, outcome !== "named-link" && !(outcome === "rebound-link" && names > 1));
            },
            openSync: () => {
                if (outcome === "permission" && opened.length === 1) throw Object.assign(new Error("second open denied"), { code: "EACCES" });
                const fd = 100 + opened.length; opened.push(fd); return fd;
            },
            fstatSync: (fd: number) => stats(outcome === "unknown-handle" ? 0n : outcome === "cross-volume" && fd === 101 ? 12n : volume,
                outcome === "unknown-inode" ? 0n : (outcome === "replacement" && fd === 101) || (outcome === "post-read-inode" && read) ? 8n : 7n,
                outcome === "birthtime" && fd === 101 ? 10n : 9n,
                !(outcome === "second-link" && fd === 101), outcome === "oversize" && fd === 101 ? 4097n
                    : (outcome === "size-change" && fd === 101) || (outcome === "post-read-size" && read) ? 3n : 2n,
                outcome === "post-read-mtime" && read ? 14n : 12n),
            readSync: (_fd: number, buffer: Buffer, offset: number, length: number, position: number) => {
                if (outcome === "read-failure") throw new Error("read denied");
                read = true;
                const content = outcome === "read-growth" ? Buffer.alloc(4097, 49) : outcome === "short-read" ? bytes.subarray(0, 1) : bytes;
                return content.copy(buffer, offset, position, Math.min(content.length, position + length));
            },
            closeSync: (fd: number) => { closed.push(fd); },
        }));
        try {
            const api = await import("../../session/adapters/session-ownership.js");
            if (outcome === "valid") {
                const captured = api.captureNativeSessionOwnership("fixture.lock");
                expect(captured).toEqual({ path: "fixture.lock", bytes: Buffer.from("42").toString("base64"), device: "11", inode: "7", birthtime: "9", ownerPid: 42 });
                expect(api.nativeSessionOwnershipMatches(captured)).toBe(true);
                expect(api.nativeSessionOwnershipMatches({ ...captured, ownerPid: 43 })).toBe(false);
                expect(api.nativeSessionOwnershipMatches({ ...captured, inode: "8" })).toBe(false);
                expect(api.nativeSessionOwnershipMatches({ ...captured, birthtime: "10" })).toBe(false);
                volume = 12n;
                expect(api.nativeSessionOwnershipMatches(captured)).toBe(false);
                volume = 11n; bytes = Buffer.from("43");
                expect(api.nativeSessionOwnershipMatches(captured)).toBe(false);
                expect(() => api.removeCapturedNativeSessionOwnership(captured)).toThrow("changed before removal");
            } else {
                expect(() => api.captureNativeSessionOwnership("fixture.lock")).toThrow();
            }
            expect([...closed].sort((a, b) => a - b)).toEqual([...opened].sort((a, b) => a - b));
            expect(new Set(closed).size).toBe(closed.length);
        } finally {
            vi.doUnmock("fs"); vi.resetModules(); Object.defineProperty(process, "platform", platform);
        }
    });
});

describe("parent ownership handshake", () => {
    it("snapshots the initialized native authority before caller mutation and never sends it in updates", async () => {
        const f = parentFixture();
        const callerInvocation = JSON.parse(JSON.stringify(runtimeInvocation));
        const pending = armSessionOwnership(binding, receipt, callerInvocation, f.ports, () => undefined);
        callerInvocation.transport.host = "unix:///fixture/engine-b.sock";
        callerInvocation.selectors.PATH = "/fixture/b";
        expect(f.sent[0]).toEqual({ type: "init", binding, receipt, runtimeInvocation });
        f.message({ type: "ready" });
        const handle = await pending;
        const handoff = handle.updateContainerInHeldLifecycleLock(containerId, true);
        expect(f.sent.at(-1)).toEqual({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        f.message({ type: "ack", sequence: 1 });
        await handoff;
    });

    it("refuses invalid native authority before launching or sending initialization", async () => {
        const f = parentFixture();
        const launch = vi.fn(f.ports.launch);
        f.ports.launch = launch;
        await expect(armSessionOwnership(binding, receipt, { ...runtimeInvocation, version: 9 } as unknown as NativeRuntimeInvocation,
            f.ports, () => undefined)).rejects.toThrow();
        expect(launch).not.toHaveBeenCalled();
        expect(f.sent).toEqual([]);
    });

    it.each(["launch", "READY"])("awaits %s rollback and preserves both failures", async phase => {
        const f = parentFixture();
        const primary = new Error("launch failed");
        const rollback = deferred();
        const entered = deferred();
        const secondary = new Error("rollback failed");
        f.ports.cleanup = async () => { entered.resolve(); await rollback.promise; };
        if (phase === "launch") f.ports.launch = () => { throw primary; };
        let settled = false;
        const pending = f.arm().finally(() => { settled = true; });
        const rejected = expect(pending).rejects.toMatchObject({
            errors: [phase === "launch" ? primary : expect.any(Error), secondary],
            cause: phase === "launch" ? primary : expect.any(Error),
        });
        if (phase === "READY") f.expire();
        await entered.promise;
        expect(settled).toBe(false);
        rollback.reject(secondary);
        await rejected;
    });
    it("waits for READY before arming, uses a bounded timer and captures the exact binding and receipt", async () => {
        const f = parentFixture();
        let armed = false;
        const pending = f.arm().then(handle => { armed = true; return handle; });
        expect(f.sent).toEqual([{ type: "init", binding, receipt, runtimeInvocation }]);
        await Promise.resolve();
        expect(armed).toBe(false);
        expect(f.timers.size).toBe(1);
        expect(f.state().unreferenced).toBe(0);
        f.message({ type: "ready" });
        const handle = await pending;
        expect(handle.pid).toBe(70);
        expect(armed).toBe(true);
        expect(f.timers.size).toBe(0);
        expect(f.state().unreferenced).toBe(1);
        expect(f.cleanups).toEqual([]);
    });

    it("an ACK, malformed message or unsolicited update cannot replace READY", async () => {
        const f = parentFixture();
        let armed = false;
        const pending = f.arm().then(handle => { armed = true; return handle; });
        for (const message of [null, "ready", {}, { type: "ack", sequence: 0 }, { type: "update", sequence: 1, containerId: "untrusted" }]) f.message(message);
        await Promise.resolve();
        expect(armed).toBe(false);
        expect(f.timers.size).toBe(1);
        f.message({ type: "ready" });
        await pending;
    });

    it("a launch exception visibly fails and rolls back only the newly captured claim", async () => {
        const f = parentFixture();
        const failure = new Error("spawn unavailable");
        f.ports.launch = () => { throw failure; };
        await expect(f.arm()).rejects.toBe(failure);
        expect(f.cleanups).toEqual([[binding, receipt]]);
        expect(f.failures).toEqual([]);
        expect(f.timers.size).toBe(0);
    });

    it("caller mutation during READY cannot replace the captured binding or receipt used for rollback", async () => {
        const f = parentFixture();
        const callerBinding = { ...binding };
        const callerReceipt = { ...receipt };
        const pending = armSessionOwnership(callerBinding, callerReceipt, runtimeInvocation, f.ports, error => { f.failures.push(error); });
        const rejection = expect(pending).rejects.toThrow(/timed out/i);
        callerBinding.lockFile = "/claims/successor.lock";
        callerBinding.profile = "other";
        callerReceipt.path = callerBinding.lockFile;
        callerReceipt.bytes = "successor";
        f.expire();
        await rejection;
        expect(f.sent[0]).toEqual({ type: "init", binding, receipt, runtimeInvocation });
        expect(f.cleanups).toEqual([[binding, receipt]]);
    });

    it("READY timeout rejects, rolls back the owned receipt and removes all timers and listeners", async () => {
        const f = parentFixture();
        const pending = f.arm();
        const rejection = expect(pending).rejects.toThrow(/timed out/i);
        f.expire();
        await rejection;
        expect(f.cleanups).toEqual([[binding, receipt]]);
        expect(f.failures).toEqual([]);
        expect(f.timers.size).toBe(0);
        expect(f.state().listeners).toBe(0);
        expect(f.state().closed).toBeGreaterThan(0);
        f.message({ type: "ready" });
        expect(f.cleanups).toHaveLength(1);
    });

    it("IPC send failure during initialization rejects with owned rollback", async () => {
        const f = parentFixture();
        const failure = new Error("IPC closed");
        f.channel.send = async () => { throw failure; };
        await expect(f.arm()).rejects.toBe(failure);
        expect(f.cleanups).toEqual([[binding, receipt]]);
        expect(f.timers.size).toBe(0);
        expect(f.state().listeners).toBe(0);
    });

    it("unexpected guardian loss after READY surfaces through onFailure exactly once", async () => {
        const f = parentFixture();
        const pending = f.arm();
        f.message({ type: "ready" });
        const handle = await pending;
        const failure = new Error("guardian died");
        f.loss(failure);
        f.loss(failure);
        expect(f.failures).toEqual([failure]);
        expect(f.cleanups).toEqual([]);
        expect(f.state().listeners).toBe(0);
        await expect(handle.updateContainerInHeldLifecycleLock(containerId)).rejects.toThrow();
    });

    it("the ownership handle checks the native receipt even after channel loss to guard failure cleanup", async () => {
        const f = parentFixture();
        const pending = f.arm();
        f.message({ type: "ready" });
        const handle = await pending;
        const checked: unknown[][] = [];
        f.ports.assertOwnership = (...args) => { checked.push(args); };
        handle.assertOwnership();
        f.loss(new Error("guardian loss"));
        const successor = new Error("same-path successor");
        f.ports.assertOwnership = () => { throw successor; };
        expect(() => handle.assertOwnership()).toThrow(successor);
        expect(checked).toEqual([[binding, receipt]]);
    });

    it("container handoff awaits its exact sequence ACK and timeout surfaces a live-session failure", async () => {
        const f = parentFixture();
        const pending = f.arm();
        f.message({ type: "ready" });
        const handle = await pending;
        let acknowledged = false;
        const update = handle.updateContainerInHeldLifecycleLock(containerId).then(() => { acknowledged = true; });
        expect(f.sent.at(-1)).toEqual({ type: "update", sequence: 1, containerId, cleanupEnabled: false });
        f.message({ type: "ack", sequence: 9 });
        await Promise.resolve();
        expect(acknowledged).toBe(false);
        f.message({ type: "ack", sequence: 1 });
        await update;
        expect(f.timers.size).toBe(0);
        const next = handle.updateContainerInHeldLifecycleLock(secondContainerId);
        const rejection = expect(next).rejects.toThrow(/timed out/i);
        f.expire();
        await rejection;
        expect(f.failures).toHaveLength(1);
        expect(f.timers.size).toBe(0);
        expect(f.state().listeners).toBe(0);
    });

    it("normal release awaits ACK, disposes the channel and ignores subsequent loss or duplicate release", async () => {
        const f = parentFixture();
        const pending = f.arm();
        f.message({ type: "ready" });
        const handle = await pending;
        const released = handle.release();
        expect(f.sent.at(-1)).toEqual({ type: "release", sequence: 1 });
        f.message({ type: "ack", sequence: 1 });
        await released;
        f.loss(new Error("normal child exit"));
        await handle.release();
        expect(f.failures).toEqual([]);
        expect(f.cleanups).toEqual([]);
        expect(f.sent.filter(message => message.type === "release")).toHaveLength(1);
        expect(f.timers.size).toBe(0);
        expect(f.state()).toEqual({ closed: 1, unreferenced: 1, listeners: 0 });
    });

    it("gives the guardian longer for its first answer than for the others", async () => {
        const f = parentFixture();
        const pending = f.arm();
        f.message({ type: "ready" });
        const update = (await pending).updateContainerInHeldLifecycleLock(containerId);
        f.message({ type: "ack", sequence: 1 });
        await update;
        expect(f.deadlines).toEqual([40, 30]);
    });

    it("takes no answer about its own start for no contradiction", () => {
        const recorded = { pid: 70, startToken: "windows:1" };
        expect(isRecordedGuardian(recorded, 70, () => null)).toBe(true);
        expect(isRecordedGuardian(recorded, 70, () => "windows:1")).toBe(true);
        expect(isRecordedGuardian(recorded, 70, () => "windows:2")).toBe(false);
        expect(isRecordedGuardian(recorded, 71, () => null)).toBe(false);
    });

    it("needs no further file of its version once the guardian runs", () => {
        const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
        const guardian = read("session-ownership-guardian.ts");
        // The late import of the roll-back finds what the clean-up has loaded.
        expect(guardian).toMatch(/message\.type === "ready"\) loadCleaning\(\)/);
        expect(read("session/composition/session-ownership.ts")).toContain('from "./session-claims.js"');
    });

    it("an already queued deadline callback cannot fail an acknowledged READY or handoff", async () => {
        const f = parentFixture();
        const pending = f.arm();
        const readyDeadline = [...f.timers.values()][0]!;
        f.message({ type: "ready" });
        const handle = await pending;
        readyDeadline();
        const update = handle.updateContainerInHeldLifecycleLock(containerId);
        const handoffDeadline = [...f.timers.values()][0]!;
        f.message({ type: "ack", sequence: 1 });
        await update;
        handoffDeadline();
        expect(f.failures).toEqual([]);
        expect(f.state().closed).toBe(0);
        const next = handle.updateContainerInHeldLifecycleLock(secondContainerId);
        f.message({ type: "ack", sequence: 2 });
        await next;
    });
});

describe("parent durable ownership publication", () => {
    it.each(["withLifecycleLock", "registerGuardian", "ready", "stageUpdate", "acknowledgeUpdate", "beginStartup", "recordOwnStart"] as const)("requires callable publication %s before any native effects", async name => {
        const f = parentFixture();
        f.ports.publication = { ...f.ports.publication, [name]: undefined } as unknown as SessionOwnershipPorts["publication"];
        const launch = vi.fn(f.ports.launch);
        f.ports.launch = launch;
        await expect(f.arm()).rejects.toThrow(TypeError);
        expect(launch).not.toHaveBeenCalled();
        expect(f.sent).toEqual([]);
        expect(f.cleanups).toEqual([]);
    });

    it("publishes guardian registration before init and readiness before exposing an armed handle", async () => {
        const f = parentFixture();
        const pending = f.arm();
        expect(f.publicationEvents).toEqual(["registered", "send:init"]);
        f.message({ type: "ready" });
        const handle = await pending;
        expect(handle.pid).toBe(70);
        expect(f.publicationEvents).toEqual(["registered", "send:init", "ready-published"]);
        expect(f.state().unreferenced).toBe(1);
    });

    it.each(["registerGuardian", "ready"] as const)("a failed %s publication rolls back startup instead of exposing the guardian", async phase => {
        const f = parentFixture();
        const failure = new Error(`durable ${phase} failed`);
        f.ports.publication[phase] = () => { throw failure; };
        const pending = f.arm();
        const rejected = expect(pending).rejects.toBe(failure);
        if (phase === "ready") f.message({ type: "ready" });
        await rejected;
        expect(f.cleanups).toEqual([[binding, receipt]]);
        expect(f.state().unreferenced).toBe(0);
        expect(f.state().listeners).toBe(0);
        expect(f.timers.size).toBe(0);
        if (phase === "registerGuardian") expect(f.sent).toEqual([]);
    });

    it("never sends an update whose durable pending publication failed", async () => {
        const f = parentFixture();
        const pending = f.arm();
        f.message({ type: "ready" });
        const handle = await pending;
        const failure = new Error("pending file could not be qualified");
        f.ports.publication.stageUpdate = () => { throw failure; };
        await expect(handle.updateContainerInHeldLifecycleLock(containerId, true)).rejects.toBe(failure);
        expect(f.sent).toEqual([{ type: "init", binding, receipt, runtimeInvocation }]);
        expect(f.timers.size).toBe(0);
        expect(f.cleanups).toEqual([]);
    });

    it("uses the caller's held guard for pending and ACK publication without reacquiring it", async () => {
        const f = parentFixture();
        const lock = vi.fn();
        f.ports.publication.withLifecycleLock = async () => {
            lock();
            throw new Error("Held publication must not re-enter the lifecycle guard.");
        };
        const pending = f.arm();
        f.message({ type: "ready" });
        const handle = await pending;
        const update = handle.updateContainerInHeldLifecycleLock(containerId, true);
        expect(f.publicationEvents.slice(-2)).toEqual([`staged:1:${containerId}:true`, "send:update"]);
        f.message({ type: "ack", sequence: 1 });
        await expect(update).resolves.toBe(true);
        expect(f.publicationEvents.at(-1)).toBe("ack-published:1");
        expect(lock).not.toHaveBeenCalled();
        expect(f.isHeld()).toBe(true);
    });

    it("standalone updates publish pending and acknowledged authority in separate guarded phases", async () => {
        const f = parentFixture();
        const pending = f.arm();
        f.message({ type: "ready" });
        const handle = await pending;
        const sent = deferred();
        const send = f.channel.send;
        f.channel.send = async message => { await send(message); if (message.type === "update") sent.resolve(); };
        f.setHeld(false);
        const update = handle.updateContainer(containerId, true);
        await sent.promise;
        expect(f.isHeld()).toBe(false);
        expect(f.publicationEvents.slice(-4)).toEqual(["lock", `staged:1:${containerId}:true`, "unlock", "send:update"]);
        f.message({ type: "ack", sequence: 1 });
        await expect(update).resolves.toBe(true);
        expect(f.publicationEvents.slice(-3)).toEqual(["lock", "ack-published:1", "unlock"]);
        expect(f.isHeld()).toBe(false);
    });

    it("a wire ACK does not resolve standalone confirmation before qualified durable publication settles", async () => {
        const f = parentFixture();
        const pending = f.arm();
        f.message({ type: "ready" });
        const handle = await pending;
        const sendEntered = deferred();
        const send = f.channel.send;
        f.channel.send = async message => { await send(message); if (message.type === "update") sendEntered.resolve(); };
        const publicationEntered = deferred();
        const publicationAllowed = deferred();
        const lock = f.ports.publication.withLifecycleLock;
        let acquisitions = 0;
        f.ports.publication.withLifecycleLock = async operation => {
            if (++acquisitions === 2) { publicationEntered.resolve(); await publicationAllowed.promise; }
            return lock(operation);
        };
        f.setHeld(false);
        let settled = false;
        const update = handle.updateContainer(containerId, true).then(result => { settled = true; return result; });
        await sendEntered.promise;
        f.message({ type: "ack", sequence: 1 });
        await publicationEntered.promise;
        expect(settled).toBe(false);
        expect(f.publicationEvents).not.toContain("ack-published:1");
        publicationAllowed.resolve();
        await expect(update).resolves.toBe(true);
        expect(f.publicationEvents).toContain("ack-published:1");
    });

    it("a failed ACK publication rejects confirmation and reports guardian loss exactly once", async () => {
        const f = parentFixture();
        const pending = f.arm();
        f.message({ type: "ready" });
        const handle = await pending;
        const failure = new Error("acknowledged authority replacement detected");
        f.ports.publication.acknowledgeUpdate = () => { throw failure; };
        const update = handle.updateContainerInHeldLifecycleLock(containerId, true);
        const rejected = expect(update).rejects.toBe(failure);
        f.message({ type: "ack", sequence: 1 });
        await rejected;
        f.loss(new Error("later disconnect"));
        expect(f.failures).toEqual([failure]);
        expect(f.cleanups).toEqual([]);
        expect(f.state().listeners).toBe(0);
    });

    it("returns false for a superseded ACK and cannot resurrect an earlier cleanup grant after revoke", async () => {
        const f = parentFixture();
        const pending = f.arm();
        f.message({ type: "ready" });
        const handle = await pending;
        const grant = handle.updateContainerInHeldLifecycleLock(containerId, true);
        const revoke = handle.updateContainerInHeldLifecycleLock(containerId, false);
        f.message({ type: "ack", sequence: 2 });
        await expect(revoke).resolves.toBe(true);
        f.message({ type: "ack", sequence: 1 });
        await expect(grant).resolves.toBe(false);
        expect(f.failures).toEqual([]);
        expect(f.sent.slice(-2)).toEqual([
            { type: "update", sequence: 1, containerId, cleanupEnabled: true },
            { type: "update", sequence: 2, containerId, cleanupEnabled: false },
        ]);
    });

    it("prepares startup updates synchronously under the held guard and delays IPC until transport is requested", async () => {
        const f = parentFixture();
        const pending = f.arm();
        f.message({ type: "ready" });
        const handle = await pending;
        expect(handle.beginStartupInHeldLifecycleLock()).toBeUndefined();
        expect(handle.recordOwnStartInHeldLifecycleLock(containerId)).toBeUndefined();
        expect(handle.withdrawStartupInHeldLifecycleLock()).toBeUndefined();
        expect(f.publicationEvents.pop()).toBe("startup-withdrawn");
        const transmit = handle.prepareContainerUpdateInHeldLifecycleLock(containerId, true);
        expect(typeof transmit).toBe("function");
        expect(f.publicationEvents.slice(-3)).toEqual(["startup-published", `own-start-published:${containerId}`, `staged:1:${containerId}:true`]);
        expect(f.sent).toHaveLength(1);
        f.setHeld(false);
        const update = transmit();
        expect(f.sent.at(-1)).toEqual({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        f.message({ type: "ack", sequence: 1 });
        await expect(update).resolves.toBe(true);
        expect(f.publicationEvents.slice(-3)).toEqual(["lock", "ack-published:1", "unlock"]);
    });

    it("a prepared second startup update rejects after earlier transport loss without losing positive own-start publication", async () => {
        const f = parentFixture();
        const arming = f.arm();
        f.message({type: "ready"});
        const handle = await arming;
        const directory = mkdtempSync(join(tmpdir(), "ccc-prepared-start-publication-"));
        const ownStart = join(directory, "positive-start");
        const recordOwnStart = f.ports.publication.recordOwnStart;
        f.ports.publication.recordOwnStart = id => {
            recordOwnStart(id);
            writeFileSync(ownStart, id, {mode: 0o600});
        };
        try {
            handle.beginStartupInHeldLifecycleLock();
            handle.recordOwnStartInHeldLifecycleLock(containerId);
            const first = handle.prepareContainerUpdateInHeldLifecycleLock(containerId, true);
            handle.recordOwnStartInHeldLifecycleLock(containerId);
            const second = handle.prepareContainerUpdateInHeldLifecycleLock(containerId, true);
            const transportFailure = new Error("Owned first startup update send failed");
            const attempted: SessionOwnershipMessage[] = [];
            f.channel.send = async message => { attempted.push(message); throw transportFailure; };
            await expect(first()).rejects.toBe(transportFailure);
            expect(f.state().closed).toBe(1);
            expect(f.failures).toEqual([transportFailure]);
            let secondOutcome: {kind: "pending" | "resolved"} | {kind: "rejected"; error: unknown} = {kind: "pending"};
            void second().then(() => { secondOutcome = {kind: "resolved"}; }, error => { secondOutcome = {kind: "rejected", error}; });
            // Drain one actual event-loop turn, without sleeping or awaiting a
            // possibly stranded request. Closed transport must reject now.
            await new Promise<void>(resolve => setImmediate(resolve));
            // Even a manually delivered deadline must not strand a request in
            // phase=closed, where the loss handler is already terminal.
            f.expire();
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(secondOutcome).toMatchObject({kind: "rejected", error: expect.any(Error)});
            expect(attempted).toEqual([{type: "update", sequence: 1, containerId, cleanupEnabled: true}]);
            expect(f.timers.size).toBe(0);
            expect(f.state().listeners).toBe(0);
            expect(f.failures).toEqual([transportFailure]);
            expect(readFileSync(ownStart, "utf8")).toBe(containerId);
            expect(f.publicationEvents.some(event => event.startsWith("ack-published:"))).toBe(false);
        } finally { rmSync(directory, {recursive: true, force: true}); }
    });

    it("positive own-start publication is synchronous even after an earlier IPC request was rejected", async () => {
        const f = parentFixture();
        const pending = f.arm();
        f.message({ type: "ready" });
        const handle = await pending;
        handle.beginStartupInHeldLifecycleLock();
        const failedUpdate = handle.updateContainerInHeldLifecycleLock(containerId, false);
        const rejected = expect(failedUpdate).rejects.toThrow(/timed out/i);
        f.expire();
        await rejected;
        expect(handle.recordOwnStartInHeldLifecycleLock(containerId)).toBeUndefined();
        expect(f.publicationEvents.at(-1)).toBe(`own-start-published:${containerId}`);
        expect(f.failures).toHaveLength(1);
    });
});

describe("native ownership receipt and binding", () => {
    let ownedBinding: SessionOwnershipBinding;
    let ownedReceipt: SessionOwnershipReceipt;
    let lockDirectory: string;
    beforeEach(() => {
        nativeEnvironment.home = mkdtempSync(join(tmpdir(), "ccc-ownership-unit-"));
        lockDirectory = join(nativeEnvironment.home, ".ccc", "run", "locks");
        mkdirSync(lockDirectory, { recursive: true, mode: 0o700 });
        const projectPath = join(nativeEnvironment.home, "project");
        ownedBinding = {
            lockFile: join(lockDirectory, `${getProjectId(projectPath)}--p--work--owner.lock`),
            projectPath, profile: "work", toolName: "claude",
        };
        writeFileSync(ownedBinding.lockFile, ` ${encodeSessionClaim(process.pid, "fixture-start", "monitored")}\n`, { flag: "wx", mode: 0o600 });
        ownedReceipt = captureNativeSessionOwnership(ownedBinding.lockFile);
        const store = createNativeSessionClaimObservationStore();
        const snapshot = store.begin({ receipt: ownedReceipt,
            binding: { ...ownedBinding, prefix: sessionClaimPrefix(getProjectId(projectPath), ownedBinding.profile) },
            runtimeInvocation, guardian: { pid: process.pid, startToken: "fixture-guardian-start" }, generation: "0" });
        store.update(snapshot, { ...snapshot.observation, registration: "ready" });
    });
    afterEach(() => {
        setRuntimeOverride(null);
        rmSync(nativeEnvironment.home, { recursive: true, force: true });
        nativeEnvironment.home = "";
    });

    it("captures exact record bytes and native file identity and accepts the bound project/profile/owner", () => {
        expect(Buffer.from(ownedReceipt.bytes, "base64")).toEqual(readFileSync(ownedBinding.lockFile));
        expect(ownedReceipt).toMatchObject({ path: ownedBinding.lockFile, ownerPid: process.pid });
        expect(ownedReceipt.device).toMatch(/^\d+$/);
        expect(ownedReceipt.inode).toMatch(/^\d+$/);
        expect(ownedReceipt.birthtime).toMatch(/^\d+$/);
        expect(nativeSessionOwnershipMatches(ownedReceipt)).toBe(true);
        expect(() => assertNativeSessionOwnership(ownedReceipt)).not.toThrow();
        expect(() => validateNativeSessionOwnership(ownedBinding, ownedReceipt, process.pid)).not.toThrow();
    });

    it.each(["legacy", "versioned"])("removes only an unchanged captured %s claim", format => {
        if (format === "legacy") writeFileSync(ownedBinding.lockFile, String(process.pid));
        const captured = captureNativeSessionOwnership(ownedBinding.lockFile);
        removeCapturedNativeSessionOwnership(captured);
        expect(existsSync(ownedBinding.lockFile)).toBe(false);
        expect(nativeSessionOwnershipMatches(captured)).toBe(false);
    });

    it("startup rollback removes only the captured claim and preserves a proven stale predecessor", async () => {
        const predecessor = join(lockDirectory, `${getProjectId(ownedBinding.projectPath)}--p--work--predecessor.lock`);
        writeFileSync(predecessor, "99999999", { flag: "wx" });
        await rollbackCapturedNativeSessionOwnership(ownedBinding, ownedReceipt);
        expect(existsSync(ownedBinding.lockFile)).toBe(false);
        expect(readFileSync(predecessor, "utf8")).toBe("99999999");
        expect(existsSync(join(nativeEnvironment.home, ".ccc", "devices"))).toBe(false);
        expect(existsSync(`${ownedBinding.lockFile}.guardian.json`)).toBe(false);
        expect(existsSync(`${ownedBinding.lockFile}.runtime.json`)).toBe(false);
    });

    it("an unmarked legacy claim cannot masquerade as a guardian with no cleanup obligation", async () => {
        const legacy = encodeSessionClaim(process.pid, "fixture-start");
        writeFileSync(ownedBinding.lockFile, legacy);
        const captured = captureNativeSessionOwnership(ownedBinding.lockFile);
        await expect(rollbackCapturedNativeSessionOwnership(ownedBinding, captured)).rejects.toThrow();
        expect(readFileSync(ownedBinding.lockFile, "utf8")).toBe(legacy);
        expect(existsSync(`${ownedBinding.lockFile}.guardian.json`)).toBe(true);
        expect(existsSync(`${ownedBinding.lockFile}.runtime.json`)).toBe(true);
    });

    it("changing record bytes in the same file denies removal and all composition cleanup effects", async () => {
        const replacement = String(process.pid + 1);
        writeFileSync(ownedBinding.lockFile, replacement);
        expect(nativeSessionOwnershipMatches(ownedReceipt)).toBe(false);
        expect(() => assertNativeSessionOwnership(ownedReceipt)).toThrow();
        expect(() => removeCapturedNativeSessionOwnership(ownedReceipt)).toThrow();
        await expect(rollbackCapturedNativeSessionOwnership(ownedBinding, ownedReceipt)).resolves.toBeUndefined();
        await expect(cleanupCapturedNativeSessionOwnership(ownedBinding, ownedReceipt, "must-never-stop", runtimeInvocation)).resolves.toBeUndefined();
        expect(readFileSync(ownedBinding.lockFile, "utf8")).toBe(replacement);
    });

    it("a same-path successor with identical bytes has different identity and survives guarded cleanup", async () => {
        // Retain the old inode so immediate filesystem inode reuse cannot mask the replacement.
        renameSync(ownedBinding.lockFile, join(lockDirectory, "retired-receipt"));
        writeFileSync(ownedBinding.lockFile, Buffer.from(ownedReceipt.bytes, "base64"), { flag: "wx" });
        const successor = captureNativeSessionOwnership(ownedBinding.lockFile);
        expect(successor.bytes).toBe(ownedReceipt.bytes);
        expect(successor.inode).not.toBe(ownedReceipt.inode);
        expect(nativeSessionOwnershipMatches(ownedReceipt)).toBe(false);
        expect(() => removeCapturedNativeSessionOwnership(ownedReceipt)).toThrow();
        await expect(rollbackCapturedNativeSessionOwnership(ownedBinding, ownedReceipt)).resolves.toBeUndefined();
        await expect(cleanupCapturedNativeSessionOwnership(ownedBinding, ownedReceipt, "must-never-stop", runtimeInvocation)).resolves.toBeUndefined();
        expect(captureNativeSessionOwnership(ownedBinding.lockFile)).toEqual(successor);
    });

    it("a removed main receipt revokes rollback and cleanup without touching surviving auxiliaries", async () => {
        const paths = [`${ownedBinding.lockFile}.guardian.json`, `${ownedBinding.lockFile}.runtime.json`];
        const original = paths.map(path => readFileSync(path));
        removeCapturedNativeSessionOwnership(ownedReceipt);
        await expect(rollbackCapturedNativeSessionOwnership(ownedBinding, ownedReceipt)).resolves.toBeUndefined();
        await expect(cleanupCapturedNativeSessionOwnership(ownedBinding, ownedReceipt, containerId, runtimeInvocation)).resolves.toBeUndefined();
        expect(paths.map(path => readFileSync(path))).toEqual(original);
        expect(existsSync(join(nativeEnvironment.home, ".ccc", "devices"))).toBe(false);
    });

    it.each(["malformed", "oversized"])("a %s current record is unobservable rather than revoked", async kind => {
        writeFileSync(ownedBinding.lockFile, kind === "malformed" ? "not an owner" : "x".repeat(4097));
        await expect(rollbackCapturedNativeSessionOwnership(ownedBinding, ownedReceipt)).rejects.toThrow();
        await expect(cleanupCapturedNativeSessionOwnership(ownedBinding, ownedReceipt, containerId, runtimeInvocation)).rejects.toThrow();
        expect(existsSync(ownedBinding.lockFile)).toBe(true);
    });

    it("an unreadable/non-file own path fails closed and survives guarded cleanup", async () => {
        rmSync(ownedBinding.lockFile);
        mkdirSync(ownedBinding.lockFile);
        expect(() => captureNativeSessionOwnership(ownedBinding.lockFile)).toThrow();
        expect(nativeSessionOwnershipMatches(ownedReceipt)).toBe(false);
        expect(() => removeCapturedNativeSessionOwnership(ownedReceipt)).toThrow();
        await expect(rollbackCapturedNativeSessionOwnership(ownedBinding, ownedReceipt)).rejects.toThrow();
        await expect(cleanupCapturedNativeSessionOwnership(ownedBinding, ownedReceipt, "must-never-stop", runtimeInvocation)).rejects.toThrow();
        expect(existsSync(ownedBinding.lockFile)).toBe(true);
    });

    it("a symlink cannot stand in for the captured owner and its target survives", async context => {
        const target = join(lockDirectory, "captured-target");
        renameSync(ownedBinding.lockFile, target);
        fileSymlinkOrSkip(context, target, ownedBinding.lockFile);
        expect(() => captureNativeSessionOwnership(ownedBinding.lockFile)).toThrow();
        expect(nativeSessionOwnershipMatches(ownedReceipt)).toBe(false);
        expect(() => removeCapturedNativeSessionOwnership(ownedReceipt)).toThrow();
        await expect(rollbackCapturedNativeSessionOwnership(ownedBinding, ownedReceipt)).rejects.toThrow();
        await expect(cleanupCapturedNativeSessionOwnership(ownedBinding, ownedReceipt, "must-never-stop", runtimeInvocation)).rejects.toThrow();
        expect(readFileSync(target)).toEqual(Buffer.from(ownedReceipt.bytes, "base64"));
        expect(existsSync(ownedBinding.lockFile)).toBe(true);
    });

    it.each(["missing", "malformed", "oversized"])("fails closed on a %s receipt", kind => {
        if (kind === "missing") rmSync(ownedBinding.lockFile);
        if (kind === "malformed") writeFileSync(ownedBinding.lockFile, "not an owner");
        if (kind === "oversized") writeFileSync(ownedBinding.lockFile, "1".repeat(4097));
        expect(() => captureNativeSessionOwnership(ownedBinding.lockFile)).toThrow();
        expect(nativeSessionOwnershipMatches(ownedReceipt)).toBe(false);
        expect(() => assertNativeSessionOwnership(ownedReceipt)).toThrow();
    });

    it.each(["project", "profile", "owner", "record-owner", "path", "directory"])("rejects a mismatched %s binding", mismatch => {
        let candidateBinding = { ...ownedBinding };
        let candidateReceipt = { ...ownedReceipt };
        let owner = process.pid;
        if (mismatch === "project") candidateBinding.projectPath += "-other";
        if (mismatch === "profile") candidateBinding.profile = "work--extra";
        if (mismatch === "owner") owner++;
        if (mismatch === "record-owner") candidateReceipt.bytes = Buffer.from(String(process.pid + 1)).toString("base64");
        if (mismatch === "path") candidateReceipt.path += "-other";
        if (mismatch === "directory") {
            candidateReceipt = { ...candidateReceipt, path: join(nativeEnvironment.home, "outside", ownedBinding.lockFile.split("/").at(-1)!) };
            candidateBinding = { ...candidateBinding, lockFile: candidateReceipt.path };
        }
        expect(() => validateNativeSessionOwnership(candidateBinding, candidateReceipt, owner)).toThrow();
    });
});

function guardianFixture() {
    const sent: SessionOwnershipMessage[] = [];
    const cleanups: unknown[][] = [];
    const rollbacks: unknown[][] = [];
    let finishes = 0;
    const finishStatuses: Array<0 | 1 | undefined> = [];
    const ports: SessionOwnershipGuardianPorts = {
        decodeRuntimeInvocation: validateNativeRuntimeInvocation,
        validate: (ownedBinding, ownedReceipt) => { expect(ownedBinding).toEqual(binding); expect(ownedReceipt).toEqual(receipt); },
        cleanup: (...args) => { cleanups.push(args); },
        rollback: (...args) => { rollbacks.push(args); },
        send: async message => { sent.push(message); },
        pause: async milliseconds => { expect(milliseconds).toBe(1000); },
        finish: status => { finishes++; finishStatuses.push(status); },
    };
    const guardian = createSessionOwnershipGuardian(ports);
    return { guardian, ports, sent, cleanups, rollbacks, finishStatuses, finishes: () => finishes,
        init: () => guardian.receive({ type: "init", binding: { ...binding }, receipt: { ...receipt }, runtimeInvocation }),
    };
}

function deferred() {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

describe("guardian ownership protocol", () => {
    it.each([
        undefined, null, {},
        { ...runtimeInvocation, version: 2 },
        { ...runtimeInvocation, executable: "--untrusted" },
        { ...runtimeInvocation, argv: ["--host", "unix:///fixture/b.sock"] },
        { ...runtimeInvocation, transport: { ...runtimeInvocation.transport, host: "x".repeat(8193) } },
        { ...runtimeInvocation, selectors: { ...runtimeInvocation.selectors, SECRET: "fixture-sensitive-secret" } },
        { ...runtimeInvocation, selectors: Object.fromEntries(NATIVE_RUNTIME_SELECTOR_KEYS.map(key => [key, "x".repeat(2000)])) },
        { ...runtimeInvocation, selectors: { ...runtimeInvocation.selectors, PATH: "bad\npath" } },
    ])("invalid invocation cannot obtain READY, ACK, adopted rollback or cleanup: %j", async candidate => {
        const f = guardianFixture();
        await expect(f.guardian.receive({ type: "init", binding, receipt, runtimeInvocation: candidate })).rejects.toThrow();
        await f.guardian.disconnect();
        expect(f.sent).toEqual([{ type: "error" }]);
        expect(f.cleanups).toEqual([]);
        expect(f.rollbacks).toEqual([]);
        expect(f.finishStatuses).toEqual([1]);
    });

    it("freezes initialized nested native authority and retains it across ordered cleanup retries", async () => {
        const f = guardianFixture();
        const callerInvocation = JSON.parse(JSON.stringify(runtimeInvocation));
        await f.guardian.receive({ type: "init", binding, receipt, runtimeInvocation: callerInvocation });
        callerInvocation.transport.host = "unix:///fixture/engine-b.sock";
        callerInvocation.selectors.PATH = "/fixture/bin-b";
        await f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        let attempts = 0;
        f.ports.cleanup = (...args) => {
            f.cleanups.push(args);
            expect(Object.isFrozen(args[3])).toBe(true);
            expect(Object.isFrozen(args[3].transport)).toBe(true);
            expect(Object.isFrozen(args[3].selectors)).toBe(true);
            if (++attempts < 3) throw new Error("owned retry");
        };
        await f.guardian.disconnect();
        expect(f.cleanups).toEqual(Array.from({ length: 3 }, () => [binding, receipt, containerId, runtimeInvocation]));
        expect(f.finishStatuses).toEqual([0]);
    });

    it("captures nested authority before asynchronous receipt validation can yield to the sender", async () => {
        const f = guardianFixture();
        const pendingValidation = deferred();
        const entered = deferred();
        f.ports.validate = async () => { entered.resolve(); await pendingValidation.promise; };
        const sender = JSON.parse(JSON.stringify(runtimeInvocation));
        const initialized = f.guardian.receive({ type: "init", binding, receipt, runtimeInvocation: sender });
        await entered.promise;
        sender.transport.host = "unix:///fixture/engine-b.sock";
        sender.selectors.PATH = "/fixture/bin-b";
        pendingValidation.resolve();
        await initialized;
        await f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        await f.guardian.disconnect();
        expect(f.cleanups).toEqual([[binding, receipt, containerId, runtimeInvocation]]);
    });

    it.each(["runtime", "runtimeInvocation"] as const)("an update cannot replace initialized authority through %s after an acknowledged grant", async field => {
        const f = guardianFixture();
        await f.init();
        await f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        await expect(f.guardian.receive({ type: "update", sequence: 2, containerId: secondContainerId, cleanupEnabled: true,
            [field]: field === "runtime" ? "podman" : { ...runtimeInvocation, transport: { ...runtimeInvocation.transport, host: "unix:///fixture/engine-b.sock" } },
        })).rejects.toThrow();
        expect(f.sent.filter(message => message.type === "ack")).toEqual([{ type: "ack", sequence: 1 }]);
        expect(f.cleanups).toEqual([[binding, receipt, containerId, runtimeInvocation]]);
    });

    it("awaits validation and queues disconnect until captured ownership is adopted", async () => {
        const f = guardianFixture();
        const validation = deferred();
        const entered = deferred();
        f.ports.validate = async () => { entered.resolve(); await validation.promise; };
        const init = f.init();
        await entered.promise;
        const disconnected = f.guardian.disconnect();
        expect(f.sent).toEqual([]);
        expect(f.rollbacks).toEqual([]);
        validation.resolve();
        await init;
        await disconnected;
        expect(f.sent).toEqual([{ type: "ready" }]);
        expect(f.rollbacks).toEqual([[binding, receipt]]);
        expect(f.finishStatuses).toEqual([0]);
    });

    it("awaits rollback and both retry pauses before finishing", async () => {
        const f = guardianFixture();
        const failure = new Error("transient rollback");
        const first = deferred();
        const second = deferred();
        const pauses: number[] = [];
        let attempts = 0;
        f.ports.rollback = async () => { if (++attempts < 3) throw failure; };
        f.ports.pause = async milliseconds => { pauses.push(milliseconds); await (pauses.length === 1 ? first : second).promise; };
        await f.init();
        const disconnected = f.guardian.disconnect();
        const duplicate = f.guardian.disconnect();
        await vi.waitFor(() => expect(pauses).toEqual([1000]));
        expect(attempts).toBe(1);
        expect(f.finishes()).toBe(0);
        first.resolve();
        await vi.waitFor(() => expect(pauses).toEqual([1000, 1000]));
        expect(attempts).toBe(2);
        second.resolve();
        await disconnected;
        await duplicate;
        expect(attempts).toBe(3);
        expect(f.finishStatuses).toEqual([0]);
    });

    it("does not finish while asynchronous owned rollback is pending", async () => {
        const f = guardianFixture();
        const rollback = deferred();
        const entered = deferred();
        f.ports.rollback = async (...args) => { f.rollbacks.push(args); entered.resolve(); await rollback.promise; };
        await f.init();
        const disconnected = f.guardian.disconnect();
        const duplicate = f.guardian.disconnect();
        await entered.promise;
        expect(f.finishStatuses).toEqual([]);
        expect(f.rollbacks).toEqual([[binding, receipt]]);
        rollback.resolve();
        await disconnected;
        await duplicate;
        expect(f.finishStatuses).toEqual([0]);
    });

    it("preserves all three distinct failed attempts in order", async () => {
        const f = guardianFixture();
        const failures = [new Error("first"), new Error("second"), new Error("third")];
        let attempts = 0;
        const pauses: number[] = [];
        f.ports.rollback = async () => { throw failures[attempts++]; };
        f.ports.pause = async ms => { pauses.push(ms); };
        await f.init();
        await expect(f.guardian.disconnect()).rejects.toMatchObject({ errors: failures, cause: failures[0] });
        expect(attempts).toBe(3);
        expect(pauses).toEqual([1000, 1000]);
        expect(f.finishStatuses).toEqual([1]);
    });

    it.each(["disconnect", "protocol", "pause"] as const)("constructs %s terminal evidence before finish can exit", async mode => {
        const f = guardianFixture();
        const failures = [new Error("first stop"), new TypeError("second stop"), new RangeError("third stop")];
        const pauseFailure = new Error("asynchronous pause failed");
        const exited = new Error("finish simulated native exit");
        let attempts = 0;
        const terminals: unknown[] = [];
        f.ports.cleanup = async () => { throw failures[attempts++]; };
        if (mode === "pause") f.ports.pause = async () => { await Promise.resolve(); throw pauseFailure; };
        f.ports.finish = (status, error) => { expect(status).toBe(1); terminals.push(error); throw exited; };
        await f.init();
        await f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        const pending = mode === "protocol"
            ? f.guardian.receive({ type: "update", sequence: 1, containerId: secondContainerId, cleanupEnabled: true })
            : f.guardian.disconnect();
        await expect(pending).rejects.toBe(exited);
        expect(terminals).toHaveLength(1);
        const terminal = terminals[0] as AggregateError;
        if (mode === "protocol") {
            expect(terminal).toBeInstanceOf(AggregateError);
            expect(terminal.errors[0]).toBeInstanceOf(Error);
            expect(terminal.cause).toBe(terminal.errors[0]);
            expect(terminal.errors[1]).toMatchObject({ errors: failures, cause: failures[0] });
        } else {
            expect(terminal).toMatchObject({ errors: mode === "pause" ? [failures[0], pauseFailure] : failures, cause: failures[0] });
        }
        await f.guardian.disconnect();
        expect(terminals).toHaveLength(1);
        expect(attempts).toBe(mode === "pause" ? 1 : 3);
    });

    it("retains distinct failed attempts and makes pause rejection terminal", async () => {
        const f = guardianFixture();
        const failure = new Error("stop uncertainty");
        const pauseFailure = new Error("pause rejected");
        let attempts = 0;
        f.ports.cleanup = async () => { attempts++; throw failure; };
        f.ports.pause = async () => { throw pauseFailure; };
        await f.init();
        await f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        await expect(f.guardian.disconnect()).rejects.toMatchObject({ errors: [failure, pauseFailure], cause: failure });
        expect(attempts).toBe(1);
        expect(f.finishStatuses).toEqual([1]);
    });

    it("retries transient cleanup once and never retries after success", async () => {
        const f = guardianFixture();
        let attempts = 0;
        const pauses: number[] = [];
        f.ports.cleanup = async (...args) => { f.cleanups.push(args); if (++attempts === 1) throw new Error("transient stop"); };
        f.ports.pause = async ms => { pauses.push(ms); };
        await f.init();
        await f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        await Promise.all([f.guardian.disconnect(), f.guardian.disconnect()]);
        expect(f.cleanups).toEqual(Array.from({ length: 2 }, () => [binding, receipt, containerId, runtimeInvocation]));
        expect(pauses).toEqual([1000]);
        expect(f.finishStatuses).toEqual([0]);
    });
    it("requires a rollback port before accepting any native ownership effects", () => {
        const f = guardianFixture();
        expect(() => createSessionOwnershipGuardian({ ...f.ports, rollback: undefined } as unknown as SessionOwnershipGuardianPorts)).toThrow(TypeError);
        expect(f.cleanups).toEqual([]);
        expect(f.rollbacks).toEqual([]);
        expect(f.sent).toEqual([]);
    });

    it("validates initialization before READY and disconnect before captured ID never discovers a container by name", async () => {
        const f = guardianFixture();
        await f.init();
        expect(f.sent).toEqual([{ type: "ready" }]);
        await f.guardian.disconnect();
        await f.guardian.disconnect();
        expect(f.cleanups).toEqual([]);
        expect(f.rollbacks).toEqual([[binding, receipt]]);
        expect(f.finishes()).toBe(1);
    });

    it("disconnect passes only the exact acknowledged container ID and initialized native authority to cleanup", async () => {
        const f = guardianFixture();
        await f.init();
        await f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        expect(f.sent.at(-1)).toEqual({ type: "ack", sequence: 1 });
        await f.guardian.disconnect();
        expect(f.cleanups).toEqual([[binding, receipt, containerId, runtimeInvocation]]);
        expect(f.rollbacks).toEqual([]);
        expect(f.finishes()).toBe(1);
    });

    it.each([false, true])("awaits async cleanup and serializes duplicate disconnect (reject %s)", async rejectCleanup => {
        const f = guardianFixture();
        const cleanup = deferred();
        const entered = deferred();
        const failure = new Error("deferred native cleanup failed");
        f.ports.cleanup = async (...args) => { f.cleanups.push(args); entered.resolve(); await cleanup.promise; };
        await f.init();
        await f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        const disconnected = f.guardian.disconnect();
        const outcome = rejectCleanup ? expect(disconnected).rejects.toMatchObject({ errors: [failure, failure, failure], cause: failure }) : disconnected;
        const duplicate = f.guardian.disconnect();
        await entered.promise;
        expect(f.finishes()).toBe(0);
        expect(f.cleanups).toEqual([[binding, receipt, containerId, runtimeInvocation]]);
        if (rejectCleanup) cleanup.reject(failure); else cleanup.resolve();
        await outcome;
        await duplicate;
        expect(f.cleanups).toHaveLength(rejectCleanup ? 3 : 1);
        expect(f.finishStatuses).toEqual([rejectCleanup ? 1 : 0]);
    });

    it.each([false, true])("awaits cleanup on protocol failure and preserves error precedence (cleanup rejects %s)", async rejectCleanup => {
        const f = guardianFixture();
        const cleanup = deferred();
        const entered = deferred();
        const original = new Error("original ACK failure");
        const cleanupFailure = new Error("cleanup failure takes precedence");
        await f.init();
        await f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        f.ports.cleanup = async (...args) => { f.cleanups.push(args); entered.resolve(); await cleanup.promise; };
        f.ports.send = async message => { if (message.type === "ack") throw original; f.sent.push(message); };
        const update = f.guardian.receive({ type: "update", sequence: 2, containerId: secondContainerId, cleanupEnabled: true });
        const outcome = (rejectCleanup ? expect(update).rejects.toMatchObject({ errors: [original, expect.objectContaining({ errors: [cleanupFailure, cleanupFailure, cleanupFailure] })], cause: original }) : expect(update).rejects.toBe(original));
        const duplicate = f.guardian.disconnect();
        await entered.promise;
        expect(f.finishes()).toBe(0);
        expect(f.cleanups).toEqual([[binding, receipt, containerId, runtimeInvocation]]);
        if (rejectCleanup) cleanup.reject(cleanupFailure); else cleanup.resolve();
        await outcome;
        await duplicate;
        expect(f.finishStatuses).toEqual([1]);
        expect(f.cleanups).toHaveLength(rejectCleanup ? 3 : 1);
    });

    it("normal release acknowledges once and prevents disconnect cleanup", async () => {
        const f = guardianFixture();
        await f.init();
        await f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        await f.guardian.receive({ type: "release", sequence: 2 });
        await f.guardian.disconnect();
        await f.guardian.receive({ type: "release", sequence: 3 });
        expect(f.sent).toEqual([{ type: "ready" }, { type: "ack", sequence: 1 }, { type: "ack", sequence: 2 }]);
        expect(f.cleanups).toEqual([]);
        expect(f.rollbacks).toEqual([]);
        expect(f.finishes()).toBe(1);
    });

    it("failed binding or receipt validation rejects without adopting untrusted ownership", async () => {
        const f = guardianFixture();
        f.ports.validate = () => { throw new Error("owner mismatch"); };
        await expect(f.init()).rejects.toThrow("owner mismatch");
        expect(f.sent).toEqual([{ type: "error" }]);
        expect(f.cleanups).toEqual([]);
        expect(f.finishes()).toBe(1);
    });

    it.each([null, "update", {}, { type: "update", sequence: 1, containerId: "bad", cleanupEnabled: true }])("rejects pre-init message %j without cleanup", async message => {
        const f = guardianFixture();
        await expect(f.guardian.receive(message)).rejects.toThrow();
        expect(f.sent).toEqual([{ type: "error" }]);
        expect(f.cleanups).toEqual([]);
        expect(f.finishes()).toBe(1);
    });

    it.each([
        { type: "update", sequence: 0, containerId, cleanupEnabled: true },
        { type: "update", sequence: 1.5, containerId, cleanupEnabled: true },
        { type: "update", sequence: 1, containerId: "", cleanupEnabled: true },
        { type: "update", sequence: 1, containerId, runtimeInvocation, cleanupEnabled: true },
        { type: "update", sequence: 1, containerId: "--all", cleanupEnabled: true },
        { type: "update", sequence: 1, containerId: "container-name", cleanupEnabled: true },
        { type: "update", sequence: 1, containerId: "a".repeat(65), cleanupEnabled: true },
        { type: "init", binding: { ...binding, lockFile: "/successor.lock" }, receipt },
        { type: "ack", sequence: 1 },
    ])("malformed post-init message %j preserves captured ownership and never adopts its ID", async message => {
        const f = guardianFixture();
        await f.init();
        await expect(f.guardian.receive(message)).rejects.toThrow();
        expect(f.sent.at(-1)).toEqual({ type: "error" });
        expect(f.cleanups).toEqual([]);
        expect(f.rollbacks).toEqual([[binding, receipt]]);
        expect(f.finishes()).toBe(1);
    });

    it("replayed handoff cannot replace the acknowledged ID", async () => {
        const f = guardianFixture();
        await f.init();
        await f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        await expect(f.guardian.receive({ type: "update", sequence: 1, containerId: secondContainerId, cleanupEnabled: true })).rejects.toThrow();
        expect(f.cleanups).toEqual([[binding, receipt, containerId, runtimeInvocation]]);
    });

    it("failed ACK delivery cannot authorize stopping an unacknowledged ID", async () => {
        const f = guardianFixture();
        await f.init();
        f.ports.send = async message => { if (message.type === "ack") throw new Error("IPC closed"); f.sent.push(message); };
        await expect(f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true })).rejects.toThrow("IPC closed");
        expect(f.cleanups).toEqual([]);
        expect(f.rollbacks).toEqual([[binding, receipt]]);
        expect(f.finishes()).toBe(1);
    });

    it("disconnect waits for a pending ACK transport callback before stopping the acknowledged ID", async () => {
        const f = guardianFixture();
        await f.init();
        const ack = deferred();
        const sending = deferred();
        f.ports.send = async message => {
            f.sent.push(message);
            if (message.type === "ack") { sending.resolve(); await ack.promise; }
        };
        const update = f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        await sending.promise;
        const disconnected = f.guardian.disconnect();
        await Promise.resolve();
        expect(f.cleanups).toEqual([]);
        expect(f.finishes()).toBe(0);
        ack.resolve();
        await update;
        await disconnected;
        expect(f.cleanups).toEqual([[binding, receipt, containerId, runtimeInvocation]]);
        expect(f.finishes()).toBe(1);
    });

    it.each([false, true])("an asynchronously rejected ACK preserves prior acknowledged ownership (prior ID %s)", async hasPriorId => {
        const f = guardianFixture();
        await f.init();
        if (hasPriorId) await f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        const ack = deferred();
        const sending = deferred();
        f.ports.send = async message => {
            f.sent.push(message);
            if (message.type === "ack") { sending.resolve(); await ack.promise; }
        };
        const failure = new Error("native ACK write callback failed");
        const update = f.guardian.receive({ type: "update", sequence: hasPriorId ? 2 : 1, containerId: secondContainerId, cleanupEnabled: true });
        const rejected = expect(update).rejects.toBe(failure);
        await sending.promise;
        const disconnected = f.guardian.disconnect();
        await Promise.resolve();
        expect(f.cleanups).toEqual([]);
        expect(f.finishes()).toBe(0);
        ack.reject(failure);
        await rejected;
        await disconnected;
        expect(f.cleanups).toEqual(hasPriorId ? [[binding, receipt, containerId, runtimeInvocation]] : []);
        expect(f.rollbacks).toEqual(hasPriorId ? [] : [[binding, receipt]]);
        expect(f.finishStatuses).toEqual([1]);
    });

    it.each([false, true])("an owner that ends before its ACK arrives is no failure (named a container before: %s)", async hasPriorId => {
        const f = guardianFixture();
        await f.init();
        if (hasPriorId) await f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        f.ports.send = async () => { throw new SessionOwnerGoneError("closed"); };
        await f.guardian.receive({ type: "update", sequence: 2, containerId: secondContainerId, cleanupEnabled: true });
        await f.guardian.disconnect();
        expect(f.cleanups).toEqual(hasPriorId ? [[binding, receipt, containerId, runtimeInvocation]] : []);
        expect(f.rollbacks).toEqual(hasPriorId ? [] : [[binding, receipt]]);
        expect(f.finishStatuses).toEqual([0]);
    });

    it("asynchronous READY transport failure cleans the captured owner without adopting a container ID", async () => {
        const f = guardianFixture();
        const ready = deferred();
        const sending = deferred();
        f.ports.send = async message => {
            f.sent.push(message);
            if (message.type === "ready") { sending.resolve(); await ready.promise; }
        };
        const failure = new Error("native READY callback failed");
        const initialized = f.init();
        const rejected = expect(initialized).rejects.toBe(failure);
        await sending.promise;
        const disconnected = f.guardian.disconnect();
        expect(f.cleanups).toEqual([]);
        ready.reject(failure);
        await rejected;
        await disconnected;
        expect(f.cleanups).toEqual([]);
        expect(f.rollbacks).toEqual([[binding, receipt]]);
        expect(f.finishStatuses).toEqual([1]);
    });

    it("an owned rollback failure rejects with its exact identity and reports exit failure", async () => {
        const f = guardianFixture();
        await f.init();
        const failure = new Error("captured claim rollback failed");
        f.ports.rollback = () => { throw failure; };
        await expect(f.guardian.disconnect()).rejects.toMatchObject({ errors: [failure, failure, failure], cause: failure });
        await f.guardian.disconnect();
        expect(f.cleanups).toEqual([]);
        expect(f.finishStatuses).toEqual([1]);
    });

    it("READY callback rejection cannot hide the rollback error or invoke full cleanup", async () => {
        const f = guardianFixture();
        const ready = deferred();
        const sending = deferred();
        const rollbackFailure = new Error("rollback failed after READY loss");
        f.ports.rollback = () => { throw rollbackFailure; };
        f.ports.send = async message => {
            if (message.type === "ready") { sending.resolve(); await ready.promise; }
            if (message.type === "error") throw new Error("error callback failed");
        };
        const initialized = f.init();
        const primary = new Error("READY callback failed");
        const rejected = expect(initialized).rejects.toMatchObject({ errors: [primary, expect.objectContaining({ errors: [rollbackFailure, rollbackFailure, rollbackFailure] })], cause: primary });
        await sending.promise;
        ready.reject(primary);
        await rejected;
        await f.guardian.disconnect();
        expect(f.cleanups).toEqual([]);
        expect(f.finishStatuses).toEqual([1]);
    });

    it("a release whose ACK nobody receives cleans prior ownership like a disconnect and reports no failure", async () => {
        const f = guardianFixture();
        await f.init();
        await f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        const ack = deferred();
        const sending = deferred();
        f.ports.send = async message => {
            f.sent.push(message);
            if (message.type === "ack") { sending.resolve(); await ack.promise; }
        };
        const failure = new Error("native release write callback failed");
        const released = f.guardian.receive({ type: "release", sequence: 2 });
        await sending.promise;
        const disconnected = f.guardian.disconnect();
        expect(f.finishes()).toBe(0);
        ack.reject(failure);
        await released;
        await disconnected;
        expect(f.sent.at(-1)).toEqual({ type: "ack", sequence: 2 });
        expect(f.cleanups).toEqual([[binding, receipt, containerId, runtimeInvocation]]);
        expect(f.finishStatuses).toEqual([0]);
    });

    it("failed asynchronous error notification never hides an owned cleanup failure", async () => {
        const f = guardianFixture();
        await f.init();
        await f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        const ack = deferred();
        const sending = deferred();
        const cleanupFailure = new Error("owned stop failed");
        f.ports.cleanup = () => { throw cleanupFailure; };
        f.ports.send = async message => {
            if (message.type === "ack") { sending.resolve(); await ack.promise; }
            if (message.type === "error") throw new Error("error notification callback also failed");
        };
        const update = f.guardian.receive({ type: "update", sequence: 2, containerId: secondContainerId, cleanupEnabled: true });
        const primary = new Error("original ACK callback failed");
        const rejected = expect(update).rejects.toMatchObject({ errors: [primary, expect.objectContaining({ errors: [cleanupFailure, cleanupFailure, cleanupFailure] })], cause: primary });
        await sending.promise;
        const disconnected = f.guardian.disconnect();
        ack.reject(primary);
        await rejected;
        await disconnected;
        expect(f.finishStatuses).toEqual([1]);
    });

    it("cleanup failure still finishes once and propagates for visible guardian failure", async () => {
        const f = guardianFixture();
        await f.init();
        await f.guardian.receive({ type: "update", sequence: 1, containerId, cleanupEnabled: true });
        const failure = new Error("bounded stop failed");
        f.ports.cleanup = () => { throw failure; };
        let caught: unknown;
        try { await f.guardian.disconnect(); } catch (error) { caught = error; }
        expect(caught).toMatchObject({ errors: [failure, failure, failure], cause: failure });
        expect(f.finishStatuses).toEqual([1]);
        await f.guardian.disconnect();
        expect(f.finishes()).toBe(1);
    });
});
