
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

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { SpawnSyncReturns } from "child_process";

// Mock child_process before importing
const spawnSyncMock = vi.fn<(...args: unknown[]) => SpawnSyncReturns<string>>();
vi.mock("child_process", async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return { ...actual, spawnSync: (...args: unknown[]) => spawnSyncMock(...logicalNativeCall(args)) };
});

// Import AFTER mocks
const {
    CLAUDE_DATA_DIR,
    CLAUDE_DATA_VOLUME_DIR,
    CLAUDE_LEGACY_CACHE_FILE,
    CLAUDE_EXECUTABLE,
    CLAUDE_BIN_PATH,
    CONTAINER_TOOL_PROBE_TIMEOUT_MS,
    CONTAINER_TOOL_SHORT_MUTATION_TIMEOUT_MS,
    CONTAINER_TOOL_MUTATION_TIMEOUT_MS,
    ensureClaudeInContainer,
    ensureUvAvailable,
    ensureTools,
} = await import("../container-setup.js");

const { getDefaultTool, getToolByName } = await import("../tool-registry.js");
// Use a fixture so the npm installation contract stays independent of real providers.
const fixtureRegistry = await import("../tool-registry.js");
fixtureRegistry.getAllTools().push({...getToolByName("codex")!, name: "fixturecli", binary: "fixturecli",
    installCommand: "npm install -g fixture-cli"});

function makeResult(status: number, stdout = "", stderr = ""): SpawnSyncReturns<string> {
    return { pid: 1, output: [], stdout, stderr, status, signal: null };
}

