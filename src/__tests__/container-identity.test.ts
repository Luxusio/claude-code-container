
/** This owner fakes native process leaves; captured transport compilation remains real. */
vi.mock("../container-runtime.js", async original => {
    const actual = await original<typeof import("../container-runtime.js")>();
    const { NATIVE_RUNTIME_SELECTOR_KEYS } = await import("../runtime/ports/container-runtime-invocation.js");
    let info: ReturnType<typeof actual.getRuntimeInfo> = {
        runtime: "docker", flavor: "docker-native", version: "0.0.0",
        socketPath: "/var/run/docker.sock", rootless: false, remote: false, dockerDesktop: false,
    };
    const preload = (value: Parameters<typeof actual._setRuntimeInfoForTest>[0]) => {
        actual._setRuntimeInfoForTest(value);
        info = actual.getRuntimeInfo();
    };
    preload(info);
    const invocation = () => actual.validateNativeRuntimeInvocation({
        version: 1, runtime: info.runtime, executable: `/fixture/runtime/${info.runtime}`,
        transport: info.runtime === "docker"
            ? { kind: "docker", host: "unix:///fixture/engine.sock", configDirectory: "/fixture/config",
                tls: { enabled: false, verify: false, caFile: null, certFile: null, keyFile: null } }
            : { kind: "podman-local", graphRoot: "/fixture/storage", runRoot: "/fixture/run",
                storageDriver: "overlay", storageOptions: [], transientStore: false },
        selectors: Object.fromEntries(NATIVE_RUNTIME_SELECTOR_KEYS.map(key => [key, null])),
    });
    return { ...actual, getRuntimeInfo: () => info, runtimeCli: () => info.runtime,
        getRuntimeInvocation: invocation,
        runtimeSpawnSync: (args: readonly string[], options?: import("child_process").SpawnSyncOptions) =>
            actual.bindNativeRuntimeInvocation(invocation()).spawnSync(args, options),
        runtimeSpawn: (args: readonly string[], options?: import("child_process").SpawnOptions) =>
            actual.bindNativeRuntimeInvocation(invocation()).spawn(args, options),
        runWithNativeRuntimeInvocation: <T>(_invocation: unknown, operation: () => T): T => operation(),
        _setRuntimeInfoForTest: preload,
        _resetRuntimeCacheForTest: () => { actual._resetRuntimeCacheForTest(); preload({runtime: "docker"}); },
    };
});

function logicalNativeCall(call: unknown[]): unknown[] {
    const [program, argv, options] = call;
    if (program !== "/fixture/runtime/docker" && program !== "/fixture/runtime/podman") return call;
    const runtime = program.endsWith("/docker") ? "docker" : "podman";
    const prefix = runtime === "docker"
        ? ["--config", "/fixture/config", "--host", "unix:///fixture/engine.sock", "--tls=false", "--tlscacert=", "--tlscert=", "--tlskey="]
        : ["--remote=false", "--root", "/fixture/storage", "--runroot", "/fixture/run", "--storage-driver", "overlay", "--transient-store=false"];
    expect((argv as string[]).slice(0, prefix.length)).toEqual(prefix);
    const { env, shell, ...logicalOptions } = options as import("child_process").SpawnSyncOptions;
    expect(shell).toBe(false);
    expect(env?.DOCKER_CONTEXT).toBeUndefined();
    expect(env?.CONTAINER_HOST).toBeUndefined();
    return [runtime, (argv as string[]).slice(prefix.length), logicalOptions];
}

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpawnSyncReturns } from "child_process";
import type { RuntimeInfo } from "../container-runtime.js";
import type { ContainerIdentity } from "../container-identity.js";

const mocks = vi.hoisted(() => ({
    spawn: vi.fn(),
    lock: vi.fn(),
    locked: false,
}));
vi.mock("child_process", async (original) => ({
    ...await original<typeof import("child_process")>(),
    spawnSync: (...args: unknown[]) => mocks.spawn(...logicalNativeCall(args)),
}));
vi.mock("@ccc/device-lab/device-lab-shared-state.js", () => ({ withSharedMutationLock: mocks.lock }));

