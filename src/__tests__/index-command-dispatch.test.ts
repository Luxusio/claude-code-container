import { hostSocketAllowed } from "../docker-access.js";
import { workspaceMark } from "../typed-command.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { preloadNativeRuntimeFixture } from "./helpers/native-runtime-fixture.js";
import type { HomeLayoutMigrationOptions } from "../home/ports/home-layout-migration.js";

const fixture = vi.hoisted(() => ({
    home: "", project: "", workspace: "", broken: false, repository: true,
    profiles: new Set<string>(), runtime: vi.fn(), native: vi.fn(),
    clean: vi.fn(), createProfile: vi.fn(), removeProfile: vi.fn(), listProfiles: vi.fn(),
    savedDefault: vi.fn(), readDefault: vi.fn(), launch: vi.fn(),
    prompt: vi.fn(), repair: vi.fn(), setAside: vi.fn(), migrate: vi.fn(),
    profileLookup: vi.fn(), liveProfile: vi.fn(), workspaceThere: true, homeSessions: vi.fn(),
    removalLocked: false, removalTrace: [] as string[],
    removalClaims: vi.fn(), removalOwnership: vi.fn(), removalReady: vi.fn(),
    removalIdentity: vi.fn(), removalExists: vi.fn(), removalWorkspace: vi.fn(),
    removalStranded: vi.fn(), removalRunner: vi.fn(), devices: vi.fn(),
    removalLiteralFailure: null as Error | null, removalRefusals: [] as string[],
}));

// Use a private native directory for cwd/content, but make every external effect
// explicit. A dispatch regression must not reach a real engine or profile.
vi.mock("os", async original => ({ ...await original<typeof import("os")>(), homedir: () => fixture.home }));
vi.mock("child_process", async original => ({ ...await original<typeof import("child_process")>(), spawnSync: (...args: unknown[]) =>
    // Whether Git is there is asked before every command for a workspace.
    args[0] === "git" && String(args[1]) === "--version" ? { status: 0, stderr: "" } : fixture.native(...args) }));
vi.mock("../utils.js", async original => ({
    ...await original<typeof import("../utils.js")>(),
    get DATA_DIR() { return join(fixture.home, ".ccc"); },
    prompt: (...args: unknown[]) => fixture.prompt(...args),
}));
vi.mock("../home-layout.js", async original => ({
    ...await original<typeof import("../home-layout.js")>(),
    migrateHomeLayout: (...args: unknown[]) => fixture.migrate(...args),
    ensureDefaultProfileDir: vi.fn(),
}));
vi.mock("@ccc/device-lab/device-lab-shared-state.js", async original => ({
    ...await original<typeof import("@ccc/device-lab/device-lab-shared-state.js")>(),
    withSharedMutationLock: (key: string, operation: () => unknown) => {
        // Native home preparation validates the held lock's identity and private mode.
        expect(key).toBe(join(fixture.home, ".ccc", "codex-state.lock"));
        writeFileSync(key, "private dispatch fixture lock\n", { mode: 0o600, flag: "wx" });
        try { return operation(); } finally { rmSync(key); }
    },
}));
vi.mock("../clipboard-server.js", () => ({
    hasAnyActiveSessionsExcept: (...args: unknown[]) => fixture.homeSessions(...args),
    retireClipboardServerFromPortFile: vi.fn(),
}));
vi.mock("../home-layout-container-guard.js", () => ({ hasLegacyHomeLayoutContainerMounts: () => false }));
vi.mock("../container-runtime.js", async original => ({
    ...await original<typeof import("../container-runtime.js")>(),
    setRuntimeOverride: (...args: unknown[]) => fixture.runtime(...args),
}));
vi.mock("../workspace/adapters/workspace-cli-container-runtime.js", async original => {
    const native = await original<typeof import("../workspace/adapters/workspace-cli-container-runtime.js")>();
    return {
        ...native,
        createNativeWorkspaceCliContainerRuntime: (_runner?: unknown, _cli?: string, force?: boolean) => native.createNativeWorkspaceCliContainerRuntime(
            (...args) => fixture.removalRunner(...args), "docker", force,
        ),
    };
});
vi.mock("../docker.js", async original => ({
    ...await original<typeof import("../docker.js")>(),
    getContainerName: () => "base",
    ensureDockerRunning: (...args: unknown[]) => fixture.removalReady(...args),
    getManagedProjectContainerIdentity: (...args: unknown[]) => fixture.removalIdentity(...args),
    isContainerExists: (...args: unknown[]) => fixture.removalExists(...args),
}));
vi.mock("../device-lab-admin.js", () => ({ devicesCliAsync: (...args: unknown[]) => fixture.devices(...args) }));
vi.mock("../profile-sessions.js", () => ({ liveSessionsOfProfile: (...args: unknown[]) => fixture.liveProfile(...args) }));
vi.mock("../clean.js", () => ({ cleanContainers: (...args: unknown[]) => fixture.clean(...args) }));
vi.mock("../profile.js", async original => ({
    ...await original<typeof import("../profile.js")>(),
    profileExists: (name: string) => fixture.profileLookup(name),
    listProfiles: (...args: unknown[]) => fixture.listProfiles(...args),
    createProfile: (...args: unknown[]) => fixture.createProfile(...args),
    removeProfile: (...args: unknown[]) => fixture.removeProfile(...args),
}));
vi.mock("../tool-detect.js", async original => ({
    ...await original<typeof import("../tool-detect.js")>(),
    getDefaultToolPreference: (...args: unknown[]) => fixture.readDefault(...args),
    setDefaultToolPreference: (...args: unknown[]) => fixture.savedDefault(...args),
}));
vi.mock("../container/application/container-exec.js", async original => ({
    ...await original<typeof import("../container/application/container-exec.js")>(),
    createContainerExec: () => ({ exec: (...args: unknown[]) => fixture.launch(...args) }),
}));
vi.mock("../container/composition/container-exec.js", async original => ({
    ...await original<typeof import("../container/composition/container-exec.js")>(),
    createNativeContainerExecPorts: () => ({}),
}));
vi.mock("../session.js", async original => ({
    ...await original<typeof import("../session.js")>(),
    withProjectFamilyLifecycleLockAsync: async (_projectId: string, operation: () => unknown) => {
        fixture.removalTrace.push("lock"); fixture.removalLocked = true;
        try { return await operation(); } finally { fixture.removalLocked = false; fixture.removalTrace.push("unlock"); }
    },
    getActiveSessionsForProjectFamily: (...args: unknown[]) => fixture.removalClaims(...args),
}));
// What it finds is in workspace-shared-rules.test.ts.
vi.mock("../workspace/composition/shared-rules.js", () => ({
    withSourceLocks: (_source: string, work: () => unknown) => work(),
    withSharedRemoval: async (_source: string, _workspace: string, force: boolean, _sessions: unknown, remove: (refusals: string[]) => unknown) => {
        expect(fixture.removalLocked).toBe(true);
        return remove(force ? [] : fixture.removalRefusals);
    },
}));
vi.mock("../worktree.js", async original => {
    const native = await original<typeof import("../worktree.js")>();
    return {
        ...native,
        isWorktreeWorkspace: () => false,
        getWorkspacePath: () => fixture.workspace,
        workspaceExists: () => fixture.workspaceThere,
        hasGitMetadata: () => fixture.repository,
        repairWorkspaceRootOwnership: vi.fn(),
        assertWorkspaceRootOwnership: vi.fn(),
        assertWorkspaceReady: vi.fn(),
        repairWorkspace: () => [],
        detectBrokenWorktrees: () => fixture.broken ? [{ name: "api" }] : [],
        fixBrokenWorktree: (...args: unknown[]) => fixture.repair(...args),
        setAsideConflictingContent: (...args: unknown[]) => fixture.setAside(...args),
        assertWorkspaceBranch: (...args: unknown[]) => fixture.removalOwnership(...args),
        removeWorkspace: (...args: unknown[]) => fixture.removalWorkspace(...args),
        strandedBranchRegistrations: (...args: unknown[]) => fixture.removalStranded(...args),
        terminalSafeLiteral: (value: string) => {
            if (fixture.removalLiteralFailure) throw fixture.removalLiteralFailure;
            return native.terminalSafeLiteral(value);
        },
    };
});

