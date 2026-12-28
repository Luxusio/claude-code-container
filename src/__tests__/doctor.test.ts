import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { SpawnSyncReturns } from "child_process";

// Mock child_process before importing
const spawnSyncMock = vi.fn<(...args: unknown[]) => SpawnSyncReturns<string>>();
vi.mock("child_process", async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return { ...actual, spawnSync: spawnSyncMock };
});

// Mock fs
const mockExistsSync = vi.fn().mockReturnValue(false);
const mockReaddirSync = vi.fn<(...args: unknown[]) => string[]>().mockReturnValue([]);
const mockUnlinkSync = vi.fn();
vi.mock("fs", async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
        ...actual,
        existsSync: (...args: unknown[]) => mockExistsSync(...args),
        readdirSync: (...args: unknown[]) => mockReaddirSync(...args),
        unlinkSync: (...args: unknown[]) => mockUnlinkSync(...args),
    };
});

// Mock docker.js
const mockIsDockerRunning = vi.fn().mockReturnValue(true);
const mockIsImageExists = vi.fn().mockReturnValue(true);
const mockGetImageLabel = vi.fn<(...args: unknown[]) => string | null>().mockReturnValue(null);
const mockIsContainerRunning = vi.fn().mockReturnValue(true);
const mockIsContainerExists = vi.fn().mockReturnValue(true);
const mockGetContainerName = vi.fn().mockReturnValue("ccc-myproject-abc123");
vi.mock("../docker.js", () => ({
    isDockerRunning: () => mockIsDockerRunning(),
    isImageExists: () => mockIsImageExists(),
    getImageLabel: (...args: unknown[]) => mockGetImageLabel(...args),
    isContainerRunning: (...args: unknown[]) => mockIsContainerRunning(...args),
    isContainerExists: (...args: unknown[]) => mockIsContainerExists(...args),
    getContainerName: (...args: unknown[]) => mockGetContainerName(...args),
}));

// Mock session.js
const mockGetActiveSessionsForProject = vi.fn<(...args: unknown[]) => string[]>().mockReturnValue([]);
const mockObserveActiveSessionsForContainer = vi.fn<(...args: unknown[]) => string[]>().mockReturnValue([]);
const mockFamily = vi.fn<(...args: unknown[]) => string[]>().mockReturnValue([]);
vi.mock("../session.js", () => ({
    getActiveSessionsForProjectFamily: (...args: unknown[]) => mockFamily(...args),
    getActiveSessionsForProject: (...args: unknown[]) =>
        mockGetActiveSessionsForProject(...args),
    observeActiveSessionsForContainer: (...args: unknown[]) =>
        mockObserveActiveSessionsForContainer(...args),
}));

const mockIdentity = vi.hoisted(() => ({ uid: 2001, gid: 3001, mapping: "host" as "host" | "podman-keep-id", contractVersion: "1" }));
vi.mock("../container-identity.js", async original => ({
    ...await original<typeof import("../container-identity.js")>(),
    resolveContainerIdentity: () => mockIdentity,
}));

// Mock utils.js
vi.mock("../utils.js", () => ({
    getProjectId: vi.fn().mockReturnValue("myproject-abc123"),
    DATA_DIR: "/home/testuser/.ccc",
    MISE_VOLUME_NAME: "ccc-mise-cache",
    CLI_VERSION: "1.0.0",
}));

// Import AFTER mocks
const { _resetRuntimeCacheForTest, _setRuntimeInfoForTest } = await import("../container-runtime.js");
const { runDoctor } = await import("../doctor.js");

function makeResult(
    status: number,
    stdout = "",
): SpawnSyncReturns<string> {
    return { pid: 1, output: [], stdout, stderr: "", status, signal: null };
}

