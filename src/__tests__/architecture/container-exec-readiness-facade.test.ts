import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dockerInfoAnswer } from "../helpers/docker-info.js";
import { createHash } from "node:crypto";
import type { SpawnSyncReturns } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { apart, normalizeNativeRuntimeCall, preloadNativeRuntimeFixture } from "../helpers/native-runtime-fixture.js";

const native = vi.hoisted(() => ({
    spawn: vi.fn(), exists: vi.fn(), stat: vi.fn(), lstat: vi.fn(), read: vi.fn(), write: vi.fn(),
    realpath: vi.fn(), mkdir: vi.fn(), open: vi.fn(), fstat: vi.fn(), close: vi.fn(), rm: vi.fn(),
    chmod: vi.fn(), readdir: vi.fn(), unlink: vi.fn(), rename: vi.fn(), readSync: vi.fn(),
    root: process.platform === "win32" ? "C:\\ccc-exec-readiness-fixture" : "/ccc-exec-readiness-fixture",
}));
// These containers are made with their folders. How folders are attached later has its own tests.
vi.mock("../../container/adapters/ssh-agent-link.js", () => ({ sshAgentLink: () => "/fixture/ssh-agent", pointSshAgentLink: () => {}, presentSshAgent: () => null, standInForAgent: () => undefined, startedWithAgent: () => true }));
vi.mock("../../container/adapters/attached-folders.js", async original => ({ ...await original<typeof import("../../container/adapters/attached-folders.js")>(), canAttachFolders: () => false, attachedBefore: () => false }));
vi.mock("../../folder-access.js", async original => ({ ...await original<typeof import("../../folder-access.js")>(), allowedFolders: () => [] }));
vi.mock("../../container/adapters/isolated-network.js", () => ({ ISOLATED_NETWORK: "ccc-isolated", ensureIsolatedNetwork: () => "ccc-isolated" }));
vi.mock("child_process", async original => ({
    ...await original<typeof import("node:child_process")>(), spawnSync: native.spawn,
}));
vi.mock("fs", async original => ({
    ...await original<typeof import("node:fs")>(),
    existsSync: native.exists, statSync: native.stat, lstatSync: native.lstat,
    readFileSync: (selected: unknown, ...args: unknown[]) => {
        // The real device-lab module reads only this owned manifest during import.
        if (selected instanceof URL && selected.href === new URL("../package.json", import.meta.resolve("@ccc/device-lab/version.js")).href) {
            return JSON.stringify({ version: "0.0.0-fixture" });
        }
        return native.read(selected, ...args);
    },
    writeFileSync: native.write, realpathSync: Object.assign(native.realpath, { native: native.realpath }),
    mkdirSync: native.mkdir, openSync: native.open, fstatSync: native.fstat,
    closeSync: native.close, rmSync: native.rm, chmodSync: native.chmod,
    readdirSync: native.readdir, unlinkSync: native.unlink, renameSync: native.rename,
    readSync: native.readSync,
}));
vi.mock("@ccc/safe-files", async original => ({
    ...await original<typeof import("@ccc/safe-files")>(),
    createBelow: (root: string, selected: string, content: string) => native.write(path.join(root, selected), content),
    readBelow: (root: string, selected: string) => native.read(path.join(root, selected)),
    removeBelow: () => undefined,
}));
// This file system answers for every path, so no profile state can be read from it.
vi.mock("../../account/adapters/profile-settings.js", () => ({ separateFolder: () => undefined }));
vi.mock("os", async original => ({
    ...await original<typeof import("node:os")>(),
    homedir: () => `${native.root}${process.platform === "win32" ? "\\" : "/"}home`,
}));

const actualFs = await vi.importActual<typeof import("node:fs")>("fs");
const actualOs = await vi.importActual<typeof import("node:os")>("os");
native.root = actualFs.mkdtempSync(path.join(actualOs.tmpdir(), "ccc-exec-readiness-"));
const lockDescriptors = new Set<number>();

