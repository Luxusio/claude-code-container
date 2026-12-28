import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import type { Server } from "node:http";
import { describe, expect, it } from "vitest";
import { isolateDeviceLabTestEnvironment } from "../helpers/device-lab-test-environment.js";
import { fileSymlinkOrSkip } from "../helpers/file-symlink-fixture.js";
import { backendRoot, close, listen, ownerRpcEndpoint, ownerRpcHeaders, writeBrokerDevices } from "../helpers/host-broker-test-fixture.js";
import { createDeviceBrokerServer } from "@ccc/device-lab/device-lab-broker.js";
import { deviceLabOwnerId } from "@ccc/device-lab/device-lab-owner.js";

type NativeCommand = { mode: string; provider: string; executable?: string; args?: string[]; [key: string]: unknown };
type NativeResult = NativeCommand & { status: number; stdout: string; stderr: string; error?: string };
type RpcResult = { status: number; payload: Record<string, unknown> };
type HttpControl = {
    home: string; ownerId: string; calls: Array<{ command: NativeCommand; timeoutMs: number; outputLimit: number }>;
    denied: { provider: number }; invoke(params: Record<string, unknown>, authenticated?: boolean): Promise<RpcResult>;
    status(): Promise<number>;
    records(): unknown[]; write(records: unknown[]): string; setNative(effect: (command: NativeCommand) => NativeResult): void;
};
async function withHttp(check: (control: HttpControl) => Promise<void>, options: { commandTimeoutMs?: number; now?: () => number } = {}): Promise<void> {
    const home = mkdtempSync(join(tmpdir(), "ccc-ios-broker-lifecycle-"));
    const restore = isolateDeviceLabTestEnvironment(home), errors: unknown[] = [];
    const cwd = join(home, "project"); mkdirSync(cwd);
    const ownerId = deviceLabOwnerId(cwd), calls: HttpControl["calls"] = [], denied = { provider: 0 };
    let server: Server | undefined;
    let effect = (command: NativeCommand): NativeResult => ({ ...command, status: 0, stderr: "",
        stdout: command.args?.[1] === "list" ? JSON.stringify({ devices: { runtime: [{ name: `ccc-${ownerId}-broker`, udid: "created-udid", state: "Shutdown" }] } })
            : command.args?.[1] === "create" ? " created-udid\n" : "raw output\n" });
    try {
        server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, providerPaths: { xcrun: "/allocated/xcrun" },
            ...(options.commandTimeoutMs === undefined ? {} : { commandTimeoutMs: options.commandTimeoutMs }),
            ...(options.now ? { hyperVMonotonicNow: options.now } : {}),
            commandRunner(command, options) {
                if (!["xcrun", "simctl", "host-broker-state"].includes(command.provider)) { denied.provider++; throw Error("DENIED native provider"); }
                calls.push({ command, ...options }); return effect(command);
            },
        });
        const base = await listen(server), endpoint = ownerRpcEndpoint(base, ownerId), headers = ownerRpcHeaders(ownerId);
        const root = backendRoot(ownerId, "ios"), records = () => existsSync(join(root, "devices.json"))
            ? (JSON.parse(readFileSync(join(root, "devices.json"), "utf8")) as { devices: unknown[] }).devices : [];
        const controller: HttpControl = { home, ownerId, calls, denied, records,
            write: value => join(writeBrokerDevices(ownerId, "ios", value), "devices.json"), setNative: value => { effect = value; },
            async status() { return (await fetch(`${base}/status`)).status; },
            async invoke(params, authenticated = true) {
                const response = await fetch(endpoint, { method: "POST", headers: authenticated ? headers : { "content-type": "application/json" },
                    body: JSON.stringify({ method: "broker.command.invoke", params: { backend: "ios-simulator", ...params } }) });
                const payload = await response.json() as Record<string, unknown>;
                expect(denied).toEqual({ provider: 0 }); return { status: response.status, payload };
            },
        };
        expect(calls).toEqual([]); expect(denied).toEqual({ provider: 0 });
        await check(controller); expect(denied).toEqual({ provider: 0 });
    } catch (error) { errors.push(error); }
    finally {
        try { if (server) await close(server); } catch (error) { errors.push(error); }
        try { restore(); } catch (error) { errors.push(error); }
        try { rmSync(home, { recursive: true, force: true }); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, "iOS assertion precedes owned listener/home teardown errors");
}