const {
    IDENTITY_CONTRACT_VERSION,
    resolveContainerIdentity,
    ensureIdentityImage,
    getIdentityLabels,
    getIdentityMiseVolumeName,
    getIdentityCodexPackagesVolumeName,
} = await import("../container-identity.js");
const { _setRuntimeInfoForTest } = await import("../container-runtime.js");

const native: RuntimeInfo = {
    runtime: "docker", flavor: "docker-native", version: "27.0.0",
    socketPath: "/var/run/docker.sock", rootless: false, remote: false, dockerDesktop: false,
};

function result(status = 0, stdout = "", stderr = ""): SpawnSyncReturns<string> {
    return { pid: 1, output: [], stdout, stderr, status, signal: null };
}

beforeEach(() => {
    mocks.spawn.mockReset();
    mocks.lock.mockReset().mockImplementation((_file: string, operation: () => unknown) => {
        expect(mocks.locked).toBe(false);
        mocks.locked = true;
        try { return operation(); } finally { mocks.locked = false; }
    });
    mocks.locked = false;
    _setRuntimeInfoForTest(native);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("container identity policy", () => {
    it("separates both writable caches by mapping and numeric owner", () => {
        const identities = [[1000, 1000], [1001, 1001], [1000, 2000]].map(([uid, gid]) => resolveContainerIdentity(native, "linux", uid, gid));
        identities.push(resolveContainerIdentity(native, "darwin", 1000, 1000));
        expect(new Set(identities.map(getIdentityCodexPackagesVolumeName)).size).toBe(identities.length);
        expect(new Set(identities.map(getIdentityMiseVolumeName)).size).toBe(identities.length);
        expect(getIdentityCodexPackagesVolumeName(identities[0])).toBe("ccc-codex-packages-v1-host-1000-1000");
    });

    it.each([[1000, 1000], [1001, 1001], [12345, 23456], [1000, 4000]])(
        "uses effective native Linux UID %i and primary GID %i", (uid, gid) => {
            expect(resolveContainerIdentity(native, "linux", uid, gid)).toEqual({
                uid, gid, mapping: "host", contractVersion: IDENTITY_CONTRACT_VERSION,
            });
            expect(mocks.spawn).not.toHaveBeenCalled();
        },
    );

    it("reads effective IDs rather than real IDs by default", () => {
        const ids = {geteuid: 2002, getegid: 3003, getuid: 1000, getgid: 1000};
        const descriptors = Object.fromEntries(Object.keys(ids).map(name => [name, Object.getOwnPropertyDescriptor(process, name)]));
        try {
            for (const [name, value] of Object.entries(ids)) Object.defineProperty(process, name, {configurable: true, value: () => value});
            expect(resolveContainerIdentity(native, "linux")).toMatchObject({ uid: 2002, gid: 3003 });
        } finally {
            for (const [name, descriptor] of Object.entries(descriptors)) {
                if (descriptor) Object.defineProperty(process, name, descriptor); else Reflect.deleteProperty(process, name);
            }
        }
    });

    it.each([0, -1, 1.5, NaN, Infinity, 4294967295])("rejects invalid/root native UID %s", (uid) => {
        expect(() => resolveContainerIdentity(native, "linux", uid, 1000)).toThrow(/uid|identity|root/i);
        expect(mocks.spawn).not.toHaveBeenCalled();
    });

    it.each([0, -1, 1.5, NaN, Infinity, 4294967295])("rejects invalid/root native GID %s", (gid) => {
        expect(() => resolveContainerIdentity(native, "linux", 1000, gid)).toThrow(/gid|identity|root/i);
        expect(mocks.spawn).not.toHaveBeenCalled();
    });

    it("retains rootless Podman keep-id mapping to the stable ccc account", () => {
        const runtime: RuntimeInfo = { ...native, runtime: "podman", flavor: "podman-rootless", rootless: true };
        expect(resolveContainerIdentity(runtime, "linux", 2002, 3003)).toMatchObject({
            uid: 1000, gid: 1000, mapping: "podman-keep-id",
        });
    });

    it("maps rootful Podman to native host IDs", () => {
        const runtime: RuntimeInfo = { ...native, runtime: "podman", flavor: "podman-rootful" };
        expect(resolveContainerIdentity(runtime, "linux", 2002, 3003)).toMatchObject({
            uid: 2002, gid: 3003, mapping: "host",
        });
    });

    it("rejects rootless Docker with an actionable runtime error before mutation", () => {
        const runtime: RuntimeInfo = { ...native, flavor: "docker-rootless", rootless: true };
        expect(() => resolveContainerIdentity(runtime, "linux", 1000, 1000)).toThrow(/rootless.*docker|docker.*rootless/i);
        expect(mocks.spawn).not.toHaveBeenCalled();
    });

    it.each(["darwin", "win32"] as const)("keeps desktop identity stable on %s", (platform) => {
        const runtime: RuntimeInfo = { ...native, flavor: "docker-desktop", remote: true };
        expect(resolveContainerIdentity(runtime, platform, 501, 20)).toMatchObject({
            uid: 1000, gid: 1000, mapping: "desktop",
        });
    });

    it("does not mistake WSL networking remoteness for desktop file sharing", () => {
        expect(resolveContainerIdentity({ ...native, remote: true }, "linux", 2002, 3003))
            .toMatchObject({ uid: 2002, gid: 3003, mapping: "host" });
    });

    it("separates writable caches by UID, GID, mapping, and contract version", () => {
        const identity = resolveContainerIdentity(native, "linux", 1000, 1000);
        const variants = [identity, { ...identity, uid: 2002 }, { ...identity, gid: 3003 },
            { ...identity, mapping: "podman-keep-id" as const }, { ...identity, contractVersion: "2" }];
        const names = variants.map(getIdentityMiseVolumeName);
        expect(new Set(names).size).toBe(variants.length);
        expect(names.every((name) => name !== "ccc-mise-cache")).toBe(true);
        expect(getIdentityMiseVolumeName(identity)).toBe(names[0]);
    });
});

describe("validated derived image cache", () => {
    const baseId = `sha256:${"a".repeat(64)}`;
    const builtId = `sha256:${"b".repeat(64)}`;
    const staleId = `sha256:${"c".repeat(64)}`;
    const identity = { uid: 2002, gid: 3003, mapping: "host" as const, contractVersion: "1" };
    type Image = { Id: string; Config: { User: string; Labels: Record<string, string> } };

    function imageFor(target: ContainerIdentity = identity, base = baseId, id = builtId): Image {
        return { Id: id, Config: { User: "ccc", Labels: { ...getIdentityLabels(target), "ccc.identity.base": base } } };
    }

    function fakeRuntime(options: {
        cached?: Image;
        invalidRunIds?: Set<string>;
        cachedAccountOutput?: string;
        buildFailure?: boolean;
        invalidBuild?: boolean;
        target?: ContainerIdentity;
        base?: string;
        builtId?: string;
    } = {}) {
        const images = new Map<string, Image>();
        let built = false;
        mocks.spawn.mockImplementation((_command: string, args: string[]) => {
            if (args[0] === "image" && args[1] === "inspect") {
                const image = images.get(args[2]) ?? (!built ? options.cached : undefined);
                return image ? result(0, JSON.stringify([image])) : result(1, "", "No such image");
            }
            if (args[0] === "run") {
                const imageId = args.find((arg) => /^(?:sha256:)?[a-f0-9]{64}$/.test(arg));
                if (options.invalidRunIds?.has(imageId!) || (built && options.invalidBuild)) return result(1, "", "invalid account");
                if (imageId === staleId && options.cachedAccountOutput !== undefined) return result(0, options.cachedAccountOutput);
                const target = options.target ?? identity;
                return result(0, `${target.uid}:${target.gid}:/home/ccc:ccc\n`);
            }
            if (args[0] === "build") {
                expect(mocks.locked).toBe(true);
                if (options.buildFailure) return result(1, "", "identity build failed");
                built = true;
                images.set(args[args.indexOf("-t") + 1], imageFor(options.target, options.base, options.builtId));
                return result();
            }
            if (args[0] === "tag") return result();
            if (args[0] === "image" && args[1] === "rm") {
                for (const arg of args.slice(2)) images.delete(arg);
                return result();
            }
            throw new Error(`Unexpected container mutation: ${args.join(" ")}`);
        });
        return images;
    }

    function buildCalls() {
        return mocks.spawn.mock.calls.filter(([, args]) => args[0] === "build");
    }

    it.each(["explicit", "nested"])("honors %s Podman cgroup policy in mandatory identity probes", (mode) => {
        _setRuntimeInfoForTest({ ...native, runtime: "podman", flavor: "podman-rootless", rootless: true });
        vi.stubEnv("CCC_PODMAN_CGROUPS", mode === "explicit" ? "disabled" : "");
        vi.stubEnv("container", mode === "nested" ? "docker" : "");
        const target = { ...identity, uid: 1000, gid: 1000, mapping: "podman-keep-id" as const };
        fakeRuntime({ target, cached: imageFor(target) });
        const normal = mocks.spawn.getMockImplementation()!;
        mocks.spawn.mockImplementation((command, args, options) => {
            if (args[0] === "run" && !args.includes("--cgroups=disabled")) return result(1, "", "cgroup creation denied");
            return normal(command, args, options);
        });
        expect(ensureIdentityImage(baseId, target)).toBe(builtId);
        expect(buildCalls()).toHaveLength(0);
        const probe = mocks.spawn.mock.calls.find(([, args]) => args[0] === "run")![1];
        expect(probe).toContain("--userns=keep-id:uid=1000,gid=1000");
        expect(probe[probe.indexOf("--user") + 1]).toBe("ccc");
    });

    it("builds and reuses Podman bare image IDs with one canonical base cache", () => {
        _setRuntimeInfoForTest({ ...native, runtime: "podman", flavor: "podman-rootless", rootless: true });
        const target = { ...identity, uid: 1000, gid: 1000, mapping: "podman-keep-id" as const };
        const bareBuiltId = builtId.slice(7);
        fakeRuntime({ target, builtId: bareBuiltId });
        const said = vi.spyOn(console, "error").mockReturnValue(undefined);
        expect(ensureIdentityImage(baseId.slice(7), target)).toBe(bareBuiltId);
        // The first container after the build waits without a word of Podman.
        expect(said).toHaveBeenLastCalledWith(expect.stringMatching(/^Podman copies the image for your user now/));
        expect(ensureIdentityImage(baseId, target)).toBe(bareBuiltId);
        expect(buildCalls()).toHaveLength(1);
        expect(mocks.lock.mock.calls[0][0]).toBe(mocks.lock.mock.calls[1][0]);
        const build = buildCalls()[0];
        expect(build[2].input).toContain(`LABEL ccc.identity.base="${baseId}"`);
        expect(mocks.spawn.mock.calls.every(([command]) => command === "podman")).toBe(true);
        expect(mocks.spawn.mock.calls.filter(([, args]) => args[0] === "run").every(([, args]) => args.includes(bareBuiltId))).toBe(true);
    });

    it.each(["ccc:latest", "a".repeat(12), "a".repeat(63), "g".repeat(64), `sha512:${"a".repeat(64)}`])(
        "rejects malformed base image ID %s before mutation", (invalidId) => {
            expect(() => ensureIdentityImage(invalidId, identity)).toThrow(/immutable|sha256|image ID/i);
            expect(mocks.spawn).not.toHaveBeenCalled();
            expect(mocks.lock).not.toHaveBeenCalled();
        },
    );

    it.each(["ccc:latest", "b".repeat(12), `sha256:${"g".repeat(64)}`])(
        "rejects malformed cached image ID %s and builds a validated image", (invalidId) => {
            fakeRuntime({ cached: imageFor(identity, baseId, invalidId) });
            expect(ensureIdentityImage(baseId, identity)).toBe(builtId);
            expect(buildCalls()).toHaveLength(1);
            expect(mocks.spawn.mock.calls.filter(([, args]) => args[0] === "run").every(([, args]) => !args.includes(invalidId))).toBe(true);
        },
    );

    it("reuses only a validated cached image and returns its immutable ID", () => {
        fakeRuntime({ cached: imageFor() });
        expect(ensureIdentityImage(baseId, identity)).toBe(builtId);
        expect(buildCalls()).toHaveLength(0);
        expect(mocks.spawn.mock.calls.some(([, args]) => args[0] === "run" && args.includes(builtId))).toBe(true);
    });

    it("preserves the original bare base operand", () => {
        fakeRuntime();
        expect(ensureIdentityImage(baseId.slice(7), identity)).toBe(builtId);
        expect(mocks.spawn.mock.calls.find(([, args]) => args[0] === "tag")![1]).toEqual([
            "tag", baseId.slice(7), `ccc-identity-base:${baseId.slice(7)}`,
        ]);
    });

    it("retains the frozen ordered-label SHA256 tag and lock witness", () => {
        const target = { ...identity, uid: 1234, gid: 2345 };
        const hash = "04bf9d1a3bd083a299674e4a7c3213cafbeaef28f2e4d79d74aac4ca575cb8e9";
        fakeRuntime({ target });
        expect(ensureIdentityImage(baseId.slice(7), target)).toBe(builtId);
        expect(mocks.lock.mock.calls[0][0]).toMatch(new RegExp(`identity-${hash}\\.lock$`));
        expect(buildCalls()[0][1]).toEqual(["build", "--pull=false", "--network", "none", "-t", `ccc-identity:${hash}`, "-"]);
    });

    it("tells a person what takes so long, and shows how far the build is", () => {
        const said = vi.spyOn(console, "error").mockImplementation(() => undefined), terminal = process.stderr.isTTY;
        try {
            for (const shown of [true, false]) {
                process.stderr.isTTY = shown;
                mocks.spawn.mockReset();
                fakeRuntime();
                ensureIdentityImage(baseId, identity);
                expect(buildCalls()[0][2].stdio).toEqual(shown ? ["pipe", 2, 2] : undefined);
            }
            expect(said.mock.calls.flat()).toEqual(Array(2).fill(expect.stringContaining("only once for each version")));
        } finally { process.stderr.isTTY = terminal; said.mockRestore(); }
    });

    it("propagates inspect spawn throws instead of silently building", () => {
        mocks.spawn.mockImplementation(() => { throw new Error("inspect spawn threw"); });
        expect(() => ensureIdentityImage(baseId, identity)).toThrow("inspect spawn threw");
        expect(mocks.spawn).toHaveBeenCalledTimes(1);
        expect(mocks.locked).toBe(false);
    });

    it("builds once, validates, then reuses the image on the next request", () => {
        fakeRuntime();
        expect(ensureIdentityImage(baseId, identity)).toBe(builtId);
        expect(ensureIdentityImage(baseId, identity)).toBe(builtId);
        expect(buildCalls()).toHaveLength(1);
        expect(mocks.lock).toHaveBeenCalledTimes(2);
        expect(mocks.lock.mock.calls[0][0]).toBe(mocks.lock.mock.calls[1][0]);
        expect(mocks.locked).toBe(false);
        for (const [, args] of mocks.spawn.mock.calls) {
            expect(args).not.toContain("-v");
            expect(args).not.toContain("--volume");
            expect(args).not.toContain("--mount");
            expect(args[0]).not.toBe("exec");
            expect(args[0]).not.toBe("stop");
            expect(args[0]).not.toBe("rm");
        }
    });

    it.each(["uid", "gid", "mapping", "version", "base", "user"])(
        "rejects cached image with stale %s contract", (field) => {
            const cached = imageFor(identity, baseId, staleId);
            if (field === "user") cached.Config.User = "root";
            else cached.Config.Labels[`ccc.identity.${field}`] = "stale";
            fakeRuntime({ cached });
            expect(ensureIdentityImage(baseId, identity)).toBe(builtId);
            expect(buildCalls()).toHaveLength(1);
        },
    );

    it("rejects a cache whose labels match but actual account validation fails", () => {
        fakeRuntime({ cached: imageFor(identity, baseId, staleId), invalidRunIds: new Set([staleId]) });
        expect(ensureIdentityImage(baseId, identity)).toBe(builtId);
        expect(buildCalls()).toHaveLength(1);
    });

    it.each([
        "1001:3003:/home/ccc:ccc",
        "2002:1001:/home/ccc:ccc",
        "2002:3003:/root:ccc",
        "2002:3003:/home/ccc:root",
        "",
    ])("rejects a successful account probe with incompatible output %j", (cachedAccountOutput) => {
        fakeRuntime({ cached: imageFor(identity, baseId, staleId), cachedAccountOutput });
        expect(ensureIdentityImage(baseId, identity)).toBe(builtId);
        expect(buildCalls()).toHaveLength(1);
    });

    it("does not accept a failed build and releases its lock for a retry", () => {
        fakeRuntime({ buildFailure: true });
        expect(() => ensureIdentityImage(baseId, identity)).toThrow(/build|identity/i);
        expect(mocks.locked).toBe(false);
        fakeRuntime();
        expect(ensureIdentityImage(baseId, identity)).toBe(builtId);
        expect(buildCalls()).toHaveLength(2);
    });

    it("allows cold builds twenty minutes without extending other command budgets or stealing a live lock", () => {
        fakeRuntime();
        expect(ensureIdentityImage(baseId, identity)).toBe(builtId);
        expect(buildCalls()[0][2].timeout).toBe(1_200_000);
        for (const [, args, options] of mocks.spawn.mock.calls) {
            if (args[0] === "build" || args[0] === "images") continue;
            expect(options.timeout).toBe(args[0] === "image" && args[1] === "inspect" ? 30_000 : 600_000);
        }
        expect(mocks.lock.mock.calls[0][2]).toEqual({ waitMs: 1_260_000 });
    });

    it("removes unused images of earlier versions after a build, and only those", () => {
        const id = (letter: string) => `sha256:${letter.repeat(64)}`, labels = getIdentityLabels(identity);
        const made = (letter: string, base: string, own: Record<string, string> = labels, Created = "2020-01-01T00:00:00Z") =>
            ({ Id: id(letter), Created, Config: { User: "ccc", Labels: { ...own, "ccc.identity.base": base } } });
        const others = {
            ["1".repeat(64)]: made("1", id("7")), ["2".repeat(64)]: made("2", id("8")),
            ["3".repeat(64)]: made("3", id("9"), { ...labels, "ccc.identity.uid": "77" }),
            ["4".repeat(64)]: made("4", id("9"), labels, new Date().toISOString()),
        };
        fakeRuntime();
        const normal = mocks.spawn.getMockImplementation()!, removed: string[] = [];
        mocks.spawn.mockImplementation((command, args, options) => {
            if (args[0] === "images") return result(0, [...Object.keys(others).map(tag => `ccc-identity:${tag}`), "ccc-identity:mine"].join("\n"));
            if (args[0] === "image" && args[1] === "rm") {
                expect(args).not.toContain("--force");
                removed.push(args[2]);
                // A container still uses the second one.
                return args[2] === id("2") ? result(1, "", "conflict") : result();
            }
            if (args[0] === "image" && args[1] === "inspect" && args.length > 3) return result(0, JSON.stringify(Object.values(others)));
            if (args[0] === "image" && args[1] === "inspect" && args[2] === id("7")) {
                return result(0, JSON.stringify([{ Id: id("7"), RepoTags: ["luxusio/claude-code-container:1.0.0", `ccc-identity-base:${"7".repeat(64)}`] }]));
            }
            return normal(command, args, options);
        });
        expect(ensureIdentityImage(baseId, identity)).toBe(builtId);
        expect(removed).toEqual([id("1"), id("2"), "luxusio/claude-code-container:1.0.0", `ccc-identity-base:${"7".repeat(64)}`]);
        removed.length = 0;
        // Nothing was built, so nothing got outdated.
        expect(ensureIdentityImage(baseId, identity)).toBe(builtId);
        expect(removed).toEqual([]);
    });

    it("reports a timed-out build's recent phase, rejects it, and permits a validated retry", () => {
        const images = fakeRuntime();
        const normal = mocks.spawn.getMockImplementation()!;
        mocks.spawn.mockImplementation((command, args, options) => {
            if (args[0] === "build") {
                return { ...result(1, "", `old-build-output${"x".repeat(5000)}\n#6 exporting layers`),
                    error: Object.assign(new Error("spawnSync docker ETIMEDOUT"), { code: "ETIMEDOUT" }) };
            }
            return normal(command, args, options);
        });
        let failure: unknown;
        try { ensureIdentityImage(baseId, identity); } catch (error) { failure = error; }
        expect(failure).toBeInstanceOf(Error);
        const message = (failure as Error).message;
        expect(message).toContain("ETIMEDOUT");
        expect(message).toContain("#6 exporting layers");
        expect(message).not.toContain("old-build-output");
        expect(message.length).toBeLessThan(4200);
        expect(images.size).toBe(0);
        expect(mocks.spawn.mock.calls.some(([, args]) => args[0] === "run")).toBe(false);
        expect(mocks.locked).toBe(false);
        fakeRuntime();
        expect(ensureIdentityImage(baseId, identity)).toBe(builtId);
        expect(buildCalls()).toHaveLength(2);
    });

    it("removes a newly built image that fails validation and permits a clean retry", () => {
        fakeRuntime({ invalidBuild: true });
        expect(() => ensureIdentityImage(baseId, identity)).toThrow(/valid|identity/i);
        const buildTag = buildCalls()[0][1][buildCalls()[0][1].indexOf("-t") + 1];
        expect(mocks.spawn.mock.calls.some(([, args]) => args[0] === "image" && args[1] === "rm" && args.includes(buildTag))).toBe(true);
        expect(mocks.locked).toBe(false);
        fakeRuntime();
        expect(ensureIdentityImage(baseId, identity)).toBe(builtId);
    });

    it("keys image tags and locks by base digest, UID, GID, and contract version", () => {
        const variants = [
            { base: baseId, target: identity },
            { base: `sha256:${"d".repeat(64)}`, target: identity },
            { base: baseId, target: { ...identity, uid: 2003 } },
            { base: baseId, target: { ...identity, gid: 3004 } },
            { base: baseId, target: { ...identity, contractVersion: "2" } },
        ];
        for (const { base, target } of variants) {
            fakeRuntime({ target, base });
            expect(ensureIdentityImage(base, target)).toBe(builtId);
        }
        const tags = buildCalls().map(([, args]) => args[args.indexOf("-t") + 1]);
        expect(new Set(tags).size).toBe(variants.length);
        expect(new Set(mocks.lock.mock.calls.map(([file]) => file)).size).toBe(variants.length);
    });

    it("rechecks the cache after acquiring the build lock", () => {
        let cacheReady = false;
        fakeRuntime();
        mocks.lock.mockImplementation((_file: string, operation: () => unknown) => {
            cacheReady = true; // A competing process finished while this request waited.
            fakeRuntime({ cached: imageFor() });
            return operation();
        });
        expect(ensureIdentityImage(baseId, identity)).toBe(builtId);
        expect(cacheReady).toBe(true);
        expect(buildCalls()).toHaveLength(0);
    });
});