function fixturePaths(host: typeof path, root: string) {
    const contains = (parent: string, selected: string) => {
        const relative = host.relative(parent, selected);
        return host.isAbsolute(selected) && !host.isAbsolute(relative)
            && relative !== ".." && !relative.startsWith(`..${host.sep}`);
    };
    return {
        root, home: host.join(root, "home"), project: host.join(root, "project"), contains,
        hostMarker: (selected: string) => host.basename(selected),
        guestMarker: (selected: string) => path.posix.basename(selected),
        mount(value: string) {
            const match = value.match(/^(.*):(\/[^:]+)(?::ro)?$/)!;
            return { Source: match[1], Destination: match[2], Type: host.isAbsolute(match[1]) ? "bind" : "volume", RW: !value.endsWith(":ro") };
        },
    };
}
const fixtureHost = fixturePaths(path, native.root);
const runtimeSocket = path.join(native.root, "engine.sock");
const lockHome = path.join(fixtureHost.home, ".ccc");
const lockDirectories = new Set([lockHome, path.join(lockHome, "locks"), path.join(lockHome, "run"), path.join(lockHome, "run", "locks")]);
const authorityDirectory = path.join(lockHome, "runtime-bind-authority");
function ownedStatePath(selected: string): boolean {
    return lockDirectories.has(selected) || ownedLockFile(selected)
        || selected === authorityDirectory || fixtureHost.contains(authorityDirectory, selected);
}
function ownedLockFile(selected: string): boolean {
    if (!lockDirectories.has(path.dirname(selected))) return false;
    const name = path.basename(selected);
    const lock = /^(?:codex-state\.lock|identity-[a-f0-9]{64}\.lock|[a-z0-9-]+\.(?:container-lifecycle|project-family-lifecycle)\.guard)(?:\.[a-f0-9]{16}\.release)?$/;
    return lock.test(name) && (path.dirname(selected) !== lockHome || /^codex-state\.lock(?:\.|$)/.test(name));
}
const ownedSource = fileURLToPath(new URL("../../", import.meta.url));
const unavailablePowerShell = path.win32.join("\\\\?\\GLOBALROOT\\SystemRoot\\System32", "WindowsPowerShell", "v1.0", "powershell.exe");
function fakePath(selected: string): string {
    if (selected === unavailablePowerShell) throw Object.assign(new Error("unavailable fixture process identity"), { code: "ENOENT" });
    expect(fixtureHost.contains(native.root, selected) || fixtureHost.contains(ownedSource, selected)
        || /^\/proc\/(?:\d+\/(?:stat|cmdline)|sys\/kernel\/random\/boot_id|self\/ns\/pid)$/.test(selected)
        || ["/.dockerenv", "/run/.containerenv", "/etc/machine-id"].includes(selected), `Unexpected fixture filesystem path: ${selected}`).toBe(true);
    return selected;
}

// Public Docker, native composition, lifecycle/readiness applications and runtime stay real.
const docker = await import("../../docker.js");
const runtime = await import("../../container-runtime.js");
const containerIdentity = await import("../../container-identity.js");
const id = "a".repeat(64);
const baseImageId = `sha256:${"b".repeat(64)}`;
const identityImageId = `sha256:${"c".repeat(64)}`;
const project = fixtureHost.project;
type Path = "running" | "restart";
/** Who runs in it is asked first, and that is also how a container shows that it answers at all. */
const asksForUser = (args: string[]) => args[0] === "exec" && args[1] === id && args[2] === "sh" && Boolean(args[4]?.includes("$(id -un)"));
const NativeSharedArrayBuffer = globalThis.SharedArrayBuffer;
const nativeCall = (call: unknown[]) => normalizeNativeRuntimeCall(call) as [string, string[], { encoding?: string | null; timeout?: number }];
const nativeCalls = () => native.spawn.mock.calls.map(nativeCall);

function result(status = 0, stdout = ""): SpawnSyncReturns<string> {
    return { status, stdout, stderr: "", pid: 1, output: [], signal: null };
}
function thrown(operation: () => unknown): unknown {
    try { operation(); } catch (error) { return error; }
    throw new Error("Expected exception");
}