describe("runDoctor", () => {
    beforeEach(() => {
        _resetRuntimeCacheForTest(); _setRuntimeInfoForTest({runtime: "docker"});
        mockIdentity.uid = 2001; mockIdentity.gid = 3001; mockIdentity.mapping = "host";
        spawnSyncMock.mockReset();
        mockExistsSync.mockReset().mockReturnValue(false);
        mockReaddirSync.mockReset().mockReturnValue([]);
        mockUnlinkSync.mockReset();
        mockIsDockerRunning.mockReturnValue(true);
        mockIsImageExists.mockReturnValue(true);
        mockGetImageLabel.mockReturnValue(null);
        mockIsContainerRunning.mockReset().mockReturnValue(true);
        mockIsContainerExists.mockReturnValue(true);
        mockGetContainerName.mockReturnValue("ccc-myproject-abc123");
        mockGetActiveSessionsForProject.mockReset().mockImplementation(() => { throw new Error("Doctor must not prune ownership receipts"); });
        mockObserveActiveSessionsForContainer.mockReset().mockReturnValue([]);
        vi.spyOn(console, "log").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
        _resetRuntimeCacheForTest();
        vi.restoreAllMocks();
    });

    it.each([
        [2001, 3001, "host", "ccc-mise-cache-v1-host-2001-3001"],
        [1000, 1000, "podman-keep-id", "ccc-mise-cache-v1-podman-keep-id-1000-1000"],
    ] as const)("inspects the identity-scoped cache for %s:%s %s", (uid, gid, mapping, volume) => {
        Object.assign(mockIdentity, { uid, gid, mapping });
        spawnSyncMock.mockReturnValue(makeResult(0, "ready"));
        expect(runDoctor("/project/myproject")).toBe(true);
        const calls = spawnSyncMock.mock.calls.map(call => call[1] as string[]);
        expect(calls).toContainEqual(["volume", "inspect", volume, "--format", "{{.Mountpoint}}"]);
        expect(calls.some(args => args.includes("ccc-mise-cache"))).toBe(false);
        expect(console.log).toHaveBeenCalledWith(expect.stringContaining(volume));
    });

    it("returns true when all checks pass (Docker running, image built, container running, volume exists)", () => {
        // Docker version
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n"));
        // Volume inspect
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "/var/lib/docker/volumes/ccc-mise-cache/_data\n"));
        // Claude binary check (container running)
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "claude 1.2.3\n"));

        const result = runDoctor("/project/myproject");

        expect(result).toBe(true);
    });

    it("does not let a name out of the container repaint what it prints", () => {
        // The launcher line carries a path read out of a volume any container
        // on the host can write, so it reaches the terminal as data. It is
        // sanitized where a check is printed rather than where each is built:
        // one rule at one place, not eighteen call sites and a nineteenth that
        // forgets.
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n"));
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "/var/lib/docker/volumes/ccc-mise-cache/_data\n"));
        spawnSyncMock.mockReturnValueOnce(makeResult(0,
            "2.1.261 (Claude Code) (updatable, -> /vol/versions/2.1.261\u001b[2K\u200fX)\n"));

        runDoctor("/project/myproject");

        const printed = (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls
            .map(call => String(call[0])).join("\n");
        expect(printed).toContain("-> /vol/versions/2.1.261?[2K?X");
        expect(printed).not.toContain("\u001b");
        expect(printed).not.toContain("\u200f");
    });

    it("sanitizes the not-updatable line too, which is the one a user reads twice", () => {
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n"));
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "/var/lib/docker/volumes/ccc-mise-cache/_data\n"));
        spawnSyncMock.mockReturnValueOnce(makeResult(2,
            "2.1.241 (Claude Code) (NOT updatable: \u202eDESREVER)\n"));

        runDoctor("/project/myproject");

        const printed = (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls
            .map(call => String(call[0])).join("\n");
        expect(printed).toContain("(NOT updatable: ?DESREVER)");
    });

    it("looks at the container of the profile, and takes no live session of another profile for a stale lock", () => {
        spawnSyncMock.mockReturnValue(makeResult(0, "ready"));
        const locks = ["myproject-abc123--a.lock", "myproject-abc123--p--work--b.lock"];
        mockExistsSync.mockReturnValue(true);
        mockReaddirSync.mockReturnValue(locks);
        mockObserveActiveSessionsForContainer.mockReturnValue([locks[0]]);
        mockFamily.mockReturnValueOnce(locks);
        expect(runDoctor("/project/myproject", "work")).toBe(true);
        expect(mockGetContainerName).toHaveBeenLastCalledWith("/project/myproject", "work");
        const printed = vi.mocked(console.log).mock.calls.flat().join("\n");
        expect(printed).toMatch(/Sessions: 2/);
        expect(printed).not.toContain("stale lock");
    });

    it("returns false when Docker is not running", () => {
        mockIsDockerRunning.mockReturnValue(false);

        const result = runDoctor("/project/myproject");

        expect(result).toBe(false);
        // spawnSync should not be called for version check since docker is not running
        const dockerVersionCalls = spawnSyncMock.mock.calls.filter(
            (c) => (c[1] as string[])?.includes("version"),
        );
        expect(dockerVersionCalls).toHaveLength(0);
    });

    it("propagates a lock directory read failure without pruning or deleting locks", () => {
        const error = new Error("lock directory unreadable");
        mockExistsSync.mockReturnValue(true);
        mockReaddirSync.mockImplementation(() => { throw error; });
        spawnSyncMock.mockReturnValue(makeResult(0, "ready"));

        expect(() => runDoctor("/project/myproject")).toThrow(error);
        expect(mockGetActiveSessionsForProject).not.toHaveBeenCalled();
        expect(mockUnlinkSync).not.toHaveBeenCalled();
    });

    it("skips launcher diagnosis when a running container stops during diagnosis", () => {
        mockIsContainerRunning.mockReturnValueOnce(true).mockReturnValueOnce(false);
        spawnSyncMock.mockReturnValue(makeResult(0, "ready"));

        expect(runDoctor("/project/myproject")).toBe(true);
        expect(console.log).toHaveBeenCalledWith(expect.stringContaining("Container: Running"));
        expect(spawnSyncMock.mock.calls.some(call => (call[1] as string[])[0] === "exec")).toBe(false);
    });

    it("diagnoses the launcher when a stopped container starts during diagnosis", () => {
        mockIsContainerRunning.mockReturnValueOnce(false).mockReturnValueOnce(true);
        spawnSyncMock.mockReturnValue(makeResult(0, "ready"));

        expect(runDoctor("/project/myproject")).toBe(true);
        expect(console.log).toHaveBeenCalledWith(expect.stringContaining("Container: Stopped"));
        expect(console.log).toHaveBeenCalledWith("  ✓ Claude: ready");
        expect(console.log).toHaveBeenCalledWith("Summary: OK with 1 warning(s)");
    });

    it("returns false when image is not built", () => {
        mockIsImageExists.mockReturnValue(false);

        // Docker version
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n"));
        // Volume inspect
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "/some/path\n"));
        // Claude binary check
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "claude 1.2.3\n"));

        const result = runDoctor("/project/myproject");

        expect(result).toBe(false);
    });

    it("returns true when container is stopped (warn, not error)", () => {
        mockIsContainerRunning.mockReturnValue(false);
        mockIsContainerExists.mockReturnValue(true);

        // Docker version
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n"));
        // Volume inspect
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "/some/path\n"));
        // No claude check since container is not running

        const result = runDoctor("/project/myproject");

        expect(result).toBe(true);
    });

    it("returns true when container is not created yet (warn, not error)", () => {
        mockIsContainerRunning.mockReturnValue(false);
        mockIsContainerExists.mockReturnValue(false);

        // Docker version
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n"));
        // Volume inspect
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "/some/path\n"));

        const result = runDoctor("/project/myproject");

        expect(result).toBe(true);
    });

    it("shows warning when stale lock files are detected", () => {
        // 2 total lock files on disk, 1 active session → 1 stale
        mockObserveActiveSessionsForContainer.mockReturnValue(["myproject-abc123-session1.lock"]);
        mockExistsSync.mockReturnValue(true); // locksDir exists
        mockReaddirSync.mockReturnValue([
            "myproject-abc123-session1.lock",
            "myproject-abc123-session2.lock",
        ]);

        // Docker version
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n"));
        // Volume inspect
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "/some/path\n"));
        // Claude binary check
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "claude 1.2.3\n"));

        const result = runDoctor("/project/myproject");

        // Stale locks are warn, not error — should still return true
        expect(result).toBe(true);

        const logCalls = (console.log as ReturnType<typeof vi.fn>).mock.calls
            .map((c) => c[0] as string)
            .join("\n");
        expect(logCalls).toContain("Stale locks");
        expect(logCalls).toContain("1 stale lock file(s)");
        expect(mockObserveActiveSessionsForContainer).toHaveBeenCalledExactlyOnceWith("myproject-abc123");
        expect(mockGetActiveSessionsForProject).not.toHaveBeenCalled();
        expect(mockUnlinkSync).not.toHaveBeenCalled();
    });

    it("handles mix of ok/warn/error: image missing (error) and container stopped (warn)", () => {
        mockIsImageExists.mockReturnValue(false);
        mockIsContainerRunning.mockReturnValue(false);
        mockIsContainerExists.mockReturnValue(false);

        // Docker version
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n"));
        // Volume inspect — missing
        spawnSyncMock.mockReturnValueOnce(makeResult(1, ""));

        const result = runDoctor("/project/myproject");

        expect(result).toBe(false);

        const logCalls = (console.log as ReturnType<typeof vi.fn>).mock.calls
            .map((c) => c[0] as string)
            .join("\n");
        expect(logCalls).toContain("Image");
        expect(logCalls).toContain("Container");
    });

    it("warns when container is running but claude binary is not installed (non-zero exit)", () => {
        // Container is running so the claude check happens
        mockIsContainerRunning.mockReturnValue(true);

        // Docker version
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n"));
        // Volume inspect
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "/some/path\n"));
        // Claude binary check returns non-zero (not installed)
        spawnSyncMock.mockReturnValueOnce(makeResult(1, ""));

        const result = runDoctor("/project/myproject");

        // warn status, not error — should still return true
        expect(result).toBe(true);

        const logCalls = (console.log as ReturnType<typeof vi.fn>).mock.calls
            .map((c) => c[0] as string)
            .join("\n");
        expect(logCalls).toContain("Not installed in container");
    });

    it("shows 'Built locally (dev)' when image has no cli.version label", () => {
        mockGetImageLabel.mockReturnValue(null); // dev build

        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n")); // Docker version
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "/some/path\n")); // Volume
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "claude 1.2.3\n")); // Claude binary

        runDoctor("/project/myproject");

        const logCalls = (console.log as ReturnType<typeof vi.fn>).mock.calls
            .map((c) => c[0] as string).join("\n");
        expect(logCalls).toContain("Built locally (dev)");
    });

    it("shows 'Registry (v...)' when cli.version matches CLI_VERSION", () => {
        mockGetImageLabel.mockReturnValue("1.0.0"); // matches CLI_VERSION mock

        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n")); // Docker version
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "/some/path\n")); // Volume
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "claude 1.2.3\n")); // Claude binary

        runDoctor("/project/myproject");

        const logCalls = (console.log as ReturnType<typeof vi.fn>).mock.calls
            .map((c) => c[0] as string).join("\n");
        expect(logCalls).toContain("Registry (v1.0.0)");
    });

    it("shows version mismatch warning when cli.version differs from CLI_VERSION", () => {
        mockGetImageLabel.mockReturnValue("0.9.0"); // old version

        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n")); // Docker version
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "/some/path\n")); // Volume
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "claude 1.2.3\n")); // Claude binary

        runDoctor("/project/myproject");

        const logCalls = (console.log as ReturnType<typeof vi.fn>).mock.calls
            .map((c) => c[0] as string).join("\n");
        expect(logCalls).toContain("v0.9.0");
        expect(logCalls).toContain("v1.0.0");
        expect(logCalls).toContain("update");
    });

    it("shows 'Not found' with build instructions when no image exists", () => {
        mockIsImageExists.mockReturnValue(false);
        mockIsContainerRunning.mockReturnValue(false);
        mockIsContainerExists.mockReturnValue(false);

        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n")); // Docker version
        spawnSyncMock.mockReturnValueOnce(makeResult(1, "")); // Volume missing

        runDoctor("/project/myproject");

        const logCalls = (console.log as ReturnType<typeof vi.fn>).mock.calls
            .map((c) => c[0] as string).join("\n");
        expect(logCalls).toContain("Not found");
        expect(logCalls).toContain("docker build");
    });

    it("shows active session count when sessions exist", () => {
        mockObserveActiveSessionsForContainer.mockReturnValue([
            "myproject-abc123-aaa.lock",
            "myproject-abc123-bbb.lock",
        ]);
        mockExistsSync.mockReturnValue(true);
        mockReaddirSync.mockReturnValue([
            "myproject-abc123-aaa.lock",
            "myproject-abc123-bbb.lock",
        ]);

        // Docker version
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n"));
        // Volume inspect
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "/some/path\n"));
        // Claude binary check
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "claude 1.2.3\n"));

        const result = runDoctor("/project/myproject");

        expect(result).toBe(true);

        const logCalls = (console.log as ReturnType<typeof vi.fn>).mock.calls
            .map((c) => c[0] as string)
            .join("\n");
        expect(logCalls).toContain("2 active session(s)");
    });

    it("recognizes new -- separator lock file format", () => {
        // 2 lock files with new format (--), 1 active → 1 stale
        mockObserveActiveSessionsForContainer.mockReturnValue(["myproject-abc123--session1.lock"]);
        mockExistsSync.mockReturnValue(true);
        mockReaddirSync.mockReturnValue([
            "myproject-abc123--session1.lock",
            "myproject-abc123--session2.lock",
        ]);

        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n")); // Docker version
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "/some/path\n")); // Volume
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "claude 1.2.3\n")); // Claude

        const result = runDoctor("/project/myproject");
        expect(result).toBe(true);

        const logCalls = (console.log as ReturnType<typeof vi.fn>).mock.calls
            .map((c) => c[0] as string)
            .join("\n");
        expect(logCalls).toContain("1 stale lock file(s)");
    });

    it("recognizes profile lock file format (projectId--p--profile--sessionId.lock)", () => {
        // 1 profile lock file, 0 active → 1 stale
        mockObserveActiveSessionsForContainer.mockReturnValue([]);
        mockExistsSync.mockReturnValue(true);
        mockReaddirSync.mockReturnValue([
            "myproject-abc123--p--work--session1.lock",
        ]);

        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n")); // Docker version
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "/some/path\n")); // Volume
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "claude 1.2.3\n")); // Claude

        const result = runDoctor("/project/myproject");
        expect(result).toBe(true);

        const logCalls = (console.log as ReturnType<typeof vi.fn>).mock.calls
            .map((c) => c[0] as string)
            .join("\n");
        expect(logCalls).toContain("1 stale lock file(s)");
    });

    it("does not count lock files from different projects", () => {
        mockObserveActiveSessionsForContainer.mockReturnValue([]);
        mockExistsSync.mockReturnValue(true);
        mockReaddirSync.mockReturnValue([
            "otherproject-xyz789--session1.lock",  // different project
            "myproject-abc123--session1.lock",      // this project (stale)
        ]);

        spawnSyncMock.mockReturnValueOnce(makeResult(0, "27.3.1\n")); // Docker version
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "/some/path\n")); // Volume
        spawnSyncMock.mockReturnValueOnce(makeResult(0, "claude 1.2.3\n")); // Claude

        runDoctor("/project/myproject");

        const logCalls = (console.log as ReturnType<typeof vi.fn>).mock.calls
            .map((c) => c[0] as string)
            .join("\n");
        // Only 1 stale (this project), not 2
        expect(logCalls).toContain("1 stale lock file(s)");
    });
});