import { main, parseArgs, runCli } from "../index.js";
import { WorktreeContentConflictError } from "../worktree.js";
import { getProjectId } from "../utils.js";

class CliExit extends Error {
    constructor(readonly status: number) { super(`CLI exited ${status}`); }
}
const initialArgv = process.argv;
const initialCwd = process.cwd();
let logs: { mock: { calls: unknown[][] } };

beforeEach(() => {
    vi.clearAllMocks();
    fixture.home = mkdtempSync(join(tmpdir(), "ccc-index-dispatch-"));
    fixture.project = join(fixture.home, "project");
    fixture.workspace = join(fixture.home, "project--feature");
    mkdirSync(fixture.project);
    mkdirSync(fixture.workspace);
    writeFileSync(join(fixture.workspace, "user.txt"), "uncommitted user data");
    process.chdir(fixture.project);
    vi.stubEnv("CCC_PROFILE", "");
    vi.stubEnv("DEBUG", "");
    vi.stubEnv("container", "");
    fixture.broken = false;
    fixture.repository = true;
    fixture.profiles = new Set();
    fixture.profileLookup.mockImplementation((name: string) => fixture.profiles.has(name));
    fixture.homeSessions.mockReturnValue(false);
    fixture.liveProfile.mockReturnValue({ sessions: [], kept: [] });
    fixture.workspaceThere = true;
    fixture.migrate.mockImplementation(() => undefined);
    fixture.native.mockImplementation(() => { throw new Error("Unexpected native command"); });
    fixture.listProfiles.mockReturnValue(["work", "personal"]);
    fixture.readDefault.mockReturnValue("claude");
    fixture.prompt.mockResolvedValue("y");
    fixture.repair.mockReturnValue(null);
    fixture.setAside.mockReturnValue(join(fixture.workspace, "api.ccc-conflict-kept"));
    fixture.removalLocked = false;
    fixture.removalTrace = [];
    fixture.removalLiteralFailure = null;
    fixture.removalRefusals = [];
    fixture.removalClaims.mockImplementation(() => { expect(fixture.removalLocked).toBe(true); fixture.removalTrace.push("claims"); return []; });
    fixture.removalOwnership.mockImplementation(() => { expect(fixture.removalLocked).toBe(true); fixture.removalTrace.push("ownership"); });
    fixture.removalReady.mockImplementation(() => { expect(fixture.removalLocked).toBe(true); fixture.removalTrace.push("ready"); });
    fixture.removalIdentity.mockImplementation((name: string) => {
        expect(fixture.removalLocked).toBe(true); fixture.removalTrace.push(`identity:${name}`);
        return { containerId: name === "base" ? "base-native-id" : "profile-native-id", running: name === "base" };
    });
    fixture.removalExists.mockImplementation(() => { expect(fixture.removalLocked).toBe(true); return true; });
    fixture.removalWorkspace.mockImplementation(() => {
        expect(fixture.removalLocked).toBe(true); fixture.removalTrace.push("workspace");
        return { removed: ["nested"], errors: [] };
    });
    fixture.removalStranded.mockImplementation(() => {
        expect(fixture.removalLocked).toBe(true); fixture.removalTrace.push("stranded"); return [];
    });
    fixture.removalRunner.mockImplementation((_command: string, args: string[]) => {
        expect(fixture.removalLocked).toBe(true);
        if (JSON.stringify(args) === JSON.stringify(["ps", "-a", "--format", "{{.Names}}"])) {
            fixture.removalTrace.push("inventory");
            return { status: 0, stdout: "base\nbase--p--work\nunrelated\n" };
        }
        if (args[0] === "diff") return { status: 0, stdout: "" };
        if ((args[0] === "stop" || args[0] === "rm") && ["base-native-id", "profile-native-id"].includes(args[1])) {
            fixture.removalTrace.push(`${args[0]}:${args[1]}`); return { status: 0 };
        }
        throw new Error(`Unexpected removal runtime command: ${args.join(" ")}`);
    });
    vi.spyOn(process, "exit").mockImplementation(status => { fixture.removalTrace.push(`exit:${status}`); throw new CliExit(Number(status)); });
    logs = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { fixture.removalTrace.push(`stdout:${args.map(String).join(" ")}`); });
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { fixture.removalTrace.push(`stderr:${args.map(String).join(" ")}`); });
});
afterEach(() => {
    process.argv = initialArgv;
    process.chdir(initialCwd);
    rmSync(fixture.home, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

async function run(args: string[]): Promise<void> {
    process.argv = [process.execPath, "ccc", ...args];
    await main();
}
function output(): string {
    return logs.mock.calls.map(call => call.map(String).join(" ")).join("\n");
}
function expectNoAlternativeEffects(): void {
    expect(fixture.native).not.toHaveBeenCalled();
    expect(fixture.launch).not.toHaveBeenCalled();
    expect(fixture.createProfile).not.toHaveBeenCalled();
    expect(fixture.removeProfile).not.toHaveBeenCalled();
    expect(fixture.clean).not.toHaveBeenCalled();
    expect(fixture.savedDefault).not.toHaveBeenCalled();
}

describe("a terminal whose folder was deleted", () => {
    beforeEach(() => {
        vi.spyOn(process, "cwd").mockImplementation(() => { throw Object.assign(new Error("ENOENT: process.cwd failed, uv_cwd"), { code: "ENOENT" }); });
    });

    it.each([[], ["status"], ["agent", "serve"]])("says so and what to do: %j", async (...args) => {
        process.argv = [process.execPath, "ccc", ...args];
        await expect(runCli()).rejects.toMatchObject({ status: 1 });
        expect(console.error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^\[ccc\] The folder of this terminal is no longer there\..*Go to a folder that exists/));
        expectNoAlternativeEffects();
    });

    it("still shows the help", async () => {
        process.argv = [process.execPath, "ccc", "--help"];
        await runCli();
        expect(output()).toContain("USAGE:");
    });
});

it("says of a folder that may not be read that it is there", async () => {
    // As on a Mac without the right to the desktop.
    vi.spyOn(process, "cwd").mockImplementation(() => { throw Object.assign(new Error("EPERM: process.cwd failed, uv_cwd"), { code: "EPERM" }); });
    process.argv = [process.execPath, "ccc"];
    await expect(runCli()).rejects.toMatchObject({ status: 1 });
    expect(console.error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^\[ccc\] The folder of this terminal cannot be opened: EPERM.* go to another folder/));
    expectNoAlternativeEffects();
});

describe("normalized main command dispatch", () => {
    it("leaves the --runtime of a new device to that command", async () => {
        const create = ["devices", "create", "ios-simulator", "phone", "--runtime", "com.apple.CoreSimulator.SimRuntime.iOS-18-0"];
        fixture.devices.mockResolvedValue(3);
        await expect(run(["--runtime", "docker", ...create])).rejects.toMatchObject({ status: 3 });
        expect(fixture.devices.mock.calls[0]?.[0]).toEqual(create.slice(1));
        expect(fixture.runtime).toHaveBeenCalledExactlyOnceWith("docker");
    });

    it.each([
        ["--runtime", "podman", "profile", "list"],
        ["profile", "--env", "MODE=list", "list"],
        ["profile", "list", "--runtime", "podman"],
    ])("lists profiles without taking option values as a subcommand: %j", async (...args) => {
        await run(args);
        expect(fixture.listProfiles).toHaveBeenCalledExactlyOnceWith();
        expect(output()).toContain("work");
        expect(output()).toContain("personal");
        expectNoAlternativeEffects();
    });

    it.each([
        ["--runtime", "docker", "profile", "add", "work"],
        ["profile", "--env", "MODE=add", "add", "work"],
        ["profile", "add", "--runtime", "docker", "work"],
        ["profile", "add", "work", "--env", "MODE=add"],
    ])("creates only the normalized requested profile: %j", async (...args) => {
        await run(args);
        expect(fixture.createProfile).toHaveBeenCalledExactlyOnceWith("work", undefined);
        expect(fixture.removeProfile).not.toHaveBeenCalled();
        expect(fixture.clean).not.toHaveBeenCalled();
        expect(fixture.native).not.toHaveBeenCalled();
    });

    it.each([
        ["--env", "MODE=remove", "profile", "rm", "work"],
        ["profile", "--runtime", "podman", "rm", "work"],
        ["profile", "rm", "--env", "MODE=remove", "work"],
        ["profile", "rm", "work", "--runtime", "podman"],
    ])("removes only the normalized requested profile: %j", async (...args) => {
        fixture.profiles.add("work");
        await run([...args, "--yes"]);
        expect(fixture.removeProfile).toHaveBeenCalledExactlyOnceWith("work");
        expect(fixture.createProfile).not.toHaveBeenCalled();
        expect(fixture.clean).not.toHaveBeenCalled();
        expect(fixture.native).not.toHaveBeenCalled();
    });

    it("deletes no profile without a terminal until --yes says so", async () => {
        const terminal = process.stdin.isTTY;
        process.stdin.isTTY = false;
        try {
            fixture.profiles.add("work");
            await expect(run(["profile", "rm", "work"])).rejects.toMatchObject({ status: 1 });
        } finally { process.stdin.isTTY = terminal; }
        expect(console.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("ccc profile rm work --yes"));
        expectNoAlternativeEffects();
    });

    it.each([["@feature", "agent", "serve"], ["--runtime", "podman", "agent", "list"]])("says where ccc agent works instead of starting a container: %j", async (...args) => {
        await expect(run(args)).rejects.toMatchObject({ status: 1 });
        expect(console.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("run there: ccc agent " + args.at(-1)));
        expectNoAlternativeEffects();
    });

    it.each([["--env"], ["--env=A=1", "npm", "test"], ["--runtime=docker", "status"], ["--default=codex"]])("says how to write its own option instead of handing it to the tool: %j", async (...args) => {
        await expect(run(args)).rejects.toMatchObject({ status: 1 });
        const option = args[0].split("=")[0];
        expect(console.error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(new RegExp(`^Error: ${option} needs a value after a space, for example: ccc ${option} \\w`)));
        expect(fixture.runtime).not.toHaveBeenCalled();
        expectNoAlternativeEffects();
    });

    it("leaves such an option to the program that it stands behind", () => {
        expect(parseArgs(["npx", "tool", "--env=A=1"])).toEqual({ worktreeArg: undefined, own: 0, filteredArgs: ["npx", "tool", "--env=A=1"] });
    });

    it.each(["--help", "-h"])("shows the help for ccc agent serve %s and starts no server", async word => {
        await run(["agent", "serve", word]);
        expect(output()).toContain("ccc agent serve ");
        expectNoAlternativeEffects();
    });

    it.each([["missing", false], ["emptied", true]])("copies no home folder into a workspace, and asks nothing about it: the workspace is %s", async (_what, isThere) => {
        fixture.workspaceThere = isThere;
        fixture.workspace = join(fixture.home, "emptied");
        mkdirSync(fixture.workspace);
        fixture.repository = false;
        process.chdir(fixture.home);
        await expect(run(["@feature", "pwd"])).rejects.toMatchObject({ code: "folder-too-wide" });
        expect(fixture.prompt).not.toHaveBeenCalled();
        expectNoAlternativeEffects();
    });

    it.each([[["claim"], [], "1 session(s) still use"], [[], ["claim"], "press 중지"], [["claim"], ["other"], "press 중지"]])("keeps a profile that is still in use, and says what to end: %j %j", async (sessions, kept, words) => {
        fixture.profiles.add("work");
        fixture.liveProfile.mockReturnValue({ sessions, kept });
        const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await expect(run(["profile", "rm", "work", "--yes"])).rejects.toMatchObject({ status: 1 });
        expect(said.mock.calls.flat().join("\n")).toContain(words);
        expect(fixture.liveProfile).toHaveBeenCalledExactlyOnceWith("work");
        expectNoAlternativeEffects();
    });

    it.each([["y", true], ["", false], ["n", false], [undefined, false]] as const)("asks before it deletes the sign-ins of a profile: %j", async (answer, removes) => {
        const terminal = process.stdin.isTTY;
        process.stdin.isTTY = true;
        try {
            fixture.profiles.add("work");
            fixture.prompt.mockResolvedValue(answer);
            await run(["profile", "rm", "work"]);
            expect(fixture.prompt).toHaveBeenCalledOnce();
            expect(fixture.removeProfile).toHaveBeenCalledTimes(removes ? 1 : 0);
            fixture.prompt.mockClear();
            await run(["profile", "rm", "work", "-y"]);
            expect(fixture.prompt).not.toHaveBeenCalled();
            expect(fixture.removeProfile).toHaveBeenCalledTimes(removes ? 2 : 1);
        } finally { process.stdin.isTTY = terminal; }
    });

    it.each([[false, undefined], [true, "n"], [true, undefined]] as const)("removes nothing for a bare ccc rm on Windows until the user says which folder is meant: terminal %s, answer %j", async (isTTY, answer) => {
        const terminal = process.stdin.isTTY, folder = process.cwd();
        process.stdin.isTTY = isTTY;
        vi.spyOn(process, "cwd").mockReturnValue(folder);
        vi.spyOn(process, "platform", "get").mockReturnValue("win32");
        fixture.prompt.mockResolvedValue(answer);
        try {
            // PowerShell drops the first word of `ccc @feature rm -f`.
            for (const args of [["rm"], ["rm", "-f"], ["docker-access", "on"]]) await expect(run(args)).rejects.toMatchObject({ status: 1 });
        } finally { process.stdin.isTTY = terminal; }
        expect(fixture.prompt).toHaveBeenCalledTimes(isTTY ? 3 : 0);
        const said = [...vi.mocked(console.error).mock.calls, ...logs.mock.calls].flat().join("\n");
        expect(said).toContain(folder);
        expect(said).toContain('ccc "@<branch>" rm');
        expect(said).toContain("Nothing was removed");
        expect(said).toContain("Nothing was changed");
        expect(hostSocketAllowed(folder)).toBe(false);
        expectNoAlternativeEffects();
    });

    it("lets the profile that CCC_PROFILE names be missing where it is not needed", async () => {
        vi.stubEnv("CCC_PROFILE", "work");
        await run(["profile", "add", "work"]);
        expect(fixture.createProfile).toHaveBeenCalledExactlyOnceWith("work", undefined);
        await run(["profile", "list"]);
        await run(["--default"]);
        await run(["clean", "--dry-run"]);
        await expect(run(["stop"])).rejects.toMatchObject({ status: 1 });
        expect(console.error).toHaveBeenLastCalledWith(expect.stringMatching(/ccc profile add work[^]*unset CCC_PROFILE/));
    });

    it.each(["stop", "status", "doctor", "clean", "profile", "runtime", "docker-access", "devices", "labs"])("makes no workspace for ccc @branch %s", async command => {
        fixture.workspaceThere = false;
        await expect(run(["@featur", command])).rejects.toMatchObject({ status: 1 });
        expect(console.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("no workspace @featur"));
        expectNoAlternativeEffects();
    });

    it("finishes the removal of a profile whose folder is already gone", async () => {
        const kept = join(fixture.home, ".ccc/server/account/logins/work");
        mkdirSync(kept, { recursive: true, mode: 0o700 });
        await run(["profile", "rm", "work"]);
        expect(existsSync(kept)).toBe(false);
        await expect(run(["profile", "rm", "work"])).rejects.toMatchObject({ status: 1 });
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining("does not exist"));
    });

    it("does not take the login of this computer for a profile named mac", async () => {
        const id = "7b1f3a52-6a0e-4a43-9a53-0d1f4d1c9a10";
        const state = join(fixture.home, ".ccc/server/account/connections.json");
        const saved = JSON.stringify({ version: 1, content: {
            accounts: [{ id, runtime: "codex", alias: "personal", identity: "a".repeat(64), sources: ["mac"] }],
            profiles: [{ name: "work", accounts: [id], separate: false }],
        } });
        mkdirSync(join(state, ".."), { recursive: true, mode: 0o700 });
        writeFileSync(state, saved, { mode: 0o600 });
        await expect(run(["profile", "rm", "mac"])).rejects.toMatchObject({ status: 1 });
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining("does not exist"));
        expect(readFileSync(state, "utf8")).toBe(saved);
    });

    it.each([
        { command: ["profile", "add", "work"], existing: true, message: "already exists" },
        { command: ["profile", "rm", "work"], existing: false, message: "does not exist" },
        { command: ["profile", "add", "default"], existing: false, message: "always exists" },
        { command: ["profile", "rm", "default"], existing: true, message: "cannot be removed" },
        { command: ["profile", "add", "bad/name"], existing: false, message: "Invalid profile name" },
    ])("preserves profile refusal before effects: $command", async ({ command, existing, message }) => {
        if (existing) fixture.profiles.add(command[2]);
        await expect(run(["--runtime", "docker", ...command])).rejects.toMatchObject({ status: 1 });
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining(message));
        expectNoAlternativeEffects();
    });

    it.each([
        ["--runtime", "podman", "clean", "--all", "--volumes", "--dry-run", "--yes"],
        ["clean", "--env", "MODE=clean", "--all", "--runtime", "podman", "--volumes", "--dry-run", "-y"],
        ["clean", "--all", "--volumes", "--dry-run", "--yes", "--runtime", "podman"],
    ])("passes the selected clean flags as booleans: %j", async (...args) => {
        await run(args);
        expect(fixture.clean).toHaveBeenCalledExactlyOnceWith({ all: true, volumes: true, dryRun: true, yes: true });
        expect(fixture.removeProfile).not.toHaveBeenCalled();
        expect(fixture.native).not.toHaveBeenCalled();
    });

    it.each([
        ["clean", "--env", "--all"],
        ["--env", "--all", "clean"],
        ["clean", "--env", "--volumes"],
        ["clean", "--env", "--yes"],
        ["clean", "--env", "--dry-run"],
    ])("never promotes a consumed environment value into a clean flag: %j", async (...args) => {
        await run(args);
        expect(fixture.clean).toHaveBeenCalledExactlyOnceWith({ all: false, volumes: false, dryRun: false, yes: false });
        expect(fixture.native).not.toHaveBeenCalled();
    });

    it.each([
        ["--default", "--runtime", "podman", "codex"],
        ["--runtime", "podman", "--default", "codex"],
        ["--default", "--env", "MODE=tool", "codex"],
        ["--default", "codex", "--env", "MODE=tool"],
    ])("selects the normalized default tool without option-value leakage: %j", async (...args) => {
        await run(args);
        expect(fixture.savedDefault).toHaveBeenCalledExactlyOnceWith("codex");
        expect(fixture.readDefault).not.toHaveBeenCalled();
        expect(fixture.launch).not.toHaveBeenCalled();
        expect(output()).toContain("Default tool set to: codex");
    });

    it("does not treat a consumed --default environment value as a preference command", async () => {
        await run(["--env", "--default", "profile", "list"]);
        expect(fixture.listProfiles).toHaveBeenCalledExactlyOnceWith();
        expect(fixture.savedDefault).not.toHaveBeenCalled();
        expect(fixture.readDefault).not.toHaveBeenCalled();
        expect(fixture.launch).not.toHaveBeenCalled();
    });

    it("preserves a default-tool query and rejects an unknown selected tool without effects", async () => {
        await run(["--runtime", "docker", "--default"]);
        expect(output()).toContain("Default tool: claude");
        expect(fixture.readDefault).toHaveBeenCalledOnce();
        await expect(run(["--default", "not-a-supported-tool"])).rejects.toMatchObject({ status: 1 });
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Unknown tool: not-a-supported-tool"));
        expectNoAlternativeEffects();
    });

    it.each([
        ["usage"], ["settings", "--all"], ["inbox"], ["agent"], ["agent", "build"], ["agent", "--help"],
    ])("gives a word that is no command of CCC to the project: %j", async (...args) => {
        fixture.launch.mockResolvedValue(0);
        preloadNativeRuntimeFixture(await import("../container-runtime.js"));
        await run(args).catch(error => { if (!(error instanceof CliExit) || error.status !== 0) throw error; });
        expect(fixture.launch.mock.calls[0].slice(0, 2)).toEqual([fixture.project, args]);
    });

    it.each([
        [["stauts"], "ccc shell"], [["labs", "run", "stauts"], "ccc labs shell"],
        [["@feature", "stauts"], `ccc ${workspaceMark("feature")} shell`], [["@feature", "labs", "run", "stauts"], `ccc ${workspaceMark("feature")} labs shell`],
    ])("knows how to open a shell in the container of %j", async (args, shell) => {
        writeFileSync(join(fixture.workspace, "a"), "");
        fixture.launch.mockResolvedValue(0);
        preloadNativeRuntimeFixture(await import("../container-runtime.js"));
        await run(args).catch(error => { if (!(error instanceof CliExit) || error.status !== 0) throw error; });
        expect(fixture.launch.mock.calls[0][2]).toMatchObject({ shell });
    });

    it("starts Gemini with its own program and flags", async () => {
        fixture.launch.mockResolvedValue(0);
        preloadNativeRuntimeFixture(await import("../container-runtime.js"));
        await run(["gemini", "-p", "hello"]).catch(error => { if (!(error instanceof CliExit) || error.status !== 0) throw error; });
        expect(fixture.launch.mock.calls[0][1]).toEqual(["gemini", "--yolo", "-p", "hello"]);
    });

    it("changes no profile while the connected accounts cannot be read", async () => {
        const state = join(fixture.home, ".ccc/server/account/connections.json");
        mkdirSync(join(state, ".."), { recursive: true, mode: 0o700 });
        writeFileSync(state, "{", { mode: 0o600 });
        fixture.profiles.add("work");
        await expect(run(["profile", "rm", "work"])).rejects.toMatchObject({ code: "state-unreadable" });
        await expect(run(["profile", "add", "new"])).rejects.toMatchObject({ code: "state-unreadable" });
        expect(fixture.removeProfile).not.toHaveBeenCalled();
        expect(fixture.createProfile).not.toHaveBeenCalled();
        expect(readFileSync(state, "utf8")).toBe("{");
    });

    it("keeps help informational before runtime, profile or home layout effects", async () => {
        vi.stubEnv("CCC_PROFILE", "invalid/profile");
        await run(["--runtime", "unsupported", "--env", "MODE=one", "--help"]);
        expect(output()).toContain("USAGE:");
        expect(fixture.runtime).not.toHaveBeenCalled();
        expect(fixture.migrate).not.toHaveBeenCalled();
        expectNoAlternativeEffects();
    });
});