function fixture(lifecyclePath: Path, outcomes = [false, false, true]) {
    actualFs.mkdirSync(lockHome, { recursive: true, mode: 0o700 });
    const trace: string[] = [];
    const waits: Array<[unknown, number, number | bigint, number]> = [];
    const state = {
        existing: false, running: true, armed: false, active: false,
        now: 0, looksBefore: lifecyclePath === "running" ? 2 : 1, probes: 0, clocks: 0, sleeps: 0, probeDuration: 10,
        failureStep: "", failure: undefined as unknown,
        afterProbe: undefined as undefined | (() => void),
        runArgs: [] as string[], asksOneByOne: false,
    };
    const visit = (step: string, entry: string) => {
        trace.push(entry);
        if (state.failureStep === step) throw state.failure;
    };
    preloadNativeRuntimeFixture(runtime, { runtime: "docker", flavor: "docker-native", remote: false, dockerDesktop: false, socketPath: runtimeSocket });
    const identity = containerIdentity.resolveContainerIdentity();
    const identityLabels = { ...containerIdentity.getIdentityLabels(identity), "ccc.identity.base": baseImageId };
    native.exists.mockImplementation((selected: string) => { if (selected !== "/dev/kvm") fakePath(selected); return false; });
    native.realpath.mockImplementation(fakePath);
    const stat = (selected: string, options?: { bigint?: boolean }) => { fakePath(selected); if (ownedStatePath(selected)) return actualFs.lstatSync(selected, options); return ({
        isSymbolicLink: () => false,
        isDirectory: () => !selected.endsWith(".json") && !selected.includes(".guard"),
        isFile: () => selected.endsWith(".json") || selected.includes(".guard"),
        dev: 1, ino: 1, size: 16, gid: 100, mode: 0o100600, nlink: 1,
    }); };
    native.lstat.mockImplementation(stat);
    native.stat.mockImplementation(stat);
    native.fstat.mockImplementation((descriptor: number, options?: { bigint?: boolean }) => lockDescriptors.has(descriptor) ? actualFs.fstatSync(descriptor, options) : stat(path.join(native.root, "owner.json")));
    native.read.mockImplementation((selected: string, encoding: BufferEncoding | undefined) => { fakePath(selected); if (ownedStatePath(selected)) return actualFs.readFileSync(selected, { encoding: encoding ?? null }); return encoding ? "fixture" : Buffer.from("fixture"); });
    native.readdir.mockImplementation((selected: string) => {
        fakePath(selected);
        return selected === authorityDirectory ? actualFs.readdirSync(selected)
            : lockDirectories.has(selected) ? actualFs.readdirSync(selected).filter(entry => ownedLockFile(path.join(selected, entry))) : [];
    });
    native.readSync.mockImplementation((descriptor: number, buffer: Buffer, offset: number, length: number, position: number | null) =>
        lockDescriptors.has(descriptor) ? actualFs.readSync(descriptor, buffer, offset, length, position) : 0);
    const markers = new Map<string, string>();
    native.write.mockImplementation((selected: string | number, content: string, options?: import("node:fs").WriteFileOptions) => {
        if (typeof selected === "number" && lockDescriptors.has(selected)) return actualFs.writeFileSync(selected, content);
        if (typeof selected === "string" && ownedStatePath(selected)) return actualFs.writeFileSync(selected, content, options);
        if (typeof selected === "string") markers.set(fixtureHost.hostMarker(fakePath(selected)), content);
    });
    // Global lock and authority records share genuine private storage. Preserve
    // bigint metadata and descriptor IO used by the native authority adapter.
    native.mkdir.mockImplementation((selected: string, options?: import("node:fs").MakeDirectoryOptions) => {
        fakePath(selected);
        if (ownedStatePath(selected)) return actualFs.mkdirSync(selected, options);
    });
    native.open.mockImplementation((selected: string, flags: string | number, mode?: number) => {
        fakePath(selected);
        if (!ownedStatePath(selected)) return 1;
        if (!lockDirectories.has(selected) && selected !== authorityDirectory) actualFs.mkdirSync(path.dirname(selected), { recursive: true, mode: 0o700 });
        const descriptor = actualFs.openSync(selected, flags, mode);
        lockDescriptors.add(descriptor);
        return descriptor;
    });
    native.close.mockImplementation((descriptor: number) => {
        if (lockDescriptors.delete(descriptor)) actualFs.closeSync(descriptor);
    });
    native.rename.mockImplementation((source: string, destination: string) => {
        fakePath(source); fakePath(destination);
        if (ownedStatePath(source) || ownedStatePath(destination)) {
            expect(ownedStatePath(source) && ownedStatePath(destination)).toBe(true);
            actualFs.renameSync(source, destination);
        }
    });
    native.rm.mockImplementation((selected: string) => {
        fakePath(selected);
        if (ownedStatePath(selected)) actualFs.rmSync(selected, { force: true });
    });
    native.unlink.mockImplementation((selected: string) => {
        fakePath(selected);
        if (ownedStatePath(selected)) actualFs.unlinkSync(selected);
    });
    native.chmod.mockImplementation((selected: string, mode: number) => {
        fakePath(selected);
        if (ownedStatePath(selected)) actualFs.chmodSync(selected, mode);
    });
    vi.spyOn(Date, "now").mockImplementation(function (this: unknown) {
        if (state.active) visit(`clock:${++state.clocks}`, `now:${state.now}`);
        return state.now;
    });
    vi.spyOn(Atomics, "wait").mockImplementation(function (this: unknown, sleeper, index, value, timeout) {
        if (state.active) {
            waits.push([sleeper, index, value, timeout!]);
            visit(`sleep:${++state.sleeps}`, `sleep:${timeout}`);
            state.now += timeout!;
        }
        return "timed-out";
    });
    vi.stubGlobal("SharedArrayBuffer", new Proxy(NativeSharedArrayBuffer, {
        construct(constructor, args) {
            if (state.active) visit("allocation", `allocate:${args[0]}`);
            return Reflect.construct(constructor, args);
        },
    }));
    native.spawn.mockImplementation((...rawCall) => {
        const [, args, options] = nativeCall(rawCall);
        if (args[0] === "info" && args.includes("{{.ID}}")) {
            expect(rawCall[0]).toBe("/fixture/runtime/docker");
            expect(args).toEqual(["info", "--format", "{{.ID}}"]);
            expect(options).toEqual({ ...apart, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 10_000, killSignal: "SIGKILL", windowsHide: true });
            return result(0, "fixture-daemon-id\n");
        }
        if (args[0] === "exec" && args.includes("/usr/bin/docker")) {
            expect(rawCall[0]).toBe("/fixture/runtime/docker");
            expect(args).toEqual(["exec", "--user", "root", id, "/usr/bin/docker", "--host", "unix:///var/run/docker.sock", "info", "--format", "{{.ID}}"]);
            expect(options).toEqual({ ...apart, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 10_000, killSignal: "SIGKILL", windowsHide: true });
            return result(0, "fixture-daemon-id\n");
        }
        if (args[0] === "--version") return result(0, "Docker version 28.0.0");
        if (args[0] === "info" && args[2] === "{{json .}}") return result(0, dockerInfoAnswer("Linux"));
        if (args[0] === "images") return result(0, "image-id");
        if (args[0] === "image" && args[1] === "inspect") {
            expect(args[2]).toMatch(/^ccc-identity:[a-f0-9]{64}$/);
            return result(0, JSON.stringify([{ Id: identityImageId, Config: { User: "ccc", Labels: identityLabels } }]));
        }
        if (args[0] === "inspect" && args.includes("{{.Id}}")) return result(0, baseImageId);
        if (args[0] === "run" && args[1] === "--rm") {
            if (args.at(-1) === 'set -eu; printf "%s:%s" "$(id -u ccc)" "$(id -g ccc)"') {
                expect(args.slice(0, 9)).toEqual(["run", "--rm", "--network", "none", "--user", "root", "--entrypoint", "/bin/sh", identityImageId]);
                return result(0, `${identity.uid}:${identity.gid}`);
            }
            expect(args.slice(0, 9)).toEqual(["run", "--rm", "--network", "none", "--user", "ccc", "--entrypoint", "/bin/sh", identityImageId]);
            return result(0, `${identity.uid}:${identity.gid}:/home/ccc:ccc`);
        }
        if (args[0] === "run") { state.runArgs = [...args]; return result(0, id); }
        if (args[0] === "start") { state.running = true; return result(); }
        if (args[0] === "ps" && args[1] === "-aq") return result(0, state.existing ? id : "");
        if (args[0] === "ps" && args[1] === "-q") return result(0, state.existing && state.running ? id : "");
        if (args[0] === "inspect" && args.includes("{{.State.Running}}")) return result(0, String(state.existing && state.running));
        if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) return result(0, `${id}|${state.running}`);
        if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}|{{.Image}}")) return result(0, `${id}|${state.running}|${identityImageId}`);
        if (args[0] === "inspect" && args.includes("{{json .}}")) {
            // One that runs is asked right after the last look whether it answers.
            if (state.armed && state.running && --state.looksBefore === 0) state.active = true;
            const mounts: Array<{ Source: string; Destination: string; Type: string; RW: boolean }> = [];
            const labels: Record<string, string> = {};
            const env: string[] = [];
            for (let index = 0; index < state.runArgs.length; index++) {
                const argument = state.runArgs[index];
                const value = state.runArgs[index + 1];
                if (argument === "-v") {
                    mounts.push(fixtureHost.mount(value));
                }
                if (argument === "--tmpfs") mounts.push({ Source: "", Destination: value.split(":")[0], Type: "tmpfs", RW: true });
                if (argument === "--label") labels[value.slice(0, value.indexOf("="))] = value.slice(value.indexOf("=") + 1);
                if (argument === "-e") env.push(value);
            }
            return result(0, JSON.stringify({ Id: id, Image: identityImageId, State: { Running: state.running }, Mounts: mounts, Config: { Labels: labels, Env: env, User: "ccc" }, HostConfig: { Init: true, Devices: [], DeviceRequests: [], GroupAdd: [], Privileged: false } }));
        }
        if (asksForUser(args)) {
            const answer = result(0, `${identity.uid}:${identity.gid}:ccc:/home/ccc`);
            if (!state.armed || outcomes[state.probes - 1]) return answer;
            const attempt = ++state.probes;
            visit(`probe:${attempt}`, `probe:${args[1]}:${options?.timeout}`);
            state.now += state.probeDuration;
            state.afterProbe?.();
            return outcomes[attempt - 1] && state.probeDuration <= options!.timeout! ? answer : result(1);
        }
        // Successful readiness proceeds to synchronization/proofs, outside the retry trace.
        if (state.active && state.probes > 0 && outcomes[state.probes - 1]) state.active = false;
        if (args[0] === "exec" && args[2] === "sha256sum") {
            if (state.asksOneByOne) return result(1);
            return result(0, args.slice(4).map(place => `${createHash("sha256").update(markers.get(fixtureHost.guestMarker(place)) ?? "fixture").digest("hex")}  ${place}\n`).join(""));
        }
        if (args[0] === "exec" && args[2] === "cat") {
            if (options?.encoding === null) return { ...result(), stdout: Buffer.from("fixture") };
            return result(0, markers.get(fixtureHost.guestMarker(args[3])) ?? "");
        }
        return result();
    });
    // The setup call produces authentic managed mounts, labels and environment.
    docker.startProjectContainer(project, () => {});
    state.existing = true;
    state.running = lifecyclePath !== "restart";
    state.armed = true;
    state.now = 0;
    trace.length = 0;
    native.spawn.mockClear();
    native.rename.mockClear();
    const guard = vi.fn(() => false);
    const ready = vi.fn();
    const start = () => docker.startProjectContainer(project, () => {}, { replacementGuard: guard, onReady: ready });
    return { state, trace, waits, guard, ready, start };
}

