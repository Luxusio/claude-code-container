import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dockerInfoAnswer } from "../helpers/docker-info.js";
import type { RuntimeName } from "../../runtime/domain/container-runtime.js";

const native = vi.hoisted(() => ({ spawn: vi.fn(), exists: vi.fn<(...args: unknown[]) => boolean>(() => false), access: vi.fn(), stat: vi.fn(), contextHost: "unix:///selected.sock", trace: [] as unknown[][] }));
vi.mock("child_process", async original => ({ ...await original<typeof import("node:child_process")>(), spawnSync: (...args: unknown[]) => { native.trace.push(["spawn", ...args]); return native.spawn(...args); } }));
vi.mock("fs", async original => ({ ...await original<typeof import("node:fs")>(), accessSync: native.access, statSync: native.stat, existsSync: (...args: unknown[]) => { native.trace.push(["exists", ...args]); return native.exists(...args); } }));
import * as runtime from "../../container-runtime.js";
import { createNativeRuntimeCapabilitiesObservations } from "../../runtime/adapters/runtime-capabilities.js";

const result = (status: number | null, stdout: string | null | undefined) => ({ status, stdout, stderr: "", signal: null });
const uidDescriptor = Object.getOwnPropertyDescriptor(process, "getuid");
function pinWindowsCaptureEnvironment(): void {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    vi.spyOn(process, "cwd").mockReturnValue("C:\\fixture\\work");
    vi.stubEnv("PATH", "C:\\fixture\\bin"); vi.stubEnv("PATHEXT", ".EXE");
    vi.stubEnv("HOME", "C:\\fixture\\home"); vi.stubEnv("USERPROFILE", "C:\\fixture\\home");
    vi.stubEnv("DOCKER_CONFIG", "C:\\fixture\\docker-config");
}
function mockProbes() {
    native.spawn.mockImplementation((command: string, args: string[]) => {
        if (args.includes("--version")) return result(0, /(?:^|[/\\])docker(?:\.exe)?$/i.test(command) ? "Docker 27.1.1" : "podman 5.2.3");
        if (args.includes("context")) return result(0, JSON.stringify({ Name: process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT ? "default" : "native-fixture", Endpoints: { docker: { Host: !process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST ? process.env.DOCKER_HOST : native.contextHost, SkipTLSVerify: false } }, TLSMaterial: {}, Storage: { TLSPath: process.platform === "win32" ? "C:\\fixture\\docker-config\\contexts\\tls\\native-fixture" : "/fixture/docker-config/contexts/tls/native-fixture" } }));
        if (args.includes("info") && args.at(-1) === "json") return result(0, JSON.stringify({ host: { serviceIsRemote: false }, store: { graphRoot: "/fixture/store", runRoot: "/fixture/run", graphDriverName: "overlay" } }));
        if (args.includes("info") && args.at(-1) === "{{json .}}") return result(0, dockerInfoAnswer("Ubuntu"));
        if (args.at(-1) === "{{.Host.Remote}}" || args.at(-1) === "{{.Host.Security.Rootless}}") return result(0, "false");
        // On Windows the folders for programs are read from the registry, at most twice a minute.
        if (command.endsWith("\\cmd.exe") && String(args.at(-1)).includes("reg.exe")) return result(0, "");
        throw Error(`Unexpected native command ${command}`);
    });
}
beforeEach(() => {
    vi.resetAllMocks(); native.trace = []; native.exists.mockReturnValue(false); runtime._resetRuntimeCacheForTest(); runtime._resetSelinuxCacheForTest();
    native.contextHost = "unix:///selected.sock";
    native.access.mockImplementation((path: string) => { if (!/(?:^|[/\\])(?:docker|podman)(?:\.exe)?$/i.test(path)) throw Error("synthetic executable missing"); });
    native.stat.mockReturnValue({ isFile: () => true });
    for (const name of ["CCC_RUNTIME", "DOCKER_CONTEXT", "DOCKER_HOST", "DOCKER_TLS", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH", "CONTAINER_HOST", "CONTAINER_CONNECTION", "CONTAINER_SSHKEY", "WSL_DISTRO_NAME", "CCC_RUNTIME_SOCKET", "XDG_RUNTIME_DIR", "VITEST", "CCC_SELINUX_RELABEL", "CCC_PODMAN_CGROUPS", "container"]) vi.stubEnv(name, undefined);
    vi.stubEnv("PATH", "/fixture/bin"); vi.stubEnv("HOME", "/fixture/home"); vi.stubEnv("DOCKER_CONFIG", "/fixture/docker-config");
    vi.spyOn(process, "platform", "get").mockReturnValue("linux"); runtime.setRuntimeOverride("docker"); mockProbes();
});
afterEach(() => { runtime._resetRuntimeCacheForTest(); runtime._resetSelinuxCacheForTest(); vi.restoreAllMocks(); vi.unstubAllEnvs(); if (uidDescriptor) Object.defineProperty(process, "getuid", uidDescriptor); else Reflect.deleteProperty(process, "getuid"); });

describe("runtime capability native facade", () => {
    it("normalizes version and retains exact CLI argv/options", () => {
        native.spawn.mockImplementation((_command: string, args: string[]) => result(0, args.includes("info") ? dockerInfoAnswer("Ubuntu") : "podman 5.2.3"));
        const observations = createNativeRuntimeCapabilitiesObservations(() => null);
        expect(observations.observeVersion("podman")).toBe("5.2.3");
        expect(native.trace).toEqual([["spawn", "podman", ["--version"], { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 5000, killSignal: "SIGKILL" }]]);
        observations.observeDockerOperatingSystem(); observations.observePodmanRemote(); observations.observeDockerSecurityOptions(); observations.observePodmanRootless();
        expect(native.trace.slice(1).map(call => call.slice(1, 3))).toEqual([
            ["docker", ["info", "--format", "{{json .}}"]], ["podman", ["info", "--format", "{{.Host.Remote}}"]],
            ["podman", ["info", "--format", "{{.Host.Security.Rootless}}"]],
        ]);
        for (const call of native.trace.slice(1)) {
            expect(call[3]).toEqual({ encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 30_000, killSignal: "SIGKILL" });
        }
    });
    it("takes the silence of an engine for no fact about it", () => {
        native.spawn.mockReturnValue({ ...result(null, ""), error: Object.assign(new Error("spawnSync docker ETIMEDOUT"), { code: "ETIMEDOUT" }) });
        const observations = createNativeRuntimeCapabilitiesObservations(() => null);
        for (const observe of [observations.observeDockerOperatingSystem, observations.observeDockerSecurityOptions]) expect(observe).toThrow("docker did not answer within 30 seconds");
        for (const observe of [observations.observePodmanRemote, observations.observePodmanRootless]) expect(observe).toThrow("podman did not answer within 30 seconds");
    });
    it.each([
        [0, "Docker version 27.1.1", "27.1.1"], [0, "podman version 5.2", "5.2"],
        [0, "unavailable", null], [1, "Docker 27.1.1", null], [null, "Docker 27.1.1", null], [0, null, null],
    ] as const)("decodes native version status=%s output=%s", (status, stdout, expected) => {
        native.spawn.mockImplementation((_command: string, args: string[]) => args.includes("info") ? result(0, dockerInfoAnswer("Ubuntu")) : result(status, stdout));
        for (const name of ["docker", "podman"] as const) expect(createNativeRuntimeCapabilitiesObservations(() => null).observeVersion(name)).toBe(expected);
    });
    it("takes everything about Docker from one answer", () => {
        native.spawn.mockReturnValue(result(0, dockerInfoAnswer("Docker Desktop", { security: ["name=rootless"], version: "27.1.1" })));
        const observations = createNativeRuntimeCapabilitiesObservations(() => null);
        expect([observations.observeVersion("docker"), observations.observeDockerOperatingSystem(), observations.observeDockerSecurityOptions()]).toEqual(["27.1.1", "desktop", true]);
        expect(native.spawn).toHaveBeenCalledOnce();
    });
    it.each([
        ["Docker Desktop", "desktop"], ["Rancher Desktop WSL Distribution", "rancher"], ["Ubuntu", "other"],
    ] as const)("decodes the Docker OS %s", (system, expected) => {
        native.spawn.mockReturnValue(result(0, dockerInfoAnswer(system)));
        expect(createNativeRuntimeCapabilitiesObservations(() => null).observeDockerOperatingSystem()).toBe(expected);
    });
    it.each([[0, " "], [0, undefined], [1, "Docker Desktop"], [1, '["rootless"]'], [null, "true"]] as const)("takes a failed answer for no fact: status=%s output=%s", (status, stdout) => {
        native.spawn.mockReturnValue({ ...result(status, stdout), stderr: "request returned 500 Internal Server Error\nmore" });
        const observations = createNativeRuntimeCapabilitiesObservations(() => null);
        for (const [runtime, observe] of [["docker", observations.observeDockerOperatingSystem], ["docker", observations.observeDockerSecurityOptions],
            ["podman", observations.observePodmanRemote], ["podman", observations.observePodmanRootless]] as const) {
            expect(observe).toThrow(expect.objectContaining({ name: "ContainerEngineUnavailableError",
                message: expect.stringMatching(new RegExp(`^${runtime} does not answer \\(request returned 500 Internal Server Error\\), so nothing was started or changed\\. .+ then try again\\. To see its own answer: ${runtime} info\\.$`)) as string }));
        }
    });
    it("knows the program and its engine also while the engine is off, but guesses nothing about it", () => {
        const implementation = native.spawn.getMockImplementation()!; let off = true;
        native.spawn.mockImplementation((command: string, args: string[]) => off && args.includes("info") ? result(1, "") : implementation(command, args));
        expect(runtime.getRuntimeInvocation().transport).toMatchObject({ host: "unix:///selected.sock" });
        expect(runtime.runtimeCli()).toBe("docker");
        expect(() => runtime.isContainerHostRemote()).toThrow("docker does not answer");
        native.contextHost = "unix:///selected.sock"; off = false;
        expect(runtime.isContainerHostRemote()).toBe(false);
    });
    it.each(["docker", "podman"])("says that the chosen program %s is missing", name => {
        runtime._resetRuntimeCacheForTest(); vi.stubEnv("CCC_RUNTIME", name);
        native.access.mockImplementation(() => { throw Error("missing"); });
        expect(() => runtime.runtimeCli()).toThrow(expect.objectContaining({ name: "ContainerEngineUnavailableError",
            message: expect.stringContaining(`The program ${name} was not found on PATH. Install it`) as string }));
    });
    it.each([
        [0, " TRUE ", true, true], [0, "false", false, false], [0, "unknown", false, null],
    ] as const)("decodes native Podman booleans status=%s output=%s", (status, stdout, remote, rootless) => {
        native.spawn.mockReturnValue(result(status, stdout));
        const observations = createNativeRuntimeCapabilitiesObservations(() => null);
        expect(observations.observePodmanRemote()).toBe(remote); expect(observations.observePodmanRootless()).toBe(rootless);
    });
    it.each([
        [["name=seccomp", "name=rootless"], true], [["ROOTLESS"], true], [[], false], ["rootless", false], [{ rootless: true }, false], [null, false],
    ])("decodes the Docker security options %j", (SecurityOptions, expected) => {
        native.spawn.mockReturnValue(result(0, JSON.stringify({ ID: "fixture-engine", SecurityOptions })));
        expect(createNativeRuntimeCapabilitiesObservations(() => null).observeDockerSecurityOptions()).toBe(expected);
    });
    it.each(["--version", "{{json .}}"])("retries complete native collection after %s failure", failedProbe => {
        const implementation = native.spawn.getMockImplementation()!; const fault = Error("probe failure"); let fail = true;
        native.spawn.mockImplementation((command: string, args: string[]) => {
            if (fail && !args.includes("context") && args.includes(failedProbe)) throw fault;
            return implementation(command, args);
        });
        expect(() => runtime.getRuntimeInfo()).toThrow(fault); expect(() => runtime.getRuntimeInfo()).toThrow(fault);
        expect(native.spawn.mock.calls.filter(call => !call[1].includes("context") && call[1].includes(failedProbe))).toHaveLength(2);
        fail = false; expect(runtime.getRuntimeInfo()).toMatchObject({ version: "27.1.1", socketPath: "/var/run/docker.sock" });
        const complete = runtime.getRuntimeInfo(); const calls = native.spawn.mock.calls.length;
        expect(runtime.getRuntimeInfo()).toBe(complete); expect(native.spawn).toHaveBeenCalledTimes(calls);
    });
    it("keeps same cache object, no-op/invalid overrides and current-env invalidation", () => {
        const info = runtime.getRuntimeInfo(); const count = native.spawn.mock.calls.length; info.version = "mutated";
        vi.stubEnv("CCC_RUNTIME", "invalid"); vi.stubEnv("CCC_RUNTIME_SOCKET", "changed"); runtime.setRuntimeOverride(null); runtime.setRuntimeOverride("");
        expect(() => runtime.setRuntimeOverride("invalid")).toThrow("Invalid --runtime");
        expect(runtime.getRuntimeInfo()).toBe(info); expect(runtime.getRuntimeInfo().version).toBe("mutated"); expect(runtime.runtimeCli()).toBe("docker"); expect(native.spawn).toHaveBeenCalledTimes(count);
        runtime.setRuntimeOverride("podman"); expect(runtime.getRuntimeInfo()).toMatchObject({ runtime: "podman", socketPath: "changed" }); expect(runtime.getRuntimeInfo()).not.toBe(info);
    });
    it.each(["1", "0"])("validates selection and observes actual Podman capabilities under VITEST=%s", flag => {
        runtime._resetRuntimeCacheForTest(); vi.stubEnv("VITEST", flag); vi.stubEnv("CCC_RUNTIME", "invalid");
        expect(() => runtime.getRuntimeInfo()).toThrow("Invalid CCC_RUNTIME value: 'invalid'");
        expect(native.spawn).not.toHaveBeenCalled();
        vi.stubEnv("CCC_RUNTIME", "podman");
        expect(runtime.getRuntimeInfo()).toMatchObject({runtime: "podman", version: "5.2.3", rootless: false});
        expect(native.spawn.mock.calls.some(call => call[1].includes("--version"))).toBe(true);
        expect(native.spawn.mock.calls.some(call => call[1].includes("info"))).toBe(true);
    });
    it("empty Vitest flag permits native detection", () => {
        vi.stubEnv("VITEST", ""); expect(runtime.getRuntimeInfo().version).toBe("27.1.1"); expect(native.spawn).toHaveBeenCalled();
    });
    it("retains native socket existence authority and Docker fallback", () => {
        runtime._setRuntimeInfoForTest({ runtime: "podman", socketPath: "/run/custom/podman.sock" });
        native.exists.mockReturnValue(false); expect(runtime.containerManagerSocketPath()).toBe("/var/run/docker.sock");
        native.exists.mockReturnValue(true); expect(runtime.containerManagerSocketPath()).toBe("/run/custom/podman.sock");
        expect(native.exists).toHaveBeenCalledWith("/run/custom/podman.sock");
    });
    it("publishes only after native socket UID succeeds, then caches the complete result", () => {
        runtime.setRuntimeOverride("podman");
        const implementation = native.spawn.getMockImplementation()!;
        native.spawn.mockImplementation((command: string, args: string[]) => args.at(-1) === "{{.Host.Security.Rootless}}" ? result(0, "true") : implementation(command, args));
        const fault = Error("socket UID failed"); const uid = vi.fn<() => number>(() => { throw fault; });
        Object.defineProperty(process, "getuid", {configurable: true, value: uid});
        expect(() => runtime.getRuntimeInfo()).toThrow(fault); expect(() => runtime.getRuntimeInfo()).toThrow(fault);
        expect(native.spawn.mock.calls.filter(call => call[1].includes("--version"))).toHaveLength(2);
        uid.mockReturnValue(1001); expect(runtime.getRuntimeInfo()).toMatchObject({ rootless: true, socketPath: "/run/user/1001/podman/podman.sock" });
        const complete = runtime.getRuntimeInfo(); uid.mockImplementation(() => { throw fault; }); expect(runtime.getRuntimeInfo()).toBe(complete);
    });
    it("runs capability probes through the captured executable/transport after ambient selection changes", () => {
        vi.stubEnv("DOCKER_CONTEXT", "native-a");
        const implementation = native.spawn.getMockImplementation()!;
        native.spawn.mockImplementation((command: string, args: string[]) => {
            if (args.includes("context")) {
                const metadata = implementation(command, args);
                vi.stubEnv("DOCKER_CONTEXT", "native-b"); vi.stubEnv("DOCKER_HOST", "tcp://native-b.test:2375"); vi.stubEnv("PATH", "/fixture/native-b-bin");
                return metadata;
            }
            return implementation(command, args);
        });
        expect(runtime.getRuntimeInfo()).toMatchObject({ runtime: "docker", version: "27.1.1", rootless: false, dockerDesktop: false });
        const invocation = runtime.getRuntimeInvocation();
        expect(invocation.transport).toMatchObject({ kind: "docker", host: "unix:///selected.sock" });
        const probes = native.spawn.mock.calls.filter(call => !call[1].includes("context"));
        expect(probes.length).toBeGreaterThan(0);
        for (const [command, args, options] of probes) {
            expect(command).toBe("/fixture/bin/docker");
            expect(args.slice(0, 5)).toEqual(["--config", "/fixture/docker-config", "--host", "unix:///selected.sock", "--tls=false"]);
            expect(options.env.PATH).toBe("/fixture/bin");
            expect(options.env).not.toHaveProperty("DOCKER_CONTEXT");
            expect(options.env).not.toHaveProperty("DOCKER_HOST");
        }
        const count = native.spawn.mock.calls.length;
        expect(runtime.getRuntimeInvocation()).toBe(invocation);
        expect(runtime.getRuntimeInfo().version).toBe("27.1.1");
        expect(native.spawn).toHaveBeenCalledTimes(count);
        expect(native.spawn.mock.calls.filter(call => call[1].includes("context"))).toHaveLength(1);
    });
    it("publishes neither capture nor capabilities when a capability probe fails, then retries with fresh authority", () => {
        const implementation = native.spawn.getMockImplementation()!;
        native.spawn.mockImplementation((command: string, args: string[]) => {
            if (args.includes("--version")) throw Error("synthetic capability failure");
            return implementation(command, args);
        });
        expect(() => runtime.getRuntimeInfo()).toThrow("synthetic capability failure");
        vi.stubEnv("DOCKER_CONTEXT", "native-b"); native.contextHost = "ssh://builder@native-b.test";
        mockProbes();
        const invocation = runtime.getRuntimeInvocation();
        expect(invocation.transport).toMatchObject({ host: "ssh://builder@native-b.test" });
        expect(runtime.getRuntimeInfo()).toMatchObject({ runtime: "docker", version: "27.1.1" });
        expect(native.spawn.mock.calls.filter(call => call[1].includes("context"))).toHaveLength(2);
    });
    it.each(["Docker Desktop", "Ubuntu"])("Windows native OS '%s' retains selected pipe qualification", operatingSystem => {
        pinWindowsCaptureEnvironment(); vi.stubEnv("DOCKER_HOST", "npipe:////./pipe/dockerDesktopLinuxEngine");
        const implementation = native.spawn.getMockImplementation()!;
        native.spawn.mockImplementation((command: string, args: string[]) => args.includes("info") ? result(0, dockerInfoAnswer(operatingSystem)) : implementation(command, args));
        expect(runtime.getRuntimeInfo()).toMatchObject({ dockerDesktop: operatingSystem !== "Ubuntu", remote: true, flavor: "docker-desktop" });
    });
    it("retains raw selected context operand and refuses failed capture before capability publication", () => {
        vi.stubEnv("DOCKER_CONTEXT", " --format=hostile "); vi.stubEnv("DOCKER_HOST", "unix:///shadowed");
        native.spawn.mockImplementation((_command: string, args: string[]) => args.includes("context") ? result(1, "unix:///local") : result(0, "Docker Desktop"));
        expect(() => runtime.getRuntimeInfo()).toThrow();
        expect(native.spawn.mock.calls.find(call => call[1].includes("context"))?.[1]).toEqual(["--config", "/fixture/docker-config", "context", "inspect", "--format", "{{json .}}", "--", " --format=hostile "]);
        expect(native.spawn.mock.calls.some(call => call[1].includes("info"))).toBe(false);
    });
    it.each([false, true])("preserves WSL kernel observation, mirrored=%s", mirrored => {
        vi.stubEnv("WSL_DISTRO_NAME", "Ubuntu"); native.exists.mockReturnValue(mirrored);
        const implementation = native.spawn.getMockImplementation()!;
        native.spawn.mockImplementation((command: string, args: string[]) => args.includes("info") ? result(0, dockerInfoAnswer("Rancher Desktop WSL Distribution")) : implementation(command, args));
        expect(runtime.getRuntimeInfo().remote).toBe(!mirrored); expect(native.exists).toHaveBeenCalledExactlyOnceWith("/sys/class/net/loopback0");
    });

    it("keeps capability false while macOS legacy flavor remains docker-desktop", () => {
        vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
        expect(runtime.getRuntimeInfo()).toMatchObject({ runtime: "docker", remote: true, flavor: "docker-desktop", dockerDesktop: false });
    });

    it("retains all public accessors and preload defaults", () => {
        for (const name of ["docker", "podman"] as RuntimeName[]) { runtime._setRuntimeInfoForTest({ runtime: name }); const info = runtime.getRuntimeInfo(); expect(runtime.runtimeCli()).toBe(name); expect(runtime.isContainerHostRemote()).toBe(false); expect(runtime.formatRuntimeSummary()).toContain(`runtime=${name}`); expect(runtime.getRuntimeInfo()).toBe(info); }
        expect(runtime.getHostInternalAlias()).toBe("host.docker.internal");
        expect(runtime.bindMountArgs("/host", "/guest", { readonly: true })).toEqual(["-v", "/host:/guest:ro"]);
    });
});