describe("actual CLI home migration and default profile wiring", () => {
    it.each(["legacy", "run"] as const)("checks %s session locks during migration before profile and workspace lifecycle work", async namespace => {
        const legacyLocks = join(fixture.home, ".ccc", "locks");
        const runLocks = join(fixture.home, ".ccc", "run", "locks");
        const activeDirectory = namespace === "legacy" ? legacyLocks : runLocks;
        fixture.homeSessions.mockImplementation((_excluded: unknown, directory: string) => directory === activeDirectory);
        fixture.migrate.mockImplementation((options: HomeLayoutMigrationOptions) => {
            fixture.removalTrace.push("migrate");
            expect(options.hasLiveSessions()).toBe(true);
        });
        fixture.profiles.add("work");
        fixture.profileLookup.mockImplementation((name: string) => {
            fixture.removalTrace.push(`profile:${name}`); return fixture.profiles.has(name);
        });
        vi.stubEnv("CCC_PROFILE", "work");
        await run(["@feature", "rm"]);
        expect(fixture.migrate).toHaveBeenCalledOnce();
        expect(fixture.homeSessions.mock.calls).toEqual(namespace === "legacy"
            ? [[null, legacyLocks]] : [[null, legacyLocks], [null, runLocks]]);
        expect(fixture.profileLookup).toHaveBeenCalledExactlyOnceWith("work");
        expect(fixture.removalTrace.slice(0, 3)).toEqual(["migrate", "profile:work", "lock"]);
        expect(fixture.removalWorkspace).toHaveBeenCalledExactlyOnceWith(fixture.project, "feature", { force: false });
        expect(console.error).not.toHaveBeenCalled();
        expect(process.exit).not.toHaveBeenCalled();
        expectNoAlternativeEffects();
    });

    it.each([false, true])("uses CCC_PROFILE=default without a named profile and keeps home migration host-side, inContainer=%s", async inContainer => {
        vi.stubEnv("CCC_PROFILE", "default");
        if (inContainer) vi.stubEnv("container", "docker");
        await run(["profile", "list"]);
        expect(fixture.profileLookup).not.toHaveBeenCalled();
        expect(fixture.listProfiles).toHaveBeenCalledExactlyOnceWith();
        expect(fixture.migrate).toHaveBeenCalledTimes(inContainer ? 0 : 1);
        expect(console.error).not.toHaveBeenCalled();
        expect(process.exit).not.toHaveBeenCalled();
        expectNoAlternativeEffects();
    });
});