function assertPreserved() {
    expect(nativeCalls().filter(call => ["stop", "rm"].includes(call[1][0])
        || (call[1][0] === "run" && call[1][1] !== "--rm"))).toEqual([]);
}
const successTrace = ["allocate:4", "now:0", "now:0", `probe:${id}:5000`, "now:10", "sleep:75", "now:85", `probe:${id}:5000`, "now:95", "sleep:75", "now:170", `probe:${id}:5000`];
// The live mount proof allocates its bounded retry session only after readiness
// succeeds; exhaustion retains its original trace.
const liveProofTrace = ["allocate:4"];
const failureTrace = [...successTrace, "now:180"];

function assertStartupLockFinalized() {
    // The public entrypoint now owns the host-wide startup lock. Its release
    // runs after readiness (including throws). Its bounded rename uses the
    // native clock captured at import, outside the retry policy trace.
    const releases = native.rename.mock.calls.filter(call => path.basename(call[0]) === "codex-state.lock");
    expect(releases).toHaveLength(1);
    expect(releases[0][1]).toMatch(/codex-state\.lock\.[a-f0-9]{16}\.release$/);
}

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("DEBUG", ""); vi.stubEnv("SSH_AUTH_SOCK", ""); vi.stubEnv("WSL_DISTRO_NAME", "");
    vi.stubEnv("container", ""); vi.stubEnv("CCC_RUNTIME_SOCKET", runtimeSocket);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
    try { nativeCalls(); }
    finally {
        for (const descriptor of lockDescriptors) actualFs.closeSync(descriptor);
        lockDescriptors.clear();
        actualFs.rmSync(fixtureHost.home, { recursive: true, force: true });
        vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); runtime._resetRuntimeCacheForTest();
    }
});
afterAll(() => actualFs.rmSync(native.root, { recursive: true, force: true }));

