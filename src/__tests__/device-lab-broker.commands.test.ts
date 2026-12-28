// These lifecycle suites simulate VM effects; host capacity must be simulated too.
// Dedicated capacity tests exercise refusal boundaries.
vi.mock("os", async (importOriginal) => ({
    ...await importOriginal<typeof import("os")>(),
    totalmem: () => 64 * 1024 ** 3,
    freemem: () => 48 * 1024 ** 3,
}));
const vmBirthEntropy = vi.hoisted(() => ({ uuid: null as string | null }));
vi.mock("crypto", async original => {
    const actual = await original<typeof import("crypto")>();
    return { ...actual, randomUUID: () => vmBirthEntropy.uuid ?? actual.randomUUID() };
});
import { knownHostsOption } from "./helpers/ssh-options.js";
import { brokerEmulatorInventory } from "./helpers/android-process-inventory.js";
import { AsyncLocalStorage } from "node:async_hooks";
import * as fixtureFs from "fs";
import { directorySymlink } from "./helpers/file-symlink-fixture.js";
import { deviceLabTestHomeEnvironment, isolateDeviceLabTestEnvironment } from "./helpers/device-lab-test-environment.js";
import { isolatedDeviceLabPackage } from "./helpers/isolated-device-lab-package.js";
import { fakeAndroidLauncherPreloadSource, fakeAndroidProviderScript } from "./helpers/fake-android-provider-script.js";
import { createFakeIosMcpContext, cleanupFakeIosMcpContext } from "./helpers/fake-ios-mcp-fixture.js";
import { createFakeMacosMcpContext, cleanupFakeMacosMcpContext } from "./helpers/fake-macos-mcp-fixture.js";
import { heldLauncher } from "./helpers/held-launcher.js";
import { installNodeProviderFixtureRouting, macProcessListFixture, nodeProviderFixturePreloadSource } from "./helpers/node-provider-fixture.js";
import { spawn } from "child_process";
import { createHash, createHmac } from "crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "fs";
import { createServer, request } from "http";
import { hostname, tmpdir, uptime } from "os";
import { delimiter, dirname, join, resolve } from "path";
import { runInNewContext } from "vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noteCreation } from "@ccc/device-lab/providers/adapters/state/unfinished-creations.mjs";
import { createDeviceBrokerServer as createRawDeviceBrokerServer, DEVICE_BROKER_HYPER_V_LIFECYCLE_TIMEOUT_MS, ensureHyperVHostNetworkForSetup, hiddenChildProcessOptions, hiddenProviderCommandEnv, providerCommandSpawn, redactProviderCommandInput, registerDeviceBrokerOwner, waitForBrokerWindowsMinimizeConfirmation, windowsHiddenChildProcessPreloadScript, windowsHiddenVbsLauncherInvocation, windowsHiddenVbsLauncherScript, windowsProcessTreeOutcome, windowsSandboxMinimizeWatchdogArgs, windowsSandboxSessionIdsFromBrokerListOutput, windowsSandboxWindowHandleSnapshotArgs, windowsSandboxWindowHandlesFromOutput } from "@ccc/device-lab/device-lab-broker.js";
import { deviceLabOwnerId, deviceLabProjectMountPath } from "@ccc/device-lab/device-lab-owner.js";
import { readDeviceRuntimeProcessIdentity, signalDeviceRuntimeProcess } from "@ccc/device-lab/device-lab-process-identity.js";
import { withSharedMutationLockAsync } from "@ccc/device-lab/device-lab-shared-state.js";
import { releaseHyperVNetworkAllocationAndCleanupOutcome } from "@ccc/device-lab/device-lab/broker/hyper-v/network.js";
import { renderHyperVCreateStart } from "@ccc/device-lab/device-lab/broker/hyper-v/lifecycle-outcomes.js";
import { rememberHyperVConsoleFrame, forgetHyperVConsoleFrame, hyperVConsoleFrameKey } from "@ccc/device-lab/device-lab/broker/hyper-v/console.js";
import { hyperVVmName } from "@ccc/device-lab/host-control/hyper-v/index.js";
import * as macosLifecycleApplication from "@ccc/device-lab/device-lab/application/lifecycle/macos-vm-lifecycle.js";
import * as hyperVLifecycleAdapter from "@ccc/device-lab/device-lab/broker/hyper-v/lifecycle-adapter.js";
import type { HyperVWindowsExecutor } from "@ccc/hyper-v/index.js";
import { HYPER_V_WINDOWS_POWERSHELL_MEMORY_BOOTSTRAP } from "@ccc/hyper-v/low-level/powershell-transport.js";
import { backendRoot, cleanupOwner, close, listen, ownerRoot, ownerRpcEndpoint, ownerRpcHeaders, writeBrokerDevices } from "./helpers/host-broker-test-fixture.js";
import {
    configureTypedHyperVNetworkOperations,
    withTypedHyperVNetworkOperations,
} from "./helpers/hyper-v-network-operation-simulator.js";

// A pass-through, so a test can stand in one network release failure the host would report.
// Create compensation keeps the shared fabric, so a rollback never reaches an elevated cleanup
// that could fail on its own here.
vi.mock("@ccc/device-lab/device-lab/broker/hyper-v/network.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@ccc/device-lab/device-lab/broker/hyper-v/network.js")>();
    return {
        ...actual,
        releaseHyperVNetworkAllocationAndCleanupOutcome: vi.fn(actual.releaseHyperVNetworkAllocationAndCleanupOutcome),
    };
});

type FixtureBrokerOptions = NonNullable<Parameters<typeof createRawDeviceBrokerServer>[0]>;
type FixtureCommandRunner = NonNullable<FixtureBrokerOptions["commandRunner"]>;

async function holdDeviceOperationInChild(cwd: string, stateKey: string, deviceId: string) {
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
const { withOwnerDeviceOperation, ownerDeviceOperationLockFile } = await import(process.argv[1]);
let release;
const released = new Promise(resolve => { release = resolve; });
process.once('message', release);
process.once('disconnect', release);
const deadline = setTimeout(() => { process.exitCode = 1; release(); }, 20000);
try {
    await withOwnerDeviceOperation(process.argv[2], process.argv[3], async () => {
        process.send({ lock: ownerDeviceOperationLockFile(process.argv[2], process.argv[3]) });
        await released;
    });
} finally { clearTimeout(deadline); process.disconnect(); }
`, import.meta.resolve("@ccc/device-lab/providers/state/device-store.mjs"), stateKey, deviceId], {
        cwd, env: process.env, windowsHide: true, stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    let stderr = "", lock: string | undefined, spawnError: Error | undefined;
    child.stderr!.on("data", chunk => { stderr += chunk; });
    child.once("message", message => { lock = (message as { lock: string }).lock; });
    child.once("error", error => { spawnError = error; });
    const exited = new Promise<void>((resolveExit, reject) => {
        child.once("close", code => code === 0 ? resolveExit() : reject(spawnError || new Error(`operation holder exited ${code}: ${stderr}`)));
    });
    // Startup and cleanup share this original child handle; failures cannot orphan its lock.
    void exited.catch(() => undefined);
    const release = async () => {
        if (child.connected) child.send("release");
        await exited;
    };
    try {
        await vi.waitFor(() => {
            if (spawnError || child.exitCode !== null) throw spawnError || new Error(`operation holder exited before readiness: ${stderr}`);
            expect(lock).toBeTypeOf("string");
        }, { timeout: 10000 });
        return { lock: lock!, pid: child.pid!, release };
    } catch (error) {
        await release().catch(() => undefined);
        throw error;
    }
}

/** A backend gets a relative path of the project as a whole one of this computer. */
const onHost = (cwd: string, args: Record<string, unknown>) => Object.fromEntries(Object.entries(args).map(([name, value]) =>
    [name, ["localPath", "path"].includes(name) && typeof value === "string" ? resolve(cwd, value) : value]));
const stagedRecording = expect.stringMatching(/pull-\w+[\\/]recording\.mp4$/);

function createDeviceBrokerServer(options: FixtureBrokerOptions) {
    const networkRunner = options.commandRunner && withTypedHyperVNetworkOperations(options.commandRunner, {
        stateFile: join(process.env.HOME!, ".ccc", "device-broker-private", "network", "hyper-v.json"),
    });
    const preludeRunner = options.commandRunner && ((command: Parameters<NonNullable<typeof options.commandRunner>>[0], runnerOptions: Parameters<NonNullable<typeof options.commandRunner>>[1]) => {
        // adb leaves a file behind whenever a copy succeeds.
        if (command.provider === "adb" && command.args?.includes("pull")) {
            const result = networkRunner!(command, runnerOptions), target = command.args.at(-1)!;
            if (result.status === 0 && !existsSync(target)) writeFileSync(target, "whole video");
            return result;
        }
        if (command.provider !== "hyper-v") return networkRunner!(command, runnerOptions);
        const script = providerScript(command);
        const value = (name: string) => script.match(new RegExp(`\\$${name} = '((?:''|[^'])*)'`))?.[1]?.replaceAll("''", "'") || "";
        if (script.includes("CCC_HYPER_V_STAGE:hyper-v-create-compensation-failed")) {
            const target = value("Target");
            if (existsSync(target)) {
                if (lstatSync(target).isDirectory()) rmdirSync(target);
                else unlinkSync(target);
            }
            return { ...command, status: 0, stdout: '{"ok":true}', stderr: "" };
        }
        if (script.includes("$DeviceRootExisted = [bool](Test-Path -LiteralPath $DeviceRoot)")) {
            const deviceRoot = value("DeviceRoot");
            const diskDirectory = dirname(value("DiskPath"));
            const deviceRootExisted = existsSync(deviceRoot);
            const diskDirectoryExisted = existsSync(diskDirectory);
            mkdirSync(diskDirectory, { recursive: true });
            return { ...command, status: 0, stdout: JSON.stringify({ ok: true, deviceRoot, diskDirectory, deviceRootExisted, diskDirectoryExisted }), stderr: "" };
        }
        if (script.includes("$Vhd = Get-VHD -Path $VhdPath") && script.includes("virtualSizeBytes = [long]$Vhd.Size")) {
            const path = value("VhdPath");
            const base = script.includes("kind = 'base'");
            const manifestPath = join(dirname(path), "manifest.json");
            const manifest = base && existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) as { virtualSizeBytes?: number } : null;
            const expectedSize = script.match(/\[long\]\$Vhd.Size -ne \[long\](\d+)/)?.[1];
            return { ...command, status: 0, stdout: JSON.stringify({ ok: true, kind: base ? "base" : "clone", virtualSizeBytes: manifest?.virtualSizeBytes ?? Number(expectedSize || 64 * 1024 * 1024 * 1024) }), stderr: "" };
        }
        return networkRunner!(command, runnerOptions);
    });
    return createRawDeviceBrokerServer({
        ...options,
        ...(preludeRunner ? { commandRunner: preludeRunner } : {}),
    });
}

// The typed Windows library never puts its operation script on the command line. The fixed
// bootstrap reads one Base64 ASCII blob from stdin and runs the { script, input } envelope it
// decodes (doc/hyper-v-windows/REQ__internal-library-contract.md, "The fixed bootstrap MUST pass
// its UTF-8 JSON envelope as Base64 ASCII"). This fixture stands in for the PowerShell host, so it
// has to unwrap that envelope the same way.
function memoryBootstrapEnvelope(
    command: { args?: string[]; input?: string },
): { script: string; input: string } | null {
    if (command.args?.at(-1) !== HYPER_V_WINDOWS_POWERSHELL_MEMORY_BOOTSTRAP || !command.input) return null;
    const decoded = JSON.parse(Buffer.from(command.input, "base64").toString("utf8")) as {
        script?: unknown;
        input?: unknown;
    };
    if (typeof decoded.script !== "string" || typeof decoded.input !== "string") return null;
    return { script: decoded.script, input: decoded.input };
}

// The operation request the library asked for, or null when this command is not a library call.
function nativeLibraryRequest(
    command: { args?: string[]; input?: string },
): { operation: string; selector?: { kind: string; id?: string; name?: string }; action?: string; command?: string; localPath?: string; remotePath?: string; expectedName?: string; expectedNotes?: string; path?: string; mode?: string; force?: boolean; paths?: string[]; snapshotName?: string; guard?: { expectedName: string; expectedNotes: string } } | null {
    const envelope = memoryBootstrapEnvelope(command);
    if (envelope) {
        return envelope.script.includes("Write-HyperVWindowsSuccess")
            ? JSON.parse(envelope.input) as { operation: string; selector?: { kind: string } }
            : null;
    }
    return providerScript(command).includes("Write-HyperVWindowsSuccess") && command.input
        ? JSON.parse(command.input) as { operation: string; selector?: { kind: string } }
        : null;
}

function providerScript(command: { args?: string[]; input?: string }): string {
    const args = command.args;
    if (!args) throw new Error("missing provider command arguments");
    const memoryEnvelope = memoryBootstrapEnvelope({ args, input: command.input });
    if (memoryEnvelope) return memoryEnvelope.script;
    if (args.at(-1) === "-" && typeof command.input === "string") return command.input;
    const fileIndex = args.indexOf("-File");
    if (fileIndex >= 0) {
        const file = args[fileIndex + 1];
        return file ? readFileSync(file, "utf8") : "";
    }
    const decoded = Buffer.from(args.at(-1) || "", "base64").toString("utf16le");
    if (decoded.includes("$E=[Console]::In.ReadToEnd().Trim()")) {
        if (!command.input) throw new Error("missing streamed PowerShell program");
        return Buffer.from(command.input, "base64").toString("utf8");
    }
    return decoded;
}

function nativeEnvelope(operation: string, items: unknown[]): string {
    return JSON.stringify({ schemaVersion: 1, operation, ok: true, items });
}

function hyperVNetworkObservation(command: { args: string[]; input?: string }) {
    const script = providerScript(command);
    const value = (name: string) => script.match(new RegExp(`\\$${name} = '((?:''|[^'])*)'`))?.[1]?.replaceAll("''", "'") || "";
    return {
        ok: true,
        switchName: value("SwitchName"),
        switchId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        natName: value("NatName"),
        natInstanceId: "ccc-nat-instance-1",
        prefix: value("Prefix"),
        gateway: value("Gateway"),
        interfaceIndex: 42,
        createdSwitch: true,
        createdNat: true,
    };
}

// A failed creation has no successful public response. Its already-issued private record
// is fixture evidence of the admission ID, so assertions still follow the actual birth.
function issuedHyperVFixtureDeviceId(ownerId: string, backend: string, previous: ReadonlySet<string> = new Set()): string | undefined {
    const root = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, backend);
    if (!existsSync(root)) return undefined;
    const candidates = readdirSync(root).filter(id => !previous.has(id) && existsSync(join(root, id, "incarnation.json")));
    if (!candidates.length) return undefined;
    expect(candidates).toHaveLength(1);
    const record = JSON.parse(readFileSync(join(root, candidates[0], "incarnation.json"), "utf8"));
    expect(record).toMatchObject({ ownerId, backend, deviceId: candidates[0] });
    return record.deviceId as string;
}

function isHyperVNetworkCleanupScript(script: string): boolean {
    return script.includes("$RemoveNat =") && script.includes("Remove-NetNat -InputObject");
}

const macosSshOptions = (ownerId: string, deviceId: string) => ["-F", "none", "-o", "IdentityAgent=none", "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no",
    "-o", knownHostsOption(join(backendRoot(ownerId, "macos"), deviceId, "known_hosts")), "-o", `HostKeyAlias=${deviceId}`, "--"];

/** CCC asks Tart where a Mac is before it connects. */
function writeFakeTartAddress(binDir: string, address: string) {
    const tart = join(binDir, "tart");
    writeFileSync(tart, `#!${process.execPath}\nif (process.argv[2] !== "ip") process.exit(1);\nconsole.log(${JSON.stringify(address)});\n`);
    chmodSync(tart, 0o755);
}

describe("device-lab host broker lifecycle commands", () => {
    it.each([
        { label: "definition-only", create: {} },
        { label: "image-backed", create: { image: "ccc-macos-base" } },
    ])("refuses an admitted macOS workspace collision before $label creation planning or effects", async ({ label, create }) => {
        const cwd = `/project/broker-macos-${label}-workspace-collision`, ownerId = deviceLabOwnerId(cwd);
        const uuid = "13579bdf-2468-4ace-8bdf-13579bdf2468", deviceId = `macos-${uuid}`;
        const root = writeBrokerDevices(ownerId, "macos", []), stateFile = join(root, "devices.json");
        const workspace = join(root, deviceId), artifact = join(workspace, "tools", "existing-resource.bin");
        mkdirSync(dirname(artifact), { recursive: true, mode: 0o700 });
        writeFileSync(artifact, Buffer.from("existing Mac 한글 resource\0opaque bytes"), { mode: 0o600 });
        const stateBytes = readFileSync(stateFile), artifactBytes = readFileSync(artifact);
        const stateIdentity = statSync(stateFile, { bigint: true }), workspaceIdentity = statSync(workspace, { bigint: true });
        const planning = vi.spyOn(macosLifecycleApplication, "planBrokerMacosCreateCommand");
        const commandRunner = vi.fn(command => ({ ...command, status: 0, stdout: "ok", stderr: "" }));
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0,
            providerPaths: { tart: "/fake/tart" }, commandRunner });
        const baseUrl = await listen(server);
        try {
            vmBirthEntropy.uuid = uuid;
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST", headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({ method: "broker.command.invoke", params: {
                    backend: "macos-vm", command: "device_create", name: "Same 한글 Mac", provider: "tart", force: true, ...create,
                } }),
            });
            const body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(409);
            expect(body).toMatchObject({ ok: false, error: "owner-device-already-exists", ownerId, backend: "macos-vm", deviceId });
            expect(body).not.toHaveProperty("plan");
            expect(planning).not.toHaveBeenCalled();
            expect(commandRunner).not.toHaveBeenCalled();
            expect(readFileSync(stateFile)).toEqual(stateBytes);
            expect(JSON.parse(readFileSync(stateFile, "utf8")).devices).toEqual([]);
            expect(readFileSync(artifact)).toEqual(artifactBytes);
            expect(readdirSync(workspace)).toEqual(["tools"]);
            expect(statSync(stateFile, { bigint: true })).toMatchObject({ ino: stateIdentity.ino, mtimeNs: stateIdentity.mtimeNs });
            expect(statSync(workspace, { bigint: true })).toMatchObject({ ino: workspaceIdentity.ino, mtimeNs: workspaceIdentity.mtimeNs });
        } finally { vmBirthEntropy.uuid = null; await close(server); planning.mockRestore(); cleanupOwner(ownerId); }
    });

    it.each(["windows-vm", "linux-vm"])("leaves missing %s targets effect-free without an accepted operation journal", async backend => {
        const cwd = `/project/broker-${backend}-missing-identity`;
        const ownerId = deviceLabOwnerId(cwd), deviceId = "deleted-legacy-id", incarnationId = "a".repeat(32);
        const stateRoot = writeBrokerDevices(ownerId, backend, []), stateFile = join(stateRoot, "devices.json");
        const privateRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, backend, deviceId);
        mkdirSync(privateRoot, { recursive: true, mode: 0o700 });
        const privateRecord = join(privateRoot, "incarnation.json"), artifact = join(privateRoot, "captured-resource.txt");
        writeFileSync(privateRecord, JSON.stringify({ version: 1, ownerId, backend, deviceId, incarnationId, createdAt: "2026-10-14T00:00:00.000Z" }), { mode: 0o600 });
        writeFileSync(artifact, "unaccepted-private-residue", { mode: 0o600 });
        const protectedFiles = [stateFile, privateRecord, artifact], original = protectedFiles.map(file => readFileSync(file));
        const commandRunner = vi.fn();
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, platform: "win32", providerPaths: { "powershell.exe": "/fake/powershell.exe" }, commandRunner });
        const baseUrl = await listen(server);
        const invoke = (method: string, params: Record<string, unknown>) => fetch(ownerRpcEndpoint(baseUrl, ownerId), {
            method: "POST", headers: ownerRpcHeaders(ownerId), body: JSON.stringify({ method, params: { backend, deviceId, ...params } }),
        });
        try {
            for (const command of ["device_start", "device_stop", "device_reboot", "device_status"]) {
                const response = await invoke("broker.command.invoke", { command });
                expect(response.status, JSON.stringify(await response.clone().json())).toBe(404);
            }
            for (const params of [{ tool: "device_exec", command: "echo guest" }, { tool: "device_click", x: 1, y: 1 }, { tool: "device_snapshot_list" }]) {
                const response = await invoke("broker.device.tool.invoke", params);
                expect(response.status, JSON.stringify(await response.clone().json())).toBe(404);
            }
            const deleted = await invoke("broker.command.invoke", { command: "device_delete" });
            expect(deleted.status).toBe(200);
            expect(await deleted.json()).toMatchObject({ result: { idempotent: true, alreadyMissing: true, invoked: false } });
            expect(commandRunner).not.toHaveBeenCalled();
            protectedFiles.forEach((file, index) => expect(readFileSync(file)).toEqual(original[index]));
        } finally { await close(server); cleanupOwner(ownerId); }
    });

    it.skipIf(process.platform === "win32")("uploads no file that a link in the project leads out to", async () => {
        const hostProjectPath = mkdtempSync(join(tmpdir(), "ccc-broker-project-")), outside = mkdtempSync(join(tmpdir(), "ccc-broker-outside-"));
        const ownerId = deviceLabOwnerId(hostProjectPath);
        writeFileSync(join(outside, "secret"), "secret");
        writeFileSync(join(hostProjectPath, "App.exe"), "app");
        symlinkSync(join(outside, "secret"), join(hostProjectPath, "file"));
        symlinkSync(outside, join(hostProjectPath, "folder"));
        symlinkSync(join(outside, "not-there"), join(hostProjectPath, "nowhere"));
        symlinkSync("App.exe", join(hostProjectPath, "inside"));
        writeBrokerDevices(ownerId, "windows", [{ id: "sandbox", name: "Sandbox", backend: "windows-sandbox", ownerId, status: "running" }]);
        const deviceToolRunner = vi.fn(async () => ({ status: 200, payload: { ok: true } }));
        const server = createDeviceBrokerServer({ cwd: hostProjectPath, host: "127.0.0.1", port: 0, deviceToolRunner: deviceToolRunner as any });
        const baseUrl = await listen(server);
        const upload = (localPath: string) => fetch(ownerRpcEndpoint(baseUrl, ownerId), { method: "POST", headers: ownerRpcHeaders(ownerId),
            body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool: "device_upload", backend: "windows-sandbox", deviceId: "sandbox", localPath, remotePath: "C:\\ccc\\uploads\\file" } }) });
        try {
            for (const path of ["file", "folder/secret", "nowhere", "folder/new/file"]) {
                const refused = await upload(path);
                expect(refused.status, path).toBe(400);
                expect(await refused.json()).toMatchObject({ error: "device-tool-path-outside-project-mount" });
            }
            expect(deviceToolRunner).not.toHaveBeenCalled();
            for (const path of ["App.exe", "inside", "new/file"]) expect((await upload(path)).status, path).toBe(200);
        } finally { await close(server); cleanupOwner(ownerId); for (const path of [hostProjectPath, outside]) rmSync(path, { recursive: true, force: true }); }
    });

    it("refuses a new sandbox whose id leads to files of CCC or of another sandbox, and changes nothing", async () => {
        const cwd = "/project/broker-new-sandbox-ids", ownerId = deviceLabOwnerId(cwd);
        const stateRoot = writeBrokerDevices(ownerId, "windows", [{ id: "Work", name: "Work", backend: "windows-sandbox", ownerId, status: "stopped" }]);
        const stateFile = join(stateRoot, "devices.json"), before = readFileSync(stateFile, "utf8"), files = readdirSync(stateRoot);
        const commandRunner = vi.fn();
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, platform: "win32", providerPaths: { "powershell.exe": "/fake/powershell.exe", "WindowsSandbox.exe": "/fake/WindowsSandbox.exe" }, commandRunner });
        const baseUrl = await listen(server);
        const create = async (deviceId: string) => {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), { method: "POST", headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({ method: "broker.command.invoke", params: { backend: "windows-sandbox", command: "device_create", deviceId, name: "new" } }) });
            return { status: response.status, body: await response.json() };
        };
        try {
            for (const id of ["operations", "devices.json", "a:b"]) {
                expect(await create(id), id).toMatchObject({ status: 400, body: { ok: false, error: "invalid-device-id", detail: expect.stringContaining("Choose another one") } });
            }
            expect(await create("work")).toMatchObject({ status: 409, body: { ok: false } });
            expect(readFileSync(stateFile, "utf8")).toBe(before);
            expect(readdirSync(stateRoot).filter(name => name !== "operations")).toEqual(files);
            expect(commandRunner).not.toHaveBeenCalled();
        } finally { await close(server); cleanupOwner(ownerId); }
    });

    it.each(["record", "private-root", "network-allocation"] as const)("refuses generated Hyper-V identity collisions with %s before recovery or image preparation", async residue => {
        const cwd = `/project/broker-generated-${residue}-collision`;
        const ownerId = deviceLabOwnerId(cwd), uuid = "11111111-2222-4333-8444-555555555555";
        const deviceId = `windows-vm-${uuid}`, incarnationId = "a".repeat(32);
        const stateRoot = writeBrokerDevices(ownerId, "windows-vm", residue === "record" ? [{
            id: deviceId, name: "Same 한글 VM", backend: "windows-vm", ownerId, incarnationId, status: "stopped",
        }] : []);
        const protectedFiles = [join(stateRoot, "devices.json")];
        if (residue === "private-root") {
            const root = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "windows-vm", deviceId);
            mkdirSync(root, { recursive: true });
            const record = join(root, "incarnation.json"), artifact = join(root, "existing-owned-artifact.txt");
            writeFileSync(record, JSON.stringify({ version: 1, ownerId, backend: "windows-vm", deviceId, incarnationId, createdAt: "2026-10-14T00:00:00.000Z" }), { mode: 0o600 });
            writeFileSync(artifact, "original-private-resource", { mode: 0o600 });
            protectedFiles.push(record, artifact);
        }
        if (residue === "network-allocation") {
            const file = join(process.env.HOME!, ".ccc", "device-broker-private", "network", "hyper-v.json");
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(file, JSON.stringify({ version: 1, switchName: "CCC Device Lab",
                switchId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", marker: "ccc-device-lab:hyper-v-network:v1",
                natName: "CCCDeviceLab", natInstanceId: "ccc-nat-instance-1", prefix: "172.29.0.0/24", gateway: "172.29.0.1",
                outboundPolicy: "nat", managedSwitch: true, managedGateway: true, managedNat: true,
                allocations: [{ ownerId, deviceId, incarnationId, address: "172.29.0.20", macAddress: "02:11:22:33:44:55", allocatedAt: "original" }],
            }));
            protectedFiles.push(file);
        }
        const original = protectedFiles.map(file => readFileSync(file));
        const commandRunner = vi.fn();
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, platform: "win32", commandRunner });
        const baseUrl = await listen(server);
        try {
            vmBirthEntropy.uuid = uuid;
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST", headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({ method: "broker.command.invoke", params: {
                    backend: "windows-vm", command: "device_create", name: "Same 한글 VM", profile: "windows-11", force: true,
                } }),
            });
            const body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(409);
            expect(body.ok).toBe(false);
            expect(body.deviceId).toBe(deviceId);
            expect(commandRunner).not.toHaveBeenCalled();
            protectedFiles.forEach((file, index) => expect(readFileSync(file)).toEqual(original[index]));
            expect(existsSync(join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "images", "hyper-v"))).toBe(false);
        } finally { vmBirthEntropy.uuid = null; await close(server); cleanupOwner(ownerId); }
    });

    it.each(["windows-vm", "linux-vm", "macos-vm"])("rejects caller-selected %s creation IDs and force before provider or owner effects", async backend => {
        const cwd = `/project/broker-${backend}-chosen-id-test`;
        const ownerId = deviceLabOwnerId(cwd), stateKey = backend === "macos-vm" ? "macos" : backend;
        const root = writeBrokerDevices(ownerId, stateKey, [{ id: "legacy-vm", name: "Same 한글 VM", backend, ownerId, status: "stopped" }]);
        const stateFile = join(root, "devices.json"), original = readFileSync(stateFile);
        const commandRunner = vi.fn();
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, platform: "win32", commandRunner });
        const baseUrl = await listen(server);
        try {
            for (const method of ["broker.command.plan", "broker.command.invoke"]) {
                for (const deviceId of ["legacy-vm", "chosen-new-vm"]) {
                    const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                        method: "POST", headers: ownerRpcHeaders(ownerId),
                        body: JSON.stringify({ method, params: { backend, command: "device_create", deviceId, name: "Same 한글 VM", force: true } }),
                    });
                    const body = await response.json();
                    expect(response.status, JSON.stringify(body)).toBe(400);
                    expect(body).toMatchObject({ ok: false, error: "vm-create-device-id-not-supported" });
                }
            }
            expect(commandRunner).not.toHaveBeenCalled();
            expect(readFileSync(stateFile)).toEqual(original);
            expect(existsSync(join(root, "operations"))).toBe(false);
            expect(existsSync(join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, backend))).toBe(false);
        } finally { await close(server); cleanupOwner(ownerId); }
    });

    it("preserves allowlisted Hyper-V provisioning stages while redacting command input and output", () => {
        const diagnosticCodes = [
            "hyper-v-guest-provision-credential-command-failed",
            "hyper-v-guest-provision-input-validation-command-failed",
            "hyper-v-guest-provision-media-build-command-failed",
            "hyper-v-guest-provision-media-attach-command-failed",
            "hyper-v-linux-seed-user-keygen-command-failed",
            "hyper-v-linux-seed-host-keygen-command-failed",
            "hyper-v-linux-seed-known-hosts-command-failed",
            "hyper-v-linux-seed-media-build-command-failed",
            "hyper-v-linux-seed-media-attach-command-failed",
            "hyper-v-linux-ssh-keygen-arguments-invalid",
            "hyper-v-linux-ssh-keygen-start-failed",
            "hyper-v-provisioning-media-source-directory-failed",
            "hyper-v-provisioning-media-source-file-invalid",
            "hyper-v-provisioning-media-source-file-failed",
            "hyper-v-provisioning-media-source-cleanup-failed",
            "hyper-v-provisioning-media-add-tree-failed",
            "hyper-v-provisioning-media-filesystem-selection-failed",
            "hyper-v-provisioning-media-volume-name-invalid",
            "hyper-v-provisioning-media-volume-name-failed",
        ];
        for (const diagnosticCode of diagnosticCodes) {
            expect(redactProviderCommandInput({
                mode: "exec",
                provider: "hyper-v",
                status: 1,
                input: "guest-secret-input",
                stdout: `guest-secret-output ${diagnosticCode}`,
                stderr: `guest-secret-error ${diagnosticCode}`,
            }, true, "hyper-v-powershell-execution-failed")).toEqual(expect.objectContaining({
                status: 1,
                stdoutPresent: true,
                stderrPresent: true,
                inputConfigured: true,
                outputRedacted: true,
                diagnosticCode,
            }));
        }
    });

    it("uses the last stage marker when PowerShell only reports a generic execution failure", () => {
        expect(redactProviderCommandInput({
            mode: "exec",
            provider: "hyper-v",
            status: 1,
            stdout: [
                "CCC_HYPER_V_STAGE:hyper-v-linux-seed-vm-lookup-command-failed",
                "CCC_HYPER_V_STAGE:hyper-v-linux-seed-media-check-command-failed",
                "CCC_HYPER_V_STAGE:hyper-v-linux-seed-media-build-command-failed",
            ].join("\n"),
            stderr: "hyper-v-powershell-execution-failed",
        }, true, "hyper-v-linux-seed-command-failed")).toEqual(expect.objectContaining({
            diagnosticCode: "hyper-v-linux-seed-media-build-command-failed",
            stdoutPresent: true,
            stderrPresent: true,
        }));
    });

    it("preserves bounded Hyper-V image and VM creation stages across generic PowerShell failures", () => {
        for (const diagnosticCode of [
            "hyper-v-base-image-download-failed",
            "hyper-v-base-image-hash-failed",
            "hyper-v-base-image-hash-mismatch",
            "hyper-v-base-image-archive-check-failed",
            "hyper-v-base-image-extract-failed",
            "hyper-v-base-image-normalize-failed",
            "hyper-v-base-image-inspection-failed",
            "hyper-v-base-image-finalize-failed",
            "hyper-v-base-image-final-move-failed",
            "hyper-v-base-image-final-inspection-failed",
            "hyper-v-base-image-final-observation-failed",
            "hyper-v-vm-disk-create-failed",
            "hyper-v-vm-disk-inspection-failed",
            "hyper-v-vm-create-failed",
            "hyper-v-vm-configure-failed",
            "hyper-v-vm-preflight-failed",
        ]) {
            expect(redactProviderCommandInput({
                mode: "exec",
                provider: "hyper-v",
                status: 1,
                stdout: `earlier-stage\nCCC_HYPER_V_STAGE:${diagnosticCode}`,
                stderr: "hyper-v-powershell-execution-failed",
            }, true, "hyper-v-provider-command-failed")).toEqual(expect.objectContaining({
                diagnosticCode,
                stdoutPresent: true,
                stderrPresent: true,
            }));
        }
    });

    it("preserves the last internal media-build marker across a generic nested PowerShell failure", () => {
        expect(redactProviderCommandInput({
            mode: "exec",
            provider: "hyper-v",
            status: 1,
            stdout: [
                "CCC_HYPER_V_STAGE:hyper-v-guest-provision-media-build-command-failed",
                "CCC_HYPER_V_STAGE:hyper-v-provisioning-media-add-tree-failed",
                "CCC_HYPER_V_STAGE:hyper-v-provisioning-media-output-open-failed",
            ].join("\n"),
            stderr: "hyper-v-powershell-execution-failed",
        }, true, "hyper-v-guest-provision-command-failed")).toEqual(expect.objectContaining({
            diagnosticCode: "hyper-v-provisioning-media-output-open-failed",
            stdoutPresent: true,
            stderrPresent: true,
        }));
    });

    it("prefers a specific reported diagnostic over stage markers", () => {
        expect(redactProviderCommandInput({
            mode: "exec",
            provider: "hyper-v",
            status: 1,
            stdout: "hyper-v-guest-provision-media-build-command-failed",
            stderr: "hyper-v-provisioning-media-output-open-failed",
        }, true, "hyper-v-guest-provision-command-failed")).toEqual(expect.objectContaining({
            diagnosticCode: "hyper-v-provisioning-media-output-open-failed",
        }));
    });

    it("keeps the last specific reported diagnostic ahead of a trailing generic wrapper error", () => {
        expect(redactProviderCommandInput({
            mode: "exec",
            provider: "hyper-v",
            status: 1,
            stdout: "CCC_HYPER_V_STAGE:hyper-v-base-image-download-failed",
            stderr: [
                "hyper-v-base-image-checksum-mismatch",
                "hyper-v-powershell-execution-failed",
            ].join("\n"),
        }, true, "hyper-v-provider-command-failed")).toEqual(expect.objectContaining({
            diagnosticCode: "hyper-v-base-image-checksum-mismatch",
        }));
    });

    it("preserves an explicit base image hash mismatch before VM creation starts", () => {
        expect(redactProviderCommandInput({
            mode: "exec",
            provider: "hyper-v",
            status: 1,
            stderr: [
                "hyper-v-base-image-hash-mismatch",
                "hyper-v-powershell-execution-failed",
            ].join("\n"),
        }, true, "hyper-v-provider-command-failed")).toEqual(expect.objectContaining({
            diagnosticCode: "hyper-v-base-image-hash-mismatch",
            stderrPresent: true,
        }));
    });

    it("accepts only exact stdout marker lines and removes executable diagnostics", () => {
        const redacted = redactProviderCommandInput({
            mode: "exec",
            provider: "hyper-v",
            executable: "C:\\secret\\powershell.exe",
            args: ["-EncodedCommand", "reversible-secret-program"],
            input: "secret-input",
            status: 1,
            stdout: [
                "host text mentions hyper-v-vm-create-failed inline",
                "hyper-v-vm-configure-failed",
            ].join("\n"),
            stderr: "localized host failure",
            error: "spawn C:\\secret\\powershell.exe failed",
        }, true, "hyper-v-provider-command-failed");

        expect(redacted).toEqual(expect.objectContaining({
            mode: "exec",
            provider: "hyper-v",
            status: 1,
            diagnosticCode: "hyper-v-provider-command-failed",
            stdoutPresent: true,
            stderrPresent: true,
            inputConfigured: true,
            outputRedacted: true,
        }));
        expect(redacted).not.toHaveProperty("executable");
        expect(redacted).not.toHaveProperty("args");
        expect(redacted).not.toHaveProperty("error");
        expect(JSON.stringify(redacted)).not.toContain("secret");
    });

    it.each([
        { command: "device_start", reason: "provider-failed", providerFailure: undefined, status: 502 },
        { command: "device_reboot", reason: "provider-failed", providerFailure: undefined, status: 502 },
        { command: "device_start", reason: "conflict", providerFailure: "provider-command-failed", status: 409 },
    ] as const)("reports a safe diagnostic for failed $command with $reason", ({ command, reason, providerFailure, status }) => {
        const rendered = renderHyperVCreateStart({
            kind: "operation-failed", reason, journalDisposition: "retain", recoveryDisposition: "required",
            ownerId: "owner", backend: "windows-vm", command, deviceId: "owned",
            error: reason === "conflict" ? "owner-device-state-conflict" : "provider-command-failed",
            ...(providerFailure ? { providerFailure } : {}),
            execution: {
                required: true, dispatched: true, mutatesHost: false,
                command: {
                    required: true, dispatched: true, ok: false,
                    receipt: {
                        mode: "exec", provider: "hyper-v", executable: "C:\\secret\\powershell.exe",
                        args: ["-EncodedCommand", "secret-program"], input: "secret-input", status: 1,
                        stdout: "unrecognized host output", stderr: "localized host failure",
                        error: "spawn C:\\secret\\powershell.exe failed",
                    },
                },
            },
        });
        expect(rendered).toMatchObject({
            status, payload: { ok: false, result: { execution: { command: {
                status: 1, diagnosticCode: "hyper-v-provider-command-failed", outputRedacted: true,
            } } } },
        });
        expect(JSON.stringify(rendered)).not.toContain("secret");
    });

    it.each(["success", "publication-conflict"] as const)("does not report provider failure for a successful start with %s", result => {
        const facts = {
            ownerId: "owner", backend: "windows-vm", command: "device_start", deviceId: "owned",
            device: { id: "owned" }, invoked: true as const, dryRun: false as const,
            plan: { availability: { kind: "available" as const, connection: { executable: "powershell" } } },
            execution: { required: true, dispatched: true, mutatesHost: true,
                command: { required: true, dispatched: true, ok: true,
                    receipt: { mode: "exec", provider: "hyper-v", status: 0, stdout: "{}", stderr: "" } } },
        };
        const rendered = renderHyperVCreateStart(result === "success"
            ? { ...facts, kind: "started", journalDisposition: "clear", recoveryDisposition: "already-handled" }
            : { ...facts, kind: "operation-failed", reason: "conflict", error: "owner-device-state-conflict",
                journalDisposition: "clear", recoveryDisposition: "required" });
        expect(rendered).toMatchObject({ status: result === "success" ? 200 : 409 });
        expect(JSON.stringify(rendered)).not.toContain("diagnosticCode");
    });

    let originalHomeRestore: (() => void) | undefined;
    let fixtureHome: string | undefined;

    beforeEach(() => {
        fixtureHome = realpathSync.native(mkdtempSync(join(tmpdir(), "ccc-device-broker-test-home-")));
        originalHomeRestore = isolateDeviceLabTestEnvironment(fixtureHome);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        if (fixtureHome) rmSync(fixtureHome, { recursive: true, force: true });
        originalHomeRestore?.();
    });

    it.each([false, true])("captures the Mac start allowance before waiting for its owner operation lock (expired=%s)", async expired => {
        const cwd = join(fixtureHome!, `macos-start-lock-${expired}`);
        mkdirSync(cwd);
        const ownerId = deviceLabOwnerId(cwd), deviceId = "macos-lock-budget";
        const root = writeBrokerDevices(ownerId, "macos", [{id: deviceId, ownerId, backend: "macos-vm", provider: "tart",
            providerInstance: `ccc-${ownerId}-${deviceId}`, status: "stopped", preferences: {keep: "before-lock"}}]);
        const stateFile = join(root, "devices.json"), originalState = readFileSync(stateFile);
        let clock = 17.25;
        const monotonicNow = vi.fn(() => clock);
        const native = vi.fn<FixtureCommandRunner>((command) => ({...command, status: 0, stdout: "", stderr: ""}));
        const server = createDeviceBrokerServer({cwd, host: "127.0.0.1", port: 0, platform: "darwin",
            hyperVMonotonicNow: monotonicNow, providerPaths: {tart: "/owned/fake-tart"}, commandRunner: native});
        const endpoint = ownerRpcEndpoint(await listen(server), ownerId), headers = ownerRpcHeaders(ownerId);
        let holder: Awaited<ReturnType<typeof holdDeviceOperationInChild>> | undefined, pending: Promise<Response> | undefined;
        try {
            holder = await holdDeviceOperationInChild(cwd, "macos", deviceId);
            const observationsBefore = monotonicNow.mock.calls.length;
            let settled = false;
            pending = fetch(endpoint, {method: "POST", headers, body: JSON.stringify({method: "broker.command.invoke", params: {
                backend: "macos-vm", command: "device_start", deviceId, waitForBoot: false, bootTimeoutMs: 30_000,
            }})}).finally(() => { settled = true; });
            void pending.catch(() => undefined);
            await vi.waitFor(() => expect(monotonicNow.mock.calls.length).toBeGreaterThan(observationsBefore));
            expect(settled).toBe(false);
            expect(native).not.toHaveBeenCalled();
            clock += expired ? 30_000.5 : 29_875;
            await holder.release();
            const response = await pending, body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(expired ? 504 : 200);
            if (expired) {
                expect(body).toMatchObject({ok: false, error: "macos-start-budget-exhausted"});
                expect(native).not.toHaveBeenCalled();
                expect(readFileSync(stateFile)).toEqual(originalState);
            } else {
                expect(body).toMatchObject({ok: true, result: {device: {id: deviceId, status: "running", helper: {status: "skipped-missing-ssh"}}}});
                expect(native).toHaveBeenCalledTimes(1);
                expect(native.mock.calls[0][1].timeoutMs).toBeGreaterThan(0);
                expect(native.mock.calls[0][1].timeoutMs).toBeLessThanOrEqual(125);
            }
        } finally {
            try {await holder?.release(); if (pending) await pending.catch(() => undefined);}
            finally {await close(server); cleanupOwner(ownerId);}
        }
    });

    it("recognizes localized Windows taskkill failures when the process is already gone", () => {
        expect(windowsProcessTreeOutcome(128, "Windows localized process-not-found message", false)).toEqual({
            ok: true,
            stale: true,
        });
        expect(windowsProcessTreeOutcome(128, "Access denied", true)).toEqual({
            ok: false,
            stale: false,
        });
    });

    it("rejects malformed owner state without creating or replacing devices", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-malformed-owner-state-test");
        const root = writeBrokerDevices(ownerId, "android", [{ id: "duplicate" }, { id: "duplicate" }]);
        const stateFile = join(root, "devices.json");
        const malformed = readFileSync(stateFile, "utf8");
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-malformed-owner-state-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", emulator: "/fake/emulator", avdmanager: "/fake/avdmanager" },
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "android-emulator", command: "device_create", name: "New Device" },
                }),
            });
            expect(response.status).toBe(409);
            expect(await response.json()).toEqual(expect.objectContaining({ ok: false, error: "owner-devices-state-invalid" }));
            expect(readFileSync(stateFile, "utf8")).toBe(malformed);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("keeps uncached automatic Hyper-V dry-runs free of host mutations", async () => {
        const cwd = join(process.env.HOME!, "broker-hyper-v-dry-run-test");
        mkdirSync(cwd, { recursive: true });
        const ownerId = deviceLabOwnerId(cwd);
        const commandRunner = vi.fn();
        const server = createDeviceBrokerServer({
            cwd,
            host: "127.0.0.1",
            port: 0,
            platform: "win32",
            providerPaths: { "powershell.exe": "/fake/powershell.exe" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            for (const [backend, profile] of [["windows-vm", "windows-server"], ["linux-vm", "ubuntu-lts"]] as const) {
                const response = await fetch(endpoint, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({
                        method: "broker.command.invoke",
                        params: { backend, command: "device_create", name: `Dry ${backend}`, profile, dryRun: true },
                    }),
                });
                expect(response.status).toBe(409);
                expect(await response.json()).toEqual(expect.objectContaining({ ok: false, error: "hyper-v-base-image-not-prepared" }));
            }
            expect(commandRunner).not.toHaveBeenCalled();
            expect(existsSync(join(process.env.HOME!, ".ccc", "device-broker-private", "images", "hyper-v"))).toBe(false);
            expect(existsSync(join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "images", "hyper-v"))).toBe(false);
            expect(existsSync(join(process.env.HOME!, ".ccc", "devices", "host-locks", "hyper-v.mutation.lock"))).toBe(false);
            expect(existsSync(join(process.env.HOME!, ".ccc", "devices", "owners", ownerId, "windows-vm", "operations"))).toBe(false);
            expect(existsSync(join(process.env.HOME!, ".ccc", "devices", "owners", ownerId, "linux-vm", "operations"))).toBe(false);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it.each([
        { profile: "windows-server", input: {}, conflicts: [] },
        { profile: "windows-server", input: { profile: "windows-server" }, conflicts: [] },
        { profile: "windows-server", input: { profile: "windows-11" }, conflicts: ["profile"] },
        { profile: "windows-11", input: {}, conflicts: ["profile"] },
        { profile: "windows-11", input: { profile: "windows-11" }, conflicts: [] },
        { profile: "windows-server", input: { baseImageSha256: "b".repeat(64) }, conflicts: ["baseImageSha256"] },
        { profile: "windows-server", input: { sourceImage: "different.vhdx" }, conflicts: ["sourceImage"] },
    ])("rejects chosen Hyper-V IDs before repeated-create profile comparisons: %j", async ({ profile, input }) => {
        const cwd = "/project/broker-hyper-v-default-profile-retry";
        const ownerId = deviceLabOwnerId(cwd);
        const deviceId = "nested-development-vm";
        const incarnationId = "1".repeat(32);
        const root = writeBrokerDevices(ownerId, "windows-vm", [{
            id: deviceId, name: deviceId, ownerId, backend: "windows-vm", provider: "hyper-v",
            incarnationId, profile, memoryMb: 4096, cpus: 2, networking: true,
            diskMaxBytes: 64 * 1024 * 1024 * 1024,
            nestedVirtualization: true, secureBootEnabled: true, secureBootTemplate: "MicrosoftWindows",
            baseImageSha256: "a".repeat(64), sourceImage: "original.vhdx", status: "stopped",
        }]);
        const stateFile = join(root, "devices.json");
        const originalState = readFileSync(stateFile, "utf8");
        const commandRunner = vi.fn(() => ({ mode: "exec", provider: "hyper-v", status: 0, stdout: "{}", stderr: "" }));
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, platform: "win32", commandRunner });
        const baseUrl = await listen(server);
        try {
            for (const method of ["broker.command.plan", "broker.command.invoke"]) {
                const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                    method: "POST", headers: ownerRpcHeaders(ownerId),
                    body: JSON.stringify({ method, params: {
                        backend: "windows-vm", command: "device_create", deviceId, name: deviceId,
                        nestedVirtualization: true, ...input,
                    } }),
                });
                const payload = await response.json();
                expect(response.status, JSON.stringify(payload)).toBe(400);
                expect(payload).toMatchObject({ ok: false, error: "vm-create-device-id-not-supported" });
            }
            expect(commandRunner).not.toHaveBeenCalled();
            expect(readFileSync(stateFile, "utf8")).toBe(originalState);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("enforces owner-scoped Hyper-V definition and running quotas before provider execution", async () => {
        const cwd = "/project/broker-hyper-v-quota-test";
        const ownerId = deviceLabOwnerId(cwd);
        const defined = Array.from({ length: 16 }, (_, index) => ({
            id: `defined-${index}`,
            backend: "windows-vm",
            memoryMb: 4096,
            cpus: 2,
            diskMaxBytes: 64 * 1024 * 1024 * 1024,
            status: "stopped",
            runtimeState: "Off",
        }));
        writeBrokerDevices(ownerId, "windows-vm", defined);
        const commandRunner = vi.fn(() => ({ mode: "exec", provider: "hyper-v", status: 0, stdout: "{}", stderr: "" }));
        const server = createDeviceBrokerServer({
            cwd,
            host: "127.0.0.1",
            port: 0,
            providerPaths: { "powershell.exe": "/fake/powershell.exe" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const create = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-vm", command: "device_create", name: "Over quota", profile: "windows-11" },
                }),
            });
            expect(create.status).toBe(409);
            expect(await create.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "hyper-v-owner-quota-exceeded",
                violations: expect.arrayContaining(["defined-vms"]),
            }));
            expect(commandRunner).not.toHaveBeenCalled();

            const running = Array.from({ length: 4 }, (_, index) => ({
                id: `running-${index}`,
                backend: "windows-vm",
                memoryMb: 4096,
                cpus: 2,
                diskMaxBytes: 64 * 1024 * 1024 * 1024,
                status: "running",
                runtimeState: "Running",
            }));
            const targetId = "stopped-target";
            writeBrokerDevices(ownerId, "windows-vm", [...running, {
                id: targetId,
                backend: "windows-vm",
                memoryMb: 4096,
                cpus: 2,
                diskMaxBytes: 64 * 1024 * 1024 * 1024,
                status: "stopped",
                runtimeState: "Off",
            }]);
            const start = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({ method: "broker.command.invoke", params: { backend: "windows-vm", command: "device_start", deviceId: targetId } }),
            });
            expect(start.status).toBe(409);
            expect(await start.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "hyper-v-owner-quota-exceeded",
                violations: expect.arrayContaining(["running-vms"]),
            }));
            expect(commandRunner).not.toHaveBeenCalled();
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("creates owner-scoped Windows Sandbox definitions through the host broker", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-create-test");
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-create-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { wsb: "/fake/wsb" },
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const expectedConfigPath = join(backendRoot(ownerId, "windows"), "windows-broker-win", "windows-broker-win.wsb");
            const externalConfigTarget = join(process.env.HOME!, "external-windows-config.wsb");
            if (process.platform !== "win32") {
                mkdirSync(dirname(expectedConfigPath), { recursive: true });
                writeFileSync(externalConfigTarget, "external-config-target");
                symlinkSync(externalConfigTarget, expectedConfigPath);
            }
            const created = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "windows-sandbox",
                        command: "device_create",
                        name: "Broker Win",
                        networking: true,
                        memoryMb: 2048,
                    },
                }),
            });
            expect(created.status, JSON.stringify(await created.clone().json())).toBe(200);
            const createBody = await created.json() as { result: { device: { id: string; configPath: string; status: string; minimized: boolean } } };
            expect(createBody.result.device).toEqual(expect.objectContaining({
                id: "windows-broker-win",
                status: "stopped",
                authority: "host-broker",
                minimized: true,
            }));
            expect(existsSync(createBody.result.device.configPath)).toBe(true);
            expect(lstatSync(createBody.result.device.configPath).isSymbolicLink()).toBe(false);
            if (process.platform !== "win32") expect(readFileSync(externalConfigTarget, "utf8")).toBe("external-config-target");
            const config = readFileSync(createBody.result.device.configPath, "utf-8");
            expect(config).toContain("<Networking>Enable</Networking>");
            expect(config).toContain("<MappedFolders>");
            expect(config).not.toContain("<SandboxFolder>C:\\ccc\\scratch</SandboxFolder>");
            expect(config).toContain("<SandboxFolder>C:\\ccc\\scratch\\inbox</SandboxFolder>");
            expect(config).toContain("<SandboxFolder>C:\\ccc\\scratch\\outbox</SandboxFolder>");
            expect(config).toContain("<SandboxFolder>C:\\ccc\\scratch\\uploads</SandboxFolder>");
            expect(config).toContain("<SandboxFolder>C:\\ccc\\scratch\\downloads</SandboxFolder>");
            expect(config).toContain("<SandboxFolder>C:\\ccc\\tools</SandboxFolder>");
            expect(config.match(/<MappedFolder>/g)).toHaveLength(5);
            expect(config.match(/<ReadOnly>false<\/ReadOnly>/g)).toHaveLength(4);
            expect(config.match(/<ReadOnly>true<\/ReadOnly>/g)).toHaveLength(1);
            expect(config).toContain("<LogonCommand>");
            expect(config).toContain("wscript.exe //B C:\\ccc\\tools\\ccc-guest-helper-bootstrap.vbs");
            expect(config).not.toContain("<Command>powershell.exe");
            expect(existsSync(join(dirname(createBody.result.device.configPath), "tools"))).toBe(true);
            expect(existsSync(join(dirname(createBody.result.device.configPath), "inbox"))).toBe(true);
            const helperScript = readFileSync(join(dirname(createBody.result.device.configPath), "tools", "ccc-guest-helper.ps1"), "utf-8");
            expect(helperScript).toContain("param([string]$OnceRequestPath = '')");
            expect(helperScript).toContain("Invoke-CccRequest");
            expect(helperScript).toContain("ccc-guest-helper.ready.txt");
            const bootstrap = readFileSync(join(dirname(createBody.result.device.configPath), "tools", "ccc-guest-helper-bootstrap.ps1"), "utf-8");
            expect(bootstrap).toContain("waiting-helper");
            expect(bootstrap).toContain("ccc-guest-helper.ps1");
            const bootstrapLauncher = readFileSync(join(dirname(createBody.result.device.configPath), "tools", "ccc-guest-helper-bootstrap.vbs"), "utf-8");
            expect(bootstrapLauncher).toContain("WScript.Shell");
            expect(bootstrapLauncher).toContain("-WindowStyle Hidden");
            expect(bootstrapLauncher).toContain("ccc-guest-helper-bootstrap.ps1");

            const duplicate = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "windows-sandbox",
                        command: "device_create",
                        name: "Broker Win",
                    },
                }),
            });
            expect(duplicate.status).toBe(409);
            expect(await duplicate.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "owner-device-already-exists",
                deviceId: "windows-broker-win",
            }));

            const startPlan = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.plan",
                    params: {
                        backend: "windows-sandbox",
                        command: "device_start",
                        deviceId: "windows-broker-win",
                    },
                }),
            });
            expect(startPlan.status).toBe(200);
            const planBody = await startPlan.json() as { result: { providerCommand: { provider: string; executable: string; args: string[]; windowStyle?: string } } };
            expect(planBody.result.providerCommand).toEqual(expect.objectContaining({
                provider: "wsb",
                executable: "/fake/wsb",
                windowStyle: "minimized",
            }));
            expect(planBody.result.providerCommand.args.join(" ")).toContain("<Networking>Enable</Networking>");
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    // The typed library has no self-reported `deleted` flag to distrust, so rollback confirmation is
    // now an observation: the checkpoint must be gone afterwards. These are the three ways the host
    // can fail to establish that, all of which must still leave the rollback unconfirmed.
    it.each([
        ["a still-present checkpoint", "checkpoint-remains"],
        ["a native error", "native-error"],
        ["malformed output", "malformed"],
    ])("preserves snapshot journal evidence when create rollback returns %s", async (_name, rollbackFailure) => {
        const cwd = join(process.env.HOME!, `broker-hyper-v-snapshot-rollback-${_name.replaceAll(" ", "-")}`);
        mkdirSync(cwd, { recursive: true });
        const ownerId = deviceLabOwnerId(cwd);
        const deviceId = "snapshot-rollback";
        const incarnationId = "1".repeat(32);
        const vmId = "12345678-1234-1234-1234-123456789abc";
        const snapshotId = "87654321-4321-4321-4321-cba987654321";
        const rollbackSecret = "snapshot-rollback-host-secret";
        const vmName = hyperVVmName(ownerId, deviceId, incarnationId);
        const privateRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "windows-vm", deviceId);
        const deviceRoot = join(privateRoot, "artifacts");
        const diskPath = join(deviceRoot, "disks", "root.vhdx");
        const stateRoot = writeBrokerDevices(ownerId, "windows-vm", [{
            id: deviceId,
            name: "Snapshot rollback",
            ownerId,
            backend: "windows-vm",
            provider: "hyper-v",
            incarnationId,
            vmId,
            vmName,
            diskPath,
            privateRoot,
            deviceRoot,
            status: "stopped",
            runtimeState: "Off",
            snapshots: [],
        }]);
        mkdirSync(dirname(diskPath), { recursive: true });
        writeFileSync(diskPath, "root-vhdx");
        const stateFile = join(stateRoot, "devices.json");
        const providerName = `ccc-${ownerId}-rollback`;
        const nativeSnapshot = {
            id: snapshotId,
            name: providerName,
            vmId,
            vmName,
            snapshotType: "Recovery",
            parentSnapshotId: null,
            parentSnapshotName: null,
            creationTimeMilliseconds: 1_700_000_000_000,
        };
        const nativeEnvelope = (operation: string, items: unknown[]) =>
            JSON.stringify({ schemaVersion: 1, operation, ok: true, items });
        let removeAttempted = false;
        const commandRunner = vi.fn((command) => {
            const script = providerScript(command);
            const nativeRequest = nativeLibraryRequest(command);
            if (nativeRequest) {
                if (nativeRequest.operation === "Get-VM") {
                    return { ...command, status: 0, stdout: nativeEnvelope("Get-VM", [{
                        id: vmId, name: vmName, state: "Off", status: "Operating normally",
                        notes: `ccc-device-lab:${ownerId}:${deviceId}:${incarnationId}`,
                        uptimeMilliseconds: 0, generation: 2, checkpointType: "ProductionOnly",
                    }]), stderr: "" };
                }
                if (nativeRequest.operation === "Get-VMHardDiskDrive") {
                    return { ...command, status: 0, stdout: nativeEnvelope("Get-VMHardDiskDrive", [{
                        vmId, vmName, path: diskPath, controllerType: "SCSI",
                        controllerNumber: 0, controllerLocation: 0, diskNumber: null,
                    }]), stderr: "" };
                }
                if (nativeRequest.operation === "Checkpoint-VM") {
                    const state = JSON.parse(readFileSync(stateFile, "utf8"));
                    writeFileSync(stateFile, JSON.stringify({ devices: state.devices.map((device: Record<string, unknown>) => ({ ...device, concurrentMutation: true })) }));
                    return { ...command, status: 0, stdout: nativeEnvelope("Checkpoint-VM", [nativeSnapshot]), stderr: "" };
                }
                if (nativeRequest.operation === "Get-VMSnapshot") {
                    // The checkpoint stays visible after a failed rollback, which is exactly what
                    // leaves the deletion unconfirmed in the "checkpoint-remains" case.
                    const present = !removeAttempted || rollbackFailure === "checkpoint-remains";
                    return { ...command, status: 0, stdout: nativeEnvelope("Get-VMSnapshot", present ? [nativeSnapshot] : []), stderr: "" };
                }
                if (nativeRequest.operation === "Repair-VMSnapshotState") {
                    return { ...command, status: 0, stdout: nativeEnvelope("Repair-VMSnapshotState", [{
                        checkpointPolicy: "ProductionOnly", candidateCount: !removeAttempted || rollbackFailure === "checkpoint-remains" ? 1 : 0,
                    }]), stderr: "" };
                }
                if (nativeRequest.operation === "Get-VHD") {
                    return {
                        ...command,
                        status: 0,
                        stdout: JSON.stringify({ schemaVersion: 1, operation: "Get-VHD", ok: true, items: [{
                            path: nativeRequest.path,
                            vhdFormat: "VHDX",
                            vhdType: "Dynamic",
                            parentPath: null,
                            virtualSizeBytes: 64 * 1024 * 1024 * 1024,
                            fileSizeBytes: 1024,
                        }] }),
                        stderr: "",
                    };
                }
                if (nativeRequest.operation === "Remove-VMSnapshot") {
                    removeAttempted = true;
                    const leaked = {
                        ...command,
                        executable: `C:\\host-secret\\${rollbackSecret}\\powershell.exe`,
                        args: ["-EncodedCommand", rollbackSecret],
                        stderr: "",
                        error: `host error at C:\\host-secret\\${rollbackSecret}`,
                    };
                    if (rollbackFailure === "native-error") {
                        return { ...leaked, status: 1, stdout: JSON.stringify({ schemaVersion: 1, operation: "Remove-VMSnapshot", ok: false, errorCode: "snapshot-not-found" }) };
                    }
                    if (rollbackFailure === "malformed") {
                        return { ...leaked, status: 0, stdout: "not-json" };
                    }
                    return { ...leaked, status: 0, stdout: nativeEnvelope("Remove-VMSnapshot", []) };
                }
                return { ...command, status: 0, stdout: nativeEnvelope(nativeRequest.operation, []), stderr: "" };
            }
            if (script.includes("$Snapshots = @(Get-VMSnapshot")) {
                return { ...command, status: 0, stdout: JSON.stringify({ ok: true, vmId, vmName, state: "Off", status: "Operating normally", diskPath, checkpointPolicy: "ProductionOnly", snapshots: [] }), stderr: "" };
            }
            return { ...command, status: 1, stdout: "", stderr: "unexpected provider command" };
        });
        const server = createDeviceBrokerServer({
            cwd,
            host: "127.0.0.1",
            port: 0,
            platform: "win32",
            providerPaths: { "powershell.exe": "/fake/powershell.exe" },
            commandRunner,
        });
        try {
            const baseUrl = await listen(server);
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_snapshot_create", backend: "windows-vm", deviceId, snapshotName: "rollback" },
                }),
            });
            expect(response.status).toBe(409);
            const body = await response.json();
            expect(body).toEqual(expect.objectContaining({
                error: "hyper-v-snapshot-state-conflict",
                rollback: expect.objectContaining({ confirmed: false, error: "hyper-v-snapshot-rollback-unconfirmed" }),
            }));
            expect(body.rollback.execution).not.toHaveProperty("executable");
            expect(body.rollback.execution).not.toHaveProperty("args");
            expect(body.rollback.execution).not.toHaveProperty("error");
            expect(JSON.stringify(body)).not.toContain(rollbackSecret);
            expect(existsSync(join(deviceRoot, "snapshot-operation.json"))).toBe(true);
            expect(JSON.parse(readFileSync(stateFile, "utf8")).devices[0]).toEqual(expect.objectContaining({ concurrentMutation: true, snapshots: [] }));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    describe("independent snapshot invocation allowance through authenticated RPC", () => {
        async function snapshotFixture(label: string, backend: "windows-vm" | "linux-vm" = "windows-vm", tracked = false) {
            const cwd = join(process.env.HOME!, `broker-independent-snapshot-${label}`);
            mkdirSync(cwd, { recursive: true });
            const ownerId = deviceLabOwnerId(cwd), deviceId = "independent-snapshot", incarnationId = "c".repeat(32);
            const vmId = "12345678-1234-1234-1234-123456789abc", snapshotId = "87654321-4321-4321-4321-cba987654321";
            const vmName = hyperVVmName(ownerId, deviceId, incarnationId), providerName = `ccc-${ownerId}-baseline`;
            const privateRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, backend, deviceId);
            const deviceRoot = join(privateRoot, "artifacts"), diskPath = join(deviceRoot, "disks", "root.vhdx");
            const secrets = join(privateRoot, "secrets"), address = "172.29.0.20";
            const privateKey = join(secrets, "id_ed25519"), publicKey = join(secrets, "ssh_host_ed25519_key.pub"), knownHosts = join(secrets, "known_hosts");
            mkdirSync(dirname(diskPath), { recursive: true });
            writeFileSync(diskPath, "owned snapshot root disk");
            writeFileSync(join(privateRoot, "incarnation.json"), JSON.stringify({ version: 1, ownerId, backend, deviceId, incarnationId, createdAt: new Date().toISOString() }));
            let linuxSsh: Record<string, unknown> = {};
            if (backend === "linux-vm") {
                const hostKey = Buffer.alloc(51, 5);
                hostKey.writeUInt32BE(11, 0); hostKey.write("ssh-ed25519", 4, "ascii"); hostKey.writeUInt32BE(32, 15);
                const encodedKey = hostKey.toString("base64"), fingerprint = `SHA256:${createHash("sha256").update(hostKey).digest("base64").replace(/=+$/, "")}`;
                mkdirSync(secrets, { recursive: true, mode: 0o700 });
                writeFileSync(privateKey, "fixture-private-key", { mode: 0o600 });
                writeFileSync(publicKey, `ssh-ed25519 ${encodedKey} fixture\n`, { mode: 0o600 });
                writeFileSync(knownHosts, `${address} ssh-ed25519 ${encodedKey} fixture\n`, { mode: 0o600 });
                linuxSsh = { guestUsername: "fixture-user", networkAddress: address, sshPrivateKeyPath: privateKey,
                    sshHostPublicKeyPath: publicKey, sshKnownHostsPath: knownHosts, sshHostKeyFingerprint: fingerprint };
                const networkFile = join(process.env.HOME!, ".ccc", "device-broker-private", "network", "hyper-v.json");
                mkdirSync(dirname(networkFile), { recursive: true });
                writeFileSync(networkFile, JSON.stringify({ version: 1, marker: "ccc-device-lab:hyper-v-network:v1", switchName: "CCC Device Lab",
                    switchId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", natName: "CCCDeviceLab", natInstanceId: "fixture-nat",
                    prefix: "172.29.0.0/24", gateway: "172.29.0.1", outboundPolicy: "nat", managedNat: true, managedSwitch: false, managedGateway: false,
                    allocations: [{ ownerId, deviceId, incarnationId, address, macAddress: "02:11:22:33:44:55", allocatedAt: new Date().toISOString() }] }));
            }
            const root = writeBrokerDevices(ownerId, backend, [{ id: deviceId, ownerId, name: "Independent snapshot",
                backend, provider: "hyper-v", incarnationId, vmId, vmName, diskPath, privateRoot, deviceRoot,
                status: "stopped", runtimeState: "Off", retainedField: "owned",
                snapshots: tracked ? [{ id: snapshotId, name: "baseline", providerName, snapshotType: "Recovery" }] : [], ...linuxSsh }]);
            const stateFile = join(root, "devices.json"), snapshotJournal = join(deviceRoot, "snapshot-operation.json");
            const originalState = readFileSync(stateFile);
            const clock = { now: 17.25, wall: Date.now() }, admittedAt = clock.now;
            const wallClock = vi.spyOn(Date, "now").mockImplementation(() => clock.wall);
            const monotonicNow = vi.fn(() => clock.now);
            const calls: Array<{ operation: string; timeoutMs: number; elapsed: number }> = [];
            const observe = vi.fn<(operation: string) => void>();
            const failNative = new Set<string>();
            let snapshotExists = tracked, vmState = "Off";
            const inventory = { hiddenReads: 0 };
            const nativeSnapshot = { id: snapshotId, name: providerName, vmId, vmName, snapshotType: "Recovery",
                parentSnapshotId: null, parentSnapshotName: null, creationTimeMilliseconds: 1_700_000_000_000 };
            const serveNative = (native: { readonly operation: string; readonly path?: string }, timeoutMs: number) => {
                const operation = native.operation;
                calls.push({ operation, timeoutMs, elapsed: clock.now - admittedAt });
                observe(operation);
                if (failNative.has(operation)) return { status: 1, stdout: JSON.stringify({ schemaVersion: 1,
                    operation, ok: false, errorCode: "vm-not-found" }), stderr: "" };
                if (operation === "Checkpoint-VM") snapshotExists = true;
                if (operation === "Remove-VMSnapshot") snapshotExists = false;
                if (operation === "Start-VM") vmState = "Running";
                if (operation === "Stop-VM") vmState = "Off";
                const hideSnapshot = operation === "Get-VMSnapshot" && inventory.hiddenReads > 0;
                if (hideSnapshot) inventory.hiddenReads -= 1;
                const items = operation === "Checkpoint-VM" ? [nativeSnapshot]
                    : operation === "Get-VMSnapshot" ? snapshotExists && !hideSnapshot ? [nativeSnapshot] : []
                        : operation === "Repair-VMSnapshotState" ? [{ checkpointPolicy: backend === "linux-vm" ? "Production" : "ProductionOnly", candidateCount: snapshotExists ? 1 : 0 }]
                            : operation === "Get-VM" ? [{ id: vmId, name: vmName, state: vmState, status: "Operating normally",
                                notes: `ccc-device-lab:${ownerId}:${deviceId}:${incarnationId}`, uptimeMilliseconds: 0, generation: 2,
                                checkpointType: backend === "linux-vm" ? "Production" : "ProductionOnly" }]
                                : operation === "Get-VMHardDiskDrive" ? [{ vmId, vmName, path: diskPath, controllerType: "SCSI",
                                    controllerNumber: 0, controllerLocation: 0, diskNumber: null }]
                                    : operation === "Get-VHD" ? [{ path: native.path, vhdFormat: "VHDX", vhdType: "Dynamic", parentPath: null,
                                        virtualSizeBytes: 4096, fileSizeBytes: 1024 }]
                                        : [];
                return { status: 0, stdout: nativeEnvelope(operation, items), stderr: "" };
            };
            const commandRunner = vi.fn<FixtureCommandRunner>((command, options) => {
                if (command.provider === "hyper-v-ssh") {
                    calls.push({ operation: command.provider, timeoutMs: options.timeoutMs, elapsed: clock.now - admittedAt });
                    observe(command.provider);
                    return { ...command, status: 0, stdout: "ccc-hyper-v-linux-ready\n", stderr: "" };
                }
                const native = nativeLibraryRequest(command);
                if (!native) throw new Error("unexpected non-library snapshot request");
                return { ...command, ...serveNative(native, options.timeoutMs) };
            });
            const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, platform: "win32",
                providerPaths: { "powershell.exe": "/fake/powershell.exe", "ssh.exe": "/fake/ssh.exe" },
                hyperVMonotonicNow: monotonicNow, commandRunner });
            const baseUrl = await listen(server);
            return { cwd, ownerId, deviceId, incarnationId, snapshotId, stateFile, snapshotJournal, originalState,
                clock, calls, observe, failNative, monotonicNow, inventory, serveNative, commandRunner,
                journal() {
                    const journal = { version: 1, operationId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", ownerId, deviceId, incarnationId,
                        tool: "device_snapshot_delete", snapshotName: "baseline", providerName, snapshotId,
                        expectedCheckpointPolicy: backend === "linux-vm" ? "Production" : "ProductionOnly", startedAt: new Date().toISOString() };
                    writeFileSync(snapshotJournal, JSON.stringify(journal));
                    return journal;
                },
                invoke(tool: string, params: Record<string, unknown> = {}) {
                    return fetch(ownerRpcEndpoint(baseUrl, ownerId), { method: "POST", headers: ownerRpcHeaders(ownerId),
                        body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool, backend, deviceId, ...params } }),
                        signal: AbortSignal.timeout(15000) });
                },
                async close() { wallClock.mockRestore(); await close(server); cleanupOwner(ownerId); },
            };
        }

        it.each([false, true])("charges device-lock wait to admission and refuses expired=%s before native dispatch", async expired => {
            const f = await snapshotFixture(`operation-lock-${expired}`);
            let holder: Awaited<ReturnType<typeof holdDeviceOperationInChild>> | undefined, pending: Promise<Response> | undefined;
            try {
                holder = await holdDeviceOperationInChild(f.cwd, "windows-vm", f.deviceId);
                const observationsBefore = f.monotonicNow.mock.calls.length;
                let settled = false;
                pending = f.invoke("device_snapshot_list").finally(() => { settled = true; });
                void pending.catch(() => undefined);
                await vi.waitFor(() => expect(f.monotonicNow.mock.calls.length).toBeGreaterThan(observationsBefore));
                expect(settled).toBe(false);
                expect(f.calls).toEqual([]);
                f.clock.now += expired ? 45000.5 : 44900.5;
                await holder.release();
                const response = await pending, body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(expired ? 504 : 200);
                if (expired) {
                    expect(body).toMatchObject({ ok: false, error: "hyper-v-operation-deadline-exceeded" });
                    expect(f.calls).toEqual([]);
                } else {
                    expect(body).toMatchObject({ ok: true, result: { snapshots: [] } });
                    expect(f.calls.length).toBeGreaterThan(0);
                    expect(f.calls.map(call => call.timeoutMs)).toEqual(f.calls.map(() => 99));
                }
                expect(readFileSync(f.stateFile)).toEqual(f.originalState);
                expect(existsSync(f.snapshotJournal)).toBe(false);
            } finally {
                try { await holder?.release(); }
                finally { if (pending) await Promise.allSettled([pending]); await f.close(); }
            }
        });

        it.each([-1, 1] as const)("uses decreasing positive native durations while wall time jumps %s independently", async direction => {
            const f = await snapshotFixture(`wall-${direction}`);
            f.observe.mockImplementation(() => {
                f.clock.wall += direction * 86_400_000;
                if (f.calls.length <= 2) f.clock.now += 20000.25;
            });
            try {
                const response = await f.invoke("device_snapshot_list"), body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(200);
                expect(f.calls.length).toBeGreaterThanOrEqual(3);
                expect(f.calls.slice(0, 3).map(call => call.timeoutMs)).toEqual([30000, 24999, 4999]);
                for (const call of f.calls) {
                    expect(Number.isInteger(call.timeoutMs)).toBe(true);
                    expect(call.timeoutMs).toBeGreaterThan(0);
                    expect(call.timeoutMs).toBeLessThanOrEqual(Math.floor(45000 - call.elapsed));
                }
                expect(readFileSync(f.stateFile)).toEqual(f.originalState);
            } finally { await f.close(); }
        });

        it.each([false, true])("maps an actual selected snapshot deadline to HTTP504 while preserving native-failure=%s precedence", async nativeFailure => {
            const f = await snapshotFixture(`late-list-${nativeFailure}`);
            if (nativeFailure) f.failNative.add("Get-VM");
            f.observe.mockImplementation(() => { f.clock.now += 45000.5; });
            try {
                const response = await f.invoke("device_snapshot_list"), body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(nativeFailure ? 502 : 504);
                expect(body).toMatchObject({ ok: false, error: nativeFailure
                    ? "hyper-v-snapshot-list-provider-failed" : "hyper-v-operation-deadline-exceeded" });
                expect(f.calls.map(call => call.operation)).toEqual(["Get-VM"]);
                expect(readFileSync(f.stateFile)).toEqual(f.originalState);
                expect(existsSync(f.snapshotJournal)).toBe(false);
            } finally { await f.close(); }
        });

        it("returns HTTP504 when the authenticated list retry sleep consumes its remaining admission allowance", async () => {
            const f = await snapshotFixture("list-retry-sleep-deadline", "windows-vm", true);
            f.inventory.hiddenReads = 1;
            let retrySleepArmed = false, interceptedSleeps = 0;
            f.observe.mockImplementation(operation => {
                if (operation === "Get-VMSnapshot" && !retrySleepArmed) {
                    f.clock.now += 44000;
                    retrySleepArmed = true;
                }
            });
            const originalSetTimeout = globalThis.setTimeout;
            const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, delay, ...args) => {
                if (retrySleepArmed && delay === 300 && f.calls.at(-1)?.operation === "Get-VM"
                    && f.calls.filter(call => call.operation === "Get-VMSnapshot").length === 1
                    && f.calls.filter(call => call.operation === "Get-VM").length === 2) {
                    retrySleepArmed = false;
                    interceptedSleeps += 1;
                    f.clock.now += 1000;
                    return originalSetTimeout(callback, 0, ...args);
                }
                return originalSetTimeout(callback, delay, ...args);
            });
            try {
                const response = await f.invoke("device_snapshot_list"), body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(504);
                expect(body).toMatchObject({ ok: false, error: "hyper-v-operation-deadline-exceeded" });
                expect(interceptedSleeps).toBe(1);
                expect(f.calls.filter(call => call.operation === "Get-VM")).toHaveLength(2);
                expect(f.calls.filter(call => call.operation === "Get-VMSnapshot")).toHaveLength(1);
                expect(f.calls.at(-1)?.operation).toBe("Get-VM");
                expect(readFileSync(f.stateFile)).toEqual(f.originalState);
                expect(existsSync(f.snapshotJournal)).toBe(false);
            } finally { timer.mockRestore(); await f.close(); }
        });

        it.each(["mutation", "confirmation"] as const)("retains the exact created ID when native %s succeeds after admission expires", async phase => {
            const f = await snapshotFixture(`late-create-${phase}`);
            let checkpointIssued = false;
            f.observe.mockImplementation(operation => {
                if (operation === "Checkpoint-VM") {
                    checkpointIssued = true;
                    if (phase === "mutation") f.clock.now += 75000.5;
                } else if (operation === "Get-VMSnapshot" && checkpointIssued) f.clock.now += 75000.5;
            });
            try {
                const response = await f.invoke("device_snapshot_create", { snapshotName: "baseline" }), body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(409);
                expect(body).toMatchObject({ ok: false, error: "hyper-v-snapshot-create-outcome-indeterminate" });
                const journal = JSON.parse(readFileSync(f.snapshotJournal, "utf8"));
                expect(journal).toMatchObject({ ownerId: f.ownerId, deviceId: f.deviceId, incarnationId: f.incarnationId,
                    tool: "device_snapshot_create", snapshotId: f.snapshotId, confirmationRequired: true });
                expect(journal.operationId).toMatch(/^[0-9a-f-]{36}$/);
                expect(f.calls.filter(call => call.operation === "Checkpoint-VM")).toHaveLength(1);
                expect(f.calls.some(call => ["Remove-VMSnapshot", "Repair-VMSnapshotState"].includes(call.operation))).toBe(false);
                expect(readFileSync(f.stateFile)).toEqual(f.originalState);
            } finally { await f.close(); }
        });

        it.each(["created-id", "repair-clear"] as const)("preserves a same-generation replacement operationId at %s", async phase => {
            const f = await snapshotFixture(`replacement-${phase}`, "windows-vm", phase === "repair-clear");
            if (phase === "repair-clear") f.journal();
            let replacement: string | undefined;
            f.observe.mockImplementation(operation => {
                if (operation !== (phase === "created-id" ? "Checkpoint-VM" : "Repair-VMSnapshotState")) return;
                const journal = JSON.parse(readFileSync(f.snapshotJournal, "utf8"));
                replacement = JSON.stringify({ ...journal, operationId: "bbbbbbbb-cccc-dddd-eeee-ffffffffffff" });
                writeFileSync(f.snapshotJournal, replacement);
            });
            try {
                const response = await f.invoke(phase === "created-id" ? "device_snapshot_create" : "device_snapshot_list", { snapshotName: "baseline" });
                const body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(409);
                expect(body).toMatchObject({ ok: false, error: phase === "created-id"
                    ? "hyper-v-snapshot-create-outcome-indeterminate" : "hyper-v-snapshot-state-conflict" });
                expect(replacement).toBeTypeOf("string");
                expect(readFileSync(f.snapshotJournal, "utf8")).toBe(replacement);
                if (phase === "created-id") {
                    expect(JSON.parse(readFileSync(f.snapshotJournal, "utf8"))).not.toHaveProperty("snapshotId");
                    expect(f.calls.some(call => call.operation === "Remove-VMSnapshot")).toBe(false);
                    expect(readFileSync(f.stateFile)).toEqual(f.originalState);
                }
            } finally { await f.close(); }
        });

        it("uses the captured cleanup reserve to reconcile a late native delete failure without replacing its primary error", async () => {
            const f = await snapshotFixture("delete-cleanup-reserve", "windows-vm", true);
            f.failNative.add("Remove-VMSnapshot");
            f.observe.mockImplementation(operation => {
                if (operation === "Remove-VMSnapshot") f.clock.now += 120001;
                else if (f.clock.now > 120000) f.clock.now += 250.25;
            });
            try {
                const response = await f.invoke("device_snapshot_delete", { snapshotId: f.snapshotId, confirmDestructive: true });
                const body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(502);
                expect(body).toMatchObject({ ok: false, error: "hyper-v-snapshot-provider-failed" });
                const failedAt = f.calls.findIndex(call => call.operation === "Remove-VMSnapshot");
                expect(failedAt).toBeGreaterThanOrEqual(0);
                const cleanup = f.calls.slice(failedAt + 1);
                expect(cleanup.map(call => call.operation)).toContain("Repair-VMSnapshotState");
                expect(cleanup.map(call => call.operation)).toContain("Get-VM");
                expect(cleanup.map(call => call.operation)).toContain("Get-VMSnapshot");
                for (const call of cleanup) {
                    expect(Number.isInteger(call.timeoutMs)).toBe(true);
                    expect(call.timeoutMs).toBeGreaterThan(0);
                    expect(call.timeoutMs).toBeLessThanOrEqual(Math.floor(150000 - call.elapsed));
                }
                expect(cleanup[0]?.timeoutMs).toBe(29999);
                expect(existsSync(f.snapshotJournal)).toBe(false);
                expect(JSON.parse(readFileSync(f.stateFile, "utf8")).devices[0]).toMatchObject({ retainedField: "owned",
                    incarnationId: f.incarnationId, snapshots: [{ id: f.snapshotId, name: "baseline" }] });
            } finally { await f.close(); }
        });

        it.each(["one-shot", "session", "fallback"] as const)("bounds actual %s create confirmation transport by its decreasing ten-second allowance", async transport => {
            const f = await snapshotFixture(`create-confirmation-${transport}`);
            const realRecordingFactory = hyperVLifecycleAdapter.createRecordingDeviceLabHyperVWindowsClient;
            const sessionCalls: Array<{ operation: string; timeoutMs: number }> = [];
            let checkpointIssued = false, confirmationReads = 0;
            f.observe.mockImplementation(operation => {
                if (operation === "Checkpoint-VM") {
                    checkpointIssued = true; f.inventory.hiddenReads = 1; f.clock.now += 1234.25;
                } else if (operation === "Get-VMSnapshot" && checkpointIssued && ++confirmationReads === 1) f.clock.now += 600.5;
            });
            const session: HyperVWindowsExecutor = {
                execute(request, context) {
                    sessionCalls.push({ operation: request.operation, timeoutMs: context.timeoutMilliseconds });
                    if (transport === "fallback") return { status: null, stdout: "", error: "hyper-v-windows-session-unavailable" };
                    return f.serveNative(request, context.timeoutMilliseconds);
                },
            };
            const recordingFactory = transport === "one-shot" ? undefined
                : vi.spyOn(hyperVLifecycleAdapter, "createRecordingDeviceLabHyperVWindowsClient")
                    .mockImplementation(options => realRecordingFactory({ ...options, session }));
            try {
                const response = await f.invoke("device_snapshot_create", { snapshotName: "baseline" }), body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(200);
                const checkpointIndex = f.calls.findIndex(call => call.operation === "Checkpoint-VM");
                expect(checkpointIndex).toBeGreaterThanOrEqual(0);
                expect(f.calls[checkpointIndex]?.timeoutMs).toBeLessThanOrEqual(45000);
                const confirmation = f.calls.slice(checkpointIndex + 1).filter(call => call.operation === "Get-VMSnapshot");
                expect(confirmation).toHaveLength(2);
                expect(confirmation[0]?.timeoutMs).toBeLessThanOrEqual(10000);
                expect(confirmation[1]?.timeoutMs).toBeLessThanOrEqual(9399);
                expect(confirmation[1]!.timeoutMs).toBeLessThan(confirmation[0]!.timeoutMs);
                for (const call of [f.calls[checkpointIndex]!, ...confirmation]) {
                    expect(Number.isInteger(call.timeoutMs)).toBe(true);
                    expect(call.timeoutMs).toBeGreaterThan(0);
                }
                if (transport === "session") {
                    expect(recordingFactory).toHaveBeenCalled();
                    expect(f.commandRunner.mock.calls.map(([command]) => nativeLibraryRequest(command)?.operation))
                        .toEqual(f.calls.slice(0, checkpointIndex).map(call => call.operation));
                    expect(sessionCalls.filter(call => call.operation === "Get-VMSnapshot").slice(-2).map(call => call.timeoutMs))
                        .toEqual(confirmation.map(call => call.timeoutMs));
                } else if (transport === "fallback") {
                    expect(recordingFactory).toHaveBeenCalled();
                    expect(f.commandRunner.mock.calls.slice(checkpointIndex).map(([command]) => nativeLibraryRequest(command)?.operation))
                        .toEqual(sessionCalls.map(call => call.operation));
                    const sessionConfirmation = sessionCalls.slice(sessionCalls.findIndex(call => call.operation === "Checkpoint-VM") + 1)
                        .filter(call => call.operation === "Get-VMSnapshot");
                    expect(sessionConfirmation).toHaveLength(2);
                    expect(sessionConfirmation[1]?.timeoutMs).toBeLessThanOrEqual(9399);
                    for (const [index, call] of sessionConfirmation.entries()) {
                        expect(Number.isInteger(call.timeoutMs)).toBe(true);
                        expect(call.timeoutMs).toBeGreaterThan(0);
                        expect(call.timeoutMs).toBeLessThanOrEqual(10000);
                        expect(confirmation[index]!.timeoutMs).toBeLessThanOrEqual(call.timeoutMs);
                    }
                } else expect(sessionCalls).toEqual([]);
                expect(existsSync(f.snapshotJournal)).toBe(false);
                expect(body).toMatchObject({ ok: true, result: { snapshot: { id: f.snapshotId } } });
            } finally { recordingFactory?.mockRestore(); await f.close(); }
        });

        it.each([false, true])("reduces restored Linux SSH to the shared remainder and rejects late-success=%s", async late => {
            const f = await snapshotFixture(`restore-ssh-${late}`, "linux-vm", true);
            let restored = false, observedRestoredState = false;
            f.observe.mockImplementation(operation => {
                if (operation === "Restore-VMSnapshot") { restored = true; f.clock.now += 100000; }
                else if (operation === "Get-VM" && restored && !observedRestoredState) {
                    observedRestoredState = true; f.clock.now += 100000;
                } else if (operation === "Start-VM") f.clock.now += 39000.5;
                else if (operation === "hyper-v-ssh" && late) f.clock.now += 1000;
            });
            try {
                const response = await f.invoke("device_snapshot_restore", { snapshotId: f.snapshotId, confirmDestructive: true }), body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(late ? 502 : 200);
                expect(f.calls.filter(call => call.operation === "hyper-v-ssh").map(call => call.timeoutMs)).toEqual([999]);
                for (const call of f.calls) {
                    expect(Number.isInteger(call.timeoutMs)).toBe(true);
                    expect(call.timeoutMs).toBeGreaterThan(0);
                    expect(call.timeoutMs).toBeLessThanOrEqual(Math.floor(240000 - call.elapsed));
                }
                if (late) {
                    expect(body).toMatchObject({ ok: false, error: "hyper-v-linux-guest-provider-failed", remedy: expect.stringContaining("Start the device again") });
                    // The restore happened, so the device is not blocked by it.
                    expect(existsSync(f.snapshotJournal)).toBe(false);
                    expect(JSON.parse(readFileSync(f.stateFile, "utf8")).devices[0]).toMatchObject({ activeSnapshotId: f.snapshotId, status: "running", bootReady: false });
                } else {
                    expect(body).toMatchObject({ ok: true, result: { device: { activeSnapshotId: f.snapshotId, status: "running", bootReady: true } } });
                    expect(existsSync(f.snapshotJournal)).toBe(false);
                }
            } finally { await f.close(); }
        });
    });

    describe("snapshot journal recovery inside a public lifecycle budget", () => {
        async function repairFixture(label: string, direction: -1 | 1 = 1) {
            const cwd = join(process.env.HOME!, `broker-snapshot-budget-${label}`);
            mkdirSync(cwd, { recursive: true });
            const ownerId = deviceLabOwnerId(cwd), deviceId = "snapshot-budget", incarnationId = "a".repeat(32);
            const vmId = "12345678-1234-1234-1234-123456789abc", vmName = hyperVVmName(ownerId, deviceId, incarnationId);
            const privateRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "windows-vm", deviceId);
            const deviceRoot = join(privateRoot, "artifacts"), diskPath = join(deviceRoot, "disks", "root.vhdx");
            const root = writeBrokerDevices(ownerId, "windows-vm", [{ id: deviceId, ownerId, name: "Snapshot budget",
                backend: "windows-vm", provider: "hyper-v", incarnationId, vmId, vmName, diskPath, privateRoot, deviceRoot,
                status: "stopped", runtimeState: "Off", snapshots: [], retainedField: "original" }]);
            const stateFile = join(root, "devices.json"), snapshotJournal = join(deviceRoot, "snapshot-operation.json");
            mkdirSync(dirname(diskPath), { recursive: true });
            writeFileSync(diskPath, "owned root disk");
            writeFileSync(snapshotJournal, JSON.stringify({ version: 1, operationId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
                ownerId, deviceId, incarnationId, tool: "device_snapshot_delete", snapshotName: "baseline",
                providerName: `ccc-${ownerId}-baseline`, snapshotId: "87654321-4321-4321-4321-cba987654321",
                expectedCheckpointPolicy: "ProductionOnly", startedAt: new Date().toISOString() }));
            const original = { state: readFileSync(stateFile), journal: readFileSync(snapshotJournal), disk: readFileSync(diskPath) };
            const clock = { now: 17.25, wall: Date.now() };
            const wallClock = vi.spyOn(Date, "now").mockImplementation(() => clock.wall);
            const calls: Array<{ operation: string; timeoutMs: number }> = [];
            const observe = vi.fn<(operation: string) => void>();
            const failNative = new Set<string>();
            const commandRunner = vi.fn<FixtureCommandRunner>((command, options) => {
                const native = nativeLibraryRequest(command);
                if (!native) throw new Error("unexpected non-library native request");
                calls.push({ operation: native.operation, timeoutMs: options.timeoutMs });
                observe(native.operation);
                if (failNative.has(native.operation)) return { ...command, status: 1, stdout: JSON.stringify({ schemaVersion: 1,
                    operation: native.operation, ok: false, errorCode: "vm-not-found" }), stderr: "" };
                const items = native.operation === "Repair-VMSnapshotState" ? [{ checkpointPolicy: "ProductionOnly", candidateCount: 0 }]
                    : native.operation === "Get-VM" ? [{ id: vmId, name: vmName, state: "Off", status: "Operating normally",
                        notes: `ccc-device-lab:${ownerId}:${deviceId}:${incarnationId}`, uptimeMilliseconds: 0, generation: 2, checkpointType: "ProductionOnly" }]
                        : native.operation === "Get-VMHardDiskDrive" ? [{ vmId, vmName, path: diskPath, controllerType: "SCSI",
                            controllerNumber: 0, controllerLocation: 0, diskNumber: null }]
                            : native.operation === "Get-VHD" ? [{ path: native.path, vhdFormat: "VHDX", vhdType: "Dynamic", parentPath: null,
                                virtualSizeBytes: 4096, fileSizeBytes: 1024 }]
                                : [];
                return { ...command, status: 0, stdout: nativeEnvelope(native.operation, items), stderr: "" };
            });
            const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, platform: "win32",
                providerPaths: { "powershell.exe": "/fake/powershell.exe" }, hyperVMonotonicNow: () => clock.now, commandRunner });
            const baseUrl = await listen(server);
            return { ownerId, deviceId, incarnationId, stateFile, snapshotJournal, diskPath, deviceRoot, original, clock, calls, observe, failNative,
                advance(milliseconds: number) { clock.now += milliseconds; clock.wall += direction * 86_400_000; },
                invoke(command: string, extra: Record<string, unknown> = {}) {
                    return fetch(ownerRpcEndpoint(baseUrl, ownerId), { method: "POST", headers: ownerRpcHeaders(ownerId),
                        body: JSON.stringify({ method: "broker.command.invoke", params: { backend: "windows-vm", command, deviceId,
                            bootTimeoutMs: 1000, ...extra } }) });
                },
                async close() { wallClock.mockRestore(); await close(server); cleanupOwner(ownerId); },
            };
        }

        const commands = ["device_start", "device_reboot", "device_stop", "device_delete", "device_status"] as const;
        const cases = commands.flatMap(command => ([-1, 1] as const).flatMap(direction =>
            (["repair", "status"] as const).map(phase => ({ command, direction, phase }))));
        it.each(cases)("retains evidence when $command expires after $phase with wall jump $direction", async ({ command, direction, phase }) => {
            const f = await repairFixture(`${command}-${phase}-${direction}`, direction);
            const total = DEVICE_BROKER_HYPER_V_LIFECYCLE_TIMEOUT_MS + (command === "device_start" || command === "device_reboot" ? 1000 : 0);
            f.observe.mockImplementation(operation => {
                if (operation === "Repair-VMSnapshotState") f.advance(phase === "repair" ? total : total - 1250.5);
                else if (operation === "Get-VM") f.advance(1251);
            });
            try {
                const response = await f.invoke(command, command === "device_delete" ? { force: true } : {});
                const body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(504);
                expect(body).toMatchObject({ ok: false, error: "hyper-v-operation-deadline-exceeded" });
                expect(f.calls.map(call => call.operation)).toEqual(phase === "repair" ? ["Repair-VMSnapshotState"] : ["Repair-VMSnapshotState", "Get-VM"]);
                expect(f.calls[0]?.timeoutMs).toBe(30000);
                if (phase === "status") expect(f.calls[1]?.timeoutMs).toBe(1250);
                for (const call of f.calls) {
                    expect(Number.isInteger(call.timeoutMs)).toBe(true);
                    expect(call.timeoutMs).toBeGreaterThan(0);
                    expect(call.timeoutMs).toBeLessThanOrEqual(30000);
                }
                expect(readFileSync(f.stateFile)).toEqual(f.original.state);
                expect(readFileSync(f.snapshotJournal)).toEqual(f.original.journal);
                expect(readFileSync(f.diskPath)).toEqual(f.original.disk);
                expect(existsSync(join(f.deviceRoot, "operation.json"))).toBe(false);
            } finally { await f.close(); }
        });

        it.each([
            { change: "missing", command: "device_status" },
            { change: "successor", command: "device_status" },
            { change: "same-generation", command: "device_status" },
            { change: "missing", command: "device_delete" },
            { change: "successor", command: "device_delete" },
        ] as const)("qualifies $change publication after real journal recovery for $command", async ({ change, command }) => {
            const f = await repairFixture(`publication-${change}-${command}`);
            let concurrent: Buffer | undefined;
            f.observe.mockImplementation(operation => {
                if (operation !== "Repair-VMSnapshotState") return;
                const state = JSON.parse(readFileSync(f.stateFile, "utf8"));
                state.devices = change === "missing" ? [] : state.devices.map((device: Record<string, unknown>) => ({ ...device,
                    concurrentMetadata: { field: "retained" }, ...(change === "successor" ? { incarnationId: "b".repeat(32) } : {}) }));
                writeFileSync(f.stateFile, JSON.stringify(state));
                concurrent = readFileSync(f.stateFile);
            });
            try {
                const response = await f.invoke(command, command === "device_delete" ? { force: true } : {}), body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(change === "same-generation" ? 200 : 409);
                if (change === "same-generation") {
                    expect(JSON.parse(readFileSync(f.stateFile, "utf8")).devices[0]).toMatchObject({ incarnationId: f.incarnationId,
                        retainedField: "original", concurrentMetadata: { field: "retained" }, snapshots: [] });
                    expect(existsSync(f.snapshotJournal)).toBe(false);
                } else {
                    expect(body).toMatchObject({ ok: false, error: "hyper-v-snapshot-state-conflict" });
                    expect(readFileSync(f.stateFile)).toEqual(concurrent);
                    expect(readFileSync(f.snapshotJournal)).toEqual(f.original.journal);
                    expect(existsSync(join(f.deviceRoot, "operation.json"))).toBe(false);
                    expect(f.calls.some(call => ["Remove-VM", "Remove-VMSnapshot", "Remove-HostFiles", "Stop-VM"].includes(call.operation))).toBe(false);
                }
            } finally { await f.close(); }
        });

        it.each([false, true])("keeps the status cap ordinary while a longer parent permits force=%s", async force => {
            const f = await repairFixture(`status-local-cap-${force}`);
            let reads = 0;
            f.observe.mockImplementation(operation => {
                if (operation === "Repair-VMSnapshotState") f.advance(10000.5);
                if (operation === "Get-VM") {
                    if (++reads === 1) f.advance(30000);
                    else f.failNative.add("Get-VM");
                }
            });
            try {
                const response = await f.invoke(force ? "device_delete" : "device_status", { force }), body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(502);
                if (force) expect(body.error).not.toBe("hyper-v-snapshot-reconciliation-failed");
                else expect(body).toMatchObject({ ok: false, error: "hyper-v-snapshot-reconciliation-failed", detail: "hyper-v-status-timeout" });
                expect(f.calls.slice(0, 2)).toEqual([{ operation: "Repair-VMSnapshotState", timeoutMs: 30000 }, { operation: "Get-VM", timeoutMs: 30000 }]);
                if (force) expect(f.calls.length).toBeGreaterThan(2);
                else expect(f.calls).toHaveLength(2);
                expect(f.calls.slice(2).every(call => call.operation === "Get-VM")).toBe(true);
                expect(f.clock.now).toBeLessThan(17.25 + DEVICE_BROKER_HYPER_V_LIFECYCLE_TIMEOUT_MS);
                expect(readFileSync(f.stateFile)).toEqual(f.original.state);
                if (force) {
                    expect(existsSync(f.snapshotJournal)).toBe(false);
                    expect(existsSync(join(f.deviceRoot, "operation.json"))).toBe(true);
                } else expect(readFileSync(f.snapshotJournal)).toEqual(f.original.journal);
                expect(readFileSync(f.diskPath)).toEqual(f.original.disk);
            } finally { await f.close(); }
        });

        it("lets forced delete supersede ordinary repair failure while its parent still has time", async () => {
            const f = await repairFixture("force-native-failure");
            f.failNative.add("Repair-VMSnapshotState");
            f.failNative.add("Get-VM");
            try {
                const response = await f.invoke("device_delete", { force: true }), body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(502);
                expect(body.error).not.toBe("hyper-v-snapshot-reconciliation-failed");
                expect(f.calls[0]?.operation).toBe("Repair-VMSnapshotState");
                expect(f.calls.slice(1).some(call => call.operation === "Get-VM")).toBe(true);
                expect(existsSync(f.snapshotJournal)).toBe(false);
                expect(existsSync(join(f.deviceRoot, "operation.json"))).toBe(true);
                expect(readFileSync(f.stateFile)).toEqual(f.original.state);
                expect(readFileSync(f.diskPath)).toEqual(f.original.disk);
            } finally { await f.close(); }
        });

        it.each(["missing", "incarnation", "vm-id", "journal"] as const)(
            "refuses forced-delete supersession after a failed repair encounters a concurrent %s replacement", async change => {
                const f = await repairFixture(`force-failed-repair-${change}`);
                f.failNative.add("Repair-VMSnapshotState");
                let concurrentState = f.original.state, concurrentJournal = f.original.journal;
                f.observe.mockImplementation(operation => {
                    if (operation !== "Repair-VMSnapshotState") return;
                    if (change === "journal") {
                        const journal = JSON.parse(readFileSync(f.snapshotJournal, "utf8"));
                        writeFileSync(f.snapshotJournal, JSON.stringify({ ...journal,
                            operationId: "bbbbbbbb-cccc-dddd-eeee-ffffffffffff", startedAt: "2026-10-16T00:00:00.000Z" }));
                    } else {
                        const state = JSON.parse(readFileSync(f.stateFile, "utf8"));
                        state.devices = change === "missing" ? [] : state.devices.map((device: Record<string, unknown>) => ({ ...device,
                            concurrentMetadata: { field: "successor must remain" },
                            ...(change === "incarnation" ? { incarnationId: "b".repeat(32) }
                                : { vmId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }),
                        }));
                        writeFileSync(f.stateFile, JSON.stringify(state));
                    }
                    concurrentState = readFileSync(f.stateFile);
                    concurrentJournal = readFileSync(f.snapshotJournal);
                });
                try {
                    const response = await f.invoke("device_delete", { force: true }), body = await response.json();
                    expect(response.status, JSON.stringify(body)).toBe(409);
                    expect(body).toMatchObject({ ok: false, error: "hyper-v-snapshot-state-conflict" });
                    expect(f.calls.map(call => call.operation)).toEqual(["Repair-VMSnapshotState"]);
                    expect(readFileSync(f.stateFile)).toEqual(concurrentState);
                    expect(readFileSync(f.snapshotJournal)).toEqual(concurrentJournal);
                    expect(readFileSync(f.diskPath)).toEqual(f.original.disk);
                    expect(existsSync(join(f.deviceRoot, "operation.json"))).toBe(false);
                } finally { await f.close(); }
            },
        );

        it.each((["repair", "status"] as const).flatMap(phase => [false, true].map(force => ({ phase, force }))))(
            "preserves a late $phase failure and refuses expired force=$force journal supersession", async ({ phase, force }) => {
                const f = await repairFixture(`late-native-${phase}-${force}`);
                f.failNative.add(phase === "repair" ? "Repair-VMSnapshotState" : "Get-VM");
                f.observe.mockImplementation(operation => {
                    if (operation === "Repair-VMSnapshotState") f.advance(phase === "repair"
                        ? DEVICE_BROKER_HYPER_V_LIFECYCLE_TIMEOUT_MS : DEVICE_BROKER_HYPER_V_LIFECYCLE_TIMEOUT_MS - 1250.5);
                    if (operation === "Get-VM") f.advance(1251);
                });
                try {
                    const response = await f.invoke("device_delete", { force }), body = await response.json();
                    expect(response.status, JSON.stringify(body)).toBe(force ? 504 : 502);
                    expect(body).toMatchObject({ ok: false, error: force
                        ? "hyper-v-operation-deadline-exceeded" : "hyper-v-snapshot-reconciliation-failed" });
                    expect(f.calls.map(call => call.operation)).toEqual(phase === "repair"
                        ? ["Repair-VMSnapshotState"] : ["Repair-VMSnapshotState", "Get-VM"]);
                    expect(readFileSync(f.stateFile)).toEqual(f.original.state);
                    expect(readFileSync(f.snapshotJournal)).toEqual(f.original.journal);
                    expect(readFileSync(f.diskPath)).toEqual(f.original.disk);
                    expect(existsSync(join(f.deviceRoot, "operation.json"))).toBe(false);
                } finally { await f.close(); }
            },
        );
    });

    it.each([-1, 1] as const)("captures a legacy setup Unix deadline once while wall time jumps %s", async direction => {
        let wallNow = Date.now();
        let monotonicNow = 41.25;
        const wallClock = vi.spyOn(Date, "now").mockImplementation(() => wallNow);
        const fallback = vi.fn<FixtureCommandRunner>(() => { throw new Error("unexpected setup native operation"); });
        const operations: string[] = [];
        const simulated = withTypedHyperVNetworkOperations(fallback, {
            stateFile: join(process.env.HOME!, ".ccc", "device-broker-private", "network", "hyper-v.json"),
            onOperation(request) {
                operations.push(request.operation);
                monotonicNow += 0.5;
                wallNow += direction * 86_400_000;
            },
        });
        const allowances: number[] = [];
        const commandRunner = vi.fn<FixtureCommandRunner>((command, options) => {
            allowances.push(options.timeoutMs);
            return simulated(command, options);
        });
        try {
            expect(await ensureHyperVHostNetworkForSetup({
                platform: "win32", providerPaths: { "powershell.exe": "/fake/powershell.exe" },
                commandRunner, hyperVMonotonicNow: () => monotonicNow,
            }, wallNow + 5000)).toMatchObject({ ok: true, switchName: "CCC Device Lab" });
            expect(operations.length).toBeGreaterThan(1);
            expect(allowances).toHaveLength(operations.length);
            expect(allowances[0]).toBe(5000);
            expect(allowances.at(-1)).toBeLessThan(allowances[0]!);
            for (const allowance of allowances) {
                expect(Number.isInteger(allowance)).toBe(true);
                expect(allowance).toBeGreaterThan(0);
                expect(allowance).toBeLessThanOrEqual(5000);
            }
            expect(fallback).not.toHaveBeenCalled();
        } finally { wallClock.mockRestore(); }
    });

    it("preserves an unbounded legacy setup deadline and the existing primitive cap", async () => {
        const fallback = vi.fn<FixtureCommandRunner>(() => { throw new Error("unexpected setup native operation"); });
        const simulated = withTypedHyperVNetworkOperations(fallback, {
            stateFile: join(process.env.HOME!, ".ccc", "device-broker-private", "network", "hyper-v.json"),
        });
        const allowances: number[] = [];
        const commandRunner = vi.fn<FixtureCommandRunner>((command, options) => {
            allowances.push(options.timeoutMs);
            return simulated(command, options);
        });
        expect(await ensureHyperVHostNetworkForSetup({
            platform: "win32", providerPaths: { "powershell.exe": "/fake/powershell.exe" },
            commandRunner, hyperVMonotonicNow: () => 41.25,
        }, Number.POSITIVE_INFINITY)).toMatchObject({ ok: true, switchName: "CCC Device Lab" });
        expect(allowances.length).toBeGreaterThan(1);
        expect(allowances).toEqual(allowances.map(() => 120_000));
        expect(fallback).not.toHaveBeenCalled();
    });

    it("keeps Linux desktop facts and re-observes targets under a separate process operation lock", async () => {
        const cwd = join(process.env.HOME!, "broker-linux-desktop-semantic-test");
        mkdirSync(cwd, { recursive: true });
        const ownerId = deviceLabOwnerId(cwd), deviceId = "linux-desktop-semantic", incarnationId = "a".repeat(32);
        const privateRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "linux-vm", deviceId);
        const deviceRoot = join(privateRoot, "artifacts"), secrets = join(privateRoot, "secrets");
        const privateKey = join(secrets, "id_ed25519"), publicKey = join(secrets, "ssh_host_ed25519_key.pub"), knownHosts = join(secrets, "known_hosts");
        const address = "172.29.0.20", vmId = "12345678-1234-1234-1234-123456789abc";
        const hostKey = Buffer.alloc(51, 5);
        hostKey.writeUInt32BE(11, 0); hostKey.write("ssh-ed25519", 4, "ascii"); hostKey.writeUInt32BE(32, 15);
        const encodedKey = hostKey.toString("base64"), fingerprint = `SHA256:${createHash("sha256").update(hostKey).digest("base64").replace(/=+$/, "")}`;
        mkdirSync(secrets, { recursive: true, mode: 0o700 });
        mkdirSync(join(deviceRoot, "disks"), { recursive: true, mode: 0o700 });
        writeFileSync(privateKey, "fixture-private-key", { mode: 0o600 });
        writeFileSync(publicKey, `ssh-ed25519 ${encodedKey} fixture\n`, { mode: 0o600 });
        writeFileSync(knownHosts, `${address} ssh-ed25519 ${encodedKey} fixture\n`, { mode: 0o600 });
        writeFileSync(join(privateRoot, "incarnation.json"), JSON.stringify({ version: 1, ownerId, backend: "linux-vm", deviceId, incarnationId, createdAt: new Date().toISOString() }));
        const diskPath = join(deviceRoot, "disks", "root.vhdx");
        writeFileSync(diskPath, "owned-root-disk");
        writeBrokerDevices(ownerId, "linux-vm", [{ id: deviceId, ownerId, backend: "linux-vm", provider: "hyper-v", status: "running",
            incarnationId, vmId, vmName: hyperVVmName(ownerId, deviceId, incarnationId), deviceRoot, privateRoot, diskPath,
            guestUsername: "fixture-user", networkAddress: address, sshPrivateKeyPath: privateKey, sshHostPublicKeyPath: publicKey,
            sshKnownHostsPath: knownHosts, sshHostKeyFingerprint: fingerprint }]);
        const networkFile = join(process.env.HOME!, ".ccc", "device-broker-private", "network", "hyper-v.json");
        mkdirSync(dirname(networkFile), { recursive: true });
        writeFileSync(networkFile, JSON.stringify({ version: 1, marker: "ccc-device-lab:hyper-v-network:v1", switchName: "CCC Device Lab",
            switchId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", natName: "CCCDeviceLab", natInstanceId: "fixture-nat",
            prefix: "172.29.0.0/24", gateway: "172.29.0.1", outboundPolicy: "nat", managedNat: true, managedSwitch: false, managedGateway: false,
            allocations: [{ ownerId, deviceId, incarnationId, address, macAddress: "02:11:22:33:44:55", allocatedAt: new Date().toISOString() }] }));
        let native: { status: number | null; stdout: string; stderr: string; error?: string } = { status: 0, stdout: "guest output 한글\n", stderr: "" };
        const operationLock = `${createHash("sha256").update(deviceId).digest("hex").slice(0, 32)}.lock`;
        const commandRunner = vi.fn<FixtureCommandRunner>((command) => {
            expect(command.provider).toBe("hyper-v-ssh");
            expect(command.executable).toBe("/fake/ssh.exe");
            expect(command.args).toContain("StrictHostKeyChecking=yes");
            expect(readdirSync(join(backendRoot(ownerId, "linux-vm"), "operations"))).toContain(operationLock);
            return { ...command, ...native };
        });
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, platform: "win32",
            providerPaths: { "powershell.exe": "/fake/powershell.exe", "ssh.exe": "/fake/ssh.exe" }, commandRunner });
        const baseUrl = await listen(server);
        const tool = (name: string, params: Record<string, unknown> = {}) => fetch(ownerRpcEndpoint(baseUrl, ownerId), {
            method: "POST", headers: ownerRpcHeaders(ownerId), body: JSON.stringify({ method: "broker.device.tool.invoke",
                params: { tool: name, backend: "linux-vm", deviceId, ...params } }),
            signal: AbortSignal.timeout(15000),
        });
        let holder: Awaited<ReturnType<typeof holdDeviceOperationInChild>> | undefined;
        let pending: Promise<Response> | undefined;
        try {
            holder = await holdDeviceOperationInChild(cwd, "linux-vm", deviceId);
            let settled = false;
            pending = tool("device_exec", { command: "printf fixture" }).finally(() => { settled = true; });
            void pending.catch(() => undefined);
            await new Promise(resolve => setTimeout(resolve, 100));
            expect(settled).toBe(false);
            expect(commandRunner).not.toHaveBeenCalled();
            await holder.release();
            const executed = await pending;
            expect(executed.status, JSON.stringify(await executed.clone().json())).toBe(200);
            expect(await executed.json()).toMatchObject({ result: { provider: "hyper-v-ssh", status: 0, stdout: "guest output 한글\n", stderr: "", startsDevices: false } });
            expect(commandRunner).toHaveBeenCalledOnce();
            native.stdout = `42\t123\t${Buffer.from("Guest 한글").toString("base64")}\nTRUNCATED\n`;
            expect(await (await tool("device_window_list")).json()).toEqual({ ok: true, result: { deviceId, tool: "device_window_list", windows: [{ handle: "42", title: "Guest 한글", processId: 123 }], truncated: true } });
            native.stdout = '{"ok":true}';
            expect(await (await tool("device_focus_window", { handle: "42" })).json()).toEqual({ ok: true, result: { deviceId, tool: "device_focus_window", ok: true } });
            native.stdout = '{"error":"window-focus-denied"}';
            const denied = await tool("device_focus_window", { handle: "42" });
            expect(denied.status).toBe(502);
            expect(await denied.json()).toMatchObject({ error: "window-focus-denied", tool: "device_focus_window" });

            const secret = "private-native-output password=fixture-secret";
            native = { status: 255, stdout: secret, stderr: `${privateKey} ${secret}` };
            const failed = await tool("device_window_list"), failure = await failed.json();
            expect(failed.status).toBe(502);
            expect(failure).toMatchObject({ ok: false, error: "hyper-v-linux-guest-provider-failed", tool: "device_window_list",
                execution: { mode: "exec", provider: "hyper-v-ssh", status: 255, stdoutPresent: true, stderrPresent: true, outputRedacted: true } });
            expect(failure.execution).not.toHaveProperty("stdout");
            expect(failure.execution).not.toHaveProperty("stderr");
            expect(failure.execution).not.toHaveProperty("args");
            expect(JSON.stringify(failure)).not.toContain(secret);
            expect(JSON.stringify(failure)).not.toContain(privateKey);
            expect(failure).not.toHaveProperty("receipt");
            expect(failure).not.toHaveProperty("completion");

            native = { status: 0, stdout: '{"ok":true}', stderr: secret, error: `native transport failed at ${privateKey}` };
            const transport = await tool("device_focus_window", { handle: "42" }), transportBody = await transport.json();
            expect(transport.status).toBe(502);
            expect(transportBody).toMatchObject({ error: "hyper-v-linux-guest-provider-failed", tool: "device_focus_window", execution: { outputRedacted: true } });
            expect(JSON.stringify(transportBody)).not.toContain(privateKey);
            expect(JSON.stringify(transportBody)).not.toContain(secret);
            const beforeTrustRefusal = commandRunner.mock.calls.length;
            writeFileSync(knownHosts, `${address} ssh-ed25519 ${Buffer.from("foreign key").toString("base64")} attacker\n`);
            const untrusted = await tool("device_exec", { command: "true" });
            expect(untrusted.status).toBe(409);
            expect(await untrusted.json()).toMatchObject({ error: "hyper-v-linux-ssh-host-identity-invalid" });
            expect(commandRunner).toHaveBeenCalledTimes(beforeTrustRefusal);
            expect(readdirSync(join(backendRoot(ownerId, "linux-vm"), "operations"))).not.toContain(operationLock);

            writeFileSync(knownHosts, `${address} ssh-ed25519 ${encodedKey} fixture\n`);
            holder = await holdDeviceOperationInChild(cwd, "linux-vm", deviceId);
            settled = false;
            pending = tool("device_exec", { command: "true" }).finally(() => { settled = true; });
            void pending.catch(() => undefined);
            await new Promise(resolve => setTimeout(resolve, 100));
            expect(settled).toBe(false);
            writeBrokerDevices(ownerId, "linux-vm", []);
            await holder.release();
            const removed = await pending;
            expect(removed.status).toBe(404);
            expect(await removed.json()).toMatchObject({ ok: false, error: "owner-device-not-found" });
            expect(commandRunner).toHaveBeenCalledTimes(beforeTrustRefusal);
        } finally {
            try { await holder?.release(); }
            finally {
                if (pending) await Promise.allSettled([pending]);
                await close(server);
                cleanupOwner(ownerId);
            }
        }
    });

    it("runs an owner-fenced Hyper-V Windows VM lifecycle through the host broker", async () => {
        const cwd = join(process.env.HOME!, "broker-hyper-v-lifecycle-test");
        mkdirSync(cwd, { recursive: true });
        const ownerId = deviceLabOwnerId(cwd);
        let deviceId = "windows-vm-e2e";
        const vmId = "12345678-1234-1234-1234-123456789abc";
        const snapshotId = "87654321-4321-4321-4321-cba987654321";
        let vmName = "";
        let privateRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "windows-vm", deviceId);
        let deviceRoot = join(privateRoot, "artifacts");
        let diskPath = join(deviceRoot, "disks", "root.vhdx");
        const imageRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "images", "hyper-v");
        const imageProfileRoot = join(imageRoot, "windows-11");
        const imagePath = join(imageProfileRoot, "base.vhdx");
        const sourceImagePath = join(cwd, "windows-11-generalized.vhdx");
        let credentialPath = join(privateRoot, "secrets", "guest.credential.xml");
        let provisioningMediaPath = join(deviceRoot, "disks", "autounattend.iso");
        const uploadPath = join(cwd, "upload.txt");
        const downloadPath = join(cwd, "download.txt");
        const legacyPrivateRoot = privateRoot;
        const staleMarkerPath = join(dirname(diskPath), "stale-operation.txt");
        const staleIncarnationId = "0".repeat(32);
        writeFileSync(sourceImagePath, "fake-vhdx");
        const imageSha256 = createHash("sha256").update("fake-vhdx").digest("hex");
        let expectedNetworkAddress = `172.29.0.${10 + (createHash("sha256").update(`${ownerId}\0${deviceId}\0address`).digest().readUInt32BE(0) % 241)}`;
        writeFileSync(uploadPath, "upload");
        mkdirSync(dirname(staleMarkerPath), { recursive: true });
        writeFileSync(staleMarkerPath, "interrupted-create");
        writeFileSync(join(privateRoot, "incarnation.json"), JSON.stringify({
            version: 1,
            ownerId,
            backend: "windows-vm",
            deviceId,
            incarnationId: staleIncarnationId,
            createdAt: new Date().toISOString(),
        }));
        // A fractional local tick cannot be mistaken for an absolute Unix deadline.
        const monotonicOrigin = performance.now();
        let monotonicOffset = 0;
        const monotonicNow = () => 123.25 + performance.now() - monotonicOrigin + monotonicOffset;
        let advanceLifecycleClocks: (() => void) | null = null;
        const withWallJump = async <Result,>(direction: -1 | 1, operation: () => Promise<Result>): Promise<Result> => {
            let wallNow = Date.now();
            const wallClock = vi.spyOn(Date, "now").mockImplementation(() => wallNow);
            let observations = 0;
            advanceLifecycleClocks = () => { monotonicOffset += 0.125; wallNow += direction * 86_400_000; observations += 1; };
            try {
                const result = await operation();
                expect(observations, "the wall jump occurs inside actual provider dispatch").toBeGreaterThan(0);
                return result;
            } finally { advanceLifecycleClocks = null; wallClock.mockRestore(); }
        };
        let vmState = "Off";
        let vmExists = false;
        let createdVmNotes = "";
        let typedVmCreateCalls = 0;
        const typedVhdPaths: string[] = [];
        const imagePreparationLocks: string[][] = [];
        let sameNameReplacementVmId: string | null = null;
        let observedNativeDiskPath: string | null = diskPath;
        let observedPassThroughDiskNumber: number | null = null;
        let snapshotExists = false;
        let orphanRecoveryCalls = 0;
        let preparedSourcePath = "";
        let networkCleanupFailure: false | "nonzero" | "invalid" | "in-use" = false;
        let guestReadyScrubFailure: false
            | "hyper-v-guest-first-logon-incomplete"
            | "hyper-v-guest-provisioning-not-scrubbed"
            | "powershell-direct-attempt-timeout"
            | "powershell-direct-authentication-failed"
            | "powershell-direct-session-unavailable"
            | "powershell-direct-unavailable"
            | "hyper-v-guest-network-not-ready" = false;
        // The fifth probe-never-returned reason is not one the script can throw: the four above
        // ride the readiness script's own structured failure JSON, while `powershell-direct-timeout`
        // is synthesized by the broker when the readiness command itself times out and emits no
        // JSON at all. Reaching it needs the command to time out, not a reason to be injected.
        let guestReadyCommandTimedOut = false;
        // Mirrors the script's $ScrubConfirmed latch: true for failures thrown BELOW both scrub
        // gates, where the guest is clean and only the media removal or network check failed.
        let guestReadyScrubFailureScrubbed = false;
        let guestReadyScrubFailureDetached = false;
        // Renames the VM in the start observation so the broker's identity gate rejects it.
        // That is one of the two exits between Start-VM and readiness, and it leaves the guest
        // Running with no readiness result at all — the state where a failed containment used
        // to be recorded nowhere.
        let startObservationMismatch = false;
        let startObservationGetVmCount = 0;
        // Lets the post-failure boot diagnostic report a state other than the fixture's own
        // vmState, which is what the containment skip-guard reads.
        let diagnosticStateOverride = "";
        let containmentStopFailure = false;
        let containmentStopLeavesRunning = false;
        let afterNativeStopEffect: (() => void) | null = null;
        let deleteConfirmationFailure = false;
        let snapshotDeleteConfirmationFailure = false;
        let snapshotProviderFailure = false;
        let snapshotOwnershipMismatch = false;
        let snapshotRestoreProviderFailure = false;
        let snapshotRepairResult: "normal" | "invalid" | "timeout" | "count-mismatch" = "normal";
        let observedSnapshotId: string | null = null;
        let observedSnapshotName: string | null = null;
        let restoreRetryJournalObserved = false;
        let guestExecExitCode = 0;
        let focusWindowOutput = '{"ok":true}';
        let windowListOutput = '{"windows":[{"handle":"42","title":"Guest Notes","processId":123}]}';
        let guestDownloadReportedBytes = 6;
        let guestUploadReportedBytes: number | null = null;
        let guestDownloadLostResponse = false;
        let checkpointPolicy: "Disabled" | "ProductionOnly" = "ProductionOnly";
        const commandRunner = vi.fn((command) => {
            advanceLifecycleClocks?.();
            const script = providerScript(command);
            const nativeRequest = nativeLibraryRequest(command);
            if (nativeRequest) {
                if (nativeRequest.operation === "Get-VMDiagnostic") {
                    return {
                        ...command,
                        status: 0,
                        stdout: JSON.stringify({ schemaVersion: 1, operation: "Get-VMDiagnostic", ok: true, items: [{
                            ok: true,
                            vmId,
                            vmName,
                            state: diagnosticStateOverride || vmState,
                            uptimeMs: 60000,
                            generation: 2,
                            secureBootEnabled: true,
                            heartbeatEnabled: true,
                            heartbeatPrimaryStatus: 2,
                            heartbeatSecondaryStatus: 0,
                            integrationServices: [],
                            hardDiskCount: 1,
                            dvdCount: 1,
                            hardDiskControllers: ["scsi"],
                            bootDeviceTypes: ["hard-disk"],
                            bootEntries: [],
                            hardDisks: [],
                            dvdDrives: [],
                            diagnosticComplete: true,
                            diagnosticErrors: [],
                        }] }),
                        stderr: "",
                    };
                }
                if (nativeRequest.operation === "Invoke-Guest") {
                    const action = nativeRequest.action;
                    if (action === "job") {
                        if (guestReadyCommandTimedOut) return { ...command, status: null, stdout: "", timedOut: true };
                        if (!guestReadyScrubFailureScrubbed && typeof guestReadyScrubFailure === "string" && guestReadyScrubFailure.startsWith("powershell-direct-")) {
                            return { ...command, status: 1, stdout: JSON.stringify({ schemaVersion: 1, operation: "Invoke-Guest", ok: false, errorCode: guestReadyScrubFailure }) };
                        }
                        const result = {
                            computerName: "CCC-WIN",
                            addresses: guestReadyScrubFailure === "hyper-v-guest-network-not-ready" ? [] : [expectedNetworkAddress],
                            firstLogonCompleted: guestReadyScrubFailure === "hyper-v-guest-first-logon-incomplete" ? "wrong-incarnation" : nativeRequest.expectedNotes,
                            provisioningSecretsPresent: guestReadyScrubFailure === "hyper-v-guest-provisioning-not-scrubbed",
                        };
                        return { ...command, status: 0, stdout: JSON.stringify({ schemaVersion: 1, operation: "Invoke-Guest", ok: true, items: [{ action: "job", output: JSON.stringify(result) }] }) };
                    }
                    if (action === "download") {
                        mkdirSync(dirname(nativeRequest.localPath!), { recursive: true });
                        writeFileSync(nativeRequest.localPath!, "output");
                        if (guestDownloadLostResponse) {
                            return { ...command, status: null, stdout: "", error: `lost response at ${credentialPath}` };
                        }
                    }
                    const item = action === "exec"
                        ? { action, status: guestExecExitCode, stdout: guestExecExitCode === 0 ? (nativeRequest.command?.includes("CCCWin") ? windowListOutput : nativeRequest.command?.includes("CCCFocus") ? focusWindowOutput : "guest-ok\r\n") : "guest output before exit 7 한글\r\n", stderr: guestExecExitCode === 0 ? "" : "guest-failed" }
                        : action === "mkdir" ? { action }
                            : { action, localPath: nativeRequest.localPath, remotePath: nativeRequest.remotePath, bytes: action === "upload" ? guestUploadReportedBytes ?? statSync(nativeRequest.localPath!).size : guestDownloadReportedBytes };
                    return { ...command, status: 0, stdout: JSON.stringify({ schemaVersion: 1, operation: "Invoke-Guest", ok: true, items: [item] }), stderr: "" };
                }
                if (nativeRequest.operation === "Remove-VMDvdDrive") {
                    return guestReadyScrubFailureScrubbed && !guestReadyScrubFailureDetached
                        ? { ...command, status: 1, stdout: JSON.stringify({ schemaVersion: 1, operation: "Remove-VMDvdDrive", ok: false, errorCode: "dvd-still-attached" }) }
                        : { ...command, status: 0, stdout: JSON.stringify({ schemaVersion: 1, operation: "Remove-VMDvdDrive", ok: true, items: [] }) };
                }
                if (nativeRequest.operation === "Start-VM") vmState = "Running";
                if (nativeRequest.operation === "Stop-VM" && containmentStopFailure) {
                    return { ...command, status: 1, stdout: "", stderr: "simulated containment stop failure" };
                }
                if (nativeRequest.operation === "Stop-VM" && !containmentStopLeavesRunning) vmState = "Off";
                if (nativeRequest.operation === "Stop-VM") afterNativeStopEffect?.();
                if (nativeRequest.operation === "Remove-VM" && !deleteConfirmationFailure) vmExists = false;
                if (nativeRequest.operation === "Remove-HostFiles") {
                    if (typedVmCreateCalls === 0) orphanRecoveryCalls += 1;
                    let removedCount = 0;
                    for (const path of nativeRequest.paths || []) {
                        if (existsSync(path)) {
                            rmSync(path, { force: true });
                            removedCount += 1;
                        }
                    }
                    return { ...command, status: 0, stdout: nativeEnvelope("Remove-HostFiles", [{ removedCount }]), stderr: "" };
                }
                if (nativeRequest.operation === "Restore-VMSnapshot") {
                    if (snapshotRestoreProviderFailure) {
                        snapshotRestoreProviderFailure = false;
                        return { ...command, status: 1, stdout: "", stderr: "simulated restore provider failure" };
                    }
                    if (existsSync(join(deviceRoot, "snapshot-operation.json"))) restoreRetryJournalObserved = true;
                    vmState = "Off";
                }
                if (nativeRequest.operation === "Checkpoint-VM") {
                    if (snapshotProviderFailure) {
                        return { ...command, status: 1, stdout: "", stderr: "simulated checkpoint provider failure" };
                    }
                    snapshotExists = true;
                }
                if (nativeRequest.operation === "Remove-VMSnapshot" && !snapshotDeleteConfirmationFailure) snapshotExists = false;
                const nativeSnapshot = {
                    id: observedSnapshotId ?? snapshotId,
                    name: observedSnapshotName ?? `ccc-${ownerId}-before-install`,
                    vmId,
                    vmName,
                    snapshotType: "Recovery",
                    parentSnapshotId: null,
                    parentSnapshotName: null,
                    creationTimeMilliseconds: 1_700_000_000_000,
                };
                if (nativeRequest.operation === "Checkpoint-VM") {
                    // A host that reports success but names the checkpoint something other than the
                    // owner-scoped name. The legacy path caught this by re-reading the observation.
                    const created = snapshotOwnershipMismatch
                        ? { ...nativeSnapshot, name: "not-the-owner-scoped-name" }
                        : nativeSnapshot;
                    return {
                        ...command,
                        status: 0,
                        stdout: JSON.stringify({ schemaVersion: 1, operation: "Checkpoint-VM", ok: true, items: [created] }),
                        stderr: "",
                    };
                }
                if (nativeRequest.operation === "Get-VMSnapshot") {
                    return {
                        ...command,
                        status: 0,
                        stdout: JSON.stringify({ schemaVersion: 1, operation: "Get-VMSnapshot", ok: true, items: snapshotExists ? [nativeSnapshot] : [] }),
                        stderr: "",
                    };
                }
                if (nativeRequest.operation === "Repair-VMSnapshotState") {
                    if (snapshotRepairResult === "timeout") {
                        return { ...command, status: null, stdout: "", stderr: "", timedOut: true };
                    }
                    if (typeof nativeRequest.snapshotName !== "string") throw new Error("missing snapshot repair name");
                    const candidateExists = snapshotExists
                        && nativeSnapshot.name.toLowerCase() === nativeRequest.snapshotName.toLowerCase();
                    return { ...command, status: 0, stdout: nativeEnvelope("Repair-VMSnapshotState", [{
                        checkpointPolicy: "ProductionOnly", candidateCount: snapshotRepairResult === "invalid" ? 2
                            : snapshotRepairResult === "count-mismatch" ? candidateExists ? 0 : 1 : candidateExists ? 1 : 0,
                    }]), stderr: "" };
                }
                if (nativeRequest.operation === "Get-VHD") {
                    return { ...command, status: 0, stdout: nativeEnvelope("Get-VHD", [{
                        path: nativeRequest.path,
                        vhdFormat: "VHDX",
                        vhdType: "Dynamic",
                        parentPath: null,
                        virtualSizeBytes: 64 * 1024 * 1024 * 1024,
                        fileSizeBytes: 1024,
                    }]), stderr: "" };
                }
                const observedVmId = vmExists
                    ? vmId
                    : nativeRequest.operation === "Get-VM" && nativeRequest.selector?.kind === "name"
                        ? sameNameReplacementVmId
                        : null;
                const observedName = startObservationMismatch && nativeRequest.operation === "Get-VM"
                    && ++startObservationGetVmCount === 2 ? "ccc-renamed-out-of-band" : vmName;
                const items = nativeRequest.operation === "Get-VM"
                    ? observedVmId ? [{
                        id: observedVmId,
                        name: observedName,
                        state: vmState,
                        status: "Operating normally",
                        notes: createdVmNotes,
                        uptimeMilliseconds: 42,
                        generation: 2,
                        checkpointType: checkpointPolicy,
                    }] : []
                    : nativeRequest.operation === "Get-VMHardDiskDrive"
                    ? vmExists && (observedNativeDiskPath !== null || observedPassThroughDiskNumber !== null) ? [{
                        vmId,
                        vmName,
                        path: observedNativeDiskPath,
                        controllerType: "SCSI",
                        controllerNumber: 0,
                        controllerLocation: 0,
                        diskNumber: observedPassThroughDiskNumber,
                    }] : []
                    : nativeRequest.operation === "Get-VMDvdDrive"
                    ? guestReadyScrubFailureScrubbed && !guestReadyScrubFailureDetached ? [{
                        vmId, vmName, path: provisioningMediaPath, controllerType: "SCSI",
                        controllerNumber: 0, controllerLocation: 1,
                    }] : []
                    : [];
                return {
                    ...command,
                    status: 0,
                    stdout: JSON.stringify({ schemaVersion: 1, operation: nativeRequest.operation, ok: true, items }),
                    stderr: "",
                };
            }
            if (script.includes("Start-VM")) vmState = "Running";
            // The containment stop travels this script path, not the native-library one, so the
            // failure injection has to sit here to be reached at all.
            if (script.includes("Stop-VM") && containmentStopFailure) {
                return { ...command, status: 1, stdout: "", stderr: "simulated containment stop failure" };
            }
            if (script.includes("Stop-VM") && !containmentStopLeavesRunning) vmState = "Off";
            const deleting = script.includes("Remove-VM -VM $Vm");
            const snapshotCreate = script.includes("Checkpoint-VM") || script.includes("New-CccVmSnapshot");
            const snapshotRepair = script.includes("Repair-CccVmSnapshotState");
            const snapshotDelete = script.includes("snapshotId = [string]$Snapshot.Id") && script.includes("deleted = $true");
            const snapshotOperation = snapshotCreate || script.includes("Restore-VMSnapshot") || snapshotDelete;
            if (snapshotRestoreProviderFailure && script.includes("Restore-VMSnapshot")) {
                snapshotRestoreProviderFailure = false;
                return { ...command, status: 1, stdout: "", stderr: "simulated restore provider failure" };
            }
            if (script.includes("Restore-VMSnapshot") && existsSync(join(deviceRoot, "snapshot-operation.json"))) {
                restoreRetryJournalObserved = true;
            }
            if (snapshotProviderFailure && snapshotCreate) {
                return { ...command, status: 1, stdout: "", stderr: "simulated checkpoint provider failure" };
            }
            if (snapshotCreate) snapshotExists = true;
            if (snapshotDelete && !snapshotDeleteConfirmationFailure) snapshotExists = false;
            const imagePrepare = script.includes("hyper-v-base-image-profile-conflict");
            if (imagePrepare) preparedSourcePath = script.match(/\$SourceImage = '((?:''|[^'])*)'/)?.[1]?.replaceAll("''", "'") || "";
            const networkSetup = script.includes("New-NetNat -Name $NatName");
            const networkCleanup = isHyperVNetworkCleanupScript(script);
            if (networkCleanup && networkCleanupFailure === "nonzero") {
                return {
                    ...command,
                    args: ["-EncodedCommand", "network-cleanup-host-secret"],
                    status: 1,
                    stdout: "",
                    stderr: "simulated network cleanup failure at C:\\network-cleanup-host-secret",
                    error: "spawn network-cleanup-host-secret",
                };
            }
            if (networkCleanup && networkCleanupFailure === "invalid") {
                return {
                    ...command,
                    args: ["-EncodedCommand", "network-cleanup-invalid-secret"],
                    status: 0,
                    stdout: "malformed network cleanup output",
                    stderr: "host path C:\\network-cleanup-invalid-secret",
                };
            }
            if (networkCleanup && networkCleanupFailure === "in-use") {
                return {
                    ...command,
                    status: 0,
                    stdout: JSON.stringify({ ok: true, removedSwitch: false, removedNat: false, removedGateway: false, alreadyMissing: false, deferred: true, reason: "hyper-v-network-switch-in-use" }),
                    stderr: "",
                };
            }
            const orphanRecovery = script.includes("hyper-v-orphan-vm-ownership-mismatch");
            const vmCreate = script.includes("New-VM");
            if (vmCreate) {
                vmName = script.match(/\$VmName = '((?:''|[^'])*)'/)?.[1]?.replaceAll("''", "'") || "";
                vmExists = true;
                observedNativeDiskPath = diskPath;
            }
            if (orphanRecovery) orphanRecoveryCalls += 1;
            const guestProvision = script.includes("Write-CccIso $IsoFiles $ProvisioningMedia 'CCC_UNATTEND'");
            const guestReady = script.includes("hyper-v-guest-ready-timeout");
            // A boot diagnostic that actually parses, reporting the CURRENT vmState. Previously the
            // fixture returned something invalid, so lastBootCheck carried no diagnostic at all and
            // nothing could observe whether it had been captured before or after containment.
            const guestBootDiagnostic = script.includes("Get-CccGuestBootDiagnosticResult $Vm");
            if (guestBootDiagnostic) {
                return {
                    ...command,
                    status: 0,
                    stdout: JSON.stringify({
                        ok: true,
                        vmId,
                        vmName,
                        state: diagnosticStateOverride || vmState,
                        uptimeMs: 60000,
                        generation: 2,
                        secureBootEnabled: true,
                        heartbeatEnabled: true,
                        heartbeatPrimaryStatus: 2,
                        heartbeatSecondaryStatus: 0,
                        integrationServices: [],
                        hardDiskCount: 1,
                        dvdCount: 1,
                        hardDiskControllers: ["scsi"],
                        bootDeviceTypes: ["hard-disk"],
                        bootEntries: [],
                        hardDisks: [],
                        dvdDrives: [],
                        diagnosticComplete: true,
                        diagnosticErrors: [],
                    }),
                    stderr: "",
                };
            }
            const guestExec = script.includes("Start-Process -FilePath 'powershell.exe'");
            const guestUpload = script.includes("-ToSession $Session");
            const guestDownload = script.includes("hyper-v-guest-download-source-missing")
                && script.includes("[Convert]::FromBase64String");
            const transferLocalPath = script.match(/\$LocalPath = '((?:''|[^'])*)'/)?.[1]?.replaceAll("''", "'") || null;
            if (guestDownload && transferLocalPath) {
                mkdirSync(dirname(transferLocalPath), { recursive: true });
                writeFileSync(transferLocalPath, "output");
            }
            if (imagePrepare) {
                mkdirSync(imageProfileRoot, { recursive: true });
                writeFileSync(imagePath, "fake-vhdx");
            }
            if (vmCreate) {
                mkdirSync(dirname(diskPath), { recursive: true });
                writeFileSync(diskPath, "fake-root-vhdx");
            }
            if (guestProvision) {
                mkdirSync(dirname(credentialPath), { recursive: true });
                writeFileSync(credentialPath, "fake-dpapi-credential");
            }
            if (deleting && !deleteConfirmationFailure) vmExists = false;
            return {
                mode: command.mode,
                provider: command.provider,
                executable: command.executable,
                args: command.args || [],
                status: 0,
                stdout: JSON.stringify(imagePrepare
                    ? { ok: true, profile: "windows-11", imagePath, sha256: imageSha256, sizeBytes: 9, virtualSizeBytes: 64 * 1024 * 1024 * 1024, vhdType: "Dynamic", generation: 2, reused: false }
                    : networkCleanup
                    ? { ok: true, removedSwitch: true, removedNat: true, removedGateway: true, alreadyMissing: false }
                    : orphanRecovery
                    ? { ok: true, recoveredVm: orphanRecoveryCalls === 1, removedDisk: orphanRecoveryCalls === 1 }
                    : networkSetup
                    ? hyperVNetworkObservation(command)
                    : guestReady && guestReadyScrubFailure
                    ? {
                        ok: false,
                        error: "hyper-v-guest-ready-timeout",
                        reason: guestReadyScrubFailure,
                        attempts: 150,
                        // The real script latches this once both scrub gates pass, so it is true for
                        // exactly the failures thrown below them — the network check and the media
                        // removal. Mirroring that here is what lets the media-retained arm be tested
                        // for the case where the guest is clean but its ISO could not be deleted.
                        scrubConfirmed: guestReadyScrubFailureScrubbed,
                        // Latched separately in the real script, after the DVD is actually gone.
                        // A scrubbed guest whose drive could not be detached still has the
                        // plaintext answer file mounted and readable inside it.
                        mediaDetached: guestReadyScrubFailureDetached,
                    }
                    : guestReady
                    ? { ok: true, vmId, vmName, computerName: "CCC-WIN", attempts: 2, networkAddress: expectedNetworkAddress }
                    : guestProvision
                    ? { ok: true, vmId, vmName, guestUsername: `ccc${ownerId.slice(0, 8)}`, credentialPath, unattendPath: provisioningMediaPath }
                    : guestExec
                    ? { ok: true, status: 0, stdout: "guest-ok\r\n", stderr: "" }
                    : guestUpload || guestDownload
                        ? { ok: true, localPath: transferLocalPath, remotePath: guestUpload ? "C:\\ccc\\upload.txt" : "C:\\ccc\\download.txt", bytes: 6 }
                    : snapshotRepair
                    ? { ok: true, checkpointPolicy: "ProductionOnly", candidateCount: snapshotExists ? 1 : 0 }
                    : snapshotOperation
                    ? { ok: true, snapshotId, snapshotName: `ccc-${ownerId}-before-install`, snapshotType: "Recovery", state: vmState, ...(snapshotDelete ? { deleted: !snapshotDeleteConfirmationFailure } : {}) }
                    : { ok: true, vmId, vmName: startObservationMismatch ? "ccc-renamed-out-of-band" : vmName, state: vmState, status: "Operating normally", generation: 2, diskPath, checkpointPolicy, snapshots: snapshotExists ? [{ snapshotId, snapshotName: `ccc-${ownerId}-before-install`, snapshotType: "Recovery" }] : [], ...(deleting ? { deleted: !deleteConfirmationFailure } : {}) }),
                stderr: snapshotOperation
                    ? "host path C:\\snapshot-provider-host-secret"
                    : "",
                // A readiness command that never came back: no structured JSON to parse, so the
                // broker names the cause itself. Spread last so it overrides the stdout and status
                // the branches above chose.
                // Carrying the real wrapper's error text, not just the shape. Without it the case
                // asserts the timeout branch but never pins that a genuine timeout's message
                // cannot satisfy the `/^hyper-v-[a-z0-9-]+$/` allowlist tested just above that
                // branch — which is the thing that would silently reroute it.
                ...(guestReady && guestReadyCommandTimedOut
                    ? { status: null, stdout: "", timedOut: true, error: "device-lab provider wrapper timed out after 1000ms" }
                    : {}),
            };
        });
        configureTypedHyperVNetworkOperations(commandRunner, {
            simulateVmCreate: "until-readback",
            beforeOperation(request) {
                if (request.operation === "Remove-NetNat" && networkCleanupFailure === "nonzero") {
                    return {
                        status: null,
                        stdout: "",
                        stderr: "",
                        error: "hyper-v-network-elevation-request-failed",
                    };
                }
                if (request.operation === "Remove-NetNat" && networkCleanupFailure === "invalid") {
                    return { status: 0, stdout: "malformed network cleanup output", stderr: "" };
                }
                if (request.operation === "Get-VMNetworkAdapter" && networkCleanupFailure === "in-use") {
                    return {
                        status: 0,
                        stdout: JSON.stringify({
                            schemaVersion: 1,
                            operation: "Get-VMNetworkAdapter",
                            ok: true,
                            items: [{
                                vmId,
                                vmName,
                                name: "Network Adapter",
                                switchId: "00000000-0000-0000-0000-000000000001",
                                switchName: "CCC Device Lab",
                                status: "Ok",
                                managementOperatingSystem: false,
                                macAddress: "02155D011A2C",
                                ipAddresses: [],
                            }],
                        }),
                        stderr: "",
                    };
                }
                return null;
            },
            onOperation(request) {
                if (request.operation === "New-VM" && request.vhdPath) {
                    diskPath = request.vhdPath;
                    observedNativeDiskPath = diskPath;
                    deviceRoot = dirname(dirname(diskPath));
                    privateRoot = dirname(deviceRoot);
                    deviceId = privateRoot.split(/[/\\]/).at(-1)!;
                    credentialPath = join(privateRoot, "secrets", "guest.credential.xml");
                    provisioningMediaPath = join(deviceRoot, "disks", "autounattend.iso");
                    expectedNetworkAddress = `172.29.0.${10 + (createHash("sha256").update(`${ownerId}\0${deviceId}\0address`).digest().readUInt32BE(0) % 241)}`;
                }
                if (request.operation === "Get-VHD" && request.path) typedVhdPaths.push(request.path);
                if (request.operation === "Mount-VHD" && request.path) {
                    preparedSourcePath = request.path;
                    imagePreparationLocks.push(readdirSync(join(backendRoot(ownerId, "windows-vm"), "operations")).filter(name => name.endsWith(".lock")));
                }
                if (request.operation === "Set-VM" && request.notes) createdVmNotes = request.notes;
                if (request.operation === "New-VM") {
                    typedVmCreateCalls += 1;
                    vmName = request.name || "";
                    createdVmNotes = request.notes || "";
                    vmExists = true;
                }
            },
        });
        const server = createDeviceBrokerServer({
            cwd,
            host: "127.0.0.1",
            port: 0,
            platform: "win32",
            providerPaths: { "powershell.exe": "/fake/powershell.exe" },
            hyperVMonotonicNow: monotonicNow,
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        const invoke = (params: Record<string, unknown>) => fetch(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify({ method: "broker.command.invoke", params }),
        });
        let activeIncarnationId: string | undefined;
        const invokeTool = (tool: string, params: Record<string, unknown>) => fetch(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool, backend: "windows-vm", deviceId, ...params } }),
        });
        try {
            const created = await withWallJump(1, () => invoke({ backend: "windows-vm", command: "device_create", name: "Windows 한글 VM", profile: "windows-11", sourceImage: sourceImagePath, memoryMb: 4096, cpus: 2 }));
            const createdBody = await created.json();
            expect(created.status, JSON.stringify(createdBody)).toBe(200);
            expect(existsSync(staleMarkerPath)).toBe(true);
            expect(privateRoot).not.toBe(legacyPrivateRoot);
            const admittedDeviceId = deviceId;
            deviceId = createdBody.result.device.id;
            expect(deviceId).toBe(admittedDeviceId);
            expect(deviceId).toMatch(/^windows-vm-[a-f0-9-]{36}$/);
            expect(imagePreparationLocks).toEqual([[`${createHash("sha256").update(deviceId).digest("hex").slice(0, 32)}.lock`]]);
            expect(createdBody).toEqual(expect.objectContaining({
                result: expect.objectContaining({
                    device: expect.objectContaining({ id: deviceId, backend: "windows-vm", provider: "hyper-v", vmId, vmName, status: "stopped", guestProvisioned: true, guestUsername: `ccc${ownerId.slice(0, 8)}`, switchName: "CCC Device Lab", networkAddress: expect.stringMatching(/^172\.29\.0\.(?:[1-9]\d?|1\d\d|2[0-4]\d|250)$/), macAddress: expect.stringMatching(/^02(?::[a-f0-9]{2}){5}$/), outboundPolicy: "nat" }),
                }),
            }));
            expect(createdBody.result.device).not.toHaveProperty("diskPath");
            expect(createdBody.result.device).not.toHaveProperty("deviceRoot");
            expect(JSON.stringify(createdBody)).not.toContain("Ccc!7");
            expect(createdBody.result.device).not.toHaveProperty("incarnationId");
            const incarnationId = JSON.parse(readFileSync(join(privateRoot, "incarnation.json"), "utf8")).incarnationId as string;
            activeIncarnationId = incarnationId;
            expect(incarnationId).toMatch(/^[a-f0-9]{32}$/);
            expect(JSON.parse(readFileSync(join(imageProfileRoot, "manifest.json"), "utf8"))).toEqual(expect.objectContaining({
                version: 3,
                profile: "windows-11",
                catalogId: "user-provided-vhdx",
                imagePath,
                sha256: imageSha256,
                sizeBytes: 9,
                virtualSizeBytes: 64 * 1024 * 1024 * 1024,
            }));
            expect(preparedSourcePath).toMatch(new RegExp(`^${imageProfileRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[/\\\\]\\.source-[a-f0-9]{24}\\.vhdx$`));
            expect(preparedSourcePath).not.toBe(sourceImagePath);
            expect(existsSync(preparedSourcePath)).toBe(false);
            expect(typedVmCreateCalls).toBe(1);
            expect(typedVhdPaths[0]).toBe(preparedSourcePath);
            expect(typedVhdPaths).toContain(imagePath);
            expect(typedVhdPaths).toContain(diskPath);
            expect(readFileSync(diskPath, "utf8")).toBe("fake-vhdx");
            expect(readFileSync(imagePath, "utf8")).toBe("fake-vhdx");
            expect(commandRunner.mock.calls.some(([command]) => providerScript(command).includes("New-VM @VmArgs"))).toBe(false);
            expect(commandRunner.mock.calls.some(([command]) => providerScript(command).includes("$Vhd = Get-VHD -Path $VhdPath"))).toBe(false);
            const callsAfterCreate = commandRunner.mock.calls.length;
            const duplicateCreate = await invoke({ backend: "windows-vm", command: "device_create", deviceId, name: "Windows 한글 VM", profile: "windows-11", memoryMb: 4096, cpus: 2 });
            expect(duplicateCreate.status, JSON.stringify(await duplicateCreate.clone().json())).toBe(400);
            expect(await duplicateCreate.json()).toMatchObject({ error: "vm-create-device-id-not-supported" });
            expect(commandRunner).toHaveBeenCalledTimes(callsAfterCreate);
            const conflictingCreate = await invoke({ backend: "windows-vm", command: "device_create", deviceId, force: true, name: "Windows 한글 VM", profile: "windows-11", memoryMb: 8192, cpus: 2 });
            expect(conflictingCreate.status).toBe(400);
            expect(await conflictingCreate.json()).toMatchObject({ error: "vm-create-device-id-not-supported" });
            expect(commandRunner).toHaveBeenCalledTimes(callsAfterCreate);

            const started = await withWallJump(-1, () => invoke({ backend: "windows-vm", command: "device_start", deviceId }));
            expect(started.status, JSON.stringify(await started.clone().json())).toBe(200);
            expect(await started.json()).toEqual(expect.objectContaining({ result: expect.objectContaining({ device: expect.objectContaining({ status: "running", runtimeState: "Running", bootReady: true }), boot: expect.objectContaining({ ready: true, provider: "hyper-v-powershell-direct" }) }) }));

            // A readiness refusal for an un-scrubbed reason must not leave the guest Running: it
            // still holds a live autologon password and the plaintext answer file. Containment is
            // scoped to exactly these reasons, so the assertion pairs with the timeout case below.
            // waitForBoot:false skipped readiness entirely, and readiness is the ONLY place the
            // provisioning media is removed and the only place containment runs. So this returned
            // 200 success with the guest Running and CCC_UNATTEND still mounted — a DVD carrying
            // the local Administrator password as PlainText — with no failure and nothing reporting
            // it. Rejected now, and no provider call may be made before the rejection.
            const callsBeforeUnsafeWindowsStart = commandRunner.mock.calls.length;
            const unsafeWindowsStart = await invoke({ backend: "windows-vm", command: "device_start", deviceId, waitForBoot: false });
            expect(unsafeWindowsStart.status).toBe(400);
            expect(await unsafeWindowsStart.json()).toEqual(expect.objectContaining({
                error: "windows-vm-bootstrap-requires-boot-wait",
                // A bare code tells a caller that set waitForBoot:false to skip a slow boot nothing
                // about what to do instead.
                detail: expect.stringContaining("bootTimeoutMs"),
            }));
            const unsafeWindowsReboot = await invoke({ backend: "windows-vm", command: "device_reboot", deviceId, waitForBoot: false });
            expect(unsafeWindowsReboot.status).toBe(400);
            expect(commandRunner).toHaveBeenCalledTimes(callsBeforeUnsafeWindowsStart);

            // Containment must request an immediate turn-off, even when guest shutdown hangs.
            const containmentStops = () => commandRunner.mock.calls
                .map((call) => nativeLibraryRequest(call[0]))
                .filter((request) => request?.operation === "Stop-VM" && request.mode === "turn-off" && request.force === true);
            const readinessProbeCount = (from: number) => commandRunner.mock.calls.slice(from)
                .filter(([command]) => {
                    const request = nativeLibraryRequest(command);
                    return request?.operation === "Invoke-Guest" && request.action === "job";
                }).length;
            for (const scrubReason of ["hyper-v-guest-first-logon-incomplete", "hyper-v-guest-provisioning-not-scrubbed"] as const) {
                guestReadyScrubFailure = scrubReason;
                const stopsBefore = containmentStops().length;
                expect(existsSync(provisioningMediaPath), "unsafe guest containment must apply even when the host ISO is absent").toBe(false);
                const refused = await invoke({ backend: "windows-vm", command: "device_start", deviceId, bootTimeoutMs: 1000 });
                const refusedBody = await refused.json();
                expect(JSON.stringify(refusedBody)).toContain(scrubReason);
                expect(vmState, `expected containment to power off the guest for ${scrubReason}`).toBe("Off");
                expect(containmentStops().length, `expected a -TurnOff stop for ${scrubReason}`).toBeGreaterThan(stopsBefore);
                // The boot diagnostic must be captured BEFORE containment. Taken after, every
                // contained case records a post-mortem of a machine we just killed — the exact
                // diagnosability this narrow scope was chosen to preserve. Nothing else in this
                // test can tell the two orderings apart: moving containment back above the
                // diagnostic leaves every other assertion green.
                // Read off the refusal itself, not a follow-up device_status: the fixture flips
                // vmState back to "Running" for any script mentioning Start-VM, and the reconcile
                // script does — the same loose-substring trap as the Stop-VM one above.
                //
                // The pair IS the proof of ordering: the recorded diagnostic saw Running, and
                // containment then drove runtimeState to Off. Move the containment block back above
                // the diagnostic and the recorded state becomes "Off", failing here.
                const refusedDevice = refusedBody?.result?.device;
                expect(refusedDevice?.lastBootCheck?.diagnostic?.state, "diagnostic must predate containment").toBe("Running");
                expect(refusedDevice?.runtimeState, "containment must drive the recorded state Off").toBe("Off");
                expect(refusedBody?.result?.boot?.errorDetail).toMatchObject({ structured: true, status: 1, timedOut: false, stderrBytes: 0 });
                expect(refusedDevice?.lastBootCheck).toMatchObject({ ready: false, error: scrubReason });
                const persisted = JSON.parse(readFileSync(join(backendRoot(ownerId, "windows-vm"), "devices.json"), "utf8"));
                expect(persisted.devices.find((entry: { id: string }) => entry.id === deviceId)?.lastBootCheck)
                    .toMatchObject({ ready: false, error: scrubReason });
                expect(JSON.stringify(refusedBody)).not.toContain('"evidence"');
                expect(JSON.stringify(persisted)).not.toContain('"evidence"');
            }

            // First-boot containment. The two reasons above both require the PowerShell Direct probe
            // to have landed; when it never lands — a stalled OOBE, the most likely way a fresh VM's
            // first start fails — the reason is a transport code and the guest is in its DEFAULT
            // un-scrubbed state. The host cannot ask the guest, but the provisioning ISO still being
            // on disk is durable proof no readiness ever completed, and the ISO is itself the
            // plaintext residue. So a transport failure with the media retained must contain.
            mkdirSync(dirname(provisioningMediaPath), { recursive: true });
            writeFileSync(provisioningMediaPath, "unattend-iso-bytes");
            guestReadyScrubFailure = "powershell-direct-attempt-timeout";
            const firstBootStops = containmentStops().length;
            const neverProbed = await invoke({ backend: "windows-vm", command: "device_start", deviceId, bootTimeoutMs: 1000 });
            const neverProbedBody = await neverProbed.json() as Record<string, any>;
            expect(JSON.stringify(neverProbedBody)).toContain("powershell-direct-attempt-timeout");
            expect(containmentStops().length, "media still on disk means never scrubbed: contain").toBeGreaterThan(firstBootStops);
            expect(vmState).toBe("Off");
            // A failed start that force-stopped the guest DID change the host. Derived from
            // `success` alone this reported false — the envelope telling the caller nothing
            // happened, on the one path whose whole purpose was to make something happen.
            expect(neverProbedBody?.result?.execution?.mutatesHost, "containment mutated the host and must say so").toBe(true);

            // The same first-boot arm reached by a command that never returned rather than a reason
            // that was thrown. This is the dangerous inverse of the debuggable case further down: a
            // timed-out command emits no JSON, so there is no scrub observation to parse, so
            // $ScrubConfirmed is false — and with the ISO still on disk this guest is holding a
            // plaintext Administrator password. It must be contained. Nothing pinned it: the gate
            // makes it structural, but "structural" is what the four other retractions in this
            // series also looked like before they were measured.
            guestReadyScrubFailure = false;
            guestReadyCommandTimedOut = true;
            const timedOutRetainedStops = containmentStops().length;
            // Count the stable non-probe provider work here. Deadline scheduling can permit
            // one more read-only guest probe without changing containment behavior.
            const timedOutRetainedCalls = commandRunner.mock.calls.length;
            const timedOutRetained = await invoke({ backend: "windows-vm", command: "device_start", deviceId, bootTimeoutMs: 1000 });
            const timedOutRetainedBody = await timedOutRetained.json() as Record<string, any>;
            expect(JSON.stringify(timedOutRetainedBody)).toContain("powershell-direct-timeout");
            expect(containmentStops().length, "a timed-out probe with media retained must be contained").toBeGreaterThan(timedOutRetainedStops);
            expect(vmState, "a timed-out probe holding its ISO must be powered off").toBe("Off");
            // Same reason the sibling case above asserts it: a containment that force-stopped the
            // guest changed the host, and an envelope saying otherwise is wrong on the one path
            // whose purpose was to make something happen.
            expect(timedOutRetainedBody?.result?.execution?.mutatesHost, "containment mutated the host and must say so").toBe(true);
            expect(commandRunner.mock.calls.length - timedOutRetainedCalls - readinessProbeCount(timedOutRetainedCalls),
                "a contained device_start costs 10 non-probe provider commands").toBe(10);
            guestReadyCommandTimedOut = false;
            guestReadyScrubFailure = false;

            // A directory at the ISO path makes host cleanup fail after the guest scrub and
            // DVD detach have both been observed. The retained path must not cause containment.
            rmSync(provisioningMediaPath, { force: true });
            mkdirSync(provisioningMediaPath);
            guestReadyScrubFailureScrubbed = true;
            guestReadyScrubFailureDetached = true;
            const scrubbedRetainedStops = containmentStops().length;
            const scrubbedRetainedDetachCalls = commandRunner.mock.calls.filter(([command]) => nativeLibraryRequest(command)?.operation === "Remove-VMDvdDrive").length;
            const mediaCleanupFailed = await invoke({ backend: "windows-vm", command: "device_start", deviceId, bootTimeoutMs: 18000 });
            const mediaCleanupBody = await mediaCleanupFailed.json() as { detail?: string };
            expect(["hyper-v-guest-provisioning-media-delete-failed", "hyper-v-guest-ready-deadline-exceeded"]).toContain(mediaCleanupBody.detail);
            expect(commandRunner.mock.calls.filter(([command]) => nativeLibraryRequest(command)?.operation === "Remove-VMDvdDrive").length)
                .toBeGreaterThan(scrubbedRetainedDetachCalls);
            expect(lstatSync(provisioningMediaPath).isDirectory()).toBe(true);
            expect(containmentStops().length, "a scrubbed guest must not be contained for a failed media cleanup").toBe(scrubbedRetainedStops);
            expect(vmState, "a scrubbed guest stays debuggable even with its media retained").toBe("Running");
            rmSync(provisioningMediaPath, { recursive: true, force: true });
            writeFileSync(provisioningMediaPath, "unattend-iso-bytes");
            // Scrubbed, but the DVD is STILL ATTACHED — an ambiguous attachment or a failed
            // Remove-VMDvdDrive, both of which throw after the scrub latch and before the detach
            // one. The guest is clean in registry and Panther, yet D:\Autounattend.xml is mounted
            // and readable by anything inside it, carrying the local Administrator password in
            // plaintext; the scrub does not remove that account. Vetoing on scrubConfirmed alone
            // stood containment down here, which is why the veto needs both flags.
            guestReadyScrubFailureDetached = false;
            const mountedIsoStops = containmentStops().length;
            const stillMounted = await invoke({ backend: "windows-vm", command: "device_start", deviceId, bootTimeoutMs: 18000 });
            expect(JSON.stringify(await stillMounted.json())).toContain("hyper-v-guest-provisioning-media-detach-failed");
            expect(containmentStops().length, "a mounted answer-file ISO must still be contained").toBeGreaterThan(mountedIsoStops);
            expect(vmState).toBe("Off");

            guestReadyScrubFailureScrubbed = false;
            guestReadyScrubFailureDetached = false;

            // The skip-guard is an exact list, not "anything that is not Running". Hyper-V reports
            // 27 states; Paused, Saved, Starting and Stopping are all guests still holding a
            // mounted answer file, and hyperVStopCommand's own `-ne 'Off'` test would stop them.
            // Loosening the guard to `!== "Running"` would skip containment for every one of them
            // and leave a live DefaultPassword un-contained and unreported.
            for (const liveState of ["Paused", "Saved", "Starting", "Stopping"] as const) {
                diagnosticStateOverride = liveState;
                guestReadyScrubFailure = "hyper-v-guest-provisioning-not-scrubbed";
                const liveStops = containmentStops().length;
                await invoke({ backend: "windows-vm", command: "device_start", deviceId, bootTimeoutMs: 1000 });
                expect(containmentStops().length, `${liveState} is not Off and must still be contained`).toBeGreaterThan(liveStops);
            }
            // And a genuinely powered-off guest is not "contained" by a stop that does nothing.
            // OffCritical counts as off too — missing it would produce the same phantom stop.
            for (const offState of ["Off", "OffCritical"] as const) {
                diagnosticStateOverride = offState;
                guestReadyScrubFailure = "hyper-v-guest-provisioning-not-scrubbed";
                const offStops = containmentStops().length;
                await invoke({ backend: "windows-vm", command: "device_start", deviceId, bootTimeoutMs: 1000 });
                expect(containmentStops().length, `${offState} means there is nothing to contain`).toBe(offStops);
            }
            diagnosticStateOverride = "";
            guestReadyScrubFailure = false;
            await invoke({ backend: "windows-vm", command: "device_start", deviceId });

            // Readiness never runs: the identity gate rejects the start observation, one of the two
            // exits between Start-VM and readiness. The guest is Running with the media still on
            // disk, so containment fires — and when the stop ALSO fails, that has to be reported.
            // It previously was not: both surfaces for scrubContainmentFailed hung off the
            // readiness execution, which is null here, so a failed containment on this exact path
            // reached neither the reply nor device_status. Guest up, ISO mounted, total silence.
            // A dangling ISO symlink still occupies the computed path. statSync would report
            // ENOENT and silently skip both diagnosis and required containment.
            if (process.platform === "win32") writeFileSync(provisioningMediaPath, "unattend-iso-bytes");
            else symlinkSync(join(dirname(provisioningMediaPath), "missing-answer.iso"), provisioningMediaPath);
            startObservationMismatch = true;
            startObservationGetVmCount = 0;
            containmentStopFailure = true;
            const silentPath = await invoke({ backend: "windows-vm", command: "device_start", deviceId, bootTimeoutMs: 1000 });
            const silentBody = JSON.stringify(await silentPath.json());
            expect(silentBody, "a failed containment must never be silent").toContain("scrubContainmentFailed");
            // Asserted on the PERSISTED record too, not just the reply. `toContain` over the whole
            // body is satisfied by the boot.errorDetail copy alone — the same weakness this file
            // already documents 40 lines down — so moving the synthesis below the persistence write
            // would make the record vanish here and still pass. The record is the surface that
            // outlives the reply, and the reply is exactly what gets lost to a caller timeout.
            const silentRecord = JSON.parse(readFileSync(join(backendRoot(ownerId, "windows-vm"), "devices.json"), "utf8")) as { devices: Array<Record<string, any>> };
            expect(silentRecord.devices[0]?.lastBootCheck?.scrubContainmentFailed, "device_status must see the failed containment").toBe(true);
            // The reply half, separately. The record write reads the flag directly, so a body-wide
            // toContain — and even the record assertion above — is satisfied without the reply ever
            // carrying it. Reverting the detail builder to patch only a detail that already exists
            // leaves errorDetail absent on this path, where none exists yet, and that mutant
            // survived both of the assertions above.
            const silentReply = JSON.parse(silentBody) as Record<string, any>;
            expect(silentReply?.result?.device?.lastBootCheck?.diagnostic?.state,
                "pre-readiness containment must record a diagnostic before stopping").toBe("Running");
            expect(silentReply?.result?.boot?.errorDetail?.scrubContainmentFailed, "the reply must carry it too").toBe(true);
            rmSync(provisioningMediaPath, { force: true });
            containmentStopFailure = false;
            startObservationMismatch = false;
            await invoke({ backend: "windows-vm", command: "device_start", deviceId });

            rmSync(provisioningMediaPath, { force: true });

            // The other half of the decision: an ordinary readiness timeout leaves the VM Running
            // on purpose, because powering it off destroys the state needed to diagnose it. Without
            // this, "contain every failure" would satisfy the loop above just as well.
            // All four script-thrown probe-never-returned reasons, not just one. The doc claims
            // this set is pinned by test; listing some of them in prose while asserting only one is
            // the kind of claim this series has already had to retract more than once. These four
            // share a code path — the script's structured failure JSON — so looping is a one-line
            // cost. The fifth reason does not share it, and gets its own case below.
            for (const unknownReason of [
                "powershell-direct-attempt-timeout",
                "powershell-direct-authentication-failed",
                "powershell-direct-session-unavailable",
                "powershell-direct-unavailable",
            ] as const) {
                guestReadyScrubFailure = unknownReason;
                const stopsBeforeTimeout = containmentStops().length;
                const timedOut = await invoke({ backend: "windows-vm", command: "device_start", deviceId, bootTimeoutMs: 1000 });
                expect(JSON.stringify(await timedOut.json())).toContain(unknownReason);
                expect(vmState, `${unknownReason} must stay debuggable, not be powered off`).toBe("Running");
                expect(containmentStops().length, `no containment stop for ${unknownReason}`).toBe(stopsBeforeTimeout);
            }
            // The fifth, reached the only way it can be: the readiness command times out with no
            // output. It belongs to the same class as the four above — the probe never landed, so
            // the reason proves nothing — and must be treated the same way. It was missing from
            // both this file and the doc while sitting in the reader-facing projection allowlist,
            // which is how a reason ends up unreviewed on either side of the boundary.
            guestReadyScrubFailure = false;
            guestReadyCommandTimedOut = true;
            const stopsBeforeCommandTimeout = containmentStops().length;
            // The uncontained half omits the containment transaction.
            const commandTimedOutCalls = commandRunner.mock.calls.length;
            const commandTimedOut = await invoke({ backend: "windows-vm", command: "device_start", deviceId, bootTimeoutMs: 1000 });
            expect(JSON.stringify(await commandTimedOut.json())).toContain("powershell-direct-timeout");
            expect(vmState, "powershell-direct-timeout must stay debuggable, not be powered off").toBe("Running");
            expect(containmentStops().length, "no containment stop for powershell-direct-timeout").toBe(stopsBeforeCommandTimeout);
            expect(commandRunner.mock.calls.length - commandTimedOutCalls - readinessProbeCount(commandTimedOutCalls),
                "an uncontained device_start costs 6 non-probe provider commands").toBe(6);
            guestReadyCommandTimedOut = false;
            // A containment that could not power the guest off must say so. This flag is the only
            // signal that a guest is still live with a hot credential, so silence here would be the
            // same class of invisible failure the whole series exists to remove. The readiness
            // reason must survive too — replacing it would discard the diagnostic that selected
            // the containment path in the first place.
            guestReadyScrubFailure = "hyper-v-guest-provisioning-not-scrubbed";
            containmentStopFailure = true;
            const containmentFailed = await invoke({ backend: "windows-vm", command: "device_start", deviceId, bootTimeoutMs: 1000 });
            const containmentFailedBody = await containmentFailed.json();
            // Asserted on the two writers SEPARATELY. A `toContain("scrubContainmentFailed")` over
            // the whole stringified response is satisfied by errorDetail alone, so deleting the
            // lastBootCheck persistence — the headline fix here — left the suite green. The
            // persisted copy is the one that survives a dropped reply, which is the entire point:
            // the caller's RPC can time out while containment is still running.
            expect(containmentFailedBody?.result?.boot?.errorDetail?.scrubContainmentFailed).toBe(true);
            // And on DISK, which is the actual claim: the reply can be dropped when the caller's
            // RPC times out while containment is still running, so the persisted record is what an
            // operator reads afterwards. Asserting `toContain("scrubContainmentFailed")` over the
            // whole response was satisfied by errorDetail alone, so deleting the persistence — the
            // headline fix of this commit — left the suite green.
            const persisted = JSON.parse(readFileSync(join(backendRoot(ownerId, "windows-vm"), "devices.json"), "utf8")) as {
                devices: Array<{ id?: string; lastBootCheck?: { error?: string; scrubContainmentFailed?: boolean } }>;
            };
            const persistedDevice = persisted.devices.find((entry) => entry.id === deviceId);
            expect(persistedDevice?.lastBootCheck?.scrubContainmentFailed).toBe(true);
            expect(persistedDevice?.lastBootCheck?.error).toBe("hyper-v-guest-provisioning-not-scrubbed");
            expect(vmState).toBe("Running");
            containmentStopFailure = false;

            // Native Stop-VM success does not prove that its final owned VM observation is Off.
            containmentStopLeavesRunning = true;
            const unconfirmedStopsBefore = containmentStops().length;
            const unconfirmedCallsBefore = commandRunner.mock.calls.length;
            const unconfirmed = await (await invoke({ backend: "windows-vm", command: "device_start", deviceId, bootTimeoutMs: 1000 })).json();
            const unconfirmedAddedCalls = commandRunner.mock.calls.length - unconfirmedCallsBefore;
            const unconfirmedProbeCalls = readinessProbeCount(unconfirmedCallsBefore);
            // Running journal recovery observes attachments (3), start reads before/after (2),
            // diagnosis reads once, and containment reads/requests stop/reads (3).
            const unconfirmedNonProbeOperations = commandRunner.mock.calls.slice(unconfirmedCallsBefore)
                .map(([command]) => nativeLibraryRequest(command))
                .filter((request) => !(request?.operation === "Invoke-Guest" && request.action === "job"))
                .map((request) => request?.operation);
            expect(unconfirmedNonProbeOperations).toEqual([
                "Get-VM", "Get-VMHardDiskDrive", "Get-VMDvdDrive",
                "Get-VM", "Get-VM", "Get-VMDiagnostic", "Get-VM", "Stop-VM", "Get-VM",
            ]);
            expect(unconfirmedAddedCalls - unconfirmedProbeCalls).toBe(9);
            expect(unconfirmedProbeCalls).toBeGreaterThanOrEqual(1);
            expect(unconfirmedProbeCalls).toBeLessThanOrEqual(2);
            expect(unconfirmed?.result?.boot?.error).toBe("hyper-v-guest-provisioning-not-scrubbed");
            expect(unconfirmed?.result?.boot?.errorDetail?.scrubContainmentFailed).toBe(true);
            expect(unconfirmed?.result?.device?.runtimeState).toBe("Running");
            const unconfirmedPersisted = JSON.parse(readFileSync(join(backendRoot(ownerId, "windows-vm"), "devices.json"), "utf8")) as {
                devices: Array<{ id?: string; runtimeState?: string; lastBootCheck?: { error?: string; scrubContainmentFailed?: boolean } }>;
            };
            const unconfirmedDevice = unconfirmedPersisted.devices.find((entry) => entry.id === deviceId);
            expect(unconfirmedDevice?.lastBootCheck?.error).toBe("hyper-v-guest-provisioning-not-scrubbed");
            expect(unconfirmedDevice?.lastBootCheck?.scrubContainmentFailed).toBe(true);
            expect(unconfirmedDevice?.runtimeState).toBe("Running");
            expect(vmState).toBe("Running");
            const unconfirmedStopIndex = commandRunner.mock.calls.findIndex(([command], index) => index >= unconfirmedCallsBefore && nativeLibraryRequest(command)?.operation === "Stop-VM");
            expect(unconfirmedStopIndex).toBeGreaterThanOrEqual(unconfirmedCallsBefore);
            expect(await commandRunner.mock.results[unconfirmedStopIndex]?.value).toMatchObject({ status: 0 });
            expect(containmentStops().length - unconfirmedStopsBefore, "an unconfirmed stop must not be replayed").toBe(1);
            containmentStopLeavesRunning = false;

            // And it is absent, not `false`, when containment worked — its presence always means
            // something needs attention.
            const containmentOk = await (await invoke({ backend: "windows-vm", command: "device_start", deviceId, bootTimeoutMs: 1000 })).json();
            expect(JSON.stringify(containmentOk)).not.toContain("scrubContainmentFailed");
            const persistedOk = JSON.parse(readFileSync(join(backendRoot(ownerId, "windows-vm"), "devices.json"), "utf8")) as {
                devices: Array<{ id?: string; lastBootCheck?: { scrubContainmentFailed?: boolean } }>;
            };
            expect(persistedOk.devices.find((entry) => entry.id === deviceId)?.lastBootCheck?.scrubContainmentFailed).toBeUndefined();
            expect(vmState).toBe("Off");

            guestReadyScrubFailure = false;
            await invoke({ backend: "windows-vm", command: "device_start", deviceId });

            const operationPath = join(deviceRoot, "operation.json");
            mkdirSync(dirname(diskPath), { recursive: true });
            writeFileSync(operationPath, JSON.stringify({ version: 1, operationId: snapshotId, ownerId, deviceId, incarnationId, command: "device_delete", vmId, vmName, diskPath, startedAt: new Date().toISOString() }));
            const previewArtifact = join(deviceRoot, "dry-run-artifact.txt");
            writeFileSync(previewArtifact, "owned artifact");
            const previewOwnerPath = join(backendRoot(ownerId, "windows-vm"), "devices.json");
            const previewNetworkPath = join(process.env.HOME!, ".ccc", "device-broker-private", "network", "hyper-v.json");
            const previewOwnerBytes = readFileSync(previewOwnerPath);
            const previewNetworkBytes = readFileSync(previewNetworkPath);
            const previewJournalBytes = readFileSync(operationPath);
            const previewDiskBytes = readFileSync(diskPath);
            const previewVmState = vmState;
            expect(vmExists).toBe(true);
            const pendingDeletePreview = await invoke({ backend: "windows-vm", command: "device_stop", deviceId, dryRun: true });
            expect(pendingDeletePreview.status, JSON.stringify(await pendingDeletePreview.clone().json())).toBe(200);
            expect(await pendingDeletePreview.json()).toMatchObject({ ok: true, result: { invoked: false, dryRun: true, execution: { mode: "dry-run", mutatesHost: false } } });
            expect(vmExists).toBe(true);
            expect(vmState).toBe(previewVmState);
            expect(readFileSync(diskPath)).toEqual(previewDiskBytes);
            expect(readFileSync(previewArtifact, "utf8")).toBe("owned artifact");
            expect(readFileSync(previewNetworkPath)).toEqual(previewNetworkBytes);
            expect(readFileSync(operationPath)).toEqual(previewJournalBytes);
            expect(readFileSync(previewOwnerPath)).toEqual(previewOwnerBytes);
            writeFileSync(operationPath, JSON.stringify({ version: 1, operationId: snapshotId, ownerId, deviceId, incarnationId, command: "device_stop", vmId, vmName, diskPath, startedAt: new Date().toISOString() }));
            const validOperationBytes = readFileSync(operationPath, "utf8");
            writeFileSync(operationPath, JSON.stringify({ ...JSON.parse(validOperationBytes), incarnationId: "f".repeat(32), vmName: hyperVVmName(ownerId, deviceId, "f".repeat(32)) }));
            const callsBeforeStaleLifecycle = commandRunner.mock.calls.length;
            const staleLifecycleWithJournal = await invoke({ backend: "windows-vm", command: "device_start", deviceId });
            expect(staleLifecycleWithJournal.status).toBe(409);
            expect(await staleLifecycleWithJournal.json()).toEqual(expect.objectContaining({ error: "hyper-v-operation-incarnation-conflict" }));
            expect(existsSync(operationPath)).toBe(true);
            expect(commandRunner).toHaveBeenCalledTimes(callsBeforeStaleLifecycle);
            writeFileSync(operationPath, validOperationBytes);
            const status = await withWallJump(1, () => invoke({ backend: "windows-vm", command: "device_status", deviceId }));
            expect(status.status, JSON.stringify(await status.clone().json())).toBe(200);
            // Looking at a machine never repeats what was interrupted: the user may use it by now.
            expect(await status.json()).toEqual(expect.objectContaining({ result: expect.objectContaining({ device: expect.objectContaining({ vmId, runtimeState: "Running" }) }) }));
            expect(commandRunner.mock.calls.slice(callsBeforeStaleLifecycle).some(([command]) => {
                if (!command.input) return false;
                try {
                    const request = nativeLibraryRequest(command);
                    return request?.operation === "Stop-VM"
                        && request.expectedName === vmName
                        && request.expectedNotes === createdVmNotes;
                } catch {
                    return false;
                }
            })).toBe(false);
            expect(existsSync(operationPath)).toBe(false);

            vmState = "Off";
            writeFileSync(operationPath, JSON.stringify({ version: 1, operationId: snapshotId, ownerId, deviceId, incarnationId, command: "device_start", vmId, vmName, diskPath, startedAt: new Date().toISOString() }));
            const callsBeforeStartReconciliation = commandRunner.mock.calls.length;
            const reconciledStart = await invoke({ backend: "windows-vm", command: "device_status", deviceId });
            expect(reconciledStart.status, JSON.stringify(await reconciledStart.clone().json())).toBe(200);
            expect(commandRunner.mock.calls.slice(callsBeforeStartReconciliation).some(([command]) => {
                const request = nativeLibraryRequest(command);
                return request?.operation === "Start-VM"
                    && request.expectedName === vmName
                    && request.expectedNotes === createdVmNotes;
            })).toBe(false);
            expect(existsSync(operationPath)).toBe(false);
            vmState = "Running";

            observedNativeDiskPath = null;
            writeFileSync(operationPath, JSON.stringify({ version: 1, operationId: snapshotId, ownerId, deviceId, incarnationId, command: "device_stop", vmId, vmName, diskPath, startedAt: new Date().toISOString() }));
            const zeroDiskResidue = await invoke({ backend: "windows-vm", command: "device_status", deviceId });
            expect(zeroDiskResidue.status, JSON.stringify(await zeroDiskResidue.clone().json())).toBe(200);
            expect(existsSync(operationPath)).toBe(false);

            observedNativeDiskPath = join(cwd, "foreign-attached.vhdx");
            writeFileSync(operationPath, JSON.stringify({ version: 1, operationId: snapshotId, ownerId, deviceId, incarnationId, command: "device_stop", vmId, vmName, diskPath, startedAt: new Date().toISOString() }));
            const foreignDiskResidue = await invoke({ backend: "windows-vm", command: "device_status", deviceId });
            expect(foreignDiskResidue.status).toBe(502);
            expect(await foreignDiskResidue.json()).toEqual(expect.objectContaining({ error: "hyper-v-state-reconciliation-invalid-result" }));
            expect(existsSync(operationPath)).toBe(true);
            rmSync(operationPath, { force: true });

            observedNativeDiskPath = null;
            observedPassThroughDiskNumber = 7;
            writeFileSync(operationPath, JSON.stringify({ version: 1, operationId: snapshotId, ownerId, deviceId, incarnationId, command: "device_delete", vmId, vmName, diskPath, startedAt: new Date().toISOString() }));
            const removeCallsBeforePassThroughConflict = commandRunner.mock.calls.filter(([command]) => {
                if (!command.input) return false;
                try {
                    return JSON.parse(command.input).operation === "Remove-VM";
                } catch {
                    return false;
                }
            }).length;
            const passThroughDiskResidue = await invoke({ backend: "windows-vm", command: "device_status", deviceId });
            expect(passThroughDiskResidue.status).toBe(502);
            expect(await passThroughDiskResidue.json()).toEqual(expect.objectContaining({ error: "hyper-v-delete-reconciliation-invalid-result" }));
            expect(existsSync(operationPath)).toBe(true);
            expect(commandRunner.mock.calls.filter(([command]) => {
                if (!command.input) return false;
                try {
                    return JSON.parse(command.input).operation === "Remove-VM";
                } catch {
                    return false;
                }
            })).toHaveLength(removeCallsBeforePassThroughConflict);
            rmSync(operationPath, { force: true });
            observedPassThroughDiskNumber = null;
            observedNativeDiskPath = diskPath;

            const guestExec = await invokeTool("device_exec", { command: "Write-Output guest-ok" });
            expect(guestExec.status, JSON.stringify(await guestExec.clone().json())).toBe(200);
            expect(await guestExec.json()).toEqual(expect.objectContaining({ result: expect.objectContaining({ provider: "hyper-v-powershell-direct", stdout: "guest-ok\r\n", status: 0 }) }));

            const beforeInvalidGesture = commandRunner.mock.calls.length;
            expect((await invokeTool("device_drag", {x1:0,y1:0,x2:10,y2:10,durationMs:0})).status).toBe(400);
            expect((await invokeTool("device_focus_window", {handle:"42;id"})).status).toBe(400);
            expect(commandRunner.mock.calls).toHaveLength(beforeInvalidGesture);
            const noFrameDrag = await invokeTool("device_drag", {x1:0,y1:0,x2:10,y2:10});
            expect(noFrameDrag.status).toBe(409);
            expect(await noFrameDrag.json()).toMatchObject({error:"hyper-v-console-screenshot-required"});
            const dragFrameKey = hyperVConsoleFrameKey(ownerId, "windows-vm", deviceId);
            rememberHyperVConsoleFrame(dragFrameKey, {incarnationId:"f".repeat(32),width:640,height:480,nativeWidth:1280,nativeHeight:960,capturedAt:new Date().toISOString()});
            const staleDrag = await invokeTool("device_drag", {x1:0,y1:0,x2:10,y2:10});
            expect(staleDrag.status).toBe(409);
            expect(await staleDrag.json()).toMatchObject({error:"hyper-v-console-screenshot-required"});
            expect(commandRunner.mock.calls).toHaveLength(beforeInvalidGesture);
            rememberHyperVConsoleFrame(dragFrameKey, {incarnationId:activeIncarnationId!,width:640,height:480,nativeWidth:1280,nativeHeight:960,capturedAt:new Date().toISOString()});
            try {
                const beforeOffscreen = commandRunner.mock.calls.length;
                const offscreenDrag = await invokeTool("device_drag", {x1:0,y1:0,x2:640,y2:10});
                expect(offscreenDrag.status).toBe(400);
                expect(await offscreenDrag.json()).toMatchObject({error:"hyper-v-console-pixel-invalid"});
                expect(commandRunner.mock.calls).toHaveLength(beforeOffscreen);
                const dragResult = await invokeTool("device_drag", {x1:1,y1:2,x2:639,y2:479});
                expect(dragResult.status, JSON.stringify(await dragResult.clone().json())).toBe(200);
                expect(commandRunner.mock.calls.map(([command]) => nativeLibraryRequest(command)).filter(Boolean))
                    .toContainEqual(expect.objectContaining({operation:"Send-VMConsoleInput",action:"drag",x:1,y:2,x2:639,y2:479,durationMs:700,nativeWidth:1280,nativeHeight:960,expectedNotes:createdVmNotes}));
            } finally { forgetHyperVConsoleFrame(dragFrameKey); }
            const focused = await invokeTool("device_focus_window", {handle:"42"});
            expect(focused.status, JSON.stringify(await focused.clone().json())).toBe(200);
            expect(await focused.json()).toMatchObject({result:{tool:"device_focus_window",ok:true}});
            focusWindowOutput = '{"error":"window-focus-denied"}';
            const deniedFocus = await invokeTool("device_focus_window", {handle:"42"});
            expect(deniedFocus.status).toBe(502);
            expect(await deniedFocus.json()).toMatchObject({error:"window-focus-denied"});

            const windows = await invokeTool("device_window_list", {});
            expect(windows.status, JSON.stringify(await windows.clone().json())).toBe(200);
            expect(await windows.json()).toMatchObject({result:{tool:"device_window_list", windows:[{handle:"42",title:"Guest Notes",processId:123}]}});
            const beforeShortWindowList = commandRunner.mock.calls.length;
            expect((await invokeTool("device_window_list", {helperTimeoutMs:1000})).status).toBe(400);
            expect(commandRunner.mock.calls).toHaveLength(beforeShortWindowList);
            windowListOutput = '{"error":"window-list-session-changed"}';
            const changedSession = await invokeTool("device_window_list", {});
            expect(changedSession.status).toBe(502);
            expect(await changedSession.json()).toMatchObject({error:"window-list-session-changed"});
            windowListOutput = 'invalid';
            expect((await invokeTool("device_window_list", {})).status).toBe(502);
            windowListOutput = '{"windows":[]}';
            expect(await (await invokeTool("device_window_list", {})).json()).toMatchObject({result:{windows:[]}});

            guestExecExitCode = 7;
            const failedGuestExec = await invokeTool("device_exec", { command: "exit 7" });
            expect(failedGuestExec.status).toBe(422);
            expect(await failedGuestExec.json()).toEqual(expect.objectContaining({
                error: "hyper-v-guest-command-failed",
                result: expect.objectContaining({ provider: "hyper-v-powershell-direct", status: 7, stdout: "guest output before exit 7 한글\r\n", stderr: "guest-failed" }),
            }));
            const failedWindowList = await invokeTool("device_window_list", {});
            expect(failedWindowList.status).toBe(422);
            expect(await failedWindowList.json()).toMatchObject({ error: "hyper-v-guest-command-failed", tool: "device_window_list",
                result: { status: 7, stdout: "guest output before exit 7 한글\r\n", stderr: "guest-failed" } });
            const failedFocus = await invokeTool("device_focus_window", { handle: "42" });
            expect(failedFocus.status).toBe(422);
            expect(await failedFocus.json()).toMatchObject({ error: "hyper-v-guest-command-failed", tool: "device_focus_window",
                result: { status: 7, stdout: "guest output before exit 7 한글\r\n", stderr: "guest-failed" } });
            guestExecExitCode = 0;

            const callsBeforeUpload = commandRunner.mock.calls.length;
            const uploaded = await invokeTool("device_upload", { localPath: uploadPath, remotePath: "C:\\ccc\\upload.txt" });
            expect(uploaded.status).toBe(200);
            expect(await uploaded.json()).toEqual(expect.objectContaining({ result: expect.objectContaining({ provider: "hyper-v-powershell-direct", bytes: 6 }) }));
            expect(commandRunner.mock.calls.slice(callsBeforeUpload).map(([command]) => nativeLibraryRequest(command)?.action)).toEqual(["mkdir", "upload"]);

            guestUploadReportedBytes = 7;
            const mismatchedUpload = await invokeTool("device_upload", { localPath: uploadPath, remotePath: "C:\\ccc\\upload.txt" });
            expect(mismatchedUpload.status).toBe(502);
            expect(await mismatchedUpload.json()).toMatchObject({ ok: false, error: "hyper-v-guest-upload-invalid-result" });
            expect(readFileSync(uploadPath, "utf8")).toBe("upload");
            expect(readdirSync(join(privateRoot, "transfers"))).toEqual([]);
            guestUploadReportedBytes = null;

            const largeUploadPath = join(cwd, "packaged-node.exe");
            writeFileSync(largeUploadPath, Buffer.alloc(16 * 1024 * 1024 + 1));
            const largeUpload = await invokeTool("device_upload", { localPath: largeUploadPath, remotePath: "C:\\ccc\\node.exe", maxFileBytes: 128 * 1024 * 1024 });
            expect(largeUpload.status, JSON.stringify(await largeUpload.clone().json())).toBe(200);

            const downloaded = await invokeTool("device_download", { remotePath: "C:\\ccc\\download.txt", localPath: downloadPath });
            expect(downloaded.status).toBe(200);
            expect(await downloaded.json()).toEqual(expect.objectContaining({ result: expect.objectContaining({ provider: "hyper-v-powershell-direct", remotePath: "C:\\ccc\\download.txt" }) }));

            guestDownloadReportedBytes = 7;
            const rejectedDownloadPath = join(cwd, "download-mismatch.txt");
            const mismatchedDownload = await invokeTool("device_download", { remotePath: "C:\\ccc\\download.txt", localPath: rejectedDownloadPath });
            expect(mismatchedDownload.status).toBe(502);
            expect(await mismatchedDownload.json()).toEqual(expect.objectContaining({ error: "hyper-v-guest-download-invalid-artifact" }));
            expect(existsSync(rejectedDownloadPath)).toBe(false);
            guestDownloadReportedBytes = 6;

            guestDownloadLostResponse = true;
            const lostDownloadPath = join(cwd, "download-lost.txt");
            const callsBeforeLostDownload = commandRunner.mock.calls.length;
            const lostDownload = await invokeTool("device_download", { remotePath: "C:\\ccc\\download.txt", localPath: lostDownloadPath });
            expect(lostDownload.status).toBe(502);
            const lostBody = await lostDownload.json();
            expect(lostBody).toEqual(expect.objectContaining({ error: "hyper-v-guest-provider-failed" }));
            expect(JSON.stringify(lostBody)).not.toContain(credentialPath);
            expect(existsSync(lostDownloadPath)).toBe(false);
            expect(readdirSync(join(privateRoot, "downloads"))).toEqual([]);
            expect(commandRunner.mock.calls.slice(callsBeforeLostDownload).map(([command]) => nativeLibraryRequest(command)?.action)).toEqual(["download"]);
            guestDownloadLostResponse = false;

            // Preserve the failed power-transaction receipt when the successful native
            // stop exhausts its deadline before the final observation can complete.
            const lateStateFile = join(backendRoot(ownerId, "windows-vm"), "devices.json");
            const lateState = JSON.parse(readFileSync(lateStateFile, "utf8"));
            Object.assign(lateState.devices.find((device: {id: string}) => device.id === deviceId), {status: "running", runtimeState: "Running"});
            writeFileSync(lateStateFile, JSON.stringify(lateState));
            vmState = "Running";
            const lateBeforeState = readFileSync(lateStateFile, "utf8"), lateBeforeCalls = commandRunner.mock.calls.length;
            let lateWallNow = Date.now();
            const lateClock = vi.spyOn(Date, "now").mockImplementation(() => lateWallNow);
            afterNativeStopEffect = () => {monotonicOffset += 200_000; lateWallNow -= 86_400_000;};
            try {
                const lateCleanup = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {method: "POST", headers: ownerRpcHeaders(ownerId),
                    body: JSON.stringify({method: "broker.cleanup.owner", params: {backend: "windows-vm"}})});
                expect(lateCleanup.status).toBe(200);
                expect(await lateCleanup.json()).toMatchObject({ok: false, result: {changedDevices: 0, failed: 1,
                    results: [{devices: [{deviceId, stop: {attempted: true, ok: false, execution: {provider: "hyper-v", status: 1,
                        error: "hyper-v-lifecycle-timeout", timedOut: true}}}]}]}});
                expect(vmState).toBe("Off");
                expect(readFileSync(lateStateFile, "utf8")).toBe(lateBeforeState);
                expect(JSON.parse(readFileSync(operationPath, "utf8"))).toMatchObject({command: "device_stop", vmId, vmName});
                const lateCalls = commandRunner.mock.calls.slice(lateBeforeCalls);
                const lateStopIndex = lateCalls.findIndex(([command]) => nativeLibraryRequest(command)?.operation === "Stop-VM");
                expect(lateStopIndex).toBeGreaterThanOrEqual(0);
                expect(await commandRunner.mock.results[lateBeforeCalls + lateStopIndex]?.value).toMatchObject({status: 0});
                expect(lateCalls.filter(([command]) => nativeLibraryRequest(command)?.operation === "Stop-VM")).toHaveLength(1);
                expect(lateCalls.slice(lateStopIndex + 1)).toEqual([]);
            } finally {afterNativeStopEffect = null; lateClock.mockRestore();}
            const lateRecovered = await invoke({backend: "windows-vm", command: "device_status", deviceId});
            expect(lateRecovered.status, JSON.stringify(await lateRecovered.clone().json())).toBe(200);
            expect(existsSync(operationPath)).toBe(false);

            // Settling an interrupted stop can commit before a later, independent journal
            // refuses the new operation. Owner cleanup must report that actual commit.
            const replayStateFile = join(backendRoot(ownerId, "windows-vm"), "devices.json");
            const replayState = JSON.parse(readFileSync(replayStateFile, "utf8"));
            Object.assign(replayState.devices.find((device: { id: string }) => device.id === deviceId), {status: "running", runtimeState: "Running"});
            writeFileSync(replayStateFile, JSON.stringify(replayState));
            vmState = "Running";
            writeFileSync(operationPath, JSON.stringify({version: 1, operationId: snapshotId, ownerId, deviceId, incarnationId,
                command: "device_stop", vmId, vmName, diskPath, startedAt: new Date().toISOString()}));
            const invalidSnapshotPath = join(deviceRoot, "snapshot-operation.json");
            writeFileSync(invalidSnapshotPath, "{invalid-snapshot-journal");
            const replayCallsBefore = commandRunner.mock.calls.length;
            const replayThenRefusal = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {method: "POST", headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({method: "broker.cleanup.owner", params: {backend: "windows-vm"}})});
            expect(replayThenRefusal.status).toBe(200);
            expect(await replayThenRefusal.json()).toMatchObject({ok: false, result: {changedDevices: 1, failed: 1,
                results: [{devices: [{deviceId, changed: true, stop: {attempted: false, ok: false}}]}]}});
            expect(JSON.parse(readFileSync(replayStateFile, "utf8")).devices.find((device: { id: string }) => device.id === deviceId))
                .toMatchObject({status: "running", runtimeState: "Running"});
            expect(vmState).toBe("Running");
            expect(existsSync(operationPath)).toBe(false);
            expect(readFileSync(invalidSnapshotPath, "utf8")).toBe("{invalid-snapshot-journal");
            expect(commandRunner.mock.calls.slice(replayCallsBefore).filter(([command]) => nativeLibraryRequest(command)?.operation === "Stop-VM")).toHaveLength(0);
            rmSync(invalidSnapshotPath);

            for (const caller of ["ordinary", "owner-cleanup"] as const) {
                // The typed provider accepted Stop-VM, but the owned VM still runs. Both
                // callers must retain the same pending operation rather than publish stopped.
                const stateFile = join(backendRoot(ownerId, "windows-vm"), "devices.json");
                const fixtureState = JSON.parse(readFileSync(stateFile, "utf8"));
                const fixtureDevice = fixtureState.devices.find((device: { id: string }) => device.id === deviceId);
                Object.assign(fixtureDevice, {status: "running", runtimeState: "Running"});
                writeFileSync(stateFile, JSON.stringify(fixtureState));
                vmState = "Running";
                containmentStopLeavesRunning = true;
                const beforeState = readFileSync(stateFile, "utf8"), beforeDisk = readFileSync(diskPath);
                const networkPath = join(process.env.HOME!, ".ccc", "device-broker-private", "network", "hyper-v.json");
                const beforeNetwork = readFileSync(networkPath, "utf8"), beforeCalls = commandRunner.mock.calls.length;
                const unconfirmedStop = caller === "ordinary"
                    ? await invoke({backend: "windows-vm", command: "device_stop", deviceId})
                    : await fetch(ownerRpcEndpoint(baseUrl, ownerId), {method: "POST", headers: ownerRpcHeaders(ownerId),
                        body: JSON.stringify({method: "broker.cleanup.owner", params: {backend: "windows-vm"}})});
                const unconfirmedBody = await unconfirmedStop.json();
                expect(unconfirmedStop.status).toBe(caller === "ordinary" ? 502 : 200);
                expect(unconfirmedBody).toMatchObject(caller === "ordinary"
                    ? {ok: false, error: "provider-command-failed"}
                    : {ok: false, result: {changedDevices: 0, failed: 1, results: [{devices: [{stop: {attempted: true, ok: false}}]}]}});
                expect(readFileSync(stateFile, "utf8")).toBe(beforeState);
                expect(readFileSync(diskPath)).toEqual(beforeDisk);
                expect(readFileSync(networkPath, "utf8")).toBe(beforeNetwork);
                expect(JSON.parse(readFileSync(operationPath, "utf8"))).toMatchObject({command: "device_stop", vmId, vmName});
                const added = commandRunner.mock.calls.slice(beforeCalls).map(([command]) => nativeLibraryRequest(command));
                expect(added.filter(request => request?.operation === "Stop-VM")).toHaveLength(1);
                expect(added.some(request => ["Remove-VM", "Remove-HostFiles", "Remove-NetNat", "Remove-VMSwitch"].includes(request?.operation || ""))).toBe(false);
                if (caller === "owner-cleanup") expect(Object.keys(unconfirmedBody.result.results[0].devices[0].stop).sort()).toEqual(["attempted", "execution", "ok"]);
                containmentStopLeavesRunning = false;
                const recovered = await invoke({backend: "windows-vm", command: "device_status", deviceId});
                expect(recovered.status, JSON.stringify(await recovered.clone().json())).toBe(200);
                expect(vmState).toBe("Running");
                expect(existsSync(operationPath)).toBe(false);
            }

            // The same normalized cleanup clock also guards a physical lease in a mixed
            // request; comparing its local deadline with Unix time would refuse release.
            const mixedPhysicalId = "mixed-cleanup-physical", mixedSerial = "USB-MIXED-CLEANUP";
            const mixedPhysicalRoot = writeBrokerDevices(ownerId, "android-device", [{
                id: mixedPhysicalId, backend: "android-device", physical: true, serial: mixedSerial,
                status: "attached", leaseClaimId: "mixed-claim", leaseClaimNonce: "mixed-nonce",
            }]);
            const mixedLeaseFile = join(process.env.HOME!, ".ccc", "devices", "physical-leases", "android-device", "locks", `${mixedSerial}.json`);
            mkdirSync(dirname(mixedLeaseFile), { recursive: true });
            writeFileSync(mixedLeaseFile, JSON.stringify({ backend: "android-device", hardwareId: mixedSerial,
                ownerId, deviceId: mixedPhysicalId, claimId: "mixed-claim", claimNonce: "mixed-nonce",
                expiresAt: new Date(Date.now() + 60_000).toISOString() }));
            const mixedStateFile = join(backendRoot(ownerId, "windows-vm"), "devices.json");
            const mixedState = JSON.parse(readFileSync(mixedStateFile, "utf8"));
            Object.assign(mixedState.devices.find((device: { id: string }) => device.id === deviceId), { status: "running", runtimeState: "Running" });
            writeFileSync(mixedStateFile, JSON.stringify(mixedState));
            vmState = "Running";
            const mixedCleanup = await withWallJump(1, () => fetch(endpoint, { method: "POST", headers,
                body: JSON.stringify({ method: "broker.cleanup.owner", params: {} }) }));
            const mixedCleanupBody = await mixedCleanup.json();
            expect(mixedCleanup.status, JSON.stringify(mixedCleanupBody)).toBe(200);
            expect(mixedCleanupBody).toMatchObject({ ok: true, result: { changedDevices: 2, failed: 0,
                results: expect.arrayContaining([
                    expect.objectContaining({ stateKey: "android-device", devices: [expect.objectContaining({
                        deviceId: mixedPhysicalId, changed: true, physical: { detached: true, poweredOff: false, disconnected: false,
                            lease: expect.objectContaining({ attempted: true, ok: true }) },
                    })] }),
                    expect.objectContaining({ stateKey: "windows-vm", devices: [expect.objectContaining({ deviceId, stop: expect.objectContaining({ attempted: true, ok: true }) })] }),
                ]) } });
            expect(existsSync(mixedLeaseFile)).toBe(false);
            expect(JSON.parse(readFileSync(join(mixedPhysicalRoot, "devices.json"), "utf8")).devices[0]).toMatchObject({ status: "detached" });
            expect(JSON.parse(readFileSync(mixedStateFile, "utf8")).devices.find((device: { id: string }) => device.id === deviceId)).toMatchObject({ status: "stopped", runtimeState: "Off" });
            expect(existsSync(operationPath)).toBe(false);

            const stopped = await withWallJump(-1, () => invoke({ backend: "windows-vm", command: "device_stop", deviceId }));
            expect(stopped.status).toBe(200);
            expect(await stopped.json()).toEqual(expect.objectContaining({ result: expect.objectContaining({ device: expect.objectContaining({ status: "stopped", runtimeState: "Off" }) }) }));

            checkpointPolicy = "Disabled";
            const quarantinedSnapshot = await invokeTool("device_snapshot_create", { snapshotName: "quarantined" });
            expect(quarantinedSnapshot.status).toBe(409);
            expect(await quarantinedSnapshot.json()).toEqual(expect.objectContaining({ error: "hyper-v-snapshot-policy-invalid" }));
            expect(existsSync(join(deviceRoot, "snapshot-operation.json"))).toBe(false);
            checkpointPolicy = "ProductionOnly";
            const snapshotCreated = await invokeTool("device_snapshot_create", { snapshotName: "before-install" });
            expect(snapshotCreated.status).toBe(200);
            const snapshotCreatedBody = await snapshotCreated.json();
            expect(snapshotCreatedBody).toEqual(expect.objectContaining({
                result: expect.objectContaining({
                    snapshot: expect.objectContaining({
                        id: snapshotId,
                        name: "before-install",
                        providerName: `ccc-${ownerId}-before-install`,
                    }),
                    execution: expect.objectContaining({
                        provider: "hyper-v",
                        outputRedacted: true,
                    }),
                }),
            }));
            expect(JSON.stringify(snapshotCreatedBody)).not.toContain(
                "snapshot-provider-host-secret",
            );

            snapshotRestoreProviderFailure = true;
            const failedRestore = await invokeTool("device_snapshot_restore", { snapshotId, confirmDestructive: true });
            const failedRestoreBody = await failedRestore.json();
            expect(failedRestore.status, JSON.stringify(failedRestoreBody)).toBe(409);
            expect(failedRestoreBody).toEqual(expect.objectContaining({ error: "hyper-v-snapshot-restore-outcome-indeterminate" }));
            expect((JSON.parse(readFileSync(join(backendRoot(ownerId, "windows-vm"), "devices.json"), "utf8")) as { devices: Array<{ activeSnapshotId?: string | null }> }).devices[0].activeSnapshotId ?? null).toBeNull();
            expect(existsSync(join(deviceRoot, "snapshot-operation.json"))).toBe(true);
            const retriedRestore = await invokeTool("device_snapshot_restore", { snapshotId, confirmDestructive: true });
            expect(retriedRestore.status).toBe(200);
            expect(await retriedRestore.json()).toEqual(expect.objectContaining({ result: expect.objectContaining({ device: expect.objectContaining({ activeSnapshotId: snapshotId }) }) }));
            expect(restoreRetryJournalObserved).toBe(true);

            snapshotProviderFailure = true;
            const failedSnapshot = await invokeTool("device_snapshot_create", { snapshotName: "provider-failure" });
            const failedSnapshotBody = await failedSnapshot.json();
            expect(failedSnapshot.status, JSON.stringify(failedSnapshotBody)).toBe(409);
            expect(failedSnapshotBody).toEqual(expect.objectContaining({ error: "hyper-v-snapshot-create-outcome-indeterminate" }));
            snapshotProviderFailure = false;
            // The mock's protocol failure cannot prove the mutation never ran. Reset its
            // synthetic journal before the next independent ownership-mismatch case.
            expect(existsSync(join(deviceRoot, "snapshot-operation.json"))).toBe(true);
            rmSync(join(deviceRoot, "snapshot-operation.json"), { force: true });

            // A provider that reports success but hands back a checkpoint that is not the
            // owner-scoped one is not a provider failure — the mutation ran and its own report is
            // what cannot be trusted. The legacy path caught this by re-reading the observation
            // after success, answered 502 hyper-v-snapshot-invalid-result, and deliberately stayed
            // off journal reconciliation because there is no drift to repair.
            snapshotOwnershipMismatch = true;
            const callsBeforeOwnershipMismatch = commandRunner.mock.calls.length;
            const mismatchedSnapshot = await invokeTool("device_snapshot_create", { snapshotName: "ownership-mismatch" });
            expect(mismatchedSnapshot.status).toBe(502);
            expect(await mismatchedSnapshot.json()).toEqual(expect.objectContaining({ error: "hyper-v-snapshot-invalid-result" }));
            expect(commandRunner.mock.calls.slice(callsBeforeOwnershipMismatch)
                .some(([issued]) => nativeLibraryRequest(issued)?.operation === "Repair-VMSnapshotState")).toBe(false);
            expect((JSON.parse(readFileSync(join(backendRoot(ownerId, "windows-vm"), "devices.json"), "utf8")) as { devices: Array<{ snapshots: unknown[] }> }).devices[0].snapshots).toHaveLength(1);
            snapshotOwnershipMismatch = false;
            rmSync(join(deviceRoot, "snapshot-operation.json"), { force: true });

            // Building the legacy provider command rejected bad options before anything ran and
            // answered 400. The typed client rejects the same corrupted device metadata as a
            // validation error, still before the first round trip, so it must stay a request error
            // rather than become a provider failure that drags reconciliation in behind it.
            const devicesPath = join(backendRoot(ownerId, "windows-vm"), "devices.json");
            const validDevicesState = readFileSync(devicesPath);
            const corrupted = JSON.parse(validDevicesState.toString("utf8")) as { devices: Array<{ vmId: string }> };
            corrupted.devices[0]!.vmId = "not-a-guid";
            writeFileSync(devicesPath, JSON.stringify(corrupted));
            const callsBeforeInvalidOptions = commandRunner.mock.calls.length;
            const invalidOptions = await invokeTool("device_snapshot_delete", { snapshotName: "before-install", confirmDestructive: true });
            expect(invalidOptions.status).toBe(400);
            expect(await invalidOptions.json()).toEqual(expect.objectContaining({ error: "invalid-hyper-v-snapshot-options" }));
            expect(commandRunner).toHaveBeenCalledTimes(callsBeforeInvalidOptions);
            writeFileSync(devicesPath, validDevicesState);

            const snapshotOperationPath = join(deviceRoot, "snapshot-operation.json");
            // Nothing here removes the journal the rejected call wrote — the 400 branch clears it
            // itself, because the request never reached the provider and left nothing to reconcile.
            expect(existsSync(snapshotOperationPath)).toBe(false);
            writeFileSync(snapshotOperationPath, JSON.stringify({ version: 1, operationId: vmId, ownerId, deviceId, incarnationId, tool: "device_snapshot_create", snapshotName: "before-install", providerName: `ccc-${ownerId}-before-install`, startedAt: new Date().toISOString() }));
            const callsBeforeDryRunCreate = commandRunner.mock.calls.length;
            const dryRunCreateWithJournal = await invoke({ backend: "windows-vm", command: "device_create", deviceId, name: "Windows 한글 VM", profile: "windows-11", memoryMb: 4096, cpus: 2, dryRun: true });
            expect(dryRunCreateWithJournal.status).toBe(400);
            expect(existsSync(snapshotOperationPath)).toBe(true);
            expect(commandRunner).toHaveBeenCalledTimes(callsBeforeDryRunCreate);
            const validSnapshotBytes = readFileSync(snapshotOperationPath, "utf8");
            writeFileSync(snapshotOperationPath, JSON.stringify({ ...JSON.parse(validSnapshotBytes), incarnationId: "f".repeat(32) }));
            const callsBeforeStaleSnapshot = commandRunner.mock.calls.length;
            const staleSnapshotWithJournal = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool: "device_snapshot_restore", backend: "windows-vm", deviceId, snapshotId, confirmDestructive: true } }),
            });
            expect(staleSnapshotWithJournal.status).toBe(409);
            expect(await staleSnapshotWithJournal.json()).toEqual(expect.objectContaining({ error: "hyper-v-snapshot-reconciliation-metadata-invalid" }));
            expect(existsSync(snapshotOperationPath)).toBe(true);
            expect(commandRunner).toHaveBeenCalledTimes(callsBeforeStaleSnapshot);
            writeFileSync(snapshotOperationPath, validSnapshotBytes);
            const createAfterInterruptedSnapshot = await invoke({ backend: "windows-vm", command: "device_status", deviceId });
            expect(createAfterInterruptedSnapshot.status).toBe(200);
            expect(existsSync(snapshotOperationPath)).toBe(false);
            writeFileSync(snapshotOperationPath, JSON.stringify({ version: 1, operationId: vmId, ownerId, deviceId, incarnationId, tool: "device_snapshot_create", snapshotName: "before-install", providerName: `ccc-${ownerId}-before-install`, startedAt: new Date().toISOString() }));
            for (const failure of ["invalid", "timeout"] as const) {
                snapshotRepairResult = failure;
                const repairsBefore = commandRunner.mock.calls.filter(([command]) => nativeLibraryRequest(command)?.operation === "Repair-VMSnapshotState").length;
                const refusedStatus = await invoke({ backend: "windows-vm", command: "device_status", deviceId });
                expect(refusedStatus.status).toBe(502);
                expect(await refusedStatus.json()).toEqual(expect.objectContaining({ error: "hyper-v-snapshot-reconciliation-failed" }));
                expect(existsSync(snapshotOperationPath)).toBe(true);
                expect(commandRunner.mock.calls.filter(([command]) => nativeLibraryRequest(command)?.operation === "Repair-VMSnapshotState")).toHaveLength(repairsBefore + 1);
            }
            snapshotRepairResult = "normal";
            snapshotRepairResult = "count-mismatch";
            const contradictoryStatus = await invoke({ backend: "windows-vm", command: "device_status", deviceId });
            expect(contradictoryStatus.status).toBe(502);
            expect(await contradictoryStatus.json()).toEqual(expect.objectContaining({ error: "hyper-v-snapshot-reconciliation-invalid-result" }));
            expect(existsSync(snapshotOperationPath)).toBe(true);
            snapshotRepairResult = "normal";
            observedSnapshotName = `CCC-${ownerId}-BEFORE-INSTALL`;
            const differentlyCasedSnapshot = await invoke({ backend: "windows-vm", command: "device_status", deviceId });
            expect(differentlyCasedSnapshot.status).toBe(409);
            expect(await differentlyCasedSnapshot.json()).toEqual(expect.objectContaining({ error: "hyper-v-snapshot-reconciliation-metadata-invalid" }));
            expect(existsSync(snapshotOperationPath)).toBe(true);
            observedSnapshotName = null;
            const statusAfterInterruptedSnapshot = await invoke({ backend: "windows-vm", command: "device_status", deviceId });
            expect(statusAfterInterruptedSnapshot.status).toBe(200);
            expect(existsSync(snapshotOperationPath)).toBe(false);
            const unconfirmedRestore = await invokeTool("device_snapshot_restore", { snapshotId });
            expect(unconfirmedRestore.status).toBe(400);
            expect(await unconfirmedRestore.json()).toEqual(expect.objectContaining({ error: "destructive-confirmation-required", confirmationField: "confirmDestructive" }));
            const snapshotRestored = await invokeTool("device_snapshot_restore", { snapshotId, confirmDestructive: true });
            expect(snapshotRestored.status).toBe(200);
            expect(await snapshotRestored.json()).toEqual(expect.objectContaining({ result: expect.objectContaining({ device: expect.objectContaining({ activeSnapshotId: snapshotId, status: "stopped" }) }) }));
            expect(existsSync(snapshotOperationPath)).toBe(false);

            const unconfirmedDelete = await invokeTool("device_snapshot_delete", { snapshotName: "before-install", confirmDestructive: false });
            expect(unconfirmedDelete.status).toBe(400);
            expect(await unconfirmedDelete.json()).toEqual(expect.objectContaining({ error: "destructive-confirmation-required", confirmationField: "confirmDestructive" }));
            snapshotDeleteConfirmationFailure = true;
            const providerUnconfirmedSnapshotDelete = await invokeTool("device_snapshot_delete", { snapshotName: "before-install", confirmDestructive: true });
            expect(providerUnconfirmedSnapshotDelete.status).toBe(502);
            expect(await providerUnconfirmedSnapshotDelete.json()).toEqual(expect.objectContaining({ error: "hyper-v-snapshot-invalid-result" }));
            expect(existsSync(snapshotOperationPath)).toBe(true);
            expect((JSON.parse(readFileSync(join(backendRoot(ownerId, "windows-vm"), "devices.json"), "utf8")) as { devices: Array<{ snapshots: unknown[] }> }).devices[0].snapshots).toHaveLength(1);
            snapshotDeleteConfirmationFailure = false;
            observedSnapshotId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
            const replacementSnapshotStatus = await invoke({ backend: "windows-vm", command: "device_status", deviceId });
            expect(replacementSnapshotStatus.status).toBe(409);
            expect(await replacementSnapshotStatus.json()).toEqual(expect.objectContaining({ error: "hyper-v-snapshot-reconciliation-metadata-invalid" }));
            expect(existsSync(snapshotOperationPath)).toBe(true);
            observedSnapshotId = null;

            // A tracked checkpoint the host no longer reports is out-of-band drift, not an
            // untrustworthy result. The legacy ownership prelude threw inside PowerShell for this
            // case, which exited non-zero and reached the provider-failure branch so journal
            // reconciliation could repair it. Collapsing it onto hyper-v-snapshot-invalid-result
            // would skip the repair that exists for exactly this drift.
            //
            // The journal from the case above is cleared first so the pre-operation reconcile does
            // not consume the drift before the ownership fence sees it — this asserts the fence's
            // own behavior, not the pre-op path's.
            const devicesBeforeDrift = readFileSync(join(backendRoot(ownerId, "windows-vm"), "devices.json"));
            rmSync(snapshotOperationPath, { force: true });
            snapshotExists = false;
            const callsBeforeDrift = commandRunner.mock.calls.length;
            const driftedDelete = await invokeTool("device_snapshot_delete", { snapshotName: "before-install", confirmDestructive: true });
            expect(driftedDelete.status).toBe(502);
            expect(await driftedDelete.json()).toEqual(expect.objectContaining({ error: "hyper-v-snapshot-provider-failed" }));
            const driftCalls = commandRunner.mock.calls.slice(callsBeforeDrift);
            expect(driftCalls.some(([issued]) => nativeLibraryRequest(issued)?.operation === "Repair-VMSnapshotState")).toBe(true);
            // The guarantee stated directly rather than inferred from the call count: the fence
            // refused to act, so no checkpoint removal was ever issued.
            expect(driftCalls.some(([issued]) => nativeLibraryRequest(issued)?.operation === "Remove-VMSnapshot")).toBe(false);
            // Reconciliation owns the journal it repaired; nothing else clears it here.
            expect(existsSync(snapshotOperationPath)).toBe(false);
            snapshotExists = true;
            writeFileSync(join(backendRoot(ownerId, "windows-vm"), "devices.json"), devicesBeforeDrift);

            const snapshotDeleted = await invokeTool("device_snapshot_delete", { snapshotName: "before-install", confirmDestructive: true });
            expect(snapshotDeleted.status).toBe(200);
            expect(await snapshotDeleted.json()).toEqual(expect.objectContaining({ result: expect.objectContaining({ device: expect.objectContaining({ snapshots: [], activeSnapshotId: null }) }) }));

            const networkStatePath = join(process.env.HOME!, ".ccc", "device-broker-private", "network", "hyper-v.json");
            const validNetworkState = readFileSync(networkStatePath);
            writeFileSync(operationPath, JSON.stringify({ version: 1, operationId: snapshotId, ownerId, deviceId, incarnationId, command: "device_delete", vmId, vmName, diskPath, startedAt: new Date().toISOString() }));
            deleteConfirmationFailure = true;
            const unconfirmedReconciliation = await invoke({ backend: "windows-vm", command: "device_delete", deviceId });
            expect(unconfirmedReconciliation.status).toBe(502);
            expect(await unconfirmedReconciliation.json()).toEqual(expect.objectContaining({ error: "hyper-v-delete-reconciliation-invalid-result" }));
            expect(existsSync(operationPath)).toBe(true);
            expect(existsSync(privateRoot)).toBe(true);
            deleteConfirmationFailure = false;
            writeFileSync(networkStatePath, "{malformed");
            const cleanupFailed = await invoke({ backend: "windows-vm", command: "device_delete", deviceId });
            expect(cleanupFailed.status).toBe(502);
            expect(await cleanupFailed.json()).toEqual(expect.objectContaining({ error: "hyper-v-delete-reconciliation-cleanup-failed" }));
            expect(existsSync(privateRoot)).toBe(true);
            expect((JSON.parse(readFileSync(join(backendRoot(ownerId, "windows-vm"), "devices.json"), "utf8")) as { devices: Array<{ id: string }> }).devices).toEqual(expect.arrayContaining([expect.objectContaining({ id: deviceId })]));

            sameNameReplacementVmId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
            const cleanupCallsBeforeIdentityConflict = commandRunner.mock.calls.filter(
                ([command]) => isHyperVNetworkCleanupScript(providerScript(command)),
            ).length;
            const sameNameIdentityConflict = await invoke({ backend: "windows-vm", command: "device_delete", deviceId });
            expect(sameNameIdentityConflict.status).toBe(502);
            expect(await sameNameIdentityConflict.json()).toEqual(expect.objectContaining({ error: "hyper-v-delete-reconciliation-invalid-result" }));
            expect(existsSync(operationPath)).toBe(true);
            expect(existsSync(privateRoot)).toBe(true);
            expect((JSON.parse(readFileSync(join(backendRoot(ownerId, "windows-vm"), "devices.json"), "utf8")) as { devices: Array<{ id: string }> }).devices)
                .toEqual(expect.arrayContaining([expect.objectContaining({ id: deviceId })]));
            expect(commandRunner.mock.calls.filter(
                ([command]) => isHyperVNetworkCleanupScript(providerScript(command)),
            )).toHaveLength(cleanupCallsBeforeIdentityConflict);
            sameNameReplacementVmId = null;

            writeFileSync(networkStatePath, validNetworkState);
            networkCleanupFailure = "nonzero";
            const providerCleanupFailed = await invoke({ backend: "windows-vm", command: "device_delete", deviceId });
            expect(providerCleanupFailed.status).toBe(502);
            const providerCleanupFailureBody = await providerCleanupFailed.json();
            expect(providerCleanupFailureBody).toEqual(expect.objectContaining({
                error: "hyper-v-delete-reconciliation-cleanup-failed",
                detail: expect.stringContaining("hyper-v-network-elevation-request-failed"),
            }));
            expect(JSON.stringify(providerCleanupFailureBody))
                .not.toContain("network-cleanup-host-secret");
            expect(existsSync(networkStatePath)).toBe(true);
            expect(JSON.parse(readFileSync(networkStatePath, "utf8")).allocations).toEqual(expect.arrayContaining([
                expect.objectContaining({ ownerId, deviceId, incarnationId }),
            ]));
            writeFileSync(networkStatePath, validNetworkState);
            networkCleanupFailure = "invalid";
            const invalidProviderCleanup = await invoke({
                backend: "windows-vm",
                command: "device_delete",
                deviceId,
            });
            expect(invalidProviderCleanup.status).toBe(502);
            const invalidProviderCleanupBody = await invalidProviderCleanup.json();
            expect(invalidProviderCleanupBody).toEqual(expect.objectContaining({
                error: "hyper-v-delete-reconciliation-cleanup-failed",
                // A malformed response is a protocol failure, not a native error id.
                detail: expect.stringContaining(
                    "hyper-v-windows-protocol-response-malformed",
                ),
            }));
            expect(JSON.stringify(invalidProviderCleanupBody))
                .not.toContain("network-cleanup-invalid-secret");
            expect(existsSync(networkStatePath)).toBe(true);
            writeFileSync(networkStatePath, validNetworkState);
            networkCleanupFailure = "nonzero";
            const cleanupCallsBeforePreservedRecovery = commandRunner.mock.calls.filter(
                ([command]) => isHyperVNetworkCleanupScript(providerScript(command)),
            ).length;
            const deleted = await invoke({
                backend: "windows-vm",
                command: "device_delete",
                deviceId,
                preserveNetwork: true,
            });
            expect(deleted.status).toBe(200);
            expect(await deleted.json()).toEqual(expect.objectContaining({
                result: expect.objectContaining({
                    reconciled: true,
                    hyperVNetworkAllocationCleanup: expect.objectContaining({
                        released: true,
                        remaining: 0,
                        networkCleanup: {
                            skipped: true,
                            reason: "hyper-v-network-retained-by-request",
                        },
                    }),
                }),
            }));
            expect(commandRunner.mock.calls.filter(
                ([command]) => isHyperVNetworkCleanupScript(providerScript(command)),
            )).toHaveLength(cleanupCallsBeforePreservedRecovery);
            expect(existsSync(privateRoot)).toBe(false);
            expect((JSON.parse(readFileSync(join(backendRoot(ownerId, "windows-vm"), "devices.json"), "utf8")) as { devices: unknown[] }).devices).toEqual([]);
            expect(JSON.parse(readFileSync(networkStatePath, "utf8"))).toMatchObject({
                managedSwitch: true,
                managedGateway: true,
                managedNat: true,
                allocations: [],
            });

            networkCleanupFailure = false;
            const deletedDeviceId = deviceId;
            const deletedPrivateRoot = privateRoot;
            const recreated = await invoke({ backend: "windows-vm", command: "device_create", name: "Windows 한글 VM", profile: "windows-11", memoryMb: 4096, cpus: 2 });
            expect(recreated.status).toBe(200);
            const recreatedBody = await recreated.clone().json();
            deviceId = recreatedBody.result.device.id;
            expect(deviceId).not.toBe(deletedDeviceId);
            expect(privateRoot).not.toBe(deletedPrivateRoot);
            expect(recreatedBody.result.device.name).toBe("Windows 한글 VM");
            const callsBeforeDeletedId = commandRunner.mock.calls.length;
            const oldTarget = await invoke({ backend: "windows-vm", command: "device_start", deviceId: deletedDeviceId });
            expect(oldTarget.status).toBe(404);
            expect(commandRunner).toHaveBeenCalledTimes(callsBeforeDeletedId);
            const recreatedIncarnationId = JSON.parse(readFileSync(join(privateRoot, "incarnation.json"), "utf8")).incarnationId as string;
            activeIncarnationId = recreatedIncarnationId;
            const stateFile = join(backendRoot(ownerId, "windows-vm"), "devices.json");
            const canonicalState = JSON.parse(readFileSync(stateFile, "utf8"));
            writeFileSync(stateFile, JSON.stringify({ devices: canonicalState.devices.map((device: Record<string, unknown>) => ({ ...device, diskPath: join(cwd, "foreign.vhdx") })) }));
            const refusedTamperedDelete = await invoke({ backend: "windows-vm", command: "device_delete", deviceId });
            expect(refusedTamperedDelete.status).toBe(400);
            expect(await refusedTamperedDelete.json()).toEqual(expect.objectContaining({ error: "invalid-provider-metadata" }));
            writeFileSync(stateFile, JSON.stringify(canonicalState));
            deleteConfirmationFailure = true;
            const providerUnconfirmedDelete = await invoke({ backend: "windows-vm", command: "device_delete", deviceId });
            expect(providerUnconfirmedDelete.status).toBe(502);
            expect(existsSync(privateRoot)).toBe(true);
            expect((JSON.parse(readFileSync(stateFile, "utf8")) as { devices: Array<{ id: string }> }).devices).toEqual(expect.arrayContaining([expect.objectContaining({ id: deviceId })]));
            deleteConfirmationFailure = false;
            const redeleted = await invoke({ backend: "windows-vm", command: "device_delete", deviceId });
            expect(redeleted.status).toBe(200);
            expect(existsSync(deviceRoot)).toBe(false);
            expect(existsSync(privateRoot)).toBe(false);
            expect(existsSync(staleMarkerPath)).toBe(true);
            const callsAfterDelete = commandRunner.mock.calls.length;
            const duplicateDelete = await invoke({ backend: "windows-vm", command: "device_delete", deviceId });
            expect(duplicateDelete.status).toBe(200);
            expect(await duplicateDelete.json()).toEqual(expect.objectContaining({ result: expect.objectContaining({ idempotent: true, alreadyMissing: true, invoked: false, device: null }) }));
            expect(commandRunner).toHaveBeenCalledTimes(callsAfterDelete);
            expect(preparedSourcePath).toMatch(/\.source-[a-f0-9]{24}\.vhdx$/);
            expect(commandRunner.mock.calls.filter(([command]) => nativeLibraryRequest(command)?.operation === "Remove-HostFiles")).not.toHaveLength(0);
            expect(commandRunner.mock.calls.filter(([command]) => providerScript(command).includes("hyper-v-orphan-vm-ownership-mismatch"))).toHaveLength(0);
            // The broker now routes host-network creation through the typed primitive adapter;
            // the retired composite setup script must never run in this production-shaped flow.
            expect(commandRunner.mock.calls.filter(([command]) => providerScript(command).includes("New-NetNat -Name $NatName"))).toHaveLength(0);
            expect(commandRunner.mock.calls.filter(([command]) => isHyperVNetworkCleanupScript(providerScript(command)))).toHaveLength(0);
            const snapshotRepairCalls = commandRunner.mock.calls.filter(([command]) => nativeLibraryRequest(command)?.operation === "Repair-VMSnapshotState");
            expect(snapshotRepairCalls).toHaveLength(11);
            for (const [command] of snapshotRepairCalls) {
                expect(nativeLibraryRequest(command)).toMatchObject({ expectedCheckpointPolicy: "ProductionOnly" });
            }
            expect(commandRunner.mock.calls.some(([command]) => nativeLibraryRequest(command)?.operation === "Get-VM")).toBe(true);
            expect(commandRunner.mock.calls.some(([command]) => providerScript(command).includes("$Snapshots = @(Get-VMSnapshot"))).toBe(false);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
            rmSync(imageProfileRoot, { recursive: true, force: true });
        }
    });

    it.each([
        {
            group: "VHD inspection",
            variants: ["vhd-wrong-path", "vhd-wrong-format", "vhd-wrong-type", "vhd-parent", "vhd-native-failure", "vhd-reparse", "vhd-malformed", "vhd-wrong-size", "vhd-missing-clone", "vhd-clone-native-failure", "vhd-clone-malformed"] as const,
        },
        {
            group: "VM creation",
            variants: ["nonzero", "timeout", "overflow", "malformed", "wrong-name", "wrong-disk", "artifact-cleanup-failure", "allocation-cleanup-failure", "allocation-elevation-cancelled", "recovery-native-failure", "provision-failure", "provision-ownership-failure", "provision-untagged-failure", "typed-boot-failure", "typed-integration-failure", "typed-media-ambiguous", "missing-credential", "state-claim-conflict"] as const,
        },
    ])("rolls back Hyper-V resources when create output cannot be trusted ($group)", async ({ variants }) => {
        const cwd = join(process.env.HOME!, "broker-hyper-v-invalid-create-test");
        mkdirSync(cwd, { recursive: true });
        const ownerId = deviceLabOwnerId(cwd);
        const profileRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "images", "hyper-v", "windows-11");
        const imagePath = join(profileRoot, "base.vhdx");
        mkdirSync(profileRoot, { recursive: true });
        writeFileSync(imagePath, "owner-scoped-vhdx");
        const sha256 = createHash("sha256").update("owner-scoped-vhdx").digest("hex");
        writeFileSync(join(profileRoot, "manifest.json"), JSON.stringify({
            version: 3,
            profile: "windows-11",
            catalogId: "user-provided-vhdx",
            sourceUrl: null,
            sourceFormat: "vhdx",
            sourceSha256: null,
            licenseId: null,
            generation: 2,
            secureBootTemplate: "MicrosoftWindows",
            preparationVersion: 1,
            imagePath,
            sha256,
            sizeBytes: 17,
            virtualSizeBytes: 64 * 1024 * 1024 * 1024,
            vhdType: "Dynamic",
            preparedAt: new Date().toISOString(),
        }));
        const vhdVariants = new Set<string>(variants.filter((variant) => variant.startsWith("vhd-")));
        const cleanupOutside = join(cwd, "cleanup-outside");
        mkdirSync(cleanupOutside, { recursive: true });
        let createIndex = 0;
        let recoveryCalls = 0;
        const recoveredVariants = new Set<string>();
        let activeVariant: typeof variants[number] | null = null;
        let currentRequestVariant: typeof variants[number] | null = null;
        let networkStateBeforeCleanupFailure: string | null = null;
        const provisioningSecretEcho = "hyper-v-secret-provider-echo";
        const rollbackSecretEcho = "hyper-v-rollback-provider-echo";
        const createdVmNames = new Map<string, string>();
        const birthIds = new Map<string, string>();
        let currentDeviceId: string | undefined;
        const commandRunner = vi.fn((command) => {
            const script = providerScript(command);
            if (isHyperVNetworkCleanupScript(script)) {
                return { mode: command.mode, provider: command.provider, status: 0, stdout: JSON.stringify({ ok: true, removedSwitch: true, removedNat: true, removedGateway: true, alreadyMissing: false }), stderr: "" };
            }
            if (script.includes("hyper-v-orphan-vm-ownership-mismatch")) throw new Error("legacy orphan recovery invoked");
            if (script.includes("New-NetNat -Name $NatName")) {
                return { mode: command.mode, provider: command.provider, status: 0, stdout: JSON.stringify(hyperVNetworkObservation(command)), stderr: "" };
            }
            if (script.includes("Write-CccIso $IsoFiles $ProvisioningMedia 'CCC_UNATTEND'")
                && (activeVariant === "provision-failure" || activeVariant === "provision-ownership-failure" || activeVariant === "provision-untagged-failure"
                    || activeVariant === "typed-boot-failure" || activeVariant === "typed-integration-failure"
                    || activeVariant === "typed-media-ambiguous" || activeVariant === "missing-credential"
                    || activeVariant === "state-claim-conflict")) {
                const deviceId = birthIds.get(activeVariant)!;
                const vmName = createdVmNames.get(deviceId) || "";
                const privateRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "windows-vm", deviceId);
                const deviceRoot = join(privateRoot, "artifacts");
                const credentialPath = join(privateRoot, "secrets", "guest.credential.xml");
                const provisioningMediaPath = join(deviceRoot, "disks", "autounattend.iso");
                mkdirSync(dirname(credentialPath), { recursive: true });
                if (activeVariant === "missing-credential") rmSync(credentialPath, { force: true });
                else writeFileSync(credentialPath, "fake-dpapi-credential");
                if (activeVariant === "provision-failure" || activeVariant === "provision-ownership-failure" || activeVariant === "provision-untagged-failure") {
                    return {
                        mode: command.mode,
                        provider: command.provider,
                        executable: `C:\\host-secret\\${provisioningSecretEcho}\\powershell.exe`,
                        args: ["-EncodedCommand", provisioningSecretEcho],
                        status: 1,
                        stdout: provisioningSecretEcho,
                        stderr: activeVariant === "provision-failure"
                            ? `hyper-v-provisioning-media-create-failed: ${provisioningSecretEcho}`
                            : activeVariant === "provision-ownership-failure"
                                ? `hyper-v-vm-ownership-mismatch: ${provisioningSecretEcho}`
                                : `untagged provisioning failure: ${provisioningSecretEcho}`,
                        error: `spawn failed at C:\\host-secret\\${provisioningSecretEcho}`,
                    };
                }
                if (activeVariant === "state-claim-conflict") {
                    const stateFile = join(backendRoot(ownerId, "windows-vm"), "devices.json");
                    mkdirSync(dirname(stateFile), { recursive: true });
                    writeFileSync(stateFile, JSON.stringify({ devices: [{ id: deviceId, backend: "windows-vm", ownerId, vmId: "aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb", vmName: "foreign-vm", diskPath: join(cwd, "foreign.vhdx"), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] }));
                }
                return { mode: command.mode, provider: command.provider, status: 0, stdout: JSON.stringify({ ok: true, vmId: "12345678-1234-1234-1234-123456789abc", vmName, guestUsername: `ccc${ownerId.slice(0, 8)}`, credentialPath, unattendPath: provisioningMediaPath }), stderr: "" };
            }
            if (script.includes("New-VM @VmArgs")) {
                const variant = variants[createIndex++];
                activeVariant = variant;
                const deviceId = birthIds.get(variant)!;
                const vmName = script.match(/\$VmName = '((?:''|[^'])*)'/)?.[1]?.replaceAll("''", "'") || "";
                createdVmNames.set(deviceId, vmName);
                const privateRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "windows-vm", deviceId);
                const diskPath = join(privateRoot, "artifacts", "disks", "root.vhdx");
                if (variant === "nonzero") {
                    return {
                        mode: command.mode,
                        provider: command.provider,
                        status: 1,
                        stdout: "CCC_HYPER_V_STAGE:hyper-v-vm-create-failed",
                        stderr: "New-VM failed with a host-specific secret",
                    };
                }
                if (variant === "timeout") {
                    return { mode: command.mode, provider: command.provider, status: null, stdout: "", stderr: "", error: "device-lab backend tool timed out", timedOut: true };
                }
                if (variant === "overflow") {
                    return { mode: command.mode, provider: command.provider, status: null, stdout: "partial output", stderr: "", error: "device-lab provider output exceeded limit" };
                }
                if (variant === "artifact-cleanup-failure") {
                    rmSync(privateRoot, { recursive: true, force: true });
                    directorySymlink(cleanupOutside, privateRoot);
                }
                if (variant === "allocation-cleanup-failure") {
                    const networkStatePath = join(process.env.HOME!, ".ccc", "device-broker-private", "network", "hyper-v.json");
                    networkStateBeforeCleanupFailure = readFileSync(networkStatePath, "utf8");
                    writeFileSync(networkStatePath, "{malformed");
                }
                const stdout = variant === "malformed" || variant === "artifact-cleanup-failure" || variant === "allocation-cleanup-failure"
                    ? "not-json"
                    : JSON.stringify({ ok: true, vmId: "12345678-1234-1234-1234-123456789abc", vmName: variant === "wrong-name" ? "foreign-vm" : vmName, generation: 2, diskPath: variant === "wrong-disk" ? join(cwd, "foreign.vhdx") : diskPath });
                return { mode: command.mode, provider: command.provider, status: 0, stdout, stderr: "" };
            }
            throw new Error("unexpected Hyper-V command");
        });
        configureTypedHyperVNetworkOperations(commandRunner, {
            simulateVmCreate: true,
            beforeOperation(request) {
                if (!currentDeviceId) {
                    currentDeviceId = issuedHyperVFixtureDeviceId(ownerId, "windows-vm", new Set(birthIds.values()));
                    if (currentDeviceId && currentRequestVariant) birthIds.set(currentRequestVariant, currentDeviceId);
                }
                if (request.operation === "Remove-HostFiles") {
                    if (currentRequestVariant && !recoveredVariants.has(currentRequestVariant)) {
                        recoveredVariants.add(currentRequestVariant);
                        recoveryCalls += 1;
                    }
                    if (activeVariant === "recovery-native-failure") {
                        return { status: 1, stdout: JSON.stringify({ schemaVersion: 1, operation: request.operation, ok: false,
                            errorCode: "RemoveItemIOError-Microsoft.PowerShell.Commands.RemoveItemCommand" }),
                        stderr: `Remove-Item : C:\\host-secret\\${rollbackSecretEcho}` };
                    }
                    const paths = (request as typeof request & { paths?: readonly string[] }).paths ?? [];
                    return { status: 0, stdout: nativeEnvelope(request.operation, [{
                        removedCount: paths.length > 0 && activeVariant && !vhdVariants.has(activeVariant) ? 1 : 0,
                    }]), stderr: "" };
                }
                if (request.operation === "Get-VMDvdDrive") {
                    return { status: 0, stdout: JSON.stringify({ schemaVersion: 1, operation: request.operation, ok: true, items: [] }) };
                }
                if (request.operation === "Configure-VMGuestBoot") {
                    const failures: Record<string, string> = {
                        "typed-boot-failure": "hyper-v-guest-secure-boot-not-enabled",
                        "typed-integration-failure": "hyper-v-guest-integration-services-not-enabled",
                        "typed-media-ambiguous": "hyper-v-guest-provisioning-media-already-attached",
                    };
                    if (activeVariant && failures[activeVariant]) {
                        return { status: 1, stdout: JSON.stringify({ schemaVersion: 1, operation: request.operation,
                            ok: false, errorCode: failures[activeVariant] }),
                        stderr: `host path C:\\host-secret\\${provisioningSecretEcho}` };
                    }
                    return { status: 0, stdout: JSON.stringify({ schemaVersion: 1, operation: request.operation, ok: true, items: [] }) };
                }
                if (request.operation === "Get-VHD" && request.path) {
                    if (request.path === imagePath && vhdVariants.has(variants[createIndex] || "")) {
                        activeVariant = variants[createIndex++];
                    }
                    if (activeVariant && vhdVariants.has(activeVariant)) {
                        const cloneFailure = activeVariant === "vhd-wrong-size" || activeVariant === "vhd-missing-clone"
                            || activeVariant === "vhd-clone-native-failure" || activeVariant === "vhd-clone-malformed";
                        if ((request.path === imagePath) !== cloneFailure) {
                            if (activeVariant === "vhd-malformed" || activeVariant === "vhd-clone-malformed") return { status: 0, stdout: "not-json", stderr: "" };
                            if (activeVariant === "vhd-native-failure" || activeVariant === "vhd-missing-clone" || activeVariant === "vhd-reparse" || activeVariant === "vhd-clone-native-failure") return {
                                status: 1,
                                stdout: JSON.stringify({ schemaVersion: 1, operation: "Get-VHD", ok: false, errorCode: activeVariant === "vhd-reparse" ? "vhd-path-reparse-point-rejected" : activeVariant === "vhd-clone-native-failure" ? "vhd-inspection-failed" : "vhd-not-found" }),
                                stderr: "",
                            };
                            return { status: 0, stdout: JSON.stringify({ schemaVersion: 1, operation: "Get-VHD", ok: true, items: [{
                                path: activeVariant === "vhd-wrong-path" ? join(cwd, "foreign.vhdx") : request.path,
                                vhdFormat: activeVariant === "vhd-wrong-format" ? "VHD" : "VHDX",
                                vhdType: activeVariant === "vhd-wrong-type" ? "Differencing" : "Dynamic",
                                parentPath: activeVariant === "vhd-parent" ? join(cwd, "parent.vhdx") : null,
                                virtualSizeBytes: activeVariant === "vhd-wrong-size" ? 32 * 1024 * 1024 * 1024 : 64 * 1024 * 1024 * 1024,
                                fileSizeBytes: 17,
                            }] }), stderr: "" };
                        }
                    }
                }
                if (request.operation === "Get-VMHardDiskDrive" && activeVariant === "wrong-disk") {
                    return { status: 0, stdout: JSON.stringify({ schemaVersion: 1, operation: "Get-VMHardDiskDrive", ok: true, items: [{
                        vmId: "12345678-1234-1234-1234-123456789abc",
                        vmName: createdVmNames.get(birthIds.get("wrong-disk")!),
                        path: join(cwd, "foreign.vhdx"),
                        controllerType: "SCSI", controllerNumber: 0, controllerLocation: 0, diskNumber: null,
                    }] }), stderr: "" };
                }
                if (request.operation !== "New-VM") return null;
                expect(vhdVariants.has(variants[createIndex] || "")).toBe(false);
                const variant = variants[createIndex++];
                activeVariant = variant;
                const vmName = request.name || "";
                const deviceId = birthIds.get(variant)!;
                createdVmNames.set(deviceId, vmName);
                const privateRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "windows-vm", deviceId);
                if (variant === "artifact-cleanup-failure") {
                    rmSync(privateRoot, { recursive: true, force: true });
                    directorySymlink(cleanupOutside, privateRoot);
                }
                if (variant === "allocation-cleanup-failure") {
                    const networkStatePath = join(process.env.HOME!, ".ccc", "device-broker-private", "network", "hyper-v.json");
                    networkStateBeforeCleanupFailure = readFileSync(networkStatePath, "utf8");
                    writeFileSync(networkStatePath, "{malformed");
                }
                if (variant === "allocation-elevation-cancelled") {
                    vi.mocked(releaseHyperVNetworkAllocationAndCleanupOutcome).mockResolvedValueOnce({
                        ok: false,
                        released: false,
                        statePresent: true,
                        remaining: 1,
                        error: "hyper-v-network-elevation-cancelled",
                        networkCleanup: null,
                    });
                }
                if (variant === "nonzero") return { status: 1, stdout: "", stderr: "New-VM failed with a host-specific secret" };
                if (variant === "timeout") return { status: null, stdout: "", stderr: "", error: "device-lab backend tool timed out", timedOut: true };
                if (variant === "overflow") return { status: null, stdout: "partial output", stderr: "", error: "device-lab provider output exceeded limit" };
                if (["malformed", "artifact-cleanup-failure", "allocation-cleanup-failure", "allocation-elevation-cancelled", "recovery-native-failure"].includes(variant)) return { status: 0, stdout: "not-json", stderr: "" };
                if (variant === "wrong-name") return { status: 0, stdout: JSON.stringify({ schemaVersion: 1, operation: "New-VM", ok: true, items: [{
                    id: "12345678-1234-1234-1234-123456789abc", name: "foreign-vm", state: "Off",
                    status: "Operating normally", notes: "", uptimeMilliseconds: 0, generation: 2, checkpointType: "Disabled",
                }] }), stderr: "" };
                return null;
            },
        });
        const server = createDeviceBrokerServer({
            cwd,
            host: "127.0.0.1",
            port: 0,
            platform: "win32",
            providerPaths: { "powershell.exe": "/fake/powershell.exe" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            for (const variant of variants) {
                currentRequestVariant = variant;
                activeVariant = null;
                currentDeviceId = undefined;
                const removeCallsBefore = commandRunner.mock.calls.filter(([issued]) => nativeLibraryRequest(issued)?.operation === "Remove-VM").length;
                const response = await fetch(endpoint, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({ method: "broker.command.invoke", params: { backend: "windows-vm", command: "device_create", name: "Invalid VM", profile: "windows-11" } }),
                });
                const body = await response.json();
                expect(JSON.stringify(body)).not.toContain(rollbackSecretEcho);
                expect(response.status, `${variant}: ${JSON.stringify(body)}`).toBe(variant === "state-claim-conflict" ? 409 : 502);
                const deviceId = birthIds.get(variant)!;
                expect(deviceId).toMatch(/^windows-vm-[a-f0-9-]{36}$/);
                const privateRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "windows-vm", deviceId);
                const networkStatePath = join(process.env.HOME!, ".ccc", "device-broker-private", "network", "hyper-v.json");
                if (variant === "artifact-cleanup-failure") {
                    expect(body).toEqual(expect.objectContaining({ error: "hyper-v-create-invalid-result", rollback: expect.objectContaining({ ok: false, error: "hyper-v-recovery-cleanup-failed", detail: "hyper-v-artifact-cleanup-failed" }) }));
                    expect(body.rollback).not.toHaveProperty("stage");
                    expect(lstatSync(privateRoot).isSymbolicLink()).toBe(true);
                    const allocations = existsSync(networkStatePath) ? JSON.parse(readFileSync(networkStatePath, "utf8")).allocations : [];
                    expect(allocations).not.toEqual(expect.arrayContaining([expect.objectContaining({ ownerId, deviceId })]));
                    rmSync(privateRoot, { force: true });
                } else if (variant === "allocation-cleanup-failure" || variant === "allocation-elevation-cancelled") {
                    // The release failed, so the artifacts were never touched: the rollback names the
                    // network error and its stage, not an artifact cleanup that did not run.
                    expect(body).toEqual(expect.objectContaining({
                        error: "hyper-v-create-invalid-result",
                        rollback: {
                            ok: false,
                            status: 502,
                            error: "hyper-v-recovery-cleanup-failed",
                            stage: "network-release",
                            detail: variant === "allocation-cleanup-failure"
                                ? "hyper-v-network-state-state-invalid"
                                : "hyper-v-network-elevation-cancelled",
                        },
                    }));
                    expect(existsSync(privateRoot)).toBe(true);
                    if (variant === "allocation-cleanup-failure") {
                        expect(networkStateBeforeCleanupFailure).not.toBeNull();
                        writeFileSync(networkStatePath, networkStateBeforeCleanupFailure!);
                    }
                } else if (variant === "recovery-native-failure") {
                    // The typed library's own code for the step that failed, not its bare category.
                    expect(body).toEqual(expect.objectContaining({
                        error: "hyper-v-create-invalid-result",
                        rollback: {
                            ok: false,
                            status: 502,
                            error: "hyper-v-recovery-failed",
                            detail: "hyper-v-ps-removeitemioerror-microsoft-powershell-commands-removeitemcommand",
                        },
                    }));
                    expect(existsSync(privateRoot)).toBe(true);
                } else if (variant === "wrong-disk") {
                    expect(body).toEqual(expect.objectContaining({
                        error: "hyper-v-create-invalid-result",
                        rollback: expect.objectContaining({ ok: false, error: "hyper-v-recovery-failed", detail: "hyper-v-delete-attachment-mismatch" }),
                    }));
                    expect(commandRunner.mock.calls.filter(([issued]) => nativeLibraryRequest(issued)?.operation === "Remove-VM")).toHaveLength(removeCallsBefore);
                    expect(existsSync(privateRoot)).toBe(true);
                } else if (vhdVariants.has(variant)) {
                    expect(body).toEqual(expect.objectContaining({
                        error: variant === "vhd-malformed" || variant === "vhd-clone-malformed" ? "hyper-v-create-invalid-result" : "provider-command-failed",
                        detail: variant === "vhd-native-failure" ? "hyper-v-base-image-not-found"
                            : variant === "vhd-missing-clone" ? "hyper-v-created-disk-not-found"
                                : variant === "vhd-reparse" ? "hyper-v-path-reparse-point-rejected"
                                    : variant === "vhd-clone-native-failure" || variant === "vhd-clone-malformed" ? "hyper-v-vm-disk-create-failed"
                                : variant === "vhd-malformed" ? "hyper-v-base-image-inspection-failed"
                                    : variant === "vhd-wrong-size" ? "hyper-v-created-disk-format-mismatch"
                                        : "hyper-v-base-image-parent-invalid",
                        rollback: expect.objectContaining({ ok: true, recoveredVm: false, removedDisk: false }),
                    }));
                    // A failed typed read still names its primitive; a policy mismatch has none.
                    if (["vhd-native-failure", "vhd-missing-clone", "vhd-reparse", "vhd-clone-native-failure", "vhd-malformed", "vhd-clone-malformed"].includes(variant)) {
                        expect(body.operation).toBe("Get-VHD");
                    } else {
                        expect(body).not.toHaveProperty("operation");
                    }
                    expect(createdVmNames.has(deviceId)).toBe(false);
                    expect(existsSync(privateRoot)).toBe(false);
                    const allocations = existsSync(networkStatePath) ? JSON.parse(readFileSync(networkStatePath, "utf8")).allocations : [];
                    expect(allocations).not.toEqual(expect.arrayContaining([expect.objectContaining({ ownerId, deviceId })]));
                } else if (variant === "provision-failure" || variant === "provision-ownership-failure" || variant === "provision-untagged-failure"
                    || variant === "typed-boot-failure" || variant === "typed-integration-failure" || variant === "typed-media-ambiguous"
                    || variant === "missing-credential" || variant === "state-claim-conflict") {
                    expect(body).toEqual(expect.objectContaining({
                        error: variant === "state-claim-conflict" ? "owner-device-id-conflict"
                            : variant === "missing-credential" ? "hyper-v-guest-provision-invalid-result" : "hyper-v-guest-provision-failed",
                        rollback: expect.objectContaining({ ok: true }),
                    }));
                    expect(body.rollback.result).toEqual({
                        mode: "exec", provider: "hyper-v", status: 0, stdoutPresent: true, stderrPresent: false,
                        outputRedacted: true, diagnosticCode: "hyper-v-rollback-command-failed",
                    });
                    expect(body.rollback).not.toHaveProperty("providerRecovery");
                    expect(body.rollback).not.toHaveProperty("execution");
                    if (variant === "provision-failure" || variant === "provision-ownership-failure" || variant === "provision-untagged-failure") {
                        expect(JSON.stringify(body)).not.toContain(provisioningSecretEcho);
                        expect(body.provisioning).toEqual(expect.objectContaining({
                            stdoutPresent: true,
                            stderrPresent: true,
                            outputRedacted: true,
                            diagnosticCode: variant === "provision-failure"
                                ? "hyper-v-provisioning-media-create-failed"
                                : variant === "provision-ownership-failure"
                                    ? "hyper-v-vm-ownership-mismatch"
                                    : "hyper-v-guest-provision-command-failed",
                        }));
                    }
                    if (variant === "typed-boot-failure" || variant === "typed-integration-failure" || variant === "typed-media-ambiguous") {
                        expect(JSON.stringify(body)).not.toContain(provisioningSecretEcho);
                        expect(body.provisioning).toEqual(expect.objectContaining({
                            status: 1, stdoutPresent: false, stderrPresent: true, outputRedacted: true,
                            diagnosticCode: variant === "typed-boot-failure" ? "hyper-v-guest-secure-boot-not-enabled"
                                : variant === "typed-integration-failure" ? "hyper-v-guest-integration-services-not-enabled"
                                    : "hyper-v-guest-provisioning-media-already-attached",
                        }));
                    }
                    if (variant === "missing-credential") {
                        expect(body.provisioning).toEqual(expect.objectContaining({ status: 0, outputRedacted: true }));
                    }
                    expect(existsSync(privateRoot)).toBe(false);
                    const allocations = existsSync(networkStatePath) ? JSON.parse(readFileSync(networkStatePath, "utf8")).allocations : [];
                    expect(allocations).not.toEqual(expect.arrayContaining([expect.objectContaining({ ownerId, deviceId })]));
                } else {
                    expect(body).toEqual(expect.objectContaining({
                        error: ["nonzero", "timeout", "overflow"].includes(variant) ? "provider-command-failed" : "hyper-v-create-invalid-result",
                        rollback: expect.objectContaining({ ok: true, removedDisk: true }),
                    }));
                    if (variant === "nonzero") {
                        // The typed client's own code, not the generic provider fallback.
                        expect(body.detail).toBe("hyper-v-windows-protocol-response-malformed");
                        expect(body.operation).toBe("New-VM");
                        expect(JSON.stringify(body)).not.toContain("host-specific secret");
                    }
                    expect(existsSync(privateRoot)).toBe(false);
                    const allocations = existsSync(networkStatePath) ? JSON.parse(readFileSync(networkStatePath, "utf8")).allocations : [];
                    expect(allocations).not.toEqual(expect.arrayContaining([expect.objectContaining({ ownerId, deviceId })]));
                }
            }
            expect(createIndex).toBe(variants.length);
            expect(recoveryCalls).toBe(variants.length - (variants.some(variant => variant === "wrong-disk") ? 1 : 0));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    }, 120000);

    // Rolling back a failed create is compensation, not a delete request. Tearing the shared
    // switch, gateway and NAT down behind it needs Administrator, which is a UAC prompt in an
    // unattended run and an orphaned allocation when nobody answers it.
    it.each([
        { name: "typed VM creation failure", failure: "vm-create", error: "provider-command-failed" },
        { name: "guest provisioning failure", failure: "provision", error: "hyper-v-guest-provision-failed" },
    ] as const)("keeps the shared Hyper-V fabric when a failed create compensates its only allocation ($name)", async ({ failure, error }) => {
        const cwd = join(process.env.HOME!, "broker-hyper-v-compensation-fabric-test");
        mkdirSync(cwd, { recursive: true });
        const ownerId = deviceLabOwnerId(cwd);
        const profileRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "images", "hyper-v", "windows-11");
        const imagePath = join(profileRoot, "base.vhdx");
        mkdirSync(profileRoot, { recursive: true });
        writeFileSync(imagePath, "owner-scoped-vhdx");
        writeFileSync(join(profileRoot, "manifest.json"), JSON.stringify({
            version: 3,
            profile: "windows-11",
            catalogId: "user-provided-vhdx",
            sourceUrl: null,
            sourceFormat: "vhdx",
            sourceSha256: null,
            licenseId: null,
            generation: 2,
            secureBootTemplate: "MicrosoftWindows",
            preparationVersion: 1,
            imagePath,
            sha256: createHash("sha256").update("owner-scoped-vhdx").digest("hex"),
            sizeBytes: 17,
            virtualSizeBytes: 64 * 1024 * 1024 * 1024,
            vhdType: "Dynamic",
            preparedAt: new Date().toISOString(),
        }));
        const networkStatePath = join(process.env.HOME!, ".ccc", "device-broker-private", "network", "hyper-v.json");
        const fabricMutations: string[] = [];
        const birthIds = new Set<string>();
        let deviceId: string | undefined;
        const commandRunner = vi.fn((command) => {
            const script = providerScript(command);
            if (failure === "provision" && script.includes("Write-CccIso $IsoFiles $ProvisioningMedia 'CCC_UNATTEND'")) {
                return { mode: command.mode, provider: command.provider, status: 1, stdout: "", stderr: "hyper-v-provisioning-media-create-failed: host detail" };
            }
            throw new Error("unexpected Hyper-V command");
        });
        configureTypedHyperVNetworkOperations(commandRunner, {
            simulateVmCreate: true,
            onOperation(request) {
                if (!deviceId) { deviceId = issuedHyperVFixtureDeviceId(ownerId, "windows-vm", birthIds); if (deviceId) birthIds.add(deviceId); }
                if (["New-VMSwitch", "New-NetIPAddress", "New-NetNat", "Remove-NetNat", "Remove-NetIPAddress", "Remove-VMSwitch"].includes(request.operation)) {
                    fabricMutations.push(request.operation);
                }
            },
            beforeOperation(request) {
                if (request.operation === "Remove-HostFiles") {
                    return { status: 0, stdout: nativeEnvelope(request.operation, [{ removedCount: 0 }]), stderr: "" };
                }
                if (request.operation === "Configure-VMGuestBoot") {
                    return { status: 0, stdout: nativeEnvelope(request.operation, []), stderr: "" };
                }
                if (failure === "vm-create" && request.operation === "New-VM") {
                    return { status: 1, stdout: "", stderr: "New-VM failed with a host-specific detail" };
                }
                return null;
            },
        });
        const server = createDeviceBrokerServer({
            cwd,
            host: "127.0.0.1",
            port: 0,
            platform: "win32",
            providerPaths: { "powershell.exe": "/fake/powershell.exe" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const create = () => fetch(ownerRpcEndpoint(baseUrl, ownerId), {
            method: "POST",
            headers: ownerRpcHeaders(ownerId),
            body: JSON.stringify({ method: "broker.command.invoke", params: { backend: "windows-vm", command: "device_create", name: "Compensated VM", profile: "windows-11" } }),
        });
        try {
            for (let birth = 0; birth < 2; birth += 1) {
                deviceId = undefined;
                const response = await create();
                const body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(502);
                expect(body).toEqual(expect.objectContaining({ error, rollback: expect.objectContaining({ ok: true }) }));
                // The fabric is built once for the first create and never torn down, so neither
                // rollback nor the second create needed an administrator transaction.
                expect(fabricMutations).toEqual(["New-VMSwitch", "New-NetIPAddress", "New-NetNat"]);
                expect(JSON.parse(readFileSync(networkStatePath, "utf8"))).toMatchObject({
                    managedSwitch: true,
                    managedGateway: true,
                    managedNat: true,
                    allocations: [],
                });
                expect(deviceId).toMatch(/^windows-vm-[a-f0-9-]{36}$/);
                expect(existsSync(join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "windows-vm", deviceId!))).toBe(false);
            }
            expect(birthIds.size).toBe(2);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    }, 60000);

    // A post-create rollback that fails names its own cause: a native removal failure keeps its
    // id, and a failed network release is reported by stage beside artifacts it never touched.
    it.each([
        { name: "native removal failure", failure: "remove-host-files" },
        { name: "network release failure", failure: "release" },
    ] as const)("reports a failed provisioning rollback by its own cause ($name)", async ({ failure }) => {
        const cwd = join(process.env.HOME!, "broker-hyper-v-rollback-cause-test");
        mkdirSync(cwd, { recursive: true });
        const ownerId = deviceLabOwnerId(cwd);
        const profileRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "images", "hyper-v", "windows-11");
        const imagePath = join(profileRoot, "base.vhdx");
        mkdirSync(profileRoot, { recursive: true });
        writeFileSync(imagePath, "owner-scoped-vhdx");
        writeFileSync(join(profileRoot, "manifest.json"), JSON.stringify({
            version: 3,
            profile: "windows-11",
            catalogId: "user-provided-vhdx",
            sourceUrl: null,
            sourceFormat: "vhdx",
            sourceSha256: null,
            licenseId: null,
            generation: 2,
            secureBootTemplate: "MicrosoftWindows",
            preparationVersion: 1,
            imagePath,
            sha256: createHash("sha256").update("owner-scoped-vhdx").digest("hex"),
            sizeBytes: 17,
            virtualSizeBytes: 64 * 1024 * 1024 * 1024,
            vhdType: "Dynamic",
            preparedAt: new Date().toISOString(),
        }));
        let privateRoot = "";
        let provisioningFailed = false;
        const commandRunner = vi.fn((command) => {
            if (providerScript(command).includes("Write-CccIso $IsoFiles $ProvisioningMedia 'CCC_UNATTEND'")) {
                provisioningFailed = true;
                if (failure === "release") {
                    vi.mocked(releaseHyperVNetworkAllocationAndCleanupOutcome).mockResolvedValueOnce({
                        ok: false,
                        released: false,
                        statePresent: true,
                        remaining: 1,
                        error: "hyper-v-network-elevation-cancelled",
                        networkCleanup: null,
                    });
                }
                return { mode: command.mode, provider: command.provider, status: 1, stdout: "", stderr: "hyper-v-provisioning-media-create-failed: host detail" };
            }
            throw new Error("unexpected Hyper-V command");
        });
        configureTypedHyperVNetworkOperations(commandRunner, {
            simulateVmCreate: true,
            beforeOperation(request) {
                if (!privateRoot) { const id = issuedHyperVFixtureDeviceId(ownerId, "windows-vm"); if (id) privateRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "windows-vm", id); }
                if (request.operation === "Remove-HostFiles") {
                    if (failure === "remove-host-files" && provisioningFailed) {
                        return { status: 1, stdout: JSON.stringify({ schemaVersion: 1, operation: request.operation, ok: false,
                            errorCode: "RemoveItemIOError-Microsoft.PowerShell.Commands.RemoveItemCommand" }),
                        stderr: "Remove-Item : C:\\host-secret\\rollback-cause" };
                    }
                    return { status: 0, stdout: nativeEnvelope(request.operation, [{ removedCount: 0 }]), stderr: "" };
                }
                if (request.operation === "Configure-VMGuestBoot") {
                    return { status: 0, stdout: nativeEnvelope(request.operation, []), stderr: "" };
                }
                return null;
            },
        });
        const server = createDeviceBrokerServer({
            cwd,
            host: "127.0.0.1",
            port: 0,
            platform: "win32",
            providerPaths: { "powershell.exe": "/fake/powershell.exe" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({ method: "broker.command.invoke", params: { backend: "windows-vm", command: "device_create", name: "Rollback cause VM", profile: "windows-11" } }),
            });
            const body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(502);
            expect(body.error).toBe("hyper-v-guest-provision-failed");
            if (failure === "remove-host-files") {
                expect(body.rollback).toEqual(expect.objectContaining({
                    attempted: true,
                    ok: false,
                    reason: "hyper-v-rollback-command-failed",
                    result: expect.objectContaining({
                        diagnosticCode: "hyper-v-ps-removeitemioerror-microsoft-powershell-commands-removeitemcommand",
                    }),
                }));
            } else {
                expect(body.rollback).toEqual({
                    attempted: true,
                    ok: false,
                    stage: "network-release",
                    result: {
                        mode: "exec", provider: "hyper-v", status: 0, stdoutPresent: true, stderrPresent: false,
                        outputRedacted: true, diagnosticCode: "hyper-v-rollback-command-failed",
                    },
                    artifacts: { ok: false, attempted: false, removed: false },
                    allocation: { ok: false, released: false, error: "hyper-v-network-elevation-cancelled" },
                });
            }
            expect(body.rollback).not.toHaveProperty("providerRecovery");
            expect(body.rollback).not.toHaveProperty("observation");
            expect(body.rollback).not.toHaveProperty("execution");
            expect(existsSync(privateRoot)).toBe(true);
            expect(JSON.stringify(body)).not.toContain("host-secret");
            expect(JSON.stringify(body)).not.toContain("host detail");
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    }, 60000);

    // A create that fails without a rollback of its own is compensated by the create wrapper. When
    // that compensation's network release fails, the stage is reported beside the failure it was
    // compensating, so neither is lost.
    it("names the stage of a failed wrapper compensation beside the create failure it followed", async () => {
        const cwd = join(process.env.HOME!, "broker-hyper-v-wrapper-compensation-test");
        mkdirSync(cwd, { recursive: true });
        const ownerId = deviceLabOwnerId(cwd);
        const profileRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "images", "hyper-v", "windows-11");
        const imagePath = join(profileRoot, "base.vhdx");
        mkdirSync(profileRoot, { recursive: true });
        writeFileSync(imagePath, "owner-scoped-vhdx");
        writeFileSync(join(profileRoot, "manifest.json"), JSON.stringify({
            version: 3,
            profile: "windows-11",
            catalogId: "user-provided-vhdx",
            sourceUrl: null,
            sourceFormat: "vhdx",
            sourceSha256: null,
            licenseId: null,
            generation: 2,
            secureBootTemplate: "MicrosoftWindows",
            preparationVersion: 1,
            imagePath,
            sha256: createHash("sha256").update("owner-scoped-vhdx").digest("hex"),
            sizeBytes: 17,
            virtualSizeBytes: 64 * 1024 * 1024 * 1024,
            vhdType: "Dynamic",
            preparedAt: new Date().toISOString(),
        }));
        let privateRoot = "";
        const movedRoot = join(cwd, "moved-private-root");
        let swapped = false;
        const commandRunner = vi.fn(() => {
            throw new Error("unexpected Hyper-V command");
        });
        configureTypedHyperVNetworkOperations(commandRunner, {
            simulateVmCreate: true,
            onOperation(request) {
                // Once the incarnation is on record and the allocation is being made, the private
                // root turns into a symlink, so the create fails its own root check with no rollback.
                if (!swapped && request.operation === "New-VMSwitch") {
                    const deviceId = issuedHyperVFixtureDeviceId(ownerId, "windows-vm")!;
                    expect(deviceId).toMatch(/^windows-vm-[a-f0-9-]{36}$/);
                    privateRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "windows-vm", deviceId);
                    swapped = true;
                    rmSync(movedRoot, { recursive: true, force: true });
                    renameSync(privateRoot, movedRoot);
                    directorySymlink(movedRoot, privateRoot);
                    vi.mocked(releaseHyperVNetworkAllocationAndCleanupOutcome).mockResolvedValueOnce({
                        ok: false,
                        released: false,
                        statePresent: true,
                        remaining: 1,
                        error: "hyper-v-network-elevation-cancelled",
                        networkCleanup: null,
                    });
                }
            },
            beforeOperation(request) {
                if (request.operation === "Remove-HostFiles") {
                    return { status: 0, stdout: nativeEnvelope(request.operation, [{ removedCount: 0 }]), stderr: "" };
                }
                return null;
            },
        });
        const server = createDeviceBrokerServer({
            cwd,
            host: "127.0.0.1",
            port: 0,
            platform: "win32",
            providerPaths: { "powershell.exe": "/fake/powershell.exe" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({ method: "broker.command.invoke", params: { backend: "windows-vm", command: "device_create", name: "Wrapper compensation", profile: "windows-11" } }),
            });
            const body = await response.json();
            expect(swapped).toBe(true);
            expect(response.status, JSON.stringify(body)).toBe(502);
            expect(body).toEqual(expect.objectContaining({
                error: "hyper-v-create-allocation-cleanup-failed",
                detail: "hyper-v-network-elevation-cancelled",
                stage: "network-release",
                lifecycleFailure: expect.objectContaining({
                    error: "hyper-v-private-root-invalid",
                    detail: "hyper-v-private-root-path-symlink-rejected",
                }),
            }));
        } finally {
            await close(server);
            rmSync(privateRoot, { force: true });
            cleanupOwner(ownerId);
            rmSync(movedRoot, { recursive: true, force: true });
        }
    });

    // The 502 detail names what failed: the typed library's code in a bounded family, with the
    // operation that raised it, and never the host text that came back beside it.
    it.each([
        {
            name: "native error id",
            operation: "New-VM",
            diagnostics: {},
            result: {
                status: 1,
                stdout: JSON.stringify({ schemaVersion: 1, operation: "New-VM", ok: false, errorCode: "InvalidParameter-Microsoft.HyperV.PowerShell.Commands.NewVM" }),
                stderr: "New-VM : host-specific secret at C:\\Users\\secret-user\\vm",
            },
            detail: "hyper-v-ps-invalidparameter-microsoft-hyperv-powershell-commands-newvm",
        },
        {
            name: "transport failure",
            operation: "New-VM",
            diagnostics: {},
            result: { status: null, stdout: "", stderr: "host-specific secret", error: "spawn C:\\Users\\secret-user\\powershell.exe failed" },
            detail: "hyper-v-windows-transport-executor-failed",
        },
        {
            name: "firmware native diagnostics",
            operation: "Set-VMFirmware",
            diagnostics: { nativeHResult: -2147024809, nativeErrorCategory: 5 },
            result: {
                status: 1,
                stdout: JSON.stringify({ schemaVersion: 1, operation: "Set-VMFirmware", ok: false,
                    errorCode: "InvalidParameter-Microsoft.HyperV.PowerShell.Commands.SetVMFirmware",
                    nativeHResult: -2147024809, nativeErrorCategory: 5 }),
                stderr: "host secret at C:\\private\\file",
            },
            detail: "hyper-v-ps-invalidparameter-microsoft-hyperv-powershell-commands-setvmfirmware",
        },
    ] as const)("reports a failed typed create by its own code and operation ($name)", async ({ result, detail, operation, diagnostics }) => {
        const cwd = join(process.env.HOME!, "broker-hyper-v-typed-create-code-test");
        mkdirSync(cwd, { recursive: true });
        const ownerId = deviceLabOwnerId(cwd);
        const profileRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "images", "hyper-v", "windows-11");
        const imagePath = join(profileRoot, "base.vhdx");
        mkdirSync(profileRoot, { recursive: true });
        writeFileSync(imagePath, "owner-scoped-vhdx");
        writeFileSync(join(profileRoot, "manifest.json"), JSON.stringify({
            version: 3,
            profile: "windows-11",
            catalogId: "user-provided-vhdx",
            sourceUrl: null,
            sourceFormat: "vhdx",
            sourceSha256: null,
            licenseId: null,
            generation: 2,
            secureBootTemplate: "MicrosoftWindows",
            preparationVersion: 1,
            imagePath,
            sha256: createHash("sha256").update("owner-scoped-vhdx").digest("hex"),
            sizeBytes: 17,
            virtualSizeBytes: 64 * 1024 * 1024 * 1024,
            vhdType: "Dynamic",
            preparedAt: new Date().toISOString(),
        }));
        const commandRunner = vi.fn(() => {
            throw new Error("unexpected Hyper-V command");
        });
        configureTypedHyperVNetworkOperations(commandRunner, {
            simulateVmCreate: true,
            beforeOperation(request) {
                if (request.operation === "Remove-HostFiles") {
                    return { status: 0, stdout: nativeEnvelope(request.operation, [{ removedCount: 0 }]), stderr: "" };
                }
                return request.operation === operation ? result : null;
            },
        });
        const server = createDeviceBrokerServer({
            cwd,
            host: "127.0.0.1",
            port: 0,
            platform: "win32",
            providerPaths: { "powershell.exe": "/fake/powershell.exe" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({ method: "broker.command.invoke", params: { backend: "windows-vm", command: "device_create", name: "Typed create code", profile: "windows-11" } }),
            });
            const body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(502);
            expect(body).toEqual(expect.objectContaining({
                error: "provider-command-failed",
                detail,
                operation,
                ...diagnostics,
                rollback: expect.objectContaining({ ok: true }),
            }));
            expect(JSON.stringify(body)).not.toContain("secret");
            expect(JSON.stringify(body)).not.toContain("Microsoft.HyperV");
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    }, 60000);

    // An accepted orphan journal may finish its captured cleanup before stop/delete.
    // Chosen-ID creation is refused before it can authorize that recovery.
    it.each([
        { command: "device_stop", keepsFabric: true, status: 404, error: "owner-device-not-found" },
        { command: "device_create", keepsFabric: true, status: 400, error: "vm-create-device-id-not-supported" },
        { command: "device_delete", keepsFabric: false, status: 200, error: null },
    ] as const)("honors accepted orphan journal authority and chosen-ID refusal ahead of $command", async ({ command, keepsFabric, status, error }) => {
        const cwd = join(process.env.HOME!, "broker-hyper-v-journal-fabric-test");
        mkdirSync(cwd, { recursive: true });
        const ownerId = deviceLabOwnerId(cwd);
        const deviceId = "journal-fabric";
        const incarnationId = "c".repeat(32);
        const vmId = "12345678-1234-1234-1234-123456789abc";
        const vmName = hyperVVmName(ownerId, deviceId, incarnationId);
        const privateRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "owners", ownerId, "windows-vm", deviceId);
        const deviceRoot = join(privateRoot, "artifacts");
        const diskPath = join(deviceRoot, "disks", "root.vhdx");
        mkdirSync(dirname(diskPath), { recursive: true });
        writeFileSync(diskPath, "fake-root-vhdx");
        writeFileSync(join(deviceRoot, "operation.json"), JSON.stringify({
            version: 1,
            operationId: "11111111-2222-3333-4444-555555555555",
            ownerId,
            deviceId,
            incarnationId,
            command: "device_delete",
            vmId,
            vmName,
            diskPath,
            startedAt: new Date().toISOString(),
        }));
        const networkRoot = join(process.env.HOME!, ".ccc", "device-broker-private", "network");
        const networkStatePath = join(networkRoot, "hyper-v.json");
        mkdirSync(networkRoot, { recursive: true });
        writeFileSync(networkStatePath, JSON.stringify({
            version: 1,
            switchName: "CCC Device Lab",
            switchId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
            marker: "ccc-device-lab:hyper-v-network:v1",
            natName: "CCCDeviceLab",
            natInstanceId: "ccc-nat-instance-1",
            prefix: "172.29.0.0/24",
            gateway: "172.29.0.1",
            outboundPolicy: "nat",
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
            allocations: [{ ownerId, deviceId, incarnationId, address: "172.29.0.20", macAddress: "02:11:22:33:44:55", allocatedAt: new Date().toISOString() }],
        }));
        const fabricTeardowns: string[] = [];
        const commandRunner = vi.fn(() => {
            throw new Error("unexpected Hyper-V command");
        });
        configureTypedHyperVNetworkOperations(commandRunner, {
            onOperation(request) {
                if (["Remove-NetNat", "Remove-NetIPAddress", "Remove-VMSwitch"].includes(request.operation)) {
                    fabricTeardowns.push(request.operation);
                }
            },
            beforeOperation(request) {
                // The journaled VM is already gone; the replay proves that and finishes the delete.
                if (request.operation === "Get-VM" && request.selector) {
                    return { status: 0, stdout: nativeEnvelope(request.operation, []), stderr: "" };
                }
                if (request.operation === "Remove-HostFiles") {
                    return { status: 0, stdout: nativeEnvelope(request.operation, [{ removedCount: 1 }]), stderr: "" };
                }
                return null;
            },
        });
        const server = createDeviceBrokerServer({
            cwd,
            host: "127.0.0.1",
            port: 0,
            platform: "win32",
            providerPaths: { "powershell.exe": "/fake/powershell.exe" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: command === "device_create"
                        ? { backend: "windows-vm", command, deviceId, name: "Journal fabric", profile: "windows-11" }
                        : { backend: "windows-vm", command, deviceId },
                }),
            });
            const body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(status);
            if (command === "device_create") {
                expect(body).toMatchObject({ error });
                expect(existsSync(privateRoot)).toBe(true);
                expect(fabricTeardowns).toEqual([]);
                expect(commandRunner).not.toHaveBeenCalled();
                expect(JSON.parse(readFileSync(networkStatePath, "utf8")).allocations).toEqual([
                    expect.objectContaining({ ownerId, deviceId, incarnationId }),
                ]);
                return;
            }
            expect(existsSync(privateRoot)).toBe(false);
            if (keepsFabric) {
                expect(body).toEqual(expect.objectContaining({ error }));
                expect(fabricTeardowns).toEqual([]);
                expect(JSON.parse(readFileSync(networkStatePath, "utf8"))).toMatchObject({
                    managedSwitch: true,
                    managedGateway: true,
                    managedNat: true,
                    allocations: [],
                });
            } else {
                expect(body).toEqual(expect.objectContaining({
                    result: expect.objectContaining({
                        reconciled: true,
                        hyperVNetworkAllocationCleanup: expect.objectContaining({
                            released: true,
                            remaining: 0,
                            networkCleanup: expect.objectContaining({ removedNat: true, removedGateway: true, removedSwitch: true }),
                        }),
                    }),
                }));
                expect(fabricTeardowns).toEqual(["Remove-NetNat", "Remove-NetIPAddress", "Remove-VMSwitch"]);
                expect(existsSync(networkStatePath)).toBe(false);
            }
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("refreshes canonical Windows Sandbox configs before starting existing definitions", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-windows-config-refresh-test");
        const deviceId = "windows-refresh";
        const deviceRoot = join(backendRoot(ownerId, "windows"), deviceId);
        const configPath = join(deviceRoot, `${deviceId}.wsb`);
        mkdirSync(deviceRoot, { recursive: true });
        writeFileSync(configPath, "<Configuration>stale nested mapping</Configuration>");
        writeBrokerDevices(ownerId, "windows", [{
            id: deviceId,
            backend: "windows-sandbox",
            status: "stopped",
            configPath,
            sandboxId: "12345678-1234-4234-9234-1234567890ab",
            networking: true,
            clipboard: false,
            vgpu: false,
            memoryMb: 3072,
            minimized: false,
        }]);
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            status: 0,
            stdout: "",
            stderr: "",
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-windows-config-refresh-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { wsb: "/fake/wsb" },
            commandRunner,
            platform: "linux",
        });
        const baseUrl = await listen(server);
        try {
            const started = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_start", deviceId },
                }),
            });
            expect(started.status).toBe(200);
            const startedBody = await started.json() as { result: { providerCommand: { args: string[] } } };
            const config = readFileSync(configPath, "utf-8");
            expect(config).not.toContain("stale nested mapping");
            expect(config).toContain("<Networking>Enable</Networking>");
            expect(config).toContain("<MemoryInMB>3072</MemoryInMB>");
            expect(config).not.toContain("<SandboxFolder>C:\\ccc\\scratch</SandboxFolder>");
            expect(config).toContain("<SandboxFolder>C:\\ccc\\scratch\\inbox</SandboxFolder>");
            expect(config.match(/<MappedFolder>/g)).toHaveLength(5);
            expect(startedBody.result.providerCommand.args).toEqual(expect.arrayContaining(["--config", config]));
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({
                provider: "wsb",
                args: expect.arrayContaining(["--config", config]),
            }), expect.any(Object));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("keeps physical lifecycle state fenced by its owner lease", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-physical-lifecycle-test");
        const deviceId = "android-physical-owned";
        const serial = "USB-PHYSICAL-OWNED";
        const claimId = "claim-physical-owned";
        const claimNonce = "nonce-physical-owned";
        const attachedDevice = {
            id: deviceId,
            backend: "android-device",
            physical: true,
            serial,
            status: "attached",
            leaseClaimId: claimId,
            leaseClaimNonce: claimNonce,
        };
        writeBrokerDevices(ownerId, "android-device", [attachedDevice]);
        const leaseDir = join(process.env.HOME!, ".ccc/devices/physical-leases/android-device/locks");
        const leaseFile = join(leaseDir, `${encodeURIComponent(serial)}.json`);
        mkdirSync(leaseDir, { recursive: true });
        writeFileSync(leaseFile, JSON.stringify({
            backend: "android-device",
            hardwareId: serial,
            ownerId,
            deviceId,
            claimId,
            claimNonce,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
        }));
        /** Whether the lease was locked when the owner record of the phone was written. */
        const leaseLockedAt: boolean[] = [];
        const rename = fixtureFs.renameSync;
        vi.spyOn(fixtureFs, "renameSync").mockImplementation((from, to) => {
            if (String(to).endsWith(join("android-device", "devices.json"))) leaseLockedAt.push(existsSync(join(leaseDir, `${encodeURIComponent(serial)}.mutation.lock`)));
            rename(from, to);
        });
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args,
            status: 0,
            stdout: command.provider === "adb" ? "device\n" : "",
            stderr: "",
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-physical-lifecycle-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        const invoke = (command: string) => fetch(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify({
                method: "broker.command.invoke",
                params: { backend: "android-device", command, deviceId, dryRun: false },
            }),
        });
        try {
            writeBrokerDevices(ownerId, "android-device", [{ ...attachedDevice, leaseClaimNonce: undefined }]);
            const missingClaimNonce = await invoke("device_start");
            expect(missingClaimNonce.status).toBe(409);
            expect(await missingClaimNonce.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "physical-device-not-attached",
            }));

            writeBrokerDevices(ownerId, "android-device", [attachedDevice]);
            const started = await invoke("device_start");
            expect(started.status).toBe(200);
            expect(await started.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    device: expect.objectContaining({ id: deviceId, status: "attached" }),
                }),
            }));
            expect(existsSync(leaseFile)).toBe(true);

            const stateFile = join(backendRoot(ownerId, "android-device"), "devices.json");
            const stateBeforeStaleStop = JSON.parse(readFileSync(stateFile, "utf8")) as { devices: Array<Record<string, unknown>> };
            writeBrokerDevices(ownerId, "android-device", stateBeforeStaleStop.devices.map((device) => ({
                ...device,
                appium: {
                    authority: "host-broker",
                    processOwner: "host-broker",
                    startedBy: "broker.appium.start",
                    runtimeId: "physical-stop-appium-runtime",
                    serverPid: 12345,
                },
                recording: {
                    authority: "host-broker",
                    processOwner: "host-broker",
                    startedBy: "broker.device.recording.start",
                    pid: 12346,
                },
            })));
            const currentLease = JSON.parse(readFileSync(leaseFile, "utf8")) as Record<string, unknown>;
            writeFileSync(leaseFile, JSON.stringify({ ...currentLease, claimNonce: "successor-physical-stop-nonce" }));
            commandRunner.mockClear();
            const staleStop = await invoke("device_stop");
            expect(staleStop.status).toBe(409);
            expect(await staleStop.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "physical-lease-cleanup-failed",
                result: expect.objectContaining({
                    invoked: false,
                    physicalLeaseCleanup: expect.objectContaining({ ok: false, status: 409 }),
                }),
            }));
            expect(commandRunner).not.toHaveBeenCalled();
            const stateAfterStaleStop = JSON.parse(readFileSync(stateFile, "utf8")) as { devices: Array<Record<string, unknown>> };
            expect(stateAfterStaleStop.devices[0]).toEqual(expect.objectContaining({
                status: "attached",
                appium: expect.objectContaining({ runtimeId: "physical-stop-appium-runtime" }),
                recording: expect.objectContaining({ pid: 12346 }),
            }));
            writeFileSync(leaseFile, JSON.stringify(currentLease));

            const stopped = await invoke("device_stop");
            expect(stopped.status).toBe(200);
            expect(await stopped.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    device: expect.objectContaining({
                        id: deviceId,
                        status: "detached",
                        leaseClaimId: null,
                        leaseClaimNonce: null,
                    }),
                    physicalLeaseCleanup: expect.objectContaining({ ok: true, status: 200 }),
                    auxiliaryCleanup: expect.objectContaining({
                        ok: true,
                        appium: expect.objectContaining({ cleared: true }),
                        recording: expect.objectContaining({ cleared: true }),
                    }),
                }),
            }));
            expect(existsSync(leaseFile)).toBe(false);

            const restartedWithoutLease = await invoke("device_start");
            expect(restartedWithoutLease.status).toBe(409);
            expect(await restartedWithoutLease.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "physical-device-not-attached",
            }));

            const deleted = await invoke("device_delete");
            expect(deleted.status).toBe(200);
            expect(await deleted.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({ device: null }),
            }));
            const state = JSON.parse(readFileSync(stateFile, "utf8")) as { devices: unknown[] };
            expect(state.devices).toEqual([]);

            writeBrokerDevices(ownerId, "android-device", [attachedDevice]);
            writeFileSync(leaseFile, JSON.stringify(currentLease));
            leaseLockedAt.length = 0;
            expect((await invoke("device_delete")).status).toBe(200);
            expect(leaseLockedAt.length).toBeGreaterThan(0);
            expect(leaseLockedAt).not.toContain(false);
            expect(existsSync(leaseFile)).toBe(false);
        } finally {
            await close(server);
        }
    });

    it("fences physical backend tools and broker-managed recording with the exact live lease", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-physical-tool-lease-test");
        const deviceId = "android-physical-tools";
        const serial = "USB-PHYSICAL-TOOLS";
        const claimId = "claim-physical-tools";
        const claimNonce = "nonce-physical-tools";
        const attachedDevice = {
            id: deviceId,
            backend: "android-device",
            physical: true,
            serial,
            status: "attached",
            leaseClaimId: claimId,
            leaseClaimNonce: claimNonce,
        };
        writeBrokerDevices(ownerId, "android-device", [attachedDevice]);
        const leaseDir = join(process.env.HOME!, ".ccc/devices/physical-leases/android-device/locks");
        const leaseFile = join(leaseDir, `${encodeURIComponent(serial)}.json`);
        mkdirSync(leaseDir, { recursive: true });
        writeFileSync(leaseFile, JSON.stringify({
            backend: "android-device",
            hardwareId: serial,
            ownerId,
            deviceId,
            claimId,
            claimNonce,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
        }));
        const commandRunner = vi.fn(() => ({ mode: "exec", provider: "adb", status: 0, stdout: "", stderr: "" }));
        const deviceToolRunner = vi.fn(async () => ({
            status: 200,
            payload: { ok: true, result: { provider: "test-device-tool" } },
        }));
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-physical-tool-lease-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb" },
            commandRunner,
            deviceToolRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        const invokeRpc = (method: string, params: Record<string, unknown>) => fetch(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify({ method, params }),
        });
        const invoke = (tool: string) => invokeRpc("broker.device.tool.invoke", { tool, backend: "android-device", deviceId });
        const invokeLifecycle = (command: "device_status" | "device_start") => invokeRpc("broker.command.invoke", {
            backend: "android-device",
            command,
            deviceId,
        });
        try {
            const status = await invoke("device_status");
            expect(status.status).toBe(200);
            expect(deviceToolRunner).toHaveBeenCalledTimes(1);
            const lifecycleStatus = await invokeLifecycle("device_status");
            expect(lifecycleStatus.status).toBe(200);
            expect(commandRunner).toHaveBeenCalledTimes(1);
            expect(JSON.parse(readFileSync(leaseFile, "utf8"))).toEqual(expect.objectContaining({
                ownerId,
                deviceId,
                claimId,
                claimNonce,
                heartbeatAt: expect.any(String),
            }));

            const currentLease = JSON.parse(readFileSync(leaseFile, "utf8")) as Record<string, unknown>;
            writeFileSync(leaseFile, JSON.stringify({ ...currentLease, claimNonce: "successor-tool-nonce" }));

            const exec = await invokeRpc("broker.device.tool.invoke", {
                tool: "device_exec", backend: "android-device", deviceId, command: "true",
            });
            expect(exec.status).toBe(409);
            expect(await exec.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "physical-device-not-attached",
                leaseError: "physical-lease-operation-mismatch",
            }));
            expect(deviceToolRunner).toHaveBeenCalledTimes(1);

            const staleLifecycleStatus = await invokeLifecycle("device_status");
            expect(staleLifecycleStatus.status).toBe(409);
            expect(await staleLifecycleStatus.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "physical-device-not-attached",
                leaseError: "physical-lease-operation-mismatch",
            }));
            const staleLifecycleStart = await invokeLifecycle("device_start");
            expect(staleLifecycleStart.status).toBe(409);
            expect(await staleLifecycleStart.json()).toEqual(expect.objectContaining({ ok: false, error: "physical-device-not-attached" }));
            expect(commandRunner).toHaveBeenCalledTimes(1);

            const recordStart = await invoke("device_record_video_start");
            expect(recordStart.status).toBe(409);
            expect(await recordStart.json()).toEqual(expect.objectContaining({ ok: false, error: "physical-device-not-attached" }));
            expect(commandRunner).toHaveBeenCalledTimes(1);

            writeBrokerDevices(ownerId, "android-device", [{
                ...attachedDevice,
                recording: { active: true, pid: 24680, provider: "adb-screenrecord", remotePath: "/sdcard/owned.mp4" },
            }]);
            const recordStop = await invoke("device_record_video_stop");
            expect(recordStop.status).toBe(409);
            expect(await recordStop.json()).toEqual(expect.objectContaining({ ok: false, error: "physical-device-not-attached" }));
            expect(commandRunner).toHaveBeenCalledTimes(1);
            expect(killSpy.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([]);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("restores the exact physical lease when lifecycle state persistence fails", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-physical-state-write-failure-test");
        const deviceId = "android-physical-state-write-failure";
        const serial = "USB-PHYSICAL-STATE-WRITE-FAILURE";
        const claimId = "claim-state-write-failure";
        const claimNonce = "nonce-state-write-failure";
        const root = writeBrokerDevices(ownerId, "android-device", [{
            id: deviceId,
            backend: "android-device",
            physical: true,
            serial,
            status: "attached",
            leaseClaimId: claimId,
            leaseClaimNonce: claimNonce,
        }]);
        mkdirSync(join(root, "operations"), { recursive: true });
        const leaseDir = join(process.env.HOME!, ".ccc/devices/physical-leases/android-device/locks");
        const leaseFile = join(leaseDir, `${encodeURIComponent(serial)}.json`);
        mkdirSync(leaseDir, { recursive: true });
        const originalExpiry = new Date(Date.now() + 10_000).toISOString();
        writeFileSync(leaseFile, JSON.stringify({
            backend: "android-device",
            hardwareId: serial,
            ownerId,
            deviceId,
            claimId,
            claimNonce,
            expiresAt: originalExpiry,
        }));
        let failProviderCommand = true;
        let failStateWrite = false;
        const rename = fixtureFs.renameSync;
        vi.spyOn(fixtureFs, "renameSync").mockImplementation((source, target) => {
            if (failStateWrite && String(target) === join(root, "devices.json")) throw Object.assign(new Error("injected state write failure"), { code: "EIO" });
            return rename(source, target);
        });
        const commandRunner = vi.fn((command) => {
            // Persistence failure is injected at commit, independent of host chmod semantics.
            return {
                mode: command.mode,
                provider: command.provider,
                executable: command.executable,
                args: command.args,
                status: failProviderCommand && command.provider === "android-device" ? 1 : 0,
                stdout: "",
                stderr: "",
            };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-physical-state-write-failure-test",
            host: "127.0.0.1",
            port: 0,
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        const stop = () => fetch(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify({
                method: "broker.command.invoke",
                params: { backend: "android-device", command: "device_stop", deviceId, dryRun: false },
            }),
        });
        try {
            const providerFailed = await stop();
            expect(providerFailed.status).toBe(502);
            expect(await providerFailed.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "provider-command-failed",
            }));
            expect(existsSync(leaseFile)).toBe(true);
            const providerFailureState = JSON.parse(readFileSync(join(root, "devices.json"), "utf8")) as { devices: Array<Record<string, unknown>> };
            expect(providerFailureState.devices[0]).toEqual(expect.objectContaining({
                status: "attached",
                leaseClaimId: claimId,
                leaseClaimNonce: claimNonce,
            }));

            failProviderCommand = false;
            failStateWrite = true;
            const failed = await stop();
            expect(failed.status).toBe(500);
            expect(await failed.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "owner-state-write-failed",
                result: expect.objectContaining({
                    leaseRollback: expect.objectContaining({
                        attempted: true,
                        ok: true,
                        lease: expect.objectContaining({ ownerId, deviceId, claimId, claimNonce }),
                    }),
                }),
            }));
            const restoredLease = JSON.parse(readFileSync(leaseFile, "utf8")) as Record<string, unknown>;
            expect(restoredLease).toEqual(expect.objectContaining({ ownerId, deviceId, claimId, claimNonce }));
            expect(Date.parse(String(restoredLease.expiresAt))).toBeGreaterThan(Date.parse(originalExpiry));
            const failedState = JSON.parse(readFileSync(join(root, "devices.json"), "utf8")) as { devices: Array<Record<string, unknown>> };
            expect(failedState.devices[0]).toEqual(expect.objectContaining({
                status: "attached",
                leaseClaimId: claimId,
                leaseClaimNonce: claimNonce,
            }));

            chmodSync(root, 0o700);
            failStateWrite = false;
            const recovered = await stop();
            expect(recovered.status).toBe(200);
            expect(existsSync(leaseFile)).toBe(false);
        } finally {
            chmodSync(root, 0o700);
            await close(server);
            cleanupOwner(ownerId);
            rmSync(leaseFile, { force: true });
        }
    });

    it("creates same-name Unicode macOS definitions with distinct returned IDs and owner-scoped provider roots", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-macos-create-test");
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-macos-create-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { tart: "/fake/tart" },
            commandRunner: (command) => ({
                mode: command.mode,
                provider: command.provider,
                executable: command.executable,
                args: command.args || [],
                status: 0,
                stdout: "ok",
                stderr: "",
            }),
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const created = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "macos-vm",
                        command: "device_create",
                        name: "Broker 한글 Mac",
                        provider: "tart",
                        image: "ccc-macos-base",
                        headless: true,
                    },
                }),
            });
            expect(created.status).toBe(200);
            const body = await created.json() as { result: { device: { id: string; provider: string; providerInstance: string; image: string; status: string; ssh?: { user?: string; password?: string; passwordConfigured?: boolean } }; execution: { providerExecution: string; command?: { provider: string; args: string[] } } } };
            const deviceId = body.result.device.id;
            expect(deviceId).toMatch(/^macos-[a-f0-9-]{36}$/);
            expect(body.result.device).toEqual(expect.objectContaining({
                id: deviceId,
                name: "Broker 한글 Mac",
                provider: "tart",
                providerInstance: `ccc-${ownerId}-${deviceId}`,
                image: "ccc-macos-base",
                status: "stopped",
                headless: true,
                authority: "host-broker",
            }));
            expect(body.result.device.ssh?.user).toBe("admin");
            expect(body.result.device.ssh?.password).toBeUndefined();
            expect(body.result.device.ssh?.passwordConfigured).toBe(true);
            const state = JSON.parse(readFileSync(join(backendRoot(ownerId, "macos"), "devices.json"), "utf8")) as { devices: Array<{ ssh?: { user?: string; password?: string } }> };
            expect(state.devices[0]?.ssh?.user).toBe("admin");
            expect(state.devices[0]?.ssh?.password).toBe("admin");
            expect(body.result.execution.providerExecution).toBe("executed");
            expect(body.result.execution.command).toEqual(expect.objectContaining({
                provider: "tart",
                args: ["clone", "ccc-macos-base", `ccc-${ownerId}-${deviceId}`],
            }));

            const sameNameBirth = await fetch(endpoint, {
                method: "POST", headers,
                body: JSON.stringify({ method: "broker.command.invoke", params: {
                    backend: "macos-vm", command: "device_create", name: "Broker 한글 Mac",
                    provider: "tart", image: "ccc-macos-base", headless: true,
                } }),
            });
            expect(sameNameBirth.status).toBe(200);
            const secondBody = await sameNameBirth.json();
            expect(secondBody.result.device.id).toMatch(/^macos-[a-f0-9-]{36}$/);
            expect(secondBody.result.device.id).not.toBe(deviceId);
            expect(secondBody.result.device.name).toBe("Broker 한글 Mac");
            expect(secondBody.result.device.providerInstance).not.toBe(body.result.device.providerInstance);
            const storedBirths = JSON.parse(readFileSync(join(backendRoot(ownerId, "macos"), "devices.json"), "utf8")).devices;
            expect(storedBirths).toHaveLength(2);
            expect(storedBirths.map((device: { id: string }) => device.id)).toEqual([deviceId, secondBody.result.device.id]);

            const startPlan = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.plan",
                    params: { backend: "macos-vm", command: "device_start", deviceId },
                }),
            });
            expect(startPlan.status).toBe(200);
            const plan = await startPlan.json() as { result: { providerCommand: { provider: string; executable: string; args: string[] } } };
            expect(plan.result.providerCommand).toEqual(expect.objectContaining({
                provider: "tart",
                executable: "/fake/tart",
                args: ["run", "--no-graphics", `ccc-${ownerId}-${deviceId}`],
            }));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("persists the resolved macOS provider when create uses auto", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-macos-auto-provider-test");
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args || [],
            status: 0,
            stdout: "ok",
            stderr: "",
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-macos-auto-provider-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { tart: "/fake/tart" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        try {
            const response = await fetch(endpoint, {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "macos-vm",
                        command: "device_create",
                        name: "Auto Mac",
                        provider: "auto",
                        image: "ccc-macos-base",
                    },
                }),
            });
            expect(response.status).toBe(200);
            const body = await response.json();
            const deviceId = body.result.device.id;
            expect(deviceId).toMatch(/^macos-[a-f0-9-]{36}$/);
            expect(body).toEqual(expect.objectContaining({
                result: expect.objectContaining({
                    device: expect.objectContaining({ provider: "tart", providerInstance: `ccc-${ownerId}-${deviceId}` }),
                }),
            }));
            const state = JSON.parse(readFileSync(join(backendRoot(ownerId, "macos"), "devices.json"), "utf8")) as { devices: Array<{ provider: string }> };
            expect(state.devices[0].provider).toBe("tart");
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("cleans forced macOS VM metadata when Tart reports the provider instance is already missing", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-macos-delete-missing-provider-test");
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-macos-delete-missing-provider-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { tart: "/fake/tart" },
            commandRunner: (command) => ({
                mode: command.mode,
                provider: command.provider,
                executable: command.executable,
                args: command.args || [],
                status: 2,
                stdout: "",
                stderr: `the specified VM "ccc-${ownerId}-missing" does not exist\n`,
            }),
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            writeBrokerDevices(ownerId, "macos", [
                { id: "mac-gone", provider: "tart", providerInstance: `ccc-${ownerId}-missing`, status: "stopped" },
            ]);
            const deleted = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "macos-vm", command: "device_delete", deviceId: "mac-gone", force: true },
                }),
            });
            expect(deleted.status).toBe(200);
            const body = await deleted.json() as { ok: boolean; result: { device: unknown; execution: { command: { status: number; stderr: string } } } };
            expect(body.ok).toBe(true);
            expect(body.result.device).toBeNull();
            expect(body.result.execution.command).toEqual(expect.objectContaining({
                status: 2,
                stderr: expect.stringContaining("does not exist"),
            }));
            expect(body.result.execution.command).toEqual({
                mode: "exec", provider: "tart", executable: "/fake/tart", args: ["delete", `ccc-${ownerId}-missing`],
                status: 2, stdout: "", stderr: `the specified VM "ccc-${ownerId}-missing" does not exist\n`,
            });
            expect(readFileSync(join(backendRoot(ownerId, "macos"), "devices.json"), "utf8")).toContain("\"devices\": []");
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("routes read-only device inventory and recording status without provider execution", async () => {
        const hostProjectPath = resolve("/project/broker-readonly-device-test");
        const ownerId = deviceLabOwnerId(hostProjectPath);
        const commandRunner = vi.fn();
        const deviceToolRunner = vi.fn((owner, parsed, match) => ({
            status: 200,
            payload: {
                ok: true,
                result: {
                    ownerId: owner,
                    tool: parsed.tool,
                    deviceId: parsed.deviceId,
                    backend: match.backend,
                    stateKey: match.stateKey,
                    provider: "fake-device-tool-runner",
                    mcpResult: { content: [{ type: "image", data: "ZmFrZQ==", mimeType: "image/png" }] },
                },
            },
        }));
        const server = createDeviceBrokerServer({
            cwd: hostProjectPath,
            host: "127.0.0.1",
            port: 0,
            commandRunner,
            deviceToolRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            writeBrokerDevices("6162636465666768", "windows", [{
                id: "win-other-owner",
                status: "running",
                backend: "windows-sandbox",
                recording: { active: true, sessionId: "other-rec" },
            }]);
            writeBrokerDevices(ownerId, "windows", [{
                id: "win-readonly",
                status: "running",
                backend: "windows-sandbox",
                recording: { active: true, sessionId: "rec-1", localPath: "C:/recording.zip" },
            }]);

            const inventory = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_inventory", backend: "windows-sandbox" },
                }),
            });
            expect(inventory.status).toBe(200);
            expect(await inventory.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    ownerId,
                    tool: "device_inventory",
                    backend: "windows-sandbox",
                    devices: [expect.objectContaining({ id: "win-readonly" })],
                    source: "host-broker-owner-state",
                    startsDevices: false,
                }),
            }));

            const ownerMiss = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_status", deviceId: "win-other-owner" },
                }),
            });
            expect(ownerMiss.status).toBe(404);
            expect(await ownerMiss.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "owner-device-not-found",
                deviceId: "win-other-owner",
            }));

            const status = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_status", deviceId: "win-readonly" },
                }),
            });
            expect(status.status).toBe(200);
            expect(await status.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    ownerId,
                    tool: "device_record_video_status",
                    backend: "windows-sandbox",
                    stateKey: "windows",
                    deviceId: "win-readonly",
                    provider: "fake-device-tool-runner",
                    mcpResult: { content: [{ type: "image", data: "ZmFrZQ==", mimeType: "image/png" }] },
                }),
            }));

            const screenshot = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_screenshot", deviceId: "win-readonly" },
                }),
            });
            expect(screenshot.status).toBe(200);
            expect(await screenshot.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    ownerId,
                    tool: "device_screenshot",
                    backend: "windows-sandbox",
                    stateKey: "windows",
                    mcpResult: { content: [{ type: "image", data: "ZmFrZQ==", mimeType: "image/png" }] },
                }),
            }));
            expect(deviceToolRunner).toHaveBeenCalledWith(ownerId, expect.objectContaining({
                tool: "device_screenshot",
                deviceId: "win-readonly",
            }), expect.objectContaining({ stateKey: "windows", backend: "windows-sandbox" }), expect.any(Object));

            const containerAppPath = `${deviceLabProjectMountPath(hostProjectPath)}/dist/App.exe`;
            const hostAppPath = join(hostProjectPath, "dist", "App.exe");
            const upload = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_upload", backend: "windows-sandbox", deviceId: "win-readonly", localPath: containerAppPath, remotePath: "C:\\ccc\\uploads\\App.exe" },
                }),
            });
            expect(upload.status).toBe(200);
            expect(deviceToolRunner).toHaveBeenLastCalledWith(ownerId, expect.objectContaining({
                tool: "device_upload",
                deviceId: "win-readonly",
                localPath: hostAppPath,
                params: expect.objectContaining({ localPath: hostAppPath }),
            }), expect.objectContaining({ stateKey: "windows", backend: "windows-sandbox" }), expect.any(Object));

            const hostPathUpload = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_upload", backend: "windows-sandbox", deviceId: "win-readonly", localPath: hostAppPath, remotePath: "C:\\ccc\\uploads\\Host-App.exe" },
                }),
            });
            expect(hostPathUpload.status).toBe(200);
            expect(deviceToolRunner).toHaveBeenLastCalledWith(ownerId, expect.objectContaining({
                tool: "device_upload",
                deviceId: "win-readonly",
                localPath: hostAppPath,
                params: expect.objectContaining({ localPath: hostAppPath }),
            }), expect.objectContaining({ stateKey: "windows", backend: "windows-sandbox" }), expect.any(Object));

            const relativeUpload = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_upload", backend: "windows-sandbox", deviceId: "win-readonly", localPath: "dist/App.exe", remotePath: "C:\\ccc\\uploads\\App.exe" },
                }),
            });
            expect(relativeUpload.status).toBe(200);
            expect(deviceToolRunner).toHaveBeenLastCalledWith(ownerId, expect.objectContaining({ localPath: hostAppPath }), expect.anything(), expect.any(Object));

            const callsBeforeRejectedPaths = deviceToolRunner.mock.calls.length;
            for (const params of [
                { tool: "device_upload", localPath: "/etc/hosts", remotePath: "C:\\ccc\\uploads\\hosts" },
                { tool: "device_screenshot", path: "C:\\outside\\capture.png" },
                { tool: "device_download", localPath: "../../.profile", remotePath: "C:\\ccc\\out" },
                { tool: "device_upload", localPath: "dist/../../other", remotePath: "C:\\ccc\\uploads\\other" },
                { tool: "device_screenshot", path: "../capture.png" },
            ]) {
                const rejected = await fetch(endpoint, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({
                        method: "broker.device.tool.invoke",
                        params: { backend: "windows-sandbox", deviceId: "win-readonly", ...params },
                    }),
                });
                expect(rejected.status).toBe(400);
                expect(await rejected.json()).toEqual(expect.objectContaining({
                    ok: false,
                    error: "device-tool-path-outside-project-mount",
                }));
            }
            expect(deviceToolRunner).toHaveBeenCalledTimes(callsBeforeRejectedPaths);

            const unsupported = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_install_app", deviceId: "win-readonly" },
                }),
            });
            expect(unsupported.status).toBe(501);
            const unsupportedBody = await unsupported.json() as { supportedTools?: string[] };
            expect(unsupportedBody).toEqual(expect.objectContaining({
                ok: false,
                error: "broker-device-tool-backend-not-supported",
                backend: "windows-sandbox",
                tool: "device_install_app",
                supportedTools: expect.not.arrayContaining(["device_install_app"]),
            }));
            expect(unsupportedBody.supportedTools).toEqual(expect.arrayContaining([
                "device_record_video_status",
                "device_record_video_start",
                "device_record_video_stop",
            ]));
            expect(commandRunner).not.toHaveBeenCalled();
        } finally {
            await close(server);
            cleanupOwner(ownerId);
            cleanupOwner("6162636465666768");
        }
    });

    it("keeps broker health responsive while a device tool is running", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-concurrent-device-tool-test");
        let completeTool!: (result: { status: number; payload: unknown }) => void;
        const deviceToolRunner = vi.fn(() => new Promise<{ status: number; payload: unknown }>((resolve) => {
            completeTool = resolve;
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-concurrent-device-tool-test",
            host: "127.0.0.1",
            port: 0,
            deviceToolRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        try {
            writeBrokerDevices(ownerId, "windows", [{ id: "win-slow", status: "running", backend: "windows-sandbox" }]);
            const toolRequest = fetch(endpoint, {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_screenshot", backend: "windows-sandbox", deviceId: "win-slow" },
                }),
            });
            await vi.waitFor(() => expect(deviceToolRunner).toHaveBeenCalledOnce());

            const health = await Promise.race([
                fetch(`${baseUrl}/health`),
                new Promise<never>((_, reject) => setTimeout(() => reject(new Error("broker health was blocked by device tool")), 250)),
            ]);
            expect(health.status).toBe(200);

            completeTool({ status: 200, payload: { ok: true } });
            expect((await toolRequest).status).toBe(200);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("serializes backend-less device tool requests until backend inference completes", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-inferred-backend-serialization-test");
        const completions: Array<(result: { status: number; payload: unknown }) => void> = [];
        const deviceToolRunner = vi.fn(() => new Promise<{ status: number; payload: unknown }>((resolve) => {
            completions.push(resolve);
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-inferred-backend-serialization-test",
            host: "127.0.0.1",
            port: 0,
            deviceToolRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const invoke = () => fetch(endpoint, {
            method: "POST",
            headers: ownerRpcHeaders(ownerId),
            body: JSON.stringify({
                method: "broker.device.tool.invoke",
                params: { tool: "device_screenshot", deviceId: "inferred-backend" },
            }),
        });
        try {
            writeBrokerDevices(ownerId, "windows", [{ id: "inferred-backend", status: "running", backend: "windows-sandbox" }]);
            const first = invoke();
            await vi.waitFor(() => expect(deviceToolRunner).toHaveBeenCalledTimes(1));
            const second = invoke();
            await new Promise((resolve) => setTimeout(resolve, 25));
            expect(deviceToolRunner).toHaveBeenCalledTimes(1);

            completions[0]({ status: 200, payload: { ok: true, request: 1 } });
            expect((await first).status).toBe(200);
            await vi.waitFor(() => expect(deviceToolRunner).toHaveBeenCalledTimes(2));
            completions[1]({ status: 200, payload: { ok: true, request: 2 } });
            expect((await second).status).toBe(200);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("locks an inferred Hyper-V device before invoking a backend-less tool", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-inferred-hyper-v-lock-test");
        const deviceId = "inferred-linux-vm";
        const commandRunner = vi.fn(() => { throw new Error("incomplete VM metadata must prevent provider execution"); });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-inferred-hyper-v-lock-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { "powershell.exe": "/fixture/powershell.exe" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const operationLock = join(
            backendRoot(ownerId, "linux-vm"),
            "operations",
            `${createHash("sha256").update(deviceId).digest("hex").slice(0, 32)}.lock`,
        );
        let releaseLock!: () => void;
        const held = withSharedMutationLockAsync(operationLock, () => new Promise<void>((resolve) => {
            releaseLock = resolve;
        }), { waitMs: 1000, staleMs: 60_000 });
        try {
            writeBrokerDevices(ownerId, "linux-vm", [{ id: deviceId, status: "running", backend: "linux-vm" }]);
            await vi.waitFor(() => expect(releaseLock).toBeTypeOf("function"));
            let requestSettled = false;
            let settledResponse: Response | undefined;
            const request = fetch(endpoint, {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_snapshot_list", deviceId },
                }),
            }).then((response) => {
                settledResponse = response;
                return response;
            }).finally(() => { requestSettled = true; });
            await new Promise((resolve) => setTimeout(resolve, 25));
            const earlyResponse = settledResponse
                ? `HTTP ${settledResponse.status}: ${await settledResponse.clone().text()}`
                : "request must remain pending while its inferred device lock is held";
            expect(requestSettled, earlyResponse).toBe(false);

            releaseLock();
            await held;
            const response = await request;
            expect(response.status).toBe(409);
            expect(await response.json()).toMatchObject({
                ok: false,
                error: "missing-provider-metadata",
                missing: ["incarnationId"],
                backend: "linux-vm",
                deviceId,
            });
            expect(commandRunner).not.toHaveBeenCalled();
        } finally {
            if (releaseLock) releaseLock();
            await held;
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("times out incomplete HTTP request bodies", async () => {
        const hostProjectPath = resolve("/project/broker-request-body-timeout-test");
        const ownerId = deviceLabOwnerId(hostProjectPath);
        const server = createDeviceBrokerServer({
            cwd: hostProjectPath,
            host: "127.0.0.1",
            port: 0,
            requestBodyTimeoutMs: 50,
        });
        const baseUrl = await listen(server);
        try {
            const result = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
                const req = request(ownerRpcEndpoint(baseUrl, ownerId), {
                    method: "POST",
                    headers: {
                        ...ownerRpcHeaders(ownerId),
                        "content-type": "application/json",
                        "content-length": "100",
                    },
                }, (res) => {
                    const chunks: Buffer[] = [];
                    res.on("data", (chunk: Buffer) => chunks.push(chunk));
                    res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
                });
                req.on("error", reject);
                req.write("{");
            });
            expect(result.status).toBe(408);
            expect(JSON.parse(result.body)).toEqual(expect.objectContaining({ ok: false, error: "request-body-timeout" }));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("adds host ADB visibility to Android physical device inventory", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-android-physical-inventory-test");
        const commandRunner = vi.fn((command) => {
            if (command.provider === "adb" && command.args?.join(" ") === "devices -l") {
                return {
                    mode: "exec",
                    provider: "adb",
                    executable: command.executable,
                    args: command.args,
                    status: 0,
                    stdout: "List of devices attached\nUSB123 device product:pixel model:Pixel_8\nUNAUTH unauthorized product:pixel model:Pixel_6\nemulator-5554 device product:sdk_gphone model:sdk_gphone\n",
                    stderr: "",
                };
            }
            return { mode: "exec", provider: command.provider, executable: command.executable, args: command.args, status: 1, stdout: "", stderr: "unexpected command" };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-physical-inventory-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            writeBrokerDevices(ownerId, "android-device", [{
                id: "android-owned",
                backend: "android-device",
                serial: "USB123",
                status: "attached",
            }]);

            const inventory = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_inventory", backend: "android-device" },
                }),
            });
            expect(inventory.status).toBe(200);
            expect(await inventory.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    ownerId,
                    backend: "android-device",
                    devices: [expect.objectContaining({ id: "android-owned", serial: "USB123" })],
                    hostDevices: expect.arrayContaining([
                        expect.objectContaining({ serial: "USB123", connection: "usb", state: "device", attachable: true, reason: "ready" }),
                        expect.objectContaining({ serial: "UNAUTH", connection: "usb", state: "unauthorized", attachable: false, reason: "adb-state-unauthorized" }),
                        expect.objectContaining({ serial: "emulator-5554", emulator: true, attachable: false, reason: "emulator-not-physical" }),
                    ]),
                    hostInventory: expect.objectContaining({ ok: true, count: 3 }),
                    source: "host-broker-owner-state",
                    startsDevices: false,
                }),
            }));
            expect(commandRunner).toHaveBeenCalledWith(
                expect.objectContaining({ provider: "adb", args: ["devices", "-l"] }),
                expect.objectContaining({ timeoutMs: 15000 }),
            );
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("provisions owner-scoped Android AVDs before persisting broker metadata", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-android-create-test");
        let avdCreateCalls = 0;
        const commandRunner = vi.fn((command) => {
            if (command.provider === "adb") {
                return {
                    mode: command.mode,
                    provider: command.provider,
                    executable: command.executable,
                    args: command.args,
                    status: 0,
                    stdout: "List of devices attached\n",
                    stderr: "",
                };
            }
            if (command.provider === "process-inventory") {
                return {
                    mode: command.mode,
                    provider: command.provider,
                    executable: command.executable,
                    args: command.args,
                    status: 0,
                    stdout: "",
                    stderr: "",
                };
            }
            avdCreateCalls += 1;
            return avdCreateCalls === 1 ? {
                mode: command.mode,
                provider: command.provider,
                executable: command.executable,
                args: command.args,
                input: command.input,
                status: 0,
                stdout: "created avd",
                stderr: "",
            } : {
                mode: command.mode,
                provider: command.provider,
                executable: command.executable,
                args: command.args,
                input: command.input,
                status: 1,
                stdout: "avdmanager progress",
                stderr: "bad system image",
                error: "provider timed out during cleanup",
            };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-create-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", avdmanager: "C:\\Android\\Sdk\\cmdline-tools\\latest\\bin\\avdmanager.bat" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const created = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "android-emulator",
                        command: "device_create",
                        name: "Broker Pixel",
                        deviceId: "android-broker-pixel",
                        systemImage: "system-images;android-35;google_apis;x86_64",
                        deviceProfile: "pixel_6",
                        createAvd: true,
                    },
                }),
            });
            expect(created.status).toBe(200);
            expect(await created.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    device: expect.objectContaining({
                        id: "android-broker-pixel",
                        avdName: `ccc-${ownerId}-broker-pixel`,
                        port: expect.any(Number),
                        systemImage: "system-images;android-35;google_apis;x86_64",
                        headless: true,
                        status: "stopped",
                        authority: "host-broker",
                    }),
                    execution: expect.objectContaining({
                        mode: "exec",
                        providerExecution: "executed",
                        mutatesHost: true,
                        command: expect.objectContaining({
                            provider: "avdmanager",
                            executable: "C:\\Android\\Sdk\\cmdline-tools\\latest\\bin\\avdmanager.bat",
                            args: ["create", "avd", "--name", `ccc-${ownerId}-broker-pixel`, "--package", "system-images;android-35;google_apis;x86_64", "--force", "--device", "pixel_6"],
                            input: "no\n",
                        }),
                    }),
                }),
            }));
            expect(commandRunner).toHaveBeenNthCalledWith(1, expect.objectContaining({
                provider: "adb", args: ["devices", "-l"],
            }), expect.objectContaining({ timeoutMs: 10000 }));
            expect(commandRunner).toHaveBeenNthCalledWith(2, expect.objectContaining({
                mode: "exec",
                provider: "avdmanager",
                input: "no\n",
            }), expect.objectContaining({ timeoutMs: 300000 }));

            const createdState = JSON.parse(readFileSync(join(backendRoot(ownerId, "android"), "devices.json"), "utf8")) as {
                devices: Array<{ id: string; port: number }>;
            };
            expect(createdState.devices[0].port).toBeGreaterThanOrEqual(5554);
            expect(createdState.devices[0].port).toBeLessThanOrEqual(5682);
            expect(createdState.devices[0].port % 2).toBe(0);

            const failed = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "android-emulator",
                        command: "device_create",
                        name: "Broken Pixel",
                        deviceId: "android-broken-pixel",
                        systemImage: "system-images;android-999;missing;x86_64",
                        createAvd: true,
                    },
                }),
            });
            expect(failed.status).toBe(502);
            const failedBody = await failed.json();
            expect(failedBody).toEqual(expect.objectContaining({
                ok: false,
                error: "provider-command-failed",
                detail: "error: provider timed out during cleanup\nstderr: bad system image\nstdout: avdmanager progress",
                rollback: { ok: true, artifactsRemoved: 0 },
                result: expect.objectContaining({
                    execution: expect.objectContaining({
                        mutatesHost: false,
                        command: expect.objectContaining({ provider: "avdmanager", status: 1, stderr: "bad system image", error: "provider timed out during cleanup" }),
                    }),
                }),
            }));
            expect(JSON.stringify(failedBody)).not.toContain("avdRoot");

            const invalidPort = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "android-emulator",
                        command: "device_create",
                        name: "Invalid Port Pixel",
                        deviceId: "android-invalid-port",
                        port: 5555,
                    },
                }),
            });
            expect(invalidPort.status).toBe(400);
            expect(await invalidPort.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "invalid-android-emulator-port",
                allowed: "even integer 5554-5682",
            }));
            expect(avdCreateCalls).toBe(2);

            const state = JSON.parse(readFileSync(join(backendRoot(ownerId, "android"), "devices.json"), "utf8")) as { devices: Array<{ id: string }> };
            expect(state.devices.map((device) => device.id)).toEqual(["android-broker-pixel"]);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("preserves failed-create AVD artifacts when a matching emulator process is active", async () => {
        const cwd = "/project/broker-android-active-create-rollback-test";
        const ownerId = deviceLabOwnerId(cwd);
        const avdName = `ccc-${ownerId}-active-create-rollback`;
        const avdRoot = join(process.env.HOME!, ".android", "avd");
        const avdDataPath = join(avdRoot, `${avdName}.avd`);
        const avdIniPath = join(avdRoot, `${avdName}.ini`);
        const commandRunner = vi.fn((command) => {
            if (command.provider === "avdmanager") {
                mkdirSync(avdDataPath, { recursive: true });
                writeFileSync(join(avdDataPath, "userdata-qemu.img"), "active");
                writeFileSync(avdIniPath, `path=${avdDataPath}`);
                return { mode: command.mode, provider: command.provider, status: 1, stdout: "", stderr: "create failed" };
            }
            if (command.provider === "adb") {
                return { mode: command.mode, provider: command.provider, status: 0, stdout: "List of devices attached\n", stderr: "" };
            }
            if (command.provider === "process-inventory") {
                return { mode: command.mode, provider: command.provider, status: 0, stdout: `emulator -avd ${avdName} -port 5680\n`, stderr: "" };
            }
            return { mode: command.mode, provider: command.provider, status: 1, stdout: "", stderr: "unexpected command" };
        });
        const server = createDeviceBrokerServer({
            cwd,
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", avdmanager: "/fake/avdmanager" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "android-emulator",
                        command: "device_create",
                        name: "Active Create Rollback",
                        deviceId: "android-active-create-rollback",
                        systemImage: "system-images;android-35;google_apis;x86_64",
                        createAvd: true,
                    },
                }),
            });
            expect(response.status).toBe(502);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                rollback: { ok: false, error: "android-avd-artifact-cleanup-failed" },
            }));
            expect(existsSync(avdDataPath)).toBe(true);
            expect(existsSync(avdIniPath)).toBe(true);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
            rmSync(avdDataPath, { recursive: true, force: true });
            rmSync(avdIniPath, { force: true });
        }
    });

    it("fails closed before Android AVD creation when another project port inventory is corrupt", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-android-corrupt-port-inventory-test");
        const foreignOwnerId = "6263646566676869";
        const foreignRoot = writeBrokerDevices(foreignOwnerId, "android", [{
            id: "foreign-emulator",
            backend: "android-emulator",
            port: 5554,
        }]);
        const foreignStateFile = join(foreignRoot, "devices.json");
        writeFileSync(foreignStateFile, "{");
        const commandRunner = vi.fn();
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-corrupt-port-inventory-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", avdmanager: "/fake/avdmanager" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "android-emulator",
                        command: "device_create",
                        name: "Blocked Pixel",
                        deviceId: "android-blocked-pixel",
                        systemImage: "system-images;android-35;google_apis;x86_64",
                        createAvd: true,
                    },
                }),
            });
            expect(response.status).toBe(503);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "android-emulator-port-inventory-unavailable",
                detail: "owner-devices-state-invalid",
            }));
            expect(commandRunner).not.toHaveBeenCalled();
            expect(readFileSync(foreignStateFile, "utf8")).toBe("{");
            expect(existsSync(join(backendRoot(ownerId, "android"), "devices.json"))).toBe(false);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
            cleanupOwner(foreignOwnerId);
        }
    });

    it("rejects a persisted Android AVD root that differs from the host-approved root", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-android-avd-artifact-cleanup-test");
        const avdName = `ccc-${ownerId}-cleanup`;
        const avdHome = mkdtempSync(join(tmpdir(), "ccc-broker-avd-home-"));
        const replacementAvdHome = mkdtempSync(join(tmpdir(), "ccc-broker-avd-replacement-"));
        const avdDataPath = join(avdHome, `${avdName}.avd`);
        const avdIniPath = join(avdHome, `${avdName}.ini`);
        const previousAvdHome = process.env.ANDROID_AVD_HOME;
        process.env.ANDROID_AVD_HOME = avdHome;
        mkdirSync(avdDataPath);
        writeFileSync(join(avdDataPath, "userdata-qemu.img"), "owned-avd-data");
        writeFileSync(avdIniPath, `path=${avdDataPath}`);
        writeBrokerDevices(ownerId, "android", [{
            id: "android-cleanup",
            backend: "android-emulator",
            status: "stopped",
            avdName,
            avdRoot: avdHome,
            port: 5582,
        }]);
        mkdirSync(join(replacementAvdHome, `${avdName}.avd`));
        writeFileSync(join(replacementAvdHome, `${avdName}.ini`), "replacement");
        process.env.ANDROID_AVD_HOME = replacementAvdHome;
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args,
            status: 0,
            stdout: "",
            stderr: "",
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-avd-artifact-cleanup-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", avdmanager: "/fake/avdmanager" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "android-emulator",
                        command: "device_delete",
                        deviceId: "android-cleanup",
                        deleteAvd: true,
                    },
                }),
            });
            expect(response.status).toBe(409);
            const body = await response.json();
            expect(body).toEqual(expect.objectContaining({
                ok: false,
                error: "android-avd-root-unavailable",
            }));
            expect(JSON.stringify(body)).not.toContain("avdRoot");
            expect(JSON.stringify(body)).not.toContain(avdHome);
            expect(existsSync(avdDataPath)).toBe(true);
            expect(existsSync(avdIniPath)).toBe(true);
            expect(existsSync(join(replacementAvdHome, `${avdName}.avd`))).toBe(true);
            expect(existsSync(join(replacementAvdHome, `${avdName}.ini`))).toBe(true);
            expect(commandRunner).not.toHaveBeenCalled();
        } finally {
            await close(server);
            cleanupOwner(ownerId);
            rmSync(avdHome, { recursive: true, force: true });
            rmSync(replacementAvdHome, { recursive: true, force: true });
            if (previousAvdHome === undefined) delete process.env.ANDROID_AVD_HOME;
            else process.env.ANDROID_AVD_HOME = previousAvdHome;
        }
    });

    it("rejects foreign and live Android AVD deletion before avdmanager execution", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-android-avd-preflight-test");
        const liveAvdName = `ccc-${ownerId}-live`;
        let adbVisible = true;
        let processVisible = false;
        const commandRunner = vi.fn((command) => {
            const avdIdentity = command.provider === "adb"
                && command.args?.slice(-3).join(" ") === "emu avd name";
            return {
                mode: command.mode,
                provider: command.provider,
                executable: command.executable,
                args: command.args,
                status: 0,
                stdout: command.provider === "process-inventory"
                    ? processVisible ? `emulator -avd ${liveAvdName} -port 5680\n` : ""
                    : command.provider === "adb"
                        ? avdIdentity
                            ? `${liveAvdName}\nOK\n`
                            : adbVisible
                                ? "List of devices attached\nemulator-5582\tdevice\n"
                                : "List of devices attached\n"
                        : "",
                stderr: "",
            };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-avd-preflight-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", avdmanager: "/fake/avdmanager" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const invokeDelete = () => fetch(ownerRpcEndpoint(baseUrl, ownerId), {
            method: "POST",
            headers: ownerRpcHeaders(ownerId),
            body: JSON.stringify({
                method: "broker.command.invoke",
                params: {
                    backend: "android-emulator",
                    command: "device_delete",
                    deviceId: "android-preflight",
                    deleteAvd: true,
                },
            }),
        });
        try {
            writeBrokerDevices(ownerId, "android", [{
                id: "android-preflight",
                backend: "android-emulator",
                status: "stopped",
                avdName: "Pixel_User",
                port: 5582,
            }]);
            const foreign = await invokeDelete();
            expect(foreign.status).toBe(400);
            expect(await foreign.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "android-avd-name-not-owner-scoped",
            }));
            expect(commandRunner).not.toHaveBeenCalled();

            writeBrokerDevices(ownerId, "android", [{
                id: "android-preflight",
                backend: "android-emulator",
                status: "stopped",
                avdName: `ccc-${ownerId}-legacy`,
                port: 5582,
            }]);
            const unpinned = await invokeDelete();
            expect(unpinned.status).toBe(409);
            expect(await unpinned.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "android-avd-root-unavailable",
            }));
            expect(commandRunner).not.toHaveBeenCalled();

            writeBrokerDevices(ownerId, "android", [{
                id: "android-preflight",
                backend: "android-emulator",
                status: "stopped",
                avdName: liveAvdName,
                avdRoot: process.env.ANDROID_AVD_HOME || join(process.env.HOME!, ".android", "avd"),
                port: 5582,
            }]);
            const live = await invokeDelete();
            expect(live.status).toBe(409);
            expect(await live.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "android-avd-active",
            }));
            expect(commandRunner).toHaveBeenCalledTimes(2);
            expect(commandRunner.mock.calls[0][0]).toEqual(expect.objectContaining({
                provider: "adb",
                args: ["devices", "-l"],
            }));

            adbVisible = false;
            processVisible = true;
            const preAdb = await invokeDelete();
            expect(preAdb.status).toBe(409);
            expect(await preAdb.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "android-avd-active",
            }));
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({
                provider: "process-inventory",
            }), expect.any(Object));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("keeps broker AVD deletion fail-closed across the empty console identity retry", async () => {
        const cwd = "/project/broker-android-console-retry";
        const ownerId = deviceLabOwnerId(cwd);
        const avdName = `ccc-${ownerId}-retry`;
        const avdRoot = process.env.ANDROID_AVD_HOME || join(process.env.HOME!, ".android", "avd");
        const artifact = join(avdRoot, `${avdName}.avd`);
        mkdirSync(artifact, { recursive: true });
        writeFileSync(join(artifact, "userdata-qemu.img"), "retain until identity verified");
        writeBrokerDevices(ownerId, "android", [{ id: "android-retry", backend: "android-emulator", status: "stopped", avdName, avdRoot, port: 5582 }]);
        let retryOutput = "";
        const commandRunner = vi.fn((command) => ({
            ...command, status: 0, stderr: "",
            stdout: command.provider !== "adb" ? ""
                : command.args?.[0] === "devices" ? "List of devices attached\nemulator-5584\tdevice\n"
                    : command.args?.at(-1) === "avd name\navd name" ? retryOutput : "",
        }));
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0,
            providerPaths: { adb: "/fake/adb", avdmanager: "/fake/avdmanager" }, commandRunner });
        const baseUrl = await listen(server);
        const remove = () => fetch(ownerRpcEndpoint(baseUrl, ownerId), {
            method: "POST", headers: ownerRpcHeaders(ownerId),
            body: JSON.stringify({ method: "broker.command.invoke", params: {
                backend: "android-emulator", command: "device_delete", deviceId: "android-retry", deleteAvd: true,
            } }),
        });
        try {
            for (const [output, status, error] of [
                ["", 503, "android-avd-liveness-unverified"],
                ["Other_Avd\nConflicting_Avd\nOK\n", 503, "android-avd-liveness-unverified"],
                [`${avdName}\n${avdName}\nOK\n`, 409, "android-avd-active"],
            ] as const) {
                retryOutput = output;
                const response = await remove();
                expect(response.status).toBe(status);
                expect(await response.json()).toEqual(expect.objectContaining({ ok: false, error }));
                expect(existsSync(artifact)).toBe(true);
                expect(commandRunner.mock.calls.some(([command]) => command.provider === "avdmanager")).toBe(false);
            }
            retryOutput = "Other_Owners_Avd\nOther_Owners_Avd\nOK\n";
            const response = await remove();
            const body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(200);
            expect(body.ok).toBe(true);
            expect(existsSync(artifact)).toBe(false);
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({
                provider: "adb", args: ["-s", "emulator-5584", "emu", "avd name\navd name"],
            }), expect.any(Object));
            expect(commandRunner.mock.calls.some(([command]) => command.provider === "process-inventory")).toBe(true);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
            rmSync(artifact, { recursive: true, force: true });
        }
    });

    it("rejects an explicitly requested Android emulator port allocated to another project", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-android-port-conflict-test");
        const foreignOwnerId = "6364656667686970";
        writeBrokerDevices(foreignOwnerId, "android", [{
            id: "foreign-emulator",
            backend: "android-emulator",
            port: 5554,
        }]);
        const commandRunner = vi.fn();
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-port-conflict-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", avdmanager: "/fake/avdmanager" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "android-emulator",
                        command: "device_create",
                        name: "Conflicting Pixel",
                        deviceId: "android-conflicting-pixel",
                        port: 5554,
                        systemImage: "system-images;android-35;google_apis;x86_64",
                        createAvd: true,
                    },
                }),
            });
            expect(response.status).toBe(409);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "android-emulator-port-conflict",
                detail: "port-5554-already-allocated",
            }));
            expect(commandRunner).not.toHaveBeenCalled();
            expect(existsSync(join(backendRoot(ownerId, "android"), "devices.json"))).toBe(false);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
            cleanupOwner(foreignOwnerId);
        }
    });

    it("rejects a port occupied by a live unmanaged Android emulator before AVD provisioning", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-android-live-port-conflict-test");
        const commandRunner = vi.fn((command) => {
            if (command.provider === "adb") {
                return {
                    mode: command.mode,
                    provider: command.provider,
                    executable: command.executable,
                    args: command.args || [],
                    status: 0,
                    stdout: "List of devices attached\nemulator-5554 device product:sdk_gphone\nUSB123 device product:pixel\n",
                    stderr: "",
                };
            }
            return { mode: command.mode, provider: command.provider, status: 0, stdout: "unexpected", stderr: "" };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-live-port-conflict-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", avdmanager: "/fake/avdmanager" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "android-emulator",
                        command: "device_create",
                        name: "Live Port Conflict",
                        deviceId: "android-live-port-conflict",
                        port: 5554,
                        systemImage: "system-images;android-35;google_apis;x86_64",
                        createAvd: true,
                    },
                }),
            });
            expect(response.status).toBe(409);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "android-emulator-port-conflict",
                detail: "port-5554-already-allocated",
            }));
            expect(commandRunner).toHaveBeenCalledTimes(1);
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({
                provider: "adb",
                executable: "/fake/adb",
                args: ["devices", "-l"],
            }), expect.objectContaining({ timeoutMs: 10000 }));
            expect(existsSync(join(backendRoot(ownerId, "android"), "devices.json"))).toBe(false);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("fails closed when live Android emulator port discovery fails", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-android-live-port-read-failure-test");
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args || [],
            status: 1,
            stdout: "",
            stderr: "adb server unavailable",
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-live-port-read-failure-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", avdmanager: "/fake/avdmanager" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "android-emulator",
                        command: "device_create",
                        name: "Unavailable Live Inventory",
                        deviceId: "android-live-port-read-failure",
                        systemImage: "system-images;android-35;google_apis;x86_64",
                        createAvd: true,
                    },
                }),
            });
            expect(response.status).toBe(503);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "android-emulator-live-port-inventory-unavailable",
                detail: "adb server unavailable",
            }));
            expect(commandRunner).toHaveBeenCalledTimes(1);
            expect(existsSync(join(backendRoot(ownerId, "android"), "devices.json"))).toBe(false);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("refuses to start when an unmanaged emulator takes the reserved broker port", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-android-start-port-conflict-test");
        writeBrokerDevices(ownerId, "android", [{
            id: "android-start-port-conflict",
            backend: "android-emulator",
            avdName: `ccc-${ownerId}-start-port-conflict`,
            port: 5554,
            serial: "emulator-5554",
            status: "stopped",
        }]);
        const commandRunner = vi.fn((command) => {
            if (command.provider === "adb") {
                return {
                    mode: command.mode,
                    provider: command.provider,
                    executable: command.executable,
                    args: command.args || [],
                    status: 0,
                    stdout: command.args?.includes("emu") ? "Pixel_User\nOK\n" : "List of devices attached\nemulator-5554 device product:sdk_gphone\n",
                    stderr: "",
                };
            }
            return { mode: command.mode, provider: command.provider, status: 0, stdout: "unexpected", stderr: "" };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-start-port-conflict-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", emulator: "/fake/emulator" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "android-emulator",
                        command: "device_start",
                        deviceId: "android-start-port-conflict",
                        dryRun: false,
                        waitForBoot: false,
                    },
                }),
            });
            expect(response.status).toBe(409);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "android-emulator-port-conflict",
                detail: "port-5554-already-in-use",
            }));
            expect(commandRunner.mock.calls.some(([command]) => command.provider === "emulator")).toBe(false);
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({
                provider: "adb",
                args: ["devices", "-l"],
            }), expect.objectContaining({ timeoutMs: 10000 }));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("serializes Android emulator allocation, provider creation, and owner state claim under the host-global port lock", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-android-port-lock-test");
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args || [],
            input: command.input,
            status: 0,
            stdout: command.provider === "adb" ? "List of devices attached\n" : "created avd",
            stderr: "",
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-port-lock-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", avdmanager: "/fake/avdmanager" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const lockFile = join(process.env.HOME!, ".ccc", "devices", "broker", "locks", "android-emulator-ports.mutation.lock");
        let releaseLock!: () => void;
        let lockEntered!: () => void;
        const lockGate = new Promise<void>((resolve) => { releaseLock = resolve; });
        const lockReady = new Promise<void>((resolve) => { lockEntered = resolve; });
        const lockHolder = withSharedMutationLockAsync(lockFile, async () => {
            lockEntered();
            await lockGate;
        });
        await lockReady;
        try {
            let settled = false;
            const request = fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "android-emulator",
                        command: "device_create",
                        name: "Serialized Pixel",
                        deviceId: "android-serialized-pixel",
                        systemImage: "system-images;android-35;google_apis;x86_64",
                        createAvd: true,
                    },
                }),
            }).then((response) => {
                settled = true;
                return response;
            });
            await new Promise((resolve) => setTimeout(resolve, 50));
            expect(settled).toBe(false);
            expect(commandRunner).not.toHaveBeenCalled();
            expect(existsSync(join(backendRoot(ownerId, "android"), "devices.json"))).toBe(false);

            releaseLock();
            await lockHolder;
            const response = await request;
            expect(response.status).toBe(200);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    device: expect.objectContaining({ id: "android-serialized-pixel", port: expect.any(Number) }),
                }),
            }));
            expect(commandRunner).toHaveBeenCalledTimes(2);
            expect(commandRunner).toHaveBeenNthCalledWith(1, expect.objectContaining({
                provider: "adb", args: ["devices", "-l"],
            }), expect.any(Object));
            expect(commandRunner).toHaveBeenNthCalledWith(2, expect.objectContaining({
                provider: "avdmanager", args: expect.arrayContaining(["create", "avd"]),
            }), expect.any(Object));
        } finally {
            releaseLock();
            await lockHolder;
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("fences a concurrent external create and rolls back only the losing broker AVD", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-android-create-conflict-test");
        const deviceId = "android-shared-create";
        const winner = {
            id: deviceId,
            name: "External winner",
            backend: "android-emulator",
            avdName: `ccc-${ownerId}-external-winner`,
            port: 5554,
            status: "stopped",
        };
        const commandRunner = vi.fn((command) => {
            if (command.args?.[0] === "create") {
                writeBrokerDevices(ownerId, "android", [winner]);
            }
            return {
                mode: command.mode,
                provider: command.provider,
                executable: command.executable,
                args: command.args || [],
                status: 0,
                stdout: command.args?.[0] === "devices" ? "List of devices attached\n" : "ok",
                stderr: "",
            };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-create-conflict-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", avdmanager: "/fake/avdmanager" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const response = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "android-emulator",
                        command: "device_create",
                        name: "Broker loser",
                        deviceId,
                        avdName: `ccc-${ownerId}-broker-loser`,
                        systemImage: "system-images;android-35;google_apis;x86_64",
                        createAvd: true,
                    },
                }),
            });
            expect(response.status).toBe(409);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "owner-device-id-conflict",
                field: "id",
                value: deviceId,
                existing: expect.objectContaining({ id: deviceId, avdName: winner.avdName }),
                rollback: expect.objectContaining({ attempted: true, ok: true }),
            }));
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({
                provider: "adb",
                args: ["devices", "-l"],
            }), expect.any(Object));
            expect(commandRunner.mock.calls.some(([command]) => (
                command.provider === "avdmanager" && command.args?.[0] === "delete"
            ))).toBe(false);
            const state = JSON.parse(readFileSync(join(backendRoot(ownerId, "android"), "devices.json"), "utf8")) as { devices: unknown[] };
            expect(state.devices).toEqual([winner]);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("rolls back a newly provisioned Android AVD when the final owner state exceeds its limit", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-android-create-state-limit-test");
        const stateFile = join(backendRoot(ownerId, "android"), "devices.json");
        const nearLimitState = JSON.stringify({
            devices: [{ id: "concurrent-growth", payload: "x".repeat((256 * 1024) - 700) }],
        });
        const commandRunner = vi.fn((command) => {
            if (command.args?.[0] === "create") {
                mkdirSync(dirname(stateFile), { recursive: true });
                writeFileSync(stateFile, nearLimitState);
            }
            return {
                mode: command.mode,
                provider: command.provider,
                executable: command.executable,
                args: command.args || [],
                status: 0,
                stdout: command.args?.[0] === "devices" ? "List of devices attached\n" : "ok",
                stderr: "",
            };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-create-state-limit-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", avdmanager: "/fake/avdmanager" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "android-emulator",
                        command: "device_create",
                        name: "State limit loser",
                        deviceId: "android-state-limit-loser",
                        avdName: `ccc-${ownerId}-state-limit-loser`,
                        systemImage: "system-images;android-35;google_apis;x86_64",
                        createAvd: true,
                    },
                }),
            });
            expect(response.status).toBe(413);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "owner-devices-file-too-large",
                rollback: expect.objectContaining({ attempted: true, ok: true }),
            }));
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({
                provider: "adb",
                args: ["devices", "-l"],
            }), expect.any(Object));
            expect(commandRunner.mock.calls.some(([command]) => (
                command.provider === "avdmanager" && command.args?.[0] === "delete"
            ))).toBe(false);
            expect(readFileSync(stateFile, "utf8")).toBe(nearLimitState);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("preserves false network settings through the real broker child parameter boundary", async () => {
        const fakeRoot = mkdtempSync(join(tmpdir(), "ccc-network-forwarding-"));
        const backendDir = join(fakeRoot, "providers", "backends");
        mkdirSync(backendDir, { recursive: true });
        writeFileSync(join(backendDir, "android.mjs"), `export function handleAndroidTool(tool, args) {
            return { content: [{type: 'text', text: JSON.stringify({ok: true, tool, args})}] };
        }`);
        const ownerId = deviceLabOwnerId(fakeRoot);
        writeBrokerDevices(ownerId, "android", [{ id: "network-phone", backend: "android-emulator", status: "running", port: 5580 }]);
        const { createDeviceBrokerServer: createIsolatedBrokerServer } = await isolatedDeviceLabPackage(fakeRoot);
        const server = createIsolatedBrokerServer({ cwd: fakeRoot, host: "127.0.0.1", port: 0 });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST", headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({ method: "broker.device.tool.invoke", params: {
                    tool: "mobile_set_network", backend: "android-emulator", deviceId: "network-phone",
                    airplaneMode: false, wifi: false, data: true, confirmDestructive: true,
                } }),
            });
            const body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(200);
            expect(JSON.parse(body.result.mcpResult.content[0].text)).toMatchObject({
                tool: "mobile_set_network", args: { deviceId: "network-phone", airplaneMode: false, wifi: false, data: true, confirmDestructive: true },
            });
        } finally {
            await close(server);
            cleanupOwner(ownerId);
            rmSync(fakeRoot, { recursive: true, force: true });
        }
    });

    it("keeps broker desktop device tool child execution independent from short provider command timeouts", async () => {
        const fakeRoot = mkdtempSync(join(tmpdir(), "ccc-device-tool-runner-"));
        const backendDir = join(fakeRoot, "providers", "backends");
        mkdirSync(backendDir, { recursive: true });
        mkdirSync(join(fakeRoot, "dist"), { recursive: true });
        writeFileSync(join(backendDir, "windows-sandbox.mjs"), [
            "export async function handleWindowsTool(tool, args) {",
            "  await new Promise((resolve) => setTimeout(resolve, 30));",
            "  return { content: [{ type: 'text', text: JSON.stringify({ tool, deviceId: args.deviceId, stdout: 'slow child ok', status: 0 }) }] };",
            "}",
        ].join("\n"));
        const ownerId = deviceLabOwnerId(fakeRoot);
        writeBrokerDevices(ownerId, "windows", [{
            id: "win-slow-child",
            backend: "windows-sandbox",
            status: "running",
            sandboxId: "11111111-1111-4111-8111-111111111111",
        }]);
        const { createDeviceBrokerServer: createIsolatedBrokerServer } = await isolatedDeviceLabPackage(fakeRoot);
        const server = createIsolatedBrokerServer({
            cwd: fakeRoot,
            cliPath: join(fakeRoot, "dist", "index.js"),
            host: "127.0.0.1",
            port: 0,
            commandTimeoutMs: 1,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const response = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_exec", backend: "windows-sandbox", deviceId: "win-slow-child", command: "Write-Output ok" },
                }),
            });
            expect(response.status).toBe(200);
            const body = await response.json() as { result: { mcpResult: { content: Array<{ text: string }> } } };
            expect(JSON.parse(body.result.mcpResult.content[0].text)).toEqual(expect.objectContaining({
                deviceId: "win-slow-child",
                stdout: "slow child ok",
                status: 0,
            }));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
            rmSync(fakeRoot, { recursive: true, force: true });
        }
    });

    it("executes Windows click and file transfers through the authenticated real backend child", { timeout: process.platform === "win32" ? 120000 : 30000 }, async () => {
        const project = join(fixtureHome!, "windows-project");
        mkdirSync(project);
        const ownerId = deviceLabOwnerId(project);
        const deviceId = "windows-broker-desktop";
        writeBrokerDevices(ownerId, "windows", [{ id: deviceId, backend: "windows-sandbox", status: "running", sandboxId: "22222222-2222-4222-8222-222222222222" }]);
        const scratch = join(backendRoot(ownerId, "windows"), deviceId);
        const inbox = join(scratch, "inbox"), outbox = join(scratch, "outbox");
        const uploads = join(scratch, "uploads"), downloads = join(scratch, "downloads");
        for (const directory of [inbox, outbox, uploads, downloads]) mkdirSync(directory, { recursive: true });
        writeFileSync(join(downloads, "ccc-guest-helper.ready.txt"), "ready");
        writeFileSync(join(downloads, "broker-report.txt"), "of the user");
        const guestFile = join(fixtureHome!, "windows-guest-report.txt");
        const remotePath = "C:\\Users\\WDAGUtilityAccount\\broker-report.txt";
        const observed: Array<Record<string, unknown>> = [];
        let uploadStage: string | undefined, downloadOutput: string | undefined;
        let responderFailure: unknown;
        const responder = setInterval(() => {
            try {
                for (const name of readdirSync(inbox).filter(name => name.endsWith(".json"))) {
                    const requestPath = join(inbox, name);
                    const payload = JSON.parse(readFileSync(requestPath, "utf8")) as { id: string; type: string; x?: number; y?: number; button?: string; uploadPath?: string; remotePath?: string };
                    expect(name).toBe(`${payload.id}.json`);
                    const response: Record<string, unknown> = { id: payload.id, type: payload.type, ok: true };
                    if (payload.type === "click") {
                        expect({ x: payload.x, y: payload.y, button: payload.button }).toEqual({ x: 25, y: 40, button: "right" });
                        response.clicked = { x: 25, y: 40, button: "right" };
                    } else if (payload.type === "upload") {
                        expect(payload.remotePath).toBe(remotePath);
                        expect(payload.uploadPath).toMatch(/^C:\\ccc\\scratch\\uploads\\[0-9a-f-]+-upload\.txt$/);
                        uploadStage = join(uploads, payload.uploadPath!.split("\\").at(-1)!);
                        fixtureFs.copyFileSync(uploadStage, guestFile);
                    } else if (payload.type === "download") {
                        expect(payload.remotePath).toBe(remotePath);
                        const outputName = `${payload.id}-broker-report.txt`;
                        downloadOutput = join(downloads, outputName);
                        fixtureFs.copyFileSync(guestFile, downloadOutput);
                        response.downloadPath = `C:\\ccc\\scratch\\downloads\\${outputName}`;
                    } else throw new Error(`Unexpected Windows helper request: ${payload.type}`);
                    observed.push({ ...payload });
                    writeFileSync(join(outbox, name), JSON.stringify(response));
                    rmSync(requestPath);
                }
            } catch (error) { responderFailure = error; clearInterval(responder); }
        }, 10);
        let server: ReturnType<typeof createRawDeviceBrokerServer> | undefined;
        try {
            server = createRawDeviceBrokerServer({ cwd: project, host: "127.0.0.1", port: 0 });
            const endpoint = ownerRpcEndpoint(await listen(server), ownerId);
            const headers = ownerRpcHeaders(ownerId);
            const invoke = async (tool: string, args: Record<string, unknown>) => {
                const response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool, backend: "windows-sandbox", deviceId, helperTimeoutMs: 5000, ...args } }) });
                expect(responderFailure).toBeUndefined();
                expect(response.status).toBe(200);
                const body = await response.json() as { ok: boolean; result: { deviceId: string; backend: string; provider: string; mcpResult: { isError?: boolean; content: Array<{ text: string }> } } };
                expect(body).toMatchObject({ ok: true, result: { deviceId, backend: "windows-sandbox", provider: "device-lab-backend-child" } });
                expect(body.result.mcpResult.isError, JSON.stringify(body.result.mcpResult)).not.toBe(true);
                return JSON.parse(body.result.mcpResult.content[0].text);
            };
            expect(await invoke("device_click", { x: 25, y: 40, button: "right" })).toMatchObject({ provider: "windows-helper", clicked: { x: 25, y: 40, button: "right" } });
            const uploadPath = join(project, "upload.txt"), downloadPath = join(project, "download.txt");
            writeFileSync(uploadPath, "Windows broker transfer bytes\n");
            writeFileSync(downloadPath, "previous destination");
            expect(await invoke("device_upload", { localPath: uploadPath, remotePath })).toMatchObject({ provider: "windows-helper", uploaded: { localPath: uploadPath, remotePath } });
            expect(readFileSync(guestFile, "utf8")).toBe("Windows broker transfer bytes\n");
            if (!uploadStage) throw new Error("Windows helper did not observe its allocated upload stage");
            expect(existsSync(uploadStage)).toBe(false);
            expect(readdirSync(uploads)).toEqual([]);
            expect(await invoke("device_download", { localPath: downloadPath, remotePath })).toMatchObject({ provider: "windows-helper", downloaded: { localPath: downloadPath, remotePath } });
            expect(readFileSync(downloadPath, "utf8")).toBe("Windows broker transfer bytes\n");
            if (!downloadOutput) throw new Error("Windows helper did not publish its selected download output");
            // The hand-over file goes once it was copied. A file of the user beside it stays.
            expect(readdirSync(downloads).sort()).toEqual(["broker-report.txt", "ccc-guest-helper.ready.txt"]);
            expect(observed).toEqual(expect.arrayContaining([
                expect.objectContaining({ type: "click", x: 25, y: 40, button: "right" }),
                expect.objectContaining({ type: "upload", remotePath }),
                expect.objectContaining({ type: "download", remotePath }),
            ]));
        } finally {
            try { if (server) await close(server); }
            finally { clearInterval(responder); }
        }
    });

    it("executes macOS click and SCP transfers through the authenticated real backend child", { timeout: process.platform === "win32" ? 120000 : 30000 }, async () => {
        const project = join(fixtureHome!, "macos-project"), binDir = join(fixtureHome!, "macos-bin");
        const stageParent = join(fixtureHome!, "macos-transfer-stages");
        const guestFile = join(fixtureHome!, "macos-guest-report.txt"), logPath = join(fixtureHome!, "macos-sdk.jsonl");
        for (const directory of [project, binDir, stageParent]) mkdirSync(directory);
        writeFileSync(logPath, "");
        const ownerId = deviceLabOwnerId(project), deviceId = "macos-broker-desktop";
        const sshOptions = macosSshOptions(ownerId, deviceId);
        const sshTarget = "fixture@192.0.2.44", remotePath = "/tmp/broker-report.txt";
        const remoteScriptPath = "/tmp/ccc-macos-broker-desktop-guest-helper.sh";
        writeBrokerDevices(ownerId, "macos", [{ id: deviceId, backend: "macos-vm", status: "running", provider: "tart", providerInstance: `ccc-${ownerId}-broker`, ssh: { host: "192.0.2.44", user: "fixture" }, helper: { remoteScriptPath } }]);
        const sshArgv = [...sshOptions, sshTarget, `'${remoteScriptPath}' click '22' '33' 'right'`];
        const ssh = join(binDir, "ssh"), scp = join(binDir, "scp");
        writeFileSync(ssh, `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({tool:'ssh',args}) + '\\n');
if (JSON.stringify(args) !== ${JSON.stringify(JSON.stringify(sshArgv))}) throw new Error('Unexpected SSH target or click request');
console.log(JSON.stringify({ok:true,clicked:{x:22,y:33,button:'right'}}));
`);
        writeFileSync(scp, `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path'), args = process.argv.slice(2);
if (args.length !== 17 || JSON.stringify(args.slice(0,15)) !== ${JSON.stringify(JSON.stringify(sshOptions))}) throw new Error('Unexpected SCP options');
const remote = ${JSON.stringify(`${sshTarget}:${remotePath}`)}, source = args[15], destination = args[16];
const upload = destination === remote, stage = upload ? source : destination;
if ((!upload && source !== remote) || path.dirname(path.dirname(stage)) !== ${JSON.stringify(stageParent)} || path.basename(stage) !== 'payload') throw new Error('Unexpected SCP target or stage');
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({tool:'scp',args,stage}) + '\\n');
fs.copyFileSync(upload ? stage : ${JSON.stringify(guestFile)}, upload ? ${JSON.stringify(guestFile)} : stage);
`);
        writeFakeTartAddress(binDir, "192.0.2.44");
        chmodSync(ssh, 0o755);
        chmodSync(scp, 0o755);
        const preload = join(fixtureHome!, "macos-node-routing.cjs");
        writeFileSync(preload, nodeProviderFixturePreloadSource(binDir) + "Object.defineProperty(process, 'platform', {value:'darwin'});\n");
        const environmentKeys = ["PATH", "NODE_OPTIONS", "TMPDIR", "TMP", "TEMP"] as const;
        const originalEnvironment = environmentKeys.map(key => process.env[key]);
        let restoreRouting: (() => void) | undefined;
        let server: ReturnType<typeof createRawDeviceBrokerServer> | undefined;
        try {
            process.env.PATH = `${binDir}${delimiter}${originalEnvironment[0] || ""}`;
            process.env.NODE_OPTIONS = `--require=${JSON.stringify(preload)}`;
            process.env.TMPDIR = process.env.TMP = process.env.TEMP = stageParent;
            restoreRouting = installNodeProviderFixtureRouting(binDir);
            server = createRawDeviceBrokerServer({ cwd: project, host: "127.0.0.1", port: 0 });
            const endpoint = ownerRpcEndpoint(await listen(server), ownerId), headers = ownerRpcHeaders(ownerId);
            const invoke = async (tool: string, args: Record<string, unknown>) => {
                const response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool, backend: "macos-vm", deviceId, ...args } }) });
                expect(response.status).toBe(200);
                const body = await response.json() as { ok: boolean; result: { deviceId: string; backend: string; provider: string; mcpResult: { isError?: boolean; content: Array<{ text: string }> } } };
                expect(body).toMatchObject({ ok: true, result: { deviceId, backend: "macos-vm", provider: "device-lab-backend-child" } });
                expect(body.result.mcpResult.isError, JSON.stringify(body.result.mcpResult)).not.toBe(true);
                return JSON.parse(body.result.mcpResult.content[0].text);
            };
            expect(await invoke("device_click", { x: 22, y: 33, button: "right" })).toMatchObject({ provider: "ssh-macos-helper", remoteScriptPath, clicked: { x: 22, y: 33, button: "right" }, status: 0 });
            const uploadPath = join(project, "upload.txt"), downloadPath = join(project, "download.txt");
            writeFileSync(uploadPath, "macOS broker transfer bytes\n");
            writeFileSync(downloadPath, "previous destination");
            expect(await invoke("device_upload", { localPath: uploadPath, remotePath })).toMatchObject({ provider: "scp", uploaded: { localPath: uploadPath, remotePath } });
            expect(readFileSync(guestFile, "utf8")).toBe("macOS broker transfer bytes\n");
            expect(await invoke("device_download", { localPath: downloadPath, remotePath })).toMatchObject({ provider: "scp", downloaded: { localPath: downloadPath, remotePath } });
            expect(readFileSync(downloadPath, "utf8")).toBe("macOS broker transfer bytes\n");
            const calls = readFileSync(logPath, "utf8").trim().split("\n").map(line => JSON.parse(line) as { tool: string; args: string[]; stage?: string });
            expect(calls).toContainEqual({ tool: "ssh", args: sshArgv });
            const upload = calls.find(call => call.tool === "scp" && call.args.at(-1) === `${sshTarget}:${remotePath}`);
            const download = calls.find(call => call.tool === "scp" && call.args.at(-2) === `${sshTarget}:${remotePath}`);
            if (!upload?.stage || !download?.stage) throw new Error("SCP did not observe both allocated transfer stages");
            expect(upload.args).toEqual([...sshOptions, upload.stage, `${sshTarget}:${remotePath}`]);
            expect(download.args).toEqual([...sshOptions, `${sshTarget}:${remotePath}`, download.stage]);
            for (const stage of [upload.stage, download.stage]) {
                expect(dirname(dirname(stage))).toBe(stageParent);
                expect(existsSync(dirname(stage))).toBe(false);
            }
            expect(readdirSync(stageParent)).toEqual([]);
        } finally {
            try { if (server) await close(server); }
            finally {
                restoreRouting?.();
                environmentKeys.forEach((key, index) => {
                    if (originalEnvironment[index] === undefined) delete process.env[key];
                    else process.env[key] = originalEnvironment[index];
                });
            }
        }
    });

    it("routes Windows broker desktop device tools through the Windows backend child handler", async () => {
        const fakeRoot = mkdtempSync(join(tmpdir(), "ccc-windows-device-tool-runner-"));
        const backendDir = join(fakeRoot, "providers", "backends");
        mkdirSync(backendDir, { recursive: true });
        mkdirSync(join(fakeRoot, "dist"), { recursive: true });
        writeFileSync(join(backendDir, "windows-sandbox.mjs"), [
            "export async function handleWindowsTool(tool, args) {",
            "  return { content: [{ type: 'text', text: JSON.stringify({ handler: 'windows', tool, args, legacyEnv: { module: process.env.CCC_DEVICE_LAB_BACKEND_MODULE_URL || null, handler: process.env.CCC_DEVICE_LAB_BACKEND_HANDLER || null, tool: process.env.CCC_DEVICE_LAB_TOOL || null, args: process.env.CCC_DEVICE_LAB_TOOL_ARGS || null } }) }] };",
            "}",
        ].join("\n"));
        const ownerId = deviceLabOwnerId(fakeRoot);
        writeBrokerDevices(ownerId, "windows", [{
            id: "win-child",
            backend: "windows-sandbox",
            status: "running",
            sandboxId: "22222222-2222-4222-8222-222222222222",
        }]);
        const { createDeviceBrokerServer: createIsolatedBrokerServer } = await isolatedDeviceLabPackage(fakeRoot);
        const server = createIsolatedBrokerServer({
            cwd: fakeRoot,
            cliPath: join(fakeRoot, "dist", "index.js"),
            host: "127.0.0.1",
            port: 0,
            commandTimeoutMs: 1,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const rejected = await fetch(endpoint, {
                method: "POST", headers,
                body: JSON.stringify({ method: "broker.device.tool.invoke", params: {
                    tool: "device_focus_window", backend: "windows-sandbox", deviceId: "win-child", handle: "42;id",
                } }),
            });
            expect(rejected.status).toBe(400);
            expect(await rejected.json()).toMatchObject({ error: "window-handle-invalid" });
            const cases: Array<[string, Record<string, unknown>?]> = [
                ["device_exec", { command: "Write-Output ok" }],
                ["device_screenshot"],
                ["device_click", { x: 1, y: 2 }],
                ["device_double_click", { x: 3, y: 4 }],
                ["device_key", { key: "Escape" }],
                ["device_type", { text: "hello" }],
                ["device_scroll", { direction: "down", amount: 2 }],
                ["device_cursor_position"],
                ["device_window_list"],
                ["device_focus_window", { handle: "42" }],
                ["device_accessibility_snapshot", { maxDepth: 1, maxNodes: 10 }],
                ["device_upload", { localPath: "in.txt", remotePath: "C:\\ccc\\in.txt" }],
                ["device_download", { remotePath: "C:\\ccc\\out.txt", localPath: "out.txt" }],
            ];
            for (const [tool, extra = {}] of cases) {
                const response = await fetch(endpoint, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({
                        method: "broker.device.tool.invoke",
                        params: { tool, backend: "windows-sandbox", deviceId: "win-child", ...extra },
                    }),
                });
                expect(response.status).toBe(200);
                const body = await response.json() as { result: { mcpResult: { content: Array<{ text: string }> } } };
                expect(JSON.parse(body.result.mcpResult.content[0].text)).toEqual({
                    handler: "windows",
                    tool,
                    args: { backend: "windows-sandbox", deviceId: "win-child", ...onHost(fakeRoot, extra) },
                    legacyEnv: { module: null, handler: null, tool: null, args: null },
                });
            }
            // The sandbox helper now handles actual pointer movement.
            const move = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_cursor_position", deviceId: "win-child", x: 5, y: 6 },
                }),
            });
            expect(move.status).toBe(200);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
            rmSync(fakeRoot, { recursive: true, force: true });
        }
    });

    it("routes macOS VM broker device tools through the macOS backend child handler", async () => {
        const fakeRoot = mkdtempSync(join(tmpdir(), "ccc-macos-device-tool-runner-"));
        const backendDir = join(fakeRoot, "providers", "backends");
        mkdirSync(backendDir, { recursive: true });
        mkdirSync(join(fakeRoot, "dist"), { recursive: true });
        writeFileSync(join(backendDir, "macos-vm.mjs"), [
            "export async function handleMacosTool(tool, args) {",
            "  return { content: [{ type: 'text', text: JSON.stringify({ handler: 'macos', tool, args, legacyEnv: { module: process.env.CCC_DEVICE_LAB_BACKEND_MODULE_URL || null, handler: process.env.CCC_DEVICE_LAB_BACKEND_HANDLER || null, tool: process.env.CCC_DEVICE_LAB_TOOL || null, args: process.env.CCC_DEVICE_LAB_TOOL_ARGS || null } }) }] };",
            "}",
        ].join("\n"));
        const ownerId = deviceLabOwnerId(fakeRoot);
        writeBrokerDevices(ownerId, "macos", [{
            id: "macos-child",
            backend: "macos-vm",
            status: "running",
            provider: "tart",
            providerInstance: `ccc-${ownerId}-child`,
        }]);
        const { createDeviceBrokerServer: createIsolatedBrokerServer } = await isolatedDeviceLabPackage(fakeRoot);
        const server = createIsolatedBrokerServer({
            cwd: fakeRoot,
            cliPath: join(fakeRoot, "dist", "index.js"),
            host: "127.0.0.1",
            port: 0,
            commandTimeoutMs: 1,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const cases: Array<[string, Record<string, unknown>?]> = [
                ["device_exec", { command: "uname -a" }],
                ["device_screenshot"],
                ["device_click", { x: 1, y: 2 }],
                ["device_double_click", { x: 3, y: 4 }],
                ["device_key", { key: "Escape" }],
                ["device_type", { text: "hello" }],
                ["device_scroll", { direction: "down", amount: 2 }],
                ["device_cursor_position"],
                ["device_window_list"],
                ["device_focus_window", { handle: "macos:123:456:Test Window" }],
                ["device_accessibility_snapshot", { maxDepth: 1, maxNodes: 10 }],
                ["device_upload", { localPath: "in.txt", remotePath: "/tmp/in.txt" }],
                ["device_download", { remotePath: "/tmp/out.txt", localPath: "out.txt" }],
            ];
            for (const [tool, extra = {}] of cases) {
                const response = await fetch(endpoint, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({
                        method: "broker.device.tool.invoke",
                        params: { tool, backend: "macos-vm", deviceId: "macos-child", ...extra },
                    }),
                });
                expect(response.status).toBe(200);
                const body = await response.json() as { result: { mcpResult: { content: Array<{ text: string }> } } };
                expect(JSON.parse(body.result.mcpResult.content[0].text)).toEqual({
                    handler: "macos",
                    tool,
                    args: { backend: "macos-vm", deviceId: "macos-child", ...onHost(fakeRoot, extra) },
                    legacyEnv: { module: null, handler: null, tool: null, args: null },
                });
            }
        } finally {
            await close(server);
            cleanupOwner(ownerId);
            rmSync(fakeRoot, { recursive: true, force: true });
        }
    });

    it.each([
        { label: "registered profile B", profile: "request-profile-b" },
        { label: "registered unprofiled owner", profile: undefined },
    ])("executes $label control through the authenticated real backend child without inheriting daemon profile A", { timeout: process.platform === "win32" ? 120000 : 30000 }, async ({ profile }) => {
        const project = join(fixtureHome!, "profile-project"), binDir = join(fixtureHome!, "profile-bin");
        const logPath = join(fixtureHome!, "profile-adb.jsonl");
        for (const directory of [project, binDir]) mkdirSync(directory);
        writeFileSync(logPath, "");
        const daemonProfile = "daemon-profile-a", deviceId = "same-profile-device";
        const ownerA = deviceLabOwnerId(project, daemonProfile), requestedOwner = deviceLabOwnerId(project, profile);
        const stateA = join(writeBrokerDevices(ownerA, "android", [{
            id: deviceId, backend: "android-emulator", status: "running", port: 5580, avdName: `ccc-${ownerA}-profile-a`,
        }]), "devices.json");
        const requestedState = join(writeBrokerDevices(requestedOwner, "android", [{
            id: deviceId, backend: "android-emulator", status: "running", port: 5582, avdName: `ccc-${requestedOwner}-requested`,
        }]), "devices.json");
        const originalStateA = readFileSync(stateA), originalRequestedState = readFileSync(requestedState);
        const originalIdentityA = statSync(stateA, { bigint: true });
        const adb = join(binDir, "adb");
        writeFileSync(adb, `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({args, profile: process.env.CCC_PROFILE ?? null, cwd: process.cwd()}) + '\\n');
if (JSON.stringify(args) === '["devices","-l"]') {
    console.log('List of devices attached\\nemulator-5580 device product:sdk_gphone\\nemulator-5582 device product:sdk_gphone');
} else if (args[0] === '-s' && ['emulator-5580', 'emulator-5582'].includes(args[1]) && args.length === 3 && args[2] === 'get-state') {
    console.log('device');
} else if (args[0] === '-s' && ['emulator-5580', 'emulator-5582'].includes(args[1]) && JSON.stringify(args.slice(2)) === '["shell","input","keyevent","3"]') {
    console.log('ok');
} else throw new Error('Unexpected profile fixture ADB command: ' + JSON.stringify(args));
`);
        chmodSync(adb, 0o755);
        const preload = join(fixtureHome!, "profile-node-routing.cjs");
        writeFileSync(preload, nodeProviderFixturePreloadSource(binDir));
        const environmentKeys = ["PATH", "NODE_OPTIONS", "CCC_PROFILE"] as const;
        const originalEnvironment = environmentKeys.map(key => process.env[key]);
        let restoreRouting: (() => void) | undefined, server: ReturnType<typeof createRawDeviceBrokerServer> | undefined;
        try {
            process.env.PATH = `${binDir}${delimiter}${originalEnvironment[0] || ""}`;
            process.env.NODE_OPTIONS = `--require=${JSON.stringify(preload)}`;
            process.env.CCC_PROFILE = daemonProfile;
            restoreRouting = installNodeProviderFixtureRouting(binDir);
            registerDeviceBrokerOwner(project, profile, requestedOwner);
            // The broker, signature reader and current native backend child are all real.
            server = createRawDeviceBrokerServer({ cwd: project, profile: daemonProfile, host: "127.0.0.1", port: 0 });
            const baseUrl = await listen(server);
            const status = await (await fetch(`${baseUrl}/status`)).json() as {
                broker: { startedAt: string; process: { startToken: string } };
            };
            const body = JSON.stringify({ method: "broker.device.tool.invoke", params: {
                tool: "mobile_home", backend: "android-emulator", deviceId,
            } });
            const timestamp = String(Date.now());
            const nonce = createHash("sha256").update(`${requestedOwner}:${timestamp}:profile-control`).digest("hex").slice(0, 32);
            const signature = createHmac("sha256", ownerRpcHeaders(requestedOwner)["x-ccc-device-token"]).update([
                "v1", requestedOwner, timestamp, nonce, status.broker.startedAt, status.broker.process.startToken,
                createHash("sha256").update(body).digest("hex"),
            ].join("\n")).digest("hex");
            const response = await fetch(ownerRpcEndpoint(baseUrl, requestedOwner), {
                method: "POST", body, headers: {
                    "content-type": "application/json", "x-ccc-device-auth": signature,
                    "x-ccc-device-auth-timestamp": timestamp, "x-ccc-device-auth-nonce": nonce,
                    "x-ccc-device-broker-started-at": status.broker.startedAt,
                    "x-ccc-device-broker-start-token": status.broker.process.startToken,
                },
            });
            const result = await response.json() as { ok: boolean; result: {
                deviceId: string; backend: string; provider: string; mcpResult: { isError?: boolean; content: Array<{ text: string }> };
            } };
            expect(response.status, JSON.stringify(result)).toBe(200);
            expect(result).toMatchObject({ ok: true, result: { deviceId, backend: "android-emulator", provider: "device-lab-backend-child" } });
            expect(result.result.mcpResult.isError).not.toBe(true);
            expect(JSON.parse(result.result.mcpResult.content[0].text)).toMatchObject({ home: true, provider: "adb", status: 0 });
            const calls = readFileSync(logPath, "utf8").trim().split("\n").map(line => JSON.parse(line) as { args: string[]; profile: string | null; cwd: string });
            expect(calls.filter(call => call.args[2] === "shell")).toEqual([{
                args: ["-s", "emulator-5582", "shell", "input", "keyevent", "3"], profile: profile || "", cwd: project,
            }]);
            expect(calls.some(call => call.args[0] === "-s" && call.args[1] === "emulator-5580")).toBe(false);
            expect(readFileSync(stateA)).toEqual(originalStateA);
            expect(statSync(stateA, { bigint: true })).toMatchObject({ ino: originalIdentityA.ino, mtimeNs: originalIdentityA.mtimeNs });
            expect(readFileSync(requestedState)).toEqual(originalRequestedState);
            expect(process.env.CCC_PROFILE).toBe(daemonProfile);
        } finally {
            try { if (server) await close(server); }
            finally {
                restoreRouting?.();
                environmentKeys.forEach((key, index) => {
                    if (originalEnvironment[index] === undefined) delete process.env[key];
                    else process.env[key] = originalEnvironment[index];
                });
                cleanupOwner(ownerA);
                cleanupOwner(requestedOwner);
            }
        }
    });

    it("lets the real Android backend child own the contended operation lock exactly once", async () => {
        const project = join(fixtureHome!, "lock-project"), binDir = join(fixtureHome!, "lock-android-bin");
        const logPath = join(fixtureHome!, "lock-android-sdk.log"), blockedPath = join(fixtureHome!, "backend-lock-attempt.json");
        mkdirSync(project);
        mkdirSync(binDir);
        writeFileSync(logPath, "");
        for (const tool of ["adb", "emulator", "avdmanager"]) {
            const program = join(binDir, tool);
            writeFileSync(program, `#!${process.execPath}\nconst tool = ${JSON.stringify(tool)};\n${fakeAndroidProviderScript}`);
            chmodSync(program, 0o755);
        }
        const ownerId = deviceLabOwnerId(project), deviceId = "android-contended";
        writeFileSync(join(fixtureHome!, "fake-adb-active-emulator-5580"), "1");
        writeBrokerDevices(ownerId, "android", [{ id: deviceId, backend: "android-emulator", status: "running", port: 5580, avdName: `ccc-${ownerId}-contended` }]);
        const environmentKeys = ["PATH", "NODE_OPTIONS", "FAKE_ANDROID_LOG"] as const;
        const originalEnvironment = environmentKeys.map(key => process.env[key]);
        let holder: Awaited<ReturnType<typeof holdDeviceOperationInChild>> | undefined;
        let restoreRouting: (() => void) | undefined;
        let server: ReturnType<typeof createRawDeviceBrokerServer> | undefined;
        let pending: Promise<Response> | undefined;
        try {
            holder = await holdDeviceOperationInChild(project, "android", deviceId);
            const preload = join(fixtureHome!, "contended-android-routing.cjs");
            // Observe the real child's failed exclusive open without replacing acquisition.
            writeFileSync(preload, nodeProviderFixturePreloadSource(binDir) + `
const open = fs.openSync;
fs.openSync = function(file, flags, ...args) {
    try { return open.call(this, file, flags, ...args); }
    catch (error) {
        if (String(file) === ${JSON.stringify(holder.lock)} && flags === 'wx' && error.code === 'EEXIST')
            fs.writeFileSync(${JSON.stringify(blockedPath)}, JSON.stringify({ pid: process.pid, lock: String(file) }));
        throw error;
    }
};
require('node:module').syncBuiltinESMExports();
`);
            process.env.PATH = `${binDir}${delimiter}${originalEnvironment[0] || ""}`;
            process.env.NODE_OPTIONS = `${originalEnvironment[1] || ""} --require=${JSON.stringify(preload)}`.trim();
            process.env.FAKE_ANDROID_LOG = logPath;
            restoreRouting = installNodeProviderFixtureRouting(binDir);
            server = createRawDeviceBrokerServer({ cwd: project, host: "127.0.0.1", port: 0 });
            const endpoint = ownerRpcEndpoint(await listen(server), ownerId);
            let settled = false;
            pending = fetch(endpoint, {
                method: "POST", headers: ownerRpcHeaders(ownerId), signal: AbortSignal.timeout(45000),
                body: JSON.stringify({ method: "broker.device.tool.invoke", params: {
                    tool: "mobile_long_press", backend: "android-emulator", deviceId, x: 17, y: 27,
                } }),
            }).finally(() => { settled = true; });
            void pending.catch(() => undefined);
            await vi.waitFor(() => expect(existsSync(blockedPath)).toBe(true), { timeout: 10000 });
            const blocked = JSON.parse(readFileSync(blockedPath, "utf8")) as { pid: number; lock: string };
            expect(blocked).toMatchObject({ lock: holder.lock, pid: expect.any(Number) });
            expect(blocked.pid).not.toBe(holder.pid);
            expect(settled).toBe(false);
            const effect = "adb -s emulator-5580 shell input swipe 17 27 17 27 700\n";
            expect(readFileSync(logPath, "utf8")).not.toContain(effect);
            await holder.release();
            await vi.waitFor(() => expect(settled).toBe(true), { timeout: 10000 });
            const response = await pending, body = await response.json() as { result: { mcpResult: { isError?: boolean } } };
            expect(response.status, JSON.stringify(body)).toBe(200);
            expect(body).toMatchObject({ ok: true, result: { deviceId, backend: "android-emulator", provider: "device-lab-backend-child" } });
            expect(body.result.mcpResult.isError, JSON.stringify(body.result.mcpResult)).not.toBe(true);
            expect(readFileSync(logPath, "utf8").split(effect)).toHaveLength(2);
        } finally {
            try { await holder?.release(); }
            finally {
                try {
                    if (pending) await Promise.allSettled([pending]);
                    if (server) await close(server);
                } finally {
                    restoreRouting?.();
                    environmentKeys.forEach((key, index) => {
                        if (originalEnvironment[index] === undefined) delete process.env[key];
                        else process.env[key] = originalEnvironment[index];
                    });
                    cleanupOwner(ownerId);
                }
            }
        }
    });

    it.each(["android-emulator", "android-device"] as const)("executes %s control and transfer through the authenticated real backend child", { timeout: process.platform === "win32" ? 120000 : 30000 }, async (backend) => {
        const project = join(fixtureHome!, "project");
        const binDir = join(fixtureHome!, "android-bin");
        const logPath = join(fixtureHome!, "android-sdk.log");
        const guestUpload = join(fixtureHome!, "guest-upload.txt");
        const clipboardPath = join(fixtureHome!, "android-clipboard.txt");
        mkdirSync(project);
        mkdirSync(binDir);
        writeFileSync(logPath, "");
        for (const tool of ["adb", "emulator", "avdmanager"]) {
            const program = join(binDir, tool);
            // Observe bytes at the native push boundary; the existing SDK program handles commands.
            const observeUpload = tool === "adb"
                ? `if (process.argv.length === 7 && process.argv[2] === '-s' && process.argv[3] === 'emulator-5580' && process.argv[4] === 'push' && process.argv[6] === '/sdcard/broker-upload.txt') require('node:fs').copyFileSync(process.argv[5], ${JSON.stringify(guestUpload)});\n`
                : "";
            const clipboardLeaf = tool === "adb" ? `
if (process.argv[2] === '-s' && process.argv[4] === 'shell' && process.argv[5] === 'cmd' && process.argv[6] === 'clipboard') {
    require('node:fs').appendFileSync(${JSON.stringify(logPath)}, 'adb ' + process.argv.slice(2).join(' ') + '\\n');
    if (process.argv[7] === 'set') require('node:fs').writeFileSync(${JSON.stringify(clipboardPath)}, process.argv[8].replace(/^'([^]*)'$/, '$1').replaceAll("'\\\\''", "'")); // like the shell of the device
    else if (process.argv[7] === 'get') process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(clipboardPath)}));
    else process.exit(2);
    process.exit(0);
}
` : "";
            writeFileSync(program, `#!${process.execPath}\nconst tool = ${JSON.stringify(tool)};\n${observeUpload}${clipboardLeaf}${fakeAndroidProviderScript}`);
            chmodSync(program, 0o755);
        }
        const preload = join(fixtureHome!, "android-node-routing.cjs");
        writeFileSync(preload, nodeProviderFixturePreloadSource(binDir));
        const ownerId = deviceLabOwnerId(project);
        const physical = backend === "android-device";
        const deviceId = physical ? "android-real-broker" : "android-emulator-broker";
        const serial = physical ? "R5CREAL123" : "emulator-5580";
        writeFileSync(join(fixtureHome!, `fake-adb-active-${encodeURIComponent(serial)}`), "1");
        writeBrokerDevices(ownerId, physical ? "android-device" : "android", [{
            id: deviceId,
            backend,
            status: physical ? "attached" : "running",
            ...(physical
                ? { serial, leaseClaimId: "broker-physical-claim", leaseClaimNonce: "broker-physical-nonce" }
                : { port: 5580, avdName: `ccc-${ownerId}-broker` }),
        }]);
        const leasePath = join(fixtureHome!, ".ccc/devices/physical-leases/android-device/locks", `${encodeURIComponent(serial)}.json`);
        const lease = {
            backend: "android-device", hardwareId: serial, ownerId, deviceId,
            claimId: "broker-physical-claim", claimNonce: "broker-physical-nonce",
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
        };
        if (physical) {
            mkdirSync(dirname(leasePath), { recursive: true });
            writeFileSync(leasePath, JSON.stringify(lease));
        }
        const environmentKeys = ["PATH", "NODE_OPTIONS", "FAKE_ANDROID_LOG"] as const;
        const originalEnvironment = environmentKeys.map((key) => process.env[key]);
        let restoreRouting: (() => void) | undefined;
        let server: ReturnType<typeof createRawDeviceBrokerServer> | undefined;
        try {
            process.env.PATH = `${binDir}${delimiter}${originalEnvironment[0] || ""}`;
            process.env.NODE_OPTIONS = `--require=${JSON.stringify(preload)}`;
            process.env.FAKE_ANDROID_LOG = logPath;
            restoreRouting = installNodeProviderFixtureRouting(binDir);
            // No runner overrides: the broker imports the current package-owned native backend.
            server = createRawDeviceBrokerServer({ cwd: project, host: "127.0.0.1", port: 0 });
            const endpoint = ownerRpcEndpoint(await listen(server), ownerId);
            const headers = ownerRpcHeaders(ownerId);
            const invoke = (tool: string, extra: Record<string, unknown> = {}) => fetch(endpoint, {
                method: "POST", headers,
                body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool, backend, deviceId, ...extra } }),
            });
            const control = await invoke(physical ? "mobile_home" : "mobile_long_press", physical ? {} : { x: 17, y: 27 });
            expect(control.status).toBe(200);
            const controlBody = await control.json() as { ok: boolean; result: { deviceId: string; backend: string; provider: string; mcpResult: { isError?: boolean; content: Array<{ text: string }> } } };
            expect(controlBody).toMatchObject({ ok: true, result: { deviceId, backend, provider: "device-lab-backend-child" } });
            expect(controlBody.result.mcpResult.isError).not.toBe(true);
            expect(JSON.parse(controlBody.result.mcpResult.content[0].text)).toMatchObject(physical
                ? { key: 3, provider: "adb", status: 0 }
                : { longPressed: { x: 17, y: 27, durationMs: 700 }, provider: "adb", status: 0 });
            expect(readFileSync(logPath, "utf8")).toContain(physical
                ? "adb -s R5CREAL123 shell input keyevent 3\n"
                : "adb -s emulator-5580 shell input swipe 17 27 17 27 700\n");

            const logBeforeOrientation = readFileSync(logPath, "utf8");
            const orientation = await invoke(physical ? "mobile_rotate_right" : "mobile_rotate_left");
            expect(orientation.status).toBe(200);
            const orientationBody = await orientation.json() as { ok: boolean; result: { deviceId: string; backend: string; provider: string; mcpResult: { isError?: boolean; content: Array<{ text: string }> } } };
            expect(orientationBody).toMatchObject({ ok: true, result: { deviceId, backend, provider: "device-lab-backend-child" } });
            expect(orientationBody.result.mcpResult.isError).not.toBe(true);
            expect(JSON.parse(orientationBody.result.mcpResult.content[0].text)).toMatchObject({
                orientation: physical ? "reverse-landscape" : "landscape", rotation: physical ? "3" : "1",
                provider: "adb", stdout: "ok\n", stderr: "", status: 0,
            });
            const orientationLog = readFileSync(logPath, "utf8").slice(logBeforeOrientation.length);
            expect(orientationLog).toContain(`adb -s ${serial} shell settings put system accelerometer_rotation 0\n`);
            expect(orientationLog).toContain(`adb -s ${serial} shell settings put system user_rotation ${physical ? "3" : "1"}\n`);

            const apkPath = join(project, "Test.apk");
            writeFileSync(apkPath, "owned broker APK");
            for (const [tool, args, expected] of [
                ["device_install_app", { path: apkPath, replace: false }, { installed: apkPath }],
                ["device_launch_app", { packageName: "com.example.Broker", component: "com.example.Broker/.Main" }, { launched: "com.example.Broker/.Main" }],
                ["mobile_stop_app", { packageName: "com.example.Broker" }, physical ? { packageName: "com.example.Broker" } : { stopped: "com.example.Broker" }],
                ["mobile_clear_app_data", { packageName: "com.example.Broker" }, physical ? { packageName: "com.example.Broker" } : { reset: { packageName: "com.example.Broker" } }],
                ["mobile_grant_permission", { packageName: "com.example.Broker", permission: "android.permission.CAMERA" }, { permission: { packageName: "com.example.Broker", permission: "android.permission.CAMERA", action: "grant" } }],
                ["mobile_revoke_permission", { packageName: "com.example.Broker", permission: "android.permission.CAMERA" }, { permission: { packageName: "com.example.Broker", permission: "android.permission.CAMERA", action: "revoke" } }],
                ["mobile_open_url", { url: "https://broker.example.test" }, { openedUrl: "https://broker.example.test" }],
                ["mobile_uninstall_app", { packageName: "com.example.Broker" }, { uninstalled: "com.example.Broker" }],
            ] as const) {
                const response = await invoke(tool, args);
                expect(response.status).toBe(200);
                const body = await response.json() as { result: { provider: string; mcpResult: { isError?: boolean; content: Array<{ text: string }> } } };
                expect(body.result.provider).toBe("device-lab-backend-child");
                expect(body.result.mcpResult.isError, JSON.stringify(body.result.mcpResult)).not.toBe(true);
                expect(JSON.parse(body.result.mcpResult.content[0].text)).toMatchObject({ ...expected, provider: "adb", status: 0 });
            }
            const appLog = readFileSync(logPath, "utf8");
            expect(appLog).toContain(`adb -s ${serial} install ${apkPath}\n`);
            expect(appLog).not.toContain(`adb -s ${serial} install -r ${apkPath}\n`);
            expect(appLog).toContain(`adb -s ${serial} shell am start -n com.example.Broker/.Main\n`);
            expect(appLog).toContain(`adb -s ${serial} shell am force-stop com.example.Broker\n`);
            expect(appLog).toContain(`adb -s ${serial} shell pm clear com.example.Broker\n`);
            expect(appLog).toContain(`adb -s ${serial} shell pm grant com.example.Broker android.permission.CAMERA\n`);
            expect(appLog).toContain(`adb -s ${serial} shell pm revoke com.example.Broker android.permission.CAMERA\n`);
            expect(appLog).toContain(`adb -s ${serial} uninstall com.example.Broker\n`);

            const clipboardText = "한글 'broker clipboard'\nsecond line\n";
            const environmentRequests: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
                ["mobile_set_clipboard", { text: clipboardText }, { clipboard: { set: true }, provider: "adb", status: 0 }],
                ["mobile_get_clipboard", {}, { text: clipboardText, provider: "adb", status: 0 }],
            ];
            if (!physical) environmentRequests.push(
                ["mobile_set_location", { latitude: 35.1, longitude: 129.2, altitude: 10 }, { location: { latitude: 35.1, longitude: 129.2, altitude: 10 }, provider: "adb-emulator", status: 0 }],
                ["mobile_set_battery", { level: 42, charging: false, confirmDestructive: true }, { battery: { level: 42, status: null, charging: false }, provider: "adb" }],
                ["mobile_set_network", { wifi: false, data: true, confirmDestructive: true }, { network: { airplaneMode: null, wifi: false, data: true }, provider: "adb" }],
                ["mobile_toggle_airplane_mode", { enabled: false, confirmDestructive: true }, { airplaneMode: false, method: "connectivity-shell", provider: "adb", status: 0 }],
            );
            for (const [tool, args, expected] of environmentRequests) {
                const response = await invoke(tool, args);
                expect(response.status).toBe(200);
                const body = await response.json() as { result: { provider: string; mcpResult: { isError?: boolean; content: Array<{ text: string }> } } };
                expect(body.result.provider).toBe("device-lab-backend-child");
                expect(body.result.mcpResult.isError, JSON.stringify(body.result.mcpResult)).not.toBe(true);
                expect(JSON.parse(body.result.mcpResult.content[0].text)).toMatchObject(expected);
            }
            expect(readFileSync(clipboardPath, "utf8")).toBe(clipboardText);
            const environmentLog = readFileSync(logPath, "utf8");
            expect(environmentLog).toContain(`adb -s ${serial} shell cmd clipboard get\n`);
            if (!physical) {
                expect(environmentLog).toContain("adb -s emulator-5580 emu geo fix 129.2 35.1 10\n");
                expect(environmentLog).toContain("adb -s emulator-5580 shell dumpsys battery set ac 0\n");
                expect(environmentLog).toContain("adb -s emulator-5580 shell svc wifi disable\n");
                expect(environmentLog).toContain("adb -s emulator-5580 shell svc data enable\n");
                expect(environmentLog).toContain("adb -s emulator-5580 shell cmd connectivity airplane-mode disable\n");
            }

            const localPath = join(project, physical ? "download.txt" : "upload.txt");
            writeFileSync(localPath, physical ? "previous destination" : "broker upload bytes\n");
            const remotePath = physical ? "/sdcard/broker-download.txt" : "/sdcard/broker-upload.txt";
            const transferTool = physical ? "device_download" : "device_upload";
            const transfer = await invoke(transferTool, { localPath, remotePath });
            expect(transfer.status).toBe(200);
            const transferBody = await transfer.json() as { ok: boolean; result: { deviceId: string; backend: string; provider: string; mcpResult: { isError?: boolean; content: Array<{ text: string }> } } };
            expect(transferBody).toMatchObject({ ok: true, result: { deviceId, backend, provider: "device-lab-backend-child" } });
            expect(transferBody.result.mcpResult.isError).not.toBe(true);
            expect(JSON.parse(transferBody.result.mcpResult.content[0].text)).toMatchObject({
                [physical ? "downloaded" : "uploaded"]: { localPath, remotePath }, provider: "adb", status: 0,
            });
            expect(readFileSync(physical ? localPath : guestUpload, "utf8")).toBe(physical ? "downloaded" : "broker upload bytes\n");
            const log = readFileSync(logPath, "utf8");
            const stagePath = physical
                ? log.match(/adb -s R5CREAL123 pull \/sdcard\/broker-download\.txt (.+)/)?.[1]
                : log.match(/adb -s emulator-5580 push (.+) \/sdcard\/broker-upload\.txt/)?.[1];
            if (!stagePath) throw new Error("Real Android transfer did not reach its allocated ADB stage");
            expect(stagePath).not.toBe(localPath);
            expect(existsSync(dirname(stagePath))).toBe(false);

            if (physical) {
                // A successor claim no longer belongs to this record, even while its expiry is live.
                writeFileSync(leasePath, JSON.stringify({ ...lease, claimNonce: "successor-physical-nonce" }));
                for (const [tool, args] of [["mobile_home", {}], ["mobile_set_orientation", { orientation: "portrait" }], ["device_install_app", { path: apkPath }], ["device_download", { localPath, remotePath }]] as const) {
                    const denied = await invoke(tool, args);
                    expect(denied.status).toBe(409);
                    expect(await denied.json()).toMatchObject({ ok: false, error: "physical-device-not-attached", deviceId, backend });
                    expect(readFileSync(logPath, "utf8")).toBe(log);
                    expect(readFileSync(localPath, "utf8")).toBe("downloaded");
                }
            }
        } finally {
            try {
                if (server) await close(server);
            } finally {
                restoreRouting?.();
                environmentKeys.forEach((key, index) => {
                    if (originalEnvironment[index] === undefined) delete process.env[key];
                    else process.env[key] = originalEnvironment[index];
                });
                cleanupOwner(ownerId);
            }
        }
    });

    it("routes Android broker device tools through Android backend child handlers", { timeout: process.platform === "win32" ? 300000 : 30000 }, async () => {
        const fakeRoot = mkdtempSync(join(tmpdir(), "ccc-android-device-tool-runner-"));
        const backendDir = join(fakeRoot, "providers", "backends");
        mkdirSync(backendDir, { recursive: true });
        mkdirSync(join(fakeRoot, "dist"), { recursive: true });
        writeFileSync(join(backendDir, "android.mjs"), [
            "export async function handleAndroidTool(tool, args) {",
            "  return { content: [{ type: 'text', text: JSON.stringify({ handler: 'android', tool, args, legacyEnv: { module: process.env.CCC_DEVICE_LAB_BACKEND_MODULE_URL || null, handler: process.env.CCC_DEVICE_LAB_BACKEND_HANDLER || null, tool: process.env.CCC_DEVICE_LAB_TOOL || null, args: process.env.CCC_DEVICE_LAB_TOOL_ARGS || null } }) }] };",
            "}",
        ].join("\n"));
        writeFileSync(join(backendDir, "android-device.mjs"), [
            "export async function handleAndroidRealTool(tool, args) {",
            "  return { content: [{ type: 'text', text: JSON.stringify({ handler: 'android-real', tool, args, legacyEnv: { module: process.env.CCC_DEVICE_LAB_BACKEND_MODULE_URL || null, handler: process.env.CCC_DEVICE_LAB_BACKEND_HANDLER || null, tool: process.env.CCC_DEVICE_LAB_TOOL || null, args: process.env.CCC_DEVICE_LAB_TOOL_ARGS || null } }) }] };",
            "}",
        ].join("\n"));
        const ownerId = deviceLabOwnerId(fakeRoot);
        writeBrokerDevices(ownerId, "android", [{
            id: "android-child",
            backend: "android-emulator",
            status: "running",
            port: 5580,
        }]);
        writeBrokerDevices(ownerId, "android-device", [{
            id: "android-real-child",
            backend: "android-device",
            status: "attached",
            serial: "real-serial",
            leaseClaimId: "android-real-child-claim",
            leaseClaimNonce: "android-real-child-nonce",
        }]);
        const androidLeaseDir = join(process.env.HOME!, ".ccc/devices/physical-leases/android-device/locks");
        mkdirSync(androidLeaseDir, { recursive: true });
        writeFileSync(join(androidLeaseDir, `${encodeURIComponent("real-serial")}.json`), JSON.stringify({
            backend: "android-device",
            hardwareId: "real-serial",
            ownerId,
            deviceId: "android-real-child",
            claimId: "android-real-child-claim",
            claimNonce: "android-real-child-nonce",
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
        }));
        const containerApkPath = `${deviceLabProjectMountPath(fakeRoot)}/build/Test.apk`;
        const hostApkPath = join(fakeRoot, "build", "Test.apk");
        const { createDeviceBrokerServer: createIsolatedBrokerServer } = await isolatedDeviceLabPackage(fakeRoot);
        const server = createIsolatedBrokerServer({
            cwd: fakeRoot,
            cliPath: join(fakeRoot, "dist", "index.js"),
            host: "127.0.0.1",
            port: 0,
            commandTimeoutMs: 1,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const expectInvoke = async (backend: string, deviceId: string, handler: string, tool: string, extra: Record<string, unknown> = {}, expectedExtra: Record<string, unknown> = extra) => {
                const response = await fetch(endpoint, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({
                        method: "broker.device.tool.invoke",
                        params: { tool, backend, deviceId, ...extra },
                    }),
                });
                expect(response.status).toBe(200);
                const body = await response.json() as { result: { mcpResult: { content: Array<{ text: string }> } } };
                expect(JSON.parse(body.result.mcpResult.content[0].text)).toEqual({
                    handler,
                    tool,
                    args: { backend, deviceId, ...onHost(fakeRoot, expectedExtra) },
                    legacyEnv: { module: null, handler: null, tool: null, args: null },
                });
            };

            const androidTools: Array<[string, Record<string, unknown>?, Record<string, unknown>?]> = [
                ["device_status"],
                ["device_exec", { command: "echo ok" }],
                ["device_screenshot"],
                ["device_upload", { localPath: "in.txt", remotePath: "/sdcard/in.txt" }],
                ["device_download", { remotePath: "/sdcard/out.txt", localPath: "out.txt" }],
                ["device_reset", { packageName: "com.example.app", confirmDestructive: true }],
                ["device_install_app", { path: containerApkPath, replace: false }, { path: hostApkPath, replace: false }],
                ["device_launch_app", { packageName: "com.example.app" }],
                ["mobile_session_status"],
                ["mobile_dump_ui"],
                ["mobile_tap", { x: 15, y: 25 }],
                ["mobile_double_tap", { x: 16, y: 26 }],
                ["mobile_long_press", { x: 17, y: 27, durationMs: 500 }],
                ["mobile_swipe", { x1: 1, y1: 2, x2: 3, y2: 4, durationMs: 100 }],
                ["mobile_drag", { x1: 5, y1: 6, x2: 7, y2: 8, durationMs: 200 }],
                ["mobile_type_text", { text: "hello" }],
                ["mobile_key", { keyCode: 4 }],
                ["mobile_home"],
                ["mobile_back"],
                ["mobile_forward"],
                ["mobile_recents"],
                ["mobile_power"],
                ["mobile_lock"],
                ["mobile_unlock"],
                ["mobile_rotate_left"],
                ["mobile_rotate_right"],
                ["mobile_set_orientation", { orientation: "portrait" }],
                ["mobile_open_url", { url: "https://example.test" }],
                ["mobile_install_app", { path: containerApkPath }, { path: hostApkPath }],
                ["mobile_launch_app", { packageName: "com.example.mobile" }],
                ["mobile_uninstall_app", { packageName: "com.example.mobile", confirmDestructive: true }],
                ["mobile_stop_app", { packageName: "com.example.mobile" }],
                ["mobile_clear_app_data", { packageName: "com.example.mobile", confirmDestructive: true }],
                ["mobile_grant_permission", { packageName: "com.example.mobile", permission: "android.permission.CAMERA" }],
                ["mobile_revoke_permission", { packageName: "com.example.mobile", permission: "android.permission.CAMERA" }],
                ["mobile_set_location", { latitude: 37.7749, longitude: -122.4194 }],
                ["mobile_set_battery", { level: 42, charging: true }],
                ["mobile_set_network", { wifi: true, data: false, confirmDestructive: true }],
                ["mobile_toggle_airplane_mode", { enabled: false, confirmDestructive: true }],
                ["mobile_set_clipboard", { text: "clip" }],
                ["mobile_get_clipboard"],
                ["mobile_wait_for_text", { text: "Ready", timeoutMs: 1, intervalMs: 50 }],
                ["mobile_wait_for_app", { packageName: "com.example.mobile", timeoutMs: 1 }],
                ["mobile_screenshot"],
            ];
            const androidPhysicalUnsupportedBaseTools = new Set([
                "mobile_set_location",
                "mobile_set_battery",
                "mobile_set_network",
                "mobile_toggle_airplane_mode",
            ]);
            for (const [tool, extra, expectedExtra] of androidTools) {
                await expectInvoke("android-emulator", "android-child", "android", tool, extra, expectedExtra);
                if (!androidPhysicalUnsupportedBaseTools.has(tool)) {
                    await expectInvoke("android-device", "android-real-child", "android-real", tool, extra, expectedExtra);
                }
            }
        } finally {
            await close(server);
            cleanupOwner(ownerId);
            rmSync(fakeRoot, { recursive: true, force: true });
        }
    });

    it("uploads and downloads simulator files through the authenticated real iOS backend child", { timeout: process.platform === "win32" ? 120000 : 30000 }, async () => {
        // Allocate the existing SDK assets without starting MCP or an Appium server.
        const context = await createFakeIosMcpContext({ connect: async () => undefined });
        const restoreHome = isolateDeviceLabTestEnvironment(context.homeDir);
        const environmentKeys = ["PATH", "NODE_OPTIONS", "FAKE_IOS_LOG", "FAKE_IOS_CONTAINER_ROOT", "TMPDIR", "TMP", "TEMP"] as const;
        const originalEnvironment = environmentKeys.map(key => process.env[key]);
        let restoreRouting: (() => void) | undefined;
        let server: ReturnType<typeof createRawDeviceBrokerServer> | undefined;
        let appium: ReturnType<typeof createServer> | undefined;
        try {
            const project = join(context.homeDir, "project");
            const containerRoot = join(context.homeDir, "ios-app-container");
            const stageParent = join(context.homeDir, "transfer-stages");
            const stageLog = join(context.homeDir, "transfer-stages.jsonl");
            const clipboardPath = join(context.homeDir, "ios-clipboard.txt");
            mkdirSync(project);
            mkdirSync(stageParent);
            writeFileSync(stageLog, "");
            const preload = join(context.homeDir, "broker-ios-node-routing.cjs");
            // The SDK leaf observes already allocated stages; native file operations stay intact.
            writeFileSync(preload, nodeProviderFixturePreloadSource(context.binDir) + `
if (process.argv[1] === ${JSON.stringify(join(context.binDir, "xcrun"))}
    && process.argv[2] === 'simctl' && process.argv[4] === 'CREATED-IOS-UDID'
    && (process.argv[3] === 'pbcopy' || process.argv[3] === 'pbpaste')) {
    fs.appendFileSync(${JSON.stringify(context.logPath)}, 'xcrun ' + process.argv.slice(2).join(' ') + '\\n');
    if (process.argv[3] === 'pbcopy') fs.writeFileSync(${JSON.stringify(clipboardPath)}, fs.readFileSync(0));
    else process.stdout.write(fs.readFileSync(${JSON.stringify(clipboardPath)}));
    process.exit(0);
}
if (process.argv[1] === ${JSON.stringify(join(context.binDir, "xcrun"))}
    && process.argv.length === 7 && process.argv[2] === 'simctl' && process.argv[3] === 'get_app_container'
    && process.argv[4] === 'CREATED-IOS-UDID' && process.argv[5] === 'com.example.Test' && process.argv[6] === 'data') {
    const stages = fs.readdirSync(${JSON.stringify(stageParent)})
        .filter(name => /^ccc-device-(?:upload|download)-/.test(name))
        .map(name => path.join(${JSON.stringify(stageParent)}, name));
    fs.appendFileSync(${JSON.stringify(stageLog)}, JSON.stringify(stages) + '\\n');
}
`);
            process.env.PATH = `${context.binDir}${delimiter}${originalEnvironment[0] || ""}`;
            process.env.NODE_OPTIONS = `--require=${JSON.stringify(preload)}`;
            process.env.FAKE_IOS_LOG = context.logPath;
            process.env.FAKE_IOS_CONTAINER_ROOT = containerRoot;
            process.env.TMPDIR = process.env.TMP = process.env.TEMP = stageParent;
            restoreRouting = installNodeProviderFixtureRouting(context.binDir);
            const ownerId = deviceLabOwnerId(project);
            const deviceId = "ios-broker-transfer";
            const simulatorName = `ccc-${ownerId}-broker`;
            writeBrokerDevices(ownerId, "ios", [{ id: deviceId, backend: "ios-simulator", status: "running", udid: "CREATED-IOS-UDID", simulatorName }]);
            writeFileSync(join(context.homeDir, "fake-ios-created-name"), simulatorName);
            writeFileSync(join(context.homeDir, "fake-ios-created-booted"), "");
            server = createRawDeviceBrokerServer({ cwd: project, host: "127.0.0.1", port: 0 });
            const endpoint = ownerRpcEndpoint(await listen(server), ownerId);
            const headers = ownerRpcHeaders(ownerId);
            const uploadPath = join(project, "upload.txt");
            const downloadPath = join(project, "download.txt");
            writeFileSync(uploadPath, "broker simulator transfer bytes\n");
            writeFileSync(downloadPath, "previous destination");
            for (const [tool, localPath, resultKey] of [
                ["device_upload", uploadPath, "uploaded"],
                ["device_download", downloadPath, "downloaded"],
            ] as const) {
                const response = await fetch(endpoint, {
                    method: "POST", headers,
                    body: JSON.stringify({ method: "broker.device.tool.invoke", params: {
                        tool, backend: "ios-simulator", deviceId, localPath,
                        remotePath: "Documents/broker.txt", bundleId: "com.example.Test",
                    } }),
                });
                expect(response.status).toBe(200);
                const body = await response.json() as { ok: boolean; result: { deviceId: string; backend: string; provider: string; mcpResult: { isError?: boolean; content: Array<{ text: string }> } } };
                expect(body).toMatchObject({ ok: true, result: { deviceId, backend: "ios-simulator", provider: "device-lab-backend-child" } });
                expect(body.result.mcpResult.isError, JSON.stringify(body.result.mcpResult)).not.toBe(true);
                expect(JSON.parse(body.result.mcpResult.content[0].text)).toMatchObject({
                    [resultKey]: { localPath, remotePath: join("Documents", "broker.txt"), bundleId: "com.example.Test", containerType: "data" },
                    containerRoot, provider: "simctl-app-container",
                });
                expect(readFileSync(join(containerRoot, "Documents", "broker.txt"), "utf8")).toBe("broker simulator transfer bytes\n");
                if (resultKey === "downloaded") expect(readFileSync(downloadPath, "utf8")).toBe("broker simulator transfer bytes\n");
                const stages = [...new Set(readFileSync(stageLog, "utf8").trim().split("\n")
                    .flatMap(line => JSON.parse(line) as string[]))];
                expect(stages.some(stage => stage.startsWith(join(stageParent, resultKey === "uploaded" ? "ccc-device-upload-" : "ccc-device-download-")))).toBe(true);
                for (const stage of stages) {
                    expect(dirname(stage)).toBe(stageParent);
                    expect(existsSync(stage)).toBe(false);
                }
                expect(readdirSync(stageParent)).toEqual([]);
            }
            const sdkLog = readFileSync(context.logPath, "utf8");
            expect(sdkLog).toContain("xcrun simctl list devices -j\n");
            expect(sdkLog).toContain("xcrun simctl get_app_container CREATED-IOS-UDID com.example.Test data\n");

            const clipboardText = "한글 'simulator clipboard'\nsecond line\n";
            for (const [tool, args, expected] of [
                ["mobile_set_location", { latitude: 35.1, longitude: 129.2 }, { location: { latitude: 35.1, longitude: 129.2 }, provider: "simctl" }],
                ["mobile_set_clipboard", { text: clipboardText }, { clipboard: { set: true }, provider: "simctl" }],
                ["mobile_get_clipboard", {}, { text: clipboardText, provider: "simctl", status: 0 }],
            ] as const) {
                const response = await fetch(endpoint, {
                    method: "POST", headers,
                    body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool, backend: "ios-simulator", deviceId, ...args } }),
                });
                expect(response.status).toBe(200);
                const body = await response.json() as { result: { provider: string; mcpResult: { isError?: boolean; content: Array<{ text: string }> } } };
                expect(body.result.provider).toBe("device-lab-backend-child");
                expect(body.result.mcpResult.isError, JSON.stringify(body.result.mcpResult)).not.toBe(true);
                expect(JSON.parse(body.result.mcpResult.content[0].text)).toMatchObject(expected);
            }
            expect(readFileSync(clipboardPath, "utf8")).toBe(clipboardText);
            const environmentLog = readFileSync(context.logPath, "utf8");
            expect(environmentLog).toContain("xcrun simctl location CREATED-IOS-UDID set 35.1,129.2\n");
            expect(environmentLog).toContain("xcrun simctl pbcopy CREATED-IOS-UDID\n");
            expect(environmentLog).toContain("xcrun simctl pbpaste CREATED-IOS-UDID\n");

            const appPath = join(project, "Test.app");
            mkdirSync(appPath);
            const invokeApp = (tool: string, args: Record<string, unknown>) => fetch(endpoint, {
                method: "POST", headers,
                body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool, backend: "ios-simulator", deviceId, ...args } }),
            });
            for (const [tool, args, expected] of [
                ["device_install_app", { path: appPath }, { installed: appPath }],
                ["device_launch_app", { bundleId: "com.example.Test" }, { launched: "com.example.Test" }],
                ["mobile_stop_app", { bundleId: "com.example.Test" }, { stopped: "com.example.Test", provider: "simctl" }],
                ["mobile_grant_permission", { bundleId: "com.example.Test", service: "camera" }, { permission: { bundleId: "com.example.Test", service: "camera", action: "grant" }, provider: "simctl" }],
                ["mobile_revoke_permission", { bundleId: "com.example.Test", service: "camera" }, { permission: { bundleId: "com.example.Test", service: "camera", action: "revoke" }, provider: "simctl" }],
                ["mobile_open_url", { url: "https://simulator.example.test" }, { openedUrl: "https://simulator.example.test", provider: "simctl" }],
                ["mobile_clear_app_data", { bundleId: "com.example.Test" }, { reset: { bundleId: "com.example.Test", containerType: "data" }, containerRoot, provider: "simctl-app-container" }],
                ["mobile_uninstall_app", { bundleId: "com.example.Test" }, { uninstalled: "com.example.Test", provider: "simctl" }],
            ] as const) {
                const response = await invokeApp(tool, args);
                expect(response.status).toBe(200);
                const body = await response.json() as { result: { provider: string; mcpResult: { isError?: boolean; content: Array<{ text: string }> } } };
                expect(body.result.provider).toBe("device-lab-backend-child");
                expect(body.result.mcpResult.isError, JSON.stringify(body.result.mcpResult)).not.toBe(true);
                expect(JSON.parse(body.result.mcpResult.content[0].text)).toMatchObject(expected);
            }
            expect(existsSync(join(containerRoot, "Documents", "broker.txt"))).toBe(false);
            const state = JSON.parse(readFileSync(join(ownerRoot(ownerId), "ios", "devices.json"), "utf8")) as { devices: Array<{ id: string; lastReset?: { bundleId: string; containerRoot: string } }> };
            expect(state.devices.find(device => device.id === deviceId)?.lastReset).toMatchObject({ bundleId: "com.example.Test", containerRoot });
            const appLog = readFileSync(context.logPath, "utf8");
            expect(appLog).toContain(`xcrun simctl install CREATED-IOS-UDID ${appPath}\n`);
            expect(appLog).toContain("xcrun simctl launch CREATED-IOS-UDID com.example.Test\n");
            expect(appLog).toContain("xcrun simctl terminate CREATED-IOS-UDID com.example.Test\n");
            expect(appLog).toContain("xcrun simctl privacy CREATED-IOS-UDID grant camera com.example.Test\n");
            expect(appLog).toContain("xcrun simctl privacy CREATED-IOS-UDID revoke camera com.example.Test\n");
            expect(appLog).toContain("xcrun simctl uninstall CREATED-IOS-UDID com.example.Test\n");

            // The physical backend reuses a real verified HTTP session, never a provider stub.
            const appiumRequests: Array<{ method: string; path: string; body: string }> = [];
            appium = createServer((req, res) => {
                let body = "";
                req.setEncoding("utf8");
                req.on("data", chunk => { body += chunk; });
                req.on("end", () => {
                    appiumRequests.push({ method: req.method!, path: req.url!, body });
                    res.setHeader("content-type", "application/json");
                    res.end(JSON.stringify({ value: req.url === "/status" ? { ready: true } : {} }));
                });
            });
            await new Promise<void>(resolve => appium!.listen(0, "127.0.0.1", resolve));
            const appiumPort = (appium.address() as import("net").AddressInfo).port;
            const physicalId = "ios-broker-physical-app";
            const udid = "00008110-001C195E0E91801E";
            const leasePath = join(context.homeDir, ".ccc/devices/physical-leases/ios-device/locks", `${udid}.json`);
            mkdirSync(dirname(leasePath), { recursive: true });
            writeFileSync(leasePath, JSON.stringify({
                backend: "ios-device", hardwareId: udid, ownerId, deviceId: physicalId,
                claimId: "ios-app-claim", claimNonce: "ios-app-nonce", expiresAt: new Date(Date.now() + 60_000).toISOString(),
            }));
            writeBrokerDevices(ownerId, "ios-device", [{
                id: physicalId, backend: "ios-device", status: "attached", udid,
                leaseClaimId: "ios-app-claim", leaseClaimNonce: "ios-app-nonce", appiumPort,
                appium: { serverUrl: `http://127.0.0.1:${appiumPort}`, sessionId: "OWNED-IOS-APP", physical: true, processOwner: "external", startedBy: "existing-server" },
            }]);
            for (const [tool, args, expected] of [
                ["device_install_app", { path: appPath }, { installed: appPath, udid, provider: "xcrun-devicectl" }],
                ["device_launch_app", { bundleId: "com.example.Test" }, { launched: "com.example.Test", udid, provider: "xcrun-devicectl" }],
                ["mobile_stop_app", { bundleId: "com.example.Test" }, { stopped: "com.example.Test", provider: "appium-xcuitest", physical: true }],
            ] as const) {
                const response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({
                    method: "broker.device.tool.invoke", params: { tool, backend: "ios-device", deviceId: physicalId, ...args },
                }) });
                expect(response.status).toBe(200);
                const body = await response.json() as { result: { provider: string; mcpResult: { isError?: boolean; content: Array<{ text: string }> } } };
                expect(body.result.provider).toBe("device-lab-backend-child");
                expect(body.result.mcpResult.isError, JSON.stringify(body.result.mcpResult)).not.toBe(true);
                expect(JSON.parse(body.result.mcpResult.content[0].text)).toMatchObject(expected);
            }
            expect(readFileSync(context.logPath, "utf8")).toContain(`xcrun devicectl device install app --device ${udid} ${appPath}\n`);
            expect(readFileSync(context.logPath, "utf8")).toContain(`xcrun devicectl device process launch --device ${udid} com.example.Test\n`);
            expect(appiumRequests).toContainEqual({ method: "GET", path: "/status", body: "" });
            expect(appiumRequests).toContainEqual({ method: "GET", path: "/session/OWNED-IOS-APP/timeouts", body: "" });
            expect(appiumRequests).toContainEqual({ method: "POST", path: "/session/OWNED-IOS-APP/execute/sync", body: JSON.stringify({ script: "mobile: terminateApp", args: [{ bundleId: "com.example.Test" }] }) });
        } finally {
            try {
                // Completed RPCs settle their backend children before the server and fixture close.
                try {
                    if (server) await close(server);
                } finally {
                    try {
                        if (appium) {
                            appium.closeAllConnections();
                            await new Promise<void>((resolve, reject) => appium!.close(error => error ? reject(error) : resolve()));
                        }
                    } finally {
                        await cleanupFakeIosMcpContext(context);
                    }
                }
            } finally {
                restoreRouting?.();
                environmentKeys.forEach((key, index) => {
                    if (originalEnvironment[index] === undefined) delete process.env[key];
                    else process.env[key] = originalEnvironment[index];
                });
                restoreHome();
            }
        }
    });

    it("observes selected unattached iOS wireless devices through the authenticated real backend child", { timeout: process.platform === "win32" ? 120000 : 30000 }, async () => {
        const context = await createFakeIosMcpContext({ connect: async () => undefined });
        const restoreHome = isolateDeviceLabTestEnvironment(context.homeDir);
        const environmentKeys = ["PATH", "NODE_OPTIONS", "FAKE_IOS_LOG"] as const;
        const originalEnvironment = environmentKeys.map(key => process.env[key]);
        let restoreRouting: (() => void) | undefined;
        let server: ReturnType<typeof createRawDeviceBrokerServer> | undefined;
        try {
            const project = join(context.homeDir, "wireless-project");
            mkdirSync(project);
            const ownerId = deviceLabOwnerId(project);
            const udid = "00008111-001C195E0E91801F";
            const statePath = join(backendRoot(ownerId, "ios-device"), "devices.json");
            const leasePath = join(context.homeDir, ".ccc/devices/physical-leases/ios-device/locks", `${encodeURIComponent(udid)}.json`);
            expect(existsSync(statePath)).toBe(false);
            expect(existsSync(leasePath)).toBe(false);
            process.env.PATH = `${context.binDir}${delimiter}${originalEnvironment[0] || ""}`;
            process.env.NODE_OPTIONS = `--require=${JSON.stringify(join(context.homeDir, "node-provider-routing.cjs"))}`;
            process.env.FAKE_IOS_LOG = context.logPath;
            restoreRouting = installNodeProviderFixtureRouting(context.binDir);
            server = createRawDeviceBrokerServer({ cwd: project, host: "127.0.0.1", port: 0 });
            const endpoint = ownerRpcEndpoint(await listen(server), ownerId), headers = ownerRpcHeaders(ownerId);
            const invoke = (action: string, selectedUdid: string = udid) => fetch(endpoint, { method: "POST", headers, body: JSON.stringify({
                method: "broker.device.tool.invoke", params: { tool: "device_wireless", backend: "ios-device", action, udid: selectedUdid },
            }) });
            const status = await invoke("status");
            expect(status.status).toBe(200);
            const body = await status.json() as { ok: boolean; result: { ownerId: string; backend: string; provider: string; mcpResult: { isError?: boolean; content: Array<{ text: string }> } } };
            expect(body).toMatchObject({ ok: true, result: { ownerId, backend: "ios-device", provider: "device-lab-backend-child" } });
            expect(body.result.mcpResult.isError, JSON.stringify(body.result.mcpResult)).not.toBe(true);
            const payload = JSON.parse(body.result.mcpResult.content[0].text) as { inventory: { devices: Array<{ name: string }> } };
            expect(payload).toMatchObject({
                ok: true, backend: "ios-device", provider: "xcrun-xctrace", udid, networkVisible: false,
                selected: { name: "Network Named USB iPhone", udid, connection: "usb", version: "17.5" },
                supportedActions: ["status"], unsupportedActions: ["pair", "connect", "usb-tcpip"],
                inventory: { available: true, missing: [], devices: expect.arrayContaining([
                    expect.objectContaining({ udid, connection: "usb" }),
                    expect.objectContaining({ udid: "00008120-00AA00BB00CC00DD", connection: "wifi" }),
                ]) },
            });
            expect(payload.inventory.devices.some(device => /Simulator|Build Mac/.test(device.name))).toBe(false);
            const wifiUdid = "00008120-00AA00BB00CC00DD";
            const wifiStatus = await invoke("status", wifiUdid);
            expect(wifiStatus.status).toBe(200);
            const wifiBody = await wifiStatus.json() as typeof body;
            expect(wifiBody).toMatchObject({ ok: true, result: { ownerId, backend: "ios-device", provider: "device-lab-backend-child" } });
            expect(wifiBody.result.mcpResult.isError).not.toBe(true);
            expect(JSON.parse(wifiBody.result.mcpResult.content[0].text)).toMatchObject({
                ok: true, backend: "ios-device", provider: "xcrun-xctrace", udid: wifiUdid, networkVisible: true,
                selected: { name: "Network iPhone", udid: wifiUdid, connection: "wifi", version: "17.5" },
            });
            const unknownUdid = "00008199-00AA00BB00CC00DD";
            const unknownStatus = await invoke("status", unknownUdid);
            expect(unknownStatus.status).toBe(200);
            const unknownBody = await unknownStatus.json() as typeof body;
            expect(unknownBody).toMatchObject({ ok: true, result: { ownerId, backend: "ios-device", provider: "device-lab-backend-child" } });
            expect(unknownBody.result.mcpResult.isError).not.toBe(true);
            expect(JSON.parse(unknownBody.result.mcpResult.content[0].text)).toMatchObject({
                ok: true, backend: "ios-device", provider: "xcrun-xctrace", udid: unknownUdid, selected: null, networkVisible: true,
            });
            const logBeforePair = readFileSync(context.logPath, "utf8");
            expect(logBeforePair).toContain("xcrun xctrace list devices\n");
            const refused = await invoke("pair");
            expect(refused.status).toBe(200);
            const refusedBody = await refused.json() as { result: { mcpResult: { isError?: boolean; content: Array<{ text: string }> } } };
            expect(refusedBody.result.mcpResult.isError).toBe(true);
            expect(JSON.parse(refusedBody.result.mcpResult.content[0].text)).toMatchObject({
                ok: false, backend: "ios-device", action: "pair", udid,
                error: "ios-wireless-pairing-requires-xcode-trust",
                attachFlow: "Run device_inventory for backend ios-device, confirm the UDID is visible as a network device through xctrace, then call device_attach with connection=wifi.",
            });
            expect(readFileSync(context.logPath, "utf8")).toBe(logBeforePair);
            expect(existsSync(statePath)).toBe(false);
            expect(existsSync(leasePath)).toBe(false);
        } finally {
            try {
                if (server) await close(server);
                await cleanupFakeIosMcpContext(context);
            } finally {
                restoreRouting?.();
                environmentKeys.forEach((key, index) => {
                    if (originalEnvironment[index] === undefined) delete process.env[key];
                    else process.env[key] = originalEnvironment[index];
                });
                restoreHome();
            }
        }
    });

    it("routes iOS broker device tools through iOS backend child handlers", { timeout: process.platform === "win32" ? 120000 : 30000 }, async () => {
        const fakeRoot = mkdtempSync(join(tmpdir(), "ccc-ios-device-tool-runner-"));
        const backendDir = join(fakeRoot, "providers", "backends");
        mkdirSync(backendDir, { recursive: true });
        mkdirSync(join(fakeRoot, "dist"), { recursive: true });
        writeFileSync(join(backendDir, "ios-simulator.mjs"), [
            "export async function handleIosTool(tool, args) {",
            "  return { content: [{ type: 'text', text: JSON.stringify({ handler: 'ios', tool, args, legacyEnv: { module: process.env.CCC_DEVICE_LAB_BACKEND_MODULE_URL || null, handler: process.env.CCC_DEVICE_LAB_BACKEND_HANDLER || null, tool: process.env.CCC_DEVICE_LAB_TOOL || null, args: process.env.CCC_DEVICE_LAB_TOOL_ARGS || null } }) }] };",
            "}",
        ].join("\n"));
        writeFileSync(join(backendDir, "ios-device.mjs"), [
            "export async function handleIosRealTool(tool, args) {",
            "  return { content: [{ type: 'text', text: JSON.stringify({ handler: 'ios-real', tool, args, legacyEnv: { module: process.env.CCC_DEVICE_LAB_BACKEND_MODULE_URL || null, handler: process.env.CCC_DEVICE_LAB_BACKEND_HANDLER || null, tool: process.env.CCC_DEVICE_LAB_TOOL || null, args: process.env.CCC_DEVICE_LAB_TOOL_ARGS || null } }) }] };",
            "}",
        ].join("\n"));
        const ownerId = deviceLabOwnerId(fakeRoot);
        writeBrokerDevices(ownerId, "ios", [{
            id: "ios-sim-child",
            backend: "ios-simulator",
            status: "running",
            udid: "SIM-CHILD",
        }]);
        writeBrokerDevices(ownerId, "ios-device", [{
            id: "ios-real-child",
            backend: "ios-device",
            status: "attached",
            udid: "REAL-CHILD",
            leaseClaimId: "ios-real-child-claim",
            leaseClaimNonce: "ios-real-child-nonce",
        }]);
        const iosLeaseDir = join(process.env.HOME!, ".ccc/devices/physical-leases/ios-device/locks");
        mkdirSync(iosLeaseDir, { recursive: true });
        writeFileSync(join(iosLeaseDir, `${encodeURIComponent("REAL-CHILD")}.json`), JSON.stringify({
            backend: "ios-device",
            hardwareId: "REAL-CHILD",
            ownerId,
            deviceId: "ios-real-child",
            claimId: "ios-real-child-claim",
            claimNonce: "ios-real-child-nonce",
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
        }));
        const { createDeviceBrokerServer: createIsolatedBrokerServer } = await isolatedDeviceLabPackage(fakeRoot);
        const server = createIsolatedBrokerServer({
            cwd: fakeRoot,
            cliPath: join(fakeRoot, "dist", "index.js"),
            host: "127.0.0.1",
            port: 0,
            // On a Mac the broker would first install the Appium that these handlers do not use.
            platform: "linux",
            commandTimeoutMs: 1,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const expectInvoke = async (backend: string, deviceId: string, handler: string, tool: string, extra: Record<string, unknown> = {}) => {
                const response = await fetch(endpoint, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({
                        method: "broker.device.tool.invoke",
                        params: { tool, backend, deviceId, ...extra },
                    }),
                });
                expect(response.status, await response.clone().text()).toBe(200);
                const body = await response.json() as { result: { mcpResult: { content: Array<{ text: string }> } } };
                expect(JSON.parse(body.result.mcpResult.content[0].text)).toEqual({
                    handler,
                    tool,
                    args: { backend, deviceId, ...onHost(fakeRoot, extra) },
                    legacyEnv: { module: null, handler: null, tool: null, args: null },
                });
            };

            const iosSimulatorTools: Array<[string, Record<string, unknown>?]> = [
                ["device_status"],
                ["device_exec", { command: "echo ios" }],
                ["device_screenshot"],
                ["device_upload", { localPath: "in.txt", remotePath: "/tmp/in.txt" }],
                ["device_download", { remotePath: "/tmp/out.txt", localPath: "out.txt" }],
                ["device_reset", { bundleId: "com.example.Sim", confirmDestructive: true }],
                ["device_install_app", { path: "Test.app" }],
                ["device_launch_app", { bundleId: "com.example.Sim" }],
                ["mobile_open_url", { url: "https://example.test" }],
                ["mobile_install_app", { path: "Mobile.app" }],
                ["mobile_launch_app", { bundleId: "com.example.Mobile" }],
                ["mobile_screenshot"],
                ["mobile_session_status"],
                ["mobile_dump_ui"],
                ["mobile_tap", { x: 11, y: 22 }],
                ["mobile_double_tap", { x: 12, y: 23 }],
                ["mobile_long_press", { x: 13, y: 24, durationMs: 500 }],
                ["mobile_swipe", { x1: 1, y1: 2, x2: 3, y2: 4, durationMs: 100 }],
                ["mobile_drag", { x1: 5, y1: 6, x2: 7, y2: 8, durationMs: 200 }],
                ["mobile_type_text", { text: "hello" }],
                ["mobile_key", { keyCode: 4 }],
                ["mobile_home"],
                ["mobile_lock"],
                ["mobile_unlock"],
                ["mobile_rotate_left"],
                ["mobile_rotate_right"],
                ["mobile_set_orientation", { orientation: "portrait" }],
                ["mobile_uninstall_app", { bundleId: "com.example.Mobile", confirmDestructive: true }],
                ["mobile_stop_app", { bundleId: "com.example.Mobile" }],
                ["mobile_clear_app_data", { bundleId: "com.example.Mobile", confirmDestructive: true }],
                ["mobile_grant_permission", { bundleId: "com.example.Mobile", service: "camera" }],
                ["mobile_revoke_permission", { bundleId: "com.example.Mobile", service: "camera" }],
                ["mobile_set_location", { latitude: 37.7749, longitude: -122.4194 }],
                ["mobile_set_clipboard", { text: "clip" }],
                ["mobile_get_clipboard"],
                ["mobile_wait_for_text", { text: "Ready", timeoutMs: 1, intervalMs: 50 }],
                ["mobile_wait_for_app", { bundleId: "com.example.Mobile", timeoutMs: 1 }],
            ];
            for (const [tool, extra] of iosSimulatorTools) {
                await expectInvoke("ios-simulator", "ios-sim-child", "ios", tool, extra);
            }

            const iosRealTools: Array<[string, Record<string, unknown>?]> = [
                ["device_status"],
                ["device_screenshot"],
                ["device_install_app", { path: "Real.app" }],
                ["device_launch_app", { bundleId: "com.example.Real" }],
                ["mobile_install_app", { path: "MobileReal.app" }],
                ["mobile_launch_app", { bundleId: "com.example.MobileReal" }],
                ["mobile_screenshot"],
                ["mobile_session_status"],
                ["mobile_dump_ui"],
                ["mobile_tap", { x: 31, y: 32 }],
                ["mobile_double_tap", { x: 33, y: 34 }],
                ["mobile_long_press", { x: 35, y: 36, durationMs: 500 }],
                ["mobile_swipe", { x1: 1, y1: 2, x2: 3, y2: 4, durationMs: 100 }],
                ["mobile_drag", { x1: 5, y1: 6, x2: 7, y2: 8, durationMs: 200 }],
                ["mobile_type_text", { text: "hello real" }],
                ["mobile_key", { keyCode: 4 }],
                ["mobile_home"],
                ["mobile_lock"],
                ["mobile_unlock"],
                ["mobile_rotate_left"],
                ["mobile_rotate_right"],
                ["mobile_set_orientation", { orientation: "landscape" }],
                ["mobile_wait_for_text", { text: "Ready", timeoutMs: 1, intervalMs: 50 }],
                ["mobile_wait_for_app", { bundleId: "com.example.MobileReal", timeoutMs: 1 }],
                ["mobile_stop_app", { bundleId: "com.example.MobileReal" }],
            ];
            for (const [tool, extra] of iosRealTools) {
                await expectInvoke("ios-device", "ios-real-child", "ios-real", tool, extra);
            }
        } finally {
            await close(server);
            cleanupOwner(ownerId);
            rmSync(fakeRoot, { recursive: true, force: true });
        }
    });

    it("rejects forged iOS Simulator identities before starting recordings", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-recording-ios-owner-fence-test");
        const simulatorName = `ccc-${ownerId}-forged-alias`;
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args,
            status: 0,
            stdout: command.provider === "xcrun" && command.args?.join(" ") === "simctl list devices -j"
                ? JSON.stringify({ devices: { runtime: [{ name: "foreign-simulator", udid: "FOREIGN-UDID", state: "Booted" }] } })
                : "",
            stderr: "",
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-recording-ios-owner-fence-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { xcrun: "/fake/xcrun" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        writeBrokerDevices(ownerId, "ios", [{
            id: "ios-forged",
            status: "booted",
            backend: "ios-simulator",
            simulatorName,
            udid: "FOREIGN-UDID",
        }]);

        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_start", backend: "ios-simulator", deviceId: "ios-forged" },
                }),
            });
            expect(response.status).toBe(409);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "ios-simulator-owner-identity-mismatch",
                backend: "ios-simulator",
                deviceId: "ios-forged",
            }));
            expect(commandRunner).toHaveBeenCalledTimes(1);
            expect(commandRunner.mock.calls.some(([command]) => command.args?.includes("recordVideo"))).toBe(false);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("starts and stops broker-owned Android recordings without touching foreign owner devices", async () => {
        const hostProjectPath = join(process.env.HOME!, "broker-recording-test");
        mkdirSync(hostProjectPath, { recursive: true });
        const ownerA = deviceLabOwnerId(hostProjectPath);
        const containerRecordingPath = `${deviceLabProjectMountPath(hostProjectPath)}/artifacts/owned.mp4`;
        const hostRecordingPath = join(hostProjectPath, "artifacts", "owned.mp4");
        const ownerB = "bbbbaaaaddddcccc";
        const commands: unknown[] = [];
        const processIdentity = readDeviceRuntimeProcessIdentity(process.pid);
        if (!processIdentity) throw new Error("current process identity unavailable");
        const commandRunner = vi.fn((command) => {
            commands.push(command);
            return {
                mode: command.mode,
                provider: command.provider,
                executable: command.executable,
                args: command.args,
                status: 0,
                pid: command.mode === "detached" ? process.pid : undefined,
                processIdentity: command.mode === "detached" ? processIdentity : undefined,
                stdout: "ok",
                stderr: "",
            };
        });
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
        const server = createDeviceBrokerServer({
            cwd: hostProjectPath,
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpointA = ownerRpcEndpoint(baseUrl, ownerA);
        const headersA = ownerRpcHeaders(ownerA);
        try {
            writeBrokerDevices(ownerA, "android", [{
                id: "pixel-record",
                status: "running",
                backend: "android-emulator",
                port: 5580,
            }]);
            writeBrokerDevices(ownerB, "android", [{
                id: "pixel-record",
                status: "running",
                backend: "android-emulator",
                port: 5590,
                recording: { active: true, owner: "foreign" },
            }]);

            const unauthenticated = await fetch(endpointA, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_start", backend: "android-emulator", deviceId: "pixel-record" },
                }),
            });
            expect(unauthenticated.status).toBe(401);
            expect(await unauthenticated.json()).toEqual(expect.objectContaining({ ok: false, error: "invalid-owner-token" }));
            expect(commandRunner).not.toHaveBeenCalled();

            const start = await fetch(endpointA, {
                method: "POST",
                headers: headersA,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: {
                        tool: "device_record_video_start",
                        backend: "android-emulator",
                        deviceId: "pixel-record",
                        remotePath: "/sdcard/owned.mp4",
                        localPath: containerRecordingPath,
                        timeLimitSec: 12,
                    },
                }),
            });
            expect(start.status, JSON.stringify(await start.clone().json())).toBe(200);
            const startBody = await start.json();
            expect(startBody.result.execution).toEqual({
                mode: "detached", provider: "adb", executable: "/fake/adb",
                args: ["-s", "emulator-5580", "shell", "screenrecord", "--time-limit", "12", "/sdcard/owned.mp4"],
                status: 0, pid: process.pid, processIdentity, stdout: "ok", stderr: "",
            });
            expect(startBody).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    ownerId: ownerA,
                    tool: "device_record_video_start",
                    backend: "android-emulator",
                    stateKey: "android",
                    provider: "adb-screenrecord",
                    startsDevices: false,
                    recording: expect.objectContaining({
                        active: true,
                        authority: "host-broker",
                        processOwner: "host-broker",
                        remotePath: "/sdcard/owned.mp4",
                        localPath: hostRecordingPath,
                        timeLimitSec: 12,
                        pid: process.pid,
                    }),
                }),
            }));
            expect(commandRunner).toHaveBeenNthCalledWith(1, expect.objectContaining({
                mode: "detached",
                provider: "adb",
                executable: "/fake/adb",
                args: ["-s", "emulator-5580", "shell", "screenrecord", "--time-limit", "12", "/sdcard/owned.mp4"],
            }), expect.any(Object));

            const duplicate = await fetch(endpointA, {
                method: "POST",
                headers: headersA,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_start", backend: "android-emulator", deviceId: "pixel-record" },
                }),
            });
            expect(duplicate.status).toBe(409);
            expect(await duplicate.json()).toEqual(expect.objectContaining({ ok: false, error: "recording-already-active" }));

            const stop = await fetch(endpointA, {
                method: "POST",
                headers: headersA,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_stop", backend: "android-emulator", deviceId: "pixel-record" },
                }),
            });
            expect(stop.status).toBe(200);
            const stopBody = await stop.json();
            expect(stopBody).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    stopped: true,
                    recording: expect.objectContaining({ active: false, localPath: hostRecordingPath }),
                    device: expect.objectContaining({ id: "pixel-record", recording: null }),
                }),
            }));
            expect(killSpy.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([]);
            expect(commands).toEqual([
                expect.objectContaining({ args: ["-s", "emulator-5580", "shell", "screenrecord", "--time-limit", "12", "/sdcard/owned.mp4"] }),
                expect.objectContaining({ args: ["-s", "emulator-5580", "shell", "pkill", "-2", "screenrecord"] }),
                expect.objectContaining({ args: ["-s", "emulator-5580", "pull", "/sdcard/owned.mp4", stagedRecording] }),
                expect.objectContaining({ args: ["-s", "emulator-5580", "shell", "rm", "-f", "/sdcard/owned.mp4"] }),
            ]);
            expect(stopBody.result.executions).toEqual(commands.slice(1).map(command => ({
                ...(command as Record<string, unknown>), status: 0, stdout: "ok", stderr: "",
            })));
            expect(JSON.parse(readFileSync(join(backendRoot(ownerA, "android"), "devices.json"), "utf8")).devices[0].recording).toBeNull();
            expect(JSON.parse(readFileSync(join(backendRoot(ownerB, "android"), "devices.json"), "utf8")).devices[0].recording).toEqual({ active: true, owner: "foreign" });
        } finally {
            await close(server);
            cleanupOwner(ownerA);
            cleanupOwner(ownerB);
        }
    });

    it("writes no recording through a link that leads out of the project", async () => {
        const cwd = join(process.env.HOME!, "broker-recording-link-test"), outside = join(process.env.HOME!, "outside-recording-link");
        mkdirSync(join(cwd, "videos"), { recursive: true });
        mkdirSync(outside);
        symlinkSync(outside, join(cwd, "link"), "junction");
        const ownerId = deviceLabOwnerId(cwd), linked = join(cwd, "link", ".profile"), early = join(cwd, "videos", "early.mp4");
        const commandRunner = vi.fn(command => {
            // The folder becomes a link while adb copies.
            if (command.args?.includes("pull") && command.args.includes("/sdcard/early.mp4")) {
                rmSync(join(cwd, "videos"), { recursive: true });
                symlinkSync(outside, join(cwd, "videos"), "junction");
            }
            return { ...command, status: 0, stdout: "", stderr: "" };
        });
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, providerPaths: { adb: "/fake/adb" }, commandRunner });
        const baseUrl = await listen(server);
        const invoke = async (params: object) => {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), { method: "POST", headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({ method: "broker.device.tool.invoke", params: { backend: "android-emulator", deviceId: "pixel-link", ...params } }) });
            return { status: response.status, body: await response.json() };
        };
        const device = (recording?: object) => writeBrokerDevices(ownerId, "android", [{ id: "pixel-link", status: "running", backend: "android-emulator", port: 5580, ...(recording ? { recording } : {}) }]);
        const pending = (localPath: string, remotePath: string) => ({ active: false, artifactCopyPending: true, stoppedAt: "2026-10-13T00:00:00.000Z", provider: "adb-screenrecord",
            authority: "host-broker", processOwner: "host-broker", startedBy: "broker.device.recording.start", runtimeId: "link-runtime", pid: 24680,
            processIdentity: { pid: 24680, startToken: "fixture:stopped", commandHash: "a".repeat(64) }, remotePath, localPath });
        try {
            device();
            expect(await invoke({ tool: "device_record_video_start", localPath: linked }))
                .toMatchObject({ status: 400, body: { error: "device-tool-path-outside-project-mount" } });
            expect(commandRunner).not.toHaveBeenCalled();
            device(pending(linked, "/sdcard/late.mp4"));
            expect((await invoke({ tool: "device_record_video_stop" })).status).toBe(400);
            expect(commandRunner).not.toHaveBeenCalled();
            device(pending(early, "/sdcard/early.mp4"));
            expect(await invoke({ tool: "device_record_video_stop" })).toMatchObject({ status: 502, body: { error: "recording-artifact-copy-failed" } });
            expect(readdirSync(outside)).toEqual([]);
            // It is still on the device, so another place can take it.
            expect((await invoke({ tool: "device_record_video_stop", localPath: "saved.mp4" })).status).toBe(200);
            expect(readFileSync(join(cwd, "saved.mp4"), "utf8")).toBe("whole video");
        } finally {
            await close(server);
            cleanupOwner(ownerId);
            rmSync(outside, { recursive: true, force: true });
        }
    });

    it("retains pending media through repeated failed artifact copies and then completes recovery", async () => {
        const cwd = "/project/broker-recording-copy-failure-test";
        const ownerId = deviceLabOwnerId(cwd);
        const localPath = join(ownerRoot(ownerId), "artifacts", "partial.mp4");
        let copies = 0;
        const commandRunner = vi.fn((command) => {
            const failed = command.args?.includes("pull") && ++copies < 3;
            if (command.args?.includes("pull") && !failed) writeFileSync(command.args.at(-1), "recovered video");
            return { ...command, status: failed ? 17 : 0, stdout: "", stderr: failed ? "artifact transfer denied" : "" };
        });
        const server = createDeviceBrokerServer({
            cwd, host: "127.0.0.1", port: 0, providerPaths: { adb: "/fake/adb" }, commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            writeBrokerDevices(ownerId, "android", [{
                id: "pixel-copy-failed", status: "running", backend: "android-emulator", port: 5580,
                recording: {
                    active: false, artifactCopyPending: true, stoppedAt: "2026-10-13T00:00:00.000Z", provider: "adb-screenrecord", authority: "host-broker",
                    processOwner: "host-broker", startedBy: "broker.device.recording.start",
                    runtimeId: "copy-failure-runtime", pid: 24680,
                    processIdentity: { pid: 24680, startToken: "fixture:stopped-copy", commandHash: "a".repeat(64) },
                    remotePath: "/sdcard/partial.mp4", localPath,
                },
            }]);
            const invoke = (tool: string) => fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST", headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({ method: "broker.device.tool.invoke", params: {
                    tool, backend: "android-emulator", deviceId: "pixel-copy-failed",
                } }),
            });
            for (let attempt = 1; attempt <= 2; attempt++) {
                const response = await invoke("device_record_video_stop");
                expect(response.status).toBe(502);
                expect(await response.json()).toMatchObject({
                    ok: false, error: "recording-artifact-copy-failed",
                    result: {
                        stopped: true, recording: { active: false, artifactCopyPending: true, runtimeId: "copy-failure-runtime", localPath },
                        device: { id: "pixel-copy-failed", recording: { active: false, artifactCopyPending: true } },
                        executions: expect.arrayContaining([expect.objectContaining({
                            args: ["-s", "emulator-5580", "pull", "/sdcard/partial.mp4", stagedRecording],
                            status: 17, stderr: "artifact transfer denied",
                        })]),
                    },
                });
                expect(commandRunner.mock.calls.some(([command]) => command.args?.includes("rm"))).toBe(false);
                const pending = JSON.parse(readFileSync(join(backendRoot(ownerId, "android"), "devices.json"), "utf8")).devices[0].recording;
                expect(pending).toMatchObject({ active: false, artifactCopyPending: true, runtimeId: "copy-failure-runtime", remotePath: "/sdcard/partial.mp4", localPath });
                const status = await invoke("device_record_video_status");
                expect(await status.json()).toMatchObject({ ok: true, result: { recording: pending } });
                expect((await invoke("device_record_video_start")).status).toBe(409);
                expect(existsSync(localPath)).toBe(false);
            }
            const recovered = await invoke("device_record_video_stop");
            expect(recovered.status).toBe(200);
            expect(await recovered.json()).toMatchObject({ ok: true, result: { stopped: true, device: { recording: null } } });
            expect(copies).toBe(3);
            expect(commandRunner.mock.calls.filter(([command]) => command.args?.includes("rm"))).toHaveLength(1);
            expect(commandRunner.mock.calls.some(([command]) => command.args?.includes("pkill"))).toBe(false);
            expect(JSON.parse(readFileSync(join(backendRoot(ownerId, "android"), "devices.json"), "utf8")).devices[0].recording).toBeNull();
            expect(readFileSync(localPath, "utf8")).toBe("recovered video");
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it.each([false, true])("refuses malformed expected recording identity before native effects when pending=%s", async pending => {
        const cwd = `/project/broker-recording-malformed-identity-${pending}`;
        const ownerId = deviceLabOwnerId(cwd), deviceId = "malformed-recording";
        const current = readDeviceRuntimeProcessIdentity(process.pid);
        if (!current) throw new Error("current process identity unavailable");
        const recording = {
            active: !pending, ...(pending ? { artifactCopyPending: true, stoppedAt: "2026-10-13T00:00:00.000Z" } : {}),
            provider: "adb-screenrecord", authority: "host-broker", processOwner: "host-broker",
            startedBy: "broker.device.recording.start", runtimeId: "malformed-runtime", pid: process.pid,
            processIdentity: { ...current, commandHash: "" }, remotePath: "/sdcard/protected.mp4",
            localPath: join(ownerRoot(ownerId), "protected.mp4"),
        };
        const root = writeBrokerDevices(ownerId, "android", [{ id: deviceId, status: "running", backend: "android-emulator", port: 5580, recording }]);
        const commandRunner = vi.fn(() => { throw new Error("malformed identity must authorize no native effect"); });
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, providerPaths: { adb: "/fake/adb" }, commandRunner });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST", headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool: "device_record_video_stop", backend: "android-emulator", deviceId } }),
            });
            expect(response.status).not.toBe(200);
            expect(await response.json()).toMatchObject({ ok: false });
            expect(commandRunner).not.toHaveBeenCalled();
            expect(killSpy.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([]);
            expect(JSON.parse(readFileSync(join(root, "devices.json"), "utf8")).devices[0].recording).toEqual(recording);
        } finally { killSpy.mockRestore(); await close(server); cleanupOwner(ownerId); }
    });

    it.each(["recording", "device-incarnation"] as const)("fences removal after a same-path %s replacement during copy", async replaced => {
        const cwd = `/project/broker-recording-copy-replacement-${replaced}`;
        const ownerId = deviceLabOwnerId(cwd), deviceId = "copy-replaced";
        const recording = {
            active: false, artifactCopyPending: true, stoppedAt: "2026-10-13T00:00:00.000Z", provider: "adb-screenrecord", authority: "host-broker",
            processOwner: "host-broker", startedBy: "broker.device.recording.start", runtimeId: "previous-runtime", pid: 24680,
            processIdentity: { pid: 24680, startToken: "fixture:stopped", commandHash: "a".repeat(64) },
            remotePath: "/sdcard/shared.mp4", localPath: join(ownerRoot(ownerId), "shared.mp4"),
        };
        const device = { id: deviceId, status: "running", backend: "android-emulator", port: 5580, incarnationId: "previous-device", recording };
        const successor = replaced === "recording"
            ? { ...device, recording: { ...recording, active: true, artifactCopyPending: false, runtimeId: "successor-runtime" } }
            : { ...device, incarnationId: "successor-device" };
        const root = writeBrokerDevices(ownerId, "android", [device]);
        let pulls = 0;
        const commandRunner = vi.fn((command) => {
            if (command.args?.includes("pull") && ++pulls === 1) writeFileSync(join(root, "devices.json"), JSON.stringify({ devices: [successor] }));
            return { ...command, status: 0, stdout: "", stderr: "" };
        });
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, providerPaths: { adb: "/fake/adb" }, commandRunner });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST", headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool: "device_record_video_stop", backend: "android-emulator", deviceId } }),
            });
            expect(response.status).not.toBe(200);
            expect(await response.json()).toMatchObject({ ok: false });
            expect(commandRunner.mock.calls.filter(([command]) => command.args?.includes("pull"))).toHaveLength(1);
            expect(commandRunner.mock.calls.some(([command]) => command.args?.includes("rm") || command.args?.includes("pkill"))).toBe(false);
            const latest = JSON.parse(readFileSync(join(root, "devices.json"), "utf8")).devices[0];
            expect(latest).toEqual(successor);
            if (replaced === "device-incarnation") {
                const retried = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                    method: "POST", headers: ownerRpcHeaders(ownerId),
                    body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool: "device_record_video_stop", backend: "android-emulator", deviceId } }),
                });
                expect(retried.status).toBe(200);
                expect(await retried.json()).toMatchObject({ ok: true, result: { stopped: true, device: { incarnationId: successor.incarnationId, recording: null } } });
                expect(pulls).toBe(2);
                expect(commandRunner.mock.calls.filter(([command]) => command.args?.includes("rm"))).toHaveLength(1);
                expect(commandRunner.mock.calls.some(([command]) => command.args?.includes("pkill"))).toBe(false);
            }
        } finally { await close(server); cleanupOwner(ownerId); }
    });

    it("retries failed native removal from its copied receipt without repeating artifact pull", async () => {
        const cwd = "/project/broker-recording-removal-retry", ownerId = deviceLabOwnerId(cwd), deviceId = "removal-retry";
        const recording = {
            active: false, artifactCopyPending: true, stoppedAt: "2026-10-13T00:00:00.000Z", provider: "adb-screenrecord", authority: "host-broker",
            processOwner: "host-broker", startedBy: "broker.device.recording.start", runtimeId: "removal-runtime", pid: 24680,
            processIdentity: { pid: 24680, startToken: "fixture:stopped", commandHash: "a".repeat(64) },
            remotePath: "/sdcard/retry.mp4", localPath: join(ownerRoot(ownerId), "retry.mp4"),
        };
        const root = writeBrokerDevices(ownerId, "android", [{ id: deviceId, status: "running", backend: "android-emulator", port: 5580, recording }]);
        let removals = 0;
        const commandRunner = vi.fn((command) => ({ ...command, status: command.args?.includes("rm") && ++removals === 1 ? 17 : 0, stdout: "", stderr: "" }));
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, providerPaths: { adb: "/fake/adb" }, commandRunner });
        const baseUrl = await listen(server);
        const invoke = () => fetch(ownerRpcEndpoint(baseUrl, ownerId), {
            method: "POST", headers: ownerRpcHeaders(ownerId),
            body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool: "device_record_video_stop", backend: "android-emulator", deviceId } }),
        });
        try {
            const failed = await invoke();
            expect(failed.status).not.toBe(200);
            expect(await failed.json()).toMatchObject({ ok: false });
            expect(JSON.parse(readFileSync(join(root, "devices.json"), "utf8")).devices[0].recording).toMatchObject({ active: false, artifactCopyPending: true, artifactCopied: true, runtimeId: recording.runtimeId });
            expect((await invoke()).status).toBe(200);
            expect(commandRunner.mock.calls.filter(([command]) => command.args?.includes("pull"))).toHaveLength(1);
            expect(removals).toBe(2);
            expect(JSON.parse(readFileSync(join(root, "devices.json"), "utf8")).devices[0].recording).toBeNull();
        } finally { await close(server); cleanupOwner(ownerId); }
    });

    it.each([false, true])("retains pending recording evidence through both native cleanup paths when copied=%s", async copied => {
        const cwd = `/project/broker-recording-pending-cleanup-${copied}`, ownerId = deviceLabOwnerId(cwd), deviceId = "pending-cleanup";
        const recording = {
            active: false, artifactCopyPending: true, stoppedAt: "2026-10-13T00:00:00.000Z", ...(copied ? { artifactCopied: true } : {}),
            provider: "adb-screenrecord", authority: "host-broker", processOwner: "host-broker",
            startedBy: "broker.device.recording.start", runtimeId: "pending-cleanup-runtime", pid: 24680,
            processIdentity: { pid: 24680, startToken: "fixture:stopped", commandHash: "a".repeat(64) },
            remotePath: "/sdcard/pending.mp4", localPath: join(ownerRoot(ownerId), "pending.mp4"),
        };
        const root = writeBrokerDevices(ownerId, "android", [{ id: deviceId, status: "stopped", backend: "android-emulator", port: 5580, avdName: `ccc-${ownerId}-pending`, recording }]);
        const commandRunner = vi.fn((command) => {
            const looking = command.provider === "process-inventory" || command.args?.join(" ") === "devices -l";
            if (!looking) throw new Error("pending recording cleanup must not change anything through a provider command");
            return { ...command, status: 0, stdout: command.provider === "adb" ? "List of devices attached\n" : "", stderr: "" };
        });
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, providerPaths: { adb: "/fake/adb" }, commandRunner });
        const baseUrl = await listen(server);
        const invoke = (method: string, params: Record<string, unknown>) => fetch(ownerRpcEndpoint(baseUrl, ownerId), {
            method: "POST", headers: ownerRpcHeaders(ownerId), body: JSON.stringify({ method, params }),
        });
        try {
            const auxiliary = await invoke("broker.command.invoke", { command: "device_stop", backend: "android-emulator", deviceId });
            expect(auxiliary.status).not.toBe(200);
            expect(await auxiliary.json()).toMatchObject({ ok: false, result: { auxiliaryCleanup: { recording: { cleared: false } } } });
            expect(JSON.parse(readFileSync(join(root, "devices.json"), "utf8")).devices[0].recording).toEqual(recording);
            const ownerCleanup = await invoke("broker.cleanup.owner", { backend: "android-emulator", stopDevices: false, detachPhysical: false });
            expect(ownerCleanup.status).toBe(200);
            expect(await ownerCleanup.json()).toMatchObject({ ok: false, result: {
                failed: 1, changedDevices: 0,
                results: [{ stateKey: "android", devices: [{ deviceId, recording: { cleared: false, signal: { attempted: false, ok: false, reason: "recording-artifact-copy-pending" } } }] }],
            } });
            expect(JSON.parse(readFileSync(join(root, "devices.json"), "utf8")).devices[0].recording).toEqual(recording);
            expect(killSpy.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([]);
        } finally { killSpy.mockRestore(); await close(server); cleanupOwner(ownerId); }
    });

    it.each([
        ["macos", { backend: "macos-vm", provider: "tart" }, { provider: "ssh-screencapture-video", remotePath: "/tmp/video.mov", pid: 24680 }],
        ["windows", { backend: "windows-sandbox", sandboxId: "12345678-1234-4234-9234-1234567890cc" }, { provider: "windows-helper-frame-archive", sessionId: "recording-1" }],
    ] as const)("leaves a %s machine on when a session ends while it records, and turns it off when the user forces it", async (stateKey, device, media) => {
        const cwd = `/project/broker-cleanup-recording-${stateKey}`, ownerId = deviceLabOwnerId(cwd), deviceId = "recording-machine";
        const recording = { active: true, runtimeId: "recording-runtime", localPath: "/project/video", ...media };
        const root = writeBrokerDevices(ownerId, stateKey, [{ id: deviceId, status: "running", ...device, ...(stateKey === "macos" ? { providerInstance: `ccc-${ownerId}-recording` } : {}), recording }]);
        const saved = () => JSON.parse(readFileSync(join(root, "devices.json"), "utf8")).devices[0];
        const commandRunner = vi.fn(command => ({ mode: command.mode, provider: command.provider, status: 0, stdout: "", stderr: "" }));
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, providerPaths: { tart: "/fake/tart", wsb: "wsb" }, commandRunner });
        const baseUrl = await listen(server);
        const invoke = async (method: string, params: Record<string, unknown>) => (await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
            method: "POST", headers: ownerRpcHeaders(ownerId), body: JSON.stringify({ method, params }),
        })).json();
        const stops = () => commandRunner.mock.calls.filter(([command]) => command.args?.includes("stop"));
        try {
            expect(await invoke("broker.cleanup.owner", { backend: device.backend })).toMatchObject({ ok: false, result: { failed: 1, changedDevices: 0,
                results: [{ stateKey, devices: [{ deviceId, recording: { cleared: false, signal: { reason: "recording-not-fetched" } } }] }] } });
            expect(stops()).toEqual([]);
            expect(saved()).toMatchObject({ status: "running", recording });
            const forced = await invoke("broker.command.invoke", { command: "device_stop", backend: device.backend, deviceId, force: true });
            expect(forced, JSON.stringify(forced)).toMatchObject({ ok: true });
            expect(stops()).toHaveLength(1);
            expect(saved()).toMatchObject({ status: "stopped", recording: null });
        } finally { await close(server); cleanupOwner(ownerId); }
    });

    it.each(["pending", "copied", "active"] as const)("retains the exact physical recording attachment through default owner cleanup of %s media and permits recovery", async phase => {
        const cwd = `/project/broker-recording-physical-cleanup-${phase}`, ownerId = deviceLabOwnerId(cwd), deviceId = "physical-pending-cleanup", serial = `USB-PENDING-CLEANUP-${phase}`;
        const processIdentity = readDeviceRuntimeProcessIdentity(process.pid);
        if (!processIdentity) throw new Error("current process identity unavailable");
        const recording = {
            active: phase === "active", ...(phase === "active" ? {} : { artifactCopyPending: true, stoppedAt: "2026-10-13T00:00:00.000Z" }),
            ...(phase === "copied" ? { artifactCopied: true } : {}), provider: "adb-screenrecord", authority: "host-broker",
            processOwner: "host-broker", startedBy: "broker.device.recording.start", runtimeId: "physical-cleanup-runtime", pid: process.pid, processIdentity,
            remotePath: "/sdcard/physical-pending.mp4", localPath: join(ownerRoot(ownerId), "physical-pending.mp4"),
        };
        const device = { id: deviceId, status: "attached", backend: "android-device", physical: true, serial, leaseClaimId: "pending-claim", leaseClaimNonce: "pending-nonce", recording };
        const root = writeBrokerDevices(ownerId, "android-device", [device]);
        if (phase === "copied") writeFileSync(recording.localPath, "verified copied video");
        const leaseDir = join(process.env.HOME!, ".ccc/devices/physical-leases/android-device/locks");
        mkdirSync(leaseDir, { recursive: true });
        const leaseFile = join(leaseDir, `${encodeURIComponent(serial)}.json`);
        const lease = { backend: "android-device", hardwareId: serial, ownerId, deviceId, claimId: device.leaseClaimId, claimNonce: device.leaseClaimNonce, expiresAt: new Date(Date.now() + 60_000).toISOString() };
        const leaseBytes = JSON.stringify(lease);
        writeFileSync(leaseFile, leaseBytes);
        const commandRunner = vi.fn((command) => {
            if (command.args?.includes("pull")) writeFileSync(command.args.at(-1), "verified copied video");
            return { ...command, status: 0, stdout: "", stderr: "" };
        });
        let server: ReturnType<typeof createDeviceBrokerServer> | undefined;
        try {
            server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, providerPaths: { adb: "/fake/adb" }, commandRunner });
            const baseUrl = await listen(server);
            const invoke = (method: string, params: Record<string, unknown>) => fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST", headers: ownerRpcHeaders(ownerId), body: JSON.stringify({ method, params }),
            });
            const cleanup = await invoke("broker.cleanup.owner", { backend: "android-device" });
            expect(cleanup.status).toBe(200);
            expect(await cleanup.json()).toMatchObject({ ok: false, result: {
                detachPhysical: true, failed: 1, changedDevices: 0,
                results: [{ stateKey: "android-device", devices: [{ deviceId, recording: { cleared: false } }] }],
            } });
            expect(readFileSync(leaseFile, "utf8")).toBe(leaseBytes);
            expect(JSON.parse(readFileSync(join(root, "devices.json"), "utf8")).devices[0]).toEqual(device);
            expect(commandRunner).not.toHaveBeenCalled();
            const recovered = await invoke("broker.device.tool.invoke", { tool: "device_record_video_stop", backend: "android-device", deviceId });
            expect(recovered.status, await recovered.clone().text()).toBe(200);
            expect(await recovered.json()).toMatchObject({ ok: true, result: { stopped: true, device: { status: "attached", recording: null } } });
            expect(commandRunner.mock.calls.filter(([command]) => command.args?.includes("pull"))).toHaveLength(phase === "copied" ? 0 : 1);
            expect(commandRunner.mock.calls.filter(([command]) => command.args?.includes("rm"))).toHaveLength(1);
            expect(commandRunner.mock.calls.filter(([command]) => command.args?.includes("pkill"))).toHaveLength(phase === "active" ? 1 : 0);
            expect(JSON.parse(readFileSync(leaseFile, "utf8"))).toMatchObject({ ownerId, deviceId, claimId: lease.claimId, claimNonce: lease.claimNonce });
            expect(readFileSync(recording.localPath, "utf8")).toBe("verified copied video");
        } finally { if (server) await close(server); cleanupOwner(ownerId); }
    });

    it.each(["before-stop", "during-exit", "after-copy"] as const)("rechecks a physical recording lease %s", async stage => {
        const cwd = `/project/broker-recording-physical-fence-${stage}`, ownerId = deviceLabOwnerId(cwd), deviceId = "physical-recording", serial = `USB-RECORDING-${stage}`;
        const leaseDir = join(process.env.HOME!, ".ccc/devices/physical-leases/android-device/locks");
        const leaseFile = join(leaseDir, `${encodeURIComponent(serial)}.json`), mutationLock = join(leaseDir, `${encodeURIComponent(serial)}.mutation.lock`);
        const lease = { backend: "android-device", hardwareId: serial, ownerId, deviceId, claimId: "recording-claim", claimNonce: "recording-nonce", expiresAt: new Date(Date.now() + 60_000).toISOString() };
        const successorLease = { ...lease, ownerId: "foreign-owner", claimNonce: "foreign-nonce" };
        const binDir = join(fixtureHome!, `recording-bin-${stage}`);
        const fakeAdb = join(binDir, process.platform === "win32" ? "adb.cmd" : "adb"), logPath = join(fixtureHome!, `recording-adb-${stage}.jsonl`);
        const adbProgram = process.platform === "win32" ? join(binDir, "adb.cjs") : fakeAdb;
        const ready = join(fixtureHome!, `recording-ready-${stage}`), stopFile = join(fixtureHome!, `recording-stop-${stage}`);
        const originalKill = process.kill.bind(process);
        let restoreKill: (() => void) | undefined;
        let recorder: ReturnType<typeof spawn> | undefined, server: ReturnType<typeof createDeviceBrokerServer> | undefined;
        let recorderClosed = false, replacement: Promise<void> | undefined;
        try {
            mkdirSync(leaseDir, { recursive: true });
            writeFileSync(leaseFile, JSON.stringify(lease));
            mkdirSync(binDir);
            writeFileSync(adbProgram, [
                "#!/usr/bin/env node", "const fs = require('node:fs'); const args = process.argv.slice(2);",
                `if (args[0] !== '-s' || args[1] !== ${JSON.stringify(serial)}) throw new Error('unexpected physical recording target');`,
                `fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(args) + '\\n');`,
                `if (args[2] === 'pull') { fs.writeFileSync(args[4], 'video'); ${stage === "after-copy" ? `fs.writeFileSync(${JSON.stringify(leaseFile)}, ${JSON.stringify(JSON.stringify(successorLease))});` : ""} }`,
                "",
            ].join("\n"));
            if (process.platform === "win32") {
                // Exercise the production .cmd provider launcher with the real Node executable. Windows reads the file in the
                // letters of the computer's language, so it doesn't name the folder.
                writeFileSync(fakeAdb, `@echo off\r\n"${process.execPath}" "%~dp0adb.cjs" %*\r\nexit /b %errorlevel%\r\n`);
            } else chmodSync(fakeAdb, 0o755);
            recorder = spawn(process.execPath, ["-e", `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(ready)},'ready');setInterval(()=>{if(fs.existsSync(${JSON.stringify(stopFile)}))process.exit(0);},25);`], { detached: process.platform !== "win32", windowsHide: true, stdio: "ignore" });
            const ownedRecorder = recorder;
            ownedRecorder.once("error", () => undefined);
            ownedRecorder.once("close", () => { recorderClosed = true; });
            ownedRecorder.unref();
            await vi.waitFor(() => expect(existsSync(ready)).toBe(true));
            const processIdentity = readDeviceRuntimeProcessIdentity(ownedRecorder.pid);
            if (!processIdentity) throw new Error("recorder process identity unavailable");
            const recording = {
                active: true, provider: "adb-screenrecord", authority: "host-broker", processOwner: "host-broker",
                startedBy: "broker.device.recording.start", runtimeId: "physical-recording-runtime", pid: ownedRecorder.pid, processIdentity,
                remotePath: "/sdcard/physical.mp4", localPath: join(ownerRoot(ownerId), "physical.mp4"),
            };
            const root = writeBrokerDevices(ownerId, "android-device", [{ id: deviceId, status: "attached", backend: "android-device", physical: true, serial, leaseClaimId: lease.claimId, leaseClaimNonce: lease.claimNonce, recording }]);
            let signalled = false, replacedWhileAlive = false;
            const outside = AsyncLocalStorage.snapshot();
            const killSpy = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
                if (Math.abs(pid) === ownedRecorder.pid && signal === "SIGINT") {
                    signalled = true;
                    if (stage === "before-stop") writeFileSync(leaseFile, JSON.stringify(successorLease));
                    // Dispatch only this fixture recorder's admitted stop through a portable control file.
                    if (stage !== "during-exit") writeFileSync(stopFile, "stop");
                    return true;
                }
                if (Math.abs(pid) === ownedRecorder.pid && stage === "during-exit" && signalled && signal === 0 && !replacement) {
                    // For another program. The look during which this runs may itself hold the lock.
                    replacement = outside(withSharedMutationLockAsync, mutationLock, () => {
                        replacedWhileAlive = readDeviceRuntimeProcessIdentity(ownedRecorder.pid) !== null;
                        writeFileSync(leaseFile, JSON.stringify(successorLease));
                        writeFileSync(stopFile, "stop");
                    }, { waitMs: 15_000, staleMs: 60_000 });
                }
                return originalKill(pid, signal);
            });
            restoreKill = () => killSpy.mockRestore();
            server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, providerPaths: { adb: fakeAdb } });
            const baseUrl = await listen(server);
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST", headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool: "device_record_video_stop", backend: "android-device", deviceId } }),
            });
            expect(response.status).not.toBe(200);
            const responseBody = await response.json();
            expect(responseBody).toMatchObject({ ok: false });
            if (replacement) await replacement;
            if (stage === "during-exit") expect(replacedWhileAlive).toBe(true);
            const operations: string[][] = existsSync(logPath) ? readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
            expect(operations.some(args => args.includes("rm"))).toBe(false);
            if (stage !== "after-copy") expect(operations.some(args => args.includes("pull"))).toBe(false);
            if (stage === "before-stop") expect(operations.some(args => args.includes("pkill"))).toBe(false);
            if (stage === "after-copy") expect(operations.filter(args => args.includes("pull")), JSON.stringify({ response: responseBody, operations })).toHaveLength(1);
            expect(JSON.parse(readFileSync(leaseFile, "utf8"))).toEqual(successorLease);
            expect(JSON.parse(readFileSync(join(root, "devices.json"), "utf8")).devices[0].recording).not.toBeNull();
        } finally {
            restoreKill?.();
            try {
                if (recorder && !recorderClosed) {
                    const ownedRecorder = recorder;
                    ownedRecorder.ref();
                    const exited = new Promise<void>(resolve => ownedRecorder.once("close", () => resolve()));
                    ownedRecorder.kill("SIGKILL");
                    await exited;
                }
            } finally {
                try {
                    if (replacement) await replacement;
                } finally {
                    try {
                        if (server) await close(server);
                    } finally {
                        cleanupOwner(ownerId);
                    }
                }
            }
        }
    });

    it("records Windows helper archives through the authenticated default backend child", { timeout: process.platform === "win32" ? 120000 : 30000 }, async () => {
        const project = join(fixtureHome!, "windows-recording-project");
        mkdirSync(project);
        const privateBin = join(fixtureHome!, "windows-recording-bin"), originalPath = process.env.PATH;
        mkdirSync(privateBin);
        const ownerId = deviceLabOwnerId(project), deviceId = "windows-broker-recording";
        const sibling = { id: "windows-other-recording", backend: "windows-sandbox", status: "stopped", recording: { active: false, sessionId: "unrelated-session" } };
        const root = writeBrokerDevices(ownerId, "windows", [
            { id: deviceId, backend: "windows-sandbox", status: "running", sandboxId: "33333333-3333-4333-8333-333333333333" }, sibling,
        ]);
        const scratch = join(root, deviceId), inbox = join(scratch, "inbox"), outbox = join(scratch, "outbox"), downloads = join(scratch, "downloads");
        for (const directory of [inbox, outbox, downloads]) mkdirSync(directory, { recursive: true });
        writeFileSync(join(downloads, "ccc-guest-helper.ready.txt"), "ready");
        writeFileSync(join(downloads, "holiday.zip"), "of the user");
        const destination = join(project, "recording.zip"), archiveBytes = "owned Windows recording archive bytes\n";
        writeFileSync(destination, "previous destination");
        let sessionId: string | undefined, archive: string | undefined, responderFailure: unknown;
        const responder = setInterval(() => {
            try {
                for (const name of readdirSync(inbox).filter(name => name.endsWith(".json"))) {
                    const requestPath = join(inbox, name);
                    const payload = JSON.parse(readFileSync(requestPath, "utf8")) as { id: string; type: string; sessionId: string; timeLimitSec?: number };
                    expect(name).toBe(`${payload.id}.json`);
                    if (payload.type === "record_start") {
                        expect(sessionId).toBeUndefined();
                        expect(payload.sessionId).toMatch(/^recording-[0-9a-f-]+$/);
                        expect(payload.timeLimitSec).toBe(4);
                        sessionId = payload.sessionId;
                    } else expect(payload.sessionId).toBe(sessionId);
                    let recording: Record<string, unknown>;
                    if (payload.type === "record_start" || payload.type === "record_status") {
                        recording = { sessionId, active: true, state: "Running", frameDir: `C:\\ccc\\scratch\\downloads\\${sessionId}-frames`, provider: "windows-helper-frame-archive" };
                    } else if (payload.type === "record_stop") {
                        archive = join(downloads, `${sessionId}.zip`);
                        writeFileSync(archive, archiveBytes);
                        recording = { sessionId, active: false, archivePath: `C:\\ccc\\scratch\\downloads\\${sessionId}.zip`, provider: "windows-helper-frame-archive" };
                    } else throw new Error(`Unexpected recording helper request: ${payload.type}`);
                    writeFileSync(join(outbox, name), JSON.stringify({ id: payload.id, type: payload.type, ok: true, recording }));
                    rmSync(requestPath);
                }
            } catch (error) { responderFailure = error; clearInterval(responder); }
        }, 10);
        let server: ReturnType<typeof createRawDeviceBrokerServer> | undefined;
        try {
            process.env.PATH = privateBin;
            server = createRawDeviceBrokerServer({ cwd: project, host: "127.0.0.1", port: 0 });
            const endpoint = ownerRpcEndpoint(await listen(server), ownerId), headers = ownerRpcHeaders(ownerId);
            const invoke = async (tool: string, args: Record<string, unknown> = {}) => {
                const response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool, backend: "windows-sandbox", deviceId, helperTimeoutMs: 5000, ...args } }) });
                expect(responderFailure).toBeUndefined();
                expect(response.status).toBe(200);
                const body = await response.json() as { ok: boolean; result: { deviceId: string; backend: string; provider: string; mcpResult: { isError?: boolean; content: Array<{ text: string }> } } };
                expect(body).toMatchObject({ ok: true, result: { deviceId, backend: "windows-sandbox", provider: "device-lab-backend-child" } });
                expect(body.result.mcpResult.isError, JSON.stringify(body.result.mcpResult)).not.toBe(true);
                return JSON.parse(body.result.mcpResult.content[0].text);
            };
            const started = await invoke("device_record_video_start", { localPath: destination, timeLimitSec: 4 });
            expect(started.recording).toMatchObject({ active: true, sessionId, runtimeId: expect.any(String), provider: "windows-helper-frame-archive", localPath: destination });
            expect((await invoke("device_record_video_status")).recording).toMatchObject({ active: true, runtimeId: started.recording.runtimeId, sessionId });
            const stopped = await invoke("device_record_video_stop");
            expect(stopped).toMatchObject({ deviceId, stopped: true, recording: { active: false, sessionId, localPath: destination }, device: { id: deviceId, recording: null } });
            expect(readFileSync(destination, "utf8")).toBe(archiveBytes);
            if (!archive) throw new Error("Selected helper recording archive was not published");
            // The hand-over file goes once it was copied. A file of the user beside it stays.
            expect(readdirSync(downloads).sort()).toEqual(["ccc-guest-helper.ready.txt", "holiday.zip"]);
            expect(readdirSync(project)).toEqual(["recording.zip"]);
            const records = JSON.parse(readFileSync(join(root, "devices.json"), "utf8")).devices;
            expect(records.find((record: { id: string }) => record.id === deviceId)).toMatchObject({ status: "running", recording: null });
            expect(records.find((record: { id: string }) => record.id === sibling.id)).toEqual(sibling);
        } finally {
            try { if (server) await close(server); }
            finally {
                clearInterval(responder);
                if (originalPath === undefined) delete process.env.PATH;
                else process.env.PATH = originalPath;
            }
        }
    });

    it("records and finalizes macOS video through the authenticated default backend child", { timeout: process.platform === "win32" ? 120000 : 45000 }, async () => {
        const project = join(fixtureHome!, "macos-recording-project"), binDir = join(fixtureHome!, "macos-recording-bin"), stageParent = join(fixtureHome!, "macos-recording-stages");
        for (const directory of [project, binDir, stageParent]) mkdirSync(directory);
        const ownerId = deviceLabOwnerId(project), deviceId = "macos-broker-recording";
        const sshTarget = "fixture@192.0.2.45", remotePath = "/tmp/owned-broker-recording.mov";
        const guestArtifact = join(fixtureHome!, "macos-guest-recording.mov"), logPath = join(fixtureHome!, "macos-recording-sdk.jsonl");
        const videoBytes = "owned macOS video artifact bytes\n", destination = join(project, "recording.mov");
        const sibling = { id: "macos-other-recording", backend: "macos-vm", status: "stopped", recording: { active: false, runtimeId: "unrelated-runtime" } };
        const root = writeBrokerDevices(ownerId, "macos", [
            { id: deviceId, backend: "macos-vm", status: "running", provider: "tart", providerInstance: `ccc-${ownerId}-recording`, ssh: { host: "192.0.2.45", user: "fixture" } }, sibling,
        ]);
        writeFileSync(destination, "previous destination");
        writeFileSync(logPath, "");
        const sshOptions = macosSshOptions(ownerId, deviceId);
        const startCommand = `rm -f '${remotePath}'; (screencapture -v '${remotePath}' &); wait`;
        const stopCommand = `pkill -INT -f 'screencapture.*${remotePath}' || true`, removeCommand = `rm -f '${remotePath}'`;
        const askCommand = `pgrep -f '[s]creencapture.*${remotePath.replace(".", "\\.")}' >/dev/null; echo "recorder $?"`;
        const ssh = join(binDir, "ssh"), scp = join(binDir, "scp");
        writeFileSync(ssh, `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2);
if (JSON.stringify(args.slice(0,16)) !== ${JSON.stringify(JSON.stringify([...sshOptions, sshTarget]))} || args.length !== 17) throw new Error('Unexpected recording SSH target');
const command = args[16];
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({tool:'ssh',args,pid:process.pid}) + '\\n');
if (command === ${JSON.stringify(startCommand)}) {
    fs.writeFileSync(${JSON.stringify(guestArtifact)}, ${JSON.stringify(videoBytes)});
    const timer = setTimeout(() => process.exit(0), 30000);
    process.on('SIGINT', () => { clearTimeout(timer); process.exit(0); });
    process.on('SIGTERM', () => { clearTimeout(timer); process.exit(0); });
} else if (command === ${JSON.stringify(removeCommand)}) fs.rmSync(${JSON.stringify(guestArtifact)}, {force:true});
else if (command === ${JSON.stringify(askCommand)}) console.log('recorder 1');
else if (command !== ${JSON.stringify(stopCommand)}) throw new Error('Unexpected recording SSH operation');
`);
        writeFileSync(scp, `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path'), args = process.argv.slice(2);
if (args.length !== 17 || JSON.stringify(args.slice(0,15)) !== ${JSON.stringify(JSON.stringify(sshOptions))} || args[15] !== ${JSON.stringify(`${sshTarget}:${remotePath}`)}) throw new Error('Unexpected recording SCP target');
const stage = args[16];
if (path.dirname(path.dirname(stage)) !== ${JSON.stringify(stageParent)} || path.basename(stage) !== 'payload') throw new Error('Unexpected recording output stage');
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({tool:'scp',args,stage}) + '\\n');
fs.copyFileSync(${JSON.stringify(guestArtifact)}, stage);
`);
        writeFakeTartAddress(binDir, "192.0.2.45");
        writeFileSync(join(binDir, "ps"), macProcessListFixture);
        chmodSync(ssh, 0o755); chmodSync(scp, 0o755);
        const preload = join(fixtureHome!, "macos-recording-routing.cjs");
        writeFileSync(preload, nodeProviderFixturePreloadSource(binDir) + "Object.defineProperty(process, 'platform', {value:'darwin'});\n");
        const environmentKeys = ["PATH", "NODE_OPTIONS", "TMPDIR", "TMP", "TEMP"] as const;
        const originalEnvironment = environmentKeys.map(key => process.env[key]);
        let restoreRouting: (() => void) | undefined, server: ReturnType<typeof createRawDeviceBrokerServer> | undefined;
        let recorder: { runtimeId: string; pid: number; processIdentity: NonNullable<ReturnType<typeof readDeviceRuntimeProcessIdentity>> } | undefined;
        try {
            process.env.PATH = binDir;
            process.env.NODE_OPTIONS = `${originalEnvironment[1] || ""} --require=${JSON.stringify(preload)}`.trim();
            process.env.TMPDIR = process.env.TMP = process.env.TEMP = stageParent;
            restoreRouting = installNodeProviderFixtureRouting(binDir);
            server = createRawDeviceBrokerServer({ cwd: project, host: "127.0.0.1", port: 0 });
            const endpoint = ownerRpcEndpoint(await listen(server), ownerId), headers = ownerRpcHeaders(ownerId);
            const invoke = async (tool: string, args: Record<string, unknown> = {}) => {
                const response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool, backend: "macos-vm", deviceId, ...args } }) });
                expect(response.status).toBe(200);
                const body = await response.json() as { ok: boolean; result: { deviceId: string; backend: string; provider: string; mcpResult: { isError?: boolean; content: Array<{ text: string }> } } };
                expect(body).toMatchObject({ ok: true, result: { deviceId, backend: "macos-vm", provider: "device-lab-backend-child" } });
                expect(body.result.mcpResult.isError, JSON.stringify(body.result.mcpResult)).not.toBe(true);
                return JSON.parse(body.result.mcpResult.content[0].text);
            };
            const started = await invoke("device_record_video_start", { remotePath, localPath: destination });
            recorder = started.recording;
            expect(started.recording).toMatchObject({ active: true, provider: "ssh-screencapture-video", runtimeId: expect.any(String), remotePath, localPath: destination });
            expect(Number.isSafeInteger(recorder?.pid)).toBe(true);
            expect(recorder!.processIdentity).toEqual(readDeviceRuntimeProcessIdentity(recorder!.pid, { platform: "darwin" }));
            await expect.poll(() => existsSync(guestArtifact)).toBe(true);
            expect(readFileSync(guestArtifact, "utf8")).toBe(videoBytes);
            expect((await invoke("device_record_video_status")).recording).toMatchObject({ active: true, runtimeId: started.recording.runtimeId, pid: recorder!.pid });
            const stopped = await invoke("device_record_video_stop");
            expect(stopped).toMatchObject({ deviceId, stopped: true, provider: "ssh-screencapture-video", recording: { active: false, remotePath, localPath: destination }, device: { id: deviceId, recording: null } });
            expect(readFileSync(destination, "utf8")).toBe(videoBytes);
            await expect.poll(() => readDeviceRuntimeProcessIdentity(recorder!.pid)).toBeNull();
            expect(existsSync(guestArtifact)).toBe(false);
            const calls = readFileSync(logPath, "utf8").trim().split("\n").map(line => JSON.parse(line) as { tool: string; args: string[]; pid?: number; stage?: string });
            expect(calls).toEqual(expect.arrayContaining([
                expect.objectContaining({ tool: "ssh", args: [...sshOptions, sshTarget, startCommand], pid: recorder!.pid }),
                expect.objectContaining({ tool: "ssh", args: [...sshOptions, sshTarget, removeCommand] }),
            ]));
            const copied = calls.find(call => call.tool === "scp");
            if (!copied?.stage) throw new Error("SCP did not observe the allocated recording stage");
            expect(existsSync(dirname(copied.stage))).toBe(false);
            expect(readdirSync(stageParent)).toEqual([]);
            const records = JSON.parse(readFileSync(join(root, "devices.json"), "utf8")).devices;
            expect(records.find((record: { id: string }) => record.id === deviceId)).toMatchObject({ status: "running", recording: null });
            expect(records.find((record: { id: string }) => record.id === sibling.id)).toEqual(sibling);
        } finally {
            try {
                if (recorder && readDeviceRuntimeProcessIdentity(recorder.pid)) {
                    signalDeviceRuntimeProcess(recorder, "SIGKILL");
                    await expect.poll(() => readDeviceRuntimeProcessIdentity(recorder!.pid)).toBeNull();
                } else if (!recorder && existsSync(logPath)) {
                    // A failed start may not publish metadata. The allocated SDK child
                    // expires itself; wait for it without signaling an unadmitted PID.
                    const allocation = readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean)
                        .map(line => JSON.parse(line) as { tool: string; args: string[]; pid: number })
                        .find(call => call.tool === "ssh" && call.args[16] === startCommand);
                    if (allocation) await expect.poll(() => readDeviceRuntimeProcessIdentity(allocation.pid)).toBeNull();
                }
            } finally {
                try { if (server) await close(server); }
                finally {
                    restoreRouting?.();
                    environmentKeys.forEach((key, index) => {
                        if (originalEnvironment[index] === undefined) delete process.env[key];
                        else process.env[key] = originalEnvironment[index];
                    });
                }
            }
        }
    });

    it("routes guest-helper recording providers through the backend tool runner", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-recording-helper-test");
        const deviceToolRunner = vi.fn(async (_ownerId, parsed, match) => {
            const key = createHash("sha256").update(String(parsed.deviceId)).digest("hex").slice(0, 32);
            const lockFile = join(backendRoot(ownerId, "windows"), "operations", `${key}.lock`);
            return withSharedMutationLockAsync(lockFile, async () => ({
                status: 200,
                payload: {
                    ok: true,
                    result: {
                        ownerId,
                        tool: parsed.tool,
                        backend: match.backend,
                        deviceId: parsed.deviceId,
                    },
                },
            }), { waitMs: 100, staleMs: 1000 });
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-recording-helper-test",
            host: "127.0.0.1",
            port: 0,
            deviceToolRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            writeBrokerDevices(ownerId, "windows", [{
                id: "win-record",
                status: "running",
                backend: "windows-sandbox",
            }]);
            for (const tool of ["device_record_video_start", "device_record_video_status", "device_record_video_stop"]) {
                const response = await fetch(endpoint, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({
                        method: "broker.device.tool.invoke",
                        params: { tool, backend: "windows-sandbox", deviceId: "win-record" },
                    }),
                });
                expect(response.status).toBe(200);
                expect(await response.json()).toEqual(expect.objectContaining({
                    ok: true,
                    result: expect.objectContaining({ tool, backend: "windows-sandbox", deviceId: "win-record" }),
                }));
            }
            expect(deviceToolRunner).toHaveBeenCalledTimes(3);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("rolls back a newly launched recording instead of overwriting a concurrent successor", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-recording-start-generation-race-test");
        const successor = {
            active: true,
            authority: "host-broker",
            processOwner: "host-broker",
            startedBy: "broker.device.recording.start",
            runtimeId: "successor-recording-generation",
            provider: "adb-screenrecord",
            pid: 31001,
            remotePath: "/sdcard/successor.mp4",
            startedAt: "2026-07-14T00:00:00.000Z",
        };
        let root = "";
        const commandRunner = vi.fn((command) => {
            writeFileSync(join(root, "devices.json"), JSON.stringify({
                devices: [{ id: "pixel-record-raced", status: "running", backend: "android-emulator", port: 5586, recording: successor }],
            }));
            return { mode: command.mode, provider: command.provider, executable: command.executable, args: command.args, status: 0, pid: 31002, stdout: "", stderr: "" };
        });
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-recording-start-generation-race-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        root = writeBrokerDevices(ownerId, "android", [{ id: "pixel-record-raced", status: "running", backend: "android-emulator", port: 5586 }]);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_start", backend: "android-emulator", deviceId: "pixel-record-raced" },
                }),
            });
            expect(response.status).toBe(409);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "recording-runtime-state-conflict",
                currentRecording: expect.objectContaining({ runtimeId: successor.runtimeId, pid: 31001 }),
                rollback: expect.objectContaining({ attempted: false, ok: true, simulated: true }),
            }));
            expect(killSpy.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([]);
            expect(JSON.parse(readFileSync(join(root, "devices.json"), "utf8")).devices[0].recording).toEqual(successor);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("preserves a concurrent recording successor while the previous recording stops", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-recording-stop-generation-race-test");
        const processIdentity = readDeviceRuntimeProcessIdentity(process.pid);
        if (!processIdentity) throw new Error("current process identity unavailable");
        const previous = {
            active: true,
            authority: "host-broker",
            processOwner: "host-broker",
            startedBy: "broker.device.recording.start",
            runtimeId: "previous-recording-generation",
            provider: "adb-screenrecord",
            pid: process.pid,
            processIdentity,
            remotePath: "/sdcard/previous.mp4",
            startedAt: "2026-07-14T00:00:00.000Z",
        };
        const successor = { ...previous, runtimeId: "successor-recording-generation", pid: 32002 };
        let root = "";
        const commandRunner = vi.fn((command) => {
            if (command.args?.includes("pkill")) {
                writeFileSync(join(root, "devices.json"), JSON.stringify({
                    devices: [{ id: "pixel-record-raced", status: "running", backend: "android-emulator", port: 5588, recording: successor }],
                }));
            }
            return { mode: command.mode, provider: command.provider, executable: command.executable, args: command.args, status: 0, stdout: "", stderr: "" };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-recording-stop-generation-race-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        root = writeBrokerDevices(ownerId, "android", [{ id: "pixel-record-raced", status: "running", backend: "android-emulator", port: 5588, recording: previous }]);
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_stop", backend: "android-emulator", deviceId: "pixel-record-raced" },
                }),
            });
            expect(response.status).toBe(409);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "recording-runtime-state-conflict",
                currentRecording: expect.objectContaining({ runtimeId: successor.runtimeId, pid: 32002 }),
            }));
            expect(killSpy.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([]);
            expect(commandRunner.mock.calls.some(([command]) => command.args?.includes("pull") || command.args?.includes("rm"))).toBe(false);
            expect(JSON.parse(readFileSync(join(root, "devices.json"), "utf8")).devices[0].recording).toEqual(successor);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("reports Android physical device broker recording provider consistently", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-recording-provider-test");
        const server = createDeviceBrokerServer({ cwd: "/project/broker-recording-provider-test", host: "127.0.0.1", port: 0 });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            writeBrokerDevices(ownerId, "android-device", [{
                id: "android-real-record",
                status: "attached",
                backend: "android-device",
                serial: "real-serial",
            }]);
            const status = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_status", backend: "android-device", deviceId: "android-real-record" },
                }),
            });
            expect(status.status).toBe(200);
            expect(await status.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    backend: "android-device",
                    stateKey: "android-device",
                    provider: "adb-screenrecord",
                    supported: true,
                }),
            }));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("clears broker recording status when its pid has been reused", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-recording-reused-pid-test");
        const server = createDeviceBrokerServer({ cwd: "/project/broker-recording-reused-pid-test", host: "127.0.0.1", port: 0 });
        const baseUrl = await listen(server);
        try {
            const current = readDeviceRuntimeProcessIdentity(process.pid);
            if (!current) throw new Error("current process identity unavailable");
            writeBrokerDevices(ownerId, "android", [{
                id: "android-reused-recording-pid",
                status: "running",
                backend: "android-emulator",
                port: 5584,
                recording: {
                    active: true,
                    authority: "host-broker",
                    processOwner: "host-broker",
                    startedBy: "broker.device.recording.start",
                    runtimeId: "stale-runtime",
                    pid: process.pid,
                    processIdentity: { ...current, startToken: `${current.startToken}-stale` },
                },
            }]);
            const status = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_status", backend: "android-emulator", deviceId: "android-reused-recording-pid" },
                }),
            });
            expect(status.status).toBe(200);
            expect(await status.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({ recording: null }),
            }));
            expect(JSON.parse(readFileSync(join(backendRoot(ownerId, "android"), "devices.json"), "utf8")).devices[0].recording).toBeNull();
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("recovers broker recording media after verified PID reuse without signalling the successor", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-recording-reused-pid-stop-test");
        const localPath = join(ownerRoot(ownerId), "reused-pid.mp4");
        const current = readDeviceRuntimeProcessIdentity(process.pid);
        if (!current) throw new Error("current process identity unavailable");
        const recording = {
            active: true,
            authority: "host-broker",
            processOwner: "host-broker",
            startedBy: "broker.device.recording.start",
            runtimeId: "stale-stop-runtime",
            provider: "adb-screenrecord",
            remotePath: "/sdcard/reused-pid.mp4",
            localPath,
            pid: process.pid,
            processIdentity: { ...current, startToken: `${current.startToken}-stale` },
        };
        writeBrokerDevices(ownerId, "android", [{
            id: "android-reused-recording-stop",
            status: "running",
            backend: "android-emulator",
            port: 5584,
            recording,
        }]);
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
        const commandRunner = vi.fn((command) => {
            if (command.args?.includes("pull")) writeFileSync(command.args.at(-1), "previous generation video");
            return { ...command, status: 0, stdout: "", stderr: "" };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-recording-reused-pid-stop-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_stop", backend: "android-emulator", deviceId: "android-reused-recording-stop" },
                }),
            });
            expect(response.status).toBe(200);
            expect(await response.json()).toMatchObject({ ok: true, result: { stopped: true, recording: { active: false, runtimeId: recording.runtimeId }, device: { recording: null } } });
            expect(killSpy.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([]);
            expect(commandRunner.mock.calls.some(([command]) => command.args?.includes("pkill"))).toBe(false);
            expect(commandRunner.mock.calls.filter(([command]) => command.args?.includes("pull"))).toHaveLength(1);
            expect(readFileSync(localPath, "utf8")).toBe("previous generation video");
            expect(JSON.parse(readFileSync(join(backendRoot(ownerId, "android"), "devices.json"), "utf8")).devices[0].recording).toBeNull();
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("does not persist broker recording state when the detached provider exits before ready", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-recording-early-exit-test");
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-recording-early-exit-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: process.execPath },
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            writeBrokerDevices(ownerId, "android", [{
                id: "pixel-early-exit",
                status: "running",
                backend: "android-emulator",
                port: 5582,
            }]);
            const start = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_start", backend: "android-emulator", deviceId: "pixel-early-exit" },
                }),
            });
            expect(start.status).toBe(502);
            expect(await start.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "recording-start-failed",
                execution: expect.objectContaining({
                    provider: "adb",
                    error: expect.stringContaining("exited before it was ready"),
                }),
            }));
            expect(JSON.parse(readFileSync(join(backendRoot(ownerId, "android"), "devices.json"), "utf8")).devices[0].recording).toBeUndefined();
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    // This real-runner fixture requires POSIX shell traps and process-group signals.
    it.skipIf(process.platform === "win32")("persists process identity for a default-runner broker recording", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-recording-process-identity-test");
        const fakeAdb = join(process.env.HOME || tmpdir(), "fake-adb-recording");
        writeFileSync(fakeAdb, "#!/bin/sh\ntrap 'exit 0' INT TERM\nwhile :; do sleep 1; done\n");
        chmodSync(fakeAdb, 0o755);
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-recording-process-identity-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: fakeAdb },
        });
        const baseUrl = await listen(server);
        let recorderPid: number | null = null;
        try {
            writeBrokerDevices(ownerId, "android", [{
                id: "pixel-process-identity",
                status: "running",
                backend: "android-emulator",
                port: 5582,
            }]);
            const start = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_start", backend: "android-emulator", deviceId: "pixel-process-identity" },
                }),
            });
            expect(start.status).toBe(200);
            const body = await start.json() as { result: { recording: { pid: number; runtimeId: string; processIdentity: { pid: number; startToken: string; commandHash: string } } } };
            recorderPid = body.result.recording.pid;
            expect(body.result.recording).toEqual(expect.objectContaining({
                runtimeId: expect.any(String),
                processIdentity: expect.objectContaining({
                    pid: recorderPid,
                    startToken: expect.any(String),
                    commandHash: expect.stringMatching(/^[a-f0-9]{64}$/),
                }),
            }));
            expect(body.result.recording.processIdentity).not.toHaveProperty("commandLine");
        } finally {
            if (recorderPid) {
                try { process.kill(recorderPid, "SIGTERM"); } catch { /* already gone */ }
            }
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it.skipIf(process.platform === "win32").each(["the same", "a later"])("knows a recorder behind a launcher in %s broker", async broker => {
        const cwd = "/project/broker-recording-late-launcher-test";
        const ownerId = deviceLabOwnerId(cwd);
        const deviceId = "pixel-late-recorder";
        const launcher = heldLauncher(process.env.HOME!, `recorder-${broker.replace(" ", "-")}`, "setInterval(() => {}, 1000);");
        const device = { id: deviceId, status: "running", backend: "android-emulator", port: 5586 };
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, providerPaths: { adb: launcher.executable } });
        const endpoint = ownerRpcEndpoint(await listen(server), ownerId);
        const invoke = async (tool: string) => {
            const params = { tool, backend: "android-emulator", deviceId };
            const body = JSON.stringify({ method: "broker.device.tool.invoke", params });
            const response = await fetch(endpoint, { method: "POST", headers: ownerRpcHeaders(ownerId), body });
            return { status: response.status, body: await response.json() };
        };
        const stored = () => JSON.parse(readFileSync(join(backendRoot(ownerId, "android"), "devices.json"), "utf8")).devices[0].recording;
        let recorderPid: number | undefined;
        try {
            if (broker === "the same") {
                writeBrokerDevices(ownerId, "android", [device]);
                expect((await invoke("device_record_video_start")).status).toBe(200);
                recorderPid = stored().pid;
            } else {
                // What a later broker finds: the state, and a recorder that is not its child.
                recorderPid = spawn(launcher.executable, [], { detached: true, stdio: "ignore" }).pid;
                writeBrokerDevices(ownerId, "android", [{ ...device, recording: {
                    active: true, provider: "adb-screenrecord", authority: "host-broker", processOwner: "host-broker",
                    startedBy: "broker.device.recording.start", runtimeId: "earlier-broker", pid: recorderPid,
                    processIdentity: readDeviceRuntimeProcessIdentity(recorderPid),
                    remotePath: "/sdcard/late.mp4", localPath: join(process.env.HOME!, "late.mp4"),
                } }]);
            }
            const started = stored();
            await launcher.release();
            const current = readDeviceRuntimeProcessIdentity(recorderPid);
            expect(current?.commandHash).not.toBe(started.processIdentity.commandHash);

            const status = await invoke("device_record_video_status");
            expect(status.status).toBe(200);
            if (broker === "the same") {
                expect(stored()).toEqual({ ...started, processIdentity: current });
                expect(status.body.result).not.toHaveProperty("recorder");
            } else {
                expect(stored()).toEqual(started);
                expect(status.body.result).toMatchObject({ recording: { active: true }, recorder: "unknown" });
                expect(await invoke("device_record_video_stop")).toMatchObject({ status: 502, body: { error: "recording-stop-signal-failed" } });
                expect(stored()).toEqual(started);
            }
        } finally {
            if (recorderPid) try { process.kill(recorderPid, "SIGKILL"); } catch { /* It has ended. */ }
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it.runIf(process.platform === "darwin")("knows that a recorder ended while its parent has not collected it", async () => {
        const cwd = "/project/broker-recording-uncollected-test";
        const ownerId = deviceLabOwnerId(cwd);
        // The shell becomes a program that never collects the recorder.
        const parent = spawn("/bin/sh", ["-c", "/bin/sleep 600 & echo $!; exec /bin/sleep 600"], { stdio: ["ignore", "pipe", "ignore"] });
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, providerPaths: { adb: "/fake/adb" } });
        try {
            const pid = await new Promise<number>(resolve => parent.stdout.once("data", data => resolve(Number(data))));
            const { command } = await vi.waitFor(() => {
                const command = readDeviceRuntimeProcessIdentity(pid);
                expect(command?.commandHash).toBe(createHash("sha256").update("/bin/sleep 600").digest("hex"));
                return { command };
            });
            writeBrokerDevices(ownerId, "android", [{ id: "pixel", status: "running", backend: "android-emulator", port: 5588, recording: {
                active: true, provider: "adb-screenrecord", authority: "host-broker", processOwner: "host-broker",
                startedBy: "broker.device.recording.start", runtimeId: "uncollected", pid, processIdentity: command,
                remotePath: "/sdcard/ended.mp4", localPath: join(process.env.HOME!, "ended.mp4"),
            } }]);
            process.kill(pid, "SIGKILL");
            await vi.waitFor(() => expect(readDeviceRuntimeProcessIdentity(pid)?.commandHash).not.toBe(command?.commandHash));
            const params = { tool: "device_record_video_status", backend: "android-emulator", deviceId: "pixel" };
            const response = await fetch(ownerRpcEndpoint(await listen(server), ownerId), {
                method: "POST", headers: ownerRpcHeaders(ownerId), body: JSON.stringify({ method: "broker.device.tool.invoke", params }),
            });
            expect(await response.json()).toMatchObject({ result: { recording: { active: false, artifactCopyPending: true } } });
        } finally {
            parent.kill("SIGKILL");
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    // This real-runner fixture requires POSIX shell traps and process-group signals.
    it.skipIf(process.platform === "win32")("finalizes Android recording when the owned host recorder exits but remote pkill is denied", async () => {
        const ownerId = deviceLabOwnerId(process.env.HOME!);
        const fakeAdb = join(process.env.HOME || tmpdir(), "fake-adb-pkill-denied");
        const localPath = join(process.env.HOME!, "recording.mp4");
        writeFileSync(fakeAdb, [
            "#!/bin/sh",
            "if [ \"$4\" = \"pkill\" ]; then echo 'Operation not permitted' >&2; exit 1; fi",
            "if [ \"$3\" = \"pull\" ]; then printf 'video' > \"$5\"; exit 0; fi",
            "exit 0",
            "",
        ].join("\n"));
        chmodSync(fakeAdb, 0o755);
        const recorder = spawn("sh", ["-c", "trap 'exit 0' INT TERM; while :; do sleep 1; done"], {
            detached: true,
            stdio: "ignore",
        });
        recorder.unref();
        const processIdentity = readDeviceRuntimeProcessIdentity(recorder.pid);
        if (!processIdentity) throw new Error("recorder process identity unavailable");
        writeBrokerDevices(ownerId, "android", [{
            id: "pixel-pkill-denied",
            status: "running",
            backend: "android-emulator",
            port: 5584,
            recording: {
                active: true,
                provider: "adb-screenrecord",
                authority: "host-broker",
                processOwner: "host-broker",
                startedBy: "broker.device.recording.start",
                runtimeId: "pkill-denied-runtime",
                pid: recorder.pid,
                processIdentity,
                remotePath: "/sdcard/denied.mp4",
                localPath,
            },
        }]);
        const server = createDeviceBrokerServer({
            cwd: process.env.HOME!,
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: fakeAdb },
        });
        const baseUrl = await listen(server);
        try {
            const stop = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_stop", backend: "android-emulator", deviceId: "pixel-pkill-denied" },
                }),
            });
            expect(stop.status).toBe(200);
            expect(await stop.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    stopped: true,
                    signal: expect.objectContaining({ attempted: true, ok: true }),
                    executions: expect.arrayContaining([expect.objectContaining({ status: 1, stderr: expect.stringContaining("Operation not permitted") })]),
                }),
            }));
            expect(readFileSync(localPath, "utf8")).toBe("video");
            expect(JSON.parse(readFileSync(join(backendRoot(ownerId, "android"), "devices.json"), "utf8")).devices[0].recording).toBeNull();
        } finally {
            try { process.kill(-processIdentity.pid, "SIGKILL"); } catch { /* already exited */ }
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it.skipIf(process.platform === "win32")("fetches a video that takes longer than a short command, and answers others meanwhile", async () => {
        const ownerId = deviceLabOwnerId(process.env.HOME!);
        const fakeAdb = join(process.env.HOME!, "fake-adb-slow-pull"), started = join(process.env.HOME!, "pull-started"), localPath = join(process.env.HOME!, "slow.mp4");
        writeFileSync(fakeAdb, `#!/bin/sh\nif [ "$3" = "pull" ]; then : > "${started}"; sleep 3; printf 'video' > "$5"; fi\nexit 0\n`);
        chmodSync(fakeAdb, 0o755);
        writeBrokerDevices(ownerId, "android", [{ id: "pixel", status: "running", backend: "android-emulator", port: 5584, recording: {
            active: false, stoppedAt: "2026-12-28T00:00:00.000Z", artifactCopyPending: true, provider: "adb-screenrecord", authority: "host-broker", processOwner: "host-broker",
            startedBy: "broker.device.recording.start", runtimeId: "slow-pull", pid: 12345, processIdentity: { pid: 12345, startToken: "ended", commandHash: "a".repeat(64) },
            remotePath: "/sdcard/slow.mp4", localPath,
        } }]);
        const server = createDeviceBrokerServer({ cwd: process.env.HOME!, host: "127.0.0.1", port: 0, providerPaths: { adb: fakeAdb }, commandTimeoutMs: 1000 });
        const baseUrl = await listen(server);
        try {
            let ended = false;
            const stop = fetch(ownerRpcEndpoint(baseUrl, ownerId), { method: "POST", headers: ownerRpcHeaders(ownerId), body: JSON.stringify({
                method: "broker.device.tool.invoke", params: { tool: "device_record_video_stop", backend: "android-emulator", deviceId: "pixel" },
            }) }).finally(() => { ended = true; });
            await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 5000 });
            expect((await fetch(`${baseUrl}/health`)).status).toBe(200);
            expect(ended).toBe(false);
            expect(await (await stop).json()).toMatchObject({ ok: true, result: { stopped: true } });
            expect(readFileSync(localPath, "utf8")).toBe("video");
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    // This real-runner fixture requires POSIX shell traps and process-group signals.
    it.skipIf(process.platform === "win32")("keeps recording state active when a default-runner recorder does not exit on stop", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-recording-stubborn-stop-test");
        const fakeAdb = join(process.env.HOME || tmpdir(), "fake-adb");
        const readyMarker = join(tmpdir(), `ccc-stubborn-recorder-${process.pid}-${Date.now()}.ready`);
        writeFileSync(fakeAdb, "#!/bin/sh\nexit 0\n");
        chmodSync(fakeAdb, 0o755);
        const stubborn = spawn("sh", ["-c", "trap '' INT; : > \"$READY_MARKER\"; while :; do sleep 1; done"], {
            detached: true,
            stdio: "ignore",
            env: { ...process.env, READY_MARKER: readyMarker },
        });
        stubborn.unref();
        const stubbornIdentity = readDeviceRuntimeProcessIdentity(stubborn.pid);
        if (!stubbornIdentity) throw new Error("stubborn process identity unavailable");
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-recording-stubborn-stop-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: fakeAdb },
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const readyDeadline = Date.now() + 5000;
            while (!existsSync(readyMarker) && Date.now() < readyDeadline) {
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(existsSync(readyMarker)).toBe(true);
            writeBrokerDevices(ownerId, "android", [{
                id: "pixel-stubborn-stop",
                status: "running",
                backend: "android-emulator",
                port: 5584,
                recording: {
                    active: true,
                    provider: "adb-screenrecord",
                    authority: "host-broker",
                    processOwner: "host-broker",
                    startedBy: "broker.device.recording.start",
                    runtimeId: "stubborn-runtime",
                    pid: stubborn.pid,
                    processIdentity: stubbornIdentity,
                    remotePath: "/sdcard/stubborn.mp4",
                    localPath: "/tmp/stubborn.mp4",
                },
            }]);
            const stop = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_stop", backend: "android-emulator", deviceId: "pixel-stubborn-stop" },
                }),
            });
            expect(stop.status).toBe(502);
            expect(await stop.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "recording-process-still-running",
                recording: expect.objectContaining({ active: true, pid: stubborn.pid }),
                startsDevices: false,
            }));
            expect(JSON.parse(readFileSync(join(backendRoot(ownerId, "android"), "devices.json"), "utf8")).devices[0].recording).toEqual(expect.objectContaining({
                active: true,
                pid: stubborn.pid,
            }));
        } finally {
            if (stubborn.pid) {
                try { process.kill(-stubborn.pid, "SIGKILL"); } catch { /* already gone */ }
            }
            rmSync(readyMarker, { force: true });
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("plans lifecycle commands and dry-run invokes without provider execution", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-command-test");
        const commandRunner = vi.fn<FixtureCommandRunner>((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args,
            status: 0,
            pid: command.mode === "detached" ? 12345 : undefined,
            stdout: command.provider === "adb" ? "1\n" : "started",
            stderr: "",
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-command-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { emulator: "/fake/emulator", adb: "/fake/adb" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            writeBrokerDevices(ownerId, "android", [{ id: "android-owned", status: "stopped", backend: "android-emulator", avdName: "ccc-test-pixel", port: 5580 }]);

            const plan = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.plan",
                    params: { backend: "android-emulator", command: "device_start", deviceId: "android-owned" },
                }),
            });
            expect(plan.status).toBe(200);
            expect(await plan.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    ownerId,
                    backend: "android-emulator",
                    stateKey: "android",
                    command: "device_start",
                    deviceId: "android-owned",
                    execution: expect.objectContaining({
                        mode: "planned",
                        providerExecution: "available",
                        mutatesHost: false,
                    }),
                }),
            }));

            const invoke = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "android-emulator", command: "device_start", deviceId: "android-owned", dryRun: true },
                }),
            });
            expect(invoke.status).toBe(200);
            expect(await invoke.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    invoked: false,
                    dryRun: true,
                    execution: expect.objectContaining({ mode: "dry-run", mutatesHost: false }),
                }),
            }));

            const realInvoke = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "android-emulator", command: "device_start", deviceId: "android-owned", dryRun: false, waitForBoot: true, bootTimeoutMs: 5000 },
                }),
            });
            expect(realInvoke.status).toBe(200);
            const realBody = await realInvoke.json();
            const bootReceipt = {
                mode: "exec", provider: "adb", executable: "/fake/adb",
                args: ["-s", "emulator-5580", "shell", "getprop", "sys.boot_completed"],
                status: 0, stdout: "1\n", stderr: "",
            };
            expect(realBody.result.boot.result).toEqual(bootReceipt);
            const stored = JSON.parse(readFileSync(join(backendRoot(ownerId, "android"), "devices.json"), "utf8"));
            expect(stored.devices[0].lastBootCheck.result).toEqual(bootReceipt);
            expect(realBody.result.execution.command).toEqual({
                mode: "detached", provider: "emulator", executable: "/fake/emulator",
                args: ["-avd", "ccc-test-pixel", "-port", "5580", "-no-window", "-no-audio", "-netsim-args", "--no-cli-ui --no-web-ui"],
                status: 0, pid: 12345, stdout: "started", stderr: "",
            });
            expect(realBody).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    invoked: true,
                    dryRun: false,
                    device: expect.objectContaining({ status: "running" }),
                    boot: expect.objectContaining({ ready: true, skipped: false, provider: "adb" }),
                    execution: expect.objectContaining({
                        mode: "detached",
                        providerExecution: "executed",
                        mutatesHost: true,
                        command: expect.objectContaining({
                            provider: "emulator",
                            executable: "/fake/emulator",
                            args: ["-avd", "ccc-test-pixel", "-port", "5580", "-no-window", "-no-audio", "-netsim-args", "--no-cli-ui --no-web-ui"],
                            pid: 12345,
                        }),
                    }),
                }),
            }));
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({
                mode: "detached",
                provider: "emulator",
                executable: "/fake/emulator",
                args: ["-avd", "ccc-test-pixel", "-port", "5580", "-no-window", "-no-audio", "-netsim-args", "--no-cli-ui --no-web-ui"],
                windowsHiddenLauncher: true,
            }), expect.objectContaining({ timeoutMs: 5000, outputLimit: 32768 }));
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({
                mode: "exec",
                provider: "adb",
                executable: "/fake/adb",
                args: ["-s", "emulator-5580", "shell", "getprop", "sys.boot_completed"],
            }), expect.objectContaining({ timeoutMs: expect.any(Number), outputLimit: 32768 }));
            const adbBootCall = commandRunner.mock.calls.find(([command]) =>
                command.provider === "adb" && command.args?.includes("sys.boot_completed"));
            expect(adbBootCall?.[1].timeoutMs).toBeGreaterThanOrEqual(1000);
            expect(adbBootCall?.[1].timeoutMs).toBeLessThanOrEqual(5000);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("preserves failed Android boot status, raw attempts and an omitted native signal", async () => {
        const cwd = "/project/broker-android-boot-native-failure", ownerId = deviceLabOwnerId(cwd);
        const deviceId = "android-boot-native-failure", serial = "emulator-5580";
        const root = writeBrokerDevices(ownerId, "android", [{
            id: deviceId, backend: "android-emulator", status: "stopped", avdName: `ccc-${ownerId}-boot-native-failure`, port: 5580,
        }]);
        const nativeBoot = {
            mode: "exec" as const, provider: "adb", executable: "/fake/adb",
            args: ["-s", serial, "shell", "getprop", "sys.boot_completed"],
            status: 17, stdout: "0\n", stderr: "native boot stderr", error: "native boot failure",
            outputLimitExceeded: true, pid: 2718,
        };
        const realNow = performance.now.bind(performance);
        let clockOffset = 0;
        const clock = vi.spyOn(performance, "now").mockImplementation(() => realNow() + clockOffset);
        const commandRunner = vi.fn((command) => {
            if (command.args?.includes("sys.boot_completed")) {
                clockOffset += 1001;
                return { ...command, ...nativeBoot };
            }
            return { ...command, status: 0, stdout: command.args?.[0] === "devices" ? "List of devices attached\n" : "", stderr: "" };
        });
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0,
            providerPaths: { adb: "/fake/adb", emulator: "/fake/emulator" }, commandRunner });
        try {
            const base = await listen(server);
            const response = await fetch(ownerRpcEndpoint(base, ownerId), { method: "POST", headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({ method: "broker.command.invoke", params: {
                    backend: "android-emulator", command: "device_start", deviceId, waitForBoot: true, bootTimeoutMs: 1000,
                } }) });
            expect(response.status).toBe(502);
            const body = await response.json(), result = body.result;
            const error = { ...nativeBoot, error: `Timed out waiting for Android emulator ${serial} to boot` };
            expect(result.boot.error).toEqual(error);
            expect(result.boot.error).not.toHaveProperty("signal");
            expect(result.execution.command.androidBoot).toEqual({ ok: false, ready: false, error, attempts: [nativeBoot] });
            expect(result.execution.mutatesHost).toBe(true);
            expect(JSON.parse(readFileSync(join(root, "devices.json"), "utf8")).devices).toEqual([expect.objectContaining({
                id: deviceId, status: "starting", lifecycle: { runtimeId: expect.any(String), operation: "start", claimedAt: expect.any(String) },
            })]);
            expect(commandRunner.mock.calls.filter(([command]) => command.args?.includes("sys.boot_completed"))).toHaveLength(1);
        } finally { clock.mockRestore(); await close(server); cleanupOwner(ownerId); }
    });

    it.each(["serial-delayed", "process-delayed", "both-delayed", "unrelated-offline", "serial-stays", "process-stays", "adb-fails", "process-fails", "process-overflow", "budget-exhausted", "malformed-inventory"])(
        "confirms Android stop completion with %s observations", async scenario => {
        const cwd = `/project/android-stop-completion-${scenario}`;
        const ownerId = deviceLabOwnerId(cwd);
        const deviceId = "android-stop-proof";
        const avdName = `ccc-${ownerId}-stop-proof`;
        const serial = "emulator-5586";
        const avdRoot = join(process.env.HOME!, ".android", "avd");
        const artifact = join(avdRoot, `${avdName}.avd`);
        mkdirSync(artifact, { recursive: true });
        writeFileSync(join(artifact, "userdata-qemu.img"), "owned fixture");
        const stateRoot = writeBrokerDevices(ownerId, "android", [{
            id: deviceId, backend: "android-emulator", status: "running", avdName, avdRoot,
            port: 5586, serial, bootReady: true, lastBootCheck: { ready: true },
        }]);
        const state = () => JSON.parse(readFileSync(join(stateRoot, "devices.json"), "utf8")).devices[0];
        const realNow = performance.now.bind(performance);
        let clockOffset = 0;
        const clock = vi.spyOn(performance, "now").mockImplementation(() => realNow() + clockOffset);
        let deleting = false;
        let killed = false;
        let serialChecks = 0;
        let processChecks = 0;
        const observations: Array<{provider: "adb" | "process"; timeoutMs: number; status: string; killed: boolean}> = [];
        const commandRunner = vi.fn((command, options) => {
            const result = { ...command, status: 0, stdout: "", stderr: "" };
            if (command.provider === "adb" && command.args?.at(-1) === "kill") {
                killed = true;
                return result;
            }
            if (!killed && !deleting && command.args?.[0] === "devices") {
                return { ...result, stdout: `List of devices attached\n${serial}\tdevice\n${scenario === "unrelated-offline" ? "emulator-5666\toffline\n" : ""}` };
            }
            if (command.args?.includes("emu")) return { ...result, stdout: `${avdName}\nOK\n` };
            if (command.provider === "adb" && command.args?.[0] === "devices") {
                serialChecks++;
                if (!deleting) {
                    observations.push({provider: "adb", timeoutMs: options.timeoutMs, status: state().status, killed});
                    if (scenario === "adb-fails") return { ...result, status: 1, stderr: "inventory unavailable" };
                    if (scenario === "malformed-inventory") return { ...result, stdout: "not an inventory" };
                    if (scenario === "budget-exhausted") clockOffset += 29000;
                    if (scenario === "serial-stays") clockOffset += 60000;
                }
                const active = !deleting && (scenario === "serial-stays"
                    || (["serial-delayed", "both-delayed"].includes(scenario) && serialChecks === 1));
                return { ...result, stdout: `List of devices attached\n${active ? `${serial}\tdevice\n` : ""}${!deleting && scenario === "unrelated-offline" ? "emulator-5666\toffline\n" : ""}` };
            }
            if (command.provider === "process-inventory") {
                processChecks++;
                if (!deleting) {
                    observations.push({provider: "process", timeoutMs: options.timeoutMs, status: state().status, killed});
                    if (scenario === "process-fails") return { ...result, status: 1, stderr: "process observation unavailable" };
                    if (scenario === "process-overflow") return { ...result, stdout: "unrelated partial process inventory\n", outputLimitExceeded: true };
                    if (scenario === "budget-exhausted") {
                        clockOffset += 2000;
                    }
                    if (scenario === "process-stays") clockOffset += 60000;
                }
                const active = !deleting && (scenario === "process-stays"
                    || (["process-delayed", "both-delayed"].includes(scenario) && processChecks === 1));
                return { ...result, stdout: active ? `emulator -avd ${avdName} -port 5586\n` : "" };
            }
            return result;
        });
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0,
            providerPaths: { adb: "/fake/adb", avdmanager: "/fake/avdmanager" }, commandRunner });
        const baseUrl = await listen(server);
        const invoke = (command: string) => fetch(ownerRpcEndpoint(baseUrl, ownerId), {
            method: "POST", headers: ownerRpcHeaders(ownerId),
            body: JSON.stringify({ method: "broker.command.invoke", params: {
                backend: "android-emulator", command, deviceId, deleteAvd: true,
            } }),
        });
        try {
            const response = await invoke("device_stop");
            const body = await response.json();
            const fails = ["serial-stays", "process-stays", "adb-fails", "process-fails", "process-overflow", "budget-exhausted", "malformed-inventory"].includes(scenario);
            if (fails) {
                expect(response.status).toBe(502);
                expect(body).toEqual(expect.objectContaining({ ok: false, error: "android-emulator-stop-unconfirmed" }));
                if (scenario === "process-overflow") expect(body.detail).toBe("process-inventory-unavailable");
                if (scenario === "budget-exhausted") expect(processChecks).toBe(1);
                expect(state()).toEqual(expect.objectContaining({ status: "running", bootReady: true, lastBootCheck: { ready: true } }));
                expect(existsSync(artifact)).toBe(true);
            } else {
                expect(response.status, JSON.stringify(body)).toBe(200);
                expect(body.ok).toBe(true);
                expect(serialChecks).toBeGreaterThan(0);
                expect(processChecks).toBeGreaterThan(0);
                if (scenario.includes("serial") || scenario === "both-delayed") expect(serialChecks).toBeGreaterThan(1);
                if (scenario.includes("process") || scenario === "both-delayed") expect(processChecks).toBeGreaterThan(1);
                expect(state().status).toBe("stopped");
                deleting = true;
                const operations = join(stateRoot, "operations");
                noteCreation(operations, deviceId, { name: avdName, nameWasFree: true, root: avdRoot });
                const deleted = await invoke("device_delete");
                expect(readdirSync(operations).filter(name => name.endsWith(".creating.json"))).toEqual([]);
                const deletedBody = await deleted.json();
                expect(deleted.status, JSON.stringify(deletedBody)).toBe(200);
                expect(deletedBody.ok).toBe(true);
                expect(existsSync(artifact)).toBe(false);
            }
            expect(observations.length).toBeGreaterThan(0);
            for (const observation of observations) {
                expect(observation.killed).toBe(true);
                expect(observation.status).toBe("running");
                expect(observation.timeoutMs).toBeGreaterThan(0);
                expect(observation.timeoutMs).toBeLessThanOrEqual(30000);
            }
            if (scenario === "budget-exhausted") {
                const probes = observations.filter(observation => observation.provider === "process");
                expect(probes).toHaveLength(1);
                expect(probes[0].timeoutMs).toBeLessThanOrEqual(1000);
            }
            expect(commandRunner.mock.calls.filter(([command]) => command.provider === "adb" && command.args?.at(-1) === "kill")).toHaveLength(1);
        } finally {
            clock.mockRestore();
            await close(server);
            cleanupOwner(ownerId);
            rmSync(artifact, { recursive: true, force: true });
        }
    });

    it("confirms stop of a registered non-prefixed AVD while still refusing artifact deletion", async () => {
        const cwd = "/project/android-stop-registered-avd";
        const ownerId = deviceLabOwnerId(cwd);
        const deviceId = "android-registered-pixel";
        const avdName = "Pixel_User";
        const artifact = join(process.env.HOME!, ".android", "avd", `${avdName}.avd`);
        mkdirSync(artifact, { recursive: true });
        writeFileSync(join(artifact, "userdata-qemu.img"), "registered external AVD must survive");
        let killed = false;
        let running = false;
        let serialChecks = 0;
        let processChecks = 0;
        const commandRunner = vi.fn((command) => {
            const result = { ...command, status: 0, stdout: "", stderr: "" };
            if (command.provider === "adb" && command.args?.at(-1) === "kill") {
                expect(killed).toBe(false);
                killed = true;
            } else if (command.provider === "adb" && command.args?.[0] === "devices") {
                if (killed) serialChecks++;
                result.stdout = `List of devices attached\n${running && (!killed || serialChecks === 1) ? "emulator-5586\tdevice\n" : ""}`;
            } else if (command.args?.includes("avd")) {
                result.stdout = `${avdName}\nOK\n`;
            } else if (command.provider === "process-inventory") {
                processChecks++;
                result.stdout = processChecks === 1 ? "emulator -avd Pixel_User -port 5586\n" : "";
            }
            return result;
        });
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0,
            providerPaths: { adb: "/fake/adb", avdmanager: "/fake/avdmanager" }, commandRunner });
        const baseUrl = await listen(server);
        const invoke = (command: string, extra: Record<string, unknown> = {}) => fetch(ownerRpcEndpoint(baseUrl, ownerId), {
            method: "POST", headers: ownerRpcHeaders(ownerId),
            body: JSON.stringify({ method: "broker.command.invoke", params: {
                backend: "android-emulator", command, deviceId, ...extra,
            } }),
        });
        try {
            const created = await invoke("device_create", { name: "Registered Pixel", avdName, createAvd: false, port: 5586 });
            expect(created.status).toBe(200);
            expect(await created.json()).toEqual(expect.objectContaining({ ok: true,
                result: expect.objectContaining({ device: expect.objectContaining({ avdName, provisioned: false }) }) }));
            running = true;
            const stopped = await invoke("device_stop");
            const stopBody = await stopped.json();
            expect(stopped.status, JSON.stringify(stopBody)).toBe(200);
            expect(stopBody).toEqual(expect.objectContaining({ ok: true,
                result: expect.objectContaining({ device: expect.objectContaining({ id: deviceId, status: "stopped" }) }) }));
            expect(serialChecks).toBeGreaterThan(1);
            expect(processChecks).toBeGreaterThan(1);
            expect(commandRunner.mock.calls.filter(([command]) => command.args?.at(-1) === "kill")).toHaveLength(1);
            const deleted = await invoke("device_delete", { deleteAvd: true });
            expect(deleted.status).toBe(400);
            expect(await deleted.json()).toEqual(expect.objectContaining({ ok: false, error: "android-avd-name-not-owner-scoped" }));
            expect(existsSync(artifact)).toBe(true);
            expect(commandRunner.mock.calls.some(([command]) => command.provider === "avdmanager")).toBe(false);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
            rmSync(artifact, { recursive: true, force: true });
        }
    });

    it("reports observed Android status and clears auxiliary runtime on stop", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-android-observed-status-test");
        // This runner simulates termination; fixture identities are not native process proof.
        const androidRoot = writeBrokerDevices(ownerId, "android", [{
            id: "android-observed-runtime",
            backend: "android-emulator",
            status: "stopped",
            avdName: `ccc-${ownerId}-observed-runtime`,
            port: 5586,
            appium: { authority: "host-broker", processOwner: "host-broker", startedBy: "broker.appium.start",
                runtimeId: "observed-appium-runtime", serverPid: 99999991, port: 27111,
                processIdentity: {pid: 99999991, startToken: "fixture:observed-appium", commandHash: "a".repeat(64)} },
            bootReady: true,
            lastBootCheck: { ready: true, provider: "adb", result: { status: 0, stdout: "1\n" } },
            recording: {
                active: true,
                pid: 99999992,
                runtimeId: "observed-recording-runtime",
                processIdentity: {pid: 99999992, startToken: "fixture:observed-recording", commandHash: "b".repeat(64)},
                authority: "host-broker",
                processOwner: "host-broker",
                startedBy: "broker.device.recording.start",
            },
        }]);
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args,
            status: 0,
            stdout: command.args?.includes("get-state") ? "device\n"
                : command.provider === "adb" && command.args?.[0] === "devices" ? "List of devices attached\n" : "",
            stderr: "",
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-observed-status-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const beforeStatusBytes = readFileSync(join(androidRoot, "devices.json"), "utf8");
            const nativeRunner = commandRunner.getMockImplementation()!;
            commandRunner.mockImplementation(() => { throw new Error("dry-run status must not execute a provider command"); });
            try {
                const preview = await fetch(endpoint, {
                    method: "POST", headers,
                    body: JSON.stringify({ method: "broker.command.invoke", params: {
                        backend: "android-emulator", command: "device_status", deviceId: "android-observed-runtime", dryRun: true,
                    } }),
                });
                expect(preview.status).toBe(200);
                expect(await preview.json()).toMatchObject({ ok: true, result: {
                    invoked: false, dryRun: true, execution: { mode: "dry-run", mutatesHost: false },
                } });
                expect(readFileSync(join(androidRoot, "devices.json"), "utf8")).toBe(beforeStatusBytes);
            } finally {
                commandRunner.mockImplementation(nativeRunner);
            }
            const status = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "android-emulator", command: "device_status", deviceId: "android-observed-runtime" },
                }),
            });
            expect(status.status).toBe(200);
            const statusBody = await status.json();
            expect(statusBody.result.execution.command).toEqual({
                mode: "exec", provider: "adb", executable: "/fake/adb",
                args: ["-s", "emulator-5586", "get-state"], status: 0, stdout: "device\n", stderr: "",
            });
            expect(statusBody).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    device: expect.objectContaining({
                        status: "running",
                        runtimeState: "running",
                        readiness: { state: "ready", provider: "adb" },
                    }),
                }),
            }));
            const afterStatus = JSON.parse(readFileSync(join(androidRoot, "devices.json"), "utf8")) as { devices: Array<{ status: string }> };
            expect(afterStatus.devices[0].status).toBe("stopped");
            expect(readFileSync(join(androidRoot, "devices.json"), "utf8")).toBe(beforeStatusBytes);

            const stop = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "android-emulator", command: "device_stop", deviceId: "android-observed-runtime" },
                }),
            });
            expect(stop.status).toBe(200);
            expect(await stop.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    device: expect.objectContaining({
                        status: "stopped",
                        appium: null,
                        recording: null,
                        bootReady: false,
                        lastBootCheck: null,
                    }),
                    auxiliaryCleanup: expect.objectContaining({
                        appium: expect.objectContaining({ cleared: true, signal: expect.objectContaining({ ok: true, simulated: true, reason: "injected-command-runner" }) }),
                        recording: expect.objectContaining({ cleared: true, signal: expect.objectContaining({ ok: true, simulated: true, reason: "injected-command-runner" }) }),
                    }),
                }),
            }));
            const afterStop = JSON.parse(readFileSync(join(androidRoot, "devices.json"), "utf8")) as {
                devices: Array<{ appium: unknown; recording: unknown; status: string; bootReady: boolean; lastBootCheck: unknown }>;
            };
            expect(afterStop.devices[0]).toEqual(expect.objectContaining({
                appium: null,
                recording: null,
                status: "stopped",
                bootReady: false,
                lastBootCheck: null,
            }));

            writeBrokerDevices(ownerId, "android", [{
                id: "android-delete-runtime",
                backend: "android-emulator",
                status: "stopped",
                avdName: "ccc-delete-runtime",
                port: 5588,
                appium: { authority: "host-broker", processOwner: "host-broker", startedBy: "broker.appium.start",
                    runtimeId: "delete-appium-runtime", serverPid: 99999993, port: 27113,
                    processIdentity: {pid: 99999993, startToken: "fixture:delete-appium", commandHash: "c".repeat(64)} },
                recording: {
                    active: true,
                    pid: 99999994,
                    runtimeId: "delete-recording-runtime",
                    processIdentity: {pid: 99999994, startToken: "fixture:delete-recording", commandHash: "d".repeat(64)},
                    authority: "host-broker",
                    processOwner: "host-broker",
                    startedBy: "broker.device.recording.start",
                },
            }]);
            const deleted = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "android-emulator",
                        command: "device_delete",
                        deviceId: "android-delete-runtime",
                        deleteAvd: false,
                    },
                }),
            });
            expect(deleted.status).toBe(200);
            expect(await deleted.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    device: null,
                    auxiliaryCleanup: expect.objectContaining({
                        appium: expect.objectContaining({ cleared: true, signal: expect.objectContaining({ ok: true, simulated: true, reason: "injected-command-runner" }) }),
                        recording: expect.objectContaining({ cleared: true, signal: expect.objectContaining({ ok: true, simulated: true, reason: "injected-command-runner" }) }),
                    }),
                }),
            }));
            const afterDelete = JSON.parse(readFileSync(join(androidRoot, "devices.json"), "utf8")) as { devices: unknown[] };
            expect(afterDelete.devices).toEqual([]);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("reports a stopped Android emulator when its adb target is absent", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-android-stopped-status-test");
        writeBrokerDevices(ownerId, "android", [{
            id: "android-stopped",
            backend: "android-emulator",
            status: "stopped",
            avdName: "ccc-android-stopped",
            port: 5584,
        }]);
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args,
            status: 1,
            stdout: "",
            stderr: "adb: error: device 'emulator-5584' not found",
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-stopped-status-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "android-emulator", command: "device_status", deviceId: "android-stopped" },
                }),
            });
            expect(response.status).toBe(200);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    device: expect.objectContaining({
                        id: "android-stopped",
                        status: "stopped",
                        runtimeState: "stopped",
                        readiness: { state: "stopped", provider: "adb" },
                    }),
                    execution: expect.objectContaining({
                        mutatesHost: false,
                        command: expect.objectContaining({ status: 1, provider: "adb" }),
                    }),
                }),
            }));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it.skipIf(process.platform === "win32")("preserves auxiliary metadata and blocks lifecycle commands when cleanup fails", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-android-cleanup-failure-test");
        const processIdentity = readDeviceRuntimeProcessIdentity(process.pid);
        if (!processIdentity) throw new Error("current process identity unavailable");
        const androidRoot = writeBrokerDevices(ownerId, "android", [{
            id: "android-cleanup-failure",
            backend: "android-emulator",
            status: "running",
            avdName: "ccc-cleanup-failure",
            port: 5590,
            recording: {
                active: true,
                authority: "host-broker",
                processOwner: "host-broker",
                startedBy: "broker.device.recording.start",
                runtimeId: "cleanup-failure-runtime",
                pid: process.pid,
                processIdentity,
            },
        }]);
        const signalError = Object.assign(new Error("permission denied"), { code: "EACCES" });
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => {
            throw signalError;
        });
        // The broker's own runner is needed: with an injected one no recording process is signalled.
        const adb = join(androidRoot, "adb");
        writeFileSync(adb, `#!/bin/sh
case "$*" in
  "devices -l") printf 'List of devices attached\\nemulator-5590\\tdevice\\n' ;;
  "-s emulator-5590 emu avd name") printf 'ccc-cleanup-failure\\nOK\\n' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-cleanup-failure-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb },
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "android-emulator", command: "device_stop", deviceId: "android-cleanup-failure" },
                }),
            });
            expect(response.status).toBe(502);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "auxiliary-runtime-cleanup-failed",
                result: expect.objectContaining({
                    invoked: false,
                    auxiliaryCleanup: expect.objectContaining({
                        ok: false,
                        changed: false,
                        recording: expect.objectContaining({
                            cleared: false,
                            signal: expect.objectContaining({ attempted: true, ok: false, error: "permission denied" }),
                        }),
                    }),
                    execution: expect.objectContaining({ providerExecution: "blocked", mutatesHost: false }),
                }),
            }));
            const state = JSON.parse(readFileSync(join(androidRoot, "devices.json"), "utf8")) as {
                devices: Array<{ status: string; recording: { pid: number } }>;
            };
            expect(state.devices[0]).toEqual(expect.objectContaining({
                status: "running",
                recording: expect.objectContaining({ pid: process.pid }),
            }));
        } finally {
            killSpy.mockRestore();
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("keeps netsimd helper UI disabled when Android emulator display is visible", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-android-visible-command-test");
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args,
            status: 0,
            pid: command.mode === "detached" ? 12346 : undefined,
            stdout: command.provider === "process-inventory" ? "emulator -avd ccc-test-visible -port 5584\n" : "started",
            stderr: "",
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-visible-command-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { emulator: "/fake/emulator" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            writeBrokerDevices(ownerId, "android", [{ id: "android-visible", status: "stopped", backend: "android-emulator", avdName: "ccc-test-visible", port: 5584 }]);

            const realInvoke = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "android-emulator", command: "device_start", deviceId: "android-visible", dryRun: false, headless: false },
                }),
            });

            expect(realInvoke.status).toBe(200);
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({
                mode: "detached",
                provider: "emulator",
                executable: "/fake/emulator",
                args: ["-avd", "ccc-test-visible", "-port", "5584", "-netsim-args", "--no-cli-ui --no-web-ui"],
                windowsHiddenLauncher: true,
            }), expect.objectContaining({ timeoutMs: 5000, outputLimit: 32768 }));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it.each([undefined, false])("deletes Android broker metadata without avdmanager when deleteAvd is %s", async (deleteAvd) => {
        const ownerId = deviceLabOwnerId("/project/broker-android-metadata-delete-test");
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args,
            status: 0,
            stdout: command.reason || "",
            stderr: "",
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-android-metadata-delete-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { avdmanager: "C:\\Android\\cmdline-tools\\latest\\bin\\avdmanager.bat" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            writeBrokerDevices(ownerId, "android", [{
                id: "android-metadata-only",
                status: "stopped",
                backend: "android-emulator",
                avdName: "ccc-metadata-only",
            }]);

            const response = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: {
                        backend: "android-emulator",
                        command: "device_delete",
                        deviceId: "android-metadata-only",
                        confirmDestructive: true,
                        deleteAvd,
                    },
                }),
            });

            expect(response.status).toBe(200);
            const body = await response.json();
            expect(body.result.execution.command).toEqual({
                mode: "noop", provider: "host-broker-state", status: 0,
                stdout: "Android emulator deleteAvd=false deletes only owner broker metadata", stderr: "",
            });
            expect(body).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    device: null,
                    execution: expect.objectContaining({
                        mode: "noop",
                        command: expect.objectContaining({
                            provider: "host-broker-state",
                            stdout: expect.stringContaining("deleteAvd=false"),
                        }),
                    }),
                }),
            }));
            expect(commandRunner).toHaveBeenCalledTimes(1);
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({
                mode: "noop",
                provider: "host-broker-state",
            }), expect.any(Object));
            const state = JSON.parse(readFileSync(join(backendRoot(ownerId, "android"), "devices.json"), "utf8")) as { devices: unknown[] };
            expect(state.devices).toEqual([]);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("wraps Windows batch provider commands through cmd.exe", () => {
        expect(providerCommandSpawn({
            mode: "exec",
            provider: "avdmanager",
            executable: "C:\\Users\\TestUser\\Android Sdk\\cmdline-tools\\latest\\bin\\avdmanager.bat",
            args: ["delete", "avd", "--name", "ccc smoke"],
        }, "win32")).toEqual({
            executable: "cmd.exe",
            args: [
                "/d",
                "/s",
                "/c",
                "\"\"C:\\Users\\TestUser\\Android Sdk\\cmdline-tools\\latest\\bin\\avdmanager.bat\" delete avd --name \"ccc smoke\"\"",
            ],
            windowsVerbatimArguments: true,
        });

        expect(providerCommandSpawn({
            mode: "exec",
            provider: "adb",
            executable: "C:\\Android\\platform-tools\\adb.exe",
            args: ["devices"],
        }, "win32")).toEqual({
            executable: "C:\\Android\\platform-tools\\adb.exe",
            args: ["devices"],
        });
    });

    it("forces every Windows PowerShell provider command to start hidden", () => {
        expect(providerCommandSpawn({
            mode: "exec",
            provider: "process-inventory",
            executable: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
            args: ["-NoProfile", "-Command", "exit 0"],
        }, "win32")).toEqual({
            executable: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
            args: ["-WindowStyle", "Hidden", "-NoProfile", "-Command", "exit 0"],
        });

        expect(providerCommandSpawn({
            mode: "exec",
            provider: "process-inventory",
            executable: "pwsh.exe",
            args: ["-WindowStyle", "Hidden", "-NoProfile", "-Command", "exit 0"],
        }, "win32").args).toEqual([
            "-WindowStyle",
            "Hidden",
            "-NoProfile",
            "-Command",
            "exit 0",
        ]);
    });

    it("uses hidden child-process options for provider commands by default", () => {
        expect(hiddenChildProcessOptions({ detached: true, stdio: "ignore" as const })).toEqual({
            detached: true,
            stdio: "ignore",
            windowsHide: true,
        });
        expect(hiddenChildProcessOptions({ encoding: "utf8", timeout: 1234, windowsHide: false })).toEqual({
            encoding: "utf8",
            timeout: 1234,
            windowsHide: true,
        });
    });

    it("propagates the hidden child policy through every Windows provider process tree", () => {
        const first = hiddenProviderCommandEnv({ NODE_OPTIONS: "--trace-warnings", CUSTOM: "yes" }, "win32");
        expect(first).toEqual(expect.objectContaining({
            CUSTOM: "yes",
            NODE_OPTIONS: expect.stringMatching(/^--trace-warnings --require=".*hidden-child-processes-[a-f0-9]{32}\.cjs"$/),
        }));

        const second = hiddenProviderCommandEnv(first, "win32");
        expect(second?.NODE_OPTIONS?.match(/hidden-child-processes-[a-f0-9]{32}\.cjs/g)).toHaveLength(1);
        expect(hiddenProviderCommandEnv({ CUSTOM: "yes" }, "linux")).toEqual({ CUSTOM: "yes" });
    });

    it("materializes one verified random preload for the current broker process", () => {
        const first = hiddenProviderCommandEnv({}, "win32");
        const second = hiddenProviderCommandEnv({}, "win32");
        const firstPath = [...(first?.NODE_OPTIONS || "").matchAll(/--require="([^"]+)"/g)].map(match => match[1]).find(path => /hidden-child-processes-[a-f0-9]{32}\.cjs$/.test(path));
        const secondPath = [...(second?.NODE_OPTIONS || "").matchAll(/--require="([^"]+)"/g)].map(match => match[1]).find(path => /hidden-child-processes-[a-f0-9]{32}\.cjs$/.test(path));

        expect(firstPath).toBeTruthy();
        expect(secondPath).toBe(firstPath);
        expect(firstPath).toMatch(/hidden-child-processes-[a-f0-9]{32}\.cjs$/);
        expect(lstatSync(firstPath as string)).toEqual(expect.objectContaining({ nlink: 1 }));
        expect(readFileSync(firstPath as string, "utf8")).toBe(windowsHiddenChildProcessPreloadScript());
    });

    it.runIf(process.platform !== "win32")("refuses a hidden preload through a linked launcher directory", () => {
        const brokerDirectory = join(process.env.HOME!, ".ccc", "devices", "broker");
        const launchersDirectory = join(brokerDirectory, "launchers");
        const externalDirectory = join(process.env.HOME!, "external-hidden-preload");
        const marker = join(externalDirectory, "preserve.txt");
        mkdirSync(brokerDirectory, { recursive: true });
        mkdirSync(externalDirectory, { recursive: true });
        writeFileSync(marker, "preserve");
        directorySymlink(externalDirectory, launchersDirectory);

        expect(() => hiddenProviderCommandEnv({}, "win32")).toThrow("windows-provider-launcher-directory-invalid");
        expect(readdirSync(externalDirectory)).toEqual(["preserve.txt"]);
        expect(readFileSync(marker, "utf8")).toBe("preserve");
    });

    it("creates random single-link VBS launchers and rejects unsafe provider paths", () => {
        const command = {
            mode: "detached" as const,
            provider: "emulator",
            executable: "C:\\Android\\emulator.exe",
            args: ["-avd", "Pixel 8"],
            windowsHiddenLauncher: true,
        };
        const first = windowsHiddenVbsLauncherInvocation(command);
        const second = windowsHiddenVbsLauncherInvocation(command);
        const firstPath = first.cleanupPath as string;
        const secondPath = second.cleanupPath as string;

        expect(first).toEqual(expect.objectContaining({ executable: "wscript.exe", args: ["//B", firstPath] }));
        expect(secondPath).not.toBe(firstPath);
        expect(firstPath).toMatch(/[a-f0-9]{16}-[a-f0-9]{32}\.vbs$/);
        expect(lstatSync(firstPath)).toEqual(expect.objectContaining({ nlink: 1 }));
        // With the mark, wscript does not read the file in the code page of the computer.
        expect(readFileSync(firstPath).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xfe]));
        expect(readFileSync(firstPath, "utf16le").slice(1)).toBe(windowsHiddenVbsLauncherScript(command.executable, command.args));
        expect(() => windowsHiddenVbsLauncherInvocation({ ...command, provider: "../outside" })).toThrow("windows-provider-launcher-provider-invalid");
    });

    it.runIf(process.platform !== "win32")("refuses a VBS launcher through a linked provider directory", () => {
        const launcherRoot = join(process.env.HOME!, ".ccc", "devices", "launchers");
        const providerDirectory = join(launcherRoot, "emulator");
        const externalDirectory = join(process.env.HOME!, "external-vbs-launchers");
        const marker = join(externalDirectory, "preserve.txt");
        mkdirSync(launcherRoot, { recursive: true });
        mkdirSync(externalDirectory, { recursive: true });
        writeFileSync(marker, "preserve");
        directorySymlink(externalDirectory, providerDirectory);

        expect(() => windowsHiddenVbsLauncherInvocation({
            mode: "detached",
            provider: "emulator",
            executable: "C:\\Android\\emulator.exe",
            args: ["-avd", "Pixel 8"],
        })).toThrow("windows-provider-launcher-directory-invalid");
        expect(readdirSync(externalDirectory)).toEqual(["preserve.txt"]);
        expect(readFileSync(marker, "utf8")).toBe("preserve");
    });

    it("forces hidden windows across Appium child-process APIs", () => {
        const calls: Array<{ method: string; options: Record<string, unknown> }> = [];
        const syncBuiltinESMExports = vi.fn();
        const childProcess = Object.fromEntries([
            "spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork",
        ].map((method) => [method, (...args: unknown[]) => {
            const options = [...args].reverse().find((arg) => arg && typeof arg === "object" && !Array.isArray(arg)) as Record<string, unknown> | undefined;
            calls.push({ method, options: options || {} });
            return { method };
        }]));

        runInNewContext(windowsHiddenChildProcessPreloadScript(), {
            require: (specifier: string) => {
                if (specifier === "node:child_process") return childProcess;
                if (specifier === "node:module") return { syncBuiltinESMExports };
                throw new Error(`unexpected require: ${specifier}`);
            },
        });

        childProcess.spawn("adb", ["devices"], { windowsHide: false });
        childProcess.spawnSync("adb", ["devices"], {});
        childProcess.exec("adb devices", {});
        childProcess.execSync("adb devices", { windowsHide: false });
        childProcess.execFile("java", ["-version"], {});
        childProcess.execFileSync("java", ["-version"], {});
        childProcess.fork("worker.js", [], {});

        expect(calls.map((call) => call.method)).toEqual([
            "spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork",
        ]);
        for (const call of calls) expect(call.options.windowsHide).toBe(true);
        expect(syncBuiltinESMExports).toHaveBeenCalledOnce();
    });

    it("builds a console-free Windows launcher for Android emulator commands", () => {
        const script = windowsHiddenVbsLauncherScript("C:\\Users\\TestUser\\Android Sdk\\emulator\\emulator.exe", [
            "-avd",
            "Pixel 8",
            "-netsim-args",
            "--no-cli-ui --no-web-ui",
        ]);

        expect(script).toContain("WScript.Shell");
        expect(script).toContain("Shell.Run");
        expect(script).toContain("%ComSpec% /d /s /c");
        expect(script).toContain("\"\"C:\\Users\\TestUser\\Android Sdk\\emulator\\emulator.exe\"\"");
        expect(script).toContain("\"\"Pixel 8\"\"");
        expect(script).toContain("\"\"--no-cli-ui --no-web-ui\"\"");
        expect(script).toContain(">NUL 2>NUL");
        expect(script).toContain(", 0, False");
        expect(windowsHiddenVbsLauncherScript("C:\\emulator.exe", ["-avd", "Pixel"], "C:\\Users\\Test User\\out.log")).toContain(">\"\"C:\\Users\\Test User\\out.log\"\" 2>&1");
    });

    it("wraps minimized Windows provider commands through PowerShell Start-Process", () => {
        const invocation = providerCommandSpawn({
            mode: "exec",
            provider: "wsb",
            executable: "C:\\Users\\TestUser\\AppData\\Local\\Microsoft\\WindowsApps\\wsb.exe",
            args: ["start", "--id", "12345678-1234-4234-9234-1234567890ab", "--config", "<Configuration />"],
            windowStyle: "minimized",
        }, "win32");

        expect(invocation.executable).toBe("powershell.exe");
        expect(invocation.args.slice(0, 6)).toEqual(["-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-EncodedCommand"]);
        const script = Buffer.from(invocation.args[6], "base64").toString("utf16le");
        expect(script).toContain("$Executable = 'C:\\Users\\TestUser\\AppData\\Local\\Microsoft\\WindowsApps\\wsb.exe'");
        expect(script).toContain("Start-Process -FilePath $Executable -ArgumentList $Arguments -WindowStyle Minimized -Wait -PassThru");
        expect(script).toContain("'start --id 12345678-1234-4234-9234-1234567890ab --config \"<Configuration />\"'");

        const nonWaitingInvocation = providerCommandSpawn({
            mode: "exec",
            provider: "wsb",
            executable: "C:\\Users\\TestUser\\AppData\\Local\\Microsoft\\WindowsApps\\wsb.exe",
            args: ["start", "--id", "12345678-1234-4234-9234-1234567890ab", "--config", "<Configuration />"],
            windowStyle: "minimized",
            waitForExit: false,
        }, "win32");
        const nonWaitingScript = Buffer.from(nonWaitingInvocation.args[6], "base64").toString("utf16le");
        expect(nonWaitingScript).toContain("Start-Process -FilePath $Executable -ArgumentList $Arguments -WindowStyle Minimized -PassThru");
        expect(nonWaitingScript).not.toContain("-Wait -PassThru");
        expect(nonWaitingScript).not.toContain("$Process.ExitCode");

        expect(providerCommandSpawn({
            mode: "exec",
            provider: "wsb",
            executable: "/fake/wsb",
            args: ["start"],
            windowStyle: "minimized",
        }, "linux")).toEqual({
            executable: "/fake/wsb",
            args: ["start"],
        });
    });

    it("builds a hidden watchdog that minimizes the actual Windows Sandbox window", () => {
        const startedAfter = "2026-07-13T16:30:00.000Z";
        const cancelPath = "C:\\owner\\downloads\\cancel.txt";
        const resultPath = "C:\\owner\\downloads\\result.txt";
        const args = windowsSandboxMinimizeWatchdogArgs(5000, startedAfter, cancelPath, [101, 202], resultPath);
        expect(args.slice(0, 6)).toEqual(["-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-EncodedCommand"]);
        const script = Buffer.from(args[6], "base64").toString("utf16le");
        expect(script).toContain("ShowWindowAsync(IntPtr hWnd, int nCmdShow)");
        expect(script).toContain("ProcessName -match 'WindowsSandbox|wsb'");
        expect(script).toContain("ShowWindowAsync([IntPtr]$Handle, 6)");
        expect(script).toContain("AddMilliseconds(5000)");
        expect(script).toContain(`$StartedAfter = [DateTime]::Parse('${startedAfter}').ToUniversalTime()`);
        expect(script).toContain("$HasBaselineSnapshot = $true");
        expect(script).toContain("$BaselineHandles = @(101,202)");
        expect(script).toContain("-not ($BaselineHandles -contains $Handle)");
        expect(script).toContain("$NewProcess = (-not $HasBaselineSnapshot) -and $_.StartTime.ToUniversalTime() -ge $StartedAfter");
        expect(script).not.toContain("$ReadyMarkerPath");
        expect(script).toContain(`$CancelPath = '${cancelPath}'`);
        expect(script).toContain(`$ResultPath = '${resultPath}'`);
        expect(script).toContain("Set-Content -LiteralPath $ResultPath -Value 'minimized'");
        expect(script).toContain("Set-Content -LiteralPath $ResultPath -Value 'not-minimized'");
    });

    it("captures and parses pre-launch Windows Sandbox window handles", () => {
        const args = windowsSandboxWindowHandleSnapshotArgs();
        const script = Buffer.from(args[6], "base64").toString("utf16le");
        expect(script).toContain("MainWindowHandle -ne 0");
        expect(script).toContain("ConvertTo-Json -Compress");
        expect(windowsSandboxWindowHandlesFromOutput("[101,202,101]")).toEqual([101, 202]);
        expect(windowsSandboxWindowHandlesFromOutput("303")).toEqual([303]);
        expect(windowsSandboxWindowHandlesFromOutput("")).toEqual([]);
        expect(windowsSandboxWindowHandlesFromOutput("not-json")).toBeNull();
    });

    it("requires an explicit Windows Sandbox minimize confirmation", () => {
        const resultPath = join(process.env.HOME!, "minimize-result.txt");
        writeFileSync(resultPath, "minimized");
        expect(waitForBrokerWindowsMinimizeConfirmation(resultPath, 0)).toEqual(expect.objectContaining({
            provider: "windows-sandbox-window",
            status: 0,
            stdout: "minimized",
        }));
        writeFileSync(resultPath, "not-minimized");
        expect(waitForBrokerWindowsMinimizeConfirmation(resultPath, 0)).toEqual(expect.objectContaining({
            provider: "windows-sandbox-window",
            status: 1,
            stdout: "not-minimized",
        }));
        writeFileSync(resultPath, "x".repeat(65));
        const oversized = waitForBrokerWindowsMinimizeConfirmation(resultPath, 0);
        expect(oversized).toEqual(expect.objectContaining({
            provider: "windows-sandbox-window",
            status: 1,
        }));
        expect(oversized.stderr).toContain("windows-sandbox-minimize-result-file-too-large");
        if (process.platform !== "win32") {
            const external = join(process.env.HOME!, "external-minimize-result.txt");
            writeFileSync(external, "minimized");
            rmSync(resultPath, { force: true });
            symlinkSync(external, resultPath);
            const linked = waitForBrokerWindowsMinimizeConfirmation(resultPath, 0);
            expect(linked).toEqual(expect.objectContaining({
                provider: "windows-sandbox-window",
                status: 1,
            }));
            expect(linked.stderr).toContain("windows-sandbox-minimize-result-state-invalid");
            expect(readFileSync(external, "utf8")).toBe("minimized");
        }
        rmSync(resultPath, { force: true });
        expect(waitForBrokerWindowsMinimizeConfirmation(resultPath, 0)).toEqual(expect.objectContaining({
            provider: "windows-sandbox-window",
            status: null,
            timedOut: true,
        }));
    });

    it("extracts Windows Sandbox ids from raw broker list output", () => {
        expect(windowsSandboxSessionIdsFromBrokerListOutput(JSON.stringify({
            sessions: [{ id: "12345678-1234-4234-9234-1234567890AB" }],
            nested: { sandboxId: "87654321-4321-4234-9234-abcdefabcdef" },
        }))).toEqual([
            "12345678-1234-4234-9234-1234567890ab",
            "87654321-4321-4234-9234-abcdefabcdef",
        ]);
        expect(windowsSandboxSessionIdsFromBrokerListOutput("Sandbox 12345678-1234-4234-9234-1234567890AB")).toEqual([
            "12345678-1234-4234-9234-1234567890ab",
        ]);
    });

    it("waits for Windows Sandbox runtime registration on Windows before marking it running", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-windows-registration-test");
        const windowsRoot = backendRoot(ownerId, "windows");
        const configPath = join(windowsRoot, "registered.wsb");
        const sandboxId = "12345678-1234-4234-9234-1234567890cc";
        const foreignSandboxId = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
        const runtimeSandboxId = "87654321-4321-4234-9234-abcdefabcdef";
        mkdirSync(windowsRoot, { recursive: true });
        writeFileSync(configPath, "<Configuration>registered</Configuration>");
        writeBrokerDevices(ownerId, "windows", [
            { id: "win-registered", backend: "windows-sandbox", status: "stopped", configPath, sandboxId },
        ]);
        // What the helper of the last run left behind would speak for the new one.
        const downloads = join(windowsRoot, "win-registered", "downloads"), left = ["ccc-guest-helper.ready.txt", "ccc-guest-helper.heartbeat.txt", "ccc-guest-helper-bootstrap.ready.txt"];
        mkdirSync(downloads, { recursive: true });
        for (const name of [...left, "report.txt"]) writeFileSync(join(downloads, name), "last run");
        let foundAtLaunch: string[] | null = null;
        let listCalls = 0;
        const commandRunner = vi.fn((command) => {
            if (command.provider === "wsb" && command.args?.[0] === "list") {
                listCalls += 1;
                const ids = listCalls === 1 ? [foreignSandboxId] : [foreignSandboxId, runtimeSandboxId];
                return { mode: "exec", provider: "wsb", status: 0, stdout: JSON.stringify({ WindowsSandboxEnvironments: ids.map((Id) => ({ Id })) }), stderr: "" };
            }
            if (command.provider === "powershell" && command.mode === "exec") {
                return { mode: command.mode, provider: command.provider, status: 0, stdout: "[101,202]", stderr: "" };
            }
            if (command.provider === "wsb" && command.args?.[0] === "start") foundAtLaunch = readdirSync(downloads);
            if (command.provider === "powershell") {
                mkdirSync(join(windowsRoot, "win-registered", "downloads"), { recursive: true });
                writeFileSync(join(windowsRoot, "win-registered", "downloads", "ccc-minimize-watchdog.result.txt"), "minimized");
                return { mode: command.mode, provider: command.provider, status: 0, pid: 99999995, stdout: "", stderr: "" };
            }
            return { mode: command.mode, provider: command.provider, status: 0, stdout: "", stderr: "" };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-windows-registration-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { wsb: "wsb" },
            commandRunner,
            platform: "win32",
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const started = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_start", deviceId: "win-registered", dryRun: false },
                }),
            });
            expect(started.status).toBe(200);
            const startedBody = await started.json();
            expect(foundAtLaunch).toEqual(["report.txt"]);
            expect(startedBody.result.execution.command).toEqual({ mode: "exec", provider: "wsb", status: 0, stdout: "", stderr: "" });
            expect(startedBody.result.minimizeWatchdog).toEqual({ mode: "detached", provider: "powershell", status: 0, pid: 99999995, stdout: "", stderr: "" });
            expect(startedBody.result.minimizeConfirmation).toEqual({ mode: "exec", provider: "windows-sandbox-window", status: 0, stdout: "minimized", stderr: "" });
            expect(commandRunner).toHaveBeenNthCalledWith(1, expect.objectContaining({
                provider: "wsb",
                args: ["list", "--raw"],
            }), expect.any(Object));
            expect(commandRunner).toHaveBeenNthCalledWith(2, expect.objectContaining({
                mode: "exec",
                provider: "powershell",
                executable: "powershell.exe",
            }), expect.any(Object));
            expect(commandRunner).toHaveBeenNthCalledWith(3, expect.objectContaining({
                provider: "wsb",
                args: ["start", "--id", sandboxId, "--config", "<Configuration>registered</Configuration>"],
            }), expect.any(Object));
            expect(commandRunner).toHaveBeenNthCalledWith(4, expect.objectContaining({
                provider: "wsb",
                args: ["list", "--raw"],
            }), expect.any(Object));
            expect(commandRunner).toHaveBeenNthCalledWith(5, expect.objectContaining({
                mode: "detached",
                provider: "powershell",
                executable: "powershell.exe",
            }), expect.any(Object));
            const watchdogCommand = commandRunner.mock.calls[4][0];
            const watchdogScript = Buffer.from(watchdogCommand.args[6], "base64").toString("utf16le");
            expect(watchdogScript).toContain("$BaselineHandles = @(101,202)");
            expect(commandRunner).not.toHaveBeenCalledWith(expect.objectContaining({
                provider: "wsb",
                args: ["stop", "--id", foreignSandboxId],
            }), expect.any(Object));
            const state = JSON.parse(readFileSync(join(windowsRoot, "devices.json"), "utf8")) as { devices: Array<{ id: string; status: string; minimized?: boolean; minimizeConfirmed?: boolean; minimizeWatchdog?: { pid?: number } }> };
            expect(state.devices[0]).toEqual(expect.objectContaining({
                id: "win-registered",
                status: "running",
                minimized: true,
                minimizeConfirmed: true,
                sandboxId: runtimeSandboxId,
                requestedSandboxId: sandboxId,
                minimizeWatchdog: expect.objectContaining({ pid: 99999995 }),
            }));
            const lock = JSON.parse(readFileSync(join(process.env.HOME!, ".ccc/devices/host-locks/windows-sandbox.json"), "utf8")) as { sandboxId: string; requestedSandboxId: string };
            expect(lock).toEqual(expect.objectContaining({ sandboxId: runtimeSandboxId, requestedSandboxId: sandboxId }));

            const stopped = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_stop", deviceId: "win-registered", dryRun: false },
                }),
            });
            expect(stopped.status).toBe(200);
            expect(await stopped.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    device: expect.objectContaining({ status: "stopped", minimizeWatchdog: null }),
                    auxiliaryCleanup: expect.objectContaining({
                        minimizeWatchdog: expect.objectContaining({
                            cleared: true,
                            cancellation: expect.objectContaining({
                                ok: true,
                                cancelPath: expect.stringContaining("ccc-minimize-watchdog.cancel"),
                            }),
                        }),
                    }),
                }),
            }));
            const stoppedState = JSON.parse(readFileSync(join(windowsRoot, "devices.json"), "utf8")) as { devices: Array<{ status: string; minimizeWatchdog: unknown }> };
            expect(stoppedState.devices[0]).toEqual(expect.objectContaining({ status: "stopped", minimizeWatchdog: null }));
            expect(existsSync(join(windowsRoot, "win-registered", "downloads", "ccc-minimize-watchdog.cancel"))).toBe(true);
            expect(existsSync(join(process.env.HOME!, ".ccc/devices/host-locks/windows-sandbox.json"))).toBe(false);
            const deleted = await fetch(endpoint, {
                method: "POST", headers,
                body: JSON.stringify({ method: "broker.command.invoke", params: {
                    backend: "windows-sandbox", command: "device_delete", deviceId: "win-registered", confirmDestructive: true,
                } }),
            });
            expect(deleted.status).toBe(200);
            const deletedBody = await deleted.json();
            expect(deletedBody.result.device).toBeNull();
            expect(deletedBody.result.execution).toEqual({
                mode: "noop", providerExecution: "executed", mutatesHost: true,
                command: { mode: "noop", provider: "wsb", status: 0, stdout: "", stderr: "" },
            });
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("recovers a stopped Windows record from its matching broker singleton lock", async () => {
        const cwd = "/project/broker-windows-stopped-runtime-recovery";
        const ownerId = deviceLabOwnerId(cwd);
        const deviceId = "win-stopped-runtime-recovery";
        const sandboxId = "12345678-1234-4234-9234-1234567890ac";
        writeBrokerDevices(ownerId, "windows", [
            { id: deviceId, backend: "windows-sandbox", status: "stopped", authority: "host-broker" },
        ]);
        let bootId: string;
        try {
            bootId = readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim();
        } catch {
            bootId = `${hostname()}:${Math.floor((Date.now() - uptime() * 1000) / 1000)}`;
        }
        const lockPath = join(process.env.HOME!, ".ccc/devices/host-locks/windows-sandbox.json");
        mkdirSync(dirname(lockPath), { recursive: true });
        writeFileSync(lockPath, JSON.stringify({
            provider: "windows-sandbox",
            host: hostname(),
            bootId,
            ownerId,
            deviceId,
            sandboxId,
            claimId: "abcdef0123456789abcdef0123456789",
            pid: process.pid,
            acquiredAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        }));
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            status: 0,
            stdout: "",
            stderr: "",
        }));
        const server = createDeviceBrokerServer({
            cwd,
            host: "127.0.0.1",
            port: 0,
            providerPaths: { wsb: "wsb" },
            commandRunner,
            platform: "win32",
        });
        const baseUrl = await listen(server);
        try {
            const stopped = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_stop", deviceId, dryRun: false },
                }),
            });
            expect(stopped.status).toBe(200);
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({
                provider: "wsb",
                args: ["stop", "--id", sandboxId],
            }), expect.any(Object));
            expect(existsSync(lockPath)).toBe(false);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("blocks Windows Sandbox start before claiming a preexisting requested runtime", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-windows-no-new-runtime-test");
        const windowsRoot = backendRoot(ownerId, "windows");
        const configPath = join(windowsRoot, "no-new-runtime.wsb");
        const foreignSandboxId = "12345678-1234-4234-9234-1234567890ee";
        mkdirSync(windowsRoot, { recursive: true });
        writeFileSync(configPath, "<Configuration>no new runtime</Configuration>");
        writeBrokerDevices(ownerId, "windows", [
            { id: "win-no-new-runtime", backend: "windows-sandbox", status: "stopped", configPath, sandboxId: foreignSandboxId, minimized: true },
        ]);
        const commandRunner = vi.fn((command) => {
            if (command.provider === "wsb" && command.args?.[0] === "list") {
                return { mode: "exec", provider: "wsb", status: 0, stdout: JSON.stringify({ WindowsSandboxEnvironments: [{ Id: foreignSandboxId }] }), stderr: "" };
            }
            if (command.provider === "powershell" && command.mode === "exec") {
                return { mode: command.mode, provider: command.provider, status: 0, stdout: "[404]", stderr: "" };
            }
            return { mode: command.mode, provider: command.provider, status: 0, stdout: "", stderr: "" };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-windows-no-new-runtime-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { wsb: "wsb" },
            commandRunner,
            platform: "win32",
        });
        const baseUrl = await listen(server);
        try {
            const started = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_start", deviceId: "win-no-new-runtime", dryRun: false },
                }),
            });
            expect(started.status).toBe(502);
            expect(await started.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "windows-sandbox-runtime-already-present",
                detail: expect.stringContaining("existed before launch; no new owned runtime appeared"),
                result: expect.objectContaining({
                    invoked: false,
                    execution: expect.objectContaining({ mode: "preflight", providerExecution: "blocked", mutatesHost: false }),
                }),
            }));
            expect(commandRunner).not.toHaveBeenCalledWith(expect.objectContaining({
                provider: "wsb",
                args: expect.arrayContaining(["start"]),
            }), expect.any(Object));
            expect(commandRunner).not.toHaveBeenCalledWith(expect.objectContaining({
                provider: "wsb",
                args: ["stop", "--id", foreignSandboxId],
            }), expect.any(Object));
            expect(commandRunner).not.toHaveBeenCalledWith(expect.objectContaining({
                mode: "detached",
                provider: "powershell",
            }), expect.any(Object));
            const state = JSON.parse(readFileSync(join(windowsRoot, "devices.json"), "utf8")) as { devices: Array<{ status: string; sandboxId: string }> };
            expect(state.devices[0]).toEqual(expect.objectContaining({ status: "stopped", sandboxId: foreignSandboxId }));
            expect(existsSync(join(process.env.HOME!, ".ccc/devices/host-locks/windows-sandbox.json"))).toBe(false);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("keeps a registered Windows Sandbox running when its minimize watchdog cannot start", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-windows-watchdog-failure-test");
        const windowsRoot = backendRoot(ownerId, "windows");
        const configPath = join(windowsRoot, "watchdog-failure.wsb");
        const sandboxId = "12345678-1234-4234-9234-1234567890dd";
        mkdirSync(windowsRoot, { recursive: true });
        writeFileSync(configPath, "<Configuration>watchdog failure</Configuration>");
        writeBrokerDevices(ownerId, "windows", [
            { id: "win-watchdog-failure", backend: "windows-sandbox", status: "stopped", configPath, sandboxId, minimized: true },
        ]);
        let listCalls = 0;
        const commandRunner = vi.fn((command) => {
            if (command.provider === "powershell" && command.mode === "detached") {
                return { mode: command.mode, provider: command.provider, status: null, error: "powershell unavailable", stdout: "", stderr: "" };
            }
            if (command.provider === "powershell") {
                return { mode: command.mode, provider: command.provider, status: 0, stdout: "[]", stderr: "" };
            }
            if (command.provider === "wsb" && command.args?.[0] === "list") {
                listCalls += 1;
                const environments = listCalls === 1 ? [] : [{ Id: sandboxId }];
                return { mode: "exec", provider: "wsb", status: 0, stdout: JSON.stringify({ WindowsSandboxEnvironments: environments }), stderr: "" };
            }
            return { mode: command.mode, provider: command.provider, status: 0, stdout: "", stderr: "" };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-windows-watchdog-failure-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { wsb: "wsb" },
            commandRunner,
            platform: "win32",
        });
        const baseUrl = await listen(server);
        try {
            const started = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_start", deviceId: "win-watchdog-failure", dryRun: false },
                }),
            });
            expect(started.status).toBe(200);
            const body = await started.json();
            const watchdogReceipt = { mode: "detached", provider: "powershell", status: null, error: "powershell unavailable", stdout: "", stderr: "" };
            expect(body.result.minimizeWatchdog).toEqual(watchdogReceipt);
            expect(body.result.minimizeConfirmation).toEqual(watchdogReceipt);
            expect(body).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    device: expect.objectContaining({
                        status: "running",
                        minimizeConfirmed: false,
                        minimizeWarning: "powershell unavailable",
                    }),
                    minimizeWatchdog: expect.objectContaining({ status: null, error: "powershell unavailable" }),
                }),
            }));
            expect(commandRunner).not.toHaveBeenCalledWith(expect.objectContaining({
                provider: "wsb",
                args: ["stop", "--id", sandboxId],
            }), expect.any(Object));
            const state = JSON.parse(readFileSync(join(windowsRoot, "devices.json"), "utf8")) as { devices: Array<{ status: string; minimizeConfirmed: boolean }> };
            expect(state.devices[0]).toEqual(expect.objectContaining({ status: "running", minimizeConfirmed: false }));
            expect(existsSync(join(process.env.HOME!, ".ccc/devices/host-locks/windows-sandbox.json"))).toBe(true);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("retains ambiguous Windows registration evidence without adopting or stopping an unrelated runtime", async () => {
        const cwd = "/project/broker-windows-registration-ambiguous";
        const ownerId = deviceLabOwnerId(cwd), deviceId = "win-ambiguous";
        const windowsRoot = backendRoot(ownerId, "windows"), configPath = join(windowsRoot, "ambiguous.wsb");
        const sandboxId = "12345678-1234-4234-9234-1234567890aa";
        const observedIds = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
        mkdirSync(windowsRoot, { recursive: true });
        writeFileSync(configPath, "<Configuration>ambiguous</Configuration>");
        writeBrokerDevices(ownerId, "windows", [{ id: deviceId, backend: "windows-sandbox", status: "stopped", configPath, sandboxId, minimized: false }]);
        let launched = false;
        const commandRunner = vi.fn((command) => {
            if (command.provider === "wsb" && command.args?.[0] === "start") launched = true;
            return { mode: command.mode, provider: command.provider, status: 0, stdout: command.args?.[0] === "list" ? JSON.stringify({ WindowsSandboxEnvironments: (launched ? observedIds : []).map(Id => ({ Id })) }) : "", stderr: "" };
        });
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, platform: "win32", providerPaths: { wsb: "wsb" }, commandRunner });
        try {
            const baseUrl = await listen(server);
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), { method: "POST", headers: ownerRpcHeaders(ownerId), body: JSON.stringify({ method: "broker.command.invoke", params: { backend: "windows-sandbox", command: "device_start", deviceId, dryRun: false } }) });
            expect(response.status).toBe(502);
            const payload = await response.json();
            expect(payload.ok).toBe(false);
            expect(JSON.stringify(payload)).toContain("ambiguous runtimes");
            for (const id of observedIds) expect(JSON.stringify(payload)).toContain(id);
            expect(payload.result.execution.command.registration).toEqual({
                mode: "exec", provider: "wsb", status: 0,
                stdout: JSON.stringify({ WindowsSandboxEnvironments: observedIds.map(Id => ({ Id })) }), stderr: "",
                error: `Windows Sandbox launch produced ambiguous runtimes: ${observedIds.join(", ")}`,
            });
            expect(commandRunner.mock.calls.some(([command]) => command.provider === "wsb" && command.args?.[0] === "stop")).toBe(false);
            const state = JSON.parse(readFileSync(join(windowsRoot, "devices.json"), "utf8")) as { devices: Array<{ id: string; status: string; sandboxId: string }> };
            expect(state.devices[0]).toMatchObject({ id: deviceId, status: "stopped", sandboxId });
            const lock = JSON.parse(readFileSync(join(process.env.HOME!, ".ccc/devices/host-locks/windows-sandbox.json"), "utf8"));
            expect(lock).toMatchObject({ ownerId, deviceId, sandboxId });
        } finally { await close(server); cleanupOwner(ownerId); }
    });

    it("reconstructs only the native registration timeout fields and retains the Sandbox claim", async () => {
        const cwd = "/project/broker-windows-registration-timeout", ownerId = deviceLabOwnerId(cwd);
        const deviceId = "win-registration-timeout", sandboxId = "12345678-1234-4234-9234-1234567890af";
        const root = backendRoot(ownerId, "windows"), configPath = join(root, "timeout.wsb");
        mkdirSync(root, { recursive: true });
        writeFileSync(configPath, "<Configuration>registration timeout</Configuration>");
        writeBrokerDevices(ownerId, "windows", [{ id: deviceId, backend: "windows-sandbox", status: "stopped", configPath, sandboxId, minimized: false }]);
        const before = readFileSync(join(root, "devices.json"), "utf8");
        const realNow = performance.now.bind(performance);
        let clockOffset = 0, lists = 0;
        const clock = vi.spyOn(performance, "now").mockImplementation(() => realNow() + clockOffset);
        const commandRunner = vi.fn((command) => {
            if (command.provider === "wsb" && command.args?.[0] === "list") {
                if (++lists === 1) return { ...command, status: 0, stdout: "[]", stderr: "" };
                clockOffset += 60001;
                return { ...command, executable: "/native/wsb", args: ["native-argv"], status: 17, signal: "SIGTERM",
                    stdout: "native list stdout", stderr: "native list stderr", timedOut: true, outputLimitExceeded: true,
                    pid: 2718, input: "native list input", error: "native list error" };
            }
            return { ...command, status: 0, stdout: "native launch stdout", stderr: "" };
        });
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, platform: "win32", providerPaths: { wsb: "wsb" }, commandRunner });
        try {
            const base = await listen(server);
            const response = await fetch(ownerRpcEndpoint(base, ownerId), { method: "POST", headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({ method: "broker.command.invoke", params: {
                    backend: "windows-sandbox", command: "device_start", deviceId, dryRun: false,
                } }) });
            expect(response.status).toBe(502);
            const body = await response.json();
            expect(body).toMatchObject({ ok: false, error: "provider-command-failed", result: {
                device: { status: "stopped" }, execution: { mode: "exec", providerExecution: "executed", mutatesHost: true },
            } });
            expect(body.result.execution.command.registration).toEqual({
                mode: "exec", provider: "wsb", executable: "wsb", args: ["list", "--raw"],
                status: 17, signal: "SIGTERM", stdout: "native list stdout", stderr: "native list stderr", timedOut: true,
                error: `No new Windows Sandbox runtime for ${sandboxId} appeared in wsb list within 60000ms`,
            });
            expect(body.result.execution.command).toMatchObject({ macosBoot: null, androidBoot: null });
            expect(lists).toBe(2);
            expect(commandRunner.mock.calls.filter(([command]) => command.args?.[0] === "start")).toHaveLength(1);
            expect(commandRunner.mock.calls.some(([command]) => command.args?.[0] === "stop" || command.provider === "powershell")).toBe(false);
            expect(readFileSync(join(root, "devices.json"), "utf8")).toBe(before);
            expect(JSON.parse(readFileSync(join(process.env.HOME!, ".ccc/devices/host-locks/windows-sandbox.json"), "utf8"))).toMatchObject({ ownerId, deviceId, sandboxId });
        } finally { clock.mockRestore(); await close(server); cleanupOwner(ownerId); }
    });

    it.each(["device_stop", "device_delete"] as const)("preserves a Windows successor published during %s", async commandName => {
        const cwd = `/project/broker-windows-successor-${commandName}`;
        const ownerId = deviceLabOwnerId(cwd), deviceId = "win-successor";
        const sandboxId = "12345678-1234-4234-9234-1234567890cc";
        const successorClaimId = "abcdef0123456789abcdef0123456789";
        const successor = { id: deviceId, backend: "windows-sandbox", status: "running", sandboxId, singletonClaimId: successorClaimId, lifecycle: { runtimeId: "new-operation", operation: "start" }, successor: true };
        writeBrokerDevices(ownerId, "windows", [{ id: deviceId, backend: "windows-sandbox", status: "running", sandboxId }]);
        const lockPath = join(process.env.HOME!, ".ccc/devices/host-locks/windows-sandbox.json");
        let bootId: string;
        try { bootId = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(); }
        catch { bootId = `${hostname()}:${Math.floor((Date.now() - uptime() * 1000) / 1000)}`; }
        mkdirSync(dirname(lockPath), { recursive: true });
        writeFileSync(lockPath, JSON.stringify({ provider: "windows-sandbox", host: hostname(), bootId, ownerId, deviceId, sandboxId, claimId: "1234567890abcdef1234567890abcdef", pid: process.pid, acquiredAt: new Date().toISOString(), updatedAt: new Date().toISOString() }));
        let successorLock: unknown;
        const commandRunner = vi.fn(command => {
            if (command.provider === "wsb" && command.args?.[0] === "stop") {
                writeBrokerDevices(ownerId, "windows", [successor]);
                if (existsSync(lockPath)) {
                    successorLock = { ...JSON.parse(readFileSync(lockPath, "utf8")), claimId: successorClaimId };
                    writeFileSync(lockPath, JSON.stringify(successorLock));
                }
            }
            return { mode: command.mode, provider: command.provider, status: 0, stdout: "", stderr: "" };
        });
        const artifactCleaner = vi.fn(() => ({ ok: true, removed: false, deviceRoot: join(backendRoot(ownerId, "windows"), deviceId) }));
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, platform: "win32", providerPaths: { wsb: "wsb" }, commandRunner, windowsDeviceArtifactCleaner: artifactCleaner });
        try {
            const baseUrl = await listen(server);
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), { method: "POST", headers: ownerRpcHeaders(ownerId), body: JSON.stringify({ method: "broker.command.invoke", params: { backend: "windows-sandbox", command: commandName, deviceId, dryRun: false } }) });
            expect(response.status).toBe(409);
            expect(await response.json()).toMatchObject({ ok: false, error: "owner-device-state-conflict" });
            const state = JSON.parse(readFileSync(join(backendRoot(ownerId, "windows"), "devices.json"), "utf8"));
            expect(state.devices).toEqual([successor]);
            expect(artifactCleaner).not.toHaveBeenCalled();
            expect(successorLock).toBeDefined();
            expect(JSON.parse(readFileSync(lockPath, "utf8"))).toEqual(successorLock);
        } finally { await close(server); cleanupOwner(ownerId); }
    });

    it("refuses Windows stop when a broker-owned watchdog cancellation marker cannot be written", async () => {
        const cwd = "/project/broker-windows-watchdog-cleanup-refusal";
        const ownerId = deviceLabOwnerId(cwd), deviceId = "win-watchdog-refusal";
        const sandboxId = "12345678-1234-4234-9234-1234567890cc";
        const watchdog = { pid: 17, processOwner: "host-broker", startedBy: "broker.windows-sandbox.minimize-watchdog" };
        writeBrokerDevices(ownerId, "windows", [{ id: deviceId, backend: "windows-sandbox", status: "running", sandboxId, minimizeWatchdog: watchdog }]);
        mkdirSync(join(backendRoot(ownerId, "windows"), deviceId, "downloads", "ccc-minimize-watchdog.cancel"), { recursive: true });
        const commandRunner = vi.fn(command => ({ mode: command.mode, provider: command.provider, status: 0, stdout: "", stderr: "" }));
        const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, platform: "win32", providerPaths: { wsb: "wsb" }, commandRunner });
        try {
            const baseUrl = await listen(server);
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), { method: "POST", headers: ownerRpcHeaders(ownerId), body: JSON.stringify({ method: "broker.command.invoke", params: { backend: "windows-sandbox", command: "device_stop", deviceId, dryRun: false } }) });
            expect(response.status).toBe(502);
            expect(await response.json()).toMatchObject({ ok: false, error: "auxiliary-runtime-cleanup-failed", result: { invoked: false, auxiliaryCleanup: { ok: false, minimizeWatchdog: { cleared: false, cancellation: { ok: false } } } } });
            expect(commandRunner).not.toHaveBeenCalled();
            const state = JSON.parse(readFileSync(join(backendRoot(ownerId, "windows"), "devices.json"), "utf8"));
            expect(state.devices[0]).toMatchObject({ status: "running", minimizeWatchdog: watchdog });
        } finally { await close(server); cleanupOwner(ownerId); }
    });

    it("validates lifecycle command params and keeps plans owner scoped", async () => {
        const ownerA = deviceLabOwnerId("/project/broker-command-guard-test");
        const ownerBPath = "/project/broker-command-guard-foreign-test";
        const ownerB = deviceLabOwnerId(ownerBPath);
        registerDeviceBrokerOwner(ownerBPath);
        const server = createDeviceBrokerServer({ cwd: "/project/broker-command-guard-test", host: "127.0.0.1", port: 0 });
        const baseUrl = await listen(server);
        const endpointA = ownerRpcEndpoint(baseUrl, ownerA);
        const endpointB = ownerRpcEndpoint(baseUrl, ownerB);
        const headersA = ownerRpcHeaders(ownerA);
        const headersB = ownerRpcHeaders(ownerB);
        try {
            writeBrokerDevices(ownerA, "windows", [{ id: "win-owned", status: "stopped", backend: "windows-sandbox" }]);

            const foreignPlan = await fetch(endpointB, {
                method: "POST",
                headers: headersB,
                body: JSON.stringify({
                    method: "broker.command.plan",
                    params: { backend: "windows-sandbox", command: "device_delete", deviceId: "win-owned" },
                }),
            });
            expect(foreignPlan.status).toBe(404);
            expect(await foreignPlan.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "owner-device-not-found",
                ownerId: ownerB,
            }));

            const invalidBackend = await fetch(endpointA, {
                method: "POST",
                headers: headersA,
                body: JSON.stringify({
                    method: "broker.command.plan",
                    params: { backend: "unknown", command: "device_start", deviceId: "win-owned" },
                }),
            });
            expect(invalidBackend.status).toBe(400);
            expect(await invalidBackend.json()).toEqual(expect.objectContaining({ ok: false, error: "invalid-command-backend" }));

            const invalidCommand = await fetch(endpointA, {
                method: "POST",
                headers: headersA,
                body: JSON.stringify({
                    method: "broker.command.plan",
                    params: { backend: "windows-sandbox", command: "device_exec", deviceId: "win-owned" },
                }),
            });
            expect(invalidCommand.status).toBe(400);
            expect(await invalidCommand.json()).toEqual(expect.objectContaining({ ok: false, error: "unsupported-lifecycle-command" }));

            const invalidDeviceId = await fetch(endpointA, {
                method: "POST",
                headers: headersA,
                body: JSON.stringify({
                    method: "broker.command.plan",
                    params: { backend: "windows-sandbox", command: "device_start", deviceId: "../win-owned" },
                }),
            });
            expect(invalidDeviceId.status).toBe(400);
            expect(await invalidDeviceId.json()).toEqual(expect.objectContaining({ ok: false, error: "invalid-device-id" }));
        } finally {
            await close(server);
            cleanupOwner(ownerA);
            cleanupOwner(ownerB);
        }
    });

    it("builds provider command plans for each device backend and reports missing metadata", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-provider-plan-test");
        const iosSimulatorName = `ccc-${ownerId}-ios-sim`;
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args,
            status: 0,
            stdout: command.provider === "xcrun" && command.args?.join(" ") === "simctl list devices -j"
                ? JSON.stringify({ devices: { runtime: [
                    { name: iosSimulatorName, udid: "SIM-UDID", state: "Shutdown" },
                    { name: "foreign-simulator", udid: "FOREIGN-SIM-UDID", state: "Shutdown" },
                ] } })
                : "",
            stderr: "",
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-provider-plan-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: {
                adb: "/fake/adb",
                xcrun: "/fake/xcrun",
                wsb: "/fake/wsb",
                tart: "/fake/tart",
            },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const windowsConfigPath = join(backendRoot(ownerId, "windows"), "win.wsb");
            const externalWindowsConfigPath = join(process.env.HOME!, "external-win.wsb");
            mkdirSync(dirname(windowsConfigPath), { recursive: true });
            writeFileSync(windowsConfigPath, "<Configuration><Networking>Disabled</Networking></Configuration>");
            writeFileSync(externalWindowsConfigPath, "host-secret-configuration");
            writeBrokerDevices(ownerId, "android-device", [{ id: "android-real", serial: "real-serial" }]);
            writeBrokerDevices(ownerId, "ios", [
                { id: "ios-sim", simulatorName: iosSimulatorName, udid: "SIM-UDID" },
                { id: "ios-forged", simulatorName: `ccc-${ownerId}-forged`, udid: "FOREIGN-SIM-UDID" },
            ]);
            writeBrokerDevices(ownerId, "ios-device", [{ id: "ios-real", udid: "REAL-UDID" }]);
            writeBrokerDevices(ownerId, "windows", [
                { id: "win", configPath: windowsConfigPath, sandboxId: "12345678-1234-4234-9234-1234567890ab" },
                { id: "win-external", configPath: externalWindowsConfigPath, sandboxId: "12345678-1234-4234-9234-1234567890ac" },
                { id: "win-missing", status: "running", privateRoot: "private-sandbox-root", ssh: { password: "sandbox-private-password" } },
            ]);
            writeBrokerDevices(ownerId, "macos", [
                { id: "mac", provider: "tart", providerInstance: `ccc-${ownerId}-mac`, privateRoot: "private-macos-root", ssh: { password: "macos-private-password" } },
                { id: "mac-missing", provider: "tart" },
                { id: "mac-unsafe", provider: "/tmp/unsafe-provider", providerInstance: `ccc-${ownerId}-mac` },
            ]);

            const cases = [
                { backend: "android-device", command: "device_status", deviceId: "android-real", provider: "adb", args: ["-s", "real-serial", "get-state"] },
                { backend: "ios-simulator", command: "device_stop", deviceId: "ios-sim", provider: "xcrun", args: ["simctl", "shutdown", "SIM-UDID"] },
                { backend: "ios-device", command: "device_status", deviceId: "ios-real", provider: "xcrun", args: ["devicectl", "device", "info", "details", "--device", "REAL-UDID"] },
                { backend: "windows-sandbox", command: "device_start", deviceId: "win", provider: "wsb", args: ["start", "--id", "12345678-1234-4234-9234-1234567890ab", "--config", "<Configuration><Networking>Disabled</Networking></Configuration>"] },
                { backend: "macos-vm", command: "device_stop", deviceId: "mac", provider: "tart", args: ["stop", `ccc-${ownerId}-mac`] },
            ];
            for (const item of cases) {
                const response = await fetch(endpoint, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({ method: "broker.command.plan", params: item }),
                });
                expect(response.status).toBe(200);
                const body = await response.json() as { result: { providerCommand: { provider: string; executable: string; args: string[] } } };
                expect(body.result.providerCommand).toEqual(expect.objectContaining({
                    provider: item.provider,
                    executable: `/fake/${item.provider}`,
                    args: item.args,
                }));
            }

            const forged = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "ios-simulator", command: "device_start", deviceId: "ios-forged" },
                }),
            });
            expect(forged.status).toBe(400);
            expect(await forged.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "ios-simulator-owner-identity-mismatch",
            }));
            expect(commandRunner).not.toHaveBeenCalledWith(expect.objectContaining({
                args: ["simctl", "boot", "FOREIGN-SIM-UDID"],
            }), expect.anything());

            const externalConfig = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_start", deviceId: "win-external", dryRun: false },
                }),
            });
            expect(externalConfig.status).toBe(400);
            expect(await externalConfig.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "invalid-provider-metadata",
                missing: ["owner-scoped configPath"],
            }));
            expect(readFileSync(externalWindowsConfigPath, "utf8")).toBe("host-secret-configuration");

            const callsBeforeMissingSandbox = commandRunner.mock.calls.length;
            const missingSandbox = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({ method: "broker.command.invoke", params: {
                    backend: "windows-sandbox", command: "device_stop", deviceId: "win-missing", dryRun: false,
                } }),
            });
            expect(missingSandbox.status).toBe(400);
            const missingSandboxBody = await missingSandbox.json();
            expect(missingSandboxBody).toMatchObject({
                ok: false, error: "missing-provider-metadata", missing: ["sandboxId GUID"],
                plan: { device: { id: "win-missing", ssh: { passwordConfigured: true } } },
            });
            expect(JSON.stringify(missingSandboxBody)).not.toContain("sandbox-private-password");
            expect(JSON.stringify(missingSandboxBody)).not.toContain("private-sandbox-root");
            expect(commandRunner.mock.calls).toHaveLength(callsBeforeMissingSandbox);

            for (const command of ["device_start", "device_status"]) {
                const preview = await fetch(endpoint, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({ method: "broker.command.invoke", params: {
                        backend: "macos-vm", command, deviceId: "mac", dryRun: true,
                    } }),
                });
                expect(preview.status).toBe(200);
                const previewBody = await preview.json();
                expect(previewBody).toMatchObject({ ok: true, result: {
                    invoked: false, dryRun: true, device: { id: "mac", ssh: { passwordConfigured: true } },
                    execution: { mode: "dry-run", mutatesHost: false },
                } });
                expect(JSON.stringify(previewBody)).not.toContain("macos-private-password");
                expect(JSON.stringify(previewBody)).not.toContain("private-macos-root");
            }
            expect(commandRunner.mock.calls).toHaveLength(callsBeforeMissingSandbox);

            const missing = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.plan",
                    params: { backend: "macos-vm", command: "device_start", deviceId: "android-real" },
                }),
            });
            expect(missing.status).toBe(404);
            expect(await missing.json()).toEqual(expect.objectContaining({ ok: false, error: "owner-device-not-found" }));

            const missingMetadata = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "macos-vm", command: "device_start", deviceId: "mac-missing", dryRun: false },
                }),
            });
            expect(missingMetadata.status).toBe(400);
            expect(await missingMetadata.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "missing-provider-metadata",
                missing: ["providerInstance"],
            }));

            const deleteMissingMetadata = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "macos-vm", command: "device_delete", deviceId: "mac-missing", force: true, dryRun: false },
                }),
            });
            expect(deleteMissingMetadata.status).toBe(200);
            const deleteMissingBody = await deleteMissingMetadata.json() as { ok: boolean; result: { device: unknown; execution: { providerExecution: string; command?: { mode?: string; provider?: string } } } };
            expect(deleteMissingBody.ok).toBe(true);
            expect(deleteMissingBody.result.device).toBeNull();
            expect(deleteMissingBody.result.execution.providerExecution).toBe("executed");
            expect(deleteMissingBody.result.execution.command).toEqual(expect.objectContaining({
                mode: "noop",
                provider: "host-broker-state",
            }));
            expect(deleteMissingBody.result.execution.command).toEqual({
                mode: "noop", provider: "host-broker-state", status: 0, stdout: "", stderr: "",
            });

            const unsafeProvider = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "macos-vm", command: "device_start", deviceId: "mac-unsafe", dryRun: false },
                }),
            });
            expect(unsafeProvider.status).toBe(400);
            expect(await unsafeProvider.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "unsupported-provider-command",
                missing: ["provider"],
            }));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    // Real /bin/sh executable integration; cross-platform runner contracts are tested above.
    it.skipIf(process.platform === "win32")("bounds default provider execution output, reports timeouts, and preserves state on failures", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-provider-failure-test");
        const ownerStateRoot = ownerRoot(ownerId);
        const windowsRoot = backendRoot(ownerId, "windows");
        const fakeWsb = join(ownerStateRoot, "fake-wsb");
        mkdirSync(windowsRoot, { recursive: true });
        writeFileSync(fakeWsb, [
            "#!/bin/sh",
            "case \"$5\" in",
            "  *slow*) sleep 1; exit 0 ;;",
            "  *loud*) head -c 40000 /dev/zero | tr \"\\0\" x; exit 7 ;;",
            "  *) echo provider failed >&2; exit 9 ;;",
            "esac",
            "",
        ].join("\n"));
        chmodSync(fakeWsb, 0o755);
        const failConfigPath = join(windowsRoot, "fail.wsb");
        const loudConfigPath = join(windowsRoot, "loud.wsb");
        const slowConfigPath = join(windowsRoot, "slow.wsb");
        writeFileSync(failConfigPath, "<Configuration>fail</Configuration>");
        writeFileSync(loudConfigPath, "<Configuration>loud</Configuration>");
        writeFileSync(slowConfigPath, "<Configuration>slow</Configuration>");
        writeBrokerDevices(ownerId, "windows", [
            { id: "win-fail", backend: "windows-sandbox", status: "stopped", configPath: failConfigPath, sandboxId: "12345678-1234-4234-9234-1234567890ab" },
            { id: "win-loud", backend: "windows-sandbox", status: "stopped", configPath: loudConfigPath, sandboxId: "12345678-1234-4234-9234-1234567890ac" },
            { id: "win-slow", backend: "windows-sandbox", status: "stopped", configPath: slowConfigPath, sandboxId: "12345678-1234-4234-9234-1234567890ad" },
        ]);

        const server = createDeviceBrokerServer({
            cwd: "/project/broker-provider-failure-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { wsb: fakeWsb },
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const failed = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_start", deviceId: "win-fail", dryRun: false },
                }),
            });
            expect(failed.status).toBe(502);
            const failedBody = await failed.json();
            expect(failedBody).toEqual(expect.objectContaining({
                ok: false,
                error: "provider-command-failed",
                result: expect.objectContaining({
                    device: expect.objectContaining({ id: "win-fail", status: "stopped" }),
                    execution: expect.objectContaining({
                        mutatesHost: false,
                        command: expect.objectContaining({
                            status: 9,
                            stderr: expect.stringContaining("provider failed"),
                        }),
                    }),
                }),
            }));
            expect(JSON.stringify(failedBody)).not.toContain("avdRoot");

            const loudServer = createDeviceBrokerServer({
                cwd: "/project/broker-provider-output-test",
                host: "127.0.0.1",
                port: 0,
                providerPaths: { wsb: fakeWsb },
            });
            const loudBaseUrl = await listen(loudServer);
            try {
                const loud = await fetch(`${loudBaseUrl}/v1/owners/${ownerId}/rpc`, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({
                        method: "broker.command.invoke",
                        params: { backend: "windows-sandbox", command: "device_start", deviceId: "win-loud", dryRun: false },
                    }),
                });
                expect(loud.status).toBe(502);
                const loudBody = await loud.json() as { result: { execution: { command: { stdout: string; error?: string; timedOut?: boolean } } } };
                expect(loudBody.result.execution.command.stdout).toHaveLength(32768);
                expect(loudBody.result.execution.command.error).toContain("ENOBUFS");
                expect(loudBody.result.execution.command.timedOut).toBe(false);
            } finally {
                await close(loudServer);
            }

            const slowServer = createDeviceBrokerServer({
                cwd: "/project/broker-provider-timeout-test",
                host: "127.0.0.1",
                port: 0,
                providerPaths: { wsb: fakeWsb },
                commandTimeoutMs: 1,
            });
            const slowBaseUrl = await listen(slowServer);
            try {
                const timedOut = await fetch(`${slowBaseUrl}/v1/owners/${ownerId}/rpc`, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({
                        method: "broker.command.invoke",
                        params: { backend: "windows-sandbox", command: "device_start", deviceId: "win-slow", dryRun: false },
                    }),
                });
                expect(timedOut.status).toBe(502);
                expect(await timedOut.json()).toEqual(expect.objectContaining({
                    ok: false,
                    error: "provider-command-failed",
                    result: expect.objectContaining({
                        execution: expect.objectContaining({
                            command: expect.objectContaining({ timedOut: true }),
                        }),
                    }),
                }));
            } finally {
                await close(slowServer);
            }

            const state = JSON.parse(readFileSync(join(windowsRoot, "devices.json"), "utf8")) as { devices: Array<{ id: string; status: string }> };
            expect(state.devices).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: "win-fail", status: "stopped" }),
                expect.objectContaining({ id: "win-loud", status: "stopped" }),
                expect.objectContaining({ id: "win-slow", status: "stopped" }),
            ]));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("serializes Windows Sandbox starts with a host-wide broker lock", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-windows-singleton-test");
        const windowsRoot = backendRoot(ownerId, "windows");
        const firstConfigPath = join(windowsRoot, "first.wsb");
        const secondConfigPath = join(windowsRoot, "second.wsb");
        mkdirSync(windowsRoot, { recursive: true });
        writeFileSync(firstConfigPath, "<Configuration>first</Configuration>");
        writeFileSync(secondConfigPath, "<Configuration>second</Configuration>");
        const secondDeviceRoot = join(windowsRoot, "win-two");
        mkdirSync(secondDeviceRoot, { recursive: true });
        writeFileSync(join(secondDeviceRoot, "helper-artifact.txt"), "owned");
        writeBrokerDevices(ownerId, "windows", [
            { id: "win-one", backend: "windows-sandbox", status: "stopped", configPath: firstConfigPath },
            { id: "win-two", backend: "windows-sandbox", status: "stopped", configPath: secondConfigPath, sandboxId: "12345678-1234-4234-9234-1234567890bb", privateRoot: "private-busy-sandbox-root", ssh: { password: "busy-sandbox-private-password" } },
        ]);
        const staleLockPath = join(process.env.HOME!, ".ccc/devices/host-locks/windows-sandbox.json");
        mkdirSync(dirname(staleLockPath), { recursive: true });
        writeFileSync(staleLockPath, JSON.stringify({
            provider: "windows-sandbox",
            bootId: "previous-boot",
            ownerId: "foreign-owner",
            deviceId: "foreign-sandbox",
            sandboxId: "12345678-1234-4234-9234-1234567890ff",
        }));
        const commandRunner = vi.fn<FixtureCommandRunner>(() => ({ mode: "exec", provider: "wsb", status: 0, stdout: "", stderr: "" }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-windows-singleton-test",
            platform: "linux", // Simulated wsb CLI, without native window/session discovery.
            host: "127.0.0.1",
            port: 0,
            providerPaths: { wsb: "wsb" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const firstStart = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_start", deviceId: "win-one", dryRun: false },
                }),
            });
            expect(firstStart.status).toBe(200);
            expect(commandRunner).toHaveBeenCalledTimes(1);
            const firstStartCommand = commandRunner.mock.calls[0][0] as { args: string[]; sandboxId?: string };
            expect(firstStartCommand.args[0]).toBe("start");
            expect(firstStartCommand.args[2]).toMatch(/^[0-9a-f-]{36}$/);
            expect(firstStartCommand.sandboxId).toBe(firstStartCommand.args[2]);

            const blockedSecondStart = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_start", deviceId: "win-two", dryRun: false },
                }),
            });
            expect(blockedSecondStart.status).toBe(409);
            const blockedSecondBody = await blockedSecondStart.json();
            expect(blockedSecondBody).toEqual(expect.objectContaining({
                ok: false,
                error: "windows-sandbox-host-busy",
                detail: expect.stringContaining("Windows Sandbox is already claimed on this host"),
                lock: expect.objectContaining({ ownerId, deviceId: "win-one" }),
            }));
            expect(blockedSecondBody.plan.device.ssh).toMatchObject({ passwordConfigured: true });
            expect(JSON.stringify(blockedSecondBody)).not.toContain("busy-sandbox-private-password");
            expect(JSON.stringify(blockedSecondBody)).not.toContain("private-busy-sandbox-root");
            expect(commandRunner).toHaveBeenCalledTimes(1);

            const firstStop = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_stop", deviceId: "win-one", dryRun: false },
                }),
            });
            expect(firstStop.status).toBe(200);
            expect(commandRunner).toHaveBeenCalledTimes(2);
            expect((commandRunner.mock.calls[1][0] as { args: string[] }).args).toEqual(["stop", "--id", firstStartCommand.args[2]]);

            const secondStart = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_start", deviceId: "win-two", dryRun: false },
                }),
            });
            expect(secondStart.status).toBe(200);
            expect(commandRunner).toHaveBeenCalledTimes(3);

            const runningDelete = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_delete", deviceId: "win-two", dryRun: false },
                }),
            });
            expect(runningDelete.status).toBe(200);
            expect(await runningDelete.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    windowsDeviceArtifactCleanup: expect.objectContaining({
                        ok: true,
                        removed: true,
                        deviceRoot: secondDeviceRoot,
                    }),
                }),
            }));
            expect(commandRunner).toHaveBeenCalledTimes(4);
            expect((commandRunner.mock.calls[3][0] as { args: string[] }).args).toEqual(["stop", "--id", "12345678-1234-4234-9234-1234567890bb"]);
            expect(existsSync(secondDeviceRoot)).toBe(false);
            const state = JSON.parse(readFileSync(join(windowsRoot, "devices.json"), "utf8")) as { devices: Array<{ id: string }> };
            expect(state.devices.some((device) => device.id === "win-two")).toBe(false);

            const restartAfterDelete = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_start", deviceId: "win-one", dryRun: false },
                }),
            });
            expect(restartAfterDelete.status).toBe(200);
            expect(commandRunner).toHaveBeenCalledTimes(5);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("preserves Windows device state when owner artifact cleanup fails", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-windows-delete-cleanup-failure-test");
        const windowsRoot = backendRoot(ownerId, "windows");
        const deviceRoot = join(windowsRoot, "win-cleanup-failure");
        mkdirSync(deviceRoot, { recursive: true });
        writeFileSync(join(deviceRoot, "owned.txt"), "preserve");
        writeBrokerDevices(ownerId, "windows", [
            { id: "win-cleanup-failure", backend: "windows-sandbox", status: "stopped" },
        ]);
        const windowsDeviceArtifactCleaner = vi.fn(() => ({
            ok: false,
            removed: false,
            deviceRoot,
            error: "simulated-access-denied",
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-windows-delete-cleanup-failure-test",
            host: "127.0.0.1",
            port: 0,
            commandRunner: vi.fn((command) => ({ mode: command.mode, provider: command.provider, status: 0, stdout: "", stderr: "" })),
            windowsDeviceArtifactCleaner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_delete", deviceId: "win-cleanup-failure", dryRun: false },
                }),
            });
            expect(response.status).toBe(502);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "windows-sandbox-device-artifact-cleanup-failed",
                result: expect.objectContaining({
                    windowsDeviceArtifactCleanup: expect.objectContaining({ error: "simulated-access-denied" }),
                }),
            }));
            expect(windowsDeviceArtifactCleaner).toHaveBeenCalledWith(ownerId, "win-cleanup-failure");
            expect(existsSync(deviceRoot)).toBe(true);
            const state = JSON.parse(readFileSync(join(windowsRoot, "devices.json"), "utf8")) as { devices: Array<{ id: string }> };
            expect(state.devices.some((device) => device.id === "win-cleanup-failure")).toBe(true);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("rejects malformed Windows Sandbox ownership state before invoking the provider", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-windows-malformed-lock-test");
        const windowsRoot = backendRoot(ownerId, "windows");
        const configPath = join(windowsRoot, "malformed-lock.wsb");
        mkdirSync(windowsRoot, { recursive: true });
        writeFileSync(configPath, "<Configuration />");
        writeBrokerDevices(ownerId, "windows", [
            { id: "win-malformed-lock", backend: "windows-sandbox", status: "stopped", configPath },
        ]);
        const lockPath = join(process.env.HOME!, ".ccc/devices/host-locks/windows-sandbox.json");
        mkdirSync(dirname(lockPath), { recursive: true });
        writeFileSync(lockPath, "{not-json");
        const commandRunner = vi.fn(() => ({ mode: "exec", provider: "wsb", status: 0, stdout: "", stderr: "" }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-windows-malformed-lock-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { wsb: "wsb" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(ownerRpcEndpoint(baseUrl, ownerId), {
                method: "POST",
                headers: ownerRpcHeaders(ownerId),
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_start", deviceId: "win-malformed-lock", dryRun: false },
                }),
            });
            expect(response.status).toBe(409);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "windows-sandbox-lock-state-invalid",
            }));
            expect(readFileSync(lockPath, "utf8")).toBe("{not-json");
            expect(commandRunner).not.toHaveBeenCalled();
        } finally {
            await close(server);
            rmSync(lockPath, { force: true });
            cleanupOwner(ownerId);
        }
    });

    it("retains pending recovery and possible host mutation for failed detached provider startup", async () => {
        const ownerId = deviceLabOwnerId("/project/broker-detached-failure-test");
        const ownerStateRoot = ownerRoot(ownerId);
        const androidRoot = writeBrokerDevices(ownerId, "android", [{ id: "android-detached-missing", backend: "android-emulator", status: "stopped", avdName: "ccc-missing-provider", port: 5592 }]);
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-detached-failure-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { emulator: join(ownerStateRoot, "missing-emulator") },
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const response = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "android-emulator", command: "device_start", deviceId: "android-detached-missing", dryRun: false },
                }),
            });
            expect(response.status).toBe(502);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "provider-command-failed",
                result: expect.objectContaining({
                    device: expect.objectContaining({ id: "android-detached-missing", status: "starting" }),
                    execution: expect.objectContaining({
                        mode: "detached",
                        mutatesHost: true,
                        command: expect.objectContaining({
                            provider: "emulator",
                            error: "executable-not-found",
                            status: null,
                        }),
                    }),
                }),
            }));
            const state = JSON.parse(readFileSync(join(androidRoot, "devices.json"), "utf8")) as { devices: Array<{ id: string; status: string }> };
            expect(state.devices).toEqual([expect.objectContaining({ id: "android-detached-missing", status: "starting",
                lifecycle: {runtimeId: expect.any(String), operation: "start", claimedAt: expect.any(String)} })]);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });
    it("preserves authenticated macOS snapshot broker pre-effect guards and image refusals", async () => {
        const native = createFakeMacosMcpContext();
        const originalNodeOptions = process.env.NODE_OPTIONS;
        let foreignOwnerId: string | undefined;
        let server: ReturnType<typeof createRawDeviceBrokerServer> | undefined;
        try {
            const project = join(native.homeDir, "macos-refusal-project");
            const resources = join(native.homeDir, "owned-tart-resources");
            mkdirSync(project);
            mkdirSync(resources);
            writeFileSync(native.logPath, "");
            const ownerId = deviceLabOwnerId(project), deviceId = "macos-broker-image-source";
            const primary = `ccc-${ownerId}-${deviceId}`, snapshotInstance = `${primary}-snapshot-before`;
            const primaryBytes = Buffer.from("owned macOS primary bytes\n"), snapshotBytes = Buffer.from("owned macOS snapshot bytes\n");
            writeFileSync(join(resources, primary), primaryBytes);
            writeFileSync(join(resources, snapshotInstance), snapshotBytes);
            const root = writeBrokerDevices(ownerId, "macos", [{
                id: deviceId, ownerId, backend: "macos-vm", status: "stopped", provider: "tart",
                providerInstance: primary, providerResourceManaged: true,
                snapshots: [{ id: "snapshot-before", name: "Before", provider: "tart", providerInstance: snapshotInstance }],
            }]);
            const statePath = join(root, "devices.json"), originalState = readFileSync(statePath, "utf8");
            server = createRawDeviceBrokerServer({ cwd: project, host: "127.0.0.1", port: 0 });
            const endpoint = ownerRpcEndpoint(await listen(server), ownerId), headers = ownerRpcHeaders(ownerId);
            const childStarted = join(native.homeDir, "backend-child-started");
            const preload = join(native.homeDir, "macos-refusal-routing.cjs");
            writeFileSync(preload, nodeProviderFixturePreloadSource(native.binDir)
                + `fs.appendFileSync(${JSON.stringify(childStarted)}, 'backend child started\\n');\n`);
            process.env.NODE_OPTIONS = `${originalNodeOptions || ""} --require=${JSON.stringify(preload)}`.trim();

            const imageRequests = [
                { tool: "device_base_image_create", params: { name: "Refused Image", deviceId: "refused-image", sourceImage: "ghcr.io/example/macos-base:latest" } },
                { tool: "device_base_image_clone", params: { name: "Refused Copy", deviceId: "refused-copy", sourceDeviceId: deviceId } },
            ];
            for (const { tool, params } of imageRequests) {
                const response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({
                    method: "broker.device.tool.invoke", params: { tool, backend: "macos-vm", ...params },
                }) });
                expect(response.status).toBe(501);
                const body = await response.json() as { supported: string[] };
                expect(body).toMatchObject({ ok: false, error: "broker-device-tool-not-supported", supported: expect.any(Array) });
                expect(body.supported).not.toContain(tool);
                expect(readFileSync(statePath, "utf8")).toBe(originalState);
                expect(existsSync(childStarted)).toBe(false);
                expect(readFileSync(native.logPath, "utf8")).toBe("");
            }
            for (const tool of ["device_snapshot_list"]) {
                const response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({
                    method: "broker.device.tool.invoke", params: { tool, backend: "macos-vm", deviceId },
                }) });
                expect(response.status).toBe(501);
                const body = await response.json() as { supportedTools: string[] };
                expect(body).toMatchObject({ ok: false, error: "broker-device-tool-backend-not-supported",
                    backend: "macos-vm", tool, deviceId, supportedTools: expect.any(Array),
                    supportedBackends: expect.arrayContaining(["macos-vm"]) });
                expect(body.supportedTools).not.toContain(tool);
                expect(readFileSync(statePath, "utf8")).toBe(originalState);
                expect(existsSync(childStarted)).toBe(false);
                expect(readFileSync(native.logPath, "utf8")).toBe("");
            }
            for (const tool of ["device_snapshot_restore", "device_snapshot_delete"]) {
                for (const backend of [undefined, "macos-vm"]) {
                    for (const confirmDestructive of [undefined, false, "true"]) {
                        const response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({
                            method: "broker.device.tool.invoke", params: { tool, backend, deviceId, snapshotName: "Before",
                                force: true, confirmDestructive },
                        }) });
                        expect(response.status).toBe(400);
                        expect(await response.json()).toMatchObject({ ok: false, error: "destructive-confirmation-required" });
                        expect(readFileSync(statePath, "utf8")).toBe(originalState);
                        expect(existsSync(childStarted)).toBe(false);
                        expect(readFileSync(native.logPath, "utf8")).toBe("");
                    }
                }
            }
            const unauthorized = await fetch(endpoint, { method: "POST",
                headers: { ...headers, "x-ccc-device-token": "invalid-snapshot-token" },
                body: JSON.stringify({ method: "broker.device.tool.invoke", params: {
                    tool: "device_snapshot_create", deviceId, snapshotName: "Unauthorized",
                } }),
            });
            expect(unauthorized.status).toBe(401);
            expect(await unauthorized.json()).toMatchObject({ ok: false, error: "invalid-owner-token" });
            foreignOwnerId = deviceLabOwnerId(join(native.homeDir, "foreign-snapshot-project"));
            const foreignRoot = writeBrokerDevices(foreignOwnerId, "macos", [{
                id: "foreign-macos-snapshot-device", ownerId: foreignOwnerId, backend: "macos-vm", status: "stopped",
                provider: "tart", providerInstance: `ccc-${foreignOwnerId}-foreign-snapshot-device`,
            }]);
            const foreignStatePath = join(foreignRoot, "devices.json"), foreignState = readFileSync(foreignStatePath, "utf8");
            for (const target of ["missing-macos-snapshot-device", "foreign-macos-snapshot-device"]) {
                const response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({
                    method: "broker.device.tool.invoke", params: {
                        tool: "device_snapshot_delete", deviceId: target, snapshotName: "Before", confirmDestructive: true,
                    },
                }) });
                expect(response.status).toBe(404);
                expect(await response.json()).toMatchObject({ ok: false, error: "owner-device-not-found", deviceId: target });
            }
            expect(readFileSync(statePath, "utf8")).toBe(originalState);
            expect(readFileSync(foreignStatePath, "utf8")).toBe(foreignState);
            expect(existsSync(childStarted)).toBe(false);
            expect(readFileSync(native.logPath, "utf8")).toBe("");
            expect(readdirSync(resources).sort()).toEqual([primary, snapshotInstance].sort());
            expect(readFileSync(join(resources, primary))).toEqual(primaryBytes);
            expect(readFileSync(join(resources, snapshotInstance))).toEqual(snapshotBytes);
        } finally {
            try { if (server) await close(server); }
            finally {
                if (originalNodeOptions === undefined) delete process.env.NODE_OPTIONS;
                else process.env.NODE_OPTIONS = originalNodeOptions;
                if (foreignOwnerId) cleanupOwner(foreignOwnerId);
                cleanupFakeMacosMcpContext(native);
            }
        }
    });
    it("routes authenticated macOS snapshots through the backend child and retains provider guards", async () => {
        const native = createFakeMacosMcpContext();
        const originalNodeOptions = process.env.NODE_OPTIONS;
        let server: ReturnType<typeof createRawDeviceBrokerServer> | undefined;
        try {
            const project = join(native.homeDir, "macos-snapshot-project");
            mkdirSync(project);
            writeFileSync(native.logPath, "");
            const ownerId = deviceLabOwnerId(project), deviceId = "macos-broker-snapshot-source";
            const primary = `ccc-${ownerId}-${deviceId}`;
            const original = { id: deviceId, ownerId, backend: "macos-vm", name: "Broker Snapshot Source",
                status: "stopped", provider: "tart", providerInstance: primary, providerResourceManaged: true, snapshots: [] };
            const root = writeBrokerDevices(ownerId, "macos", [original]);
            const statePath = join(root, "devices.json");
            const preload = join(native.homeDir, "macos-snapshot-routing.cjs");
            writeFileSync(preload, nodeProviderFixturePreloadSource(native.binDir)
                + "Object.defineProperty(process, 'platform', {value:'darwin'});\n");
            process.env.NODE_OPTIONS = `${originalNodeOptions || ""} --require=${JSON.stringify(preload)}`.trim();
            server = createRawDeviceBrokerServer({ cwd: project, host: "127.0.0.1", port: 0 });
            const endpoint = ownerRpcEndpoint(await listen(server), ownerId), headers = ownerRpcHeaders(ownerId);
            const invoke = async (tool: string, params: Record<string, unknown>) => {
                const response = await fetch(endpoint, { method: "POST", headers,
                    body: JSON.stringify({ method: "broker.device.tool.invoke", params: { tool, deviceId, ...params } }),
                });
                const body = await response.json() as { ok: boolean; result: { provider: string; mcpResult: { isError?: boolean; content: Array<{ text: string }> } } };
                expect(response.status, JSON.stringify(body)).toBe(200);
                expect(body).toMatchObject({ ok: true, result: { ownerId, backend: "macos-vm", deviceId,
                    provider: "device-lab-backend-child", tool } });
                return body.result.mcpResult;
            };
            for (const refusal of [
                { state: { ...original, status: "running" }, tool: "device_snapshot_create",
                    params: { snapshotName: "Running Refusal" }, message: "stop it first or pass force=true" },
                { state: original, tool: "device_snapshot_restore",
                    params: { snapshotId: "snapshot-absent", confirmDestructive: true }, message: "Unknown snapshot" },
                { state: { ...original, provider: "vz" }, tool: "device_snapshot_create",
                    params: { snapshotName: "Provider Refusal" }, message: "Tart is currently required" },
            ]) {
                writeBrokerDevices(ownerId, "macos", [refusal.state]);
                const before = readFileSync(statePath, "utf8"), beforeLog = readFileSync(native.logPath, "utf8");
                const result = await invoke(refusal.tool, refusal.params);
                expect(result.isError).toBe(true);
                expect(result.content[0].text).toContain(refusal.message);
                expect(readFileSync(statePath, "utf8")).toBe(before);
                expect(readFileSync(native.logPath, "utf8").slice(beforeLog.length)).not.toMatch(/tart (?:clone|delete|stop) /);
            }
            writeBrokerDevices(ownerId, "macos", [original]);
            writeFileSync(native.logPath, "");
            const createdResult = await invoke("device_snapshot_create", { snapshotName: "Broker Snapshot" });
            expect(createdResult.isError, createdResult.content[0].text).not.toBe(true);
            const created = JSON.parse(createdResult.content[0].text) as {
                snapshot: { id: string; name: string; providerInstance: string };
            };
            expect(created).toMatchObject({ snapshot: { id: "snapshot-broker-snapshot", name: "Broker Snapshot", provider: "tart",
                sourceProviderInstance: primary, providerInstance: `${primary}-snapshot-broker-snapshot` } });
            const stored = () => (JSON.parse(readFileSync(statePath, "utf8")) as { devices: Array<Record<string, unknown>> }).devices;
            expect(stored()).toEqual([expect.objectContaining({ id: deviceId, ownerId, status: "stopped", snapshots: [created.snapshot] })]);
            expect(stored()[0]).not.toHaveProperty("lifecycle");
            const restoredResult = await invoke("device_snapshot_restore", {
                backend: "macos-vm", snapshotId: created.snapshot.id, confirmDestructive: true,
            });
            expect(restoredResult.isError, restoredResult.content[0].text).not.toBe(true);
            expect(JSON.parse(restoredResult.content[0].text)).toMatchObject({ device: {
                id: deviceId, ownerId, status: "stopped", restoreRecovery: null,
                restoredFrom: { id: created.snapshot.id, name: created.snapshot.name, providerInstance: created.snapshot.providerInstance },
            } });
            const deletedResult = await invoke("device_snapshot_delete", { snapshotName: created.snapshot.name, confirmDestructive: true });
            expect(deletedResult.isError, deletedResult.content[0].text).not.toBe(true);
            expect(JSON.parse(deletedResult.content[0].text)).toMatchObject({ deleted: created.snapshot.id,
                device: { id: deviceId, ownerId, status: "stopped", snapshots: [] } });
            expect(stored()).toEqual([expect.objectContaining({ id: deviceId, ownerId, providerInstance: primary,
                status: "stopped", snapshots: [], restoreRecovery: null })]);
            expect(stored()[0]).not.toHaveProperty("lifecycle");
            const log = readFileSync(native.logPath, "utf8");
            expect(log).toContain(`tart clone ${primary} ${created.snapshot.providerInstance}\n`);
            const candidatePrefix = `tart clone ${created.snapshot.providerInstance} `;
            const candidate = log.split("\n").find(line => line.startsWith(candidatePrefix))?.slice(candidatePrefix.length);
            expect(candidate).toContain(`${primary}-restore-${created.snapshot.id}-`);
            expect(log).toContain(`tart delete ${primary}\n`);
            expect(log).toContain(`tart clone ${candidate} ${primary}\n`);
            expect(log).toContain(`tart delete ${candidate}\n`);
            expect(log).toContain(`tart delete ${created.snapshot.providerInstance}\n`);
            expect(log.split("\n").filter(line => /^tart (?:clone|delete|stop) /.test(line))).toEqual([
                `tart clone ${primary} ${created.snapshot.providerInstance}`,
                `tart clone ${created.snapshot.providerInstance} ${candidate}`,
                `tart delete ${primary}`,
                `tart clone ${candidate} ${primary}`,
                `tart delete ${candidate}`,
                `tart delete ${created.snapshot.providerInstance}`,
            ]);
        } finally {
            try { if (server) await close(server); }
            finally {
                if (originalNodeOptions === undefined) delete process.env.NODE_OPTIONS;
                else process.env.NODE_OPTIONS = originalNodeOptions;
                cleanupFakeMacosMcpContext(native);
            }
        }
    });
});

vi.mock("fs", async (importOriginal) => ({ ...await importOriginal<typeof import("fs")>() }));

// The controller lives outside the broker process. A synchronous native wait cannot
// delay this controller's deadline or release the gate before responsiveness is proved.
type AndroidHttpFixturePhase = "sandbox-registration" | "sandbox-minimize" | "create" | "boot" | "stop-inventory" | "owner-cleanup" | "auxiliary-stopped" | "auxiliary-no-stop" | "macos-boot" | "macos-owner-cleanup" | "macos-spawn-error" | "macos-status" | "macos-status-failure" | "macos-helper" | "macos-helper-failure" | "macos-helper-deadline" | "macos-helper-killed" | "macos-helper-invalid-frame" | "macos-helper-recovered";
type AndroidHttpFixtureReply = { status: number; body: Record<string, any> };
type AndroidHttpFixtureReady = { baseUrl: string; owners: Array<{ id: string; token: string; file: string }>; initial: Record<string, unknown> };

const androidHttpFixtureNative = String.raw`
const fs = require('node:fs'), path = require('node:path');
const home = process.env.HOME, args = process.argv.slice(2);
const file = name => path.join(home, name), has = name => fs.existsSync(file(name));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const active = serial => file('active-' + serial);
const liveFile = file('native-' + process.pid + '.json');
fs.writeFileSync(liveFile, JSON.stringify({pid: process.pid, tool, args}));
fs.appendFileSync(file('native.log'), JSON.stringify({pid: process.pid, tool, args, cwd: process.cwd()}) + '\n');
async function gate(name) {
    if (process.env.CCC_ANDROID_HTTP_PHASE !== name) return;
    fs.writeFileSync(file('entered-' + name), JSON.stringify({pid: process.pid, tool, args, cwd: process.cwd()}));
    const deadline = Date.now() + 60000;
    while (!has('release-' + name) && !has('shutdown')) {
        if (Date.now() > deadline) throw Error('owned native fixture gate expired: ' + name);
        await pause(10);
    }
}
async function main() {
    if (tool === 'wsb') {
        if (args[0] === 'start') {fs.writeFileSync(file('active-sandbox'), ''); return;}
        if (args[0] === 'list') {
            if (has('active-sandbox')) await gate('sandbox-registration');
            console.log(JSON.stringify(has('active-sandbox') ? ['12345678-1234-4234-9234-1234567890cc'] : []));
            return;
        }
        throw Error('unallocated Sandbox operation');
    }
    if (tool === 'powershell.exe') {
        const script = Buffer.from(args[args.indexOf('-EncodedCommand') + 1] || '', 'base64').toString('utf16le');
        if (script.includes('$Process = Start-Process') && script.includes('-WindowStyle Minimized')) {
            fs.writeFileSync(file('active-sandbox'), ''); return;
        }
        if (script.includes('CccNativeWindow')) {
            await gate('sandbox-minimize');
            const result = script.match(/\$ResultPath = '((?:''|[^'])*)'/)?.[1]?.replaceAll("''", "'");
            if (!result) throw Error('missing owned minimize result path');
            fs.mkdirSync(path.dirname(result), {recursive: true});
            fs.writeFileSync(result, 'minimized');
            return;
        }
        if (script.includes('$Handles = @(Get-Process')) {console.log('[]'); return;}
        throw Error('unallocated Sandbox PowerShell operation');
    }
    if (tool === 'process-inventory') {
        const probeArgs = args[0] === '-WindowStyle' && args[1] === 'Hidden' ? args.slice(2) : args;
        const posixInventory = probeArgs.length === 2 && probeArgs[0] === '-eo' && probeArgs[1] === 'args=';
        const windowsInventory = probeArgs.length === 4 && probeArgs[0] === '-NoProfile' && probeArgs[1] === '-NonInteractive'
            && probeArgs[2] === '-Command' && probeArgs[3] === ${JSON.stringify(brokerEmulatorInventory)};
        if (!posixInventory && !windowsInventory) throw Error('unallocated process inventory operation');
        if (has('emulator-process')) console.log(fs.readFileSync(file('emulator-process'), 'utf8'));
        return;
    }
    if (tool === 'scp') {
        await gate('macos-helper');
        await gate('macos-helper-failure');
        if (process.env.CCC_ANDROID_HTTP_PHASE === 'macos-helper-failure') {
            process.stderr.write('owned fixture copy denied\n');
            process.exitCode = 23;
            return;
        }
        if (['macos-helper-killed', 'macos-helper-invalid-frame', 'macos-helper-recovered'].includes(process.env.CCC_ANDROID_HTTP_PHASE) && !has('scp-refused')) {
            fs.writeFileSync(file('scp-refused'), '');
            process.stdout.write('PRIVATE-HELPER-STDOUT\n');
            process.stderr.write('ssh: connect to host PRIVATE-HOST port 22: Connection refused PRIVATE-HELPER-STDERR\n');
            process.exitCode = 255;
            return;
        }
        const target = args.at(-1), source = args.at(-2);
        const remote = typeof target === 'string' ? target.match(/^guest@192\.0\.2\.20:(\/tmp\/ccc-[a-z0-9-]+-guest-helper\.sh)$/) : null;
        if (!remote || !source || !fs.readFileSync(source, 'utf8').includes('cursor_position)')) throw Error('unallocated helper transfer');
        fs.mkdirSync(file('guest'), {recursive: true});
        fs.copyFileSync(source, path.join(file('guest'), path.basename(remote[1])));
        return;
    }
    if (tool === 'ssh') {
        const command = args.at(-1) || '', remote = command.match(/\/tmp\/ccc-[a-z0-9-]+-guest-helper\.sh/);
        if (!remote) throw Error('unallocated helper SSH operation');
        const script = path.join(file('guest'), path.basename(remote[0]));
        if (!fs.existsSync(script)) {
            process.stderr.write('owned guest helper is absent\n');
            process.exitCode = 127;
            return;
        }
        if (command.startsWith('chmod 700 ') && command.endsWith(' status')) {
            console.log(JSON.stringify({ok: true, helper: 'ccc-macos-guest-helper'}));
            return;
        }
        if (command.endsWith(' cursor_position')) {
            console.log(JSON.stringify({ok: true, provider: 'macos-helper', cursor: {x: 101, y: 202}}));
            return;
        }
        throw Error('unallocated installed helper command');
    }
    if (tool === 'tart') {
        if (args[0] === 'run') {
            fs.writeFileSync(file('active-macos'), '');
            const deadline = Date.now() + 60000;
            while (has('active-macos') && !has('shutdown') && Date.now() < deadline) await pause(10);
            return;
        }
        if (args[0] === 'ip') {
            await gate('macos-boot');
            console.log('192.0.2.20');
            return;
        }
        if (args[0] === 'stop') {
            await gate('macos-owner-cleanup');
            fs.rmSync(file('active-macos'), {force: true});
            fs.writeFileSync(file('stop-requested'), '');
            return;
        }
        if (args[0] === 'get') {
            await gate('macos-status');
            await gate('macos-status-failure');
            if (process.env.CCC_ANDROID_HTTP_PHASE === 'macos-status-failure') {
                process.stdout.write('owned-status-stdout\n');
                process.stderr.write('owned-status-failure\n');
                process.exitCode = 23;
                return;
            }
            console.log(JSON.stringify({State: has('active-macos') ? 'running' : 'stopped'}));
            return;
        }
        throw Error('unallocated owned Tart operation: ' + args[0]);
    }
    if (tool === 'avdmanager') {
        if (args[0] === 'create') {
            await gate('create');
            const name = args[args.indexOf('--name') + 1], root = path.join(home, '.android', 'avd');
            const directory = path.join(root, name + '.avd');
            fs.mkdirSync(directory, {recursive: true});
            fs.writeFileSync(path.join(root, name + '.ini'), 'path=' + directory + '\n');
        }
        return;
    }
    if (tool === 'emulator') {
        const serial = 'emulator-' + args[args.indexOf('-port') + 1];
        fs.writeFileSync(file('emulator-process'), [process.execPath, ...process.argv.slice(1)].join(' '));
        try {
            fs.writeFileSync(active(serial), '');
            const deadline = Date.now() + 60000;
            while (fs.existsSync(active(serial)) && !has('shutdown') && Date.now() < deadline) await pause(10);
        } finally { fs.rmSync(file('emulator-process'), {force: true}); }
        return;
    }
    let serial = '', operation = args;
    if (args[0] === '-s') { serial = args[1]; operation = args.slice(2); }
    if (operation[0] === 'devices') {
        if (has('stop-requested')) await gate('stop-inventory');
        console.log('List of devices attached');
        for (const name of fs.readdirSync(home).filter(name => name.startsWith('active-'))) console.log(name.slice(7) + '\tdevice');
        return;
    }
    if (operation[0] === 'emu' && operation[1] === 'kill') {
        await gate('owner-cleanup');
        fs.rmSync(active(serial), {force: true});
        fs.writeFileSync(file('stop-requested'), '');
        return;
    }
    if (operation[0] === 'shell' && operation[2] === 'sys.boot_completed') { await gate('boot'); console.log('1'); return; }
    if (operation[0] === 'get-state') { console.log(fs.existsSync(active(serial)) ? 'device' : 'unknown'); return; }
    if (operation[0] === 'emu' && operation[1] === 'avd') { console.log(fs.readFileSync(file('avd-name'), 'utf8') + '\nOK'); return; }
}
main().catch(error => {console.error(error); process.exitCode = 1;});
`;

const androidHttpFixtureAppium = String.raw`
const fs = require('node:fs'), path = require('node:path');
const home = process.argv[2], phase = process.argv[3];
const file = name => path.join(home, name);
let stopping = false;
process.on('SIGTERM', () => {
    if (stopping) return;
    stopping = true;
    fs.writeFileSync(file('entered-' + phase), JSON.stringify({pid: process.pid, tool: 'owned-appium'}));
});
process.once('disconnect', () => process.exit(0));
const timer = setInterval(() => {
    if (fs.existsSync(file('shutdown')) || stopping && fs.existsSync(file('release-' + phase))) {
        clearInterval(timer);
        process.exit(0);
    }
}, 10);
setTimeout(() => {console.error('owned auxiliary fixture deadline exceeded'); process.exit(1);}, 20000).unref();
fs.writeFileSync(file('native-' + process.pid + '.json'), JSON.stringify({pid: process.pid, tool: 'owned-appium', args: []}));
fs.appendFileSync(file('native.log'), JSON.stringify({pid: process.pid, tool: 'owned-appium', args: []}) + '\n');
process.send({ready: true});
`;

const androidHttpFixtureBroker = String.raw`
const fs = require('node:fs'), path = require('node:path');
const settings = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
let server, appiumChild, appiumExit;
const deadline = setTimeout(() => { console.error('owned broker fixture deadline exceeded'); process.exit(1); }, 25000);
(async () => {
    // This is a normal Node import of the current emitted package graph. No test
    // runner, TypeScript loader, commandRunner or in-broker release timer is used.
    const broker = await import(settings.brokerModule), owner = await import(settings.ownerModule);
    const macos = settings.phase.startsWith('macos-'), sandbox = settings.phase.startsWith('sandbox-');
    const owners = settings.projects.map(project => {
        const id = owner.deviceLabOwnerId(project);
        broker.registerDeviceBrokerOwner(project);
        return {id, token: broker.deviceBrokerOwnerToken(id), file: path.join(settings.home, '.ccc', 'devices', 'owners', id, sandbox ? 'windows' : macos ? 'macos' : 'android', 'devices.json')};
    });
    const initial = sandbox ? {id: 'responsive-sandbox', backend: 'windows-sandbox', status: 'stopped',
        sandboxId: '12345678-1234-4234-9234-1234567890cc', configPath: path.join(path.dirname(owners[0].file), 'sandbox.wsb'),
        minimized: settings.phase === 'sandbox-minimize'} : macos ? {id: 'responsive-mac', backend: 'macos-vm', provider: 'tart', providerInstance: 'ccc-' + owners[0].id + '-responsive-mac',
        status: ['macos-boot', 'macos-spawn-error'].includes(settings.phase) ? 'stopped' : settings.phase.startsWith('macos-status') ? 'running' : 'starting', name: 'Responsive Mac', createdAt: '2026-10-19T00:00:00.000Z',
        preferences: {keep: 'exact-publication-witness'}, ...(settings.phase === 'macos-owner-cleanup' ? {lifecycle: {runtimeId: 'owned-pending-mac', operation: 'start', claimedAt: '2026-10-19T00:00:01.000Z'}} : {})}
        : {id: 'responsive-pixel', backend: 'android-emulator', status: ['boot', 'auxiliary-stopped'].includes(settings.phase) ? 'stopped' : 'running',
        name: 'Responsive Pixel', port: 5586, serial: 'emulator-5586', avdName: 'ccc-' + owners[0].id + '-responsive-pixel',
        avdRoot: path.join(settings.home, '.android', 'avd'), createdAt: '2026-10-19T00:00:00.000Z',
        preferences: {keep: 'exact-publication-witness'}, ...(settings.phase === 'owner-cleanup' ? {appium: {sessionId: 'owned-association'}} : {})};
    if (settings.phase.startsWith('auxiliary-')) {
        appiumChild = require('node:child_process').spawn(process.execPath, [settings.appiumFixture, settings.home, settings.phase],
            {windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc']});
        appiumExit = new Promise(resolve => appiumChild.once('close', resolve));
        const started = new Promise((resolve, reject) => {
            appiumChild.once('error', reject);
            appiumChild.once('message', message => message?.ready === true ? resolve() : reject(Error('invalid owned Appium readiness')));
            appiumChild.once('exit', () => reject(Error('owned Appium exited before readiness')));
        });
        await started;
        const identity = await import(settings.identityModule);
        const processIdentity = await identity.readDeviceRuntimeProcessIdentityAsync(appiumChild.pid);
        if (!processIdentity || appiumChild.exitCode !== null || appiumChild.signalCode !== null) throw Error('owned Appium identity unavailable');
        initial.appium = {authority: 'host-broker', processOwner: 'host-broker', startedBy: 'broker.appium.start',
            runtimeId: 'owned-auxiliary-appium', serverPid: appiumChild.pid, processIdentity};
    }
    if (settings.phase !== 'create' && !settings.phase.startsWith('macos-helper')) {
        fs.mkdirSync(path.dirname(owners[0].file), {recursive: true});
        fs.writeFileSync(owners[0].file, JSON.stringify({devices: [initial]}));
        if (sandbox) fs.writeFileSync(initial.configPath, '<Configuration></Configuration>');
        else if (macos) {
            if (['starting', 'running'].includes(initial.status)) fs.writeFileSync(path.join(settings.home, 'active-macos'), '');
            if (settings.phase.startsWith('macos-status')) {
                fs.mkdirSync(path.dirname(owners[1].file), {recursive: true});
                fs.writeFileSync(owners[1].file, JSON.stringify({devices: [{...initial, id: 'other-mac',
                    providerInstance: 'ccc-' + owners[1].id + '-other-mac', preferences: {keep: 'other-owner-publication-witness'}}]}));
            }
        }
        else {
            fs.writeFileSync(path.join(settings.home, 'avd-name'), initial.avdName);
            if (initial.status === 'running') fs.writeFileSync(path.join(settings.home, 'active-emulator-5586'), '');
        }
    }
    server = broker.createDeviceBrokerServer({cwd: settings.projects[0], host: '127.0.0.1', port: 0,
        ...(sandbox ? {platform: 'win32'} : macos ? {platform: 'darwin'} : {}),
        commandTimeoutMs: ['owner-cleanup', 'macos-owner-cleanup'].includes(settings.phase) ? 2000 : 10000,
        providerPaths: Object.fromEntries(['adb', 'emulator', 'avdmanager', 'tart', ...(sandbox ? ['wsb'] : [])].map(tool => [tool, path.join(settings.bin, tool)]))});
    await new Promise((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve);});
    process.send({baseUrl: 'http://127.0.0.1:' + server.address().port, owners, initial});
    const shutdown = async () => {
        fs.writeFileSync(path.join(settings.home, 'shutdown'), '');
        if (appiumChild && appiumChild.exitCode === null && appiumChild.signalCode === null) {
            const fallback = setTimeout(() => appiumChild.kill('SIGKILL'), 1000);
            try {await appiumExit;} finally {clearTimeout(fallback);}
        }
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        clearTimeout(deadline);
        if (process.connected) process.disconnect();
    };
    process.once('message', () => {void shutdown().catch(error => {console.error(error); process.exit(1);});});
    process.once('disconnect', () => {if (server.listening) void shutdown();});
})().catch(error => {console.error(error); clearTimeout(deadline); process.exitCode = 1; if (appiumChild && appiumChild.exitCode === null) appiumChild.kill('SIGKILL'); if (process.connected) process.disconnect();});
`;

async function androidHttpFixtureBounded<T>(operation: Promise<T>, milliseconds: number, label: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([operation, new Promise<never>((_, reject) => {timer = setTimeout(() => reject(new Error(label)), milliseconds);})]);
    } finally { if (timer) clearTimeout(timer); }
}

/** The helper ends the whole tree with this code. If Windows was too busy to start it in time, the broker ends its own child itself. */
function expectOwnStopEnded(execution: {status: number | null; cleanup: {ok: boolean}}) {
    expect(execution.cleanup).toEqual(expect.objectContaining({attempted: expect.any(Boolean), ok: expect.any(Boolean)}));
    expect(execution.status).toBe(process.platform === 'win32' && execution.cleanup.ok ? 4294967295 : null);
}

function androidHttpFixtureProcessRunning(pid: number): boolean {
    try {
        process.kill(pid, 0);
        // A zombie cannot resume the held command or perform its delayed stop effect.
        return process.platform !== 'linux' || !/\) Z /.test(readFileSync('/proc/' + pid + '/stat', 'utf8'));
    } catch (error) {
        if (['ESRCH', 'ENOENT'].includes(String((error as NodeJS.ErrnoException).code))) return false;
        throw error;
    }
}

async function createAndroidHttpFixture(phase: AndroidHttpFixturePhase, helperOptions: { startupMs?: number; progressMode?: "invalid" | "partial-final"; delayInitialIdentity?: boolean } = {}) {
    // These held cleanup commands must hash the same Unicode argv through the
    // initial JSON identity probe and the native CIM termination helper.
    const root = mkdtempSync(join(tmpdir(), ['owner-cleanup', 'macos-owner-cleanup'].includes(phase)
        ? 'ccc-emitted-android-http-한글-😀-' : 'ccc-emitted-android-http-'));
    const home = join(root, 'home'), bin = join(root, 'bin'), temporary = join(root, 'tmp');
    for (const directory of [home, bin, temporary]) mkdirSync(directory);
    // TMPDIR may place this owned fixture below the repository's ESM package.
    // Its extensionless Node executables use require and need an explicit boundary.
    writeFileSync(join(root, 'package.json'), JSON.stringify({type: 'commonjs'}));
    const brokerModule = import.meta.resolve('@ccc/device-lab/device-lab-broker.js');
    expect(new URL(brokerModule).pathname, 'current emitted broker is required').toMatch(/\/dist\/device-lab-broker\.js$/);
    for (const tool of ['adb', 'emulator', 'avdmanager', 'tart', 'process-inventory', 'ssh', 'scp', ...(phase.startsWith('sandbox-') ? ['wsb', 'powershell.exe'] : [])]) writeFileSync(join(bin, tool), '#!/usr/bin/env node\nconst tool = ' + JSON.stringify(tool) + ';\n' + androidHttpFixtureNative, {mode: 0o700});
    if (phase === 'macos-spawn-error') {
        // An existing executable reaches the real POSIX spawn boundary, whose
        // missing interpreter yields an error event without assigning a PID.
        // Its shebang deliberately bypasses the Node-script fixture routing.
        writeFileSync(join(bin, 'tart'), '#!' + join(root, 'missing-fixture-interpreter') + '\n', {mode: 0o700});
    }
    const preload = join(root, 'fixture-preload.cjs'), worker = join(root, 'broker.cjs'), settings = join(root, 'settings.json'), appiumFixture = join(root, 'appium.cjs');
    writeFileSync(preload, nodeProviderFixturePreloadSource(bin) + fakeAndroidLauncherPreloadSource(bin) + `
// Isolate only the fake SDK's global inventory; PID/birth/command probes remain native.
const androidHttpInventorySpawn = cp.spawn;
const androidHttpNativeSpawnSync = cp.spawnSync;
const androidHttpNativeExecFile = cp.execFile;
const androidHttpWorkerData = require('node:worker_threads').workerData;
const androidHttpIdentityWindow = ${JSON.stringify(phase === 'owner-cleanup' && helperOptions.delayInitialIdentity === true)}
    && process.platform === 'win32' && androidHttpWorkerData?.admissionShared && androidHttpWorkerData?.shared
    && androidHttpWorkerData.payload?.args?.at(-2) === 'emu' && androidHttpWorkerData.payload?.args?.at(-1) === 'kill'
    ? {control: new Int32Array(androidHttpWorkerData.shared, 0, 4)} : null;
if (androidHttpIdentityWindow) {
    const originalCompareExchange = Atomics.compareExchange;
    Atomics.compareExchange = function(array, index, expected, replacement) {
        const ownAdmission = array.buffer === androidHttpWorkerData.admissionShared && array.byteOffset === 0 && array.length === 5 && index === 0;
        const observedAt = performance.now();
        const result = originalCompareExchange.apply(this, arguments);
        if (ownAdmission && expected === 0 && replacement === 1 && result === 0) androidHttpIdentityWindow.requestedAt = observedAt;
        if (ownAdmission && expected === 2 && replacement === 3 && result === 2) {
            androidHttpIdentityWindow.commandMs = Atomics.load(array, 1);
            androidHttpIdentityWindow.completionMs = Atomics.load(array, 2);
            androidHttpIdentityWindow.commandDeadlineAt = androidHttpIdentityWindow.requestedAt + androidHttpIdentityWindow.commandMs;
            androidHttpIdentityWindow.completionDeadlineAt = androidHttpIdentityWindow.requestedAt + androidHttpIdentityWindow.completionMs;
        }
        return result;
    };
}
cp.execFile = function(command, args = [], options = {}, callback) {
    const script = args.at(-1);
    const identityPid = ${JSON.stringify(phase === 'owner-cleanup')} && path.win32.basename(command).toLowerCase() === 'powershell.exe'
        && typeof script === 'string' && script.match(/Get-CimInstance Win32_Process -Filter 'ProcessId = (\\d+)'/);
    if (!identityPid || typeof callback !== 'function') return androidHttpNativeExecFile.apply(this, arguments);
    const startedAt = performance.now();
    return androidHttpNativeExecFile.call(this, command, args, options, function(error, stdout, stderr) {
        const nativeCompletedAt = performance.now(), receiver = this;
        const window = androidHttpIdentityWindow && Number(identityPid[1]) === Atomics.load(androidHttpIdentityWindow.control, 2)
            ? androidHttpIdentityWindow : null;
        const deliver = () => {
            fs.appendFileSync(path.join(process.env.HOME, 'cleanup-native.log'), JSON.stringify({
                kind: 'initial-identity', pid: Number(identityPid[1]), timeoutMs: options.timeout,
                elapsedMs: nativeCompletedAt - startedAt, status: error ? error.code : 0,
                ...(window ? {admissionRequestedAt: window.requestedAt, admissionCommandMs: window.commandMs,
                    admissionCompletionMs: window.completionMs, commandDeadlineAt: window.commandDeadlineAt,
                    completionDeadlineAt: window.completionDeadlineAt, queryStartedAt: startedAt,
                    nativeCompletedAt, callbackDeliveredAt: performance.now()} : {}),
            }) + '\\n');
            return callback.call(receiver, error, stdout, stderr);
        };
        // Keep the real query and its result. Delay only callback delivery into
        // the original C/K window, leaving most of its cleanup reserve intact.
        if (window) {
            const releaseAt = window.commandDeadlineAt + (window.completionMs - window.commandMs) / 32;
            return setTimeout(deliver, Math.max(0, releaseAt - performance.now()));
        }
        return deliver();
    });
};
cp.spawnSync = function(command, args = [], options = {}) {
    const script = args.at(-1);
    if (path.win32.basename(command).toLowerCase() === 'powershell.exe' && typeof script === 'string') {
        const identityPid = script.match(/Get-CimInstance Win32_Process -Filter 'ProcessId = (\\d+)'/);
        const treePid = options.env?.CCC_WINDOWS_TERMINATE_PID;
        if (identityPid || treePid && script.includes('CCC_WINDOWS_TERMINATE_COMMAND_HASH')) {
            fs.appendFileSync(path.join(process.env.HOME, 'cleanup-native.log'), JSON.stringify({
                kind: identityPid ? 'identity' : 'qualified-tree', pid: Number(identityPid?.[1] || treePid),
                startToken: options.env?.CCC_WINDOWS_TERMINATE_START_TOKEN,
                commandHash: options.env?.CCC_WINDOWS_TERMINATE_COMMAND_HASH, timeoutMs: options.timeout,
            }) + '\\n');
        }
    }
    return androidHttpNativeSpawnSync.call(this, command, args, options);
};
cp.spawn = function(command, args = [], options = {}) {
    if (${JSON.stringify(phase.startsWith('sandbox-'))} && path.win32.basename(command).toLowerCase() === 'powershell.exe') {
        const script = Buffer.from(args[args.indexOf('-EncodedCommand') + 1] || '', 'base64').toString('utf16le');
        if (script.includes('$Handles = @(Get-Process') || script.includes('CccNativeWindow') || script.includes('$Process = Start-Process') && script.includes('-WindowStyle Minimized')) {
            return androidHttpInventorySpawn.call(this, path.join(root, 'powershell.exe'), args, options);
        }
    }
    const probeArgs = args[0] === '-WindowStyle' && args[1] === 'Hidden' ? args.slice(2) : args;
    const posixInventory = command === '/bin/ps' && probeArgs.length === 2 && probeArgs[0] === '-eo' && probeArgs[1] === 'args=';
    const windowsInventory = path.win32.basename(command).toLowerCase() === 'powershell.exe' && probeArgs.length === 4
        && probeArgs[0] === '-NoProfile' && probeArgs[1] === '-NonInteractive' && probeArgs[2] === '-Command'
        && probeArgs[3] === ${JSON.stringify(brokerEmulatorInventory)};
    return posixInventory || windowsInventory
        ? androidHttpInventorySpawn.call(this, path.join(root, 'process-inventory'), args, options)
        : androidHttpInventorySpawn.call(this, command, args, options);
};
require('node:module').syncBuiltinESMExports();
`);
    if (phase.startsWith('macos-helper')) {
        writeFileSync(preload, readFileSync(preload, 'utf8') + `
// Guest capacity is a fixture fact, independent of the coordinator host.
const os = require('node:os');
os.totalmem = () => 64 * 1024 ** 3;
os.freemem = () => 48 * 1024 ** 3;
require('node:module').syncBuiltinESMExports();
`);
        writeFileSync(preload, readFileSync(preload, 'utf8') + `
// Both children of the broker look for Tart, which only a Mac has.
if (process.execArgv.some(argument => argument.includes('backend.prepareMacosGuestHelper') || argument.includes('backend[handlerName]'))) Object.defineProperty(process, 'platform', {value: 'darwin'});
// Only the actual helper subprocess receives this private scheduling pressure.
// The emitted broker and backend modules themselves remain unmodified.
if (process.execArgv.some(argument => argument.includes('backend.prepareMacosGuestHelper'))) {
    fs.writeFileSync(path.join(${JSON.stringify(home)}, 'helper-child'), JSON.stringify({pid: process.pid}));
    const startupMs = ${JSON.stringify(helperOptions.startupMs || 0)};
    if (startupMs) {
        fs.writeFileSync(path.join(${JSON.stringify(home)}, 'helper-startup'), JSON.stringify({pid: process.pid, startupMs}));
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, startupMs);
    }
    const helperNativeSpawn = cp.spawnSync;
    cp.spawnSync = function(command, args = [], options = {}) {
        if (command === path.join(root, 'scp') || command === path.join(root, 'ssh')) {
            fs.appendFileSync(path.join(${JSON.stringify(home)}, 'helper-native-timeouts'), JSON.stringify({tool: path.basename(command), timeoutMs: options.timeout}) + '\\n');
        }
        return helperNativeSpawn.call(this, command, args, options);
    };
    const write = fs.writeSync;
    fs.writeSync = function(fd, value, ...rest) {
        if (fd === 1 && typeof value === 'string' && value.startsWith('{"firstFailure":')) {
            const frame = JSON.parse(value);
            frame.firstFailure.stdout = 'PRIVATE-PROGRESS-STDOUT';
            frame.firstFailure.stderr = 'PRIVATE-PROGRESS-STDERR';
            frame.firstFailure.password = 'PRIVATE-PASSWORD';
            frame.firstFailure.execution.args = ['PRIVATE-ARG'];
            if (${JSON.stringify(helperOptions.progressMode === "invalid")}) frame.firstFailure.provider = ['scp'];
            const selected = JSON.stringify(frame) + '\\n';
            const written = write.call(this, fd, selected, ...rest);
            fs.writeFileSync(path.join(${JSON.stringify(home)}, 'helper-progress-written'), JSON.stringify({bytes: Buffer.byteLength(selected)}));
            if (${JSON.stringify(helperOptions.progressMode === "partial-final")}) write.call(this, fd, '{"result":{"PRIVATE-PARTIAL":');
            return written;
        }
        return write.call(this, fd, value, ...rest);
    };
    if (['macos-helper-killed', 'macos-helper-invalid-frame'].includes(${JSON.stringify(phase)})) {
        const nativeSetTimeout = globalThis.setTimeout;
        globalThis.setTimeout = function(callback, milliseconds, ...args) {
            if (milliseconds === 500) {
                fs.writeFileSync(path.join(${JSON.stringify(home)}, 'helper-retry-held'), '');
                return nativeSetTimeout(callback, 20000, ...args);
            }
            return nativeSetTimeout(callback, milliseconds, ...args);
        };
    }
    require('node:module').syncBuiltinESMExports();
}
`);
        for (const project of ['project-a', 'project-b']) mkdirSync(join(root, project));
    }
    writeFileSync(worker, androidHttpFixtureBroker);
    writeFileSync(appiumFixture, androidHttpFixtureAppium);
    writeFileSync(settings, JSON.stringify({brokerModule, ownerModule: import.meta.resolve('@ccc/device-lab/device-lab-owner.js'),
        identityModule: import.meta.resolve('@ccc/device-lab/device-lab-process-identity.js'),
        home, bin, phase, appiumFixture, projects: [join(root, 'project-a'), join(root, 'project-b')]}));
    const env: NodeJS.ProcessEnv = {...process.env, ...deviceLabTestHomeEnvironment(home), TMPDIR: temporary, TMP: temporary, TEMP: temporary};
    for (const key of Object.keys(env)) if (/^(?:CCC_|ANDROID_)/i.test(key)) delete env[key];
    Object.assign(env, {ANDROID_AVD_HOME: join(home, '.android', 'avd'), CCC_ANDROID_HTTP_PHASE: phase, FAKE_ANDROID_LOG: join(home, 'launcher.log')});
    if (phase.startsWith('sandbox-')) env.PATH = bin + delimiter + (env.PATH || '');
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    // The real backend helper child must use the same owned fake native leaves.
    if (phase.startsWith('macos-helper')) env.NODE_OPTIONS = '--require=' + JSON.stringify(preload);
    const child = spawn(process.execPath, ['--require', preload, worker, settings], {cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc']});
    let diagnostics = '', spawnError: Error | undefined;
    child.stdout!.on('data', chunk => {diagnostics += chunk;});
    child.stderr!.on('data', chunk => {diagnostics += chunk;});
    child.once('error', error => {spawnError = error;});
    const exited = new Promise<void>((resolveExit, reject) => child.once('close', code => code === 0 ? resolveExit() : reject(spawnError || new Error('owned broker exited ' + code + ': ' + diagnostics))));
    void exited.catch(() => undefined);
    const requests: Promise<AndroidHttpFixtureReply>[] = [];
    const release = () => {for (const name of ['create', 'boot', 'stop-inventory', 'owner-cleanup', 'auxiliary-stopped', 'auxiliary-no-stop', 'macos-boot', 'macos-owner-cleanup', 'macos-status', 'macos-status-failure', 'macos-helper', 'macos-helper-failure', 'sandbox-registration', 'sandbox-minimize']) writeFileSync(join(home, 'release-' + name), '');};
    const dispose = async () => {
        release();
        writeFileSync(join(home, 'shutdown'), '');
        try {
            await androidHttpFixtureBounded(Promise.allSettled(requests), 12000, 'native requests did not settle after gate release');
            if (child.connected) child.send('shutdown');
            await androidHttpFixtureBounded(exited, 5000, 'owned broker did not close: ' + diagnostics);
            await vi.waitFor(() => {
                for (const name of readdirSync(home).filter(name => /^native-\d+\.json$/.test(name))) {
                    const {pid} = JSON.parse(readFileSync(join(home, name), 'utf8')) as {pid: number};
                    expect(androidHttpFixtureProcessRunning(pid), 'owned fake native process ' + pid + ' survived fixture release').toBe(false);
                }
            }, { interval: 10 });
        } finally {
            if (child.exitCode === null && child.signalCode === null) {child.kill('SIGKILL'); await exited.catch(() => undefined);}
            rmSync(root, {recursive: true, force: true, maxRetries: 20, retryDelay: 100});
        }
    };
    try {
        const ready = await androidHttpFixtureBounded(new Promise<AndroidHttpFixtureReady>((resolveReady, reject) => {
            child.once('message', message => resolveReady(message as AndroidHttpFixtureReady));
            child.once('error', reject);
            child.once('exit', () => reject(new Error('owned broker exited before readiness: ' + diagnostics)));
        }), 10000, 'emitted broker readiness deadline: ' + diagnostics);
        function rpc(ownerIndex: number, method: string, params: Record<string, unknown>) {
            let settled = false;
            const target = ready.owners[ownerIndex];
            const result = fetch(ready.baseUrl + '/v1/owners/' + target.id + '/rpc', {method: 'POST', headers: {'content-type': 'application/json', 'x-ccc-device-token': target.token},
                body: JSON.stringify({method, params})}).then(async response => ({status: response.status, body: await response.json() as Record<string, any>})).finally(() => {settled = true;});
            requests.push(result);
            void result.catch(() => undefined);
            return {result, settled: () => settled};
        }
        const waitForGate = async (pending: ReturnType<typeof rpc>) => {
            const deadline = performance.now() + 60000;
            while (!existsSync(join(home, 'entered-' + phase))) {
                if (spawnError || child.exitCode !== null) throw spawnError || new Error('owned broker exited before native ' + phase + ' gate: ' + diagnostics);
                if (pending.settled()) {
                    const reply = await pending.result;
                    const calls = existsSync(join(home, 'native.log')) ? readFileSync(join(home, 'native.log'), 'utf8') : '(no native fixture calls)';
                    throw new Error('lifecycle settled before native ' + phase + ' gate: ' + JSON.stringify(reply) + '\nnative calls: ' + calls + '\nbroker output: ' + diagnostics);
                }
                if (performance.now() >= deadline) throw new Error('native ' + phase + ' gate deadline exceeded while lifecycle request remained pending; broker output: ' + diagnostics);
                await new Promise(resolve => setTimeout(resolve, 10));
            }
        };
        const assertResponsive = async (pending: {settled: () => boolean}) => {
            expect(pending.settled(), 'lifecycle request is still held at native gate').toBe(false);
            const health = fetch(ready.baseUrl + '/health', {signal: AbortSignal.timeout(1000)}).then(async response => ({status: response.status, body: await response.json()}));
            const echo = rpc(1, 'broker.echo', {externalGate: phase});
            const [healthReply, echoReply] = await androidHttpFixtureBounded(Promise.all([health, echo.result]), 1500, 'native gate blocked health or second-owner RPC');
            expect(healthReply.status).toBe(200);
            expect(echoReply).toMatchObject({status: 200, body: {ok: true, result: {ownerId: ready.owners[1].id, params: {externalGate: phase}}}});
            expect(existsSync(join(home, 'release-' + phase))).toBe(false);
            expect(pending.settled(), 'responsiveness is proved before native release').toBe(false);
        };
        const records = (ownerIndex = 0): Record<string, any>[] => existsSync(ready.owners[ownerIndex].file) ? JSON.parse(readFileSync(ready.owners[ownerIndex].file, 'utf8')).devices : [];
        const nativeCalls = (): Array<{pid: number; tool: string; args: string[]; cwd: string}> => existsSync(join(home, 'native.log')) ? readFileSync(join(home, 'native.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
        return {...ready, home, rpc, waitForGate, assertResponsive, records, nativeCalls, release, dispose};
    } catch (error) {await dispose(); throw error;}
}

describe('emitted default-runner Windows Sandbox HTTP responsiveness', () => {
    it.each(['sandbox-registration', 'sandbox-minimize'] as const)('keeps health and other-owner RPC responsive during %s', async phase => {
        const fixture = await createAndroidHttpFixture(phase);
        try {
            const pending = fixture.rpc(0, 'broker.command.invoke', {backend: 'windows-sandbox', command: 'device_start',
                deviceId: 'responsive-sandbox', minimized: phase === 'sandbox-minimize', dryRun: false});
            await fixture.waitForGate(pending);
            await fixture.assertResponsive(pending);
            expect(fixture.records()).toEqual([expect.objectContaining({status: 'stopped'})]);
            fixture.release();
            const reply = await pending.result;
            expect(reply, JSON.stringify({reply, calls: fixture.nativeCalls()})).toMatchObject({status: 200, body: {ok: true, result: {
                device: {id: 'responsive-sandbox', status: 'running', ...(phase === 'sandbox-minimize' ? {minimizeConfirmed: true} : {})},
                execution: {command: {status: 0}},
            }}});
        } finally {await fixture.dispose();}
    });
});

describe('emitted default-runner Android HTTP responsiveness', () => {
    it('answers others during native create, and keeps the port it chose until the emulator is recorded', async () => {
        const fixture = await createAndroidHttpFixture('create');
        try {
            const params = {backend: 'android-emulator', command: 'device_create', deviceId: 'responsive-pixel', name: 'Responsive Pixel', port: 5586,
                createAvd: true, systemImage: 'system-images;android-35;google_apis;x86_64'};
            const first = fixture.rpc(0, 'broker.command.invoke', params);
            await fixture.waitForGate(first);
            const conflicting = fixture.rpc(1, 'broker.command.invoke', {...params, deviceId: 'conflicting-pixel'});
            await fixture.assertResponsive(first);
            expect(await conflicting.result).toMatchObject({status: 409, body: {ok: false, error: 'android-emulator-port-conflict'}});
            expect(first.settled()).toBe(false);
            expect(fixture.records()).toEqual([]);
            expect(fixture.records(1)).toEqual([]);
            expect(fixture.nativeCalls().filter(call => call.tool === 'avdmanager' && call.args[0] === 'create')).toHaveLength(1);
            fixture.release();
            const firstReply = await first.result;
            expect(firstReply, JSON.stringify({reply: firstReply, nativeCalls: fixture.nativeCalls()})).toMatchObject({status: 200, body: {ok: true, result: {device: {id: 'responsive-pixel', port: 5586, status: 'stopped'}}}});
            expect(fixture.records()).toEqual([expect.objectContaining({id: 'responsive-pixel', port: 5586, status: 'stopped'})]);
            expect(fixture.records(1)).toEqual([]);
            expect(fixture.nativeCalls().filter(call => call.tool === 'avdmanager' && call.args[0] === 'create')).toHaveLength(1);
        } finally {await fixture.dispose();}
    });

    it('yields during the native boot probe while the same-device stop remains locked', async () => {
        const fixture = await createAndroidHttpFixture('boot');
        try {
            const start = fixture.rpc(0, 'broker.command.invoke', {backend: 'android-emulator', command: 'device_start', deviceId: 'responsive-pixel', waitForBoot: true, bootTimeoutMs: 10000});
            await fixture.waitForGate(start);
            const stop = fixture.rpc(0, 'broker.command.invoke', {backend: 'android-emulator', command: 'device_stop', deviceId: 'responsive-pixel'});
            await fixture.assertResponsive(start);
            expect(stop.settled()).toBe(false);
            expect(fixture.records()).toEqual([expect.objectContaining({...fixture.initial, status: 'starting', lifecycle: {
                runtimeId: expect.any(String), operation: 'start', claimedAt: expect.any(String),
            }})]);
            expect(fixture.nativeCalls().some(call => call.tool === 'adb' && call.args.at(-1) === 'kill')).toBe(false);
            fixture.release();
            expect(await start.result).toMatchObject({status: 200, body: {ok: true, result: {device: {status: 'running', bootReady: true}, boot: {ready: true}}}});
            const stopped = await stop.result;
            expect(stopped, JSON.stringify(stopped)).toMatchObject({status: 200, body: {ok: true, result: {device: {status: 'stopped', bootReady: false}}}});
            expect(fixture.nativeCalls()).toContainEqual(expect.objectContaining({tool: 'process-inventory', args: process.platform === 'win32'
                ? ['-WindowStyle', 'Hidden', '-NoProfile', '-NonInteractive', '-Command', brokerEmulatorInventory]
                : ['-eo', 'args=']}));
            expect(fixture.records()).toEqual([expect.objectContaining({...fixture.initial, status: 'stopped', bootReady: false, preferences: {keep: 'exact-publication-witness'}})]);
        } finally {await fixture.dispose();}
    });

    it('yields during stop inventory and publishes stopped only after the held observation completes', async () => {
        const fixture = await createAndroidHttpFixture('stop-inventory');
        try {
            const stop = fixture.rpc(0, 'broker.command.invoke', {backend: 'android-emulator', command: 'device_stop', deviceId: 'responsive-pixel'});
            await fixture.waitForGate(stop);
            await fixture.assertResponsive(stop);
            expect(fixture.records()).toEqual([fixture.initial]);
            expect(fixture.nativeCalls().some(call => call.tool === 'adb' && call.args.at(-1) === 'kill')).toBe(true);
            fixture.release();
            const stopped = await stop.result;
            expect(stopped, JSON.stringify(stopped)).toMatchObject({status: 200, body: {ok: true, result: {device: {status: 'stopped', bootReady: false}}}});
            expect(fixture.nativeCalls()).toContainEqual(expect.objectContaining({tool: 'process-inventory', args: process.platform === 'win32'
                ? ['-WindowStyle', 'Hidden', '-NoProfile', '-NonInteractive', '-Command', brokerEmulatorInventory]
                : ['-eo', 'args=']}));
            expect(fixture.records()).toEqual([expect.objectContaining({...fixture.initial, status: 'stopped', bootReady: false})]);
        } finally {await fixture.dispose();}
    });

    it('charges owner cleanup native stop and fallback to its captured allowance while retaining committed auxiliary facts', async () => {
        const fixture = await createAndroidHttpFixture('owner-cleanup', {delayInitialIdentity: true});
        try {
            const startedAt = performance.now();
            const cleanup = fixture.rpc(0, 'broker.cleanup.owner', {backend: 'android-emulator', stopDevices: true});
            await fixture.waitForGate(cleanup);
            const {pid: nativePid} = JSON.parse(readFileSync(join(fixture.home, 'entered-owner-cleanup'), 'utf8')) as {pid: number};
            expect(Number.isSafeInteger(nativePid) && nativePid > 0).toBe(true);
            const nativeEndedAtReply = cleanup.result.then(() => !androidHttpFixtureProcessRunning(nativePid), () => false);
            await fixture.assertResponsive(cleanup);
            expect(fixture.records()).toEqual([expect.objectContaining({...fixture.initial, appium: null, status: 'running'})]);
            // Keep the native gate CLOSED. The original parent allowance must bound
            // the real default runner, including failure cleanup, without a fresh 30s stop budget.
            const reply = await androidHttpFixtureBounded(cleanup.result, 25000, 'owner cleanup reset its captured Android execution allowance');
            expect(performance.now() - startedAt).toBeLessThan(26000);
            expect(existsSync(join(fixture.home, 'release-owner-cleanup'))).toBe(false);
            const nativeLog = join(fixture.home, 'cleanup-native.log');
            const cleanupCalls = existsSync(nativeLog) ? readFileSync(nativeLog, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
            expect(await nativeEndedAtReply, 'cleanup RPC must not return and release its device lock while its native stop can still resume: ' + JSON.stringify({reply, nativePid, nativeCalls: fixture.nativeCalls(), cleanupCalls})).toBe(true);
            expect(existsSync(join(fixture.home, 'stop-requested'))).toBe(false);
            expect(existsSync(join(fixture.home, 'active-emulator-5586'))).toBe(true);
            expect(reply).toMatchObject({status: 200, body: {ok: false, result: {changedDevices: 1, failed: 1,
                results: [{stateKey: 'android', devices: [{deviceId: 'responsive-pixel', appium: {cleared: true},
                    stop: {attempted: true, ok: false, execution: {provider: 'adb', timedOut: true}}}]}]}}});
            const execution = reply.body.result.results[0].devices[0].stop.execution;
            expectOwnStopEnded(execution);
            if (process.platform === 'win32') {
                const initialCalls = cleanupCalls.filter(call => call.pid === nativePid && call.kind === 'initial-identity');
                expect(initialCalls).toEqual([expect.objectContaining({status: 0, elapsedMs: expect.any(Number), timeoutMs: expect.any(Number)})]);
                expect(initialCalls[0].elapsedMs).toBeGreaterThanOrEqual(0);
                expect(initialCalls[0].timeoutMs).toBeGreaterThan(0);
                expect(initialCalls[0].admissionCommandMs).toBeGreaterThan(0);
                expect(initialCalls[0].admissionCommandMs).toBeLessThanOrEqual(2000);
                expect(initialCalls[0].admissionCompletionMs).toBeGreaterThan(initialCalls[0].admissionCommandMs);
                // The command's own two seconds, and what ending it may take.
                expect(initialCalls[0].admissionCompletionMs).toBeLessThanOrEqual(2000 + 15000 + 1000);
                expect(initialCalls[0].timeoutMs).toBeLessThanOrEqual(initialCalls[0].admissionCompletionMs);
                expect(initialCalls[0].queryStartedAt).toBeLessThan(initialCalls[0].commandDeadlineAt);
                expect(initialCalls[0].callbackDeliveredAt).toBeGreaterThan(initialCalls[0].commandDeadlineAt);
                expect(initialCalls[0].callbackDeliveredAt).toBeLessThan(initialCalls[0].completionDeadlineAt);
                const ownedCleanupCalls = cleanupCalls.filter(call => call.pid === nativePid && call.kind === 'qualified-tree');
                expect(ownedCleanupCalls).toEqual([expect.objectContaining({
                    kind: 'qualified-tree', startToken: expect.stringMatching(/^windows:/),
                    commandHash: expect.stringMatching(/^[a-f0-9]{64}$/), timeoutMs: expect.any(Number),
                })]);
                expect(ownedCleanupCalls[0].timeoutMs).toBeGreaterThan(0);
                expect(ownedCleanupCalls[0].timeoutMs).toBeLessThanOrEqual(Math.ceil(initialCalls[0].completionDeadlineAt - initialCalls[0].callbackDeliveredAt));
                expect(execution.cleanup).toMatchObject({pid: nativePid});
                expect(execution.error).toContain('timed out');
                expect(execution.stdout).toBe('');
                expect(execution.stderr).toBe('');
            }
            expect(fixture.records()).toEqual([expect.objectContaining({...fixture.initial, appium: null, status: 'running'})]);
            expect(fixture.nativeCalls().filter(call => call.tool === 'adb' && call.args.at(-1) === 'kill')).toHaveLength(1);
            // After it the broker only looks whether the emulator went after all.
            const adbCalls = fixture.nativeCalls().filter(call => call.tool === 'adb').map(call => call.args.slice(call.args[0] === '-s' ? 2 : 0).join(' '));
            expect(adbCalls.slice(adbCalls.indexOf('emu kill') + 1).filter(call => !['devices -l', 'emu avd name'].includes(call))).toEqual([]);
            // Releasing the external gate after the reply must not resurrect the
            // timed-out native command and mutate the runtime after lock release.
            fixture.release();
            expect(await fixture.rpc(1, 'broker.echo', {afterCleanupReply: true}).result).toMatchObject({status: 200, body: {ok: true}});
            expect(androidHttpFixtureProcessRunning(nativePid)).toBe(false);
            expect(existsSync(join(fixture.home, 'stop-requested'))).toBe(false);
            expect(existsSync(join(fixture.home, 'active-emulator-5586'))).toBe(true);
            expect(fixture.records()).toEqual([expect.objectContaining({...fixture.initial, appium: null, status: 'running'})]);
        } finally {await fixture.dispose();}
    });

    // POSIX delivers SIGTERM to the owned Node fixture's handler. Windows native
    // process termination does not provide this externally held handler boundary.
    it.runIf(process.platform !== 'win32').each(['auxiliary-stopped', 'auxiliary-no-stop'] as const)(
        'yields through native auxiliary exit during owner cleanup of %s without early metadata publication', {timeout: 30000}, async phase => {
        const fixture = await createAndroidHttpFixture(phase);
        try {
            const stopDevices = phase === 'auxiliary-stopped';
            const cleanup = fixture.rpc(0, 'broker.cleanup.owner', {backend: 'android-emulator', stopDevices});
            await fixture.waitForGate(cleanup);
            const {pid} = JSON.parse(readFileSync(join(fixture.home, 'entered-' + phase), 'utf8')) as {pid: number};
            expect(pid).toBe((fixture.initial.appium as {serverPid: number}).serverPid);
            expect(androidHttpFixtureProcessRunning(pid)).toBe(true);
            await fixture.assertResponsive(cleanup);
            expect(fixture.records(), 'held native exit must retain the exact owned auxiliary metadata').toEqual([fixture.initial]);
            expect(fixture.nativeCalls().filter(call => call.tool !== 'owned-appium')).toEqual([]);
            fixture.release();
            const reply = await androidHttpFixtureBounded(cleanup.result, 25000, 'auxiliary cleanup did not settle after native exit release');
            expect(reply).toMatchObject({status: 200, body: {ok: true, result: {stopDevices, changedDevices: 1, failed: 0,
                results: [{stateKey: 'android', devices: [{deviceId: 'responsive-pixel', appium: {cleared: true, signal: {attempted: true, ok: true}}}]}]}}});
            expect(reply.body.result.results[0].devices[0]).not.toHaveProperty('stop');
            expect(androidHttpFixtureProcessRunning(pid), 'auxiliary publication follows actual native exit').toBe(false);
            expect(fixture.records()).toEqual([expect.objectContaining({...fixture.initial, appium: null})]);
            expect(existsSync(join(fixture.home, 'stop-requested'))).toBe(false);
            expect(fixture.nativeCalls().filter(call => call.tool !== 'owned-appium')).toEqual([]);
        } finally {await fixture.dispose();}
    });
});

describe('emitted default-runner macOS HTTP responsiveness', () => {
    it('charges helper child startup and module loading to the original start deadline', async () => {
        const fixture = await createAndroidHttpFixture('macos-helper-deadline', {startupMs: 2000});
        try {
            const create = await fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_create',
                name: 'Original deadline helper Mac', provider: 'tart', sshUser: 'guest'}).result;
            expect(create).toMatchObject({status: 200, body: {ok: true}});
            const id = create.body.result.device.id as string;
            const start = await fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_start', deviceId: id,
                waitForBoot: true, bootTimeoutMs: 6000}).result;
            expect(start, JSON.stringify(start)).toMatchObject({status: 200, body: {ok: true, result: {device: {id, status: 'running', bootReady: true}}}});
            expect(JSON.parse(readFileSync(join(fixture.home, 'helper-startup'), 'utf8'))).toMatchObject({startupMs: 2000});
            const native = readFileSync(join(fixture.home, 'helper-native-timeouts'), 'utf8').trim().split('\n')
                .map(line => JSON.parse(line) as {tool: string; timeoutMs: number});
            expect(native.map(call => call.tool)).toEqual(['scp', 'ssh']);
            expect(native[0].timeoutMs, 'the 2 s before child script execution consumes the same 6 s start budget').toBeLessThanOrEqual(4000);
            expect(native[0].timeoutMs).toBeGreaterThan(0);
            expect(native[1].timeoutMs).toBeLessThan(native[0].timeoutMs);
            expect(start.body.result).not.toHaveProperty('helperPreparation.firstFailure');
            expect(fixture.nativeCalls().filter(call => call.tool === 'tart' && call.args[0] === 'run')).toHaveLength(1);
        } finally {await fixture.dispose();}
    });

    it.each(['complete', 'partial-final', 'invalid'] as const)('keeps only the first closed native failure after helper child deadline termination, frame=%s', async mode => {
        const phase = mode === 'invalid' ? 'macos-helper-invalid-frame' : 'macos-helper-killed';
        const fixture = await createAndroidHttpFixture(phase, {progressMode: mode === 'complete' ? undefined : mode});
        try {
            const create = await fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_create',
                name: 'Killed helper Mac', provider: 'tart', sshUser: 'guest'}).result;
            expect(create).toMatchObject({status: 200, body: {ok: true}});
            const id = create.body.result.device.id as string;
            const start = fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_start', deviceId: id,
                waitForBoot: true, bootTimeoutMs: 4000});
            await vi.waitFor(() => {
                expect(existsSync(join(fixture.home, 'helper-progress-written'))).toBe(true);
                expect(existsSync(join(fixture.home, 'helper-retry-held'))).toBe(true);
            }, { interval: 10 });
            expect(JSON.parse(readFileSync(join(fixture.home, 'helper-progress-written'), 'utf8')).bytes).toBeLessThanOrEqual(512);
            await fixture.assertResponsive(start);
            const {pid} = JSON.parse(readFileSync(join(fixture.home, 'helper-child'), 'utf8')) as {pid: number};
            // The start has 4 s, and then its child has to be ended. Windows takes more than a second for that, and longer when it is busy.
            const failed = await androidHttpFixtureBounded(start.result, 20_000, 'parent helper deadline did not settle');
            expect(failed).toMatchObject({status: 502, body: {ok: false, error: 'macos-helper-readiness-timeout', result: {
                helperPreparation: {error: 'macos-helper-readiness-timeout', execution: {timedOut: true}},
            }}});
            // On Windows the helper ends the tree with this code. If it starts too late, the broker ends its own child itself.
            const {status, signal} = failed.body.result.helperPreparation.execution;
            expect([...(process.platform === 'win32' ? [[4294967295, null]] : []), [null, 'SIGKILL']]).toContainEqual([status, signal]);
            if (mode === 'invalid') expect(failed.body.result.helperPreparation).not.toHaveProperty('firstFailure');
            else expect(failed.body.result.helperPreparation.firstFailure).toEqual({provider: 'scp',
                execution: {status: 255, signal: null, timedOut: false}, connection: 'refused'});
            expect(JSON.stringify(failed)).not.toContain('PRIVATE');
            expect(androidHttpFixtureProcessRunning(pid), 'the actual helper child is gone before failure publication').toBe(false);
            expect(fixture.nativeCalls().filter(call => call.tool === 'scp')).toHaveLength(1);
            expect(fixture.nativeCalls().filter(call => call.tool === 'ssh')).toEqual([]);
            expect(fixture.nativeCalls().filter(call => call.tool === 'tart' && call.args[0] === 'run')).toHaveLength(1);
            expect(fixture.records()[0]).toMatchObject({id, status: 'starting', lifecycle: {operation: 'start'}});
            expect(fixture.records()[0].helper?.status).not.toBe('provisioned');
        } finally {await fixture.dispose();}
    });

    it('does not credit an earlier native refusal after the same helper child succeeds', async () => {
        const fixture = await createAndroidHttpFixture('macos-helper-recovered');
        try {
            const create = await fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_create',
                name: 'Recovered helper Mac', provider: 'tart', sshUser: 'guest'}).result;
            expect(create).toMatchObject({status: 200, body: {ok: true}});
            const id = create.body.result.device.id as string;
            const start = await fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_start', deviceId: id,
                waitForBoot: true, bootTimeoutMs: 6000}).result;
            expect(start, JSON.stringify(start)).toMatchObject({status: 200, body: {ok: true, result: {device: {id, status: 'running', helper: {status: 'provisioned'}}}}});
            expect(existsSync(join(fixture.home, 'helper-progress-written'))).toBe(true);
            expect(JSON.stringify(start)).not.toMatch(/PRIVATE|firstFailure/);
            expect(fixture.nativeCalls().filter(call => call.tool === 'scp')).toHaveLength(2);
            expect(fixture.nativeCalls().filter(call => call.tool === 'ssh')).toHaveLength(1);
            expect(fixture.nativeCalls().filter(call => call.tool === 'tart' && call.args[0] === 'run')).toHaveLength(1);
        } finally {await fixture.dispose();}
    });

    it('creates a fresh owner ID and installs its actual helper before cursor readiness', async () => {
        const fixture = await createAndroidHttpFixture('macos-helper');
        try {
            expect(fixture.records()).toEqual([]);
            const create = await fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_create',
                name: 'Fresh helper Mac', provider: 'tart', sshUser: 'guest', sshHost: '192.0.2.20'}).result;
            expect(create).toMatchObject({status: 200, body: {ok: true, result: {device: {status: 'stopped', ssh: {user: 'guest'}}}}});
            const id = create.body.result.device.id as string;
            expect(id).toMatch(/^macos-/);
            expect(create.body.result.device).not.toHaveProperty('helper');
            expect(fixture.records()[0]).not.toHaveProperty('helper');
            const missing = await fixture.rpc(0, 'broker.device.tool.invoke', {backend: 'macos-vm', tool: 'device_cursor_position', deviceId: id}).result;
            expect(missing.body.result.mcpResult.isError, 'a fresh guest cannot report cursor readiness before installation').toBe(true);
            expect(fixture.nativeCalls().filter(call => call.tool === 'ssh' && call.args.at(-1)?.endsWith(' cursor_position'))).toHaveLength(1);
            expect(fixture.nativeCalls().filter(call => call.tool === 'scp')).toEqual([]);

            const start = fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_start', deviceId: id, waitForBoot: true, bootTimeoutMs: 10000});
            await fixture.waitForGate(start);
            const copy = fixture.nativeCalls().find(call => call.tool === 'scp')!;
            expect(copy.cwd).toBe(join(dirname(fixture.home), 'project-a'));
            expect(copy.args.at(-1)).toBe(`guest@192.0.2.20:/tmp/ccc-${id}-guest-helper.sh`);
            expect(readFileSync(copy.args.at(-2)!, 'utf8')).toContain('cursor_position)');
            expect(existsSync(join(fixture.home, 'guest', `ccc-${id}-guest-helper.sh`))).toBe(false);
            expect(fixture.records()).toEqual([expect.objectContaining({id, status: 'starting', lifecycle: {
                runtimeId: expect.any(String), operation: 'start', claimedAt: expect.any(String)}, bootReady: false})]);
            expect(fixture.records()[0]).not.toHaveProperty('helper');

            await fixture.assertResponsive(start);
            expect(fixture.nativeCalls().filter(call => call.tool === 'tart' && call.args[0] === 'stop')).toEqual([]);
            fixture.release();
            const started = await androidHttpFixtureBounded(start.result, 5000, 'helper installation did not settle after release');
            expect(started).toMatchObject({status: 200, body: {ok: true, result: {device: {id, status: 'running', bootReady: true,
                helper: {status: 'provisioned', remoteScriptPath: `/tmp/ccc-${id}-guest-helper.sh`, provisioning: {provider: 'ssh-scp'}}},
                boot: {ready: true, skipped: false, provider: 'tart', ip: '192.0.2.20'}, helper: {status: 'provisioned', provider: 'ssh-scp'},
                execution: {mutatesHost: true}}}});
            expect(started.body.result.device).not.toHaveProperty('lifecycle');

            const cursor = await fixture.rpc(0, 'broker.device.tool.invoke', {backend: 'macos-vm', tool: 'device_cursor_position', deviceId: id}).result;
            expect(cursor).toMatchObject({status: 200, body: {ok: true, result: {mcpResult: {content: expect.any(Array)}}}});
            expect(cursor.body.result.mcpResult.isError).not.toBe(true);
            const payload = JSON.parse(cursor.body.result.mcpResult.content.find((item: {type: string}) => item.type === 'text').text);
            expect(payload.cursor).toEqual({x: 101, y: 202});
            expect(existsSync(join(fixture.home, 'active-macos'))).toBe(true);
            const calls = fixture.nativeCalls();
            const copiedAt = calls.findIndex(call => call.tool === 'scp');
            const permissionAt = calls.findIndex(call => call.tool === 'ssh' && call.args.at(-1)?.startsWith('chmod 700 '));
            const cursorAt = calls.findLastIndex(call => call.tool === 'ssh' && call.args.at(-1)?.endsWith(' cursor_position'));
            expect(copiedAt).toBeGreaterThan(calls.findIndex(call => call.tool === 'tart' && call.args[0] === 'ip'));
            expect(permissionAt).toBeGreaterThan(copiedAt);
            expect(cursorAt).toBeGreaterThan(permissionAt);
            expect(calls.filter(call => call.tool === 'tart' && call.args[0] === 'run')).toHaveLength(1);
            expect(calls.filter(call => call.tool === 'scp')).toHaveLength(1);
            expect(fixture.records()[0]).toMatchObject({id, helper: {status: 'provisioned'}});
        } finally {await fixture.dispose();}
    });

    it('holds the same-device operation lock through native helper installation while serving health and another owner', async () => {
        const fixture = await createAndroidHttpFixture('macos-helper');
        try {
            const create = await fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_create',
                name: 'Locked helper Mac', provider: 'tart', sshUser: 'guest'}).result;
            expect(create).toMatchObject({status: 200, body: {ok: true}});
            const id = create.body.result.device.id as string;
            const start = fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_start', deviceId: id, waitForBoot: true, bootTimeoutMs: 10000});
            await fixture.waitForGate(start);
            const stop = fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_stop', deviceId: id});
            await fixture.assertResponsive(start);
            expect(stop.settled(), 'same-device stop waits for installation and publication').toBe(false);
            expect(fixture.records()[0]).toMatchObject({id, status: 'starting', lifecycle: {operation: 'start'}});
            expect(fixture.records()[0]).not.toHaveProperty('helper');
            expect(fixture.nativeCalls().filter(call => call.tool === 'tart' && call.args[0] === 'stop')).toEqual([]);
            fixture.release();
            expect(await start.result).toMatchObject({status: 200, body: {ok: true, result: {device: {id, status: 'running', helper: {status: 'provisioned'}}}}});
            expect(await stop.result).toMatchObject({status: 200, body: {ok: true, result: {device: {id, status: 'stopped'}}}});
            const calls = fixture.nativeCalls();
            expect(calls.findIndex(call => call.tool === 'tart' && call.args[0] === 'stop'))
                .toBeGreaterThan(calls.findIndex(call => call.tool === 'ssh' && call.args.at(-1)?.startsWith('chmod 700 ')));
            expect(calls.filter(call => call.tool === 'tart' && call.args[0] === 'run')).toHaveLength(1);
            expect(calls.filter(call => call.tool === 'scp')).toHaveLength(1);
            expect(fixture.records()[0]).not.toHaveProperty('lifecycle');
        } finally {await fixture.dispose();}
    });

    it('retains the fresh start recovery record after actual SCP failure and refuses a second launch', async () => {
        const fixture = await createAndroidHttpFixture('macos-helper-failure');
        try {
            const create = await fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_create',
                name: 'Failed helper Mac', provider: 'tart', sshUser: 'guest'}).result;
            expect(create).toMatchObject({status: 200, body: {ok: true}});
            const id = create.body.result.device.id as string;
            const start = fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_start', deviceId: id, waitForBoot: true, bootTimeoutMs: 10000});
            await fixture.waitForGate(start);
            await fixture.assertResponsive(start);
            fixture.release();
            const failed = await androidHttpFixtureBounded(start.result, 5000, 'failing helper installation did not settle');
            expect(failed.status).toBeGreaterThanOrEqual(400);
            expect(failed.body).toMatchObject({ok: false, result: {device: {id, status: 'starting', lifecycle: {operation: 'start'}}, execution: {mutatesHost: true}}});
            expect(fixture.records()[0]).toMatchObject({id, status: 'starting', lifecycle: {operation: 'start'}});
            expect(fixture.records()[0].helper?.status).not.toBe('provisioned');
            expect(existsSync(join(fixture.home, 'guest', `ccc-${id}-guest-helper.sh`))).toBe(false);
            const again = await fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_start', deviceId: id, waitForBoot: true, bootTimeoutMs: 10000}).result;
            expect(again).toMatchObject({status: 409, body: {ok: false}});
            const calls = fixture.nativeCalls();
            expect(calls.filter(call => call.tool === 'tart' && call.args[0] === 'run')).toHaveLength(1);
            expect(calls.filter(call => call.tool === 'scp')).toHaveLength(1);
            expect(calls.filter(call => call.tool === 'ssh' || call.tool === 'tart' && ['stop', 'delete'].includes(call.args[0]))).toEqual([]);
        } finally {await fixture.dispose();}
    });

    it.each(['macos-status', 'macos-status-failure'] as const)(
        'yields during %s native observation without changing either owner record', {timeout: 30000}, async phase => {
        const fixture = await createAndroidHttpFixture(phase);
        try {
            const originalRecords = fixture.owners.map(owner => readFileSync(owner.file));
            const assertRecordsUnchanged = () => fixture.owners.forEach((owner, index) => expect(readFileSync(owner.file)).toEqual(originalRecords[index]));
            for (const [ownerIndex, deviceId] of [[0, 'missing-mac'], [1, 'responsive-mac']] as const) {
                const refused = fixture.rpc(ownerIndex, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_status', deviceId});
                expect(await androidHttpFixtureBounded(refused.result, 3000, 'missing or foreign status admission did not settle')).toMatchObject({
                    status: 404, body: {ok: false, error: 'owner-device-not-found', ownerId: fixture.owners[ownerIndex].id, deviceId},
                });
                expect(fixture.nativeCalls(), 'refused status must not reach any provider').toEqual([]);
                assertRecordsUnchanged();
            }
            const status = fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_status', deviceId: 'responsive-mac'});
            await fixture.waitForGate(status);
            const entered = JSON.parse(readFileSync(join(fixture.home, 'entered-' + phase), 'utf8')) as {pid: number; tool: string; args: string[]};
            expect(entered).toMatchObject({tool: 'tart', args: ['get', fixture.initial.providerInstance]});
            expect(Number.isSafeInteger(entered.pid) && entered.pid > 0).toBe(true);
            expect(androidHttpFixtureProcessRunning(entered.pid), 'held status reached an actual owned native process').toBe(true);
            await fixture.assertResponsive(status);
            assertRecordsUnchanged();
            expect(fixture.nativeCalls()).toEqual([entered]);
            fixture.release();
            const reply = await androidHttpFixtureBounded(status.result, 5000, 'native status did not settle after gate release');
            const failed = phase === 'macos-status-failure';
            expect(reply).toMatchObject({status: failed ? 502 : 200, body: {ok: !failed,
                ...(failed ? {error: 'provider-command-failed'} : {}), result: {
                    ownerId: fixture.owners[0].id, backend: 'macos-vm', deviceId: 'responsive-mac', command: 'device_status',
                    device: fixture.initial, invoked: true, dryRun: false,
                    providerCommand: {mode: 'exec', provider: 'tart', args: ['get', fixture.initial.providerInstance]},
                    execution: {mode: 'exec', providerExecution: 'executed', mutatesHost: false, command: {
                        mode: 'exec', provider: 'tart', args: ['get', fixture.initial.providerInstance], status: failed ? 23 : 0,
                        stdout: failed ? 'owned-status-stdout\n' : '{"State":"running"}\n',
                        stderr: failed ? 'owned-status-failure\n' : '',
                    }},
                }}});
            if (!failed) expect(reply.body).not.toHaveProperty('error');
            expect(reply.body.result.device).toEqual(fixture.initial);
            assertRecordsUnchanged();
            expect(fixture.records()).toEqual([fixture.initial]);
            expect(fixture.nativeCalls(), 'status may only execute its single observation, with no Tart lifecycle commands').toEqual([entered]);
            expect(existsSync(join(fixture.home, 'active-macos'))).toBe(true);
            expect(existsSync(join(fixture.home, 'stop-requested'))).toBe(false);
        } finally {await fixture.dispose();}
    });

    it.runIf(process.platform !== 'win32')('retains recovery when default detached launch cannot obtain a native PID', async () => {
        const fixture = await createAndroidHttpFixture('macos-spawn-error');
        try {
            const start = fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_start', deviceId: 'responsive-mac', waitForBoot: false});
            const reply = await androidHttpFixtureBounded(start.result, 5000, 'default detached spawn error did not settle');
            expect(reply).toMatchObject({status: 502, body: {ok: false, error: 'provider-command-failed', result: {invoked: true,
                device: {status: 'starting', lifecycle: {runtimeId: expect.any(String), operation: 'start', claimedAt: expect.any(String)}},
                execution: {mode: 'detached', mutatesHost: true, command: {provider: 'tart', status: null, error: 'detached-provider-launch-unconfirmed'}}}}});
            expect(reply.body.result.execution.command).not.toHaveProperty('pid');
            expect(reply.body).not.toHaveProperty('cause');
            expect(fixture.records()).toEqual([expect.objectContaining({...fixture.initial, status: 'starting', lifecycle: {
                runtimeId: expect.any(String), operation: 'start', claimedAt: expect.any(String),
            }})]);
            expect(fixture.nativeCalls(), 'the invalid-shebang executable never entered an owned native actor').toEqual([]);
            expect(existsSync(join(fixture.home, 'active-macos'))).toBe(false);
            expect(await fixture.rpc(1, 'broker.echo', {afterNativeSpawnError: true}).result).toMatchObject({status: 200, body: {ok: true}});
        } finally {await fixture.dispose();}
    });

    it('yields during the native IP probe while a reserved start retains the same-device operation lock', async () => {
        const fixture = await createAndroidHttpFixture('macos-boot');
        try {
            const start = fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_start', deviceId: 'responsive-mac', waitForBoot: true, bootTimeoutMs: 10000});
            await fixture.waitForGate(start);
            const stop = fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_stop', deviceId: 'responsive-mac'});
            await fixture.assertResponsive(start);
            expect(stop.settled()).toBe(false);
            expect(fixture.records()).toEqual([expect.objectContaining({...fixture.initial, status: 'starting', lifecycle: {
                runtimeId: expect.any(String), operation: 'start', claimedAt: expect.any(String),
            }})]);
            expect(fixture.nativeCalls().filter(call => call.tool === 'tart' && call.args[0] === 'stop')).toHaveLength(0);
            fixture.release();
            expect(await start.result).toMatchObject({status: 200, body: {ok: true, result: {device: {status: 'running', bootReady: true}, execution: {mutatesHost: true}}}});
            expect(await stop.result).toMatchObject({status: 200, body: {ok: true, result: {device: {status: 'stopped'}}}});
            expect(fixture.records()[0]).toMatchObject({...fixture.initial, status: 'stopped'});
            expect(fixture.records()[0].lifecycle ?? null).toBeNull();
            expect(fixture.nativeCalls().filter(call => call.tool === 'tart' && call.args[0] === 'stop')).toHaveLength(1);
        } finally {await fixture.dispose();}
    });

    it('settles a held native owner-cleanup stop before replying and preserves pending recovery through its captured deadline', async () => {
        const fixture = await createAndroidHttpFixture('macos-owner-cleanup');
        try {
            const startedAt = performance.now();
            const cleanup = fixture.rpc(0, 'broker.cleanup.owner', {backend: 'macos-vm', stopDevices: true});
            await fixture.waitForGate(cleanup);
            const {pid: nativePid} = JSON.parse(readFileSync(join(fixture.home, 'entered-macos-owner-cleanup'), 'utf8')) as {pid: number};
            expect(Number.isSafeInteger(nativePid) && nativePid > 0).toBe(true);
            const nativeEndedAtReply = cleanup.result.then(() => !androidHttpFixtureProcessRunning(nativePid), () => false);
            await fixture.assertResponsive(cleanup);
            expect(fixture.records()).toEqual([fixture.initial]);
            const reply = await androidHttpFixtureBounded(cleanup.result, 25000, 'owner cleanup reset its captured macOS execution allowance');
            expect(performance.now() - startedAt).toBeLessThan(26000);
            expect(existsSync(join(fixture.home, 'release-macos-owner-cleanup'))).toBe(false);
            expect(await nativeEndedAtReply, 'cleanup must settle its finite native stop before replying or releasing the operation lock').toBe(true);
            expect(reply).toMatchObject({status: 200, body: {ok: false, result: {changedDevices: 0, failed: 1,
                results: [{stateKey: 'macos', devices: [{deviceId: 'responsive-mac', stop: {attempted: true, ok: false,
                    execution: {provider: 'tart', timedOut: true}}}]}]}}});
            expectOwnStopEnded(reply.body.result.results[0].devices[0].stop.execution);
            if (process.platform === 'win32') {
                const cleanupCalls = readFileSync(join(fixture.home, 'cleanup-native.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
                const ownedCleanupCalls = cleanupCalls.filter(call => call.pid === nativePid);
                expect(ownedCleanupCalls).toEqual([expect.objectContaining({
                    kind: 'qualified-tree', commandHash: expect.stringMatching(/^[a-f0-9]{64}$/), timeoutMs: expect.any(Number),
                })]);
                expect(ownedCleanupCalls[0].timeoutMs).toBeGreaterThan(0);
                expect(ownedCleanupCalls[0].timeoutMs).toBeLessThanOrEqual(2000);
            }
            expect(fixture.records()).toEqual([fixture.initial]);
            expect(existsSync(join(fixture.home, 'stop-requested'))).toBe(false);
            expect(existsSync(join(fixture.home, 'active-macos'))).toBe(true);
            expect(fixture.nativeCalls().filter(call => call.tool === 'tart' && call.args[0] === 'stop')).toHaveLength(1);
            // A later same-device command crosses the released operation lock while
            // the failed stop gate is still closed, after its owned process has ended.
            const pendingStart = await fixture.rpc(0, 'broker.command.invoke', {backend: 'macos-vm', command: 'device_start', deviceId: 'responsive-mac', waitForBoot: false}).result;
            expect(pendingStart).toMatchObject({status: 409, body: {ok: false}});
            fixture.release();
            expect(await fixture.rpc(1, 'broker.echo', {afterCleanupReply: true}).result).toMatchObject({status: 200, body: {ok: true}});
            expect(androidHttpFixtureProcessRunning(nativePid)).toBe(false);
            expect(existsSync(join(fixture.home, 'stop-requested'))).toBe(false);
            expect(existsSync(join(fixture.home, 'active-macos'))).toBe(true);
            expect(fixture.records()).toEqual([fixture.initial]);
        } finally {await fixture.dispose();}
    });
});