describe("actual CLI workspace removal composition", () => {
    function outwardTrace(): string[] {
        return fixture.removalTrace.filter(entry => /^(stdout:|stderr:|exit:)/.test(entry));
    }

    function expectNoOtherCommandEffects(): void {
        expectNoAlternativeEffects();
        expect(fixture.repair).not.toHaveBeenCalled();
        expect(fixture.setAside).not.toHaveBeenCalled();
        expect(fixture.prompt).not.toHaveBeenCalled();
    }

    function expectOneFailureExit(): void {
        expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
        expect(fixture.removalTrace.at(-1)).toBe("exit:1");
        expect(fixture.removalLocked).toBe(false);
        expectNoOtherCommandEffects();
    }

    it("keeps native ID cleanup and output inside their existing guard and channel boundaries", async () => {
        await run(["--runtime", "docker", "@feature", "rm"]);
        expect(fixture.removalTrace).toEqual([
            "lock", "claims", "ownership", "ready", "stdout:Removing workspace @feature...",
            "inventory", "identity:base", "identity:base--p--work", "workspace",
            "stop:base-native-id", "rm:base-native-id", "rm:profile-native-id",
            "stdout:Removed associated container base.", "stdout:Removed associated container base--p--work.",
            "stdout:  removed: nested", "stdout:Workspace removed.", "stranded", "unlock",
        ]);
        expect(fixture.removalClaims).toHaveBeenCalledExactlyOnceWith(getProjectId(fixture.workspace));
        expect(fixture.removalOwnership).toHaveBeenCalledExactlyOnceWith(fixture.workspace, "feature", expect.any(Function), fixture.project, { allowTrackedGitlinks: true, allowMissingRepositories: true });
        expect(fixture.removalIdentity.mock.calls).toEqual([["base", fixture.workspace], ["base--p--work", fixture.workspace]]);
        expect(fixture.removalWorkspace).toHaveBeenCalledExactlyOnceWith(fixture.project, "feature", { force: false });
        expect(fixture.removalStranded).toHaveBeenCalledExactlyOnceWith(fixture.project, "feature");
        expect(fixture.removalRunner.mock.calls.map(call => call.slice(0, 2))).toEqual([
            ["docker", ["ps", "-a", "--format", "{{.Names}}"]],
            ["docker", ["stop", "base-native-id"]],
            ["docker", ["diff", "base-native-id"]],
            ["docker", ["rm", "base-native-id"]],
            ["docker", ["diff", "profile-native-id"]],
            ["docker", ["rm", "profile-native-id"]],
        ]);
        expect(console.error).not.toHaveBeenCalled();
        expect(process.exit).not.toHaveBeenCalled();
        expect(fixture.removalLocked).toBe(false);
        expectNoOtherCommandEffects();
    });

    it.each([false, true])("observes active family claims and preserves the explicit force=%s policy", async force => {
        fixture.removalClaims.mockImplementation(() => {
            expect(fixture.removalLocked).toBe(true); fixture.removalTrace.push("claims"); return ["session-owner"];
        });
        if (force) {
            await run(["@feature", "rm", "--force"]);
            expect(fixture.removalWorkspace).toHaveBeenCalledExactlyOnceWith(fixture.project, "feature", { force: true });
            expect(output()).toContain("Workspace removed.");
            expect(process.exit).not.toHaveBeenCalled();
            expectNoOtherCommandEffects();
        } else {
            await expect(run(["@feature", "rm"])).rejects.toMatchObject({ status: 1 });
            expect(outwardTrace()).toEqual([
                "stderr:Error: A session of this workspace is still open in another terminal or on the CCC page, so nothing was removed. Exit it and try again. With -f the workspace goes now, with everything that runs or is not committed in it.", "exit:1",
            ]);
            expect(fixture.removalOwnership).not.toHaveBeenCalled();
            expect(fixture.removalReady).not.toHaveBeenCalled();
            expect(fixture.removalRunner).not.toHaveBeenCalled();
            expect(fixture.removalWorkspace).not.toHaveBeenCalled();
            expectOneFailureExit();
        }
        expect(fixture.removalClaims).toHaveBeenCalledExactlyOnceWith(getProjectId(fixture.workspace));
        expect(fixture.removalLocked).toBe(false);
    });

    it.each(["unavailable", "present-unknown", "duplicate"] as const)("refuses %s inventory before workspace deletion and exits once", async inventory => {
        if (inventory === "unavailable") fixture.removalRunner.mockReturnValue({ status: 1, stdout: "" });
        if (inventory === "present-unknown") fixture.removalIdentity.mockReturnValue(null);
        if (inventory === "duplicate") fixture.removalIdentity.mockReturnValue({ containerId: "same-native-id", running: true });
        await expect(run(["@feature", "rm", "-f"])).rejects.toMatchObject({ status: 1 });
        expect(output()).toBe("Removing workspace @feature...");
        expect(console.error).toHaveBeenCalledTimes(1);
        const message = inventory === "unavailable" ? "Unable to list workspace containers."
            : inventory === "duplicate" ? "Workspace container inventory contains a duplicate identity."
                : "Workspace container identity inspection failed; workspace removal was aborted.";
        expect(outwardTrace()).toEqual(["stdout:Removing workspace @feature...", `stderr:Error: ${message}`, "exit:1"]);
        expect(fixture.removalWorkspace).not.toHaveBeenCalled();
        expect(fixture.removalRunner).toHaveBeenCalledTimes(1);
        expect(fixture.removalStranded).not.toHaveBeenCalled();
        expectOneFailureExit();
    });

    it("reports partial workspace deletion on the existing channels and keeps associated containers", async () => {
        fixture.removalWorkspace.mockImplementation(() => {
            expect(fixture.removalLocked).toBe(true); fixture.removalTrace.push("workspace");
            return { removed: ["services/api"], errors: ["services/web is dirty; inspect it before retrying"] };
        });
        await expect(run(["@feature", "rm", "-f"])).rejects.toMatchObject({ status: 1 });
        expect(outwardTrace()).toEqual([
            "stdout:Removing workspace @feature...", "stdout:  removed: services/api",
            "stderr:  error: services/web is dirty; inspect it before retrying",
            "stderr:\nRemoved 1 item(s) before stopping — the workspace is partly dismantled. See the errors above.", "exit:1",
        ]);
        expect(fixture.removalRunner).toHaveBeenCalledTimes(1);
        expect(fixture.removalStranded).not.toHaveBeenCalled();
        expect(output()).not.toContain("Workspace removed.");
        expectOneFailureExit();
    });

    it("deletes nothing while the shared look finds work, and asks nothing with -f", async () => {
        fixture.removalRefusals = ["workspace: This folder has changes that are not committed. Commit them first, or use -f to delete them."];
        await expect(run(["@feature", "rm"])).rejects.toMatchObject({ status: 1 });
        expect(outwardTrace()).toContain("stderr:  error: " + fixture.removalRefusals[0]);
        expect(fixture.removalWorkspace).not.toHaveBeenCalled();
        expect(fixture.removalRunner).toHaveBeenCalledTimes(1);
        expectOneFailureExit();
        await run(["@feature", "rm", "-f"]);
        expect(fixture.removalWorkspace).toHaveBeenCalledExactlyOnceWith(fixture.project, "feature", { force: true });
    });

    it("stops cleanup after a native removal failure without claiming the completed workspace deletion rolled back", async () => {
        const ordinary = fixture.removalRunner.getMockImplementation()!;
        fixture.removalRunner.mockImplementation((command: string, args: string[], options: unknown) => {
            if (args[0] === "rm" && args[1] === "base-native-id") {
                expect(fixture.removalLocked).toBe(true); fixture.removalTrace.push("rm:base-native-id"); return { status: 1 };
            }
            return ordinary(command, args, options);
        });
        await expect(run(["@feature", "rm"])).rejects.toMatchObject({ status: 1 });
        expect(fixture.removalWorkspace).toHaveBeenCalledOnce();
        expect(fixture.removalRunner.mock.calls.map(call => call[1])).toEqual([
            ["ps", "-a", "--format", "{{.Names}}"], ["stop", "base-native-id"], ["diff", "base-native-id"], ["rm", "base-native-id"],
        ]);
        expect(outwardTrace()).toEqual(["stdout:Removing workspace @feature...", "stderr:Error: Failed to remove workspace container.", "exit:1"]);
        expect(fixture.removalStranded).not.toHaveBeenCalled();
        expectOneFailureExit();
    });

    it("keeps a container with work that cannot be moved, and removes it with -f", async () => {
        const ordinary = fixture.removalRunner.getMockImplementation()!;
        fixture.removalRunner.mockImplementation((command: string, args: string[], options: unknown) => {
            if (args[0] === "diff") return { status: 0, stdout: "A /home/ccc/.ccc-session-1\n" };
            if (args[0] === "start" || args[0] === "container") return { status: 1, stdout: "" };
            return ordinary(command, args, options);
        });
        await expect(run(["@feature", "rm"])).rejects.toMatchObject({ status: 1 });
        expect(fixture.removalTrace).not.toContain("rm:base-native-id");
        expect(outwardTrace().join("\n")).toContain("still has work of earlier sessions in /home/ccc/.ccc-session-1. It was not removed. "
            + "Copy what you need out of it, then remove it with `docker rm base-native-id`.");
        await run(["@feature", "rm", "-f"]);
        expect(fixture.removalTrace).toContain("rm:base-native-id");
        expect(outwardTrace().join("\n")).toContain("This work is removed with the container.");
    });

    it("keeps ownership failure prose and the force restriction in the outward CLI", async () => {
        fixture.removalOwnership.mockImplementation(() => { throw new Error("Nested repository is not owned by the workspace source"); });
        await expect(run(["@feature", "rm", "-f"])).rejects.toMatchObject({ status: 1 });
        expect(outwardTrace()[0]).toBe("stderr:Error: Nested repository is not owned by the workspace source");
        expect(outwardTrace()[1]).toContain("-f does not lift this");
        expect(outwardTrace()[1]).toMatch(/run `ccc ("?)@<branch>\1` in the source folder/);
        expect(fixture.removalReady).not.toHaveBeenCalled();
        expect(fixture.removalRunner).not.toHaveBeenCalled();
        expect(fixture.removalWorkspace).not.toHaveBeenCalled();
        expectOneFailureExit();
    });

    it("prints success before a later stranded-registry failure and exits once without repeating cleanup", async () => {
        fixture.removalStranded.mockImplementation(() => {
            expect(fixture.removalLocked).toBe(true); fixture.removalTrace.push("stranded"); throw new Error("stranded registry unavailable");
        });
        await expect(run(["@feature", "rm"])).rejects.toMatchObject({ status: 1 });
        expect(outwardTrace()).toEqual([
            "stdout:Removing workspace @feature...", "stdout:Removed associated container base.",
            "stdout:Removed associated container base--p--work.", "stdout:  removed: nested", "stdout:Workspace removed.",
            "stderr:Error: stranded registry unavailable", "exit:1",
        ]);
        expect(fixture.removalWorkspace).toHaveBeenCalledOnce();
        expect(fixture.removalRunner).toHaveBeenCalledTimes(6);
        expectOneFailureExit();
    });

    it("reports a stranded-remedy formatter failure after success with one outward exit", async () => {
        fixture.removalStranded.mockReturnValue([{ repository: "/source/repository", held: [{ path: "/old/tree", locked: false }] }]);
        fixture.removalLiteralFailure = new Error("terminal formatter failed");
        await expect(run(["@feature", "rm"])).rejects.toMatchObject({ status: 1 });
        expect(outwardTrace().slice(-3)).toEqual(["stdout:Workspace removed.", "stderr:Error: terminal formatter failed", "exit:1"]);
        expect(fixture.removalWorkspace).toHaveBeenCalledOnce();
        expect(fixture.removalRunner).toHaveBeenCalledTimes(6);
        expectOneFailureExit();
    });

    it("renders shell-safe stranded unlock and remove remedies after successful removal", async () => {
        fixture.removalStranded.mockReturnValue([
            { repository: "/source/owner's $(repo)", held: [{ path: "/old/worktree $(touch marker)", locked: true }] },
            { repository: "/source/other repo", held: [{ path: "/old/tree", locked: false }] },
        ]);
        await run(["@feature", "rm"]);
        expect(output()).toContain("Workspace removed.");
        expect(console.error).toHaveBeenCalledTimes(1);
        const notice = outwardTrace().at(-1)!, owner = process.platform === "win32" ? "'/source/owner''s $(repo)'" : "'/source/owner'\\''s $(repo)'";
        expect(notice).toContain("git -C " + owner + " worktree unlock -- '/old/worktree $(touch marker)'");
        expect(notice).toContain("git -C " + owner + " worktree remove --force -- '/old/worktree $(touch marker)'");
        expect(notice).toContain('git -C "/source/other repo" worktree remove --force -- /old/tree');
        expect(fixture.removalTrace.indexOf("stdout:Workspace removed.")).toBeLessThan(fixture.removalTrace.indexOf(notice));
        expect(process.exit).not.toHaveBeenCalled();
        expect(fixture.removalLocked).toBe(false);
        expectNoOtherCommandEffects();
    });
});