describe("public startProjectContainer through real exec readiness", () => {
    it.each([
        { host: path.posix, root: "/fake", project: "/fake/project", marker: "/fake/project/.ccc-marker" },
        { host: path.win32, root: "C:\\fake", project: "C:\\fake\\project", marker: "C:\\fake\\project\\.ccc-marker" },
    ])("uses fixture host transformations for $root and POSIX guest marker lookup", example => {
        const host = fixturePaths(example.host, example.root);
        expect(host.project).toBe(example.project);
        expect(example.host.isAbsolute(host.home)).toBe(true);
        expect(host.contains(host.root, host.project)).toBe(true);
        expect(host.contains(host.root, `${host.root}-outside${example.host.sep}project`)).toBe(false);
        expect(host.mount(`${host.project}:/project/selected:ro`)).toEqual({ Source: host.project, Destination: "/project/selected", Type: "bind", RW: false });
        expect(host.mount("ccc-volume:/home/ccc/data").Type).toBe("volume");
        const stored = new Map([[host.hostMarker(example.marker), "challenge"]]);
        expect(stored.get(host.guestMarker("/project/selected/.ccc-marker"))).toBe("challenge");
    });
    it.each(["running", "restart"] as const)("retries and joins the selected ID on guarded %s", path => {
        const f = fixture(path);
        expect(f.start()).toBe(docker.getContainerName(project));
        expect(f.ready).toHaveBeenCalledExactlyOnceWith(id, { startedByInvocation: path === "restart" });
        expect(f.trace).toEqual([...successTrace, ...liveProofTrace]);
        const probes = nativeCalls().filter(call => asksForUser(call[1]));
        expect(probes.map(call => call[2])).toEqual(Array.from({ length: 3 }, () => ({ encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000, killSignal: "SIGKILL" })));
        expect(f.waits).toHaveLength(2);
        expect(f.waits[0][0]).toBeInstanceOf(Int32Array);
        expect((f.waits[0][0] as Int32Array).byteLength).toBe(4);
        expect(f.waits[1][0]).toBe(f.waits[0][0]);
        expect(f.waits.map(wait => wait.slice(1))).toEqual([[0, 0, 75], [0, 0, 75]]);
        expect(nativeCalls().filter(call => call[1][0] === "start").map(call => call[1])).toEqual(path === "restart" ? [["start", id]] : []);
        expect(f.guard).not.toHaveBeenCalled();
        assertPreserved();
    });

    /** Each question is a new process, which takes several times as long on Windows. */
    it.each(["running", "restart"] as const)("asks the engine only what it does not know yet (%s)", path => {
        const asked = (alone: boolean) => {
            const f = fixture(path, [true]);
            f.state.asksOneByOne = alone;
            f.start();
            expect(f.ready).toHaveBeenCalledExactlyOnceWith(id, { startedByInvocation: path === "restart" });
            // On Windows Git is asked for its line ends, too.
            return nativeCalls().filter(([, args]) => args[0] !== "config").map(([, args]) => args[0] === "exec" ? `exec ${args[args.indexOf(id) + 1]}` : args[0]);
        };
        const together = asked(false);
        expect(together).toEqual([
            "images", "inspect", "inspect", "image", "run", // the image
            "ps", "inspect", // the container that is there
            "ps", "ps", // whether one of an earlier version is left, until none is
            "inspect",
            // Only on Linux a helper container has something to do before the start.
            ...(path === "restart" ? [...(process.platform === "linux" ? ["run"] : []), "start", "inspect", "inspect"] : []),
            "exec sh", "exec sha256sum", "inspect", // who runs in it, and its folders
            "exec sh", "inspect", // SSH keys
        ]);
        // One that does not answer all together is asked for each place, as before.
        const alone = asked(true);
        expect(alone.filter(call => call !== "exec cat")).toEqual(together);
        expect(alone.filter(call => call === "exec cat").length).toBeGreaterThan(5);
    });

    it.each(["running", "restart"] as const)("preserves %s after exhaustion with no join or destructive fallback", path => {
        const f = fixture(path, [false, false, false]);
        expect(() => f.start()).toThrow(/did not answer.*run the same command again/);
        expect(f.trace).toEqual(failureTrace);
        assertStartupLockFinalized();
        expect(f.ready).not.toHaveBeenCalled();
        expect(f.guard).not.toHaveBeenCalled();
        assertPreserved();
    });

    it.each([250, 5000])("joins a healthy guarded container whose exec takes %i ms", duration => {
        const f = fixture("running", [true]);
        f.state.probeDuration = duration;
        expect(f.start()).toBe(docker.getContainerName(project));
        expect(f.trace).toEqual(["allocate:4", "now:0", "now:0", `probe:${id}:5000`, ...liveProofTrace]);
        expect(f.state.now).toBe(duration);
        expect(f.state.probes).toBe(1);
        expect(f.waits).toEqual([]);
        expect(f.ready).toHaveBeenCalledExactlyOnceWith(id, { startedByInvocation: false });
        expect(f.guard).not.toHaveBeenCalled();
        assertPreserved();
    });
});