async function armInventoryLock(file: string, requestFile: string) {
    const moduleUrl = new URL("../../../packages/device-lab/providers/state/shared-mutation-lock.mjs", import.meta.url).href;
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
import {existsSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {withSharedMutationLockAsync} from ${JSON.stringify(moduleUrl)};
let release;
const requested = new Promise(resolve => { release = resolve; });
process.once('message', () => release());
const safety = setTimeout(() => release(), 10000);
process.send({ready:true});
while (!existsSync(${JSON.stringify(requestFile)})) await delay(1);
await withSharedMutationLockAsync(${JSON.stringify(file)}, async () => { await requested; });
clearTimeout(safety);
process.disconnect();
`], { env: process.env, stdio: ["ignore", "ignore", "pipe", "ipc"] });
    let diagnostics = "";
    child.stderr!.on("data", chunk => { diagnostics += String(chunk); });
    const ended = new Promise<void>(resolve => child.once("close", () => resolve()));
    const close = async () => {
        writeFileSync(requestFile, "acquire");
        if (child.connected) child.send({ release: true });
        let timer: ReturnType<typeof setTimeout> | undefined;
        const exited = await Promise.race([ended.then(() => true), new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 2000); })]);
        clearTimeout(timer);
        if (!exited) { child.kill("SIGKILL"); await ended; }
    };
    try {
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`inventory-lock child admission failed: ${diagnostics}`)), 10000);
            child.once("message", () => { clearTimeout(timer); resolve(); });
            child.once("error", error => { clearTimeout(timer); reject(error); });
            child.once("exit", () => { clearTimeout(timer); reject(new Error(`inventory-lock child exited: ${diagnostics}`)); });
        });
        return {
            acquire() {
                writeFileSync(requestFile, "acquire");
                const until = Date.now() + 2000, sleeper = new Int32Array(new SharedArrayBuffer(4));
                while (!existsSync(file) && Date.now() < until) Atomics.wait(sleeper, 0, 0, 2);
                expect(existsSync(file), `inventory-lock child did not acquire: ${diagnostics}`).toBe(true);
            },
            close,
        };
    } catch (error) { await close(); throw error; }
}

describe("iOS authenticated broker lifecycle", () => {
    it("removes the simulator of a creation that ended before its record was written, and keeps one from before", async () => {
        await withHttp(async c => {
            const name = `ccc-${c.ownerId}-broker`, simulators = new Map([["KEPT", name]]);
            let interrupted = true, made = 0;
            c.setNative(command => {
                const [, verb, target] = command.args ?? [];
                if (verb === "create") {
                    simulators.set(`MADE-${++made}`, target);
                    if (interrupted) throw Error("ended here");
                }
                if (verb === "delete") simulators.delete(target);
                const stdout = verb === "list" ? JSON.stringify({ devices: { runtime: [...simulators].map(([udid, label]) => ({ name: label, udid, state: "Shutdown" })) } })
                    : verb === "create" ? `MADE-${made}\n` : "";
                return { ...command, status: 0, stderr: "", stdout };
            });
            const create = { command: "device_create", deviceId: "ios-broker", name: "Broker", createSimulator: true, deviceType: "phone-type", runtime: "runtime-id" };
            await c.invoke(create).catch(() => undefined);
            expect([...simulators.keys()]).toEqual(["KEPT", "MADE-1"]);
            expect(c.records()).toEqual([]);
            interrupted = false;
            expect(await c.invoke(create)).toMatchObject({ status: 200, payload: { result: { device: { udid: "MADE-2" } } } });
            expect([...simulators.keys()]).toEqual(["KEPT", "MADE-2"]);
        });
    });
    it("dispatches four operations with broker-only defaults, auth, dry-run and duplicate classification", async () => {
        await withHttp(async c => {
            const create = { command: "device_create", deviceId: "ios-broker", name: "Broker", createSimulator: true, deviceType: "phone-type", runtime: "runtime-id" };
            expect((await c.invoke(create, false)).status).toBe(401); expect(c.calls).toEqual([]);
            const dry = await c.invoke({ ...create, dryRun: true }); expect(dry).toMatchObject({ status: 200, payload: { result: { invoked: false, dryRun: true } } });
            expect(c.records()).toEqual([]); expect(c.calls).toEqual([]);
            const created = await c.invoke(create); expect(created).toMatchObject({ status: 200, payload: { result: { device: { id: "ios-broker", udid: "created-udid", authority: "host-broker", status: "stopped" } } } });
            expect(c.calls[0]).toMatchObject({ command: { args: ["simctl", "list", "devices", "-j"] } });
            expect(c.calls[1]).toMatchObject({ command: { provider: "simctl", args: ["simctl", "create", `ccc-${c.ownerId}-broker`, "phone-type", "runtime-id"] }, timeoutMs: 60000, outputLimit: 32768 });
            expect((await c.invoke(create)).status).toBe(409);
            const start = await c.invoke({ command: "device_start", deviceId: "ios-broker", waitForBoot: true });
            expect(start).toMatchObject({ status: 200, payload: { result: { device: { status: "running", bootReady: true }, boot: { ready: true, provider: "simctl" }, invoked: true } } });
            expect(c.calls.filter(row => row.command.args?.includes("bootstatus"))).toMatchObject([{ command: { args: ["simctl", "bootstatus", "created-udid", "-b"] } }]);
            const waited = c.calls.find(row => row.command.args?.includes("bootstatus"))!.timeoutMs;
            expect(waited).toBeLessThanOrEqual(60000); expect(waited).toBeGreaterThan(30000);
            expect(await c.invoke({ command: "device_stop", deviceId: "ios-broker" })).toMatchObject({ status: 200, payload: { result: { device: { status: "stopped" }, invoked: true } } });
            const before = c.calls.length;
            expect(await c.invoke({ command: "device_stop", deviceId: "ios-broker" })).toMatchObject({ status: 200, payload: { result: { invoked: true, execution: { mode: "exec" } } } });
            expect(c.calls.length).toBeGreaterThan(before);
            expect(await c.invoke({ command: "device_delete", deviceId: "ios-broker", deleteSimulator: true, confirmDestructive: true })).toMatchObject({ status: 200, payload: { result: { device: null, execution: { mode: "exec" } } } });
            expect(c.calls.at(-1)).toMatchObject({ command: { args: ["simctl", "delete", "created-udid"] } });
            expect(c.records()).toEqual([]);
        });
    });
    it.each([{}, { deleteSimulator: false }])("deletes only the owner record and keeps the simulator with %j", async options => {
        await withHttp(async c => {
            c.write([{ id: "ios-broker", backend: "ios-simulator", status: "stopped", udid: "created-udid", simulatorName: `ccc-${c.ownerId}-broker` }]);
            expect(await c.invoke({ command: "device_delete", deviceId: "ios-broker", ...options, confirmDestructive: true }))
                .toMatchObject({ status: 200, payload: { result: { device: null, execution: { mode: "noop" } } } });
            expect(c.records()).toEqual([]);
            expect(c.calls.filter(row => row.command.args?.[1] === "delete")).toEqual([]);
        });
    });
    it.each([
        { force: false, options: {}, verbs: [], left: 1 },
        { force: true, options: {}, verbs: ["shutdown"], left: 0 },
        { force: true, options: { deleteSimulator: true }, verbs: ["shutdown", "delete"], left: 0 },
    ])("leaves no booted simulator without its record: force=$force, $options", async ({ force, options, verbs, left }) => {
        await withHttp(async c => {
            const original = { id: "ios-broker", backend: "ios-simulator", simulatorName: `ccc-${c.ownerId}-broker`, udid: "created-udid", status: "running" };
            let state = "Booted";
            c.write([original]);
            c.setNative(command => {
                if (command.args?.[1] === "shutdown") state = "Shutdown";
                return { ...command, status: 0, stderr: "", stdout: command.args?.[1] === "list" ? JSON.stringify({ devices: { runtime: [{ name: original.simulatorName, udid: original.udid, state }] } }) : "" };
            });
            const deleted = await c.invoke({ command: "device_delete", deviceId: original.id, force, ...options, confirmDestructive: true });
            expect(deleted).toMatchObject(force ? { status: 200 } : { status: 400, payload: { error: "ios-simulator-active" } });
            expect(c.calls.map(call => call.command.args?.[1]).filter(verb => verb && verb !== "list")).toEqual(verbs);
            expect(c.records()).toHaveLength(left);
        });
    });
    it("uses real owner/simulator guard before boot and real full-record CAS after shutdown", async () => {
        await withHttp(async c => {
            const original = { id: "ios-broker", backend: "ios-simulator", simulatorName: `ccc-${c.ownerId}-broker`, udid: "created-udid", status: "running", extra: { raw: "old" } };
            c.write([{ ...original, simulatorName: "foreign-simulator" }]);
            const denied = await c.invoke({ command: "device_start", deviceId: original.id });
            expect(denied).toMatchObject({ status: 400, payload: { error: "ios-simulator-not-owner-scoped" } }); expect(c.calls).toEqual([]);
            c.write([original]); const winner = { ...original, name: "Successor", extra: { raw: "winner" } };
            c.setNative(command => {
                if (command.args?.[1] === "shutdown") c.write([winner]);
                return { ...command, status: 0, stdout: command.args?.[1] === "list" ? JSON.stringify({ devices: { runtime: [{ name: original.simulatorName, udid: original.udid, state: "Shutdown" }] } }) : "raw shutdown", stderr: "" };
            });
            expect(await c.invoke({ command: "device_stop", deviceId: original.id })).toMatchObject({ status: 409, payload: { error: "owner-device-state-conflict", result: { invoked: true } } });
            expect(c.records()).toEqual([winner]);
        });
    });
    it("executes actual malformed native-state guards without provider effects", async () => {
        await withHttp(async c => {
            const file = c.write([]); writeFileSync(file, "malformed raw owner file");
            expect((await c.invoke({ command: "device_start", deviceId: "ios-broker" })).status).toBeGreaterThanOrEqual(400); expect(c.calls).toEqual([]);
        });
    });
    it("executes actual linked native-state guards without provider effects", async context => {
        const directory = mkdtempSync(join(tmpdir(), "ccc-ios-broker-linked-state-"));
        try {
            const target = join(directory, "allocated-external-state.json"); writeFileSync(target, '{"devices":[]}');
            const link = join(directory, "linked-state.json");
            // Skip before withHttp: its error aggregation must not turn a Vitest
            // capability skip into an assertion or listener-teardown failure.
            fileSymlinkOrSkip(context, target, link);
            await withHttp(async c => {
                const file = c.write([]); rmSync(file); renameSync(link, file);
                expect((await c.invoke({ command: "device_start", deviceId: "ios-broker" })).status).toBeGreaterThanOrEqual(400); expect(c.calls).toEqual([]);
                expect(readFileSync(target, "utf8")).toBe('{"devices":[]}');
            });
        } finally { rmSync(directory, { recursive: true, force: true }); }
    });
    it("retains the operation lock and serves HTTP while awaiting native shutdown instead of publishing on exit 0", async () => {
        await withHttp(async c => {
            const original = { id: "ios-broker", backend: "ios-simulator", simulatorName: `ccc-${c.ownerId}-broker`, udid: "created-udid", status: "running" };
            c.write([original]);
            let shutdowns = 0, allowShutdown = false;
            let observedReissue!: () => void;
            const firstReissue = new Promise<void>(resolve => { observedReissue = resolve; });
            c.setNative(command => {
                if (command.args?.[1] === "shutdown" && ++shutdowns === 2) observedReissue();
                return { ...command, status: 0, stderr: "", stdout: command.args?.[1] === "list"
                    ? JSON.stringify({ devices: { runtime: [{ name: original.simulatorName, udid: original.udid, state: shutdowns > 0 && allowShutdown ? "Shutdown" : "Booted" }] } }) : "" };
            });
            const firstStop = c.invoke({ command: "device_stop", deviceId: original.id });
            let queuedStop: Promise<RpcResult> | undefined;
            try {
                await Promise.race([firstReissue, firstStop.then(() => { throw new Error("stop settled before the guarded Booted reissue"); })]);
                expect(c.records()).toEqual([original]);
                expect(await c.status()).toBe(200);
                queuedStop = c.invoke({ command: "device_stop", deviceId: original.id });
                expect(await c.status()).toBe(200);
                expect(shutdowns).toBe(2);
                expect(c.records()).toEqual([original]);
                allowShutdown = true;
                expect(await firstStop).toMatchObject({ status: 200, payload: { result: { device: { status: "stopped" }, shutdown: { ok: true, commandAttempts: 2, lastState: "Shutdown" } } } });
                expect(await queuedStop).toMatchObject({ status: 200 });
                expect(shutdowns).toBe(3);
                expect(c.calls.filter(call => call.command.args?.[1] === "shutdown").every(call => JSON.stringify(call.command.args) === JSON.stringify(["simctl", "shutdown", original.udid]))).toBe(true);
            } finally {
                allowShutdown = true;
                await Promise.allSettled([firstStop, ...(queuedStop ? [queuedStop] : [])]);
            }
        });
    });
    it.each(["native-failure", "malformed-json", "missing", "duplicate", "renamed", "missing-state", "unexpected-state", "name-selected-replacement"])(
        "refuses stopped publication for %s after successful shutdown without exposing raw inventory diagnostics", async mode => {
            await withHttp(async c => {
                const original = { id: "ios-broker", backend: "ios-simulator", simulatorName: `ccc-${c.ownerId}-broker`,
                    ...(mode === "name-selected-replacement" ? {} : { udid: "created-udid" }), status: "running" };
                c.write([original]); let shutdowns = 0;
                c.setNative(command => {
                    if (command.args?.[1] === "shutdown") shutdowns++;
                    if (command.args?.[1] !== "list") return { ...command, status: 0, stdout: "", stderr: "" };
                    let host: Record<string, unknown> = { name: original.simulatorName, udid: "created-udid", state: "Booted" };
                    let hosts: Record<string, unknown>[] = [host];
                    if (shutdowns > 0) {
                        if (mode === "native-failure") return { ...command, status: 7, stdout: "PRIVATE-INVENTORY-STDOUT", stderr: "PRIVATE-INVENTORY-STDERR", error: "PRIVATE-INVENTORY-ERROR" };
                        if (mode === "malformed-json") return { ...command, status: 0, stdout: "PRIVATE-INVENTORY-MALFORMED", stderr: "" };
                        if (mode === "missing") hosts = [];
                        if (mode === "duplicate") hosts = [host, { ...host }];
                        if (mode === "renamed") host.name = `ccc-${c.ownerId}-different-target`;
                        if (mode === "missing-state") delete host.state;
                        if (mode === "unexpected-state") host.state = "Booting";
                        if (mode === "name-selected-replacement") host.udid = "replacement-udid";
                    }
                    return { ...command, status: 0, stdout: JSON.stringify({ devices: { runtime: hosts } }), stderr: "" };
                });
                const failed = await c.invoke({ command: "device_stop", deviceId: original.id });
                expect(failed).toMatchObject({ status: 502, payload: { ok: false, error: "ios-simulator-shutdown-not-confirmed",
                    result: { recoveryRequired: true, shutdown: { ok: false, commandAttempts: 1, reason: "observation-failed" }, execution: { command: { status: 0 } } } } });
                expect(shutdowns).toBe(1); expect(c.records()).toEqual([original]);
                expect(JSON.stringify(failed.payload)).not.toContain("PRIVATE-INVENTORY");
                expect(c.calls.filter(call => call.command.args?.[1] === "shutdown").map(call => call.command.args)).toEqual([["simctl", "shutdown", "created-udid"]]);
            });
        }, 30000,
    );
    it("keeps a native shutdown failure distinct after looking at the simulator once", async () => {
        await withHttp(async c => {
            const original = { id: "ios-broker", backend: "ios-simulator", simulatorName: `ccc-${c.ownerId}-broker`, udid: "created-udid", status: "running" };
            c.write([original]); let shutdownCalled = false, inventoryAfterShutdown = 0;
            c.setNative(command => {
                if (command.args?.[1] === "shutdown") { shutdownCalled = true; return { ...command, status: 7, stdout: "", stderr: "native shutdown failed" }; }
                if (shutdownCalled && command.args?.[1] === "list") inventoryAfterShutdown++;
                return { ...command, status: 0, stdout: JSON.stringify({ devices: { runtime: [{ name: original.simulatorName, udid: original.udid, state: "Booted" }] } }), stderr: "" };
            });
            const failed = await c.invoke({ command: "device_stop", deviceId: original.id });
            expect(failed).toMatchObject({ status: 502, payload: { error: "provider-command-failed", result: { execution: { command: { status: 7 } } } } });
            expect((failed.payload.result as Record<string, unknown>)).not.toHaveProperty("shutdown");
            expect(inventoryAfterShutdown).toBe(1); expect(c.records()).toEqual([original]);
        });
    });
    it.each([
        { command: "device_stop", state: "Shutdown", before: "running", after: "stopped" },
        { command: "device_start", state: "Booted", before: "stopped", after: "running" },
    ])("accepts a failed $command of a simulator that is $state already", async ({ command, state, before, after }) => {
        await withHttp(async c => {
            const original = { id: "ios-broker", backend: "ios-simulator", simulatorName: `ccc-${c.ownerId}-broker`, udid: "created-udid", status: before };
            c.write([original]);
            c.setNative(value => value.args?.[1] === "list"
                ? { ...value, status: 0, stdout: JSON.stringify({ devices: { runtime: [{ name: original.simulatorName, udid: original.udid, state }] } }), stderr: "" }
                : { ...value, status: 149, stdout: "", stderr: `Unable to change device in current state: ${state}` });
            expect(await c.invoke({ command, deviceId: original.id })).toMatchObject({ status: 200 });
            expect(c.records()).toMatchObject([{ status: after }]);
        });
    });
    it("stops and deletes the record of a simulator that was removed outside CCC", async () => {
        await withHttp(async c => {
            const original = { id: "ios-broker", backend: "ios-simulator", simulatorName: `ccc-${c.ownerId}-broker`, udid: "gone-udid", status: "running" };
            c.write([original]);
            c.setNative(value => ({ ...value, status: 0, stdout: "{}", stderr: "" }));
            expect((await c.invoke({ command: "device_delete", deviceId: original.id, force: true, deleteSimulator: true })).status).not.toBe(200);
            c.setNative(value => ({ ...value, status: 0, stdout: JSON.stringify({ devices: { runtime: [] } }), stderr: "" }));
            expect((await c.invoke({ command: "device_start", deviceId: original.id })).status).not.toBe(200);
            expect(await c.invoke({ command: "device_stop", deviceId: original.id })).toMatchObject({ status: 200 });
            expect(c.records()).toMatchObject([{ status: "stopped" }]);
            expect(await c.invoke({ command: "device_delete", deviceId: original.id, deleteSimulator: true })).toMatchObject({ status: 200 });
            expect(c.records()).toEqual([]);
            expect(c.calls.filter(call => call.command.args?.[1] !== "list" && call.command.provider === "xcrun")).toEqual([]);
        });
    });
    it("reports the state the simulator has now", async () => {
        await withHttp(async c => {
            const original = { id: "ios-broker", backend: "ios-simulator", simulatorName: `ccc-${c.ownerId}-broker`, udid: "created-udid", status: "running" };
            c.write([original]);
            c.setNative(value => ({ ...value, status: 0, stderr: "", stdout: value.args?.includes("-j")
                ? JSON.stringify({ devices: { runtime: [{ name: original.simulatorName, udid: original.udid, state: "Shutdown" }] } })
                : `== Devices ==\n-- iOS 26.0 --\n    ${original.simulatorName} (created-udid) (Shutdown) \n` }));
            expect(await c.invoke({ command: "device_status", deviceId: original.id })).toMatchObject({ status: 200, payload: { result: { device: { status: "stopped" } } } });
        });
    });
    it.each(["Shutdown", "Booted"])("rejects late native %s while retaining the original exit 0 and unmodified record", async state => {
        let clock = 0;
        await withHttp(async c => {
            const original = { id: "ios-broker", backend: "ios-simulator", simulatorName: `ccc-${c.ownerId}-broker`, udid: "created-udid", status: "running" };
            c.write([original]); let shutdownCalled = false;
            c.setNative(command => {
                if (command.args?.[1] === "shutdown") { shutdownCalled = true; clock += 40; }
                else if (shutdownCalled && command.args?.[1] === "list") clock += 60;
                return { ...command, status: 0, stderr: "", stdout: command.args?.[1] === "list" ? JSON.stringify({ devices: { runtime: [{ name: original.simulatorName, udid: original.udid, state }] } }) : "" };
            });
            expect(await c.invoke({ command: "device_stop", deviceId: original.id })).toMatchObject({ status: 502, payload: { error: "ios-simulator-shutdown-not-confirmed", result: { shutdown: { ok: false, reason: "timed-out" }, execution: { command: { status: 0 } } } } });
            expect(c.records()).toEqual([original]);
            const shutdownIndex = c.calls.findIndex(call => call.command.args?.[1] === "shutdown");
            expect(c.calls[shutdownIndex].timeoutMs).toBe(100);
            expect(c.calls[shutdownIndex + 1].timeoutMs).toBe(60);
            expect(c.calls.filter(call => call.command.args?.[1] === "shutdown")).toHaveLength(1);
        }, { commandTimeoutMs: 100, now: () => clock });
    });
    it("finds its simulator among many others", async () => {
        await withHttp(async c => {
            const own = { name: `ccc-${c.ownerId}-broker`, udid: "created-udid", state: "Booted" };
            c.write([{ id: "ios-broker", backend: "ios-simulator", simulatorName: own.name, udid: own.udid, status: "stopped" }]);
            const others = Array.from({ length: 200 }, (_, index) => ({ name: `Other ${index}`, udid: `other-${index}`, state: "Shutdown", dataPath: "x".repeat(400) }));
            c.setNative(command => ({ ...command, status: 0, stderr: "", stdout: command.args?.[1] === "list" ? JSON.stringify({ devices: { runtime: [...others, own] } }) : "" }));
            expect(await c.invoke({ command: "device_start", deviceId: "ios-broker" })).toMatchObject({ status: 200, payload: { result: { device: { status: "running" } } } });
            const lists = c.calls.filter(call => call.command.args?.[1] === "list");
            expect(lists.length).toBeGreaterThan(0);
            for (const call of lists) expect(call.outputLimit).toBeGreaterThan(JSON.stringify(others).length);
        });
    });
    it.each([false, true])("confirms Shutdown after the real guarded reissue and separately renders a failed retry=%s", async retryFails => {
        let clock = 0;
        await withHttp(async c => {
            const original = { id: "ios-broker", backend: "ios-simulator", simulatorName: `ccc-${c.ownerId}-broker`,
                udid: "created-udid", status: "running", extra: { retained: true } };
            c.write([original]); let shutdowns = 0;
            const mutationLock = join(backendRoot(c.ownerId, "ios"), "devices.mutation.lock");
            c.setNative(command => {
                if (command.args?.[1] === "shutdown") {
                    shutdowns++; clock += 10;
                    if (shutdowns === 2) {
                        // Others may write the records while the command runs.
                        expect(existsSync(mutationLock)).toBe(false);
                        expect(c.records()).toEqual([original]);
                    }
                    return { ...command, status: shutdowns === 2 && retryFails ? 7 : 0,
                        stdout: shutdowns === 1 ? "first shutdown receipt" : "retry shutdown receipt", stderr: "" };
                }
                if (shutdowns) clock += 5;
                return { ...command, status: 0, stderr: "", stdout: JSON.stringify({ devices: { runtime: [
                    { name: original.simulatorName, udid: original.udid, state: shutdowns >= 2 ? "Shutdown" : "Booted" },
                ] } }) };
            });
            const response = await c.invoke({ command: "device_stop", deviceId: original.id });
            expect(response).toMatchObject({ status: 200, payload: { result: {
                device: { status: "stopped", extra: { retained: true } }, shutdown: { ok: true, commandAttempts: 2, lastState: "Shutdown" },
                execution: { command: { status: 0, stdout: "first shutdown receipt" } },
                retryExecution: { status: retryFails ? 7 : 0, stdout: "retry shutdown receipt" },
            } } });
            const result = response.payload.result as Record<string, unknown>;
            expect(result.retryExecution).not.toHaveProperty("receipt");
            expect(result.retryExecution).not.toHaveProperty("command");
            expect(shutdowns).toBe(2);
            const { updatedAt } = result.device as { updatedAt: string };
            expect(typeof updatedAt).toBe("string");
            expect(new Date(updatedAt).toISOString()).toBe(updatedAt);
            expect(c.records()).toEqual([{ ...original, status: "stopped", updatedAt }]);
            const commands = c.calls.filter(call => call.command.args?.[1] === "shutdown");
            expect(commands.map(call => call.command.args)).toEqual([
                ["simctl", "shutdown", original.udid], ["simctl", "shutdown", original.udid],
            ]);
            expect(commands[0].timeoutMs).toBe(60000);
            expect(commands[1].timeoutMs).toBeLessThan(commands[0].timeoutMs);
            expect(commands[1].timeoutMs).toBeGreaterThan(0);
            expect(commands.every(call => call.outputLimit === 32768)).toBe(true);
            expect(existsSync(mutationLock)).toBe(false);
        }, { now: () => clock });
    });
    it.each([false, true])("caps actual native shutdowns at two while Booted persists and retryFails=%s", async retryFails => {
        let clock = 0;
        await withHttp(async c => {
            const original = { id: "ios-broker", backend: "ios-simulator", simulatorName: `ccc-${c.ownerId}-broker`, udid: "created-udid", status: "running" };
            c.write([original]); let shutdowns = 0;
            c.setNative(command => {
                if (command.args?.[1] === "shutdown") { shutdowns++; clock += 20; }
                else if (shutdowns) clock += 30;
                return { ...command, status: command.args?.[1] === "shutdown" && shutdowns === 2 && retryFails ? 7 : 0,
                    stderr: "", stdout: command.args?.[1] === "list" ? JSON.stringify({ devices: { runtime: [
                        { name: original.simulatorName, udid: original.udid, state: "Booted" },
                    ] } }) : "" };
            });
            expect(await c.invoke({ command: "device_stop", deviceId: original.id })).toMatchObject({ status: 502, payload: {
                error: "ios-simulator-shutdown-not-confirmed", result: { recoveryRequired: true,
                    shutdown: { ok: false, reason: "timed-out", commandAttempts: 2, lastState: "Booted" },
                    execution: { command: { status: 0 } }, retryExecution: { status: retryFails ? 7 : 0 },
                },
            } });
            expect(shutdowns).toBe(2); expect(c.records()).toEqual([original]);
            const native = c.calls.filter(call => call.command.args?.[1] === "shutdown");
            expect(native[0].timeoutMs).toBe(100);
            expect(native[1].timeoutMs).toBeLessThan(100);
        }, { commandTimeoutMs: 100, now: () => clock });
    });
    it.each(["changed", "missing"])("refuses the second native command when the real full-record guard finds the record %s", async replacement => {
        await withHttp(async c => {
            const original = { id: "ios-broker", backend: "ios-simulator", simulatorName: `ccc-${c.ownerId}-broker`,
                udid: "created-udid", status: "running", extra: { generation: 1 } };
            const successor = { ...original, extra: { generation: 2 } };
            c.write([original]); let shutdowns = 0;
            c.setNative(command => {
                if (command.args?.[1] === "shutdown") shutdowns++;
                if (command.args?.[1] === "list" && shutdowns > 0) c.write(replacement === "missing" ? [] : [successor]);
                return { ...command, status: 0, stderr: "", stdout: command.args?.[1] === "list" ? JSON.stringify({ devices: { runtime: [
                    { name: original.simulatorName, udid: original.udid, state: "Booted" },
                ] } }) : "" };
            });
            const response = await c.invoke({ command: "device_stop", deviceId: original.id });
            expect(response).toMatchObject({ status: 409, payload: { error: "owner-device-state-conflict", result: {
                execution: { command: { status: 0 } }, shutdown: { ok: false, commandAttempts: 1, lastState: "Booted" },
            } } });
            expect(response.payload.result).not.toHaveProperty("retryExecution");
            expect(shutdowns).toBe(1); expect(c.records()).toEqual(replacement === "missing" ? [] : [successor]);
        });
    });
    it("observes Shutting Down through the default adapter without dispatching a reissue", async () => {
        await withHttp(async c => {
            const original = { id: "ios-broker", backend: "ios-simulator", simulatorName: `ccc-${c.ownerId}-broker`, udid: "created-udid", status: "running" };
            c.write([original]); let shutdowns = 0, observations = 0;
            c.setNative(command => {
                if (command.args?.[1] === "shutdown") shutdowns++;
                if (command.args?.[1] === "list" && shutdowns) observations++;
                return { ...command, status: 0, stderr: "", stdout: command.args?.[1] === "list" ? JSON.stringify({ devices: { runtime: [
                    { name: original.simulatorName, udid: original.udid, state: observations > 1 ? "Shutdown" : "Shutting Down" },
                ] } }) : "" };
            });
            const response = await c.invoke({ command: "device_stop", deviceId: original.id });
            expect(response).toMatchObject({ status: 200, payload: { result: {
                shutdown: { ok: true, attempts: 2, commandAttempts: 1, lastState: "Shutdown" }, device: { status: "stopped" },
            } } });
            expect(response.payload.result).not.toHaveProperty("retryExecution");
            expect(shutdowns).toBe(1); expect(observations).toBe(2);
        });
    });
    it("checks the remaining allowance inside the acquired owner lock before dispatching the second command", async () => {
        let armed = false, mutationLock = "", clock = 0;
        await withHttp(async c => {
            const original = { id: "ios-broker", backend: "ios-simulator", simulatorName: `ccc-${c.ownerId}-broker`, udid: "created-udid", status: "running" };
            c.write([original]); let shutdowns = 0;
            mutationLock = join(backendRoot(c.ownerId, "ios"), "devices.mutation.lock");
            c.setNative(command => {
                if (command.args?.[1] === "shutdown") shutdowns++;
                if (command.args?.[1] === "list" && shutdowns) armed = true;
                return { ...command, status: 0, stderr: "", stdout: command.args?.[1] === "list" ? JSON.stringify({ devices: { runtime: [
                    { name: original.simulatorName, udid: original.udid, state: "Booted" },
                ] } }) : "" };
            });
            const response = await c.invoke({ command: "device_stop", deviceId: original.id });
            expect(response).toMatchObject({ status: 502, payload: { error: "ios-simulator-shutdown-not-confirmed", result: {
                shutdown: { ok: false, reason: "timed-out", commandAttempts: 1, lastState: "Booted" }, execution: { command: { status: 0 } },
            } } });
            expect(response.payload.result).not.toHaveProperty("retryExecution");
            expect(shutdowns).toBe(1); expect(c.records()).toEqual([original]);
            expect(existsSync(mutationLock)).toBe(false);
        }, { commandTimeoutMs: 100, now: () => { if (armed && existsSync(mutationLock)) clock = 100; return clock; } });
    });
    it("uses the remaining shutdown allowance while waiting for the real owner inventory mutation lock", async () => {
        let clock = 0, contended = false;
        await withHttp(async c => {
            const original = { id: "ios-broker", backend: "ios-simulator", simulatorName: `ccc-${c.ownerId}-broker`, udid: "created-udid", status: "running" };
            c.write([original]); let shutdowns = 0;
            const mutationLock = join(backendRoot(c.ownerId, "ios"), "devices.mutation.lock");
            const holder = await armInventoryLock(mutationLock, join(c.home, "request-inventory-lock"));
            c.setNative(command => {
                if (command.args?.[1] === "shutdown") shutdowns++;
                if (command.args?.[1] === "list" && shutdowns > 0) { holder.acquire(); contended = true; }
                return { ...command, status: 0, stderr: "", stdout: command.args?.[1] === "list" ? JSON.stringify({ devices: { runtime: [
                    { name: original.simulatorName, udid: original.udid, state: "Booted" },
                ] } }) : "" };
            });
            try {
                const response = await c.invoke({ command: "device_stop", deviceId: original.id });
                expect(response).toMatchObject({ status: 502, payload: { error: "ios-simulator-shutdown-not-confirmed", result: {
                    execution: { command: { status: 0 } }, shutdown: { ok: false, reason: "timed-out", commandAttempts: 1, lastState: "Booted" },
                } } });
                expect(response.payload.result).not.toHaveProperty("retryExecution");
                expect(existsSync(mutationLock)).toBe(true);
                expect(shutdowns).toBe(1); expect(c.records()).toEqual([original]);
            } finally { contended = false; await holder.close(); }
        }, { commandTimeoutMs: 100, now: () => { if (contended) clock += 10; return clock; } });
    });
});