describe("actual CLI broken-worktree repair reporting", () => {
    async function repairFromMain(): Promise<void> {
        fixture.broken = true;
        fixture.launch.mockResolvedValue(0);
        preloadNativeRuntimeFixture(await import("../container-runtime.js"));
        await run(["@feature", "shell"]).catch(error => { if (!(error instanceof CliExit) || error.status !== 0) throw error; });
        expect(fixture.launch).toHaveBeenCalledOnce();
        expect(fixture.launch.mock.calls[0].slice(0, 2)).toEqual([fixture.workspace, ["bash"]]);
        expect(readFileSync(join(fixture.workspace, "user.txt"), "utf8")).toBe("uncommitted user data");
    }

    it("does not claim unchanged content after an unqualified generic repair failure", async () => {
        const error = new Error("recovery incomplete; backup retained at /private/user-backup");
        fixture.repair.mockImplementation(() => { throw error; });
        await repairFromMain();
        const failure = output().split("\n").find(line => line.includes(error.message));
        expect(failure).toBeDefined();
        expect(failure).not.toMatch(/content unchanged|Nothing was changed|exactly as it was/);
        expect(fixture.repair).toHaveBeenCalledExactlyOnceWith(fixture.project, fixture.workspace, "api", "feature", true);
        expect(fixture.setAside).not.toHaveBeenCalled();
    });

    it("names retained set-aside content without claiming a generic retry left everything unchanged", async () => {
        const root = join(fixture.workspace, "api");
        const conflict = new WorktreeContentConflictError(root, [join(root, "changed.txt")]);
        const retry = new Error("replacement retained; recovery could not complete");
        fixture.repair.mockImplementationOnce(() => { throw conflict; }).mockImplementationOnce(() => { throw retry; });
        await repairFromMain();
        const failure = output().split("\n").find(line => line.includes(retry.message));
        expect(failure).toBeDefined();
        expect(failure).not.toMatch(/content unchanged|Nothing was changed|exactly as it was/);
        expect(output()).toContain(join(fixture.workspace, "api.ccc-conflict-kept"));
        expect(fixture.setAside).toHaveBeenCalledExactlyOnceWith(root, conflict.conflicts);
        expect(fixture.repair).toHaveBeenCalledTimes(2);
    });

    it("keeps the ordinary false-outcome unchanged-content message", async () => {
        fixture.repair.mockReturnValue(null);
        await repairFromMain();
        expect(output()).toContain("api: failed to fix (content unchanged)");
        expect(fixture.setAside).not.toHaveBeenCalled();
    });

    it("keeps the native restored-conflict explanation and respects declined set-aside", async () => {
        const root = join(fixture.workspace, "api");
        const conflict = new WorktreeContentConflictError(root, [join(root, "changed.txt")]);
        fixture.repair.mockImplementation(() => { throw conflict; });
        fixture.prompt.mockResolvedValueOnce("y").mockResolvedValueOnce("n");
        await repairFromMain();
        expect(output()).toContain("Nothing was changed or lost; the directory is exactly as it was.");
        expect(output()).toContain("api: left unrepaired (content unchanged)");
        expect(output()).toContain("changed.txt");
        expect(fixture.setAside).not.toHaveBeenCalled();
        expect(fixture.repair).toHaveBeenCalledOnce();
    });
});