describe("native retry failure identity and late effects", () => {
    const stages = ["allocation", "clock:1", "clock:2", "probe:1", "clock:3", "sleep:1", "clock:4", "probe:2", "clock:5", "sleep:2", "clock:6", "probe:3", "clock:7"];
    it.each(stages)("preserves Error/non-Error at %s without later retry or destructive effects", stage => {
        for (const failure of [new Error(stage), { stage }]) {
            const f = fixture("running", [false, false, false]);
            f.state.failureStep = stage; f.state.failure = failure;
            expect(thrown(f.start)).toBe(failure);
            const index = stages.indexOf(stage);
            expect(f.trace).toEqual(failureTrace.slice(0, index + 1));
            assertStartupLockFinalized();
            expect(f.ready).not.toHaveBeenCalled();
            expect(f.guard).not.toHaveBeenCalled();
            assertPreserved();
        }
    });

    it.each(["Promise", "thenable"])("ignores hostile %s Atomics.wait results through the public caller", kind => {
        const f = fixture("running");
        const accesses: string[] = [];
        const ignored = kind === "Promise" ? Promise.resolve("ignored") : {};
        Object.defineProperty(ignored, "then", { get() { accesses.push("then"); throw new Error("must not inspect wait result"); } });
        // Plain replacement keeps Vitest's Promise return tracking outside this assertion.
        Atomics.wait = (function (this: unknown, _sleeper: Int32Array, index: number, value: number, timeout: number) {
            expect([index, value]).toEqual([0, 0]);
            f.trace.push(`sleep:${timeout}`); f.state.now += timeout;
            return ignored;
        }) as unknown as typeof Atomics.wait;
        expect(f.start()).toBe(docker.getContainerName(project));
        expect(f.trace).toEqual([...successTrace, ...liveProofTrace]);
        expect(accesses).toEqual([]);
        expect(f.ready).toHaveBeenCalledExactlyOnceWith(id, { startedByInvocation: false });
        assertPreserved();
    });
});