describe("container-setup.ts module", () => {
    const container = "test-container";

    beforeEach(() => {
        spawnSyncMock.mockReset();
        vi.spyOn(console, "log").mockImplementation(() => {});
        vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe("what a successful start still tells the user", () => {
        // The probe can change state every project on the host shares — removing
        // a version name held by a link — and succeed. That was reported on
        // none of the paths where it happens: dropped on VALID, dropped on the
        // first probe of an INSTALL, which is the one that does the removing.
        const note = "removed 2.1.261: a version must be a real file, not a symlink"

        it("reports a shared-volume change on a start that needed nothing else", () => {
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "VALID\n", `${note}\n`))

            ensureClaudeInContainer(container)

            expect(console.log).toHaveBeenCalledWith(note)
        })

        it("reports it on the reuse path", () => {
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "RESTORED 2.1.261\n", `${note}\n`))

            ensureClaudeInContainer(container)

            expect(console.log).toHaveBeenCalledWith(note)
        })

        it("reports the removal that unblocked an install, from the probe that did it", () => {
            // The confirm probe cannot report it: by then the entry is gone and
            // it has nothing to say. Only the first probe knows.
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "INSTALL\n", `${note}\n`))
            spawnSyncMock.mockReturnValueOnce(makeResult(0))
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "RESTORED 2.1.261\n"))

            ensureClaudeInContainer(container)

            expect(console.log).toHaveBeenCalledWith(note)
        })

        it("says a persisting failure once, not once per probe", () => {
            const stuck = "cannot remove 2.1.261: a version must be a real file, not a symlink"
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "INSTALL\n", `${stuck}\n`))
            spawnSyncMock.mockReturnValueOnce(makeResult(0))
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "RESTORED 2.1.261\n", `${stuck}\n`))

            ensureClaudeInContainer(container)

            const said = (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls
                .filter(call => call[0] === stuck)
            expect(said).toHaveLength(1)
        })

        it("relays a refusal that did not fail the start", () => {
            // The refusals at a version name do not fail the probe — the start
            // goes on to install. So nothing carries them into an error, and
            // the only layer that could show them is this one. Pinning them on
            // the generated script's stderr, as the layout tests do, cannot see
            // whether a user is ever told.
            const refusal = "cannot remove 2.1.261: it is a mount point in the volume, and clearing it would empty the other side"
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "INSTALL\n", `${refusal}\n`))
            spawnSyncMock.mockReturnValueOnce(makeResult(0))
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "RESTORED 2.1.260\n"))

            ensureClaudeInContainer(container)

            expect(console.log).toHaveBeenCalledWith(refusal)
        })

        it("does not relay the noise of the tools the probe calls", () => {
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "VALID\n",
                "rm: cannot remove '/vol/versions/2.1.261': Permission denied\n"))

            ensureClaudeInContainer(container)

            expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining("Permission denied"))
        })

        it("strips the invisible direction marks as well as the overrides", () => {
            // LRM and RLM are not overrides and not control bytes, and they are
            // invisible — which is what makes them useful for making a name
            // read as one thing while being another.
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "VALID\n",
                "removed 2.1.\u200e261\u200f\u061c: a version must be a real file, not a symlink\n"))

            ensureClaudeInContainer(container)

            expect(console.log).toHaveBeenCalledWith(
                "removed 2.1.?261??: a version must be a real file, not a symlink")
        })

        it("strips the marks that reorder how a name renders", () => {
            // A right-to-left override is not a control byte, and it makes the
            // rest of the line read backwards — enough to disguise which entry
            // a message is about.
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "VALID\n",
                "removed 2.1.261\u202eDEHCAH: a version must be a real file, not a symlink\n"))

            ensureClaudeInContainer(container)

            expect(console.log).toHaveBeenCalledWith(
                "removed 2.1.261?DEHCAH: a version must be a real file, not a symlink")
        })

        it("strips a volume-derived name out of the reuse line as well", () => {
            // The version in that line is a directory entry read from the
            // shared volume, printed by name. Sanitizing the notes and leaving
            // this raw closed two channels of three.
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "RESTORED 2.1.261\u001b[2KX\n"))

            ensureClaudeInContainer(container)

            expect(console.log).toHaveBeenCalledWith(
                "Reusing claude 2.1.261?[2KX from the shared volume.")
        })

        it("strips control bytes out of a name inside a failure too", () => {
            // The same name travels on the failure channel, inside the Error,
            // where stripping it on the reporting path alone does nothing.
            spawnSyncMock.mockReturnValueOnce(makeResult(1, "",
                "cannot remove 2.1.261\u001b[31mHACK: a version must be a real file, not a symlink\n"))

            expect(() => ensureClaudeInContainer(container))
                .toThrow("cannot remove 2.1.261?[31mHACK: a version must be a real file, not a symlink")
        })

        it("strips control bytes out of a name it repeats", () => {
            // The name comes from a volume every project can write to, so it is
            // data on its way to a terminal, not text to trust.
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "VALID\n",
                "removed 2.1.261\u001b[31mHACK: a version must be a real file, not a symlink\n"))

            ensureClaudeInContainer(container)

            expect(console.log).toHaveBeenCalledWith(
                "removed 2.1.261?[31mHACK: a version must be a real file, not a symlink")
        })
    })

    describe("constants", () => {
        it("puts the claude data dir inside the persistent named volume", () => {
            // /home/ccc/.local/share/mise is the ccc-mise-cache volume mount.
            // versions/ has to live under it or an in-container `claude update`
            // is discarded when the container is recreated.
            expect(CLAUDE_DATA_VOLUME_DIR).toBe(
                "/home/ccc/.local/share/mise/.claude-data",
            );
            expect(CLAUDE_DATA_DIR).toBe("/home/ccc/.local/share/claude");
        });

        it("still knows the pre-symlink cache path, for migration only", () => {
            expect(CLAUDE_LEGACY_CACHE_FILE).toBe(
                "/home/ccc/.local/share/mise/.claude-bin/claude",
            );
        });

        it("exports CLAUDE_EXECUTABLE", () => {
            expect(CLAUDE_EXECUTABLE).toBe("claude");
        });

        it("exports CLAUDE_BIN_PATH", () => {
            expect(CLAUDE_BIN_PATH).toBe("/home/ccc/.local/bin/claude");
        });
    });

    describe("ensureClaudeInContainer", () => {
        // This describe covers orchestration only: how many docker execs run,
        // which statuses are accepted, and how failures surface. What the probe
        // script actually DOES to the filesystem is covered by executing it, in
        // claude-launcher-layout.test.ts — substring assertions on generated
        // shell are what let the launcher bug live here undetected.

        it("does nothing when the launcher is already correct", () => {
            // Single probe script returns VALID
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "VALID\n"));
            ensureClaudeInContainer(container);
            // Only 1 call: the combined probe script
            expect(spawnSyncMock).toHaveBeenCalledTimes(1);
        });

        it("names the version it reused, because that is the question this line answers", () => {
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "RESTORED 2.1.261\n"));
            ensureClaudeInContainer(container);
            expect(console.log).toHaveBeenCalledWith(
                "Reusing claude 2.1.261 from the shared volume.",
            );
            expect(spawnSyncMock).toHaveBeenCalledTimes(1);
        });

        it("still reports a reuse when the probe names no version", () => {
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "RESTORED\n"));
            ensureClaudeInContainer(container);
            expect(console.log).toHaveBeenCalledWith(
                "Reusing claude from the shared volume.",
            );
        });

        it("puts the probe's stderr into the failure, so the cause is not lost", () => {
            spawnSyncMock.mockReturnValueOnce({
                ...makeResult(1, ""),
                stderr: "cp: cannot create regular file: Read-only file system\n",
            });
            expect(() => ensureClaudeInContainer(container)).toThrow(
                /Read-only file system/,
            );
        });

        it("installs, then re-probes to confirm the installer left a usable launcher", () => {
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "INSTALL\n"));
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "RESTORED\n"));
            ensureClaudeInContainer(container);
            expect(console.log).toHaveBeenCalledWith(
                "Installing claude (first run)...",
            );
            expect(spawnSyncMock).toHaveBeenCalledTimes(3);
        });

        it("throws when the installer exits 0 but leaves nothing usable", () => {
            // `curl | bash` succeeding is not evidence the launcher exists.
            // Without this the failure surfaced much later, as an unexplained
            // "tool is unavailable after setup".
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "INSTALL\n"));
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "INSTALL\n"));
            expect(() => ensureClaudeInContainer(container)).toThrow(
                "Claude installation left no usable launcher",
            );
        });

        it("throws when fresh install fails", () => {
            // Probe returns INSTALL
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "INSTALL\n"));
            // Install fails
            spawnSyncMock.mockReturnValueOnce(makeResult(1));

            expect(() => ensureClaudeInContainer(container)).toThrow(
                "Claude installation failed",
            );
        });

        it("fails closed on an unsuccessful probe", () => {
            spawnSyncMock.mockReturnValueOnce(makeResult(1, ""));
            expect(() => ensureClaudeInContainer(container)).toThrow(
                "Claude readiness probe failed",
            );
            expect(spawnSyncMock).toHaveBeenCalledTimes(1);
        });

        it("fails closed when the probe times out", () => {
            spawnSyncMock.mockReturnValueOnce({
                ...makeResult(0),
                status: null,
                error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }),
            });
            expect(() => ensureClaudeInContainer(container)).toThrow(
                "Claude readiness probe timed out",
            );
            expect(spawnSyncMock).toHaveBeenCalledTimes(1);
        });

        it("fails closed on an invalid successful probe response", () => {
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "UNKNOWN\n"));
            expect(() => ensureClaudeInContainer(container)).toThrow(
                "Claude readiness probe returned an invalid result",
            );
            expect(spawnSyncMock).toHaveBeenCalledTimes(1);
        });

    });

    describe("Codex bubblewrap readiness", () => {
        const isProbe = (args: string[]) => args.some(arg => arg.includes("bwrap --version"));

        it("reuses a working bubblewrap binary as the normal user without installing packages", () => {
            spawnSyncMock.mockReturnValue(makeResult(0));
            ensureTools(container, getToolByName("codex")!);
            const calls = spawnSyncMock.mock.calls.map(call => call[1] as string[]);
            const probes = calls.filter(isProbe);
            expect(probes).toHaveLength(1);
            expect(probes[0].slice(0, 2)).toEqual(["exec", container]);
            expect(probes[0]).not.toContain("root");
            expect(calls.some(args => args.includes("apt-get"))).toBe(false);
        });

        it("installs missing bubblewrap with bounded root package commands then verifies as normal user", () => {
            let probes = 0;
            spawnSyncMock.mockImplementation((_command, rawArgs) => {
                const args = rawArgs as string[];
                return makeResult(isProbe(args) && ++probes === 1 ? 42 : 0);
            });
            ensureTools(container, getToolByName("codex")!);
            const calls = spawnSyncMock.mock.calls;
            const packageCalls = calls.filter(call => (call[1] as string[]).includes("apt-get"));
            expect(packageCalls).toHaveLength(2);
            for (const call of packageCalls) {
                const args = call[1] as string[];
                expect(args.slice(0, 4)).toEqual(["exec", "-u", "root", container]);
                expect(args).toContain("timeout");
                expect(args).not.toContain("sh");
                expect((call[2] as { timeout: number }).timeout).toBeGreaterThan(0);
                expect((call[2] as { timeout: number }).timeout).toBeLessThanOrEqual(CONTAINER_TOOL_MUTATION_TIMEOUT_MS);
            }
            expect(packageCalls[0][1]).toEqual(expect.arrayContaining(["apt-get", "update"]));
            expect(packageCalls[1][1]).toEqual(expect.arrayContaining(["DEBIAN_FRONTEND=noninteractive", "apt-get", "install", "bubblewrap"]));
            const normalProbes = calls.map(call => call[1] as string[]).filter(isProbe);
            expect(normalProbes).toHaveLength(2);
            expect(normalProbes[1].slice(0, 2)).toEqual(["exec", container]);
            expect(calls.at(-1)![1]).toEqual(normalProbes[1]);
        });

        it.each([1, 124])("fails readiness for probe exit %s instead of installing over a runtime error", status => {
            spawnSyncMock.mockImplementation((_command, args) => makeResult(isProbe(args as string[]) ? status : 0));
            expect(() => ensureTools(container, getToolByName("codex")!)).toThrow(/bubblewrap/i);
            expect(spawnSyncMock.mock.calls.some(call => (call[1] as string[]).includes("apt-get"))).toBe(false);
        });

        it.each(["update", "install", "verification"])("fails readiness and stops after bubblewrap %s fails", stage => {
            let probes = 0;
            spawnSyncMock.mockImplementation((_command, rawArgs) => {
                const args = rawArgs as string[];
                if (isProbe(args)) return makeResult(++probes === 1 ? 42 : stage === "verification" ? 1 : 0);
                if (args.includes("apt-get") && args.includes(stage)) return makeResult(1);
                return makeResult(0);
            });
            expect(() => ensureTools(container, getToolByName("codex")!)).toThrow(/bubblewrap/i);
            const packageCalls = spawnSyncMock.mock.calls.filter(call => (call[1] as string[]).includes("apt-get"));
            expect(packageCalls).toHaveLength(stage === "update" ? 1 : 2);
            expect(probes).toBe(stage === "verification" ? 2 : 1);
        });
    });

    describe("ensureUvAvailable", () => {
        it("does not install uv when the bounded probe succeeds", () => {
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            ensureUvAvailable(container);
            expect(spawnSyncMock).toHaveBeenCalledTimes(1);
            expect(spawnSyncMock).toHaveBeenCalledWith(
                "docker",
                expect.any(Array),
                expect.objectContaining({ timeout: CONTAINER_TOOL_PROBE_TIMEOUT_MS }),
            );
        });

        it("fails closed when the uv probe times out", () => {
            spawnSyncMock.mockReturnValueOnce({
                ...makeResult(0),
                status: null,
                error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }),
            });
            expect(() => ensureUvAvailable(container)).toThrow("Container uv probe timed out");
            expect(spawnSyncMock).toHaveBeenCalledTimes(1);
        });

        it("installs uv only after an absent result and rejects install failure", () => {
            spawnSyncMock.mockReturnValueOnce(makeResult(1));
            spawnSyncMock.mockReturnValueOnce(makeResult(1));
            expect(() => ensureUvAvailable(container)).toThrow("Container uv installation failed");
            expect(spawnSyncMock).toHaveBeenCalledTimes(2);
        });
    });

    describe("ensureTools", () => {
        it("calls ensureClaudeInContainer when activeTool is claude", () => {
            const claudeTool = getDefaultTool();
            // ensureClaudeInContainer: combined probe returns VALID
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "VALID\n"));
            // requested-tool readiness proof
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            ensureTools(container, claudeTool);
            expect(spawnSyncMock).toHaveBeenCalledTimes(2);
        });

        it("skips ensureClaudeInContainer when activeTool is not claude", () => {
            const fixturecliTool = getToolByName("fixturecli")!;
            // Active npm tool exists.
            spawnSyncMock.mockReturnValueOnce(makeResult(0, ""));
            // requested-tool readiness proof
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            ensureTools(container, fixturecliTool);
            // Combined npm check + exact requested-tool proof, no claude install
            expect(spawnSyncMock).toHaveBeenCalledTimes(2);
        });

        it("installs only the requested npm tool", () => {
            const fixturecliTool = getToolByName("fixturecli")!;
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "fixturecli\n"));
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "MISSING\n")); // persisted binary probe
            // cleanup partial install dirs
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            // stale shim nuke
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            // npm install succeeds
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            // mise reshim
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            // wrapper scripts
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            // requested-tool readiness proof
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            ensureTools(container, fixturecliTool);
            // check + cleanup + shim-nuke + install + reshim + wrapper + proof
            expect(spawnSyncMock).toHaveBeenCalledTimes(8);
            const fixturecliWrapperCall = spawnSyncMock.mock.calls[6];
            const fixturecliCmd = (fixturecliWrapperCall[1] as string[]).at(-1) as string;
            expect(fixturecliCmd).toContain("fixturecli");
            const installCmd = (spawnSyncMock.mock.calls[4][1] as string[]).at(-1) as string;
            expect(installCmd).toContain("fixture-cli");
            expect(installCmd).not.toContain("@openai/codex");
            expect(installCmd).not.toContain("opencode-ai");
        });

        it("fails closed when npm install leaves the requested tool unavailable", () => {
            const fixturecliTool = getToolByName("fixturecli")!;
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "fixturecli\n"));
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "MISSING\n")); // persisted binary probe
            // cleanup
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            // stale shim nuke
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            // npm install fails
            spawnSyncMock.mockReturnValueOnce(makeResult(1));
            expect(() => ensureTools(container, fixturecliTool)).toThrow(
                "Container fixturecli installation failed",
            );
            // Later mutations and readiness proof must not run.
            expect(spawnSyncMock).toHaveBeenCalledTimes(5);
        });

        it("stops before installation when cleanup times out", () => {
            const codexTool = getToolByName("codex")!;
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "codex\n"));
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "MISSING\n")); // persisted binary probe
            spawnSyncMock.mockReturnValueOnce(makeResult(124));

            expect(() => ensureTools(container, codexTool)).toThrow(
                "Container codex cleanup timed out",
            );
            expect(spawnSyncMock).toHaveBeenCalledTimes(3);
            const cleanupCommand = (spawnSyncMock.mock.calls[2][1] as string[]).at(-1) as string;
            expect(cleanupCommand).toContain("timeout -k 2s 8s");
            expect(cleanupCommand).not.toContain("npm install -g");
            expect(spawnSyncMock.mock.calls[2][2]).toEqual(
                expect.objectContaining({ timeout: CONTAINER_TOOL_SHORT_MUTATION_TIMEOUT_MS }),
            );
        });

        it("stops before wrapper creation when reshim fails", () => {
            const codexTool = getToolByName("codex")!;
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "codex\n"));
            spawnSyncMock.mockReturnValueOnce(makeResult(0, "MISSING\n")); // persisted binary probe
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            spawnSyncMock.mockReturnValueOnce(makeResult(1));

            expect(() => ensureTools(container, codexTool)).toThrow(
                "Container codex reshim failed",
            );
            expect(spawnSyncMock).toHaveBeenCalledTimes(6);
        });

        it("does not inspect or install inactive npm tools", () => {
            const fixturecliTool = getToolByName("fixturecli")!;
            // Gemini exists even if other registered tools do not.
            spawnSyncMock.mockReturnValueOnce(makeResult(0, ""));
            spawnSyncMock.mockReturnValueOnce(makeResult(0));
            ensureTools(container, fixturecliTool);
            expect(spawnSyncMock).toHaveBeenCalledTimes(2);
            const probe = (spawnSyncMock.mock.calls[0][1] as string[]).at(-1) as string;
            expect(probe).toContain("fixturecli");
            expect(probe).not.toContain("codex");
            expect(probe).not.toContain("opencode");
            expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining("Installing"));
        });

        it("fails closed when the initial readiness probe cannot inspect the container", () => {
            const codexTool = getToolByName("codex")!;
            spawnSyncMock.mockReturnValueOnce(makeResult(1, ""));

            expect(() => ensureTools(container, codexTool)).toThrow(
                "Container npm tool probe failed",
            );
            expect(spawnSyncMock).toHaveBeenCalledTimes(1);
        });

        it("fails with a bounded error when the npm probe times out", () => {
            const codexTool = getToolByName("codex")!;
            spawnSyncMock.mockReturnValueOnce({
                ...makeResult(0),
                status: null,
                error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }),
            });

            expect(() => ensureTools(container, codexTool)).toThrow(
                "Container npm tool probe timed out",
            );
            expect(spawnSyncMock).toHaveBeenCalledWith(
                "docker",
                expect.any(Array),
                expect.objectContaining({ timeout: CONTAINER_TOOL_PROBE_TIMEOUT_MS }),
            );
        });

        it("fails with a bounded error when the final readiness proof times out", () => {
            const codexTool = getToolByName("codex")!;
            spawnSyncMock.mockReturnValueOnce(makeResult(0, ""));
            spawnSyncMock.mockReturnValueOnce({
                ...makeResult(0),
                status: null,
                error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }),
            });

            expect(() => ensureTools(container, codexTool)).toThrow(
                "Requested tool codex readiness check timed out",
            );
            expect(spawnSyncMock).toHaveBeenLastCalledWith(
                "docker",
                ["exec", container, "test", "-x", "/home/ccc/.local/bin/codex"],
                { stdio: "ignore", timeout: CONTAINER_TOOL_PROBE_TIMEOUT_MS, windowsHide: true },
            );
        });
    });
});
